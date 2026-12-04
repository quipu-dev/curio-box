// @vitest-environment jsdom
import {
  DocumentInliner,
  type InlineReport,
  applyCssUrlMap,
  extractCssUrls,
  getAttribute,
  guessMimeFromUrl,
  isInlinableUrl,
  pruneFontFaceSources,
  removeAttribute,
  resolveAssetUrl,
  setAttribute,
} from '@/core/engine/document-inliner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class BlobFileReader {
  public result: string | ArrayBuffer | null = null;
  public onloadend: (() => void) | null = null;
  public onerror: ((error: unknown) => void) | null = null;

  async readAsDataURL(blob: Blob): Promise<void> {
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (const byte of bytes) {
        binary += String.fromCharCode(byte);
      }
      this.result = `data:${blob.type || 'application/octet-stream'};base64,${btoa(binary)}`;
      this.onloadend?.();
    } catch (error) {
      this.onerror?.(error);
    }
  }
}

function assetLoader(assets: Record<string, { body: string; type: string }>) {
  return vi.fn(async (url: string) => {
    const asset = assets[url];
    if (!asset) return null;
    return new Blob([asset.body], { type: asset.type });
  });
}

describe('URL 判定', () => {
  it('只认绝对 http(s) 外链', () => {
    expect(isInlinableUrl('https://cdn.example/a.png')).toBe(true);
    expect(isInlinableUrl('http://cdn.example/a.png')).toBe(true);
    expect(isInlinableUrl('data:image/png;base64,AAA')).toBe(false);
    expect(isInlinableUrl('blob:https://x/y')).toBe(false);
    expect(isInlinableUrl('/local.png')).toBe(false);
    expect(isInlinableUrl(null)).toBe(false);
  });

  it('相对引用按基准地址解析，无基准时放弃', () => {
    expect(resolveAssetUrl('fonts/a.woff2', 'https://cdn.example/css/main.css')).toBe(
      'https://cdn.example/css/fonts/a.woff2',
    );
    expect(resolveAssetUrl('./a.png', 'https://cdn.example/css/main.css')).toBe(
      'https://cdn.example/css/a.png',
    );
    expect(resolveAssetUrl('fonts/a.woff2', null)).toBeNull();
    expect(resolveAssetUrl('data:image/png;base64,AAA', 'https://cdn.example/a.css')).toBeNull();
  });

  it('按扩展名推测 MIME', () => {
    expect(guessMimeFromUrl('https://x/a.woff2?v=1')).toBe('font/woff2');
    expect(guessMimeFromUrl('https://x/a.png')).toBe('image/png');
    expect(guessMimeFromUrl('https://x/a')).toBeNull();
  });
});

describe('CSS 引用处理', () => {
  it('提取并去重，跳过 data URI 与锚点', () => {
    const css =
      '@font-face{src:url(a.woff2)} .x{background:url("a.woff2")} .y{background:url(#grad)} .z{background:url(data:image/png;base64,AA)}';
    expect(extractCssUrls(css)).toEqual(['a.woff2']);
  });

  it('只替换解析成功的引用，其余保持原样', () => {
    const css = "a{background:url('a.png')} b{background:url(b.png)}";
    const next = applyCssUrlMap(css, (url) =>
      url === 'a.png' ? 'data:image/png;base64,AAA' : null,
    );
    expect(next).toContain('url("data:image/png;base64,AAA")');
    expect(next).toContain('url(b.png)');
  });
});

describe('标签属性工具', () => {
  it('读写删属性，并转义双引号', () => {
    const tag = '<img class="x" src="https://a/b.png">';
    expect(getAttribute(tag, 'src')).toBe('https://a/b.png');
    const next = setAttribute(tag, 'src', 'data:x;base64,"A"');
    expect(next).toContain('src="data:x;base64,&quot;A&quot;"');
    expect(removeAttribute('<img src="a" srcset="b 1x">', 'srcset')).toBe('<img src="a">');
  });
});

