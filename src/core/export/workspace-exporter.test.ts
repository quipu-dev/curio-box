import { exportWorkspaceAsZip } from '@/core/export/workspace-exporter';
import { MemoryDirectoryHandle } from '@/test/mock-fs';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

async function unzipWorkspace(blob: Blob): Promise<Record<string, string>> {
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  return Object.fromEntries(
    Object.entries(files).map(([path, data]) => [path, new TextDecoder().decode(data)]),
  );
}

describe('exportWorkspaceAsZip', () => {
  it('空工作区抛错', async () => {
    const root = new MemoryDirectoryHandle('root');
    await expect(
      exportWorkspaceAsZip(root as unknown as FileSystemDirectoryHandle),
    ).rejects.toThrow('工作区为空，暂无可导出的内容');
  });

  it('递归收集根目录与 .gallery 下的所有文件，保留相对路径', async () => {
    const root = new MemoryDirectoryHandle('root');
    await root.addFile('fluid.html', '<html>fluid</html>');
    await root.addFile('.gallery/artifacts/art_1/meta.json', '{"id":"art_1"}');
    await root.addFile('.gallery/artifacts/art_1/snapshots/rev-0001.snapshot', 'let a = 1;');

    const progress: string[] = [];
    const files = await unzipWorkspace(
      await exportWorkspaceAsZip(root as unknown as FileSystemDirectoryHandle, (msg) =>
        progress.push(msg),
      ),
    );

    expect(Object.keys(files).sort()).toEqual([
      '.gallery/artifacts/art_1/meta.json',
      '.gallery/artifacts/art_1/snapshots/rev-0001.snapshot',
      'fluid.html',
    ]);
    expect(files['fluid.html']).toBe('<html>fluid</html>');
    expect(progress.some((msg) => msg.includes('正在打包'))).toBe(true);
  });
});
