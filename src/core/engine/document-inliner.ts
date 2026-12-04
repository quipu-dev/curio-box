import { AssetCacheEngine, blobToDataUri } from '@/core/engine/asset-cache';
import { guessMimeFromUrl } from '@/core/engine/mime-guess';

export { guessMimeFromUrl };

/**
 * 加载期文档自包含化（Self-Contained Document Compiler）
 *
 * 背景：沙箱视口是 `blob:` + 不透明源，外链资源在截图光栅化时会被浏览器的
 * 「SVG secure static mode」整体拒绝加载（字体、图片、CSS 背景全部缺失）。
 * 因此在挂载沙箱之前，把文档改写成一份只依赖 `data:` URI 的自包含文档：
 * 所见即所截，且离线可用。
 *
 * 约束：
 * 1. 只处理绝对 http(s) 外链；相对路径在没有基准 URL 的 blob 沙箱里本就无法解析。
 * 2. 超过预算（默认 8MB）的资源跳过并原样保留，不阻断截图。
 * 3. 脚本原文在改写期间被遮蔽，避免正则误伤 JS 字符串里的 HTML 片段。
 */

export type InlineAssetKind = 'stylesheet' | 'script' | 'font' | 'image';

export type InlineSkipReason = 'fetch-failed' | 'budget-exceeded' | 'unresolved';

export interface InlineSkippedAsset {
  url: string;
  kind: InlineAssetKind;
  reason: InlineSkipReason;
}

export type InlinePhase = 'discover' | 'inline' | 'done';

export interface InlineReport {
  /**
   * 进度阶段：
   * - `discover`：还在解析依赖，`total` 尚不可知（只有已发现数）
   * - `inline`：依赖清单已确定，`total` 固定不变，`processed` 单调推进
   * - `done`：收尾
   */
  phase: InlinePhase;
  /** 已发现的依赖数（discover）或已处理数（inline） */
  processed: number;
  /** inline 阶段为本次编译的固定总数；discover 阶段为 0 */
  total: number;
  /** 成功内联的资源数 */
  inlined: number;
  skipped: InlineSkippedAsset[];
  /** 是否因体积预算而中断内联 */
  overflowed: boolean;
  /** 已内联资源的原始字节数 */
  bytes: number;
}

export interface CompileOptions {
  /** 单文件内联总量上限，默认 8MB */
  maxBytes?: number;
  onProgress?: (report: InlineReport) => void;
  /** 依赖注入：默认走 AssetCacheEngine 的缓存 + 直连 + 边缘代理链路 */
  loadAsset?: (url: string) => Promise<Blob | null>;
}

export const DEFAULT_MAX_INLINE_BYTES = 8 * 1024 * 1024;

const SCRIPT_MASK_PREFIX = '\u0000curio-script-';
const SCRIPT_MASK_SUFFIX = '\u0000';

