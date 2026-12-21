export type AppThemeId = 'heritage' | 'ocean' | 'slate' | 'terracotta' | 'royal' | 'forest';

export interface AppThemeDefinition {
  id: AppThemeId;
  name: string;
  tagline: string;
  swatches: [string, string, string];
  vars: Record<string, string>;
}

export const DEFAULT_APP_THEME_ID: AppThemeId = 'heritage';

const APP_THEME_STORAGE_KEY = 'demaadi_app_theme_v1';

export const APP_THEMES: readonly AppThemeDefinition[] = [
  {
    id: 'heritage',
    name: 'Heritage Classic',
    tagline: 'Signature Red, Gold & Green',
    swatches: ['#C8161D', '#F5C400', '#006B3F'],
    vars: {
      '--theme-header-bg': '#C8161D',
      '--theme-header-ink': '#FFFFFF',
      '--theme-accent': '#C8161D',
      '--theme-surface': '#FFFFFF',
      '--theme-workspace': '#F6F7F9',
      '--theme-ink': '#0B1220',
      '--theme-tile-1-bg': '#C8161D',
      '--theme-tile-1-hover': '#B21319',
      '--theme-tile-1-border': '#9E1117',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#FEE2E2',
      '--theme-tile-1-btn-ink': '#C8161D',
      '--theme-tile-2-bg': '#F5C400',
      '--theme-tile-2-hover': '#E8B800',
      '--theme-tile-2-border': '#C99A00',
      '--theme-tile-2-footer': '#FFEC99',
      '--theme-tile-2-ink': '#2E1600',
      '--theme-tile-2-muted': '#5C2B04',
      '--theme-tile-2-badge-bg': '#78350F',
      '--theme-tile-3-bg': '#006B3F',
      '--theme-tile-3-hover': '#005C36',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#D1FAE5',
      '--theme-tile-3-accent': '#FCD116',
    },
  },
  {
    id: 'ocean',
    name: 'Ocean & Amber',
    tagline: 'Deep Cobalt, Warm Amber & Teal',
    swatches: ['#0F4C81', '#F59E0B', '#0D9488'],
    vars: {
      '--theme-header-bg': '#0F4C81',
      '--theme-header-ink': '#FFFFFF',
      '--theme-accent': '#0F4C81',
      '--theme-surface': '#FFFFFF',
      '--theme-workspace': '#F0F6FC',
      '--theme-ink': '#0B1220',
      '--theme-tile-1-bg': '#0F4C81',
      '--theme-tile-1-hover': '#0C3E6B',
      '--theme-tile-1-border': '#0A3154',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#DBEAFE',
      '--theme-tile-1-btn-ink': '#0F4C81',
      '--theme-tile-2-bg': '#F59E0B',
      '--theme-tile-2-hover': '#D97706',
      '--theme-tile-2-border': '#B45309',
      '--theme-tile-2-footer': '#FEF3C7',
      '--theme-tile-2-ink': '#3B1A00',
      '--theme-tile-2-muted': '#6B3305',
      '--theme-tile-2-badge-bg': '#78350F',
      '--theme-tile-3-bg': '#0D9488',
      '--theme-tile-3-hover': '#0F766E',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#CCFBF1',
      '--theme-tile-3-accent': '#FDE68A',
    },
  },
  {
    id: 'slate',
    name: 'Midnight Slate',
    tagline: 'Royal Blue, Ochre & Emerald',
    swatches: ['#1E3A8A', '#D97706', '#059669'],
    vars: {
      '--theme-header-bg': '#0F172A',
      '--theme-header-ink': '#FFFFFF',
      '--theme-accent': '#1D4ED8',
      '--theme-surface': '#F8FAFC',
      '--theme-workspace': '#E2E8F0',
      '--theme-ink': '#0F172A',
      '--theme-tile-1-bg': '#1E3A8A',
      '--theme-tile-1-hover': '#1E40AF',
      '--theme-tile-1-border': '#172554',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#DBEAFE',
      '--theme-tile-1-btn-ink': '#1E3A8A',
      '--theme-tile-2-bg': '#F59E0B',
      '--theme-tile-2-hover': '#D97706',
      '--theme-tile-2-border': '#B45309',
      '--theme-tile-2-footer': '#FDE68A',
      '--theme-tile-2-ink': '#271400',
      '--theme-tile-2-muted': '#5C2B04',
      '--theme-tile-2-badge-bg': '#78350F',
      '--theme-tile-3-bg': '#047857',
      '--theme-tile-3-hover': '#065F46',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#D1FAE5',
      '--theme-tile-3-accent': '#FDE047',
    },
  },
  {
    id: 'terracotta',
    name: 'Savannah Earth',
    tagline: 'Sienna, Sunlit Gold & Leaf Green',
    swatches: ['#9A3412', '#EAB308', '#166534'],
    vars: {
      '--theme-header-bg': '#7C2D12',
      '--theme-header-ink': '#FFFFFF',
      '--theme-accent': '#9A3412',
      '--theme-surface': '#FFFDF9',
      '--theme-workspace': '#F7F3EC',
      '--theme-ink': '#1C1917',
      '--theme-tile-1-bg': '#9A3412',
      '--theme-tile-1-hover': '#7C2D12',
      '--theme-tile-1-border': '#6B240E',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#FFEDD5',
      '--theme-tile-1-btn-ink': '#9A3412',
      '--theme-tile-2-bg': '#EAB308',
      '--theme-tile-2-hover': '#CA8A04',
      '--theme-tile-2-border': '#A16207',
      '--theme-tile-2-footer': '#FEF9C3',
      '--theme-tile-2-ink': '#3A1D00',
      '--theme-tile-2-muted': '#633404',
      '--theme-tile-2-badge-bg': '#713F12',
      '--theme-tile-3-bg': '#166534',
      '--theme-tile-3-hover': '#14532D',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#DCFCE7',
      '--theme-tile-3-accent': '#FDE047',
    },
  },
  {
    id: 'royal',
    name: 'Royal Indigo',
    tagline: 'Indigo, Marigold & Deep Teal',
    swatches: ['#4338CA', '#F5B700', '#0F766E'],
    vars: {
      '--theme-header-bg': '#312E81',
      '--theme-header-ink': '#FFFFFF',
      '--theme-accent': '#4338CA',
      '--theme-surface': '#FFFFFF',
      '--theme-workspace': '#F5F3FF',
      '--theme-ink': '#1E1B4B',
      '--theme-tile-1-bg': '#4338CA',
      '--theme-tile-1-hover': '#3730A3',
      '--theme-tile-1-border': '#312E81',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#E0E7FF',
      '--theme-tile-1-btn-ink': '#3730A3',
      '--theme-tile-2-bg': '#F5B700',
      '--theme-tile-2-hover': '#E0A500',
      '--theme-tile-2-border': '#B88600',
      '--theme-tile-2-footer': '#FEF08A',
      '--theme-tile-2-ink': '#2E1A00',
      '--theme-tile-2-muted': '#5C3400',
      '--theme-tile-2-badge-bg': '#713F12',
      '--theme-tile-3-bg': '#0F766E',
      '--theme-tile-3-hover': '#115E59',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#CCFBF1',
      '--theme-tile-3-accent': '#FDE047',
    },
  },
  {
    id: 'forest',
    name: 'Botanical Mint',
    tagline: 'Pine Green, Citrus Gold & Cyan',
    swatches: ['#065F46', '#FACC15', '#155E75'],
    vars: {
      '--theme-header-bg': '#14532D',
      '--theme-header-ink': '#FFFFFF',
      '--theme-accent': '#065F46',
      '--theme-surface': '#F9FCFA',
      '--theme-workspace': '#EDF5F0',
      '--theme-ink': '#0C1A13',
      '--theme-tile-1-bg': '#065F46',
      '--theme-tile-1-hover': '#064E3B',
      '--theme-tile-1-border': '#022C22',
      '--theme-tile-1-ink': '#FFFFFF',
      '--theme-tile-1-muted': '#D1FAE5',
      '--theme-tile-1-btn-ink': '#065F46',
      '--theme-tile-2-bg': '#FACC15',
      '--theme-tile-2-hover': '#EAB308',
      '--theme-tile-2-border': '#CA8A04',
      '--theme-tile-2-footer': '#FEF9C3',
      '--theme-tile-2-ink': '#361A00',
      '--theme-tile-2-muted': '#5E3004',
      '--theme-tile-2-badge-bg': '#713F12',
      '--theme-tile-3-bg': '#155E75',
      '--theme-tile-3-hover': '#164E63',
      '--theme-tile-3-ink': '#FFFFFF',
      '--theme-tile-3-muted': '#CFFAFE',
      '--theme-tile-3-accent': '#FDE047',
    },
  },
];

export function getAppTheme(themeId: string | null | undefined): AppThemeDefinition {
  return APP_THEMES.find((t) => t.id === themeId) || APP_THEMES[0];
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
  for (const [key, value] of Object.entries(theme.vars)) {
    root.style.setProperty(key, value);
  }
}
