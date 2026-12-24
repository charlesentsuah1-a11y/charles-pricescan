export type AppThemeId =
  | 'blue'
  | 'green'
  | 'brown'
  | 'black'
  | 'red-velvet'
  | 'wine'
  | 'violet'
  | 'orange'
  | 'gold';

export interface AppThemeDefinition {
  id: AppThemeId;
  name: string;
  tagline: string;
  isDark?: boolean;
  swatches: [string, string, string, string];
  vars: Record<string, string>;
}

export const DEFAULT_APP_THEME_ID: AppThemeId = 'blue';

const APP_THEME_STORAGE_KEY = 'demaadi_app_theme_v2';

export const APP_THEMES: readonly AppThemeDefinition[] = [
  {
    id: 'blue',
    name: 'Shades of Blue',
    tagline: 'Navy, Cobalt, Cerulean & Sky',
    swatches: ['#0A2463', '#1D4ED8', '#0284C7', '#38BDF8'],
    vars: {
      '--theme-header-bg': 'linear-gradient(120deg, #0A2463 0%, #1E40AF 60%, #0369A1 100%)',
      '--theme-header-solid': '#0A2463',
      '--theme-header-ink': '#FFFFFF',
      '--theme-accent': '#1D4ED8',
      '--theme-accent-hover': '#1E40AF',
      '--theme-accent-soft': '#EFF6FF',
      '--theme-accent-border': '#BFDBFE',
      '--theme-accent-ink': '#1E3A8A',
      '--theme-surface': '#FFFFFF',
      '--theme-surface-alt': '#F0F7FF',
      '--theme-workspace': '#E8F2FC',
      '--theme-border': '#C8DCF5',
      '--theme-ink': '#0A192F',
      '--theme-ink-muted': '#3B5678',
      '--theme-tile-1-bg': '#0A2463',
      '--theme-tile-1-hover': '#0F3080',
      '--theme-tile-1-border': '#081B4B',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#DBEAFE',
      '--theme-tile-1-btn-ink': '#0A2463',
      '--theme-tile-2-bg': '#38BDF8',
      '--theme-tile-2-hover': '#0EA5E9',
      '--theme-tile-2-border': '#0284C7',
      '--theme-tile-2-footer': '#BAE6FD',
      '--theme-tile-2-ink': '#062038',
      '--theme-tile-2-muted': '#0C4A6E',
      '--theme-tile-2-badge-bg': '#0369A1',
      '--theme-tile-3-bg': '#1D4ED8',
      '--theme-tile-3-hover': '#1E40AF',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#E0F2FE',
      '--theme-tile-3-accent': '#7DD3FC',
      '--theme-meta-color': '#0A2463',
    },
  },
  {
    id: 'green',
    name: 'Green',
    tagline: 'Pine, Emerald, Jade & Mint',
    swatches: ['#064E3B', '#059669', '#0D9488', '#34D399'],
    vars: {
      '--theme-header-bg': 'linear-gradient(120deg, #064E3B 0%, #047857 60%, #0F766E 100%)',
      '--theme-header-solid': '#064E3B',
      '--theme-header-ink': '#FFFFFF',
      '--theme-accent': '#047857',
      '--theme-accent-hover': '#065F46',
      '--theme-accent-soft': '#ECFDF5',
      '--theme-accent-border': '#A7F3D0',
      '--theme-accent-ink': '#064E3B',
      '--theme-surface': '#FFFFFF',
      '--theme-surface-alt': '#F0FDF8',
      '--theme-workspace': '#E6F5EE',
      '--theme-border': '#BDE5D3',
      '--theme-ink': '#052E1E',
      '--theme-ink-muted': '#2F5E4B',
      '--theme-tile-1-bg': '#064E3B',
      '--theme-tile-1-hover': '#065F46',
      '--theme-tile-1-border': '#022C22',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#D1FAE5',
      '--theme-tile-1-btn-ink': '#064E3B',
      '--theme-tile-2-bg': '#6EE7B7',
      '--theme-tile-2-hover': '#34D399',
      '--theme-tile-2-border': '#10B981',
      '--theme-tile-2-footer': '#D1FAE5',
      '--theme-tile-2-ink': '#022C22',
      '--theme-tile-2-muted': '#065F46',
      '--theme-tile-2-badge-bg': '#047857',
      '--theme-tile-3-bg': '#0F766E',
      '--theme-tile-3-hover': '#115E59',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#CCFBF1',
      '--theme-tile-3-accent': '#A7F3D0',
      '--theme-meta-color': '#064E3B',
    },
  },
  {
    id: 'brown',
    name: 'Brown',
    tagline: 'Espresso, Cocoa, Walnut & Sand',
    swatches: ['#3E2723', '#6D4C41', '#A16207', '#D6B08C'],
    vars: {
      '--theme-header-bg': 'linear-gradient(120deg, #2D1A16 0%, #4E342E 60%, #6D4C41 100%)',
      '--theme-header-solid': '#3E2723',
      '--theme-header-ink': '#FFF8F1',
      '--theme-accent': '#6D4C41',
      '--theme-accent-hover': '#4E342E',
      '--theme-accent-soft': '#FBF3EC',
      '--theme-accent-border': '#E4CEBC',
      '--theme-accent-ink': '#3E2723',
      '--theme-surface': '#FFFCF9',
      '--theme-surface-alt': '#F7EFE7',
      '--theme-workspace': '#EFE5DA',
      '--theme-border': '#D9C6B3',
      '--theme-ink': '#261712',
      '--theme-ink-muted': '#5C4338',
      '--theme-tile-1-bg': '#3E2723',
      '--theme-tile-1-hover': '#4E342E',
      '--theme-tile-1-border': '#281815',
      '--theme-tile-1-ink': '#FFF8F1',
      '--theme-tile-1-muted': '#EFEBE9',
      '--theme-tile-1-btn-ink': '#3E2723',
      '--theme-tile-2-bg': '#DFBE9F',
      '--theme-tile-2-hover': '#CFA986',
      '--theme-tile-2-border': '#A67C52',
      '--theme-tile-2-footer': '#F2E0CE',
      '--theme-tile-2-ink': '#26150A',
      '--theme-tile-2-muted': '#5D3A1E',
      '--theme-tile-2-badge-bg': '#6D4C41',
      '--theme-tile-3-bg': '#795548',
      '--theme-tile-3-hover': '#5D4037',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#F5EBE6',
      '--theme-tile-3-accent': '#FDE68A',
      '--theme-meta-color': '#3E2723',
    },
  },
  {
    id: 'black',
    name: 'Black',
    tagline: 'Obsidian, Graphite, Carbon & Silver',
    isDark: true,
    swatches: ['#09090B', '#18181B', '#3F3F46', '#E4E4E7'],
    vars: {
      '--theme-header-bg': 'linear-gradient(120deg, #050507 0%, #141418 65%, #27272A 100%)',
      '--theme-header-solid': '#09090B',
      '--theme-header-ink': '#F4F4F5',
      '--theme-accent': '#E4E4E7',
      '--theme-accent-hover': '#FFFFFF',
      '--theme-accent-soft': '#202026',
      '--theme-accent-border': '#3F3F46',
      '--theme-accent-ink': '#F4F4F5',
      '--theme-surface': '#16161A',
      '--theme-surface-alt': '#1E1E24',
      '--theme-workspace': '#0B0B0E',
      '--theme-border': '#2E2E36',
      '--theme-ink': '#F4F4F5',
      '--theme-ink-muted': '#A1A1AA',
      '--theme-tile-1-bg': '#111114',
      '--theme-tile-1-hover': '#18181C',
      '--theme-tile-1-border': '#27272A',
      '--theme-tile-1-ink': '#F4F4F5',
      '--theme-tile-1-muted': '#D4D4D8',
      '--theme-tile-1-btn-ink': '#09090B',
      '--theme-tile-2-bg': '#D4D4D8',
      '--theme-tile-2-hover': '#E4E4E7',
      '--theme-tile-2-border': '#A1A1AA',
      '--theme-tile-2-footer': '#E4E4E7',
      '--theme-tile-2-ink': '#09090B',
      '--theme-tile-2-muted': '#27272A',
      '--theme-tile-2-badge-bg': '#18181B',
      '--theme-tile-3-bg': '#27272A',
      '--theme-tile-3-hover': '#3F3F46',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#E4E4E7',
      '--theme-tile-3-accent': '#FACC15',
      '--theme-meta-color': '#09090B',
    },
  },
  {
    id: 'red-velvet',
    name: 'Red Velvet',
    tagline: 'Velvet Crimson, Ruby & Rose Blush',
    swatches: ['#4A0710', '#8E1020', '#C81E3A', '#F4A6B1'],
    vars: {
      '--theme-header-bg': 'linear-gradient(120deg, #4A0710 0%, #8E1020 60%, #B41932 100%)',
      '--theme-header-solid': '#6E0C18',
      '--theme-header-ink': '#FFF7F8',
      '--theme-accent': '#9E1123',
      '--theme-accent-hover': '#7A0C1B',
      '--theme-accent-soft': '#FFF1F3',
      '--theme-accent-border': '#F9C4CC',
      '--theme-accent-ink': '#6E0C18',
      '--theme-surface': '#FFFCFC',
      '--theme-surface-alt': '#FCF0F2',
      '--theme-workspace': '#F7E7EA',
      '--theme-border': '#E9C5CB',
      '--theme-ink': '#2A070D',
      '--theme-ink-muted': '#6E3540',
      '--theme-tile-1-bg': '#7C0D1B',
      '--theme-tile-1-hover': '#630A16',
      '--theme-tile-1-border': '#4A0710',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#FFE4E8',
      '--theme-tile-1-btn-ink': '#7C0D1B',
      '--theme-tile-2-bg': '#F7C1C9',
      '--theme-tile-2-hover': '#F2A9B4',
      '--theme-tile-2-border': '#D97B8A',
      '--theme-tile-2-footer': '#FCE1E5',
      '--theme-tile-2-ink': '#3B0811',
      '--theme-tile-2-muted': '#6E1E2B',
      '--theme-tile-2-badge-bg': '#8E1020',
      '--theme-tile-3-bg': '#B41932',
      '--theme-tile-3-hover': '#921328',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#FFE4E8',
      '--theme-tile-3-accent': '#FDE68A',
      '--theme-meta-color': '#6E0C18',
    },
  },
  {
    id: 'wine',
    name: 'Wine',
    tagline: 'Cabernet, Merlot, Bordeaux & Plum',
    swatches: ['#36081E', '#5D1033', '#841C48', '#D8A2B8'],
    vars: {
      '--theme-header-bg': 'linear-gradient(120deg, #2D0619 0%, #5D1033 60%, #7C1945 100%)',
      '--theme-header-solid': '#4A0D29',
      '--theme-header-ink': '#FDF4F8',
      '--theme-accent': '#6E123B',
      '--theme-accent-hover': '#520D2C',
      '--theme-accent-soft': '#FAF0F5',
      '--theme-accent-border': '#E8BDD0',
      '--theme-accent-ink': '#4A0D29',
      '--theme-surface': '#FFFDFE',
      '--theme-surface-alt': '#F8EDF2',
      '--theme-workspace': '#F1E2E9',
      '--theme-border': '#DEC2CF',
      '--theme-ink': '#260816',
      '--theme-ink-muted': '#66344B',
      '--theme-tile-1-bg': '#4A0D29',
      '--theme-tile-1-hover': '#3A0A20',
      '--theme-tile-1-border': '#2B0617',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#F8DAE8',
      '--theme-tile-1-btn-ink': '#4A0D29',
      '--theme-tile-2-bg': '#E6BDD0',
      '--theme-tile-2-hover': '#DBA5BE',
      '--theme-tile-2-border': '#B86E91',
      '--theme-tile-2-footer': '#F5DFE9',
      '--theme-tile-2-ink': '#2E091A',
      '--theme-tile-2-muted': '#5D1E3A',
      '--theme-tile-2-badge-bg': '#6E123B',
      '--theme-tile-3-bg': '#7C1945',
      '--theme-tile-3-hover': '#641337',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#FCE7F1',
      '--theme-tile-3-accent': '#FDE68A',
      '--theme-meta-color': '#4A0D29',
    },
  },
  {
    id: 'violet',
    name: 'Violet',
    tagline: 'Amethyst, Royal Violet & Lavender',
    swatches: ['#2E1065', '#5B21B6', '#7C3AED', '#C4B5FD'],
    vars: {
      '--theme-header-bg': 'linear-gradient(120deg, #2E1065 0%, #5B21B6 60%, #7C3AED 100%)',
      '--theme-header-solid': '#3B0764',
      '--theme-header-ink': '#FFFFFF',
      '--theme-accent': '#6D28D9',
      '--theme-accent-hover': '#5B21B6',
      '--theme-accent-soft': '#F5F3FF',
      '--theme-accent-border': '#DDD6FE',
      '--theme-accent-ink': '#4C1D95',
      '--theme-surface': '#FFFFFF',
      '--theme-surface-alt': '#F5F2FF',
      '--theme-workspace': '#ECE7FB',
      '--theme-border': '#D4C9F5',
      '--theme-ink': '#1E1140',
      '--theme-ink-muted': '#52417A',
      '--theme-tile-1-bg': '#3B0764',
      '--theme-tile-1-hover': '#2E1065',
      '--theme-tile-1-border': '#1E0836',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#EDE9FE',
      '--theme-tile-1-btn-ink': '#4C1D95',
      '--theme-tile-2-bg': '#C4B5FD',
      '--theme-tile-2-hover': '#A78BFA',
      '--theme-tile-2-border': '#8B5CF6',
      '--theme-tile-2-footer': '#EDE9FE',
      '--theme-tile-2-ink': '#1E0A3C',
      '--theme-tile-2-muted': '#4C1D95',
      '--theme-tile-2-badge-bg': '#5B21B6',
      '--theme-tile-3-bg': '#6D28D9',
      '--theme-tile-3-hover': '#5B21B6',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#F3E8FF',
      '--theme-tile-3-accent': '#DDD6FE',
      '--theme-meta-color': '#3B0764',
    },
  },
  {
    id: 'orange',
    name: 'Orange',
    tagline: 'Burnt Sienna, Tangerine & Apricot',
    swatches: ['#7C2D12', '#C2410C', '#EA580C', '#FDBA74'],
    vars: {
      '--theme-header-bg': 'linear-gradient(120deg, #7C2D12 0%, #C2410C 60%, #EA580C 100%)',
      '--theme-header-solid': '#9A3412',
      '--theme-header-ink': '#FFFFFF',
      '--theme-accent': '#C2410C',
      '--theme-accent-hover': '#9A3412',
      '--theme-accent-soft': '#FFF7ED',
      '--theme-accent-border': '#FED7AA',
      '--theme-accent-ink': '#7C2D12',
      '--theme-surface': '#FFFDFA',
      '--theme-surface-alt': '#FFF5EB',
      '--theme-workspace': '#FAEBDC',
      '--theme-border': '#F2CEAA',
      '--theme-ink': '#2C1206',
      '--theme-ink-muted': '#704127',
      '--theme-tile-1-bg': '#9A3412',
      '--theme-tile-1-hover': '#7C2D12',
      '--theme-tile-1-border': '#63210B',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#FFEDD5',
      '--theme-tile-1-btn-ink': '#9A3412',
      '--theme-tile-2-bg': '#FDBA74',
      '--theme-tile-2-hover': '#FB923C',
      '--theme-tile-2-border': '#EA580C',
      '--theme-tile-2-footer': '#FFEDD5',
      '--theme-tile-2-ink': '#3B1402',
      '--theme-tile-2-muted': '#7C2D12',
      '--theme-tile-2-badge-bg': '#C2410C',
      '--theme-tile-3-bg': '#EA580C',
      '--theme-tile-3-hover': '#C2410C',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#FFF7ED',
      '--theme-tile-3-accent': '#FEF08A',
      '--theme-meta-color': '#9A3412',
    },
  },
  {
    id: 'gold',
    name: 'Gold',
    tagline: 'Antique Bronze, Imperial Gold & Ivory',
    swatches: ['#4D3200', '#8A5A00', '#CA8A04', '#FACC15'],
    vars: {
      '--theme-header-bg': 'linear-gradient(120deg, #4D3200 0%, #854D0E 58%, #A16207 100%)',
      '--theme-header-solid': '#6B4400',
      '--theme-header-ink': '#FFFDF2',
      '--theme-accent': '#A16207',
      '--theme-accent-hover': '#854D0E',
      '--theme-accent-soft': '#FEFCE8',
      '--theme-accent-border': '#FDE047',
      '--theme-accent-ink': '#5C3A00',
      '--theme-surface': '#FFFFFA',
      '--theme-surface-alt': '#FCF8E8',
      '--theme-workspace': '#F5EFD6',
      '--theme-border': '#E4D49E',
      '--theme-ink': '#261B00',
      '--theme-ink-muted': '#614C1A',
      '--theme-tile-1-bg': '#6B4400',
      '--theme-tile-1-hover': '#543500',
      '--theme-tile-1-border': '#3F2800',
      '--theme-tile-1-ink': '#FFFDF2',
      '--theme-tile-1-muted': '#FEF3C7',
      '--theme-tile-1-btn-ink': '#6B4400',
      '--theme-tile-2-bg': '#FACC15',
      '--theme-tile-2-hover': '#EAB308',
      '--theme-tile-2-border': '#CA8A04',
      '--theme-tile-2-footer': '#FEF08A',
      '--theme-tile-2-ink': '#291A00',
      '--theme-tile-2-muted': '#5C3A00',
      '--theme-tile-2-badge-bg': '#78350F',
      '--theme-tile-3-bg': '#A16207',
      '--theme-tile-3-hover': '#854D0E',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#FEF9C3',
      '--theme-tile-3-accent': '#FEF08A',
      '--theme-meta-color': '#6B4400',
    },
  },
];

