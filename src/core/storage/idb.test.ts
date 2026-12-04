import {
  deleteCachedAlbum,
  deleteCachedRecord,
  getAllCachedAlbums,
  getAllCachedRecords,
  loadHandleFromIDB,
  loadWorkspaceMetaFromIDB,
  openStorageDB,
  persistHandleToIDB,
  persistWorkspaceMetaToIDB,
  putCachedAlbum,
  putCachedRecord,
} from '@/core/storage/idb';
import { makeArtifact, makeSmartAlbum } from '@/test/fixtures';
import type { ProjectedIndexRecord, WorkspaceMeta } from '@/types';
import { beforeEach, describe, expect, it } from 'vitest';

const STORES = ['fs_handles', 'artifact_cache', 'album_cache'] as const;

async function clearAllStores(): Promise<void> {
  const db = await openStorageDB();
  for (const storeName of STORES) {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  db.close();
}

function projectedRecord(id: string): ProjectedIndexRecord {
  const artifact = makeArtifact({ id, name: `工件 ${id}` });
  return {
    id,
    filename: artifact.meta.filename,
    htmlLastModified: 100,
    bundleLastModified: 200,
    meta: artifact.meta,
    hasPoster: false,
  };
}

describe('IndexedDB schema', () => {
  it('v3 建库包含三个 store 与 by_filename 索引', async () => {
    const db = await openStorageDB();

    expect([...db.objectStoreNames].sort()).toEqual([...STORES].sort());
    const cacheStore = db.transaction('artifact_cache', 'readonly').objectStore('artifact_cache');
    expect(cacheStore.indexNames.contains('by_filename')).toBe(true);
    db.close();
  });
});

describe('IndexedDB 投影缓存 CRUD', () => {
  beforeEach(async () => {
    await clearAllStores();
  });

  it('put/get/delete 工件投影记录', async () => {
    await putCachedRecord(projectedRecord('art_1'));
    await putCachedRecord(projectedRecord('art_2'));

    const records = await getAllCachedRecords();
    expect(records.map((record) => record.id).sort()).toEqual(['art_1', 'art_2']);

    await deleteCachedRecord('art_1');
    const remaining = await getAllCachedRecords();
    expect(remaining.map((record) => record.id)).toEqual(['art_2']);
  });

  it('相册缓存支持批量读取与删除', async () => {
    const albumA = makeSmartAlbum({ id: 'alb_a', title: 'A' });
    const albumB = makeSmartAlbum({ id: 'alb_b', title: 'B' });
    await putCachedAlbum(albumA);
    await putCachedAlbum(albumB);

    expect((await getAllCachedAlbums()).map((album) => album.id).sort()).toEqual([
      'alb_a',
      'alb_b',
    ]);

    await deleteCachedAlbum('alb_a');
    expect((await getAllCachedAlbums()).map((album) => album.id)).toEqual(['alb_b']);
  });

  it('目录句柄与工作区元数据都持久化在 fs_handles', async () => {
    const handle = { name: '工作区目录', kind: 'directory' };
    await persistHandleToIDB(handle as unknown as FileSystemDirectoryHandle);
    expect(await loadHandleFromIDB()).toEqual(handle);

    const meta: WorkspaceMeta = {
      schemaVersion: 1,
      id: 'ws_1',
      name: '工作区',
      description: '说明',
    };
    await persistWorkspaceMetaToIDB(meta);
    expect(await loadWorkspaceMetaFromIDB()).toEqual(meta);
  });

  it('空库读取返回空数组/null，而不是抛错', async () => {
    await expect(getAllCachedRecords()).resolves.toEqual([]);
    await expect(getAllCachedAlbums()).resolves.toEqual([]);
    await expect(loadHandleFromIDB()).resolves.toBeNull();
    await expect(loadWorkspaceMetaFromIDB()).resolves.toBeNull();
  });
});
