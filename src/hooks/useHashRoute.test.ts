// @vitest-environment jsdom
import { parseHashRoute, useHashRoute } from '@/hooks/useHashRoute';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('parseHashRoute', () => {
  it('空 hash 与无法识别的路由回到 gallery', () => {
    expect(parseHashRoute('')).toEqual({ type: 'gallery', filename: null, albumId: null });
    expect(parseHashRoute('#/')).toEqual({ type: 'gallery', filename: null, albumId: null });
    expect(parseHashRoute('#/unknown')).toEqual({
      type: 'gallery',
      filename: null,
      albumId: null,
    });
  });

  it('解析全局 stage / studio / inspect 路由并解码文件名', () => {
    expect(parseHashRoute('#/stage/fluid%20demo.html')).toEqual({
      type: 'stage',
      filename: 'fluid demo.html',
      albumId: null,
    });
    expect(parseHashRoute('#/studio/a/b.html')).toMatchObject({
      type: 'studio',
      filename: 'a/b.html',
    });
    expect(parseHashRoute('#/inspect/demo.html')).toMatchObject({
      type: 'inspect',
      filename: 'demo.html',
    });
  });

  it('解析画册列表、详情与画册上下文内的子路由', () => {
    expect(parseHashRoute('#/albums')).toEqual({
      type: 'albums',
      filename: null,
      albumId: null,
    });
    expect(parseHashRoute('#/albums/alb_123')).toEqual({
      type: 'album-detail',
      albumId: 'alb_123',
      filename: null,
    });
    expect(parseHashRoute('#/albums/alb_123/stage/fluid.html')).toEqual({
      type: 'stage',
      albumId: 'alb_123',
      filename: 'fluid.html',
    });
    expect(parseHashRoute('#/albums/alb_123/inspect/a/b.html')).toEqual({
      type: 'inspect',
      albumId: 'alb_123',
      filename: 'a/b.html',
    });
  });

  it('非法 percent-encoding 不抛错，回退到 gallery', () => {
    expect(parseHashRoute('#/stage/%E0%A4%A')).toEqual({
      type: 'gallery',
      filename: null,
      albumId: null,
    });
  });
});

describe('useHashRoute', () => {
  it('导航函数写入稳定的深链格式', async () => {
    const { result } = renderHook(() => useHashRoute());

    act(() => result.current.navigateToStage('fluid demo.html', 'alb_1'));
    await waitFor(() => {
      expect(window.location.hash).toBe('#/albums/alb_1/stage/fluid%20demo.html');
    });

    act(() => result.current.navigateToAlbumDetail('alb_1'));
    await waitFor(() => {
      expect(window.location.hash).toBe('#/albums/alb_1');
    });

    act(() => result.current.navigateToGallery());
    await waitFor(() => {
      expect(result.current.currentRoute.type).toBe('gallery');
    });
  });

  it('监听 hashchange 并同步 currentRoute', async () => {
    const { result } = renderHook(() => useHashRoute());

    act(() => {
      window.location.hash = '#/studio/fluid.html';
    });

    await waitFor(() => {
      expect(result.current.currentRoute).toMatchObject({
        type: 'studio',
        filename: 'fluid.html',
      });
      expect(result.current.studioFilename).toBe('fluid.html');
    });
  });
});
