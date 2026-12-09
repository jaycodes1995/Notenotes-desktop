import { AppThemePreset } from '../types/note';

export type ThemePolarity = 'dark' | 'light';

export interface ThemePresetDefinition {
  id: AppThemePreset;
  label: string;
  group: ThemePolarity;
  bgPrimary: string;
  bgSecondary: string;
  bgSecondaryAlpha: string;
  bgElevated: string;
  bgHover: string;
  borderSubtle: string;
  borderStrong: string;
  textPrimary: string;
  textHeading: string;
  textSecondary: string;
  textMuted: string;
  textSubtle: string;
  accent: string;
  accentStrong: string;
  link: string;
  cmActiveLine: string;
  codeBg: string;
  inlineCodeBg: string;
  inlineCodeBorder: string;
  inlineCodeColor: string;
  scrollbarThumb: string;
  scrollbarThumbHover: string;
  scrollbarTrack: string;
}

export const APP_THEME_PRESETS: ThemePresetDefinition[] = [
  // Dark Themes (8)
  {
    id: 'dark',
    label: 'NoteNotes Dark',
    group: 'dark',
    bgPrimary: '#09090b',
    bgSecondary: '#18181b',
    bgSecondaryAlpha: 'rgba(24, 24, 27, 0.72)',
    bgElevated: '#27272a',
    bgHover: '#27272a',
    borderSubtle: '#27272a',
    borderStrong: '#3f3f46',
    textPrimary: '#f4f4f5',
    textHeading: '#fafafa',
    textSecondary: '#d4d4d8',
    textMuted: '#a1a1aa',
    textSubtle: '#71717a',
    accent: '#22d3ee',
    accentStrong: '#06b6d4',
    link: '#38bdf8',
    cmActiveLine: 'rgba(39, 39, 42, 0.38)',
    codeBg: '#111114',
    inlineCodeBg: 'rgba(39, 39, 42, 0.92)',
    inlineCodeBorder: 'rgba(63, 63, 70, 0.75)',
    inlineCodeColor: '#67e8f9',
    scrollbarThumb: '#3f3f46',
    scrollbarThumbHover: '#52525b',
    scrollbarTrack: 'transparent',
  },
  {
    id: 'oled',
    label: 'OLED Pure Black',
    group: 'dark',
    bgPrimary: '#000000',
    bgSecondary: '#070709',
    bgSecondaryAlpha: 'rgba(8, 8, 10, 0.86)',
    bgElevated: '#121216',
    bgHover: '#18181b',
    borderSubtle: '#18181b',
    borderStrong: '#27272a',
    textPrimary: '#f4f4f5',
    textHeading: '#ffffff',
    textSecondary: '#d4d4d8',
    textMuted: '#a1a1aa',
    textSubtle: '#71717a',
    accent: '#22d3ee',
    accentStrong: '#06b6d4',
    link: '#38bdf8',
    cmActiveLine: 'rgba(24, 24, 27, 0.55)',
    codeBg: '#050507',
    inlineCodeBg: 'rgba(24, 24, 27, 0.92)',
    inlineCodeBorder: 'rgba(39, 39, 42, 0.85)',
    inlineCodeColor: '#67e8f9',
    scrollbarThumb: '#27272a',
    scrollbarThumbHover: '#3f3f46',
    scrollbarTrack: '#000000',
  },
  {
    id: 'midnight',
    label: 'Midnight Slate',
    group: 'dark',
    bgPrimary: '#0b1120',
    bgSecondary: '#111a2e',
    bgSecondaryAlpha: 'rgba(17, 26, 46, 0.8)',
    bgElevated: '#1b2742',
    bgHover: '#22304f',
    borderSubtle: '#1e293b',
    borderStrong: '#334155',
    textPrimary: '#f1f5f9',
    textHeading: '#f8fafc',
    textSecondary: '#cbd5e1',
    textMuted: '#94a3b8',
    textSubtle: '#64748b',
    accent: '#38bdf8',
    accentStrong: '#0ea5e9',
    link: '#7dd3fc',
    cmActiveLine: 'rgba(30, 41, 59, 0.54)',
    codeBg: '#080e1c',
    inlineCodeBg: 'rgba(30, 41, 59, 0.9)',
    inlineCodeBorder: 'rgba(51, 65, 85, 0.85)',
    inlineCodeColor: '#7dd3fc',
    scrollbarThumb: '#334155',
    scrollbarThumbHover: '#475569',
    scrollbarTrack: 'transparent',
  },
  {
    id: 'nord',
    label: 'Nord Frost',
    group: 'dark',
    bgPrimary: '#2e3440',
    bgSecondary: '#3b4252',
    bgSecondaryAlpha: 'rgba(59, 66, 82, 0.84)',
    bgElevated: '#434c5e',
    bgHover: '#4c566a',
    borderSubtle: '#4c566a',
    borderStrong: '#5e6a82',
    textPrimary: '#eceff4',
    textHeading: '#f8fafc',
    textSecondary: '#d8dee9',
    textMuted: '#b5bfd1',
    textSubtle: '#8e99ad',
    accent: '#88c0d0',
    accentStrong: '#81a1c1',
    link: '#88c0d0',
    cmActiveLine: 'rgba(67, 76, 94, 0.55)',
    codeBg: '#262b35',
    inlineCodeBg: 'rgba(67, 76, 94, 0.9)',
    inlineCodeBorder: 'rgba(94, 106, 130, 0.75)',
    inlineCodeColor: '#88c0d0',
    scrollbarThumb: '#4c566a',
    scrollbarThumbHover: '#5e6a82',
    scrollbarTrack: 'transparent',
  },
  {
    id: 'catppuccin-mocha',
    label: 'Catppuccin Mocha',
    group: 'dark',
    bgPrimary: '#1e1e2e',
    bgSecondary: '#181825',
    bgSecondaryAlpha: 'rgba(24, 24, 37, 0.84)',
    bgElevated: '#313244',
    bgHover: '#3b3d52',
    borderSubtle: '#313244',
    borderStrong: '#45475a',
    textPrimary: '#cdd6f4',
    textHeading: '#e4e9fb',
    textSecondary: '#bac2de',
    textMuted: '#a6adc8',
    textSubtle: '#7f849c',
    accent: '#89b4fa',
    accentStrong: '#74c7ec',
    link: '#89b4fa',
    cmActiveLine: 'rgba(49, 50, 68, 0.52)',
    codeBg: '#11111b',
    inlineCodeBg: 'rgba(49, 50, 68, 0.92)',
    inlineCodeBorder: 'rgba(69, 71, 90, 0.85)',
    inlineCodeColor: '#89dceb',
    scrollbarThumb: '#45475a',
    scrollbarThumbHover: '#585b70',
    scrollbarTrack: 'transparent',
  },
  {
    id: 'solarized-dark',
    label: 'Solarized Dark',
    group: 'dark',
    bgPrimary: '#002b36',
    bgSecondary: '#073642',
    bgSecondaryAlpha: 'rgba(7, 54, 66, 0.86)',
    bgElevated: '#0d4554',
    bgHover: '#135161',
    borderSubtle: '#154e5e',
    borderStrong: '#246678',
    textPrimary: '#93a1a1',
    textHeading: '#eee8d5',
    textSecondary: '#a3b1b1',
    textMuted: '#839496',
    textSubtle: '#657b83',
    accent: '#2aa198',
    accentStrong: '#268bd2',
    link: '#268bd2',
    cmActiveLine: 'rgba(13, 69, 84, 0.55)',
    codeBg: '#00212b',
    inlineCodeBg: 'rgba(13, 69, 84, 0.9)',
    inlineCodeBorder: 'rgba(36, 102, 120, 0.8)',
    inlineCodeColor: '#2aa198',
    scrollbarThumb: '#1b596a',
    scrollbarThumbHover: '#287287',
    scrollbarTrack: 'transparent',
  },
  {
    id: 'rose-pine',
    label: 'Rosé Pine',
    group: 'dark',
    bgPrimary: '#191724',
    bgSecondary: '#1f1d2e',
    bgSecondaryAlpha: 'rgba(31, 29, 46, 0.84)',
    bgElevated: '#26233a',
    bgHover: '#312d4a',
    borderSubtle: '#2e2a45',
    borderStrong: '#403d52',
    textPrimary: '#e0def4',
    textHeading: '#f2f0fc',
    textSecondary: '#c4bfd9',
    textMuted: '#908caa',
    textSubtle: '#6e6a86',
    accent: '#ebbcba',
    accentStrong: '#c4a7e7',
    link: '#9ccfd8',
    cmActiveLine: 'rgba(38, 35, 58, 0.58)',
    codeBg: '#14121e',
    inlineCodeBg: 'rgba(38, 35, 58, 0.92)',
    inlineCodeBorder: 'rgba(64, 61, 82, 0.85)',
    inlineCodeColor: '#ebbcba',
    scrollbarThumb: '#393552',
    scrollbarThumbHover: '#524f67',
    scrollbarTrack: 'transparent',
  },
  {
    id: 'gruvbox-dark',
    label: 'Gruvbox Dark',
    group: 'dark',
    bgPrimary: '#282828',
    bgSecondary: '#1d2021',
    bgSecondaryAlpha: 'rgba(29, 32, 33, 0.86)',
    bgElevated: '#3c3836',
    bgHover: '#504945',
    borderSubtle: '#3c3836',
    borderStrong: '#504945',
    textPrimary: '#ebdbb2',
    textHeading: '#fbf1c7',
    textSecondary: '#d5c4a1',
    textMuted: '#a89984',
    textSubtle: '#7c6f64',
    accent: '#fabd2f',
    accentStrong: '#d79921',
    link: '#83a598',
    cmActiveLine: 'rgba(60, 56, 54, 0.52)',
    codeBg: '#1d2021',
    inlineCodeBg: 'rgba(60, 56, 54, 0.92)',
    inlineCodeBorder: 'rgba(80, 73, 69, 0.85)',
    inlineCodeColor: '#fabd2f',
    scrollbarThumb: '#504945',
    scrollbarThumbHover: '#665c54',
    scrollbarTrack: 'transparent',
  },

  // Light & Paper Themes (4)
  {
    id: 'light',
    label: 'Soft Paper Light',
    group: 'light',
    bgPrimary: '#faf8f5',
    bgSecondary: '#f2efe9',
    bgSecondaryAlpha: 'rgba(242, 239, 233, 0.88)',
    bgElevated: '#e7e2d8',
    bgHover: '#e5dfd3',
    borderSubtle: '#dcd6ca',
    borderStrong: '#c9c1b2',
    textPrimary: '#1c1917',
    textHeading: '#0c0a09',
    textSecondary: '#3f3a36',
    textMuted: '#57534e',
    textSubtle: '#78716c',
    accent: '#0e7490',
    accentStrong: '#0891b2',
    link: '#0284c7',
    cmActiveLine: 'rgba(231, 226, 216, 0.65)',
    codeBg: '#f2efe9',
    inlineCodeBg: '#efeae0',
    inlineCodeBorder: '#d6cfc2',
    inlineCodeColor: '#0e7490',
    scrollbarThumb: '#c9c1b2',
    scrollbarThumbHover: '#a89f8e',
    scrollbarTrack: 'transparent',
  },
  {
    id: 'solarized-light',
    label: 'Warm Sepia (Solarized Light)',
    group: 'light',
    bgPrimary: '#fdf6e3',
    bgSecondary: '#eee8d5',
    bgSecondaryAlpha: 'rgba(238, 232, 213, 0.9)',
    bgElevated: '#e5dec9',
    bgHover: '#ded6bf',
    borderSubtle: '#d6ceb6',
    borderStrong: '#bfb59b',
    textPrimary: '#3b4252',
    textHeading: '#073642',
    textSecondary: '#4d5866',
    textMuted: '#657b83',
    textSubtle: '#839496',
    accent: '#268bd2',
    accentStrong: '#1d72b0',
    link: '#268bd2',
    cmActiveLine: 'rgba(229, 222, 201, 0.62)',
    codeBg: '#eee8d5',
    inlineCodeBg: '#e8e1cc',
    inlineCodeBorder: '#d3cab0',
    inlineCodeColor: '#268bd2',
    scrollbarThumb: '#c7bfa7',
    scrollbarThumbHover: '#ada38a',
    scrollbarTrack: 'transparent',
  },
  {
    id: 'catppuccin-latte',
    label: 'Catppuccin Latte',
    group: 'light',
    bgPrimary: '#eff1f5',
    bgSecondary: '#e6e9ef',
    bgSecondaryAlpha: 'rgba(230, 233, 239, 0.9)',
    bgElevated: '#dce0e8',
    bgHover: '#d3d8e2',
    borderSubtle: '#ccd0da',
    borderStrong: '#b4bac8',
    textPrimary: '#4c4f69',
    textHeading: '#2b2d3f',
    textSecondary: '#5c5f77',
    textMuted: '#6c6f85',
    textSubtle: '#8c8fa1',
    accent: '#1e66f5',
    accentStrong: '#1754d1',
    link: '#1e66f5',
    cmActiveLine: 'rgba(220, 224, 232, 0.68)',
    codeBg: '#e6e9ef',
    inlineCodeBg: '#dce0e8',
    inlineCodeBorder: '#c5cad6',
    inlineCodeColor: '#1e66f5',
    scrollbarThumb: '#bcc0cc',
    scrollbarThumbHover: '#9ca0b0',
    scrollbarTrack: 'transparent',
  },
  {
    id: 'everforest-light',
    label: 'Everforest Soft Light',
    group: 'light',
    bgPrimary: '#f3ead3',
    bgSecondary: '#eae0c8',
    bgSecondaryAlpha: 'rgba(234, 224, 200, 0.9)',
    bgElevated: '#e0d5ba',
    bgHover: '#d7cab0',
    borderSubtle: '#d3c6aa',
    borderStrong: '#bdb093',
    textPrimary: '#5c6a72',
    textHeading: '#3a454b',
    textSecondary: '#66747c',
    textMuted: '#7a8478',
    textSubtle: '#939f91',
    accent: '#3a94c5',
    accentStrong: '#2c7ca8',
    link: '#3a94c5',
    cmActiveLine: 'rgba(224, 213, 186, 0.65)',
    codeBg: '#eae0c8',
    inlineCodeBg: '#e0d5ba',
    inlineCodeBorder: '#cbbd9f',
    inlineCodeColor: '#3a94c5',
    scrollbarThumb: '#c2b599',
    scrollbarThumbHover: '#a89a7d',
    scrollbarTrack: 'transparent',
  },
];

