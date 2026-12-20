import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import zlib from 'zlib';
import {getRedis} from '../lib/redis.ts';
import type {
  ExpiryRegisterDataset,
  ExpiryRegisterQueryResponse,
  ExpiryRegisterRecord,
  ExpiryRegisterSummary,
} from '../src/types/catalog.ts';
import {deriveStoreFromZone} from '../src/utils/expiryStoreMapping.ts';
import {
  addCatalogCodeEntry,
  type CatalogCodeNameIndex,
  createCatalogCodeNameIndex,
  lookupItemCodeByName,
  normalizeItemCodeNumber,
} from '../src/utils/itemCode.ts';
import {
  consolidateExpiryRegisterRecords,
  sortExpiryRegisterRecords,
} from '../src/utils/reportStandards.ts';
import {parseExpiryRegisterCsv} from './expiryCsvParser.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DATA_FILE_PATH = path.resolve(ROOT_DIR, 'data/expiry_register.json');
const CATALOG_FILE_CANDIDATES = [
  path.resolve(ROOT_DIR, 'public/default-catalog.json'),
  path.resolve(process.cwd(), 'public/default-catalog.json'),
];
const BUNDLED_CSV_CANDIDATES = [
  path.resolve(ROOT_DIR, 'public/assets/aistudio/EXPIRY_c408a222.csv'),
  path.resolve(process.cwd(), 'public/assets/aistudio/EXPIRY_c408a222.csv'),
  path.resolve(ROOT_DIR, 'data/EXPIRY.csv'),
];

let cachedCatalogCodeLookup: CatalogCodeNameIndex | null = null;

function getCatalogCodeLookup(): CatalogCodeNameIndex {
  if (cachedCatalogCodeLookup) {
    return cachedCatalogCodeLookup;
  }
  const index = createCatalogCodeNameIndex();
  for (const candidate of CATALOG_FILE_CANDIDATES) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
        items?: Array<unknown[]>;
      };
      if (!Array.isArray(parsed.items)) continue;
      for (const row of parsed.items) {
        if (!Array.isArray(row)) continue;
        addCatalogCodeEntry(index, row[0], row[1], row[3]);
      }
      break;
    } catch {
      // Try next candidate
    }
  }
  cachedCatalogCodeLookup = index;
  return cachedCatalogCodeLookup;
}

function resolveExpiryItemCode(t: ExpiryRegisterDataset['items'][number]): string {
  const explicit = normalizeItemCodeNumber(t[10]);
  if (explicit) return explicit;
  return lookupItemCodeByName(getCatalogCodeLookup(), t[4], t[8]);
}

const REDIS_META_KEY = 'expiry_register:meta';
const REDIS_CHUNK_PREFIX = 'expiry_register:chunk:';
const REDIS_CHUNK_CHARS = 350_000;

export type ExpiryPresetFilter =
  | 'all'
  | 'expired'
  | '1day'
  | '7days'
  | '14days'
  | '30days'
  | 'thisMonth';

export type ExpirySortOption =
  | 'expiryAsc'
  | 'expiryDesc'
  | 'valueDesc'
  | 'valueAsc'
  | 'qtyDesc'
  | 'qtyAsc'
  | 'nameAsc'
  | 'nameDesc'
  | 'zoneAsc'
  | 'storeAsc'
  | 'deptAsc';

export const EXPIRY_SORT_LABELS: Record<ExpirySortOption, string> = {
  expiryAsc: 'Expiry Date (Earliest First)',
  expiryDesc: 'Expiry Date (Latest First)',
  valueDesc: 'Highest Value (GHS)',
  valueAsc: 'Lowest Value (GHS)',
  qtyDesc: 'Highest Balance Qty',
  qtyAsc: 'Lowest Balance Qty',
  nameAsc: 'Item Description (A-Z)',
  nameDesc: 'Item Description (Z-A)',
  zoneAsc: 'Zone (A-Z)',
  storeAsc: 'Store (A-Z)',
  deptAsc: 'Department (A-Z)',
};

