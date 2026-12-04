import type { AutoTagRecord } from '@/types';
import { ArrowUpToLine, Sparkles, X } from 'lucide-react';
import type React from 'react';

interface AutoTagChipProps {
  record: AutoTagRecord;
  onRemove?: () => void;
  onPromote?: () => void;
  className?: string;
}

const CONFIDENCE_LABEL: Record<AutoTagRecord['confidence'], string> = {
  high: '高置信',
  medium: '中置信',
  low: '低置信',
};

/**
 * 自动识别标签的统一视觉：虚线边框 + 顶部小徽标 + 低对比度。
 * 标签文本本身保持规范字符串（不带 auto: 前缀），避免污染检索与导出。
 */
export const AutoTagChip: React.FC<AutoTagChipProps> = ({
  record,
  onRemove,
  onPromote,
  className = '',
}) => {
  const [namespace, ...valueParts] = record.tag.split(':');
  const value = valueParts.length > 0 ? valueParts.join(':') : namespace;
  const hasNamespace = valueParts.length > 0;
  const tooltip = [
    `自动识别 · ${CONFIDENCE_LABEL[record.confidence]} · 规则 ${record.ruleId}`,
    record.version ? `版本 ${record.version}` : '',
    ...record.evidence.slice(0, 3),
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <span
      title={tooltip}
      aria-label={`自动识别标签 ${record.tag}`}
      className={`inline-flex items-center gap-1 rounded border border-dashed border-border bg-surface-subtle px-1.5 py-0.5 text-[11px] text-muted ${className}`}
    >
      <Sparkles className="h-2.5 w-2.5 shrink-0 text-status-info opacity-80" aria-hidden="true" />
      {hasNamespace && <span className="text-muted opacity-80">{namespace}:</span>}
      <span className="font-medium text-main">{value}</span>
      {record.version && (
        <span className="font-mono text-[9px] text-muted opacity-70">{record.version}</span>
      )}
      {onPromote && (
        <button
          type="button"
          onClick={onPromote}
          className="ml-0.5 text-muted opacity-70 hover:text-status-success transition-colors"
          title="转为手动标签"
          aria-label={`将 ${record.tag} 转为手动标签`}
        >
          <ArrowUpToLine className="h-2.5 w-2.5" />
        </button>
      )}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="text-muted opacity-70 hover:text-status-error transition-colors"
          title="移除并忽略此自动标签"
          aria-label={`移除自动标签 ${record.tag}`}
        >
          <X className="h-2.5 w-2.5" />
        </button>
      )}
    </span>
  );
};
