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

export interface InlineReport {
  /** 探测到的唯一外链资源数 */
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

export const DocumentInliner = {
  async compile(
    rawHtml: string,
    options: CompileOptions = {},
  ): Promise<{ html: string; report: InlineReport }> {
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_INLINE_BYTES;
    const loadAsset = options.loadAsset ?? ((url: string) => AssetCacheEngine.fetchAsset(url));

    const report: InlineReport = {
      total: 0,
      inlined: 0,
      skipped: [],
      overflowed: false,
      bytes: 0,
    };

    const seen = new Set<string>();
    const dataUriCache = new Map<string, string | null>();
    const textCache = new Map<string, string | null>();

    const notify = () => options.onProgress?.({ ...report, skipped: [...report.skipped] });

    const noteSeen = (url: string) => {
      if (seen.has(url)) return;
      seen.add(url);
      report.total++;
    };

    const skip = (url: string, kind: InlineAssetKind, reason: InlineSkipReason) => {
      report.skipped.push({ url, kind, reason });
      notify();
    };

    const charge = (bytes: number): boolean => {
      if (report.bytes + bytes > maxBytes) {
        report.overflowed = true;
        return false;
      }
      report.bytes += bytes;
      return true;
    };

    const inlineAsset = async (url: string, kind: InlineAssetKind): Promise<string | null> => {
      noteSeen(url);
      if (dataUriCache.has(url)) return dataUriCache.get(url) ?? null;

      let blob: Blob | null = null;
      try {
        blob = await loadAsset(url);
      } catch {
        blob = null;
      }

      if (!blob) {
        dataUriCache.set(url, null);
        skip(url, kind, 'fetch-failed');
        return null;
      }

      if (!charge(blob.size)) {
        dataUriCache.set(url, null);
        skip(url, kind, 'budget-exceeded');
        return null;
      }

      const dataUri = await blobToDataUri(blob, guessMimeFromUrl(url));
      dataUriCache.set(url, dataUri);
      report.inlined++;
      notify();
      return dataUri;
    };

    const loadCssText = async (url: string): Promise<string | null> => {
      if (textCache.has(url)) return textCache.get(url) ?? null;
      let blob: Blob | null = null;
      try {
        blob = await loadAsset(url);
      } catch {
        blob = null;
      }
      if (!blob) {
        textCache.set(url, null);
        return null;
      }
      if (!charge(blob.size)) {
        textCache.set(url, null);
        report.overflowed = true;
        return null;
      }
      const text = await blob.text();
      textCache.set(url, text);
      return text;
    };

    const inlineCss = async (css: string, base: string | null): Promise<string> => {
      const refs = extractCssUrls(css);
      if (refs.length === 0) return css;

      const resolvedMap = new Map<string, string>();
      for (const ref of refs) {
        const absolute = resolveAssetUrl(ref, base);
        if (!isInlinableUrl(absolute)) continue;
        const dataUri = await inlineAsset(absolute, classifyUrlKind(absolute));
        if (dataUri) resolvedMap.set(ref, dataUri);
      }
      if (resolvedMap.size === 0) return css;
      return applyCssUrlMap(css, (url) => resolvedMap.get(url) ?? null);
    };

    let html = rawHtml;

    // 0. 外链脚本 → data URI（保持可执行，且离线可用）
    html = await rewriteAsync(html, /<script\b[^>]*>/gi, async (match) => {
      const tag = match[0];
      const src = getAttribute(tag, 'src');
      if (!isInlinableUrl(src)) return null;
      const dataUri = await inlineAsset(src, 'script');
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

      noteSeen(href);
      const css = await loadCssText(href);
      if (!css) {
        skip(href, 'stylesheet', 'fetch-failed');
        return null;
      }
      report.inlined++;
      notify();
      return `<style data-curio-base="${href.replace(/"/g, '&quot;')}">${css}</style>`;
    });

    // 3. 所有 <style>（含刚内联进来的）中的字体/图片引用 → data URI
    html = await rewriteAsync(html, /<style\b([^>]*)>([\s\S]*?)<\/style>/gi, async (match) => {
      const attrs = match[1] ?? '';
      const css = match[2] ?? '';
      const base = getAttribute(attrs, 'data-curio-base');
      const next = await inlineCss(css, base);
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
        const next = await inlineCss(declaration, null);
        if (next === declaration) return null;
        return setAttribute(tag, 'style', next);
      },
    );

    // 5. <img src> → data URI；同时移除 srcset（否则会覆盖已内联的 src）
    html = await rewriteAsync(html, /<img\b[^>]*>/gi, async (match) => {
      let tag = match[0];
      const src = getAttribute(tag, 'src');
      if (!isInlinableUrl(src)) return null;
      const dataUri = await inlineAsset(src, 'image');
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

    if (seen.size === 0) {
      return { html: rawHtml, report };
    }

    notify();
    return { html, report };
  },
};
