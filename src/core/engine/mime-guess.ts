/**
 * 基于 URL 路径扩展名推测 MIME。
 * 仅用于「响应缺少 content-type」时的兜底，不参与内容嗅探。
 */

const MIME_BY_EXTENSION: Record<string, string> = {
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  css: 'text/css',
  js: 'application/javascript',
  mjs: 'application/javascript',
  json: 'application/json',
};

export function guessMimeFromUrl(url: string): string | null {
  try {
    const path = new URL(url, 'https://curio.invalid').pathname;
    const dot = path.lastIndexOf('.');
    if (dot < 0) return null;
    const ext = path.slice(dot + 1).toLowerCase();
    return MIME_BY_EXTENSION[ext] ?? null;
  } catch {
    return null;
  }
}
