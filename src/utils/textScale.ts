import type {CSSProperties} from 'react';

export interface AppFontOption {
  id: AppFontId;
  label: string;
  category: string;
  family: string;
}

export type AppFontId =
  | 'system'
  | 'dm-sans'
  | 'arial'
  | 'times-new-roman'
  | 'georgia'
  | 'verdana'
  | 'roboto'
  | 'jetbrains-mono';

export const APP_FONT_OPTIONS: readonly AppFontOption[] = [
  {
    id: 'system',
    label: 'Device Default',
    category: 'System',
    family: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
  {
    id: 'dm-sans',
    label: 'DM Sans',
    category: 'Clean Modern',
    family: '"DM Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  {
    id: 'arial',
    label: 'Arial',
    category: 'Classic Sans',
    family: 'Arial, "Helvetica Neue", Helvetica, sans-serif',
  },
  {
    id: 'times-new-roman',
    label: 'Times New Roman',
    category: 'Classic Serif',
    family: '"Times New Roman", Times, Georgia, serif',
  },
  {
    id: 'georgia',
    label: 'Georgia',
    category: 'Readable Serif',
    family: 'Georgia, "Times New Roman", Times, serif',
  },
  {
    id: 'verdana',
    label: 'Verdana',
    category: 'High Legibility',
    family: 'Verdana, Geneva, Tahoma, sans-serif',
  },
  {
    id: 'roboto',
    label: 'Roboto',
    category: 'Android Clean',
    family: 'Roboto, "Noto Sans", system-ui, -apple-system, sans-serif',
  },
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    category: 'Barcode & Code',
    family: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  },
] as const;

export const DEFAULT_APP_FONT_ID: AppFontId = 'dm-sans';
const FONT_FAMILY_STORAGE_KEY = 'demaadi_font_family_v1';

// Graduation starts at 0.5 and steps by 0.1 (0.5, 0.6, 0.7 ... 3.0), adapting proportionally to the device root font size (1rem).
export const TEXT_SCALE_STEPS: readonly number[] = Array.from({length: 26}, (_, idx) =>
  Number((0.5 + idx * 0.1).toFixed(1)),
);

export const DEFAULT_TEXT_SCALE_INDEX = 5; // 1.0x (matches device default font size)

const TEXT_SCALE_STORAGE_KEY = 'demaadi_text_scale_index_v3';

export function getAppFontOption(id: AppFontId): AppFontOption {
  return APP_FONT_OPTIONS.find((opt) => opt.id === id) ?? APP_FONT_OPTIONS[1]!;
}

export function loadSavedFontId(): AppFontId {
  if (typeof window === 'undefined') {
    return DEFAULT_APP_FONT_ID;
  }
  try {
    const raw = window.localStorage.getItem(FONT_FAMILY_STORAGE_KEY);
    if (raw && APP_FONT_OPTIONS.some((opt) => opt.id === raw)) {
      return raw as AppFontId;
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_APP_FONT_ID;
}

export function saveFontId(fontId: AppFontId): void {
  if (typeof window === 'undefined') {
    return;
  }
  const safeId: AppFontId = APP_FONT_OPTIONS.some((opt) => opt.id === fontId)
    ? fontId
    : DEFAULT_APP_FONT_ID;
  try {
    window.localStorage.setItem(FONT_FAMILY_STORAGE_KEY, safeId);
  } catch {
    // Ignore storage access errors
  }
}

export function applyGlobalFontFamily(fontId: AppFontId): void {
  if (typeof document === 'undefined') {
    return;
  }
  const option = getAppFontOption(fontId);
  const root = document.documentElement;
  root.style.setProperty('--app-font-family', option.family);
  root.style.setProperty('--font-sans', option.family);
  root.style.setProperty('--font-display', option.family);
}

export function loadSavedScaleIndex(): number {
  if (typeof window === 'undefined') {
    return DEFAULT_TEXT_SCALE_INDEX;
  }
  try {
    const raw = window.localStorage.getItem(TEXT_SCALE_STORAGE_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed < TEXT_SCALE_STEPS.length) {
        return parsed;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_TEXT_SCALE_INDEX;
}

export function saveScaleIndex(index: number): void {
  if (typeof window === 'undefined') {
    return;
  }
  const safeIndex = Math.max(0, Math.min(TEXT_SCALE_STEPS.length - 1, Math.round(index)));
  try {
    window.localStorage.setItem(TEXT_SCALE_STORAGE_KEY, String(safeIndex));
  } catch {
    // Ignore storage access errors
  }
}

// 1rem tracks the user's device/browser default font size (e.g. Dynamic Type / Android font scaling).
export const BASE_UNIFIED_FONT_REM = 1;

export function applyGlobalTextScale(textScale: number): void {
  if (typeof document === 'undefined') {
    return;
  }
  const safeScale =
    Number.isFinite(textScale) && textScale > 0
      ? textScale
      : TEXT_SCALE_STEPS[DEFAULT_TEXT_SCALE_INDEX]!;
  const root = document.documentElement;
  root.style.setProperty('--app-text-scale', String(safeScale));
  root.style.setProperty('--app-font-size', `calc(${BASE_UNIFIED_FONT_REM}rem * ${safeScale})`);
}

export function scaledClampStyle(
  _minRem: number,
  _vw: number,
  _maxRem: number,
  textScale = 1,
  lineHeight = 1.35,
): CSSProperties {
  const safeScale = Number.isFinite(textScale) && textScale > 0 ? textScale : 1;
  return {
    fontSize: `var(--app-font-size, calc(${BASE_UNIFIED_FONT_REM}rem * ${safeScale}))`,
    lineHeight,
  };
}

export function scaledRemStyle(
  _baseRem: number,
  textScale = 1,
  lineHeight = 1.35,
): CSSProperties {
  const safeScale = Number.isFinite(textScale) && textScale > 0 ? textScale : 1;
  return {
    fontSize: `var(--app-font-size, calc(${BASE_UNIFIED_FONT_REM}rem * ${safeScale}))`,
    lineHeight,
  };
}