export function getAppTheme(themeId: string | null | undefined): AppThemeDefinition {
  return APP_THEMES.find((t) => t.id === themeId) || APP_THEMES[0];
}

export function isDarkAppTheme(themeId: string | null | undefined): boolean {
  return Boolean(getAppTheme(themeId).isDark);
}

export function loadSavedThemeId(): AppThemeId {
  if (typeof window === 'undefined') {
    return DEFAULT_APP_THEME_ID;
  }
  try {
    const raw = window.localStorage.getItem(APP_THEME_STORAGE_KEY);
    if (raw && APP_THEMES.some((t) => t.id === raw)) {
      return raw as AppThemeId;
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_APP_THEME_ID;
}

export function saveThemeId(themeId: AppThemeId): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(APP_THEME_STORAGE_KEY, themeId);
  } catch {
    // Ignore storage access errors
  }
}

export function applyAppTheme(themeId: AppThemeId): void {
  if (typeof document === 'undefined') {
    return;
  }
  const theme = getAppTheme(themeId);
  const root = document.documentElement;
  root.setAttribute('data-app-theme', theme.id);
  root.setAttribute('data-theme-mode', theme.isDark ? 'dark' : 'light');
  for (const [key, value] of Object.entries(theme.vars)) {
    root.style.setProperty(key, value);
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme && theme.vars['--theme-meta-color']) {
    metaTheme.setAttribute('content', theme.vars['--theme-meta-color']);
  }
}
