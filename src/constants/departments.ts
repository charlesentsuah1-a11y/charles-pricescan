export const DEFAULT_STORE_DEPARTMENTS: readonly string[] = [
  'APPLIANCES & ELECTRICALS',
  'BABY & MATERNITY',
  'BAKERY',
  'BATTERIES & ACCESSORIES',
  'BEVERAGES',
  'CANNED & PACKAGED FOODS',
  'COSMETICS & BEAUTY',
  'DAIRY & CHILLED',
  'ELECTRONICS',
  'FROZEN FOODS',
  'GENERAL MERCHANDISE',
  'GROCERIES & STAPLES',
  'HARDWARE & TOOLS',
  'HOME & KITCHENWARE',
  'HOUSEHOLD & CLEANING',
  'PERSONAL CARE & TOILETRIES',
  'PHARMACY & HEALTH',
  'SNACKS & CONFECTIONERY',
  'STATIONERY & OFFICE',
  'TEXTILES & APPAREL',
] as const;

export function normalizeDepartmentLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function slugifyRedisSegment(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return clean || 'unassigned';
}

export function mergeDepartmentOptions(
  ...lists: Array<readonly string[] | undefined>
): string[] {
  const seen = new Map<string, string>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const clean = normalizeDepartmentLabel(raw);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.set(key, clean);
      }
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
}
