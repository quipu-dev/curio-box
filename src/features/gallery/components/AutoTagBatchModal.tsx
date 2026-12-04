import { useToast } from '@/context/ToastContext';
import { RULE_SET_VERSION } from '@/core/engine/stack-rules';
import { type StackAnalysis, analyseHtml, hashSource } from '@/core/engine/stack-tagger';
import { getAutoTagRecords, isAutoTagStale, mergeAutoTags } from '@/core/engine/tag-provenance';
import { galleryStorage } from '@/core/storage/fs-storage';
import type { Artifact, AutoTagState } from '@/types';
import { CheckSquare, Loader2, RotateCcw, Sparkles, Square, Wand2, X } from 'lucide-react';
import type React from 'react';
import { useEffect, useMemo, useState } from 'react';

type BatchFilter = 'all' | 'changes' | 'stale';

interface BatchRow {
  artifact: Artifact;
  analysis: StackAnalysis;
  proposed: AutoTagState;
  stale: boolean;
  error?: string;
}

interface AutoTagBatchModalProps {
  artifacts: Artifact[];
  onClose: () => void;
  onApply: (
    updates: Array<{ filename: string; autoTags: AutoTagState | undefined }>,
  ) => Promise<void>;
}

function countNewTags(row: BatchRow): number {
  const existing = new Set(getAutoTagRecords(row.artifact.meta).map((record) => record.ruleId));
  return row.proposed.records.filter((record) => !existing.has(record.ruleId)).length;
}

