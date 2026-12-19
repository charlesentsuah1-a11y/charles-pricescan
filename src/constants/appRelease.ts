export type {AppVersionManifest} from '../types/catalog.ts';

declare const __APP_VERSION__: string;
declare const __APP_RELEASED_AT__: string;

export const CURRENT_APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : '2.5.0';

export const CURRENT_APP_RELEASED_AT: string =
  typeof __APP_RELEASED_AT__ !== 'undefined' && __APP_RELEASED_AT__
    ? __APP_RELEASED_AT__
    : '2026-12-18T00:00:00.000Z';

export const DEFAULT_WHATS_NEW: readonly string[] = [
  'Improved report filtering.',
  'Added price-change monitoring.',
  'Added promotional tracking.',
  'Added additional report export formats.',
  'Improved application performance.',
];

export const DEFAULT_UPGRADE_RECOMMENDATION =
  'We recommend upgrading to enjoy the latest improvements.';

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => Math.max(0, Number.parseInt(n, 10) || 0));
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export function incrementPatchVersion(version: string): string {
  const clean = version.replace(/^v/i, '').split('-')[0];
  const parts = clean.split('.').map((n) => Math.max(0, Number.parseInt(n, 10) || 0));
  const major = parts[0] ?? 2;
  const minor = parts[1] ?? 5;
  const patch = (parts[2] ?? 0) + 1;
  return `${major}.${minor}.${patch}`;
}
