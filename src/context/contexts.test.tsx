// @vitest-environment jsdom
import { SettingsProvider, useSettings } from '@/context/SettingsContext';
import { ThemeProvider, useTheme } from '@/context/ThemeContext';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function SettingsWrapper({ children }: { children: React.ReactNode }) {
  return <SettingsProvider>{children}</SettingsProvider>;
}

function ThemeWrapper({ children }: { children: React.ReactNode }) {
  return <ThemeProvider>{children}</ThemeProvider>;
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('SettingsContext', () => {
  it('损坏的本地设置回退到默认值', () => {
    localStorage.setItem('curio_user_settings_v1', '{ broken');
    const { result } = renderHook(() => useSettings(), { wrapper: SettingsWrapper });

    expect(result.current.settings).toEqual({
      enableGrouping: false,
      defaultCreationMode: 'clipboard',
      autoTagOnImport: true,
      autoTagsInSearch: true,
    });
  });

  it('updateSettings 与 toggleGrouping 持久化到 localStorage', () => {
    const { result } = renderHook(() => useSettings(), { wrapper: SettingsWrapper });

    act(() => result.current.toggleGrouping());
    expect(result.current.settings.enableGrouping).toBe(true);

    act(() => result.current.updateSettings({ defaultCreationMode: 'scratch' }));
    expect(localStorage.getItem('curio_user_settings_v1')).toContain(
      '"defaultCreationMode":"scratch"',
    );
    expect(result.current.settings.defaultCreationMode).toBe('scratch');
  });

  it('Provider 外调用 useSettings 时明确报错', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => renderHook(() => useSettings())).toThrow(
        /must be used within a SettingsProvider/,
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('ThemeContext', () => {
  it('默认 follow system；系统为浅色时解析为 light', async () => {
    const { result } = renderHook(() => useTheme(), { wrapper: ThemeWrapper });

    expect(result.current.theme).toBe('system');
    await waitFor(() => expect(result.current.resolvedTheme).toBe('light'));
  });

  it('toggleTheme 在 dark/light 间切换并持久化', async () => {
    const { result } = renderHook(() => useTheme(), { wrapper: ThemeWrapper });

    act(() => result.current.toggleTheme());
    expect(result.current.theme).toBe('dark');
    expect(localStorage.getItem('curio_theme_preference')).toBe('dark');

    act(() => result.current.toggleTheme());
    expect(result.current.theme).toBe('light');
    expect(localStorage.getItem('curio_theme_preference')).toBe('light');
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
  });

  it('非法主题偏好回退到 system', () => {
    localStorage.setItem('curio_theme_preference', 'neon');
    const { result } = renderHook(() => useTheme(), { wrapper: ThemeWrapper });

    expect(result.current.theme).toBe('system');
  });
});