export const AutoTagBatchModal: React.FC<AutoTagBatchModalProps> = ({
  artifacts,
  onClose,
  onApply,
}) => {
  const { toast } = useToast();
  const [rows, setRows] = useState<BatchRow[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [isScanning, setIsScanning] = useState(true);
  const [isApplying, setIsApplying] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: artifacts.length });
  const [filter, setFilter] = useState<BatchFilter>('all');
  const [previousStates, setPreviousStates] = useState<Array<{
    filename: string;
    autoTags: AutoTagState | undefined;
  }> | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function scan() {
      const collected: BatchRow[] = [];
      for (let index = 0; index < artifacts.length; index++) {
        if (cancelled) return;
        const artifact = artifacts[index];
        try {
          const html =
            artifact.sourceCode ??
            (await galleryStorage.loadArtifactSource(artifact.meta.filename));
          const analysis = analyseHtml(html);
          const proposed = mergeAutoTags(
            artifact.meta,
            analysis.hits.filter((hit) => hit.defaultSelected),
            {
              contentHash: hashSource(html),
              ruleSetVersion: RULE_SET_VERSION,
            },
          );
          collected.push({
            artifact,
            analysis,
            proposed,
            stale: isAutoTagStale(artifact.meta, html),
          });
        } catch (err: unknown) {
          collected.push({
            artifact,
            analysis: { hits: [], cdn: [], delivery: [], deps: [] },
            proposed: mergeAutoTags(artifact.meta, []),
            stale: true,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        if (cancelled) return;
        setProgress({ done: index + 1, total: artifacts.length });
      }

      if (cancelled) return;
      setRows(collected);
      setSelected(
        new Set(
          collected
            .filter((row) => !row.error && row.proposed.records.length > 0)
            .map((row) => row.artifact.meta.filename),
        ),
      );
      setIsScanning(false);
    }

    scan();
    return () => {
      cancelled = true;
    };
  }, [artifacts]);

  const counts = useMemo(() => {
    return {
      all: rows.length,
      changes: rows.filter((row) => !row.error && countNewTags(row) > 0).length,
      stale: rows.filter((row) => row.stale && !row.error).length,
    };
  }, [rows]);

  const visibleRows = useMemo(() => {
    if (filter === 'changes') return rows.filter((row) => !row.error && countNewTags(row) > 0);
    if (filter === 'stale') return rows.filter((row) => row.stale && !row.error);
    return rows;
  }, [rows, filter]);

  const toggleRow = (filename: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(filename)) next.delete(filename);
      else next.add(filename);
      return next;
    });
  };

  const toggleAll = () => {
    const visibleSelectable = visibleRows
      .filter((row) => !row.error)
      .map((row) => row.artifact.meta.filename);
    const allSelected = visibleSelectable.every((filename) => selected.has(filename));
    setSelected((prev) => {
      const next = new Set(prev);
      for (const filename of visibleSelectable) {
        if (allSelected) next.delete(filename);
        else next.add(filename);
      }
      return next;
    });
  };

  const handleApply = async () => {
    const selectedRows = rows.filter(
      (row) => selected.has(row.artifact.meta.filename) && !row.error,
    );
    if (selectedRows.length === 0) {
      toast.warn('请先选择要应用的工件');
      return;
    }

    setIsApplying(true);
    const validRows: BatchRow[] = [];
    let skipped = 0;
    try {
      // 扫描与应用之间可能发生编辑：逐个复核元数据时间戳与源码指纹，避免覆盖用户改动。
      for (const row of selectedRows) {
        const current = artifacts.find(
          (artifact) => artifact.meta.filename === row.artifact.meta.filename,
        );
        if (!current || current.meta.updatedAt !== row.artifact.meta.updatedAt) {
          skipped += 1;
          continue;
        }
        try {
          const html =
            current.sourceCode ?? (await galleryStorage.loadArtifactSource(current.meta.filename));
          if (hashSource(html) !== row.proposed.contentHash) {
            skipped += 1;
            continue;
          }
          validRows.push(row);
        } catch {
          skipped += 1;
        }
      }

      if (validRows.length === 0) {
        toast.warn(skipped > 0 ? `${skipped} 个工件在扫描后被修改，已跳过` : '没有可应用的工件');
        return;
      }
      if (skipped > 0) {
        toast.warn(`${skipped} 个工件在扫描后被修改，已跳过`);
      }

      const updates = validRows.map((row) => ({
        filename: row.artifact.meta.filename,
        autoTags: row.proposed,
      }));
      const snapshots = validRows.map((row) => ({
        filename: row.artifact.meta.filename,
        autoTags: row.artifact.meta.autoTags,
      }));

      await onApply(updates);
      setPreviousStates(snapshots);
      toast.success(`已为 ${updates.length} 个工件写入自动标签`);
    } catch (err: unknown) {
      toast.error(`批量应用失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsApplying(false);
    }
  };

  const handleUndo = async () => {
    if (!previousStates) return;
    setIsApplying(true);
    try {
      await onApply(previousStates);
      setPreviousStates(null);
      toast.success('已撤销本次批量应用');
    } catch (err: unknown) {
      toast.error(`撤销失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-surface-overlay flex items-center justify-center p-3 md:p-6 select-none animate-in fade-in">
      <div className="w-full max-w-4xl h-[86vh] bg-surface border border-border rounded-lg shadow-2xl flex flex-col overflow-hidden text-main">
        <header className="h-14 bg-background border-b border-border px-4 md:px-6 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 bg-status-info-bg border border-status-info-border text-status-info rounded">
              <Wand2 className="w-4 h-4" />
            </div>
            <div>
              <div className="font-bold text-sm font-sans tracking-wide">批量自动识别技术栈</div>
              <div className="text-[11px] text-muted">
                先预览再应用；自动标签独立于手动标签，可随时清除
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-muted hover:text-main rounded hover:bg-surface-subtle transition-colors"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="px-4 md:px-6 py-3 border-b border-border bg-surface flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
          <div className="flex items-center gap-2">
            {(
              [
                ['all', '全部', counts.all],
                ['changes', '有新增', counts.changes],
                ['stale', '已过期/未识别', counts.stale],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-2.5 py-1 rounded-md border transition-colors ${
                  filter === key
                    ? 'bg-status-info-bg border-status-info-border text-status-info font-semibold'
                    : 'bg-surface-subtle border-border text-muted hover:text-main'
                }`}
              >
                {label} <span className="text-[10px] text-muted">{count}</span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 text-muted">
            {isScanning ? (
              <span className="flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                扫描中 {progress.done}/{progress.total}
              </span>
            ) : (
              <span>已选 {selected.size} 个工件 · 自动标签不会写入 HTML 符印</span>
            )}
            <button
              type="button"
              onClick={toggleAll}
              disabled={isScanning}
              className="px-2 py-1 rounded border border-border bg-surface-subtle hover:bg-surface-elevated text-[10px] disabled:opacity-40"
            >
              全选/反选
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {isScanning && rows.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center gap-2 text-muted text-xs">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>正在静态解析 {progress.total} 个工件...</span>
            </div>
          ) : visibleRows.length === 0 ? (
            <div className="h-full flex items-center justify-center text-muted text-xs">
              当前筛选下没有可处理的工件。
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {visibleRows.map((row) => {
                const filename = row.artifact.meta.filename;
                const checked = selected.has(filename);
                const added = countNewTags(row);
                return (
                  <li key={filename} className="px-4 md:px-6 py-3 flex gap-3 items-start">
                    <button
                      type="button"
                      onClick={() => toggleRow(filename)}
                      disabled={Boolean(row.error)}
                      className="mt-0.5 text-status-info disabled:opacity-30"
                      aria-label={checked ? '取消选择' : '选择该工件'}
                    >
                      {checked ? (
                        <CheckSquare className="w-4 h-4" />
                      ) : (
                        <Square className="w-4 h-4 text-muted" />
                      )}
                    </button>

                    <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold truncate">
                          {row.artifact.meta.name}
                        </span>
                        <span className="text-[10px] font-mono text-muted truncate">
                          {filename}
                        </span>
                        {row.error ? (
                          <span className="text-[10px] text-status-error">读取失败</span>
                        ) : row.stale ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded border border-status-warn-border text-status-warn">
                            过期 / 未识别
                          </span>
                        ) : null}
                        {added > 0 && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded border border-status-success-border text-status-success">
                            新增 {added}
                          </span>
                        )}
                      </div>

                      {row.error ? (
                        <div className="text-[10px] text-status-error">{row.error}</div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1">
                          {row.proposed.records.map((record) => (
                            <span
                              key={record.ruleId}
                              title={record.evidence.join('\n')}
                              className="inline-flex items-center gap-1 rounded border border-dashed border-border bg-surface-subtle px-1.5 py-0.5 text-[10px] text-muted"
                            >
                              <Sparkles className="w-2.5 h-2.5 text-status-info opacity-70" />
                              <span className="text-main">{record.tag}</span>
                              {record.version && (
                                <span className="font-mono text-[9px] text-muted opacity-70">
                                  {record.version}
                                </span>
                              )}
                            </span>
                          ))}
                          {row.proposed.records.length === 0 && (
                            <span className="text-[10px] text-muted opacity-70">未识别到标签</span>
                          )}
                        </div>
                      )}

                      {row.artifact.meta.tags.length > 0 && (
                        <div className="text-[10px] text-muted opacity-70 truncate">
                          手动标签: {row.artifact.meta.tags.join(' ')}
                        </div>
                      )}

                      {row.analysis.hits.some((hit) => !hit.defaultSelected) && (
                        <div className="text-[10px] text-muted opacity-60">
                          另有 {row.analysis.hits.filter((hit) => !hit.defaultSelected).length}{' '}
                          个低置信度候选未自动采用，可在单件检视中确认。
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <footer className="h-14 bg-background border-t border-border px-4 md:px-6 flex items-center justify-between shrink-0 text-xs font-mono">
          <span className="text-[10px] text-muted">
            规则 v{RULE_SET_VERSION} · 仅落盘高/中置信度（原生渲染特征可下探低置信度）
          </span>
          <div className="flex items-center gap-2">
            {previousStates && (
              <button
                type="button"
                onClick={handleUndo}
                disabled={isApplying}
                className="px-3 py-1.5 rounded border border-border bg-surface-subtle hover:bg-surface-elevated text-muted hover:text-main flex items-center gap-1.5 disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                撤销本次应用
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded border border-border text-muted hover:text-main"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={handleApply}
              disabled={isScanning || isApplying || selected.size === 0}
              className="px-4 py-1.5 rounded bg-main text-surface font-semibold hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5"
            >
              {isApplying && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              应用选中 ({selected.size})
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};
