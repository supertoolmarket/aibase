import { useState, useEffect, useCallback } from 'react';

export type Mode = 'light' | 'dark' | 'system';
export type Theme = 'light' | 'dark'; // 向后兼容旧契约

export interface ThemeConfig {
  id: string;
  name: string;
  zhName: string;
  color: string;
}

export const SHADCN_THEMES: ThemeConfig[] = [
  { id: 'zinc', name: 'Zinc', zhName: '极简黑白', color: '#18181b' },
  { id: 'slate', name: 'Slate', zhName: '冷灰质感', color: '#475569' },
  { id: 'stone', name: 'Stone', zhName: '暖灰石质', color: '#78716c' },
  { id: 'blue', name: 'Blue', zhName: '商务深蓝', color: '#2563eb' },
  { id: 'violet', name: 'Violet', zhName: '优雅暗紫', color: '#7c3aed' },
  { id: 'rose', name: 'Rose', zhName: '现代玫瑰', color: '#e11d48' },
  { id: 'orange', name: 'Orange', zhName: '活力暖橙', color: '#ea580c' },
  { id: 'green', name: 'Green', zhName: '清新墨绿', color: '#16a34a' },
  { id: 'amber', name: 'Amber', zhName: '琥珀金黄', color: '#d97706' },
];

export const RADII = [
  { label: '0', value: '0rem' },
  { label: '0.3', value: '0.3rem' },
  { label: '0.5', value: '0.5rem' },
  { label: '0.75', value: '0.75rem' },
  { label: '1.0', value: '1.0rem' },
];

const MODE_KEY = 'admin2_mode';
const THEME_KEY = 'admin2_theme';
const RADIUS_KEY = 'admin2_radius';

export const DEFAULT_RADIUS = '0.3rem';

export function getInitialRadius(): string {
  const saved = localStorage.getItem(RADIUS_KEY);
  // 若未设置或为旧版本的过圆默认值 0.5rem，平滑升级迁移为更精炼方正的 0.3rem
  if (!saved || saved === '0.5rem') {
    localStorage.setItem(RADIUS_KEY, DEFAULT_RADIUS);
    return DEFAULT_RADIUS;
  }
  return saved;
}

export function getInitialMode(): Mode {
  const saved = localStorage.getItem(MODE_KEY) as Mode | null;
  if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
  const legacy = localStorage.getItem('admin2_theme');
  if (legacy === 'dark' || legacy === 'light') return legacy;
  return 'light';
}

export function applyMode(mode: Mode) {
  const root = document.documentElement;
  const isDark =
    mode === 'dark' ||
    (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

  if (isDark) {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  localStorage.setItem(MODE_KEY, mode);
  localStorage.setItem('admin2_theme', isDark ? 'dark' : 'light');
}

export function applyTheme(theme: Theme | Mode) {
  applyMode(theme as Mode);
}

export function applyColorTheme(theme: string) {
  const root = document.documentElement;
  if (theme === 'zinc') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', theme);
  }
  localStorage.setItem(THEME_KEY, theme);
}

export function applyRadius(radius: string) {
  const root = document.documentElement;
  root.style.setProperty('--radius', radius);
  localStorage.setItem(RADIUS_KEY, radius);
}

export function useTheme() {
  const [mode, setModeState] = useState<Mode>(getInitialMode);
  const [colorTheme, setColorThemeState] = useState<string>(() => {
    return localStorage.getItem(THEME_KEY) || 'zinc';
  });
  const [radius, setRadiusState] = useState<string>(getInitialRadius);

  const isDark =
    mode === 'dark' ||
    (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

  useEffect(() => {
    applyMode(mode);
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => {
      if (mode === 'system') applyMode('system');
    };
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [mode]);

  useEffect(() => {
    applyColorTheme(colorTheme);
  }, [colorTheme]);

  useEffect(() => {
    applyRadius(radius);
  }, [radius]);

  const toggleTheme = useCallback(() => {
    setModeState((prev) => {
      if (prev === 'light') return 'dark';
      if (prev === 'dark') return 'system';
      return 'light';
    });
  }, []);

  const setMode = useCallback((m: Mode) => {
    setModeState(m);
  }, []);

  const setTheme = useCallback((t: Theme) => {
    setModeState(t);
  }, []);

  const setColorTheme = useCallback((c: string) => {
    setColorThemeState(c);
  }, []);

  const setRadius = useCallback((r: string) => {
    setRadiusState(r);
  }, []);

  return {
    theme: isDark ? 'dark' : 'light',
    isDark,
    mode,
    setMode,
    colorTheme,
    setColorTheme,
    radius,
    setRadius,
    toggleTheme,
    setTheme,
  };
}