describe('DocumentInliner.compile', () => {
  beforeEach(() => {
    vi.stubGlobal('FileReader', BlobFileReader);
    DocumentInliner.clearCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('没有外链时原样返回', async () => {
    const load = vi.fn(async () => null);
    const { html, report } = await DocumentInliner.compile('<div>local</div>', { loadAsset: load });
    expect(html).toBe('<div>local</div>');
    expect(report.total).toBe(0);
    expect(load).not.toHaveBeenCalled();
  });

  it('外链样式表展开为 <style>，其中的相对字体与图片一并内联', async () => {
    const load = assetLoader({
      'https://cdn.example/css/main.css': {
        body: '@font-face{font-family:X;src:url(fonts/x.woff2)} .bg{background:url(./bg.png)}',
        type: 'text/css',
      },
      'https://cdn.example/css/fonts/x.woff2': { body: 'FONT', type: 'font/woff2' },
      'https://cdn.example/css/bg.png': { body: 'PNG', type: 'image/png' },
    });

    const html =
      '<html><head><link rel="stylesheet" href="https://cdn.example/css/main.css"></head></html>';
    const result = await DocumentInliner.compile(html, { loadAsset: load });

    expect(result.html).not.toContain('<link');
    expect(result.html).toContain('<style>');
    expect(result.html).toContain('data:font/woff2;base64,');
    expect(result.html).toContain('data:image/png;base64,');
    expect(result.report.total).toBe(3);
    expect(result.report.inlined).toBe(3);
    expect(result.html).not.toContain('data-curio-base');
  });

  it('脚本原文不会被文本改写误伤', async () => {
    const load = assetLoader({
      'https://cdn.example/logo.png': { body: 'PNG', type: 'image/png' },
    });
    const script = 'const tpl = `<img src="https://cdn.example/logo.png">`;';

    const html = `<html><head><script>${script}</script></head><body><img src="https://cdn.example/logo.png"></body></html>`;
    const result = await DocumentInliner.compile(html, { loadAsset: load });

    expect(result.html).toContain(script);
    expect(result.html.match(/data:image\/png;base64,/g)?.length).toBe(1);
  });

  it('超出预算时跳过该资源并保留原标签', async () => {
    const load = assetLoader({
      'https://cdn.example/big.png': { body: 'X'.repeat(2048), type: 'image/png' },
    });
    const html = '<img src="https://cdn.example/big.png">';
    const result = await DocumentInliner.compile(html, { loadAsset: load, maxBytes: 64 });

    expect(result.html).toBe(html);
    expect(result.report.overflowed).toBe(true);
    expect(result.report.skipped[0]).toMatchObject({ reason: 'budget-exceeded' });
  });

  it('抓取失败时保留原标签并记录原因', async () => {
    const load = vi.fn(async () => null);
    const html = '<img src="https://cdn.example/gone.png">';
    const result = await DocumentInliner.compile(html, { loadAsset: load });

    expect(result.html).toBe(html);
    expect(result.report.total).toBe(1);
    expect(result.report.skipped[0]).toMatchObject({ reason: 'fetch-failed' });
  });

  it('img 内联后移除 srcset，data URI 不被重复抓取', async () => {
    const load = assetLoader({
      'https://cdn.example/logo.png': { body: 'PNG', type: 'image/png' },
    });
    const html =
      '<img src="https://cdn.example/logo.png" srcset="https://cdn.example/logo2.png 2x">' +
      '<img src="data:image/png;base64,AAAA">';
    const result = await DocumentInliner.compile(html, { loadAsset: load });

    expect(result.html).not.toContain('srcset');
    expect(result.html).toContain('src="data:image/png;base64,');
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('进度上报', () => {
  beforeEach(() => {
    vi.stubGlobal('FileReader', BlobFileReader);
    DocumentInliner.clearCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('解析阶段不宣称总数，内联阶段分母固定且单调推进', async () => {
    const events: InlineReport[] = [];
    const html =
      '<html><head><link rel="stylesheet" href="https://cdn.example/css/main.css"></head>' +
      '<body><img src="https://cdn.example/logo.png"></body></html>';

    await DocumentInliner.compile(html, {
      loadAsset: assetLoader({
        ...{
          'https://cdn.example/css/main.css': {
            body: '@font-face{font-family:X;src:url(fonts/x.woff2)} .bg{background:url(bg.png)}',
            type: 'text/css',
          },
          'https://cdn.example/css/fonts/x.woff2': { body: 'FONT', type: 'font/woff2' },
          'https://cdn.example/css/bg.png': { body: 'PNG', type: 'image/png' },
        },
        'https://cdn.example/logo.png': { body: 'PNG', type: 'image/png' },
      }),
      onProgress: (report) => events.push(report),
    });

    expect(events[0].phase).toBe('discover');

    const discover = events.filter((event) => event.phase === 'discover');
    // 解析阶段依赖总数尚不可知，不能对外宣称分母
    expect(discover.every((event) => event.total === 0)).toBe(true);
    expect(discover[discover.length - 1].processed).toBe(4);

    const inline = events.filter((event) => event.phase === 'inline');
    expect(inline.length).toBeGreaterThan(1);
    // 进入内联后分母固定，不再「一上来就是 100%」
    expect(new Set(inline.map((event) => event.total))).toEqual(new Set([4]));
    expect(inline[0].processed).toBe(0);
    expect(
      inline.every((event, index) => index === 0 || event.processed > inline[index - 1].processed),
    ).toBe(true);

    const premature = inline.slice(0, -1).filter((event) => event.processed >= event.total);
    expect(premature).toEqual([]);
    expect(inline[inline.length - 1].processed).toBe(4);
    expect(inline[inline.length - 1].inlined).toBe(4);
  });
});

describe('字体格式剪枝', () => {
  it('同一字体面只保留最优格式，并保留 local() 回退', () => {
    const css =
      '@font-face{font-family:K;src:local("K"),url(fonts/K.woff2) format("woff2"),url(fonts/K.woff) format("woff"),url(fonts/K.ttf) format("truetype")}';
    const pruned = pruneFontFaceSources(css);

    expect(pruned).toContain('url(fonts/K.woff2)');
    expect(pruned).not.toContain('.woff)');
    expect(pruned).not.toContain('.ttf');
    expect(pruned).toContain('local("K")');
  });

  it('缺少 woff2 时降级到 woff；已内联 data URI 的块不动', () => {
    const css =
      '@font-face{font-family:K;src:url(fonts/K.woff) format("woff"),url(fonts/K.ttf) format("truetype")}' +
      '@font-face{font-family:L;src:url(data:font/woff2;base64,AAA) format("woff2"),url(fonts/L.woff) format("woff")}';
    const pruned = pruneFontFaceSources(css);

    expect(pruned).toContain('url(fonts/K.woff)');
    expect(pruned).not.toContain('.ttf');
    expect(pruned).toContain('url(data:font/woff2;base64,AAA)');
  });

  it('单格式与无 @font-face 的样式表保持原样', () => {
    const single = '@font-face{font-family:K;src:url(a.woff2) format("woff2")}';
    expect(pruneFontFaceSources(single)).toBe(single);
    expect(pruneFontFaceSources('.a{color:red}')).toBe('.a{color:red}');
  });

  it('编译时只抓取剪枝后的字体，不再拉取 woff/ttf', async () => {
    const load = assetLoader({
      'https://cdn.example/a.css': {
        body: '@font-face{src:url(K.woff2) format("woff2"),url(K.woff) format("woff"),url(K.ttf) format("truetype")}',
        type: 'text/css',
      },
      'https://cdn.example/K.woff2': { body: 'WOFF2', type: 'font/woff2' },
      'https://cdn.example/K.woff': { body: 'WOFF', type: 'font/woff' },
      'https://cdn.example/K.ttf': { body: 'TTF', type: 'font/ttf' },
    });

    const { report } = await DocumentInliner.compile(
      '<link rel="stylesheet" href="https://cdn.example/a.css">',
      { loadAsset: load },
    );

    expect(report.total).toBe(2); // 样式表 + 唯一的字体格式
    expect(report.inlined).toBe(2);
    const fetchedFonts = load.mock.calls
      .map(([url]) => url)
      .filter((url: string) => url.includes('K.'));
    expect(fetchedFonts).toEqual(['https://cdn.example/K.woff2']);
  });
});

describe('已编译文档缓存', () => {
  beforeEach(() => {
    vi.stubGlobal('FileReader', BlobFileReader);
    DocumentInliner.clearCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('同一份源码重复编译不再触网，并立即回到 done 阶段', async () => {
    const load = assetLoader({
      'https://cdn.example/logo.png': { body: 'PNG', type: 'image/png' },
    });
    const html = '<img src="https://cdn.example/logo.png">';

    const first = await DocumentInliner.compile(html, { loadAsset: load });
    expect(load).toHaveBeenCalledTimes(1);

    const events: InlineReport[] = [];
    const second = await DocumentInliner.compile(html, {
      loadAsset: load,
      onProgress: (report) => events.push(report),
    });

    expect(load).toHaveBeenCalledTimes(1);
    expect(second.html).toBe(first.html);
    expect(second.report.total).toBe(1);
    expect(events).toHaveLength(1);
    expect(events[0].phase).toBe('done');
  });
});
