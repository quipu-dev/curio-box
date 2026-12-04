import {
  buildAlbumView,
  resolveAlbumArtifacts,
  resolveAlbumCover,
  sortArtifacts,
} from '@/features/albums/album-resolver';
import { makeArtifact, makeManualAlbum, makeSmartAlbum } from '@/test/fixtures';
import { describe, expect, it } from 'vitest';

describe('resolveAlbumArtifacts - 手工画册', () => {
  it('严格按 items 顺序返回，并静默剔除已被物理删除的失效工件', () => {
    const a = makeArtifact({ id: 'art_a', name: 'A' });
    const b = makeArtifact({ id: 'art_b', name: 'B' });
    const c = makeArtifact({ id: 'art_c', name: 'C' });

    const album = makeManualAlbum({
      items: [{ artifactId: 'art_c' }, { artifactId: 'art_missing' }, { artifactId: 'art_a' }],
    });

    const resolved = resolveAlbumArtifacts(album, [a, b, c]);

    expect(resolved.map((item) => item.meta.id)).toEqual(['art_c', 'art_a']);
  });

  it('空 items 返回空列表，而不是回退到全部工件', () => {
    const album = makeManualAlbum({ items: [] });
    expect(resolveAlbumArtifacts(album, [makeArtifact()])).toEqual([]);
  });
});

describe('resolveAlbumArtifacts - 智能画册', () => {
  const webglHigh = makeArtifact({
    id: 'art_webgl_5',
    name: 'Alpha 流体',
    tags: ['形态:webgl', '物理:流体'],
    rating: 5,
    createdAt: '2025-03-01T00:00:00.000Z',
  });
  const webglLow = makeArtifact({
    id: 'art_webgl_3',
    name: 'Beta 流体',
    tags: ['形态:webgl', '物理:流体'],
    rating: 3,
    createdAt: '2025-03-02T00:00:00.000Z',
  });
  const canvas = makeArtifact({
    id: 'art_canvas',
    name: 'Gamma 粒子',
    tags: ['形态:canvas', '物理:粒子'],
    rating: 5,
    createdAt: '2025-03-03T00:00:00.000Z',
  });

  it('按标签查询过滤，默认 rating-desc，同分时按 createdAt 倒序稳定回退', () => {
    const album = makeSmartAlbum({ query: '形态:webgl' });
    const resolved = resolveAlbumArtifacts(album, [webglLow, canvas, webglHigh]);

    expect(resolved.map((item) => item.meta.id)).toEqual(['art_webgl_5', 'art_webgl_3']);
  });

  it('支持负向排除与属性谓词', () => {
    const album = makeSmartAlbum({ query: '形态:webgl -物理:粒子 rating:>=4' });
    const resolved = resolveAlbumArtifacts(album, [webglLow, canvas, webglHigh]);

    expect(resolved.map((item) => item.meta.id)).toEqual(['art_webgl_5']);
  });

  it('空 query 返回全部工件，并按指定排序', () => {
    const album = makeSmartAlbum({ query: '', sortBy: 'name-asc' });
    const resolved = resolveAlbumArtifacts(album, [webglLow, canvas, webglHigh]);

    expect(resolved.map((item) => item.meta.name)).toEqual([
      'Alpha 流体',
      'Beta 流体',
      'Gamma 粒子',
    ]);
  });

  it('支持 date-asc / updated-desc 排序', () => {
    const older = makeArtifact({
      id: 'art_old',
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-04-01T00:00:00.000Z',
    });
    const newer = makeArtifact({
      id: 'art_new',
      createdAt: '2025-02-01T00:00:00.000Z',
      updatedAt: '2025-03-01T00:00:00.000Z',
    });
    const list = [newer, older];

    expect(sortArtifacts(list, 'date-asc').map((item) => item.meta.id)).toEqual([
      'art_old',
      'art_new',
    ]);
    expect(sortArtifacts(list, 'updated-desc').map((item) => item.meta.id)).toEqual([
      'art_old',
      'art_new',
    ]);
  });
});

