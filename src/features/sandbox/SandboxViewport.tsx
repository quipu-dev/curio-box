import { DocumentInliner, type InlineReport } from '@/core/engine/document-inliner';
import { CAPTURE_HARNESS_SCRIPT } from '@/features/sandbox/capture-harness';
import { Loader2, Sparkles } from 'lucide-react';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';

interface SandboxViewportProps {
  htmlPayload: string;
  isActivated: boolean;
  /**
   * 单一采集入口：孪生 UI 只暴露一个「截图」动作，内部固定走
   * 「快照 + foreignObject 光栅化」，不存在模式切换。
   */
  onCaptureReady?: (capture: () => Promise<Blob>) => void;
  aspectRatio?: 'fill' | '16/9' | '4/3' | '1/1';
}

const CAPTURE_TIMEOUT_MS = 20000;
/** 创作台的实时预览会逐字符刷新 htmlPayload，稍作合并以免每次按键都重编译资源 */
const COMPILE_DEBOUNCE_MS = 300;

export const SandboxViewport: React.FC<SandboxViewportProps> = ({
  htmlPayload,
  isActivated,
  onCaptureReady,
  aspectRatio = 'fill',
}) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  /** 当前 iframe 是否已装载「当前 htmlPayload」的编译产物；重编译期间禁止截图，避免截到上一件工件 */
  const isViewportFreshRef = useRef<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadingTip, setLoadingTip] = useState<string>('正在解析工件代码...');
  const [activeObjectUrl, setActiveObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!isActivated) {
      isViewportFreshRef.current = false;
      setActiveObjectUrl(null);
      setIsLoading(false);
      return;
    }

    let isSubscribed = true;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let compileTimer: ReturnType<typeof setTimeout> | null = null;
    let createdUrl: string | null = null;

    const handleReadyMessage = (ev: MessageEvent) => {
      if (ev.data?.type === 'CURIO_STAGE_READY') {
        if (fallbackTimer) clearTimeout(fallbackTimer);
        if (isSubscribed) setIsLoading(false);
      }
    };

    window.addEventListener('message', handleReadyMessage);
    setIsLoading(true);
    // 旧视口先留在原位（被加载遮罩盖住），避免创作台逐字预览时反复白屏；
    // 但重编译期间禁止截图，防止把上一件工件的画面存成新封面。
    isViewportFreshRef.current = false;
    setLoadingTip('正在自包含化工件资源...');

    // 进度文案只展示「分母确定」的那一段：
    // 解析阶段依赖数尚不可知，只报已发现数量；进入内联阶段后总数固定，才显示分式。
    const reportProgress = (report: InlineReport) => {
      if (!isSubscribed) return;
      if (report.phase === 'discover') {
        if (report.processed > 0) {
          setLoadingTip(`正在解析外链资源（已发现 ${report.processed} 项）...`);
        }
        return;
      }
      if (report.phase === 'inline' && report.total > 0) {
        setLoadingTip(`正在内联资源 ${report.processed}/${report.total}，随后挂载沙箱...`);
      }
    };

    // 加载期自包含化：外链字体 / 图片 / 样式表全部转 data URI，
    // 使「实时所见」与「截图所得」来自同一份文档，且离线可用。
    compileTimer = setTimeout(() => {
      DocumentInliner.compile(htmlPayload, { onProgress: reportProgress })
        .then(({ html: resolvedHtml, report }) => {
          if (!isSubscribed) return;

          if (report.skipped.length > 0) {
            const byReason = report.skipped.reduce<Record<string, number>>((acc, item) => {
              acc[item.reason] = (acc[item.reason] ?? 0) + 1;
              return acc;
            }, {});
            console.warn(
              `[curio] ${report.skipped.length} 个外链资源未能内联（截图可能缺失这些内容）`,
              { 原因统计: byReason, 示例: report.skipped.slice(0, 5).map((item) => item.url) },
            );
          }

          let finalHtml = resolvedHtml;
          if (finalHtml.includes('<head>')) {
            finalHtml = finalHtml.replace('<head>', `<head>${CAPTURE_HARNESS_SCRIPT}`);
          } else {
            finalHtml = CAPTURE_HARNESS_SCRIPT + finalHtml;
          }

          const blob = new Blob([finalHtml], { type: 'text/html;charset=utf-8' });
          createdUrl = URL.createObjectURL(blob);
          isViewportFreshRef.current = true;
          setActiveObjectUrl(createdUrl);

          fallbackTimer = setTimeout(() => {
            if (isSubscribed) setIsLoading(false);
          }, 3500);
        })
        .catch((err: unknown) => {
          if (!isSubscribed) return;
          const msg = err instanceof Error ? err.message : String(err);
          console.error('[curio] 工件沙箱装载失败:', err);
          setLoadingTip(`沙箱装载失败: ${msg}`);
        });
    }, COMPILE_DEBOUNCE_MS);

    return () => {
      isSubscribed = false;
      if (compileTimer) clearTimeout(compileTimer);
      if (fallbackTimer) clearTimeout(fallbackTimer);
      window.removeEventListener('message', handleReadyMessage);
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [htmlPayload, isActivated]);

  useEffect(() => {
    if (!onCaptureReady) return;

    onCaptureReady(async () => {
      const iframe = iframeRef.current;
      if (!iframe || !iframe.contentWindow || !isViewportFreshRef.current) {
        throw new Error('沙箱视口正在重新装载，请稍后再试');
      }

      const contentWindow = iframe.contentWindow;
      const requestId = `req_${Math.random().toString(36).slice(2, 10)}`;

      return new Promise<Blob>((resolve, reject) => {
        const timeoutTimer = setTimeout(() => {
          window.removeEventListener('message', handleResponse);
          reject(new Error('画面捕获超时：沙箱内未在规定时间内完成光栅化'));
        }, CAPTURE_TIMEOUT_MS);

        const handleResponse = (event: MessageEvent) => {
          if (
            !event.data ||
            event.data.type !== 'CURIO_CAPTURE_RESPONSE' ||
            event.data.requestId !== requestId
          ) {
            return;
          }

          clearTimeout(timeoutTimer);
          window.removeEventListener('message', handleResponse);

          if (event.data.error) {
            reject(new Error(event.data.error));
            return;
          }

          const blob = event.data.blob;
          if (blob instanceof Blob && blob.size > 0) {
            resolve(blob);
          } else {
            reject(new Error('封面数据回传失败'));
          }
        };

        window.addEventListener('message', handleResponse);

        contentWindow.postMessage(
          {
            type: 'CURIO_CAPTURE_REQUEST',
            requestId,
          },
          '*',
        );
      });
    });
  }, [onCaptureReady]);

  const aspectClass =
    aspectRatio === '16/9'
      ? 'aspect-[16/9] w-full max-h-full'
      : aspectRatio === '4/3'
        ? 'aspect-[4/3] w-full max-h-full'
        : aspectRatio === '1/1'
          ? 'aspect-square h-full max-w-full'
          : 'w-full h-full';

  return (
    <div className="dark-scope relative w-full h-full bg-black/95 overflow-hidden rounded border border-border flex items-center justify-center">
      {isActivated ? (
        <div className={`relative flex items-center justify-center ${aspectClass}`}>
          {activeObjectUrl ? (
            <iframe
              key={activeObjectUrl}
              ref={iframeRef}
              src={activeObjectUrl}
              title="工件预览沙箱"
              sandbox="allow-scripts"
              className="w-full h-full border-0 bg-white"
            />
          ) : (
            <div className="w-full h-full bg-white" />
          )}

          {isLoading && (
            <div className="absolute inset-0 bg-zinc-950 flex flex-col items-center justify-center gap-3 z-20 pointer-events-none select-none">
              <div className="relative flex items-center justify-center">
                <Loader2 className="w-8 h-8 text-status-info animate-spin" />
                <Sparkles className="w-4 h-4 text-sky-200 absolute animate-pulse" />
              </div>
              <div className="flex flex-col items-center gap-1">
                <div className="text-xs font-mono text-zinc-200 font-medium tracking-wide">
                  正在载入工件视口
                </div>
                <div className="text-[11px] font-mono text-zinc-500">{loadingTip}</div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="text-muted text-xs font-mono select-none flex flex-col items-center gap-2">
          <span>[ 视口已休眠 ]</span>
          <span className="text-[11px] opacity-70">点击上方“运行”以启动预览</span>
        </div>
      )}
    </div>
  );
};
