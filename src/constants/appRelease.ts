export type {AppVersionManifest} from '../types/catalog.ts';

declare const __APP_VERSION__: string;
declare const __APP_RELEASED_AT__: string;
declare const __APP_BUILD_ID__: string;

export const CURRENT_APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : '2.6.0';

export const CURRENT_APP_RELEASED_AT: string =
  typeof __APP_RELEASED_AT__ !== 'undefined' && __APP_RELEASED_AT__
    ? __APP_RELEASED_AT__
    : '2026-12-19T10:45:00.000Z';

export const CURRENT_APP_BUILD_ID: string =
  typeof __APP_BUILD_ID__ !== 'undefined' && __APP_BUILD_ID__ ? __APP_BUILD_ID__ : '';

export const DEFAULT_WHATS_NEW: readonly string[] = [
  'Automatic app upgrades pushed to users.',
  'Daily Sync once per day after 00:00 GMT with manual trigger.',
  'Price and promo date filters with item codes in Expiry Register.',
  'Admin-only Ads & Codes paste and preview panel.',
  'Updated creator signature (Created By Mr. CAKE).',
];

export const DEFAULT_UPGRADE_RECOMMENDATION =
  'Upgrading automatically to keep your scanner and reports on the latest release.';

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
