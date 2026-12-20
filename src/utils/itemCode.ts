/**
 * Item Code helpers.
 * An Item Code is strictly the numeric code number of 6 or fewer digits
 * (e.g. "14722", "170036") that uniquely identifies an item — never a barcode,
 * EAN/UPC, lot number, or free-text string.
 */

const ITEM_CODE_NUMBER_REGEX = /^\d{1,6}$/;

export function isItemCodeNumber(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  return ITEM_CODE_NUMBER_REGEX.test(String(raw).trim());
}

export function normalizeItemCodeNumber(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const clean = String(raw).trim();
  return ITEM_CODE_NUMBER_REGEX.test(clean) ? clean : '';
}

export interface CatalogCodeCandidate {
  code: string;
  price: number | null;
}

export interface CatalogCodeNameIndex {
  exact: Map<string, CatalogCodeCandidate[]>;
  normalized: Map<string, CatalogCodeCandidate[]>;
  normalizedNoTail: Map<string, CatalogCodeCandidate[]>;
}

export function createCatalogCodeNameIndex(): CatalogCodeNameIndex {
  return {
    exact: new Map(),
    normalized: new Map(),
    normalizedNoTail: new Map(),
  };
}

function normalizeNameKey(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function stripTrailingPackQty(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/\s+\d{1,3}$/, '')
    .trim();
}

function pushCandidate(
  map: Map<string, CatalogCodeCandidate[]>,
  key: string,
  candidate: CatalogCodeCandidate,
): void {
  if (!key) return;
  const list = map.get(key);
  if (!list) {
    map.set(key, [candidate]);
    return;
  }
  if (!list.some((entry) => entry.code === candidate.code)) {
    list.push(candidate);
  }
}

export function addCatalogCodeEntry(
  index: CatalogCodeNameIndex,
  rawCode: unknown,
  rawName: unknown,
  rawPrice?: unknown,
): void {
  const code = normalizeItemCodeNumber(rawCode);
  const name = String(rawName ?? '')
    .trim()
    .toUpperCase();
  if (!code || !name) return;

  let price: number | null = null;
  if (rawPrice !== undefined && rawPrice !== null && rawPrice !== '') {
    const parsed = Number(String(rawPrice).replace(/,/g, '').trim());
    if (Number.isFinite(parsed)) {
      price = parsed;
    }
  }

  const candidate: CatalogCodeCandidate = {code, price};
  pushCandidate(index.exact, name, candidate);
  const normKey = normalizeNameKey(name);
  if (normKey) {
    pushCandidate(index.normalized, normKey, candidate);
  }
  const strippedKey = normalizeNameKey(stripTrailingPackQty(name));
  if (strippedKey && strippedKey !== normKey) {
    pushCandidate(index.normalizedNoTail, strippedKey, candidate);
  }
}

function pickBestCandidate(
  list: CatalogCodeCandidate[] | undefined,
  targetPrice?: number | null,
): string {
  if (!list || list.length === 0) return '';
  if (list.length === 1) return list[0].code;
  if (typeof targetPrice === 'number' && Number.isFinite(targetPrice)) {
    const matched = list.find(
      (entry) => entry.price !== null && Math.abs(entry.price - targetPrice) < 0.02,
    );
    if (matched) return matched.code;
  }
  return list[0].code;
}

export function lookupItemCodeByName(
  index: CatalogCodeNameIndex,
  rawName: unknown,
  targetPrice?: number | null,
): string {
  const upperName = String(rawName ?? '')
    .trim()
    .toUpperCase();
  if (!upperName) return '';

  const exactHit = pickBestCandidate(index.exact.get(upperName), targetPrice);
  if (exactHit) return exactHit;

  const normKey = normalizeNameKey(upperName);
  const normHit = pickBestCandidate(index.normalized.get(normKey), targetPrice);
  if (normHit) return normHit;

  const strippedKey = normalizeNameKey(stripTrailingPackQty(upperName));
  if (strippedKey && strippedKey !== normKey) {
    const strippedHit = pickBestCandidate(index.normalized.get(strippedKey), targetPrice);
    if (strippedHit) return strippedHit;

    const bothStrippedHit = pickBestCandidate(
      index.normalizedNoTail.get(strippedKey),
      targetPrice,
    );
    if (bothStrippedHit) return bothStrippedHit;
  }

  return '';
}