export const DARK_THEME_PRESETS: ThemePresetDefinition[] = APP_THEME_PRESETS.filter(
  t => t.group === 'dark'
);

export const LIGHT_THEME_PRESETS: ThemePresetDefinition[] = APP_THEME_PRESETS.filter(
  t => t.group === 'light'
);

const THEME_MAP = new Map<string, ThemePresetDefinition>(
  APP_THEME_PRESETS.map(theme => [theme.id, theme])
);

export function getThemePreset(themeId?: string | null): ThemePresetDefinition {
  if (themeId && THEME_MAP.has(themeId)) {
    return THEME_MAP.get(themeId)!;
  }
  return APP_THEME_PRESETS[0];
}

export function isLightTheme(themeId?: string | null): boolean {
  return getThemePreset(themeId).group === 'light';
}

export function applyWorkspaceTheme(themeId?: string | null): ThemePresetDefinition {
  const theme = getThemePreset(themeId);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme.id);
    root.setAttribute('data-theme-mode', theme.group);

    // Apply standard CSS variables + internal --nn-* tokens live so hover previews
    // and CSS variable readers update instantaneously with zero flicker.
    const style = root.style;
    style.colorScheme = theme.group;
    style.setProperty('--bg-primary', theme.bgPrimary);
    style.setProperty('--bg-secondary', theme.bgSecondary);
    style.setProperty('--bg-elevated', theme.bgElevated);
    style.setProperty('--border-subtle', theme.borderSubtle);
    style.setProperty('--text-primary', theme.textPrimary);
    style.setProperty('--accent', theme.accent);

    style.setProperty('--nn-bg-canvas', theme.bgPrimary);
    style.setProperty('--nn-bg-surface', theme.bgSecondary);
    style.setProperty('--nn-bg-surface-alpha', theme.bgSecondaryAlpha);
    style.setProperty('--nn-bg-elevated', theme.bgElevated);
    style.setProperty('--nn-bg-hover', theme.bgHover);
    style.setProperty('--nn-border', theme.borderSubtle);
    style.setProperty('--nn-border-strong', theme.borderStrong);
    style.setProperty('--nn-text-primary', theme.textPrimary);
    style.setProperty('--nn-text-heading', theme.textHeading);
    style.setProperty('--nn-text-secondary', theme.textSecondary);
    style.setProperty('--nn-text-muted', theme.textMuted);
    style.setProperty('--nn-text-subtle', theme.textSubtle);
    style.setProperty('--nn-accent', theme.accent);
    style.setProperty('--nn-accent-strong', theme.accentStrong);
    style.setProperty('--nn-link', theme.link);
    style.setProperty('--nn-cm-active-line', theme.cmActiveLine);
    style.setProperty('--nn-code-bg', theme.codeBg);
    style.setProperty('--nn-inline-code-bg', theme.inlineCodeBg);
    style.setProperty('--nn-inline-code-border', theme.inlineCodeBorder);
    style.setProperty('--nn-inline-code-color', theme.inlineCodeColor);
    style.setProperty('--nn-scrollbar-thumb', theme.scrollbarThumb);
    style.setProperty('--nn-scrollbar-thumb-hover', theme.scrollbarThumbHover);
    style.setProperty('--nn-scrollbar-track', theme.scrollbarTrack);
  }
  return theme;
}
