// @vitest-environment jsdom
import {
  AssetCacheEngine,
  type ExternalAsset,
  getAssetDisplayName,
} from '@/core/engine/asset-cache';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeCache {
  match: (url: string) => Promise<Response | undefined>;
  put: (url: string, response: Response) => Promise<void>;
}

/**
 * jsdom 的 FileReader 只接受 jsdom Blob，而 Node 的 Response.blob() 返回 Node Blob。
 * 两个实现混用时在并行测试里会偶发 TypeError；测试侧用 arrayBuffer 做等价读取。
 */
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

function installFakeCaches(): Map<string, Response> {
  const store = new Map<string, Response>();
  const cache: FakeCache = {
    match: async (url) => store.get(url),
    put: async (url, response) => {
      store.set(url, response);
    },
  };
  vi.stubGlobal('caches', {
    open: async () => cache,
    delete: async () => true,
  });
  return store;
}

describe('getAssetDisplayName', () => {
  it('Google Fonts 提取 family 并剥离 query', () => {
    expect(
      getAssetDisplayName(
        'https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@400&family=Inter&display=swap',
      ),
    ).toBe('Google Fonts: Noto Sans SC, Inter');
    expect(getAssetDisplayName('https://fonts.googleapis.com/css2?display=swap')).toBe(
      'Google Fonts 字体库',
    );
  });

  it('有扩展名时显示文件名，无扩展名时显示 host + path', () => {
    expect(getAssetDisplayName('https://cdn.example.com/lib/three.min.js?v=1')).toBe(
      'three.min.js',
    );
    expect(getAssetDisplayName('https://cdn.example.com/api/module')).toBe(
      'cdn.example.com/api/module',
    );
  });

  it('非法 URL 回退到末段', () => {
    expect(getAssetDisplayName('not a url/asset.js')).toBe('asset.js');
  });
});

describe('detectExternalAssets', () => {
  it('只嗅探 http(s) script 与 stylesheet link，忽略本地资源与非样式 link', () => {
    const html = `
      <script src="https://cdn.example/a.js"></script>
      <script src='http://cdn.example/b.js?x=1'></script>
      <script src="/local.js"></script>
      <link rel="stylesheet" href="https://cdn.example/a.css">
      <link rel="icon" href="https://cdn.example/icon.png">
      <link rel="stylesheet" href="//cdn.example/protocol-relative.css">
    `;

    const assets = AssetCacheEngine.detectExternalAssets(html);

    expect(assets).toEqual<ExternalAsset[]>([
      { url: 'https://cdn.example/a.js', type: 'script', status: 'pending' },
      { url: 'http://cdn.example/b.js?x=1', type: 'script', status: 'pending' },
      { url: 'https://cdn.example/a.css', type: 'style', status: 'pending' },
    ]);
  });
});

describe('resolveAndWarmupHtml', () => {
  beforeEach(() => {
    vi.stubGlobal('FileReader', BlobFileReader);
    installFakeCaches();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('无外链时原样返回，不触碰缓存与网络', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const result = await AssetCacheEngine.resolveAndWarmupHtml('<div>local</div>');

    expect(result.resolvedHtml).toBe('<div>local</div>');
    expect(result.stats).toEqual({ total: 0, cached: 0, assets: [] });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('已缓存 script 原位替换为 Base64 Data URI，包含 $ 的 URL 也能精确匹配', async () => {
    const store = installFakeCaches();
    const url = 'https://cdn.example/lib$1.js?x=1';
    store.set(
      url,
      new Response('window.cached = true;', {
        status: 200,
        headers: { 'content-type': 'application/javascript' },
      }),
    );

    const html = `<script src="${url}"></script>`;
    const result = await AssetCacheEngine.resolveAndWarmupHtml(html);

    expect(result.stats.total).toBe(1);
    expect(result.stats.cached).toBe(1);
    expect(result.resolvedHtml).not.toContain(url);
    expect(result.resolvedHtml).toMatch(/src="data:application\/javascript;base64,/);
    expect(result.resolvedHtml).toContain('</script>');
  });

  it('已缓存 stylesheet 同样替换，未缓存资源保留原标签并标记 pending', async () => {
    const store = installFakeCaches();
    const cachedCss = 'https://cdn.example/a.css';
    const pendingJs = 'https://cdn.example/pending.js';
    store.set(
      cachedCss,
      new Response('body{color:red}', {
        status: 200,
        headers: { 'content-type': 'text/css' },
      }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('offline'))),
    );

    const html = `<link rel="stylesheet" href="${cachedCss}"><script src="${pendingJs}"></script>`;
    const result = await AssetCacheEngine.resolveAndWarmupHtml(html);

    expect(result.stats.cached).toBe(1);
    expect(result.stats.assets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ url: cachedCss, type: 'style', status: 'cached' }),
        expect.objectContaining({ url: pendingJs, type: 'script', status: 'pending' }),
      ]),
    );
    expect(result.resolvedHtml).toContain('data:text/css;base64,');
    expect(result.resolvedHtml).toContain(pendingJs);
  });

  it('直连失败时降级到本地代理，并写入缓存', async () => {
    installFakeCaches();
    const url = 'https://cdn.example/proxied.js';
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('CORS'))
      .mockResolvedValueOnce(
        new Response('console.log("proxy")', {
          status: 200,
          headers: { 'content-type': 'application/javascript; charset=utf-8' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(AssetCacheEngine.cacheAsset(url)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenNthCalledWith(1, url, { mode: 'cors' });
    expect(fetchMock).toHaveBeenNthCalledWith(2, `/__curio_proxy__?url=${encodeURIComponent(url)}`);
    await expect(AssetCacheEngine.isCached(url)).resolves.toBe(true);
  });

  it('Cache Storage 不可用时优雅降级而不是抛错', async () => {
    vi.unstubAllGlobals();
    // jsdom 默认没有 caches；isCached/cacheAsset 应返回 false 而不是抛错。
    await expect(AssetCacheEngine.isCached('https://cdn.example/a.js')).resolves.toBe(false);
    await expect(AssetCacheEngine.cacheAsset('https://cdn.example/a.js')).resolves.toBe(false);
  });
});