export interface ExpiryQueryParams {
  store?: string;
  stores?: string[];
  zone?: string;
  zones?: string[];
  department?: string;
  departments?: string[];
  group?: string;
  groups?: string[];
  subGroup?: string;
  subGroups?: string[];
  preset?: ExpiryPresetFilter;
  expiryFrom?: string;
  expiryTo?: string;
  expiryExactDate?: string;
  withinDays?: number | null;
  q?: string;
  sortBy?: ExpirySortOption;
  page?: number;
  pageSize?: number;
  today?: string;
}

interface ExpiryRedisMeta {
  version: string;
  reportDate: string;
  sourceFile: string;
  uploadedAt: string;
  count: number;
  chunkCount: number;
}

let cachedDataset: ExpiryRegisterDataset | null = null;
let cachedGzipSnapshot: {version: string; buffer: Buffer} | null = null;
let loadPromise: Promise<ExpiryRegisterDataset | null> | null = null;

function isValidDataset(candidate: unknown): candidate is ExpiryRegisterDataset {
  if (!candidate || typeof candidate !== 'object') return false;
  const obj = candidate as Partial<ExpiryRegisterDataset>;
  return (
    typeof obj.version === 'string' &&
    Array.isArray(obj.zones) &&
    Array.isArray(obj.departments) &&
    Array.isArray(obj.groups) &&
    Array.isArray(obj.subGroups) &&
    Array.isArray(obj.items)
  );
}

async function syncDatasetToRedis(dataset: ExpiryRegisterDataset): Promise<void> {
  try {
    const redis = getRedis();
    const prevMetaRaw = await redis.get<unknown>(REDIS_META_KEY);
    let prevChunkCount = 0;
    if (prevMetaRaw) {
      const prevMeta =
        typeof prevMetaRaw === 'string'
          ? (JSON.parse(prevMetaRaw) as Partial<ExpiryRedisMeta>)
          : (prevMetaRaw as Partial<ExpiryRedisMeta>);
      prevChunkCount = Number(prevMeta?.chunkCount ?? 0);
    }

    const gzipBuf = getOrCreateGzipBuffer(dataset);
    const b64 = gzipBuf.toString('base64');
    const chunks: string[] = [];
    for (let offset = 0; offset < b64.length; offset += REDIS_CHUNK_CHARS) {
      chunks.push(b64.slice(offset, offset + REDIS_CHUNK_CHARS));
    }

    for (let i = 0; i < chunks.length; i += 1) {
      await redis.set(`${REDIS_CHUNK_PREFIX}${i}`, chunks[i]);
    }

    if (prevChunkCount > chunks.length) {
      for (let i = chunks.length; i < prevChunkCount; i += 1) {
        await redis.del(`${REDIS_CHUNK_PREFIX}${i}`);
      }
    }

    const meta: ExpiryRedisMeta = {
      version: dataset.version,
      reportDate: dataset.reportDate,
      sourceFile: dataset.sourceFile,
      uploadedAt: dataset.uploadedAt,
      count: dataset.count,
      chunkCount: chunks.length,
    };
    await redis.set(REDIS_META_KEY, JSON.stringify(meta));
  } catch (err) {
    console.warn('Expiry register Redis sync skipped:', err instanceof Error ? err.message : err);
  }
}

