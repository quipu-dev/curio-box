import { MetaSealEngine } from '@/core/engine/meta-seal';
import { ArtifactRepository } from '@/core/storage/artifact-repository';
import { MemoryDirectoryHandle } from '@/test/mock-fs';
import type { AutoTagState } from '@/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('ArtifactRepository 物理持久化与快照体系', () => {
  let root: MemoryDirectoryHandle;
  let repo: ArtifactRepository;

  beforeEach(() => {
    root = new MemoryDirectoryHandle('root');
    repo = new ArtifactRepository();
    repo.setDirectoryHandle(root as unknown as FileSystemDirectoryHandle);
  });

  it('createArtifact：在根目录创建带符印 HTML，并在 .gallery 下建立沙箱与初始快照', async () => {
    const rawCode = '<html><body><h1>Hello Canvas</h1></body></html>';
    const artifact = await repo.createArtifact(
      'hello.html',
      rawCode,
      '测试工件',
      ['形态:canvas', '状态:新建'],
      '这是一个初始化工件',
    );

    const artifactId = artifact.meta.id;
    expect(artifactId).toMatch(/^art_/);

    // 1. 根目录存在 HTML，且包含 @curio 符印
    expect(await root.hasFile('hello.html')).toBe(true);
    const rootHtml = await root.readFile('hello.html');
    expect(rootHtml).toContain('<!--@curio');
    expect(rootHtml).toContain(rawCode);

    // 2. 沙箱目录生成 meta.json
    const metaPath = `.gallery/artifacts/${artifactId}/meta.json`;
    expect(await root.hasFile(metaPath)).toBe(true);
    const metaJson = JSON.parse(await root.readFile(metaPath));
    expect(metaJson.schemaVersion).toBe(3);
    expect(metaJson.currentRevision).toBe(1);
    expect(metaJson.history.length).toBe(1);
    expect(metaJson.history[0].action).toBe('genesis');

    // 3. 沙箱目录生成 rev-0001.snapshot，且必须是纯净源码（不含符印注释）
    const snapPath = `.gallery/artifacts/${artifactId}/snapshots/rev-0001.snapshot`;
    expect(await root.hasFile(snapPath)).toBe(true);
    const snapCode = await root.readFile(snapPath);
    expect(snapCode).toBe(rawCode);
    expect(snapCode).not.toContain('<!--@curio');
  });

  it('updateAutoTags：只写 meta.json，不改写根 HTML 符印，也不新增修订', async () => {
    const created = await repo.createArtifact(
      'auto-tag.html',
      '<html><body>auto</body></html>',
      '自动标签',
    );
    const artifactId = created.meta.id;
    const beforeHtml = await root.readFile('auto-tag.html');

    const autoTags: AutoTagState = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      ruleSetVersion: 1,
      contentHash: 'deadbeef',
      dismissed: [],
      records: [
        {
          tag: '形态:threejs',
          ruleId: 'three',
          label: 'three.js',
          category: '3D',
          score: 8,
          confidence: 'high',
          version: 'r128',
          evidence: ['url: three.min.js'],
        },
      ],
    };

    const updated = await repo.updateAutoTags('auto-tag.html', autoTags);
    expect(updated.autoTags?.records[0].tag).toBe('形态:threejs');
    expect(updated.currentRevision).toBe(1);

    // 根 HTML 与符印保持原样：自动标签不应污染源码
    expect(await root.readFile('auto-tag.html')).toBe(beforeHtml);
    expect(await root.readFile('auto-tag.html')).not.toContain('autoTags');

    const metaJson = JSON.parse(await root.readFile(`.gallery/artifacts/${artifactId}/meta.json`));
    expect(metaJson.autoTags.records).toHaveLength(1);
    expect(metaJson.schemaVersion).toBe(3);
  });

  it('commitRevision：正确推进版本至 REV:2，写入新快照并同步 HTML 符印', async () => {
    const v1Code = 'let a = 1;';
    const created = await repo.createArtifact('counter.html', v1Code, '计数器');
    const artifactId = created.meta.id;

    const v2Code = 'let a = 2; // 升级';
    const updatedMeta = await repo.commitRevision({
      artifactId,
      filename: 'counter.html',
      code: v2Code,
      revision: 2,
      action: 'patch',
      message: '更新变量值为 2',
      tags: ['形态:原生html', '状态:精选'],
      description: '优化完毕',
    });

    expect(updatedMeta.currentRevision).toBe(2);
    expect(updatedMeta.history.length).toBe(2);
    expect(updatedMeta.history[1].revision).toBe(2);
    expect(updatedMeta.history[1].message).toBe('更新变量值为 2');

    // 验证新快照文件已生成
    const snap2Path = `.gallery/artifacts/${artifactId}/snapshots/rev-0002.snapshot`;
    expect(await root.hasFile(snap2Path)).toBe(true);
    expect(await root.readFile(snap2Path)).toBe(v2Code);

    // 验证根目录 HTML 的符印已升级为 REV:2
    const currentHtml = await root.readFile('counter.html');
    expect(currentHtml).toContain('"revision": 2');
    expect(currentHtml).toContain(v2Code);
  });

  it('renameArtifact：物理移动/重命名根目录 HTML，并更新沙箱元数据', async () => {
    await repo.createArtifact('old-name.html', '<div>old</div>', '旧工件');

    const renamed = await repo.renameArtifact('old-name.html', 'new-name.html', '新工件');

    expect(renamed.meta.filename).toBe('new-name.html');
    expect(renamed.meta.name).toBe('新工件');

    // 旧文件已物理移除，新文件存在
    expect(await root.hasFile('old-name.html')).toBe(false);
    expect(await root.hasFile('new-name.html')).toBe(true);

    // 沙箱 meta.json 同步更新
    const metaPath = `.gallery/artifacts/${renamed.meta.id}/meta.json`;
    const metaJson = JSON.parse(await root.readFile(metaPath));
    expect(metaJson.filename).toBe('new-name.html');
    expect(metaJson.name).toBe('新工件');
  });

  it('deleteArtifact：彻底物理销毁根目录文件及 .gallery 下的整个沙箱目录', async () => {
    const created = await repo.createArtifact('trash.html', '<div>delete me</div>', '待删');
    const artifactId = created.meta.id;

    expect(await root.hasFile('trash.html')).toBe(true);
    expect(await root.hasFile(`.gallery/artifacts/${artifactId}/meta.json`)).toBe(true);

    await repo.deleteArtifact('trash.html');

    // 根文件与沙箱目录全部抹除
    expect(await root.hasFile('trash.html')).toBe(false);
    expect(await root.hasFile(`.gallery/artifacts/${artifactId}/meta.json`)).toBe(false);
  });

  it('commitRevision：仅元数据变更也推进 revision，并补齐当前 HEAD 的底片与根符印', async () => {
    const created = await repo.createArtifact('meta-only.html', 'let value = 1;', '仅元数据');
    const artifactId = created.meta.id;

    const updated = await repo.commitRevision({
      artifactId,
      filename: 'meta-only.html',
      revision: 2,
      message: '只更新标签与描述',
      tags: ['形态:原生html', '状态:精选'],
      description: '元数据-only 提交',
    });

    expect(updated.currentRevision).toBe(2);
    expect(updated.history.map((entry) => entry.revision)).toEqual([1, 2]);
    expect(updated.history[1].message).toBe('只更新标签与描述');

    // 即使调用方没有传 code，也必须有 rev-0002 底片，且内容是当前 HEAD 源码。
    const snap2Path = `.gallery/artifacts/${artifactId}/snapshots/rev-0002.snapshot`;
    expect(await root.hasFile(snap2Path)).toBe(true);
    expect(await root.readFile(snap2Path)).toBe('let value = 1;');

    const currentHtml = await root.readFile('meta-only.html');
    expect(currentHtml).toContain('"revision": 2');
    expect(currentHtml).toContain('"状态:精选"');
    expect(currentHtml).toContain('let value = 1;');
    expect((currentHtml.match(/<!--@curio/g) || []).length).toBe(1);
  });

  it('rollback：历史内容作为新 revision 前向推进，旧底片全部保留', async () => {
    const created = await repo.createArtifact('rollback.html', 'const v = 1;', '回滚样本');
    const artifactId = created.meta.id;

    await repo.commitRevision({
      artifactId,
      filename: 'rollback.html',
      code: 'const v = 2;',
      revision: 2,
      message: '升级到 v2',
    });

    const rolledBack = await repo.commitRevision({
      artifactId,
      filename: 'rollback.html',
      code: 'const v = 1;',
      revision: 3,
      action: 'rollback',
      message: '还原自版本 REV:1',
    });

    expect(rolledBack.currentRevision).toBe(3);
    expect(rolledBack.history.map((entry) => entry.action)).toEqual([
      'genesis',
      'patch',
      'rollback',
    ]);
    expect(await repo.loadNegativeRevision(artifactId, 1)).toBe('const v = 1;');
    expect(await repo.loadNegativeRevision(artifactId, 2)).toBe('const v = 2;');
    expect(await repo.loadNegativeRevision(artifactId, 3)).toBe('const v = 1;');
    expect(MetaSealEngine.strip(await repo.loadArtifactSource('rollback.html'))).toBe(
      'const v = 1;',
    );
  });

  it('重复提交同一 revision 时保留一条 history（防御性语义）', async () => {
    const created = await repo.createArtifact('duplicate-rev.html', 'let x = 0;', '重复版本');
    const artifactId = created.meta.id;

    await repo.commitRevision({
      artifactId,
      filename: 'duplicate-rev.html',
      code: 'let x = 1;',
      revision: 2,
      message: '第一次 REV2',
    });
    const second = await repo.commitRevision({
      artifactId,
      filename: 'duplicate-rev.html',
      code: 'let x = 2;',
      revision: 2,
      message: '第二次 REV2',
    });

    const rev2Entries = second.history.filter((entry) => entry.revision === 2);
    expect(rev2Entries).toHaveLength(1);
    expect(rev2Entries[0].message).toBe('第二次 REV2');
    expect(await repo.loadNegativeRevision(artifactId, 2)).toBe('let x = 2;');
  });

  it('ensureGenesisSnapshot：底片缺失时用 meta 中的物理文件名补齐，不写空文件名', async () => {
    const created = await repo.createArtifact('genesis.html', '<div>genesis</div>', '创世');
    const artifactId = created.meta.id;

    const galleryDir = await root.getDirectoryHandle('.gallery');
    const artifactsDir = await galleryDir.getDirectoryHandle('artifacts');
    const bundleDir = await artifactsDir.getDirectoryHandle(artifactId);
    const snapshotsDir = await bundleDir.getDirectoryHandle('snapshots');
    await (snapshotsDir as unknown as { removeEntry: (name: string) => Promise<void> }).removeEntry(
      'rev-0001.snapshot',
    );

    await repo.ensureGenesisSnapshot(artifactId, '<div>genesis</div>');

    expect(await root.hasFile(`.gallery/artifacts/${artifactId}/snapshots/rev-0001.snapshot`)).toBe(
      true,
    );
    const meta = JSON.parse(await root.readFile(`.gallery/artifacts/${artifactId}/meta.json`));
    expect(meta.filename).toBe('genesis.html');
    expect(meta.history[0].action).toBe('genesis');
  });

  it('ensureGenesisSnapshot：bundle 无 meta 且调用方未给文件名时 fail-fast，不写坏数据', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await (
      await (
        await root.getDirectoryHandle('.gallery', { create: true })
      ).getDirectoryHandle('artifacts', { create: true })
    ).getDirectoryHandle('art_orphan', { create: true });

    await expect(repo.ensureGenesisSnapshot('art_orphan', '<div>orphan</div>')).rejects.toThrow(
      /缺少物理文件名/,
    );
    expect(await root.hasFile('.gallery/artifacts/art_orphan/meta.json')).toBe(false);

    await repo.ensureGenesisSnapshot('art_orphan', '<div>orphan</div>', 'orphan.html');
    const meta = JSON.parse(await root.readFile('.gallery/artifacts/art_orphan/meta.json'));
    expect(meta.filename).toBe('orphan.html');
    expect(await root.readFile('.gallery/artifacts/art_orphan/snapshots/rev-0001.snapshot')).toBe(
      '<div>orphan</div>',
    );
    warnSpy.mockRestore();
  });

  it('updateArtifactMeta：同时更新 meta.json 与根 HTML 符印，保持一致', async () => {
    await repo.createArtifact('meta-sync.html', '<div>stamp</div>', '符印同步', ['状态:新建']);

    const updated = await repo.updateArtifactMeta('meta-sync.html', {
      tags: ['状态:精选'],
      rating: 4,
      description: '同步测试',
    });

    expect(updated.tags).toEqual(['状态:精选']);
    const metaJson = JSON.parse(await root.readFile(`.gallery/artifacts/${updated.id}/meta.json`));
    expect(metaJson.tags).toEqual(['状态:精选']);
    expect(metaJson.rating).toBe(4);

    const html = await root.readFile('meta-sync.html');
    const sealed = MetaSealEngine.extract(html);
    expect(sealed?.tags).toEqual(['状态:精选']);
    expect(sealed?.rating).toBe(4);
    expect(sealed?.description).toBe('同步测试');
  });

  it('renameArtifact：源文件不存在时明确失败，不产生孤儿 bundle', async () => {
    await expect(repo.renameArtifact('missing.html', 'new.html', '新名字')).rejects.toThrow();
    expect(await root.hasFile('new.html')).toBe(false);
  });

  it('savePoster：写入 bundle 下的 poster.webp，并返回可用的 Blob URL', async () => {
    const created = await repo.createArtifact('poster.html', '<canvas></canvas>', '封面样本');
    const blob = new Blob(['poster-bytes'], { type: 'image/webp' });

    const url = await repo.savePoster('poster.html', blob, created.meta.id);

    expect(url.startsWith('blob:')).toBe(true);
    expect(await root.hasFile(`.gallery/artifacts/${created.meta.id}/poster.webp`)).toBe(true);
  });
});
