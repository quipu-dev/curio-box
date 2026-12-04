import { WorkspaceRepository } from '@/core/storage/workspace-repository';
import { MemoryDirectoryHandle } from '@/test/mock-fs';
import type { WorkspaceMeta } from '@/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const idbMocks = vi.hoisted(() => ({
  loadWorkspaceMetaFromIDB: vi.fn(),
  persistWorkspaceMetaToIDB: vi.fn(),
}));

vi.mock('@/core/storage/idb', () => idbMocks);

const cachedMeta: WorkspaceMeta = {
  schemaVersion: 1,
  id: 'ws_cached',
  name: '缓存工作区',
  description: '来自 IndexedDB',
};

describe('WorkspaceRepository', () => {
  beforeEach(() => {
    idbMocks.loadWorkspaceMetaFromIDB.mockReset().mockResolvedValue(null);
    idbMocks.persistWorkspaceMetaToIDB.mockReset().mockResolvedValue(undefined);
  });

  it('无目录句柄时优先返回 IDB 缓存，否则返回演示工作区', async () => {
    const repo = new WorkspaceRepository();

    expect(await repo.loadWorkspaceMeta()).toEqual({
      schemaVersion: 1,
      id: 'ws_demo_sandbox',
      name: '演示陈列室 (内存沙箱)',
      description:
        '当前处于未关联本地目录的演示状态，关联物理文件夹后将自动创建 workspace.json 并实时落盘。',
    });

    idbMocks.loadWorkspaceMetaFromIDB.mockResolvedValue(cachedMeta);
    expect(await repo.loadWorkspaceMeta()).toEqual(cachedMeta);
  });

  it('首次挂载目录时自愈创建 .gallery/workspace.json，并以目录名作为默认名称', async () => {
    const root = new MemoryDirectoryHandle('我的工件库');
    const repo = new WorkspaceRepository();
    repo.setDirectoryHandle(root as unknown as FileSystemDirectoryHandle);

    const meta = await repo.loadWorkspaceMeta();

    expect(meta.id).toMatch(/^ws_/);
    expect(meta.name).toBe('我的工件库');
    expect(await root.hasFile('.gallery/workspace.json')).toBe(true);
    expect(JSON.parse(await root.readFile('.gallery/workspace.json'))).toEqual(meta);
    expect(idbMocks.persistWorkspaceMetaToIDB).toHaveBeenCalledWith(meta);
  });

  it('已有合法 workspace.json 时直接读取并刷新 IDB 缓存', async () => {
    const root = new MemoryDirectoryHandle('root');
    const existing: WorkspaceMeta = {
      schemaVersion: 1,
      id: 'ws_existing',
      name: '既有工作区',
      description: '不应被覆盖',
    };
    await root.addFile('.gallery/workspace.json', JSON.stringify(existing));

    const repo = new WorkspaceRepository();
    repo.setDirectoryHandle(root as unknown as FileSystemDirectoryHandle);

    expect(await repo.loadWorkspaceMeta('fallback')).toEqual(existing);
    expect(idbMocks.persistWorkspaceMetaToIDB).toHaveBeenCalledWith(existing);
  });

  it('workspace.json 损坏时自愈重建，并继承缓存中的稳定 id', async () => {
    const root = new MemoryDirectoryHandle('坏文件工作区');
    await root.addFile('.gallery/workspace.json', '{ not valid json');
    idbMocks.loadWorkspaceMetaFromIDB.mockResolvedValue(cachedMeta);

    const repo = new WorkspaceRepository();
    repo.setDirectoryHandle(root as unknown as FileSystemDirectoryHandle);

    const meta = await repo.loadWorkspaceMeta();

    expect(meta.id).toBe('ws_cached');
    expect(meta.name).toBe('坏文件工作区');
    expect(JSON.parse(await root.readFile('.gallery/workspace.json'))).toEqual(meta);
  });

  it('saveWorkspaceMeta 落盘到 .gallery 并同步 IDB', async () => {
    const root = new MemoryDirectoryHandle('root');
    const repo = new WorkspaceRepository();
    repo.setDirectoryHandle(root as unknown as FileSystemDirectoryHandle);

    const meta: WorkspaceMeta = {
      schemaVersion: 1,
      id: 'ws_saved',
      name: '已保存工作区',
      description: '保存测试',
    };
    await repo.saveWorkspaceMeta(meta);

    expect(JSON.parse(await root.readFile('.gallery/workspace.json'))).toEqual(meta);
    expect(idbMocks.persistWorkspaceMetaToIDB).toHaveBeenCalledWith(meta);
  });

  it('saveWorkspaceMeta 在无目录时只写 IDB', async () => {
    const repo = new WorkspaceRepository();
    await repo.saveWorkspaceMeta(cachedMeta);

    expect(idbMocks.persistWorkspaceMetaToIDB).toHaveBeenCalledWith(cachedMeta);
  });
});
