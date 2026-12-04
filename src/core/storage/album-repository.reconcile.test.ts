import { AlbumRepository } from '@/core/storage/album-repository';
import { MemoryDirectoryHandle } from '@/test/mock-fs';
import type { AlbumMeta } from '@/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const idbMocks = vi.hoisted(() => ({
  getAllCachedAlbums: vi.fn(),
  putCachedAlbum: vi.fn(),
  deleteCachedAlbum: vi.fn(),
}));

vi.mock('@/core/storage/idb', () => idbMocks);

function album(id: string, createdAt: string): AlbumMeta {
  return {
    schemaVersion: 1,
    id,
    title: `画册 ${id}`,
    type: 'smart',
    query: '',
    createdAt,
    updatedAt: createdAt,
  };
}

describe('AlbumRepository reconcileAlbums', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    idbMocks.getAllCachedAlbums.mockReset().mockResolvedValue([]);
    idbMocks.putCachedAlbum.mockReset().mockResolvedValue(undefined);
    idbMocks.deleteCachedAlbum.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('读取磁盘相册并按 createdAt 倒序返回，同时回填缓存', async () => {
    const root = new MemoryDirectoryHandle('root');
    const older = album('alb_old', '2025-01-01T00:00:00.000Z');
    const newer = album('alb_new', '2025-02-01T00:00:00.000Z');
    await root.addFile(`.gallery/albums/${older.id}.json`, JSON.stringify(older));
    await root.addFile(`.gallery/albums/${newer.id}.json`, JSON.stringify(newer));

    const repo = new AlbumRepository();
    repo.setDirectoryHandle(root as unknown as FileSystemDirectoryHandle);

    const result = await repo.reconcileAlbums();

    expect(result.map((item) => item.id)).toEqual(['alb_new', 'alb_old']);
    expect(idbMocks.putCachedAlbum).toHaveBeenCalledTimes(2);
  });

  it('忽略损坏或字段不全的 JSON，不阻断其他相册', async () => {
    const root = new MemoryDirectoryHandle('root');
    const valid = album('alb_valid', '2025-02-01T00:00:00.000Z');
    await root.addFile(`.gallery/albums/${valid.id}.json`, JSON.stringify(valid));
    await root.addFile('.gallery/albums/broken.json', '{ not json');
    await root.addFile('.gallery/albums/no-id.json', JSON.stringify({ title: '缺少 id' }));

    const repo = new AlbumRepository();
    repo.setDirectoryHandle(root as unknown as FileSystemDirectoryHandle);

    const result = await repo.reconcileAlbums();

    expect(result.map((item) => item.id)).toEqual(['alb_valid']);
    expect(idbMocks.putCachedAlbum).toHaveBeenCalledTimes(1);
  });

  it('清理已从磁盘删除的过期缓存', async () => {
    const root = new MemoryDirectoryHandle('root');
    const active = album('alb_active', '2025-02-01T00:00:00.000Z');
    await root.addFile(`.gallery/albums/${active.id}.json`, JSON.stringify(active));
    idbMocks.getAllCachedAlbums.mockResolvedValue([
      active,
      album('alb_stale', '2025-01-01T00:00:00.000Z'),
    ]);

    const repo = new AlbumRepository();
    repo.setDirectoryHandle(root as unknown as FileSystemDirectoryHandle);

    await repo.reconcileAlbums();

    expect(idbMocks.deleteCachedAlbum).toHaveBeenCalledWith('alb_stale');
    expect(idbMocks.deleteCachedAlbum).not.toHaveBeenCalledWith('alb_active');
  });
});
