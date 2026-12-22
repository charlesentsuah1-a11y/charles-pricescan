import type {CSSProperties} from 'react';

export const TEXT_SCALE_STEPS = [
  0.5, 0.75, 0.85, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
] as const;

export const DEFAULT_TEXT_SCALE_INDEX = 3; // 1x

const TEXT_SCALE_STORAGE_KEY = 'demaadi_text_scale_index_v1';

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

export const BASE_UNIFIED_FONT_REM = 0.875; // 14px at 1x scale

export function applyGlobalTextScale(textScale: number): void {
  if (typeof document === 'undefined') {
    return;
  }
  const safeScale = Number.isFinite(textScale) && textScale > 0 ? textScale : 1;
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