const CSS_URL_PATTERN = /url\(\s*(['"]?)([^'")]*?)\1\s*\)/gi;

const RESERVED_SCHEMES = /^(data|blob|javascript|about|mailto):/i;

/** 只有绝对 http(s) 外链才具备内联条件 */
export function isInlinableUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  return /^https?:\/\//i.test(url.trim());
}

/** 把 CSS 中的相对引用解析为绝对地址；无法解析时返回 null */
export function resolveAssetUrl(ref: string, base: string | null): string | null {
  const value = ref.trim();
  if (!value) return null;
  if (RESERVED_SCHEMES.test(value) || value.startsWith('#')) return null;
  if (/^https?:\/\//i.test(value)) return value;
  if (!base) return null;
  try {
    return new URL(value, base).href;
  } catch {
    return null;
  }
}

/** 提取 CSS 中所有可解析的资源引用（去重，保留原始写法） */
export function extractCssUrls(css: string): string[] {
  const found = new Set<string>();
  for (const match of css.matchAll(CSS_URL_PATTERN)) {
    const raw = match[2]?.trim();
    if (!raw) continue;
    if (RESERVED_SCHEMES.test(raw) || raw.startsWith('#')) continue;
    found.add(raw);
  }
  return [...found];
}

/** 用解析函数重写 CSS 中的 url(...)；返回 null 表示保持原样 */
export function applyCssUrlMap(css: string, resolve: (url: string) => string | null): string {
  return css.replace(CSS_URL_PATTERN, (full, _quote: string, url: string) => {
    const next = resolve(url.trim());
    return next ? `url("${next}")` : full;
  });
}

export function getAttribute(tag: string, name: string): string | null {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = pattern.exec(tag);
  if (!match) return null;
  return match[2] ?? match[3] ?? match[4] ?? null;
}

export function setAttribute(tag: string, name: string, value: string): string {
  const escaped = value.replace(/"/g, '&quot;');
  const pattern = new RegExp(`(\\b${name}\\s*=\\s*)("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  if (pattern.test(tag)) {
    return tag.replace(pattern, (_full, prefix: string) => `${prefix}"${escaped}"`);
  }
  return tag.replace(/\/?>$/, (tail) => ` ${name}="${escaped}"${tail}`);
}

export function removeAttribute(tag: string, name: string): string {
  const pattern = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|[^\\s>]+)`, 'gi');
  return tag.replace(pattern, '');
}

/** 顺序执行异步替换；handler 返回 null 表示保留原文 */
async function rewriteAsync(
  html: string,
  pattern: RegExp,
  handler: (match: RegExpExecArray) => Promise<string | null>,
): Promise<string> {
  const chunks: string[] = [];
  let cursor = 0;
  pattern.lastIndex = 0;
  let match = pattern.exec(html);
  while (match) {
    const replacement = await handler(match);
    if (replacement !== null) {
      chunks.push(html.slice(cursor, match.index), replacement);
      cursor = match.index + match[0].length;
    }
    match = pattern.exec(html);
  }
  chunks.push(html.slice(cursor));
  return chunks.join('');
}

function classifyUrlKind(url: string): InlineAssetKind {
  const mime = guessMimeFromUrl(url);
  if (!mime) return 'image';
  if (mime.startsWith('font/') || mime === 'application/vnd.ms-fontobject') return 'font';
  return 'image';
}

interface PassResolver {
  /** 资源 → data URI；返回 null 表示保留原样 */
  asset: (url: string, kind: InlineAssetKind) => Promise<string | null>;
  /** 外链样式表 → CSS 原文；返回 null 表示保留 <link> */
  stylesheet: (url: string) => Promise<string | null>;
}

/** 把 CSS 里的 url(...) 交给 resolver 解析；只在确实有替换时返回新文本 */
async function inlineCss(css: string, base: string | null, resolver: PassResolver): Promise<string> {
  const refs = extractCssUrls(css);
  if (refs.length === 0) return css;

  const resolvedMap = new Map<string, string>();
  for (const ref of refs) {
    const absolute = resolveAssetUrl(ref, base);
    if (!isInlinableUrl(absolute)) continue;
    const dataUri = await resolver.asset(absolute, classifyUrlKind(absolute));
    if (dataUri) resolvedMap.set(ref, dataUri);
  }
  if (resolvedMap.size === 0) return css;
  return applyCssUrlMap(css, (url) => resolvedMap.get(url) ?? null);
}

/**
 * 执行全部改写遍。
 *
 * 同一个函数被调用两次：第一次只用来「发现依赖」（resolver 返回 null，产物丢弃），
 * 第二次才真正写入 data URI。这样扫描逻辑只有一份，不会出现「统计口径」与
 * 「改写口径」不一致的问题。
 */
async function runPasses(rawHtml: string, resolver: PassResolver): Promise<string> {
  let html = rawHtml;

  // 0. 外链脚本 → data URI（保持可执行，且离线可用）
  html = await rewriteAsync(html, /<script\b[^>]*>/gi, async (match) => {
    const tag = match[0];
    const src = getAttribute(tag, 'src');
    if (!isInlinableUrl(src)) return null;
    const dataUri = await resolver.asset(src, 'script');
    return dataUri ? setAttribute(tag, 'src', dataUri) : null;
  });

  // 1. 遮蔽脚本原文，后续文本改写不再触碰 JS
  const scripts: string[] = [];
  html = html.replace(/<script\b[\s\S]*?<\/script>/gi, (full) => {
    scripts.push(full);
    return `${SCRIPT_MASK_PREFIX}${scripts.length - 1}${SCRIPT_MASK_SUFFIX}`;
  });

  // 2. 外链样式表 → 内联 <style>（记录基准地址，供相对字体/图片解析）
  html = await rewriteAsync(html, /<link\b[^>]*>/gi, async (match) => {
    const tag = match[0];
    if (!/\brel\s*=\s*["']?stylesheet/i.test(tag)) return null;
    const href = getAttribute(tag, 'href');
    if (!isInlinableUrl(href)) return null;

    const css = await resolver.stylesheet(href);
    if (!css) return null;
    return `<style data-curio-base="${href.replace(/"/g, '&quot;')}">${css}</style>`;
  });

  // 3. 所有 <style>（含刚内联进来的）中的字体/图片引用 → data URI
  html = await rewriteAsync(html, /<style\b([^>]*)>([\s\S]*?)<\/style>/gi, async (match) => {
    const attrs = match[1] ?? '';
    const css = match[2] ?? '';
    const base = getAttribute(attrs, 'data-curio-base');
    const next = await inlineCss(css, base, resolver);
    if (next === css) return null;
    return `<style${attrs}>${next}</style>`;
  });

  // 4. 行内 style 属性中的 background-image 等引用
  html = await rewriteAsync(
    html,
    /<[a-zA-Z][^>]*\bstyle\s*=\s*("[^"]*"|'[^']*')[^>]*>/g,
    async (match) => {
      const tag = match[0];
      const declaration = getAttribute(tag, 'style');
      if (!declaration || !declaration.includes('url(')) return null;
      const next = await inlineCss(declaration, null, resolver);
      if (next === declaration) return null;
      return setAttribute(tag, 'style', next);
    },
  );

  // 5. <img src> → data URI；同时移除 srcset（否则会覆盖已内联的 src）
  html = await rewriteAsync(html, /<img\b[^>]*>/gi, async (match) => {
    let tag = match[0];
    const src = getAttribute(tag, 'src');
    if (!isInlinableUrl(src)) return null;
    const dataUri = await resolver.asset(src, 'image');
    if (!dataUri) return null;
    tag = setAttribute(tag, 'src', dataUri);
    tag = removeAttribute(tag, 'srcset');
    return tag;
  });

  // 6. 清理内联标记，避免污染工件 DOM
  html = html.replace(
    /<style\b([^>]*)\sdata-curio-base\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)([^>]*)>/gi,
    (_full, before: string, _value: string, after: string) => `<style${before}${after}>`,
  );

  // 7. 还原脚本
  html = html.replace(
    new RegExp(`${SCRIPT_MASK_PREFIX}(\\d+)${SCRIPT_MASK_SUFFIX}`, 'g'),
    (_full, index: string) => scripts[Number(index)] ?? '',
  );

  return html;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

async function fetchCssText(
  url: string,
  loadAsset: (url: string) => Promise<Blob | null>,
): Promise<string | null> {
  try {
    const blob = await loadAsset(url);
    if (!blob) return null;
    return await blob.text();
  } catch {
    return null;
  }
}

export const DocumentInliner = {
  async compile(
    rawHtml: string,
    options: CompileOptions = {},
  ): Promise<{ html: string; report: InlineReport }> {
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_INLINE_BYTES;
    const loadAsset = options.loadAsset ?? ((url: string) => AssetCacheEngine.fetchAsset(url));

    const report: InlineReport = {
      phase: 'discover',
      processed: 0,
      total: 0,
      inlined: 0,
      skipped: [],
      overflowed: false,
      bytes: 0,
    };

    const notify = () => options.onProgress?.({ ...report, skipped: [...report.skipped] });

    /** 依赖清单：URL → 类型，插入顺序即处理顺序 */
    const discovered = new Map<string, InlineAssetKind>();
    /** 已抓取的外链样式表原文；null 表示抓取失败 */
    const cssText = new Map<string, string | null>();
    /** 预算内成功内联的样式表原文 */
    const inlinedCss = new Map<string, string>();
    /** 预算内成功内联的资源 data URI */
    const dataUris = new Map<string, string>();

    const remember = (url: string, kind: InlineAssetKind) => {
      if (discovered.has(url)) return;
      discovered.set(url, kind);
      report.processed = discovered.size;
      notify();
    };

    const skip = (url: string, kind: InlineAssetKind, reason: InlineSkipReason) => {
      report.skipped.push({ url, kind, reason });
    };

    const charge = (bytes: number): boolean => {
      if (report.bytes + bytes > maxBytes) {
        report.overflowed = true;
        return false;
      }
      report.bytes += bytes;
      return true;
    };

    // ── 阶段一：解析依赖。resolver 只登记 URL，不产生任何改写 ──
    await runPasses(rawHtml, {
      asset: async (url, kind) => {
        remember(url, kind);
        return null;
      },
      stylesheet: async (url) => {
        remember(url, 'stylesheet');
        if (!cssText.has(url)) {
          cssText.set(url, await fetchCssText(url, loadAsset));
        }
        // 返回原文，好让 <style> 里的 url() 在下一遍被登记进依赖清单
        return cssText.get(url) ?? null;
      },
    });

    if (discovered.size === 0) {
      report.phase = 'done';
      notify();
      return { html: rawHtml, report };
    }

    // ── 阶段二：内联。总数为固定值，进度从此可确定 ──
    report.phase = 'inline';
    report.total = discovered.size;
    report.processed = 0;
    notify();

    for (const [url, kind] of discovered) {
      if (kind === 'stylesheet') {
        const css = cssText.get(url) ?? null;
        if (!css) {
          skip(url, kind, 'fetch-failed');
        } else if (!charge(byteLength(css))) {
          skip(url, kind, 'budget-exceeded');
        } else {
          inlinedCss.set(url, css);
          report.inlined++;
        }
      } else {
        let blob: Blob | null = null;
        try {
          blob = await loadAsset(url);
        } catch {
          blob = null;
        }

        if (!blob) {
          skip(url, kind, 'fetch-failed');
        } else if (!charge(blob.size)) {
          skip(url, kind, 'budget-exceeded');
        } else {
          dataUris.set(url, await blobToDataUri(blob, guessMimeFromUrl(url)));
          report.inlined++;
        }
      }

      report.processed++;
      notify();
    }

    // ── 阶段三：改写。样式表与图片均已就绪，不再触网 ──
    const html = await runPasses(rawHtml, {
      asset: async (url) => dataUris.get(url) ?? null,
      stylesheet: async (url) => inlinedCss.get(url) ?? null,
    });

    report.phase = 'done';
    notify();
    return { html, report };
  },
};
