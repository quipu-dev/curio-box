import { MetaSealEngine } from '@/core/engine/meta-seal';
import { exportAlbumAsZip } from '@/core/export/album-exporter';
import { makeArtifact, makeManualAlbum, makeSmartAlbum } from '@/test/fixtures';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

async function unzipAlbum(blob: Blob): Promise<Record<string, string>> {
  const buffer = new Uint8Array(await blob.arrayBuffer());
  const files = unzipSync(buffer);
  return Object.fromEntries(
    Object.entries(files).map(([path, data]) => [path, new TextDecoder().decode(data)]),
  );
}

describe('exportAlbumAsZip', () => {
  it('空画册直接抛错，不生成空 ZIP', async () => {
    const album = makeManualAlbum({ items: [] });
    await expect(exportAlbumAsZip(album, [])).rejects.toThrow('画册中没有可导出的有效工件');
  });

  it('生成可解压的 ZIP，包含带符印工件、album.json 与 index.html', async () => {
    const album = makeManualAlbum({
      title: '流体/专题',
      items: [{ artifactId: 'art_1' }],
    });
    const artifact = makeArtifact({
      id: 'art_1',
      name: '流体',
      filename: 'fluid.html',
      tags: ['形态:webgl'],
      sourceCode: '<!DOCTYPE html><html><body>fluid</body></html>',
    });

    const blob = await exportAlbumAsZip(album, [artifact]);
    const files = await unzipAlbum(blob);

    const paths = Object.keys(files);
    expect(paths).toContain('流体_专题/artifacts/fluid.html');
    expect(paths).toContain('流体_专题/album.json');
    expect(paths).toContain('流体_专题/index.html');

    const html = files['流体_专题/artifacts/fluid.html'];
    expect(html).toContain('<!--@curio');
    expect(html).toContain('形态:webgl');
    expect(MetaSealEngine.extract(html)?.tags).toEqual(['形态:webgl']);

    const albumJson = JSON.parse(files['流体_专题/album.json']);
    expect(albumJson.id).toBe(album.id);
    expect(albumJson.items).toEqual([{ artifactId: 'art_1' }]);

    expect(files['流体_专题/index.html']).toContain('离线策展画册');
  });

  it('智能画册按 query 解析后导出，未匹配工件不会进入 ZIP', async () => {
    const album = makeSmartAlbum({ query: '形态:webgl', title: '智能画册' });
    const webgl = makeArtifact({
      id: 'art_webgl',
      filename: 'webgl.html',
      tags: ['形态:webgl'],
      sourceCode: '<html><body>webgl</body></html>',
    });
    const canvas = makeArtifact({
      id: 'art_canvas',
      filename: 'canvas.html',
      tags: ['形态:canvas'],
      sourceCode: '<html><body>canvas</body></html>',
    });

    const files = await unzipAlbum(await exportAlbumAsZip(album, [webgl, canvas]));

    expect(Object.keys(files)).toContain('智能画册/artifacts/webgl.html');
    expect(Object.keys(files)).not.toContain('智能画册/artifacts/canvas.html');
  });

  it('离线查看器完整转义标题/描述，并安全嵌入含 </script> 的工件名', async () => {
    const album = makeManualAlbum({
      title: '恶意 </script><script>alert("title")</script>',
      description: '<img src=x onerror=alert(1)> & "quote"',
      items: [{ artifactId: 'art_x' }],
    });
    const artifact = makeArtifact({
      id: 'art_x',
      name: '</script><script>alert("name")</script>',
      filename: 'x.html',
      sourceCode: '<html><body>x</body></html>',
    });

    const files = await unzipAlbum(await exportAlbumAsZip(album, [artifact]));
    const indexKey = Object.keys(files).find((path) => path.endsWith('/index.html'));
    expect(indexKey).toBeDefined();
    const viewer = files[indexKey as string];

    // 标题与描述在 HTML 文本节点中已被实体化。
    expect(viewer).toContain(
      '&lt;/script&gt;&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;',
    );
    expect(viewer).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quote&quot;');

    // 内联 JSON 中的 </script> 已转为 \u003c/script\u003e，HTML 解析器不会提前闭合脚本。
    expect(viewer).not.toContain('"name":"</script>');
    expect(viewer).toContain('\\u003c/script\\u003e');
    expect(viewer).not.toContain('<script>alert("name")</script>');

    // 条目名通过 textContent 渲染，不再走 innerHTML。
    expect(viewer).not.toContain('label.innerHTML');
  });

  it('画册标题中的非法路径字符被替换，且进度回调可见', async () => {
    const album = makeManualAlbum({
      title: 'a/b:c*?"<>|',
      items: [{ artifactId: 'art_1' }],
    });
    const artifact = makeArtifact({
      id: 'art_1',
      filename: 'x.html',
      sourceCode: '<html><body>x</body></html>',
    });
    const progress: string[] = [];

    const files = await unzipAlbum(
      await exportAlbumAsZip(album, [artifact], (msg) => progress.push(msg)),
    );
    const paths = Object.keys(files);

    expect(paths.every((path) => !/[\\/:*?"<>|]/.test(path.split('/')[0]))).toBe(true);
    expect(paths).toContain('a_b_c______/index.html');
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.some((msg) => msg.includes('正在打包'))).toBe(true);
  });

  it('不修改传入的工件对象，也不把符印写回 sourceCode', async () => {
    const album = makeManualAlbum({ items: [{ artifactId: 'art_1' }] });
    const artifact = makeArtifact({
      id: 'art_1',
      filename: 'x.html',
      sourceCode: '<html><body>pure</body></html>',
    });
    const original = artifact.sourceCode;

    await exportAlbumAsZip(album, [artifact]);

    expect(artifact.sourceCode).toBe(original);
    expect(artifact.sourceCode).not.toContain('<!--@curio');
  });
});
