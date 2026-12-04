// @vitest-environment jsdom
import { SettingsProvider } from '@/context/SettingsContext';
import { useArtifactSortAndGroup } from '@/features/gallery/hooks/useArtifactSortAndGroup';
import { makeArtifact } from '@/test/fixtures';
import type { Artifact } from '@/types';
import { act, cleanup, renderHook } from '@testing-library/react';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const artifacts: Artifact[] = [
  makeArtifact({
    id: 'art_alpha',
    name: 'Alpha',
    tags: ['形态:webgl', '状态:精选'],
    rating: 5,
    createdAt: '2025-03-01T00:00:00.000Z',
    posterBlobUrl: 'blob:alpha',
  }),
  makeArtifact({
    id: 'art_beta',
    name: 'Beta',
    tags: ['状态:新建', '形态:canvas'],
    rating: 3,
    createdAt: '2025-02-01T00:00:00.000Z',
  }),
  makeArtifact({
    id: 'art_gamma',
    name: 'Gamma',
    tags: ['状态:精选', '领域:图形学'],
    rating: 1,
    createdAt: '2025-01-01T00:00:00.000Z',
  }),
];

function wrapper({ children }: { children: React.ReactNode }) {
  return <SettingsProvider>{children}</SettingsProvider>;
}

function renderSortAndGroup(query = '') {
  return renderHook(() => useArtifactSortAndGroup(artifacts, query), { wrapper });
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('useArtifactSortAndGroup - 过滤与排序', () => {
  it('默认按 createdAt 倒序，并计算三项快捷筛选计数', () => {
    const { result } = renderSortAndGroup();

    expect(result.current.sortedArtifacts.map((item) => item.meta.id)).toEqual([
      'art_alpha',
      'art_beta',
      'art_gamma',
    ]);
    expect(result.current.needsPosterCount).toBe(2);
    expect(result.current.unclassifiedCount).toBe(1);
    expect(result.current.highScoreCount).toBe(1);
  });

  it('标签检索优先，未命中时回退到名称与描述子串检索', () => {
    const byTag = renderSortAndGroup('形态:webgl');
    expect(byTag.result.current.sortedArtifacts.map((item) => item.meta.id)).toEqual(['art_alpha']);
    byTag.unmount();

    const byName = renderSortAndGroup('Gamma');
    expect(byName.result.current.sortedArtifacts.map((item) => item.meta.id)).toEqual([
      'art_gamma',
    ]);
    byName.unmount();

    const byDescription = renderSortAndGroup('不存在');
    expect(byDescription.result.current.sortedArtifacts).toEqual([]);
  });

  it('快捷筛选可以叠加，且重置由调用方控制', () => {
    const { result } = renderSortAndGroup();

    act(() => result.current.setFilterNeedsPoster(true));
    expect(result.current.sortedArtifacts.map((item) => item.meta.id)).toEqual([
      'art_beta',
      'art_gamma',
    ]);

    act(() => result.current.setFilterHighScore(true));
    expect(result.current.sortedArtifacts).toEqual([]);

    act(() => {
      result.current.setFilterNeedsPoster(false);
      result.current.setFilterHighScore(false);
      result.current.setFilterUnclassified(true);
    });
    expect(result.current.sortedArtifacts.map((item) => item.meta.id)).toEqual(['art_beta']);
  });

  it('rating-desc 排序同分时按 createdAt 倒序回退', () => {
    const tied: Artifact[] = [
      makeArtifact({ id: 'old', rating: 4, createdAt: '2025-01-01T00:00:00.000Z' }),
      makeArtifact({ id: 'new', rating: 4, createdAt: '2025-02-01T00:00:00.000Z' }),
      makeArtifact({ id: 'top', rating: 5, createdAt: '2024-01-01T00:00:00.000Z' }),
    ];
    const { result } = renderHook(() => useArtifactSortAndGroup(tied, ''), { wrapper });

    act(() => result.current.handleSortChange('rating-desc'));

    expect(result.current.sortedArtifacts.map((item) => item.meta.id)).toEqual([
      'top',
      'new',
      'old',
    ]);
  });

  it('sortBy 与 cardSize 写入 localStorage，刷新后恢复', () => {
    const first = renderSortAndGroup();

    act(() => first.result.current.handleSortChange('rating-desc'));
    act(() => first.result.current.handleCardSizeChange('lg'));

    expect(localStorage.getItem('curio_sort_by')).toBe('rating-desc');
    expect(localStorage.getItem('curio_card_size')).toBe('lg');
    first.unmount();

    const second = renderSortAndGroup();
    expect(second.result.current.sortBy).toBe('rating-desc');
    expect(second.result.current.cardSize).toBe('lg');
  });
});

describe('useArtifactSortAndGroup - 分组', () => {
  it('未开启分组时 displayGroups 为空', () => {
    const { result } = renderSortAndGroup();
    expect(result.current.displayGroups).toEqual([]);
  });

  it('开启分组后，rating-desc 按星级分桶并从高到低排列', () => {
    localStorage.setItem(
      'curio_user_settings_v1',
      JSON.stringify({ enableGrouping: true, defaultCreationMode: 'clipboard' }),
    );
    const { result } = renderSortAndGroup();

    act(() => result.current.handleSortChange('rating-desc'));

    expect(result.current.displayGroups.map((group) => group.key)).toEqual([
      '5 星精选',
      '3 星精选',
      '1 星精选',
    ]);
    expect(result.current.displayGroups.every((group) => group.icon === 'star')).toBe(true);
  });

  it('开启分组后，name-asc 按首字母分桶并按 A-Z 排列', () => {
    localStorage.setItem(
      'curio_user_settings_v1',
      JSON.stringify({ enableGrouping: true, defaultCreationMode: 'clipboard' }),
    );
    const { result } = renderSortAndGroup();

    act(() => result.current.handleSortChange('name-asc'));

    expect(result.current.displayGroups.map((group) => group.key)).toEqual(['A', 'B', 'G']);
    expect(result.current.displayGroups.every((group) => group.icon === 'type')).toBe(true);
  });

  it('开启分组后，时间排序按日分组，date-asc 从旧到新', () => {
    localStorage.setItem(
      'curio_user_settings_v1',
      JSON.stringify({ enableGrouping: true, defaultCreationMode: 'clipboard' }),
    );
    const { result } = renderSortAndGroup();

    act(() => result.current.handleSortChange('date-asc'));

    expect(result.current.displayGroups.map((group) => group.key)).toEqual([
      '2025-01-01',
      '2025-02-01',
      '2025-03-01',
    ]);
    expect(result.current.displayGroups.every((group) => group.icon === 'calendar')).toBe(true);
  });
});