async function restoreDatasetFromRedis(): Promise<ExpiryRegisterDataset | null> {
  try {
    const redis = getRedis();
    const rawMeta = await redis.get<unknown>(REDIS_META_KEY);
    if (!rawMeta) return null;
    const meta =
      typeof rawMeta === 'string'
        ? (JSON.parse(rawMeta) as Partial<ExpiryRedisMeta>)
        : (rawMeta as Partial<ExpiryRedisMeta>);
    const chunkCount = Number(meta?.chunkCount ?? 0);
    if (!Number.isInteger(chunkCount) || chunkCount <= 0) return null;

    const parts: string[] = [];
    for (let i = 0; i < chunkCount; i += 1) {
      const chunk = await redis.get<unknown>(`${REDIS_CHUNK_PREFIX}${i}`);
      if (typeof chunk !== 'string' || !chunk) {
        return null;
      }
      parts.push(chunk);
    }

    const gunzipped = zlib.gunzipSync(Buffer.from(parts.join(''), 'base64')).toString('utf8');
    const parsed = JSON.parse(gunzipped) as unknown;
    return isValidDataset(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function getOrCreateGzipBuffer(dataset: ExpiryRegisterDataset): Buffer {
  if (cachedGzipSnapshot && cachedGzipSnapshot.version === dataset.version) {
    return cachedGzipSnapshot.buffer;
  }
  const json = JSON.stringify(dataset);
  const buffer = zlib.gzipSync(json);
  cachedGzipSnapshot = {version: dataset.version, buffer};
  return buffer;
}

export async function saveExpiryRegisterDataset(
  dataset: ExpiryRegisterDataset,
): Promise<ExpiryRegisterDataset> {
  cachedDataset = dataset;
  getOrCreateGzipBuffer(dataset);

  try {
    await fs.promises.mkdir(path.dirname(DATA_FILE_PATH), {recursive: true});
    await fs.promises.writeFile(DATA_FILE_PATH, JSON.stringify(dataset), 'utf8');
  } catch (err) {
    console.warn(
      'Unable to persist expiry_register.json to local filesystem:',
      err instanceof Error ? err.message : err,
    );
  }

  await syncDatasetToRedis(dataset);
  return dataset;
}

export async function reimportBundledExpiryCsv(): Promise<ExpiryRegisterDataset | null> {
  for (const csvPath of BUNDLED_CSV_CANDIDATES) {
    if (!fs.existsSync(csvPath)) continue;
    const rawCsv = await fs.promises.readFile(csvPath, 'utf8');
    const parsed = parseExpiryRegisterCsv(rawCsv, 'EXPIRY.csv');
    if (parsed.count > 0) {
      return saveExpiryRegisterDataset(parsed);
    }
  }
  return null;
}

export async function loadExpiryRegisterDataset(): Promise<ExpiryRegisterDataset | null> {
  if (cachedDataset) {
    return cachedDataset;
  }
  if (loadPromise) {
    return loadPromise;
  }

  loadPromise = (async () => {
    if (fs.existsSync(DATA_FILE_PATH)) {
      try {
        const raw = await fs.promises.readFile(DATA_FILE_PATH, 'utf8');
        const parsed = JSON.parse(raw) as unknown;
        if (isValidDataset(parsed)) {
          cachedDataset = parsed;
          getOrCreateGzipBuffer(parsed);
          try {
            const redis = getRedis();
            const hasMeta = await redis.exists(REDIS_META_KEY);
            if (!hasMeta) {
              await syncDatasetToRedis(parsed);
            }
          } catch {
            // Ignore Redis check error
          }
          return parsed;
        }
      } catch {
        // Fall through
      }
    }

    const fromRedis = await restoreDatasetFromRedis();
    if (fromRedis) {
      cachedDataset = fromRedis;
      getOrCreateGzipBuffer(fromRedis);
      return fromRedis;
    }

    const seeded = await reimportBundledExpiryCsv();
    if (seeded) {
      cachedDataset = seeded;
      return seeded;
    }

    return null;
  })();

  try {
    return await loadPromise;
  } finally {
    loadPromise = null;
  }
}

export async function getExpiryRegisterSnapshotGzip(): Promise<{
  dataset: ExpiryRegisterDataset;
  gzipBuffer: Buffer;
} | null> {
  const dataset = await loadExpiryRegisterDataset();
  if (!dataset) return null;
  return {
    dataset,
    gzipBuffer: getOrCreateGzipBuffer(dataset),
  };
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseIsoDayMs(isoDate: string): number {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return Number.NaN;
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return Number.NaN;
  return Date.UTC(y, m - 1, d);
}

function addDaysIso(baseIso: string, days: number): string {
  const baseMs = parseIsoDayMs(baseIso);
  if (Number.isNaN(baseMs)) return baseIso;
  const target = new Date(baseMs + days * 86_400_000);
  const y = target.getUTCFullYear();
  const m = String(target.getUTCMonth() + 1).padStart(2, '0');
  const d = String(target.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getMonthRangeIso(baseIso: string): {start: string; end: string} {
  const [yStr, mStr] = baseIso.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    start: `${yStr}-${mStr}-01`,
    end: `${yStr}-${mStr}-${String(lastDay).padStart(2, '0')}`,
  };
}

function normalizeFilterValues(single?: string, multi?: string[]): string[] {
  const out: string[] = [];
  const pushClean = (v?: string) => {
    const clean = (v ?? '').trim();
    if (clean && !out.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      out.push(clean);
    }
  };
  if (single) pushClean(single);
  if (Array.isArray(multi)) {
    for (const v of multi) pushClean(v);
  }
  return out;
}

function buildIndexBitmap(list: string[], selectedValues: string[]): Uint8Array | null {
  if (selectedValues.length === 0) return null;
  const targetSet = new Set(selectedValues.map((v) => v.toLowerCase()));
  const bitmap = new Uint8Array(list.length);
  for (let i = 0; i < list.length; i += 1) {
    if (targetSet.has(list[i].trim().toLowerCase())) {
      bitmap[i] = 1;
    }
  }
  return bitmap;
}

function filterTupleIndices(
  dataset: ExpiryRegisterDataset,
  params: ExpiryQueryParams,
): {
  todayStr: string;
  zoneStores: string[];
  matchedIndices: number[];
  summary: ExpiryRegisterSummary;
  filtersSummary: string;
  facets: {
    stores: string[];
    zones: string[];
    departments: string[];
    groups: string[];
    subGroups: string[];
  };
} {
  const todayStr =
    typeof params.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.today)
      ? params.today
      : getTodayIso();

  const selectedStores = normalizeFilterValues(params.store, params.stores);
  const selectedZones = normalizeFilterValues(params.zone, params.zones);
  const selectedDepts = normalizeFilterValues(params.department, params.departments);
  const selectedGroups = normalizeFilterValues(params.group, params.groups);
  const selectedSubGroups = normalizeFilterValues(params.subGroup, params.subGroups);

  const zoneStores = dataset.zones.map((z) => deriveStoreFromZone(z));
  const selectedStoreSet = new Set(selectedStores.map((s) => s.toLowerCase()));
  const storeMatchBitmap =
    selectedStoreSet.size > 0
      ? Uint8Array.from(zoneStores, (s) => (selectedStoreSet.has(s.toLowerCase()) ? 1 : 0))
      : null;

  const zoneFilterBitmap = buildIndexBitmap(dataset.zones, selectedZones);
  const deptFilterBitmap = buildIndexBitmap(dataset.departments, selectedDepts);
  const groupFilterBitmap = buildIndexBitmap(dataset.groups, selectedGroups);
  const subGroupFilterBitmap = buildIndexBitmap(dataset.subGroups, selectedSubGroups);

  const preset = params.preset || 'all';
  let minExpiry =
    typeof params.expiryFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.expiryFrom)
      ? params.expiryFrom
      : '';
  let maxExpiry =
    typeof params.expiryTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.expiryTo)
      ? params.expiryTo
      : '';
  const exactExpiry =
    typeof params.expiryExactDate === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(params.expiryExactDate)
      ? params.expiryExactDate
      : '';

  const withinDays =
    typeof params.withinDays === 'number' && Number.isFinite(params.withinDays) && params.withinDays >= 0
      ? Math.floor(params.withinDays)
      : null;

  let onlyExpired = false;
  if (preset === 'expired') {
    onlyExpired = true;
  } else if (preset === '1day') {
    minExpiry = minExpiry && minExpiry > todayStr ? minExpiry : todayStr;
    const bound = addDaysIso(todayStr, 1);
    maxExpiry = maxExpiry && maxExpiry < bound ? maxExpiry : bound;
  } else if (preset === '7days') {
    minExpiry = minExpiry && minExpiry > todayStr ? minExpiry : todayStr;
    const bound = addDaysIso(todayStr, 7);
    maxExpiry = maxExpiry && maxExpiry < bound ? maxExpiry : bound;
  } else if (preset === '14days') {
    minExpiry = minExpiry && minExpiry > todayStr ? minExpiry : todayStr;
    const bound = addDaysIso(todayStr, 14);
    maxExpiry = maxExpiry && maxExpiry < bound ? maxExpiry : bound;
  } else if (preset === '30days') {
    minExpiry = minExpiry && minExpiry > todayStr ? minExpiry : todayStr;
    const bound = addDaysIso(todayStr, 30);
    maxExpiry = maxExpiry && maxExpiry < bound ? maxExpiry : bound;
  } else if (preset === 'thisMonth') {
    const {start, end} = getMonthRangeIso(todayStr);
    minExpiry = minExpiry && minExpiry > start ? minExpiry : start;
    maxExpiry = maxExpiry && maxExpiry < end ? maxExpiry : end;
  }

  if (withinDays !== null) {
    minExpiry = minExpiry && minExpiry > todayStr ? minExpiry : todayStr;
    const bound = addDaysIso(todayStr, withinDays);
    maxExpiry = maxExpiry && maxExpiry < bound ? maxExpiry : bound;
  }

  const plus7Str = addDaysIso(todayStr, 7);
  const plus14Str = addDaysIso(todayStr, 14);
  const plus30Str = addDaysIso(todayStr, 30);

  const rawSearch = (params.q ?? '').trim().toUpperCase();
  const hasSearch = rawSearch.length > 0;

  const zoneAvailBitmap = new Uint8Array(dataset.zones.length);
  const deptAvailBitmap = new Uint8Array(dataset.departments.length);
  const groupAvailBitmap = new Uint8Array(dataset.groups.length);
  const subGroupAvailBitmap = new Uint8Array(dataset.subGroups.length);

  const matchedIndices: number[] = [];
  let totalQty = 0;
  let totalValue = 0;
  let expiredCount = 0;
  let expiredValue = 0;
  let expiring7DaysCount = 0;
  let expiring14DaysCount = 0;
  let expiring30DaysCount = 0;
  let expiring30DaysValue = 0;

  const tuples = dataset.items;
  for (let i = 0; i < tuples.length; i += 1) {
    const t = tuples[i];
    const zIdx = t[0];
    const dIdx = t[1];
    const gIdx = t[2];
    const sgIdx = t[3];

    if (storeMatchBitmap && storeMatchBitmap[zIdx] === 0) continue;
    zoneAvailBitmap[zIdx] = 1;

    if (zoneFilterBitmap && zoneFilterBitmap[zIdx] === 0) continue;
    deptAvailBitmap[dIdx] = 1;

    if (deptFilterBitmap && deptFilterBitmap[dIdx] === 0) continue;
    groupAvailBitmap[gIdx] = 1;

    if (groupFilterBitmap && groupFilterBitmap[gIdx] === 0) continue;
    subGroupAvailBitmap[sgIdx] = 1;

    if (subGroupFilterBitmap && subGroupFilterBitmap[sgIdx] === 0) continue;

    const expDate = t[6];
    if (onlyExpired && expDate >= todayStr) continue;
    if (exactExpiry && expDate !== exactExpiry) continue;
    if (minExpiry && expDate < minExpiry) continue;
    if (maxExpiry && expDate > maxExpiry) continue;

    if (hasSearch) {
      const nameHit = t[4].toUpperCase().includes(rawSearch);
      const lotHit = t[5].toUpperCase().includes(rawSearch);
      const codeHit = resolveExpiryItemCode(t).toUpperCase().includes(rawSearch);
      const zoneHit = dataset.zones[zIdx]?.toUpperCase().includes(rawSearch);
      const storeHit = zoneStores[zIdx]?.toUpperCase().includes(rawSearch);
      const subHit = dataset.subGroups[sgIdx]?.toUpperCase().includes(rawSearch);
      if (!nameHit && !lotHit && !codeHit && !zoneHit && !storeHit && !subHit) continue;
    }

    matchedIndices.push(i);
    const qty = t[7];
    const val = t[9];
    totalQty += qty;
    totalValue += val;

    if (expDate < todayStr) {
      expiredCount += 1;
      expiredValue += val;
    } else {
      if (expDate <= plus7Str) expiring7DaysCount += 1;
      if (expDate <= plus14Str) expiring14DaysCount += 1;
      if (expDate <= plus30Str) {
        expiring30DaysCount += 1;
        expiring30DaysValue += val;
      }
    }
  }

  const collectLabels = (source: string[], bitmap?: Uint8Array): string[] => {
    const out: string[] = [];
    for (let i = 0; i < source.length; i += 1) {
      if (source[i] === 'UNSPECIFIED') continue;
      if (!bitmap || bitmap[i] === 1) {
        out.push(source[i]);
      }
    }
    return out.sort((a, b) => a.localeCompare(b));
  };

  const allStoresSet = new Set<string>();
  for (let i = 0; i < zoneStores.length; i += 1) {
    if (zoneStores[i] && zoneStores[i] !== 'Unspecified') {
      allStoresSet.add(zoneStores[i]);
    }
  }

  const filterParts: string[] = [];
  if (selectedStores.length > 0) filterParts.push(`Stores: ${selectedStores.join(', ')}`);
  if (selectedZones.length > 0) filterParts.push(`Zones: ${selectedZones.join(', ')}`);
  if (selectedDepts.length > 0) filterParts.push(`Dept: ${selectedDepts.join(', ')}`);
  if (selectedGroups.length > 0) filterParts.push(`Groups: ${selectedGroups.join(', ')}`);
  if (selectedSubGroups.length > 0) filterParts.push(`Sub Groups: ${selectedSubGroups.join(', ')}`);
  if (preset !== 'all') filterParts.push(`Window: ${preset}`);
  if (minExpiry || maxExpiry) filterParts.push(`Dates: ${minExpiry || '..'} to ${maxExpiry || '..'}`);
  if (exactExpiry) filterParts.push(`Date: ${exactExpiry}`);
  if (withinDays !== null) filterParts.push(`Within: ${withinDays}d`);
  if (rawSearch) filterParts.push(`Search: "${rawSearch}"`);

  return {
    todayStr,
    zoneStores,
    matchedIndices,
    filtersSummary: filterParts.length > 0 ? filterParts.join(' | ') : 'All Records',
    summary: {
      totalRecords: dataset.count,
      matchingRecords: matchedIndices.length,
      totalQty: Math.round(totalQty * 100) / 100,
      totalValue: Math.round(totalValue * 100) / 100,
      expiredCount,
      expiredValue: Math.round(expiredValue * 100) / 100,
      expiring7DaysCount,
      expiring14DaysCount,
      expiring30DaysCount,
      expiring30DaysValue: Math.round(expiring30DaysValue * 100) / 100,
    },
    facets: {
      stores: Array.from(allStoresSet).sort((a, b) => a.localeCompare(b)),
      zones: collectLabels(dataset.zones, zoneAvailBitmap),
      departments: collectLabels(dataset.departments, deptAvailBitmap),
      groups: collectLabels(dataset.groups, groupAvailBitmap),
      subGroups: collectLabels(dataset.subGroups, subGroupAvailBitmap),
    },
  };
}

function hydrateRecord(
  dataset: ExpiryRegisterDataset,
  zoneStores: string[],
  idx: number,
): ExpiryRegisterRecord {
  const t = dataset.items[idx];
  const zoneName = dataset.zones[t[0]] ?? 'UNSPECIFIED';
  return {
    id: `exp-${idx}`,
    itemCode: resolveExpiryItemCode(t) || undefined,
    store: zoneStores[t[0]] ?? deriveStoreFromZone(zoneName),
    zone: zoneName,
    department: dataset.departments[t[1]] ?? 'UNSPECIFIED',
    group: dataset.groups[t[2]] ?? 'UNSPECIFIED',
    subGroup: dataset.subGroups[t[3]] ?? 'UNSPECIFIED',
    itemName: t[4],
    lotNo: t[5],
    expiryDate: t[6],
    balanceQty: t[7],
    price: t[8],
    valueOfGoods: t[9],
  };
}

function buildConsolidatedExpiryResult(
  dataset: ExpiryRegisterDataset,
  zoneStores: string[],
  matchedIndices: number[],
  todayStr: string,
  sortBy: ExpirySortOption = 'expiryAsc',
): {records: ExpiryRegisterRecord[]; summary: ExpiryRegisterSummary} {
  const rawRecords = new Array<ExpiryRegisterRecord>(matchedIndices.length);
  for (let i = 0; i < matchedIndices.length; i += 1) {
    rawRecords[i] = hydrateRecord(dataset, zoneStores, matchedIndices[i]);
  }
  const consolidated = consolidateExpiryRegisterRecords(rawRecords, todayStr);
  const sorted = sortExpiryRegisterRecords(consolidated.records, sortBy);
  return {
    records: sorted,
    summary: {
      totalRecords: dataset.count,
      ...consolidated.summary,
    },
  };
}

export function queryExpiryRegister(
  dataset: ExpiryRegisterDataset,
  params: ExpiryQueryParams,
): ExpiryRegisterQueryResponse {
  const pageSize = Math.max(10, Math.min(200, Number(params.pageSize) || 50));
  const {todayStr, zoneStores, matchedIndices, facets} = filterTupleIndices(dataset, params);
  const {records: consolidatedRecords, summary} = buildConsolidatedExpiryResult(
    dataset,
    zoneStores,
    matchedIndices,
    todayStr,
    params.sortBy || 'expiryAsc',
  );

  const totalPages = Math.max(1, Math.ceil(consolidatedRecords.length / pageSize));
  const requestedPage = Math.max(1, Math.floor(Number(params.page) || 1));
  const page = Math.min(requestedPage, totalPages);
  const start = (page - 1) * pageSize;

  return {
    ok: true,
    version: dataset.version,
    reportDate: dataset.reportDate,
    sourceFile: dataset.sourceFile,
    uploadedAt: dataset.uploadedAt,
    page,
    pageSize,
    totalPages,
    records: consolidatedRecords.slice(start, start + pageSize),
    summary,
    facets,
  };
}

export function getFilteredExpiryExportPayload(
  dataset: ExpiryRegisterDataset,
  params: ExpiryQueryParams,
): {
  todayStr: string;
  filtersSummary: string;
  sortLabel: string;
  summary: ExpiryRegisterSummary;
  records: ExpiryRegisterRecord[];
} {
  const sortBy = params.sortBy || 'expiryAsc';
  const {todayStr, zoneStores, matchedIndices, filtersSummary} = filterTupleIndices(
    dataset,
    params,
  );
  const {records, summary} = buildConsolidatedExpiryResult(
    dataset,
    zoneStores,
    matchedIndices,
    todayStr,
    sortBy,
  );

  return {
    todayStr,
    filtersSummary,
    sortLabel: EXPIRY_SORT_LABELS[sortBy] || EXPIRY_SORT_LABELS.expiryAsc,
    summary,
    records,
  };
}

let cachedExpiryCodeIndexVersion: string | null = null;
let cachedExpiryCodeIndex: Map<string, {tupleIndex: number; totalQty: number}> | null = null;

function getExpiryCodeIndex(
  dataset: ExpiryRegisterDataset,
): Map<string, {tupleIndex: number; totalQty: number}> {
  if (cachedExpiryCodeIndex && cachedExpiryCodeIndexVersion === dataset.version) {
    return cachedExpiryCodeIndex;
  }
  const index = new Map<string, {tupleIndex: number; totalQty: number}>();
  for (let i = 0; i < dataset.items.length; i += 1) {
    const t = dataset.items[i];
    const code = normalizeItemCodeNumber(t[10]);
    if (!code) continue;
    const stripped = code.replace(/^0+/, '') || '0';
    const qty = Number(t[7]) || 0;
    const existing = index.get(stripped);
    if (!existing) {
      index.set(stripped, {tupleIndex: i, totalQty: qty});
    } else {
      existing.totalQty += qty;
    }
  }
  cachedExpiryCodeIndex = index;
  cachedExpiryCodeIndexVersion = dataset.version;
  return index;
}

export async function findItemInExpiryRegister(rawCode: string): Promise<{
  itemCode: string;
  itemName: string;
  department: string;
  sellingPrice: string;
  shop: string;
} | null> {
  const clean = normalizeItemCodeNumber(rawCode);
  if (!clean) {
    return null;
  }
  const dataset = await loadExpiryRegisterDataset();
  if (!dataset || dataset.items.length === 0) {
    return null;
  }
  const stripped = clean.replace(/^0+/, '') || '0';
  const entry = getExpiryCodeIndex(dataset).get(stripped);
  if (!entry) {
    return null;
  }
  const t = dataset.items[entry.tupleIndex];
  const dept = dataset.departments[t[1]] || '';
  const priceNum = Number(t[8]);
  const sellingPrice =
    Number.isFinite(priceNum) && priceNum > 0 ? priceNum.toFixed(2) : '';
  const totalQty = Math.round(entry.totalQty * 1000) / 1000;
  return {
    itemCode: normalizeItemCodeNumber(t[10]) || clean,
    itemName: t[4] || '',
    department: dept === 'UNSPECIFIED' ? '' : dept,
    sellingPrice,
    shop: String(totalQty),
  };
}