describe('resolveAlbumCover - 封面推导优先级', () => {
  const noPoster = makeArtifact({ id: 'art_no_poster', rating: 5 });
  const lowPoster = makeArtifact({
    id: 'art_low_poster',
    rating: 2,
    posterBlobUrl: 'blob:low',
  });
  const highPoster = makeArtifact({
    id: 'art_high_poster',
    rating: 5,
    posterBlobUrl: 'blob:high',
  });

  it('手工画册优先使用用户指定且有封面的工件', () => {
    const album = makeManualAlbum({
      items: [{ artifactId: 'art_low_poster' }, { artifactId: 'art_high_poster' }],
      customCoverArtifactId: 'art_low_poster',
    });

    expect(resolveAlbumCover(album, [lowPoster, highPoster])).toBe('blob:low');
  });

  it('指定封面不存在或没有封面时，回退到评分最高且有封面的工件', () => {
    const album = makeManualAlbum({
      items: [{ artifactId: 'art_high_poster' }],
      customCoverArtifactId: 'art_no_poster',
    });

    expect(resolveAlbumCover(album, [noPoster, highPoster])).toBe('blob:high');
  });

  it('没有高分封面时回退到首个有封面的工件', () => {
    const album = makeSmartAlbum({ query: '' });
    expect(resolveAlbumCover(album, [noPoster, lowPoster])).toBe('blob:low');
  });

  it('完全没有封面时返回 undefined，由 UI 兜底', () => {
    const album = makeSmartAlbum({ query: '' });
    expect(resolveAlbumCover(album, [noPoster])).toBeUndefined();
    expect(resolveAlbumCover(album, [])).toBeUndefined();
  });
});

describe('buildAlbumView', () => {
  it('汇总解析后的工件数量与封面，而不修改原画册对象', () => {
    const album = makeSmartAlbum({ id: 'alb_view', query: '形态:webgl' });
    const artifact = makeArtifact({
      tags: ['形态:webgl'],
      rating: 4,
      posterBlobUrl: 'blob:cover',
    });

    const view = buildAlbumView(album, [artifact]);

    expect(view.meta).toBe(album);
    expect(view.artifactCount).toBe(1);
    expect(view.coverBlobUrl).toBe('blob:cover');
    expect(album).not.toHaveProperty('artifactCount');
  });
});

describe('智能画册与自动标签', () => {
  const autoState = (tag: string, ruleId: string) => ({
    generatedAt: '2026-01-01T00:00:00.000Z',
    ruleSetVersion: 1,
    contentHash: 'deadbeef',
    records: [
      {
        tag,
        ruleId,
        label: ruleId,
        category: '3D',
        score: 4,
        confidence: 'high' as const,
        evidence: ['url: x'],
      },
    ],
    dismissed: [],
  });

  const artifact = makeArtifact({
    tags: ['形态:原生html'],
    autoTags: autoState('形态:threejs', 'three'),
  });

  it('旧画册（未声明 includeAutoTags）默认不纳入自动标签', () => {
    const album = makeSmartAlbum({ query: '形态:threejs' });
    expect(resolveAlbumArtifacts(album, [artifact])).toEqual([]);
  });

  it('可通过默认选项或画册显式开关纳入自动标签', () => {
    const album = makeSmartAlbum({ query: '形态:threejs' });
    expect(resolveAlbumArtifacts(album, [artifact], { defaultIncludeAutoTags: true })).toHaveLength(
      1,
    );

    const explicit = makeSmartAlbum({ query: '形态:threejs', includeAutoTags: true });
    expect(resolveAlbumArtifacts(explicit, [artifact])).toHaveLength(1);

    const optOut = makeSmartAlbum({ query: '形态:threejs', includeAutoTags: false });
    expect(resolveAlbumArtifacts(optOut, [artifact], { defaultIncludeAutoTags: true })).toEqual([]);
  });

  it('include true 时可用 auto:/manual: 限定符切片', () => {
    const album = makeSmartAlbum({
      query: 'auto:形态:threejs',
      includeAutoTags: true,
    });
    expect(resolveAlbumArtifacts(album, [artifact])).toHaveLength(1);

    const manualOnly = makeSmartAlbum({
      query: 'manual:形态:threejs',
      includeAutoTags: true,
    });
    expect(resolveAlbumArtifacts(manualOnly, [artifact])).toEqual([]);
  });
});
