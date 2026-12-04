import { GalleryStorage } from '@/core/storage/fs-storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const idbMocks = vi.hoisted(() => ({
  loadHandleFromIDB: vi.fn(),
  persistHandleToIDB: vi.fn(),
  openStorageDB: vi.fn(),
}));

vi.mock('@/core/storage/idb', () => idbMocks);

function handle(name: string, permission: PermissionState = 'granted') {
  return {
    name,
    kind: 'directory',
    queryPermission: vi.fn().mockResolvedValue(permission),
  };
}

describe('GalleryStorage 存储驱动恢复', () => {
  beforeEach(() => {
    idbMocks.loadHandleFromIDB.mockReset().mockResolvedValue(null);
    idbMocks.persistHandleToIDB.mockReset().mockResolvedValue(undefined);
    idbMocks.openStorageDB.mockReset();
    vi.unstubAllGlobals();
  });

  it('优先恢复已授权的外部物理目录，并持久化句柄', async () => {
    const saved = handle('外部工作区', 'granted');
    idbMocks.loadHandleFromIDB.mockResolvedValue(saved);

    const storage = new GalleryStorage();
    const result = await storage.restoreSavedHandle();

    expect(result).toEqual({
      handle: saved,
      permission: 'granted',
      driverType: 'fsa-physical',
    });
    expect(storage.hasHandle()).toBe(true);
    expect(storage.getDriverType()).toBe('fsa-physical');
    expect(storage.getDirectoryHandle()).toBe(saved);
    expect(idbMocks.persistHandleToIDB).toHaveBeenCalledWith(saved);
  });

  it('外部目录权限未授予时回退到 OPFS 沙箱', async () => {
    idbMocks.loadHandleFromIDB.mockResolvedValue(handle('外部工作区', 'prompt'));
    const opfsRoot = { name: 'opfs', kind: 'directory' };
    vi.stubGlobal('navigator', {
      storage: { getDirectory: vi.fn().mockResolvedValue(opfsRoot) },
    });

    const storage = new GalleryStorage();
    const result = await storage.restoreSavedHandle();

    expect(result).toEqual({
      handle: opfsRoot,
      permission: 'granted',
      driverType: 'opfs-sandbox',
    });
    expect(storage.getDriverType()).toBe('opfs-sandbox');
    expect(idbMocks.persistHandleToIDB).not.toHaveBeenCalled();
  });

  it('OPFS 也不可用时返回无句柄的演示模式', async () => {
    vi.stubGlobal('navigator', {});

    const storage = new GalleryStorage();
    const result = await storage.restoreSavedHandle();

    expect(result).toEqual({ handle: null, permission: 'prompt', driverType: 'opfs-sandbox' });
    expect(storage.hasHandle()).toBe(false);
  });

  it('切换到 OPFS 沙箱时清除外部目录句柄缓存', async () => {
    const opfsRoot = { name: 'opfs', kind: 'directory' };
    const deleteSpy = vi.fn();
    idbMocks.openStorageDB.mockResolvedValue({
      transaction: () => ({
        objectStore: () => ({ delete: deleteSpy }),
        set oncomplete(callback: () => void) {
          callback();
        },
        set onerror(_callback: () => void) {},
      }),
    });
    vi.stubGlobal('navigator', {
      storage: { getDirectory: vi.fn().mockResolvedValue(opfsRoot) },
    });

    const storage = new GalleryStorage();
    await storage.switchToOpfsSandbox();

    expect(deleteSpy).toHaveBeenCalledWith('active_directory_handle');
    expect(storage.getDirectoryHandle()).toBe(opfsRoot);
    expect(storage.getDriverType()).toBe('opfs-sandbox');
  });

  it('环境不支持 OPFS 时切换操作明确抛错', async () => {
    vi.stubGlobal('navigator', {});
    const storage = new GalleryStorage();

    await expect(storage.switchToOpfsSandbox()).rejects.toThrow('当前浏览器环境不支持 OPFS');
  });

  it('setDirectoryHandle 对外部物理目录持久化，对 OPFS 不持久化', () => {
    const storage = new GalleryStorage();
    const physical = handle('外部目录') as unknown as FileSystemDirectoryHandle;
    const sandbox = handle('OPFS') as unknown as FileSystemDirectoryHandle;

    storage.setDirectoryHandle(physical, 'fsa-physical');
    expect(idbMocks.persistHandleToIDB).toHaveBeenCalledTimes(1);

    storage.setDirectoryHandle(sandbox, 'opfs-sandbox');
    expect(idbMocks.persistHandleToIDB).toHaveBeenCalledTimes(1);
    expect(storage.getDriverType()).toBe('opfs-sandbox');
  });
});
