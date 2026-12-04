// @vitest-environment jsdom
import { SettingsProvider } from '@/context/SettingsContext';
import { ToastProvider } from '@/context/ToastContext';
import { useWorkspaceSync } from '@/features/gallery/hooks/useWorkspaceSync';
import { makeArtifact } from '@/test/fixtures';
import type { Artifact } from '@/types';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({
  restoreSavedHandle: vi.fn(),
  loadProjectedArtifacts: vi.fn(),
  loadProjectedAlbums: vi.fn(),
  loadWorkspaceMeta: vi.fn(),
  reconcileWorkspace: vi.fn(),
  reconcileAlbums: vi.fn(),
  getDirectoryHandle: vi.fn(),
  createArtifact: vi.fn(),
  updateArtifactMeta: vi.fn(),
}));

vi.mock('@/core/storage/fs-storage', () => ({ galleryStorage: storage }));

const initialArtifact = makeArtifact({
  id: 'art_initial',
  filename: 'initial.html',
  name: '初始工件',
  tags: ['状态:新建'],
});

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <SettingsProvider>
      <ToastProvider>{children}</ToastProvider>
    </SettingsProvider>
  );
}

function renderWorkspace() {
  return renderHook(() => useWorkspaceSync(null), { wrapper });
}

beforeEach(() => {
  vi.clearAllMocks();
  storage.restoreSavedHandle.mockResolvedValue({
    handle: null,
    permission: 'prompt',
    driverType: 'opfs-sandbox',
  });
  storage.loadProjectedArtifacts.mockResolvedValue([initialArtifact]);
  storage.loadProjectedAlbums.mockResolvedValue([]);
  storage.loadWorkspaceMeta.mockResolvedValue({
    schemaVersion: 1,
    id: 'ws_test',
    name: '测试工作区',
  });
  storage.reconcileWorkspace.mockReturnValue(undefined);
  storage.reconcileAlbums.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useWorkspaceSync - 乐观更新与失败回滚', () => {
  it('更新标签落盘失败时回滚到更新前的标签', async () => {
    const { result } = renderWorkspace();
    await waitFor(() => expect(result.current.artifacts).toHaveLength(1));

    storage.updateArtifactMeta.mockRejectedValueOnce(new Error('disk full'));

    await act(async () => {
      await result.current.handleUpdateTagLayers('initial.html', ['状态:精选']);
    });

    expect(result.current.artifacts[0].meta.tags).toEqual(['状态:新建']);
  });

  it('新建工件落盘失败时移除乐观临时卡片，不留幽灵工件', async () => {
    const { result } = renderWorkspace();
    await waitFor(() => expect(result.current.artifacts).toHaveLength(1));

    storage.createArtifact.mockRejectedValueOnce(new Error('permission denied'));

    act(() => {
      result.current.handleSaveComposerArtifact({
        filename: 'ghost.html',
        content: '<html><body>ghost</body></html>',
        name: '幽灵工件',
        tags: ['状态:新建'],
      });
    });

    // 先出现乐观卡片，落盘失败后再被移除。
    await waitFor(() =>
      expect(
        result.current.artifacts.some(
          (artifact: Artifact) => artifact.meta.filename === 'ghost.html',
        ),
      ).toBe(false),
    );
    expect(result.current.artifacts).toHaveLength(1);
    expect(storage.createArtifact).toHaveBeenCalledTimes(1);
  });

  it('新建工件成功时用落盘后的真实 id 替换乐观临时 id', async () => {
    const { result } = renderWorkspace();
    await waitFor(() => expect(result.current.artifacts).toHaveLength(1));

    const persisted = makeArtifact({
      id: 'art_persisted',
      filename: 'saved.html',
      name: '落盘工件',
    });
    storage.createArtifact.mockResolvedValueOnce(persisted);

    act(() => {
      result.current.handleSaveComposerArtifact({
        filename: 'saved.html',
        content: '<html><body>saved</body></html>',
        name: '落盘工件',
        tags: ['状态:新建'],
      });
    });

    await waitFor(() => expect(result.current.artifacts[0].meta.id).toBe('art_persisted'));
    expect(result.current.artifacts[0].meta.filename).toBe('saved.html');
  });
});
