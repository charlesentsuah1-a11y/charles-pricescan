import {
  DEFAULT_STORE_DEPARTMENTS,
  mergeDepartmentOptions,
  normalizeDepartmentLabel,
} from '../constants/departments.ts';
import {resolveKnownOrCustomBranch} from '../constants/storeBranches.ts';
import type {
  AppCollectionName,
  AppEntityRecord,
  AppUsageStats,
  AuthUser,
  BarcodeSyncResponse,
  CatalogItem,
  CatalogSeedPayload,
  DatabaseStats,
  DatabaseSyncProgress,
  ExpiryRegisterDataset,
  ExpiryRegisterQueryResponse,
  ExpiryRegisterRecord,
  ExpiryRegisterSummary,
  ExpiryUploadResponse,
  LookupResponse,
  LookupSyncChange,
  PriceComparisonCategory,
  PriceComparisonRecord,
  PriceComparisonRunSummary,
  ScanHistoryEntry,
  ShopReportsResponse,
  StockReceiptDraft,
  StockReceiptRecord,
  StoreDepartmentActivity,
  SyncBatchResponse,
  SyncStatusResponse,
} from '../types/catalog.ts';
import {apiUrl} from '../utils/apiUrl.ts';
import {deriveStoreFromZone} from '../utils/expiryStoreMapping.ts';
import {
  exportExpiryRegisterOffline,
  type ReportExportFormat,
  triggerBlobDownload,
} from '../utils/reportExporters.ts';

const DB_NAME = 'demaadi_catalog_db';
const DB_VERSION = 5;
const STORE_ITEMS = 'items';
const STORE_ALIASES = 'aliases';
const STORE_META = 'meta';
const STORE_EXPIRY = 'expiry_records';
const STORE_PRICE_COMPARISONS = 'price_comparisons';

const META_SEED_VERSION = 'seedVersion';
const META_LAST_SYNC_DATE = 'lastDailySyncDate';
const META_LAST_SYNC_AT = 'lastDailySyncAt';
const META_LAST_SYNC_SUMMARY = 'lastSyncSummary';
const META_SYNC_TARGET_DATE = 'syncTargetDate';
const META_SYNC_CURSOR = 'syncCursor';
const META_SYNC_UPDATED_COUNT = 'syncUpdatedCount';
const META_SYNC_ADDED_COUNT = 'syncAddedCount';
const META_LOCAL_APP_USES = 'localAppUses';
const META_PENDING_USAGE_USES = 'pendingUsageUses';
const META_PENDING_USAGE_LOOKUPS = 'pendingUsageLookups';
const META_SERVER_TOTAL_USES = 'serverTotalUses';
const META_SERVER_TOTAL_LOOKUPS = 'serverTotalLookups';
const META_SERVER_TOTAL_SIGNINS = 'serverTotalSignIns';
const META_PENDING_RECEIPTS = 'pendingStockReceipts';
const META_CACHED_RECEIPTS = 'cachedStockReceipts';
const META_PENDING_D1_SCANS = 'pendingD1Scans';
const META_LAST_PRICE_COMPARE_SUMMARY = 'lastPriceCompareSummary';

const SYNC_BATCH_SIZE = 40;
const COMPARE_BATCH_SIZE = 40;

interface StoredItemRecord extends CatalogItem {
  itemCode: string;
  barcode?: string;
  barcodes?: string[];
  origin: 'embedded' | 'live';
  isCustomNew?: boolean;
  updatedAt: string;
}

interface AliasRecord {
  code: string;
  targetItemCode: string;
}

interface MetaRecord {
  key: string;
  value: unknown;
}

let dbPromise: Promise<IDBDatabase> | null = null;
let seedPromise: Promise<void> | null = null;
let dailySyncPromise: Promise<DatabaseStats> | null = null;
let authTokenGetter: () => string | null = () => null;
let unauthorizedHandler: ((reason?: string) => void) | null = null;
let inMemoryDeviceId: string | null = null;

export function getOrCreateClientDeviceId(): string {
  if (inMemoryDeviceId) {
    return inMemoryDeviceId;
  }
  const generated =
    typeof window !== 'undefined' && window.crypto?.randomUUID
      ? `dev_${window.crypto.randomUUID()}`
      : `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  inMemoryDeviceId = generated;
  return generated;
}

export function setCatalogAuthCallbacks(options: {
  getToken: () => string | null;
  onUnauthorized?: (reason?: string) => void;
}): void {
  authTokenGetter = options.getToken;
  unauthorizedHandler = options.onUnauthorized ?? null;
}

interface AuthedFetchOptions extends RequestInit {
  skipUnauthorizedRedirect?: boolean;
}

async function authedFetch(input: string, init: AuthedFetchOptions = {}): Promise<Response> {
  const {skipUnauthorizedRedirect = false, ...fetchInit} = init;
  const tokenUsed = authTokenGetter();
  const headers = new Headers(fetchInit.headers);
  if (tokenUsed) {
    headers.set('Authorization', `Bearer ${tokenUsed}`);
  }
  headers.set('X-Device-Id', getOrCreateClientDeviceId());

  const response = await fetch(apiUrl(input), {
    credentials: 'include',
    ...fetchInit,
    headers,
  });

  if (
    !skipUnauthorizedRedirect &&
    tokenUsed &&
    (response.status === 401 || response.status === 403) &&
    unauthorizedHandler
  ) {
    if (authTokenGetter() !== tokenUsed) {
      return response;
    }
    if (response.status === 401) {
      try {
        const sessionRes = await fetch(apiUrl('/api/auth/session'), {
          method: 'GET',
          credentials: 'include',
          headers: {
            'X-Device-Id': getOrCreateClientDeviceId(),
          },
        });
        if (sessionRes.ok) {
          const sessionBody = (await sessionRes.json().catch(() => ({}))) as {token?: string};
          if (sessionBody.token) {
            const retryHeaders = new Headers(fetchInit.headers);
            retryHeaders.set('Authorization', `Bearer ${sessionBody.token}`);
            retryHeaders.set('X-Device-Id', getOrCreateClientDeviceId());
            return fetch(apiUrl(input), {
              credentials: 'include',
              ...fetchInit,
              headers: retryHeaders,
            });
          }
        }
        unauthorizedHandler();
      } catch {
        // Network error during verification
      }
      return response;
    }

    try {
      const cloned = response.clone();
      const errBody = (await cloned.json().catch(() => ({}))) as {
        status?: string;
        code?: string;
        message?: string;
      };
      if (
        errBody.status === 'suspended' ||
        errBody.status === 'pending' ||
        errBody.status === 'rejected' ||
        errBody.code === 'TRIAL_EXPIRED'
      ) {
        unauthorizedHandler(errBody.message);
      }
    } catch {
      // Ignore parse errors
    }
  }
  return response;
}

export function getTodayDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeCode(raw: string | undefined | null): string {
  return (raw ?? '').trim().toUpperCase();
}

export function isDistinctBarcode(candidate: string, itemCode: string): boolean {
  const normCandidate = normalizeCode(candidate);
  const normItem = normalizeCode(itemCode);
  if (!normCandidate || !normItem) {
    return false;
  }
  if (normCandidate === normItem) {
    return false;
  }
  const strippedCandidate = normCandidate.replace(/^0+/, '');
  const strippedItem = normItem.replace(/^0+/, '');
  if (
    strippedCandidate &&
    strippedCandidate === strippedItem &&
    Math.max(normCandidate.length, normItem.length) < 8
  ) {
    return false;
  }
  return true;
}

function mergeBarcodes(
  itemCode: string,
  ...sources: Array<string | string[] | undefined>
): {barcode?: string; barcodes?: string[]} {
  const normItem = normalizeCode(itemCode);
  const merged: string[] = [];

  const pushUnique = (raw: string | undefined) => {
    const clean = normalizeCode(raw);
    if (!clean || !isDistinctBarcode(clean, normItem)) {
      return;
    }
    if (!merged.includes(clean)) {
      merged.push(clean);
    }
  };

  for (const src of sources) {
    if (Array.isArray(src)) {
      for (const entry of src) {
        pushUnique(entry);
      }
    } else if (typeof src === 'string') {
      pushUnique(src);
    }
  }

  if (merged.length === 0) {
    return {};
  }

  return {
    barcode: merged[0],
    barcodes: merged,
  };
}

function getNormalizedBarcodeList(item: Pick<CatalogItem, 'itemCode' | 'barcode' | 'barcodes'>): string[] {
  const {barcodes} = mergeBarcodes(item.itemCode, item.barcode, item.barcodes);
  return barcodes ?? [];
}

function barcodesEqual(a: Pick<CatalogItem, 'itemCode' | 'barcode' | 'barcodes'>, b: Pick<CatalogItem, 'itemCode' | 'barcode' | 'barcodes'>): boolean {
  const listA = [...getNormalizedBarcodeList(a)].sort();
  const listB = [...getNormalizedBarcodeList(b)].sort();
  if (listA.length !== listB.length) {
    return false;
  }
  for (let i = 0; i < listA.length; i += 1) {
    if (listA[i] !== listB[i]) {
      return false;
    }
  }
  return true;
}

function buildLookupCandidates(rawCode: string): string[] {
  const norm = normalizeCode(rawCode);
  if (!norm) {
    return [];
  }

  const candidates = [norm];
  const stripped = norm.replace(/^0+/, '');
  if (stripped && !candidates.includes(stripped)) {
    candidates.push(stripped);
  }
  if (/^\d{12}$/.test(norm)) {
    const ean = `0${norm}`;
    if (!candidates.includes(ean)) candidates.push(ean);
  } else if (/^0\d{12}$/.test(norm)) {
    const upc = norm.slice(1);
    if (!candidates.includes(upc)) candidates.push(upc);
  }

  return candidates;
}

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve, reject) => {
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        dbPromise = null;
        reject(new Error('Timed out opening local database'));
      }
    }, 3500);

    const finishResolve = (db: IDBDatabase) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      dbPromise = null;
      reject(err);
    };

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = request.result;
      const tx = request.transaction;

      let itemStore: IDBObjectStore;
      if (!db.objectStoreNames.contains(STORE_ITEMS)) {
        itemStore = db.createObjectStore(STORE_ITEMS, {keyPath: 'itemCode'});
      } else if (tx) {
        itemStore = tx.objectStore(STORE_ITEMS);
      } else {
        return;
      }

      if (!itemStore.indexNames.contains('barcode')) {
        itemStore.createIndex('barcode', 'barcode', {unique: false});
      }
      if (!itemStore.indexNames.contains('barcodes')) {
        itemStore.createIndex('barcodes', 'barcodes', {multiEntry: true, unique: false});
      }

      if (!db.objectStoreNames.contains(STORE_ALIASES)) {
        db.createObjectStore(STORE_ALIASES, {keyPath: 'code'});
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, {keyPath: 'key'});
      }
      if (!db.objectStoreNames.contains(STORE_EXPIRY)) {
        db.createObjectStore(STORE_EXPIRY, {keyPath: 'id'});
      }
      if (!db.objectStoreNames.contains(STORE_PRICE_COMPARISONS)) {
        const cmpStore = db.createObjectStore(STORE_PRICE_COMPARISONS, {keyPath: 'id'});
        cmpStore.createIndex('reportDate', 'reportDate', {unique: false});
        cmpStore.createIndex('itemCode', 'itemCode', {unique: false});
      } else if (tx) {
        const cmpStore = tx.objectStore(STORE_PRICE_COMPARISONS);
        if (!cmpStore.indexNames.contains('reportDate')) {
          cmpStore.createIndex('reportDate', 'reportDate', {unique: false});
        }
        if (!cmpStore.indexNames.contains('itemCode')) {
          cmpStore.createIndex('itemCode', 'itemCode', {unique: false});
        }
      }

      // Migrate any previously recorded non-itemCode aliases into items.barcode / items.barcodes
      if (event.oldVersion > 0 && event.oldVersion < 2 && tx && db.objectStoreNames.contains(STORE_ALIASES)) {
        const aliasStore = tx.objectStore(STORE_ALIASES);
        const aliasReq = aliasStore.getAll();
        aliasReq.onsuccess = () => {
          const aliases = (aliasReq.result as AliasRecord[]) || [];
          const byTarget = new Map<string, string[]>();
          for (const entry of aliases) {
            if (isDistinctBarcode(entry.code, entry.targetItemCode)) {
              const target = normalizeCode(entry.targetItemCode);
              const list = byTarget.get(target) ?? [];
              list.push(entry.code);
              byTarget.set(target, list);
            }
          }
          for (const [targetCode, codes] of byTarget.entries()) {
            const getReq = itemStore.get(targetCode);
            getReq.onsuccess = () => {
              const existing = getReq.result as StoredItemRecord | undefined;
              if (!existing) return;
              const merged = mergeBarcodes(targetCode, existing.barcode, existing.barcodes, codes);
              if (merged.barcodes && merged.barcodes.length > 0) {
                itemStore.put({
                  ...existing,
                  barcode: merged.barcode,
                  barcodes: merged.barcodes,
                });
              }
            };
          }
        };
      }
    };

    request.onsuccess = () => finishResolve(request.result);
    request.onblocked = () => finishReject(new Error('Local database upgrade blocked'));
    request.onerror = () =>
      finishReject(request.error || new Error('Failed to open local database'));
  });

  return dbPromise;
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getMeta<T>(db: IDBDatabase, key: string): Promise<T | null> {
  const tx = db.transaction(STORE_META, 'readonly');
  const rec = (await idbRequest(tx.objectStore(STORE_META).get(key))) as MetaRecord | undefined;
  return rec ? (rec.value as T) : null;
}

async function setMetaEntries(db: IDBDatabase, entries: Array<[string, unknown]>): Promise<void> {
  const tx = db.transaction(STORE_META, 'readwrite');
  const store = tx.objectStore(STORE_META);
  for (const [key, value] of entries) {
    store.put({key, value} satisfies MetaRecord);
  }
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function normalizePriceVal(v: string | undefined): string {
  const raw = (v ?? '').trim();
  if (!raw) return '';
  const num = Number(raw.replace(/,/g, ''));
  return !Number.isNaN(num) && Number.isFinite(num) ? String(num) : raw;
}

export function parseNumericPrice(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : 0;
  }
  if (typeof raw !== 'string') return 0;
  const cleaned = raw.replace(/[^0-9.-]/g, '').trim();
  if (!cleaned) return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 100) / 100 : 0;
}

function evaluatePriceComparison(
  reportDate: string,
  baselineSelling: number,
  baselinePromo: number,
  existingItemPresent: boolean,
  liveItem: CatalogItem,
  checkedAt: string,
  existingComp?: PriceComparisonRecord,
): PriceComparisonRecord | null {
  const dbSelling = existingComp ? existingComp.dbSellingPrice : baselineSelling;
  const dbPromo = existingComp ? existingComp.dbPromoPrice : baselinePromo;
  const liveSelling = parseNumericPrice(liveItem.sellingPrice);
  const livePromo = parseNumericPrice(liveItem.promoPrice);

  const hasPriceChange =
    existingItemPresent && liveSelling > 0 && Math.abs(liveSelling - dbSelling) >= 0.005;
  const hasPromoChange =
    existingItemPresent &&
    dbPromo > 0 &&
    livePromo > 0 &&
    Math.abs(livePromo - dbPromo) >= 0.005;
  const isNewPromo = dbPromo <= 0 && livePromo > 0;
  const isEndedPromo = existingItemPresent && dbPromo > 0 && livePromo <= 0;

  const categories: PriceComparisonCategory[] = [];
  if (hasPriceChange) categories.push('price_change');
  if (hasPromoChange) categories.push('promo_change');
  if (isNewPromo) categories.push('new_promo');
  if (isEndedPromo) categories.push('ended_promo');

  if (categories.length === 0) {
    return null;
  }

  const priceDiff = Math.round((liveSelling - dbSelling) * 100) / 100;
  const priceDiffPct =
    dbSelling > 0 ? Math.round(((liveSelling - dbSelling) / dbSelling) * 10000) / 100 : null;
  const promoDiff = Math.round((livePromo - dbPromo) * 100) / 100;
  const promoDiffPct =
    dbPromo > 0 ? Math.round(((livePromo - dbPromo) / dbPromo) * 10000) / 100 : null;

  const itemCode = normalizeCode(liveItem.itemCode);
  return {
    id: `${reportDate}::${itemCode}`,
    reportDate,
    itemCode,
    barcode: liveItem.barcode,
    itemName: liveItem.itemName || itemCode,
    department: liveItem.department || 'GENERAL',
    dbSellingPrice: dbSelling,
    dbPromoPrice: dbPromo,
    liveSellingPrice: liveSelling,
    livePromoPrice: livePromo,
    priceDiff,
    priceDiffPct,
    promoDiff,
    promoDiffPct,
    hasPriceChange,
    hasPromoChange,
    isNewPromo,
    isEndedPromo,
    categories,
    checkedAt,
  };
}

function hasItemChanged(existing: StoredItemRecord, incoming: CatalogItem): boolean {
  if ((existing.itemName || '').trim() !== (incoming.itemName || '').trim()) return true;
  if (normalizePriceVal(existing.sellingPrice) !== normalizePriceVal(incoming.sellingPrice)) return true;
  if (normalizePriceVal(existing.promoPrice) !== normalizePriceVal(incoming.promoPrice)) return true;
  if ((existing.department || '').trim() !== (incoming.department || '').trim()) return true;
  if ((existing.packSize || '').trim() !== (incoming.packSize || '').trim()) return true;
  if ((existing.type || '').trim() !== (incoming.type || '').trim()) return true;
  if ((existing.grnDate || '').trim() !== (incoming.grnDate || '').trim()) return true;
  if ((existing.penPo || '0').trim() !== (incoming.penPo || '0').trim()) return true;
  if ((existing.wh || '0').trim() !== (incoming.wh || '0').trim()) return true;
  if ((existing.shop || '0').trim() !== (incoming.shop || '0').trim()) return true;
  if ((existing.sales || '0').trim() !== (incoming.sales || '0').trim()) return true;
  if (!barcodesEqual(existing, incoming)) return true;
  return false;
}

function buildMergedRecord(
  existing: StoredItemRecord | undefined,
  liveItem: CatalogItem,
  itemKey: string,
  nowIso: string,
  extraBarcode?: string,
): {record: StoredItemRecord; isNew: boolean; isUpdated: boolean} {
  const isNew = !existing;
  const mergedBarcodes = mergeBarcodes(
    itemKey,
    existing?.barcode,
    existing?.barcodes,
    liveItem.barcode,
    liveItem.barcodes,
    extraBarcode,
  );

  const incomingForDiff: CatalogItem = {
    ...liveItem,
    barcode: mergedBarcodes.barcode,
    barcodes: mergedBarcodes.barcodes,
  };
  const isUpdated = existing ? hasItemChanged(existing, incomingForDiff) : false;

  const record: StoredItemRecord = {
    itemName: liveItem.itemName || existing?.itemName || '',
    itemCode: itemKey,
    barcode: mergedBarcodes.barcode,
    barcodes: mergedBarcodes.barcodes,
    sellingPrice: liveItem.sellingPrice || existing?.sellingPrice || '',
    promoPrice: liveItem.promoPrice ?? existing?.promoPrice ?? '',
    department: liveItem.department || existing?.department || '',
    packSize: liveItem.packSize || existing?.packSize || '',
    type: liveItem.type || existing?.type || '',
    grnDate: liveItem.grnDate || existing?.grnDate || '',
    penPo: liveItem.penPo || existing?.penPo || '0',
    wh: liveItem.wh || existing?.wh || '0',
    shop: liveItem.shop || existing?.shop || '0',
    sales: liveItem.sales || existing?.sales || '0',
    origin: 'live',
    isCustomNew: isNew ? true : existing?.isCustomNew,
    updatedAt: nowIso,
  };

  return {record, isNew, isUpdated};
}

function tupleToRecord(tuple: CatalogSeedPayload['items'][number], nowIso: string): StoredItemRecord {
  const [code, itemName, displayArea, sellingPrice, closingQty, rawBarcode] = tuple;
  const normalizedCode = normalizeCode(code);
  const mergedBarcodes = mergeBarcodes(normalizedCode, rawBarcode);
  return {
    itemCode: normalizedCode,
    itemName: itemName || '',
    barcode: mergedBarcodes.barcode,
    barcodes: mergedBarcodes.barcodes,
    department: displayArea || '',
    sellingPrice: sellingPrice || '',
    promoPrice: '',
    packSize: '',
    type: '',
    grnDate: '',
    penPo: '0',
    wh: '0',
    shop: closingQty || '0',
    sales: '0',
    origin: 'embedded',
    isCustomNew: false,
    updatedAt: nowIso,
  };
}

function writeAliasesForItem(aliasStore: IDBObjectStore, itemCode: string, barcodes?: string[]): void {
  const stripped = itemCode.replace(/^0+/, '');
  if (stripped && stripped !== itemCode) {
    aliasStore.put({code: stripped, targetItemCode: itemCode} satisfies AliasRecord);
  }
  if (barcodes) {
    for (const bc of barcodes) {
      const clean = normalizeCode(bc);
      if (clean && clean !== itemCode) {
        aliasStore.put({code: clean, targetItemCode: itemCode} satisfies AliasRecord);
      }
    }
  }
}

async function seedCatalogFromPayload(
  db: IDBDatabase,
  payload: CatalogSeedPayload,
  preserveExistingLive: boolean,
): Promise<{inserted: number; updated: number}> {
  const nowIso = new Date().toISOString();
  let existingMap: Map<string, StoredItemRecord> | null = null;

  if (preserveExistingLive) {
    const readTx = db.transaction(STORE_ITEMS, 'readonly');
    const allRecords = (await idbRequest(readTx.objectStore(STORE_ITEMS).getAll())) as StoredItemRecord[];
    existingMap = new Map(allRecords.map((item) => [item.itemCode, item]));
  }

  let inserted = 0;
  let updated = 0;
  const CHUNK_SIZE = 400;

  for (let start = 0; start < payload.items.length; start += CHUNK_SIZE) {
    const slice = payload.items.slice(start, start + CHUNK_SIZE);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_ITEMS, STORE_ALIASES], 'readwrite');
      const itemStore = tx.objectStore(STORE_ITEMS);
      const aliasStore = tx.objectStore(STORE_ALIASES);

      for (const tuple of slice) {
        const code = normalizeCode(tuple[0]);
        if (!code) {
          continue;
        }

        const nextEmbedded = tupleToRecord(tuple, nowIso);
        const existing = existingMap?.get(code);

        if (!existing) {
          itemStore.put(nextEmbedded);
          inserted += 1;
        } else if (existing.origin !== 'live') {
          const mergedBarcodes = mergeBarcodes(
            code,
            existing.barcode,
            existing.barcodes,
            nextEmbedded.barcode,
            nextEmbedded.barcodes,
          );
          const mergedCandidate: StoredItemRecord = {
            ...nextEmbedded,
            barcode: mergedBarcodes.barcode,
            barcodes: mergedBarcodes.barcodes,
          };
          if (hasItemChanged(existing, mergedCandidate)) {
            itemStore.put(mergedCandidate);
            updated += 1;
          }
        }

        writeAliasesForItem(aliasStore, code, nextEmbedded.barcodes);
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    if (start + CHUNK_SIZE < payload.items.length) {
      await new Promise((r) => window.setTimeout(r, 0));
    }
  }

  await setMetaEntries(db, [[META_SEED_VERSION, payload.version]]);
  return {inserted, updated};
}

async function fetchBundledDefaultCatalog(): Promise<CatalogSeedPayload | null> {
  try {
    const response = await fetch('/default-catalog.json');
    if (!response.ok) {
      return null;
    }
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      return null;
    }
    const payload = (await response.json()) as Partial<CatalogSeedPayload>;
    if (Array.isArray(payload?.items) && payload.items.length > 0) {
      return {
        version: payload.version || 'csv-seed-2',
        source: payload.source || 'default-catalog',
        count: payload.count || payload.items.length,
        items: payload.items,
      };
    }
  } catch {
    // Fallback to authenticated server endpoint below
  }
  return null;
}

let hasCheckedBundleVersion = false;

export async function ensureCatalogSeeded(): Promise<void> {
  if (seedPromise) {
    return seedPromise;
  }

  let seededOrReady = false;
  seedPromise = (async () => {
    const db = await openDatabase();
    const countTx = db.transaction(STORE_ITEMS, 'readonly');
    const existingCount = await idbRequest(countTx.objectStore(STORE_ITEMS).count());
    const storedSeedVersion = await getMeta<string>(db, META_SEED_VERSION);

    if (existingCount > 0 && storedSeedVersion && hasCheckedBundleVersion) {
      seededOrReady = true;
      return;
    }

    let payload = await fetchBundledDefaultCatalog();

    if (existingCount > 0 && storedSeedVersion) {
      hasCheckedBundleVersion = true;
      if (!payload || payload.version === storedSeedVersion) {
        seededOrReady = true;
        return;
      }
      await seedCatalogFromPayload(db, payload, true);
      seededOrReady = true;
      return;
    }

    if (!payload && authTokenGetter()) {
      const response = await authedFetch('/api/catalog/data', {skipUnauthorizedRedirect: true});
      if (!response.ok) {
        throw new Error(`Unable to load embedded catalog (${response.status})`);
      }
      payload = (await response.json()) as CatalogSeedPayload;
    }

    if (!payload || !Array.isArray(payload.items) || payload.items.length === 0) {
      return;
    }

    await seedCatalogFromPayload(db, payload, existingCount > 0);
    hasCheckedBundleVersion = true;
    seededOrReady = true;
  })();

  try {
    await seedPromise;
  } finally {
    if (!seededOrReady) {
      seedPromise = null;
    }
  }
}

export async function lookupLocalItem(rawCode: string): Promise<CatalogItem | null> {
  const candidates = buildLookupCandidates(rawCode);
  if (candidates.length === 0) {
    return null;
  }

  await ensureCatalogSeeded();
  const db = await openDatabase();

  const tx = db.transaction([STORE_ITEMS, STORE_ALIASES], 'readonly');
  const itemStore = tx.objectStore(STORE_ITEMS);
  const aliasStore = tx.objectStore(STORE_ALIASES);
  const hasBarcodesIndex = itemStore.indexNames.contains('barcodes');
  const hasBarcodeIndex = itemStore.indexNames.contains('barcode');

  for (const candidate of candidates) {
    const direct = (await idbRequest(itemStore.get(candidate))) as StoredItemRecord | undefined;
    if (direct) {
      return direct;
    }

    if (hasBarcodesIndex) {
      const byBarcodes = (await idbRequest(
        itemStore.index('barcodes').get(candidate),
      )) as StoredItemRecord | undefined;
      if (byBarcodes) {
        return byBarcodes;
      }
    }

    if (hasBarcodeIndex) {
      const byBarcode = (await idbRequest(
        itemStore.index('barcode').get(candidate),
      )) as StoredItemRecord | undefined;
      if (byBarcode) {
        return byBarcode;
      }
    }

    const alias = (await idbRequest(aliasStore.get(candidate))) as AliasRecord | undefined;
    if (alias?.targetItemCode) {
      const target = (await idbRequest(itemStore.get(alias.targetItemCode))) as StoredItemRecord | undefined;
      if (target) {
        return target;
      }
    }
  }

  return null;
}

export async function upsertItemFromOnline(
  queryCode: string,
  liveItem: CatalogItem,
): Promise<{isNewItem: boolean; isUpdated: boolean; savedItem: StoredItemRecord}> {
  await ensureCatalogSeeded();
  const db = await openDatabase();

  const normalizedQuery = normalizeCode(queryCode);
  const itemKey = normalizeCode(liveItem.itemCode || normalizedQuery);
  const nowIso = new Date().toISOString();
  const reportDate = getTodayDateString();
  const compId = `${reportDate}::${itemKey}`;
  const hasCompStore = db.objectStoreNames.contains(STORE_PRICE_COMPARISONS);

  const readStores = hasCompStore ? [STORE_ITEMS, STORE_PRICE_COMPARISONS] : [STORE_ITEMS];
  const readTx = db.transaction(readStores, 'readonly');
  let existing = (await idbRequest(readTx.objectStore(STORE_ITEMS).get(itemKey))) as
    | StoredItemRecord
    | undefined;
  const existingComp = hasCompStore
    ? ((await idbRequest(readTx.objectStore(STORE_PRICE_COMPARISONS).get(compId))) as
        | PriceComparisonRecord
        | undefined)
    : undefined;
  if (!existing) {
    const strippedKey = itemKey.replace(/^0+/, '');
    if (strippedKey && strippedKey !== itemKey) {
      const altTx = db.transaction(STORE_ITEMS, 'readonly');
      existing = (await idbRequest(altTx.objectStore(STORE_ITEMS).get(strippedKey))) as
        | StoredItemRecord
        | undefined;
    }
  }

  const extraBarcode = isDistinctBarcode(normalizedQuery, itemKey) ? normalizedQuery : undefined;
  const {record, isNew, isUpdated} = buildMergedRecord(existing, liveItem, itemKey, nowIso, extraBarcode);
  const comparison = hasCompStore
    ? evaluatePriceComparison(
        reportDate,
        parseNumericPrice(existing?.sellingPrice),
        parseNumericPrice(existing?.promoPrice),
        Boolean(existing),
        {...record, ...liveItem, itemCode: itemKey},
        nowIso,
        existingComp,
      )
    : null;

  await new Promise<void>((resolve, reject) => {
    const writeStores = hasCompStore
      ? [STORE_ITEMS, STORE_ALIASES, STORE_PRICE_COMPARISONS]
      : [STORE_ITEMS, STORE_ALIASES];
    const tx = db.transaction(writeStores, 'readwrite');
    tx.objectStore(STORE_ITEMS).put(record);
    writeAliasesForItem(tx.objectStore(STORE_ALIASES), itemKey, record.barcodes);

    if (normalizedQuery && normalizedQuery !== itemKey) {
      tx.objectStore(STORE_ALIASES).put({
        code: normalizedQuery,
        targetItemCode: itemKey,
      } satisfies AliasRecord);
    }

    if (hasCompStore) {
      const cmpStore = tx.objectStore(STORE_PRICE_COMPARISONS);
      if (comparison) {
        cmpStore.put(comparison);
      } else if (existingComp) {
        cmpStore.delete(compId);
      }
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return {isNewItem: isNew, isUpdated, savedItem: record};
}

export async function linkBarcodeToItem(
  rawItemCode: string,
  rawBarcode: string,
  isOnline: boolean,
): Promise<{savedItem: StoredItemRecord | null; syncedOnline: boolean}> {
  await ensureCatalogSeeded();
  const db = await openDatabase();

  const normItemCode = normalizeCode(rawItemCode);
  const normBarcode = normalizeCode(rawBarcode);
  if (!normItemCode || !normBarcode || !isDistinctBarcode(normBarcode, normItemCode)) {
    return {savedItem: null, syncedOnline: false};
  }

  const readTx = db.transaction(STORE_ITEMS, 'readonly');
  const existing = (await idbRequest(readTx.objectStore(STORE_ITEMS).get(normItemCode))) as
    | StoredItemRecord
    | undefined;
  if (!existing) {
    return {savedItem: null, syncedOnline: false};
  }

  const mergedBarcodes = mergeBarcodes(normItemCode, normBarcode, existing.barcode, existing.barcodes);
  const updatedRecord: StoredItemRecord = {
    ...existing,
    barcode: mergedBarcodes.barcode,
    barcodes: mergedBarcodes.barcodes,
    updatedAt: new Date().toISOString(),
  };

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_ITEMS, STORE_ALIASES], 'readwrite');
    tx.objectStore(STORE_ITEMS).put(updatedRecord);
    writeAliasesForItem(tx.objectStore(STORE_ALIASES), normItemCode, updatedRecord.barcodes);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  let syncedOnline = false;
  if (isOnline && authTokenGetter() && updatedRecord.barcodes && updatedRecord.barcodes.length > 0) {
    try {
      const res = await authedFetch('/api/catalog/sync-barcodes', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          mappings: {[normItemCode]: updatedRecord.barcodes},
        }),
        skipUnauthorizedRedirect: true,
      });
      syncedOnline = res.ok;
    } catch {
      syncedOnline = false;
    }
  }

  return {savedItem: updatedRecord, syncedOnline};
}

export async function searchLocalItems(rawQuery: string, limit = 20): Promise<CatalogItem[]> {
  const query = normalizeCode(rawQuery);
  if (!query) {
    return [];
  }

  await ensureCatalogSeeded();
  const db = await openDatabase();
  const tx = db.transaction(STORE_ITEMS, 'readonly');
  const allItems = (await idbRequest(tx.objectStore(STORE_ITEMS).getAll())) as StoredItemRecord[];

  const exact: StoredItemRecord[] = [];
  const prefix: StoredItemRecord[] = [];
  const contains: StoredItemRecord[] = [];

  for (const item of allItems) {
    const code = item.itemCode.toUpperCase();
    const name = (item.itemName || '').toUpperCase();
    const barcodes = getNormalizedBarcodeList(item);

    if (code === query || barcodes.includes(query)) {
      exact.push(item);
      continue;
    }

    if (code.startsWith(query) || barcodes.some((b) => b.startsWith(query))) {
      prefix.push(item);
      continue;
    }

    if (name.includes(query) || code.includes(query) || barcodes.some((b) => b.includes(query))) {
      contains.push(item);
    }
  }

  return [...exact, ...prefix, ...contains].slice(0, limit);
}

async function upsertBatchFromSync(
  db: IDBDatabase,
  incomingItems: CatalogItem[],
): Promise<{
  updatedCount: number;
  addedCount: number;
  comparisonRecords: PriceComparisonRecord[];
}> {
  if (incomingItems.length === 0) {
    return {updatedCount: 0, addedCount: 0, comparisonRecords: []};
  }

  const nowIso = new Date().toISOString();
  const reportDate = getTodayDateString();
  const hasCompStore = db.objectStoreNames.contains(STORE_PRICE_COMPARISONS);
  const readStores = hasCompStore ? [STORE_ITEMS, STORE_PRICE_COMPARISONS] : [STORE_ITEMS];
  const readTx = db.transaction(readStores, 'readonly');
  const itemReadStore = readTx.objectStore(STORE_ITEMS);
  const cmpReadStore = hasCompStore ? readTx.objectStore(STORE_PRICE_COMPARISONS) : null;

  const existingEntries = await Promise.all(
    incomingItems.map(async (item) => {
      const key = normalizeCode(item.itemCode);
      const compId = `${reportDate}::${key}`;
      const existing = (await idbRequest(itemReadStore.get(key))) as StoredItemRecord | undefined;
      const existingComp = cmpReadStore
        ? ((await idbRequest(cmpReadStore.get(compId))) as PriceComparisonRecord | undefined)
        : undefined;
      return {key, compId, item, existing, existingComp};
    }),
  );

  let updatedCount = 0;
  let addedCount = 0;
  const comparisonRecords: PriceComparisonRecord[] = [];

  await new Promise<void>((resolve, reject) => {
    const writeStores = hasCompStore
      ? [STORE_ITEMS, STORE_ALIASES, STORE_PRICE_COMPARISONS]
      : [STORE_ITEMS, STORE_ALIASES];
    const tx = db.transaction(writeStores, 'readwrite');
    const itemStore = tx.objectStore(STORE_ITEMS);
    const aliasStore = tx.objectStore(STORE_ALIASES);
    const cmpStore = hasCompStore ? tx.objectStore(STORE_PRICE_COMPARISONS) : null;

    for (const {key, compId, item, existing, existingComp} of existingEntries) {
      if (!key) continue;
      const {record, isNew, isUpdated} = buildMergedRecord(existing, item, key, nowIso);
      if (isNew) {
        addedCount += 1;
      } else if (isUpdated) {
        updatedCount += 1;
      }
      if (isNew || isUpdated || existing?.origin !== 'live') {
        itemStore.put(record);
      }
      writeAliasesForItem(aliasStore, key, record.barcodes);

      if (cmpStore) {
        const comparison = evaluatePriceComparison(
          reportDate,
          parseNumericPrice(existing?.sellingPrice),
          parseNumericPrice(existing?.promoPrice),
          Boolean(existing),
          {...record, ...item, itemCode: key},
          nowIso,
          existingComp,
        );
        if (comparison) {
          cmpStore.put(comparison);
          comparisonRecords.push(comparison);
        } else if (existingComp) {
          cmpStore.delete(compId);
        }
      }
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return {updatedCount, addedCount, comparisonRecords};
}

async function syncBarcodesWithServer(db: IDBDatabase): Promise<{
  updatedFromServer: number;
  missingItemCodes: string[];
}> {
  const readTx = db.transaction(STORE_ITEMS, 'readonly');
  const allItems = (await idbRequest(readTx.objectStore(STORE_ITEMS).getAll())) as StoredItemRecord[];

  const localByCode = new Map<string, StoredItemRecord>();
  const localMappings: Record<string, string[]> = {};

  for (const item of allItems) {
    localByCode.set(item.itemCode, item);
    const barcodes = getNormalizedBarcodeList(item);
    if (barcodes.length > 0) {
      localMappings[item.itemCode] = barcodes;
    }
  }

  let serverData: BarcodeSyncResponse;
  try {
    const res = await authedFetch('/api/catalog/sync-barcodes', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({mappings: localMappings}),
      skipUnauthorizedRedirect: true,
    });
    if (!res.ok) {
      return {updatedFromServer: 0, missingItemCodes: []};
    }
    serverData = (await res.json()) as BarcodeSyncResponse;
  } catch {
    return {updatedFromServer: 0, missingItemCodes: []};
  }

  const missingItemCodes: string[] = [];
  const itemsToUpdate: StoredItemRecord[] = [];
  const nowIso = new Date().toISOString();

  for (const [rawCode, serverBarcodes] of Object.entries(serverData.mappings || {})) {
    const code = normalizeCode(rawCode);
    if (!code || !Array.isArray(serverBarcodes) || serverBarcodes.length === 0) {
      continue;
    }

    const existing = localByCode.get(code);
    if (!existing) {
      missingItemCodes.push(code);
      continue;
    }

    const merged = mergeBarcodes(code, existing.barcode, existing.barcodes, serverBarcodes);
    if (!barcodesEqual(existing, {itemCode: code, barcode: merged.barcode, barcodes: merged.barcodes})) {
      itemsToUpdate.push({
        ...existing,
        barcode: merged.barcode,
        barcodes: merged.barcodes,
        updatedAt: nowIso,
      });
    }
  }

  if (itemsToUpdate.length > 0) {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_ITEMS, STORE_ALIASES], 'readwrite');
      const itemStore = tx.objectStore(STORE_ITEMS);
      const aliasStore = tx.objectStore(STORE_ALIASES);
      for (const record of itemsToUpdate) {
        itemStore.put(record);
        writeAliasesForItem(aliasStore, record.itemCode, record.barcodes);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  return {
    updatedFromServer: itemsToUpdate.length,
    missingItemCodes,
  };
}

export async function syncBarcodesSnapshot(): Promise<number> {
  if (!authTokenGetter() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return 0;
  }
  try {
    await ensureCatalogSeeded();
    const db = await openDatabase();
    const {updatedFromServer} = await syncBarcodesWithServer(db);
    return updatedFromServer;
  } catch {
    return 0;
  }
}

export async function lookupItemSmart(
  rawCode: string,
  isOnline: boolean,
  _shopContext?: {storeBranch?: string; username?: string},
): Promise<LookupResponse> {
  const normalized = normalizeCode(rawCode);
  const checkedAt = new Date().toISOString();

  await ensureCatalogSeeded().catch(() => {});

  let hitServerLookup = false;

  if (isOnline) {
    try {
      const response = await authedFetch(
        `/api/catalog/lookup?code=${encodeURIComponent(normalized)}`,
        {skipUnauthorizedRedirect: true},
      );
      if (response.status === 401 || response.status === 403) {
        // Fall through to local offline database rather than kicking the user out mid-lookup
        const localFallback = await lookupLocalItem(normalized).catch(() => null);
        if (localFallback) {
          return {
            status: 'found',
            queryCode: normalized,
            sourceUrl: 'Company Catalog',
            item: localFallback,
            checkedAt,
            dataSource: 'database',
            syncChange: 'unchanged',
            message: 'Served from stored internal database.',
          };
        }
        return {
          status: 'upstream_error',
          queryCode: normalized,
          sourceUrl: 'Company Catalog',
          upstreamStatus: response.status,
          message: 'Session verification required. Please refresh or sign in again.',
          checkedAt,
        };
      }
      hitServerLookup = true;
      void recordLocalAppUse('lookup', false);
      const data = (await response.json()) as LookupResponse;

      if (data.status === 'found' && data.item) {
        try {
          const {isNewItem, isUpdated, savedItem} = await upsertItemFromOnline(
            normalized,
            data.item,
          );

          const localBarcodes = getNormalizedBarcodeList(savedItem);
          const serverBarcodes = getNormalizedBarcodeList(data.item);
          if (
            localBarcodes.length > 0 &&
            localBarcodes.some((bc) => !serverBarcodes.includes(bc))
          ) {
            void authedFetch('/api/catalog/sync-barcodes', {
              method: 'POST',
              headers: {'Content-Type': 'application/json'},
              body: JSON.stringify({mappings: {[savedItem.itemCode]: localBarcodes}}),
              skipUnauthorizedRedirect: true,
            }).catch(() => {});
          }

          if (data.dataSource === 'live') {
            const syncChange: LookupSyncChange = isNewItem
              ? 'added'
              : isUpdated
                ? 'updated'
                : 'unchanged';

            return {
              ...data,
              item: savedItem,
              dataSource: 'live',
              syncChange,
              message: isNewItem
                ? 'Added new item and barcode from live catalog to offline database.'
                : isUpdated
                  ? 'Updated item details and barcode from live catalog.'
                  : undefined,
            };
          }

          return {
            ...data,
            item: savedItem,
            dataSource: 'database',
            syncChange: 'unchanged',
          };
        } catch {
          return {
            ...data,
            dataSource: data.dataSource ?? 'live',
            syncChange: 'unchanged',
          };
        }
      }

      const localItem = await lookupLocalItem(normalized).catch(() => null);
      if (localItem) {
        if (localItem.itemCode && localItem.itemCode !== normalized) {
          try {
            const byCodeRes = await authedFetch(
              `/api/catalog/lookup?code=${encodeURIComponent(localItem.itemCode)}`,
              {skipUnauthorizedRedirect: true},
            );
            const byCodeData = (await byCodeRes.json()) as LookupResponse;
            if (byCodeData.status === 'found' && byCodeData.item) {
              const {isNewItem, isUpdated, savedItem} = await upsertItemFromOnline(
                normalized,
                byCodeData.item,
              );
              const barcodesToSync = getNormalizedBarcodeList(savedItem);
              if (barcodesToSync.length > 0) {
                void authedFetch('/api/catalog/sync-barcodes', {
                  method: 'POST',
                  headers: {'Content-Type': 'application/json'},
                  body: JSON.stringify({mappings: {[savedItem.itemCode]: barcodesToSync}}),
                  skipUnauthorizedRedirect: true,
                }).catch(() => {});
              }
              return {
                ...byCodeData,
                queryCode: normalized,
                item: savedItem,
                dataSource: byCodeData.dataSource ?? 'database',
                syncChange: isNewItem ? 'added' : isUpdated ? 'updated' : 'unchanged',
              };
            }
          } catch {
            // Fall through to local database record
          }
        }

        let resolvedLocalItem = localItem;
        if (
          isDistinctBarcode(normalized, localItem.itemCode) &&
          !getNormalizedBarcodeList(localItem).includes(normalized)
        ) {
          const {savedItem} = await linkBarcodeToItem(localItem.itemCode, normalized, isOnline).catch(
            () => ({savedItem: null}),
          );
          if (savedItem) {
            resolvedLocalItem = savedItem;
          }
        } else {
          const barcodesToSync = getNormalizedBarcodeList(localItem);
          if (isOnline && authTokenGetter() && barcodesToSync.length > 0) {
            void authedFetch('/api/catalog/sync-barcodes', {
              method: 'POST',
              headers: {'Content-Type': 'application/json'},
              body: JSON.stringify({mappings: {[localItem.itemCode]: barcodesToSync}}),
              skipUnauthorizedRedirect: true,
            }).catch(() => {});
          }
        }

        return {
          status: 'found',
          queryCode: normalized,
          sourceUrl: 'Company Catalog',
          upstreamStatus: data.upstreamStatus,
          item: resolvedLocalItem,
          checkedAt,
          dataSource: 'database',
          syncChange: 'unchanged',
          message:
            data.status === 'upstream_error'
              ? 'Live catalog unreachable — served from offline database.'
              : 'Served from internal offline database.',
        };
      }

      return data;
    } catch {
      // Network failed; fall through to offline database lookup
    }
  }

  if (!hitServerLookup) {
    void recordLocalAppUse('lookup', true);
  }

  const offlineItem = await lookupLocalItem(normalized).catch(() => null);
  if (offlineItem) {
    let resolvedOfflineItem = offlineItem;
    if (
      isDistinctBarcode(normalized, offlineItem.itemCode) &&
      !getNormalizedBarcodeList(offlineItem).includes(normalized)
    ) {
      const {savedItem} = await linkBarcodeToItem(offlineItem.itemCode, normalized, false).catch(
        () => ({savedItem: null}),
      );
      if (savedItem) {
        resolvedOfflineItem = savedItem;
      }
    }
    return {
      status: 'found',
      queryCode: normalized,
      sourceUrl: 'Company Catalog',
      item: resolvedOfflineItem,
      checkedAt,
      dataSource: 'database',
      syncChange: 'unchanged',
      message: 'Offline mode — served from stored internal database.',
    };
  }

  return {
    status: 'not_found',
    queryCode: normalized,
    sourceUrl: 'Company Catalog',
    checkedAt,
    dataSource: 'database',
    message: isOnline
      ? 'Item not found on the live catalog portal or in the internal database.'
      : 'Item not found in offline internal database.',
  };
}

export async function recordLocalAppUse(
  eventType: 'session' | 'lookup',
  pendingServerSync = false,
): Promise<void> {
  try {
    const db = await openDatabase();
    const localUses = Number((await getMeta<number>(db, META_LOCAL_APP_USES)) ?? 0) + 1;
    const entries: Array<[string, unknown]> = [[META_LOCAL_APP_USES, localUses]];

    if (pendingServerSync) {
      const pendingUses = Number((await getMeta<number>(db, META_PENDING_USAGE_USES)) ?? 0) + 1;
      entries.push([META_PENDING_USAGE_USES, pendingUses]);
      if (eventType === 'lookup') {
        const pendingLookups =
          Number((await getMeta<number>(db, META_PENDING_USAGE_LOOKUPS)) ?? 0) + 1;
        entries.push([META_PENDING_USAGE_LOOKUPS, pendingLookups]);
      }
    }

    await setMetaEntries(db, entries);
  } catch {
    // Ignore storage errors
  }
}

export async function syncAppUsageWithServer(isOnline: boolean): Promise<AppUsageStats | null> {
  if (!isOnline || !authTokenGetter()) {
    return null;
  }
  try {
    const db = await openDatabase();
    const pendingUses = Number((await getMeta<number>(db, META_PENDING_USAGE_USES)) ?? 0);
    const pendingLookups = Number((await getMeta<number>(db, META_PENDING_USAGE_LOOKUPS)) ?? 0);

    const res =
      pendingUses > 0 || pendingLookups > 0
        ? await authedFetch('/api/catalog/usage/sync', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              offlineUsesDelta: pendingUses,
              offlineLookupsDelta: pendingLookups,
            }),
            skipUnauthorizedRedirect: true,
          })
        : await authedFetch('/api/catalog/usage', {skipUnauthorizedRedirect: true});

    if (!res.ok) {
      return null;
    }
    const stats = (await res.json()) as AppUsageStats;
    const entries: Array<[string, unknown]> = [
      [META_SERVER_TOTAL_USES, Math.max(0, Number(stats.totalUses) || 0)],
      [META_SERVER_TOTAL_LOOKUPS, Math.max(0, Number(stats.totalLookups) || 0)],
      [META_SERVER_TOTAL_SIGNINS, Math.max(0, Number(stats.totalSignIns) || 0)],
    ];
    if (pendingUses > 0 || pendingLookups > 0) {
      entries.push([META_PENDING_USAGE_USES, 0], [META_PENDING_USAGE_LOOKUPS, 0]);
    }
    await setMetaEntries(db, entries);
    return stats;
  } catch {
    return null;
  }
}

export async function getScopedShopReportsData(
  user: AuthUser,
  isOnline: boolean,
  requestedBranch?: string,
): Promise<ShopReportsResponse | null> {
  if (!isOnline || !authTokenGetter()) {
    return null;
  }
  try {
    const query =
      user.role === 'admin' && requestedBranch
        ? `?branch=${encodeURIComponent(requestedBranch)}`
        : '';
    const res = await authedFetch(`/api/catalog/shop-report${query}`, {
      skipUnauthorizedRedirect: true,
    });
    if (res.ok) {
      return (await res.json()) as ShopReportsResponse;
    }
  } catch {
    // Return null if server is unreachable
  }
  return null;
}

export async function getDatabaseStats(): Promise<DatabaseStats> {
  await ensureCatalogSeeded();
  const db = await openDatabase();

  const tx = db.transaction([STORE_ITEMS, STORE_META], 'readonly');
  const allItems = (await idbRequest(tx.objectStore(STORE_ITEMS).getAll())) as StoredItemRecord[];
  const metaList = (await idbRequest(tx.objectStore(STORE_META).getAll())) as MetaRecord[];
  const metaMap = new Map(metaList.map((m) => [m.key, m.value]));

  let liveUpdatedCount = 0;
  let customAddedCount = 0;
  let barcodesCount = 0;
  for (const item of allItems) {
    if (item.origin === 'live') {
      liveUpdatedCount += 1;
    }
    if (item.isCustomNew) {
      customAddedCount += 1;
    }
    barcodesCount += getNormalizedBarcodeList(item).length;
  }

  const lastDailySyncDate = (metaMap.get(META_LAST_SYNC_DATE) as string) || null;
  const targetDate = (metaMap.get(META_SYNC_TARGET_DATE) as string) || null;
  const cursor = Number(metaMap.get(META_SYNC_CURSOR) ?? 0);
  const updated = Number(metaMap.get(META_SYNC_UPDATED_COUNT) ?? 0);
  const added = Number(metaMap.get(META_SYNC_ADDED_COUNT) ?? 0);
  const localAppUses = Number(metaMap.get(META_LOCAL_APP_USES) ?? 0);
  const pendingUses = Number(metaMap.get(META_PENDING_USAGE_USES) ?? 0);
  const pendingLookups = Number(metaMap.get(META_PENDING_USAGE_LOOKUPS) ?? 0);
  const serverTotalUses = Number(metaMap.get(META_SERVER_TOTAL_USES) ?? 0);
  const serverTotalLookups = Number(metaMap.get(META_SERVER_TOTAL_LOOKUPS) ?? 0);
  const serverTotalSignIns = Number(metaMap.get(META_SERVER_TOTAL_SIGNINS) ?? 0);
  const appUses = Math.max(localAppUses, serverTotalUses + pendingUses);
  const totalLookups = serverTotalLookups + pendingLookups;
  const totalSignIns = serverTotalSignIns;
  const today = getTodayDateString();

  let status: DatabaseSyncProgress['status'] = 'idle';
  if (lastDailySyncDate === today) {
    status = 'completed';
  } else if (targetDate === today && cursor > 0 && cursor < allItems.length) {
    status = 'paused';
  }

  return {
    totalItems: allItems.length,
    barcodesCount,
    liveUpdatedCount,
    customAddedCount,
    appUses,
    localAppUses,
    totalLookups,
    totalSignIns,
    lastDailySyncDate,
    lastDailySyncAt: (metaMap.get(META_LAST_SYNC_AT) as string) || null,
    lastSyncSummary: (metaMap.get(META_LAST_SYNC_SUMMARY) as string) || null,
    seedVersion: (metaMap.get(META_SEED_VERSION) as string) || null,
    syncProgress: {
      status,
      processed: lastDailySyncDate === today ? allItems.length : targetDate === today ? cursor : 0,
      total: allItems.length,
      updated: targetDate === today ? updated : 0,
      added: targetDate === today ? added : 0,
      targetDate,
    },
  };
}

export async function runDailyDatabaseSync(
  force = false,
  onProgress?: (stats: DatabaseStats) => void,
): Promise<DatabaseStats> {
  if (dailySyncPromise) {
    return dailySyncPromise;
  }

  const execute = async (): Promise<DatabaseStats> => {
    await ensureCatalogSeeded();
    const db = await openDatabase();
    const today = getTodayDateString();
    const lastSyncDate = await getMeta<string>(db, META_LAST_SYNC_DATE);

    // Run once daily on first launch after 00:00 unless forced manually
    if (!force && lastSyncDate === today) {
      return getDatabaseStats();
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return getDatabaseStats();
    }

    const currentSeedVersion = await getMeta<string>(db, META_SEED_VERSION);
    let upstreamReachable = false;

    try {
      const statusRes = await authedFetch('/api/catalog/sync-status', {
        skipUnauthorizedRedirect: true,
      });
      if (statusRes.ok) {
        const statusData = (await statusRes.json()) as SyncStatusResponse;
        upstreamReachable = statusData.upstreamReachable;

        if (statusData.version && statusData.version !== currentSeedVersion && authTokenGetter()) {
          const catalogRes = await authedFetch('/api/catalog/data', {
            skipUnauthorizedRedirect: true,
          });
          if (catalogRes.ok) {
            const payload = (await catalogRes.json()) as CatalogSeedPayload;
            await seedCatalogFromPayload(db, payload, true);
          }
        }
      }
    } catch {
      return getDatabaseStats();
    }

    // Two-way barcode sync before batch item sync when authenticated
    const {updatedFromServer: barcodeUpdates, missingItemCodes} = authTokenGetter()
      ? await syncBarcodesWithServer(db)
      : {updatedFromServer: 0, missingItemCodes: []};

    // Collect all codes from IndexedDB (plus any server barcode item codes missing locally)
    const keysTx = db.transaction(STORE_ITEMS, 'readonly');
    const localKeys = (await idbRequest(keysTx.objectStore(STORE_ITEMS).getAllKeys())) as string[];
    const allCodesSet = new Set(localKeys);
    for (const missingCode of missingItemCodes) {
      allCodesSet.add(missingCode);
    }
    const allCodes = Array.from(allCodesSet);
    const total = allCodes.length;

    if (!upstreamReachable) {
      const fallbackStats = await getDatabaseStats();
      await setMetaEntries(db, [
        [META_LAST_SYNC_SUMMARY, 'Live catalog portal unreachable — using offline database'],
      ]);
      return fallbackStats;
    }

    const storedTargetDate = await getMeta<string>(db, META_SYNC_TARGET_DATE);
    let cursor = 0;
    let totalUpdated = barcodeUpdates;
    let totalAdded = 0;

    if (!force && storedTargetDate === today) {
      cursor = Number((await getMeta<number>(db, META_SYNC_CURSOR)) ?? 0);
      totalUpdated = Number((await getMeta<number>(db, META_SYNC_UPDATED_COUNT)) ?? 0) + barcodeUpdates;
      totalAdded = Number((await getMeta<number>(db, META_SYNC_ADDED_COUNT)) ?? 0);
    } else {
      await setMetaEntries(db, [
        [META_SYNC_TARGET_DATE, today],
        [META_SYNC_CURSOR, 0],
        [META_SYNC_UPDATED_COUNT, barcodeUpdates],
        [META_SYNC_ADDED_COUNT, 0],
      ]);
    }

    const emitProgress = async (processed: number, status: DatabaseSyncProgress['status']) => {
      if (!onProgress) return;
      const snapshot = await getDatabaseStats();
      onProgress({
        ...snapshot,
        syncProgress: {
          status,
          processed,
          total,
          updated: totalUpdated,
          added: totalAdded,
          targetDate: today,
        },
      });
    };

    await emitProgress(cursor, 'running');

    while (cursor < total) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await emitProgress(cursor, 'paused');
        return getDatabaseStats();
      }

      const batchCodes = allCodes.slice(cursor, cursor + SYNC_BATCH_SIZE);
      try {
        const batchRes = await authedFetch('/api/catalog/sync-batch', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({codes: batchCodes}),
          skipUnauthorizedRedirect: true,
        });

        if (!batchRes.ok) {
          await emitProgress(cursor, 'paused');
          return getDatabaseStats();
        }

        const batchData = (await batchRes.json()) as SyncBatchResponse;
        const {updatedCount, addedCount} = await upsertBatchFromSync(db, batchData.items);

        totalUpdated += updatedCount;
        totalAdded += addedCount;
        cursor += batchCodes.length;

        await setMetaEntries(db, [
          [META_SYNC_TARGET_DATE, today],
          [META_SYNC_CURSOR, cursor],
          [META_SYNC_UPDATED_COUNT, totalUpdated],
          [META_SYNC_ADDED_COUNT, totalAdded],
        ]);

        await emitProgress(cursor, cursor < total ? 'running' : 'completed');

        // Brief yield so camera/UI scans stay snappy during background sync
        await new Promise((resolve) => window.setTimeout(resolve, 40));
      } catch {
        await emitProgress(cursor, 'paused');
        return getDatabaseStats();
      }
    }

    const nowIso = new Date().toISOString();
    const summary = `Synced ${total.toLocaleString()} items & barcodes (${totalUpdated.toLocaleString()} updated)`;
    await setMetaEntries(db, [
      [META_LAST_SYNC_DATE, today],
      [META_LAST_SYNC_AT, nowIso],
      [META_LAST_SYNC_SUMMARY, summary],
    ]);

    const finalStats = await getDatabaseStats();
    if (onProgress) {
      onProgress(finalStats);
    }
    return finalStats;
  };

  dailySyncPromise = execute();
  try {
    return await dailySyncPromise;
  } finally {
    dailySyncPromise = null;
  }
}

// --- Upstash Redis App Data & Scan History API Clients ---

export async function fetchScanHistoryFromRedis(): Promise<ScanHistoryEntry[]> {
  if (!authTokenGetter() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return [];
  }
  try {
    const res = await authedFetch('/api/catalog/history', {
      skipUnauthorizedRedirect: true,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {entries?: ScanHistoryEntry[]};
    return Array.isArray(data.entries) ? data.entries : [];
  } catch {
    return [];
  }
}

export async function saveScanHistoryToRedis(
  entry: ScanHistoryEntry,
): Promise<ScanHistoryEntry[] | null> {
  if (!authTokenGetter() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return null;
  }
  try {
    const res = await authedFetch('/api/catalog/history', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(entry),
      skipUnauthorizedRedirect: true,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {entries?: ScanHistoryEntry[]};
    return Array.isArray(data.entries) ? data.entries : null;
  } catch {
    return null;
  }
}

export async function clearScanHistoryInRedis(): Promise<boolean> {
  if (!authTokenGetter() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return false;
  }
  try {
    const res = await authedFetch('/api/catalog/history', {
      method: 'DELETE',
      skipUnauthorizedRedirect: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchCollectionsSummaryFromRedis(): Promise<
  Record<AppCollectionName, number>
> {
  const empty: Record<AppCollectionName, number> = {
    products: 0,
    sales: 0,
    expenses: 0,
    customers: 0,
    staff: 0,
    officers: 0,
  };
  if (!authTokenGetter() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return empty;
  }
  try {
    const res = await authedFetch('/api/data/summary', {skipUnauthorizedRedirect: true});
    if (!res.ok) return empty;
    const data = (await res.json()) as {counts?: Record<AppCollectionName, number>};
    return data.counts ?? empty;
  } catch {
    return empty;
  }
}

export async function fetchCollectionItemsFromRedis(
  collection: AppCollectionName,
): Promise<AppEntityRecord[]> {
  const res = await authedFetch(`/api/data/${encodeURIComponent(collection)}`, {
    skipUnauthorizedRedirect: true,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as {message?: string};
    throw new Error(err.message || `Failed to load ${collection} from Redis.`);
  }
  const data = (await res.json()) as {items?: AppEntityRecord[]};
  return Array.isArray(data.items) ? data.items : [];
}

export async function createCollectionItemInRedis(
  collection: AppCollectionName,
  payload: Partial<AppEntityRecord>,
): Promise<AppEntityRecord> {
  const res = await authedFetch(`/api/data/${encodeURIComponent(collection)}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
    skipUnauthorizedRedirect: true,
  });
  const data = (await res.json().catch(() => ({}))) as {
    item?: AppEntityRecord;
    message?: string;
  };
  if (!res.ok || !data.item) {
    throw new Error(data.message || `Failed to save ${collection} record.`);
  }
  return data.item;
}

export async function updateCollectionItemInRedis(
  collection: AppCollectionName,
  id: string,
  payload: Partial<AppEntityRecord>,
): Promise<AppEntityRecord> {
  const res = await authedFetch(
    `/api/data/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
      skipUnauthorizedRedirect: true,
    },
  );
  const data = (await res.json().catch(() => ({}))) as {
    item?: AppEntityRecord;
    message?: string;
  };
  if (!res.ok || !data.item) {
    throw new Error(data.message || `Failed to update ${collection} record.`);
  }
  return data.item;
}

export async function deleteCollectionItemInRedis(
  collection: AppCollectionName,
  id: string,
): Promise<void> {
  const res = await authedFetch(
    `/api/data/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
      skipUnauthorizedRedirect: true,
    },
  );
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as {message?: string};
    throw new Error(data.message || `Failed to delete ${collection} record.`);
  }
}

// --- Stock Receipts, Pre-Save Drafts & Department Discovery ---

function normalizeBranchKey(branch?: string): string {
  return resolveKnownOrCustomBranch(branch || '').toLowerCase();
}

function filterReceiptsForStoreScope(
  list: StockReceiptRecord[],
  options?: {branchFilter?: string; departmentFilter?: string; userStoreBranch?: string; isAdmin?: boolean},
): StockReceiptRecord[] {
  const isAdmin = Boolean(options?.isAdmin);
  const userBranchKey = normalizeBranchKey(options?.userStoreBranch);
  const requestedBranchKey = normalizeBranchKey(options?.branchFilter);
  const deptKey = normalizeDepartmentLabel(options?.departmentFilter).toLowerCase();

  return list.filter((rec) => {
    const recBranchKey = normalizeBranchKey(rec.storeBranch);
    if (!isAdmin) {
      if (!userBranchKey || recBranchKey !== userBranchKey) return false;
    } else if (requestedBranchKey) {
      if (recBranchKey !== requestedBranchKey) return false;
    }
    if (deptKey) {
      const recDeptKey = normalizeDepartmentLabel(rec.department || 'GENERAL').toLowerCase();
      if (recDeptKey !== deptKey) return false;
    }
    return true;
  });
}

export async function getKnownCatalogDepartments(): Promise<string[]> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_ITEMS, 'readonly');
      const store = tx.objectStore(STORE_ITEMS);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = Array.isArray(req.result) ? (req.result as CatalogItem[]) : [];
        const depts: string[] = [];
        for (const item of items) {
          if (item && typeof item.department === 'string' && item.department.trim()) {
            depts.push(item.department);
          }
        }
        resolve(mergeDepartmentOptions(DEFAULT_STORE_DEPARTMENTS, depts));
      };
      req.onerror = () => resolve([...DEFAULT_STORE_DEPARTMENTS]);
    });
  } catch {
    return [...DEFAULT_STORE_DEPARTMENTS];
  }
}

function getDraftStorageKey(userId: string, storeBranch?: string): string {
  const branchSeg = normalizeBranchKey(storeBranch) || 'unassigned';
  const userSeg = (userId || 'anon').trim().toLowerCase();
  return `demaadi_stock_drafts:${branchSeg}:${userSeg}`;
}

function getSessionDepartmentStorageKey(userId: string, storeBranch?: string): string {
  const branchSeg = normalizeBranchKey(storeBranch) || 'unassigned';
  const userSeg = (userId || 'anon').trim().toLowerCase();
  return `demaadi_receiving_dept:${branchSeg}:${userSeg}`;
}

export function loadStockReceiptDrafts(userId: string, storeBranch?: string): StockReceiptDraft[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(getDraftStorageKey(userId, storeBranch));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StockReceiptDraft[];
    return Array.isArray(parsed)
      ? parsed
          .filter((d) => Boolean(d && d.id && d.itemCode))
          .map((d) => ({
            ...d,
            qty: typeof d.qty === 'number' && Number.isFinite(d.qty) && d.qty > 0 ? d.qty : d.cartons,
          }))
      : [];
  } catch {
    return [];
  }
}

export function saveStockReceiptDrafts(
  userId: string,
  storeBranch: string | undefined,
  drafts: StockReceiptDraft[],
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getDraftStorageKey(userId, storeBranch), JSON.stringify(drafts));
  } catch {
    // Ignore storage quota error
  }
}

export function loadReceivingSessionDepartment(userId: string, storeBranch?: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return normalizeDepartmentLabel(
      window.localStorage.getItem(getSessionDepartmentStorageKey(userId, storeBranch)) || '',
    );
  } catch {
    return '';
  }
}

export function saveReceivingSessionDepartment(
  userId: string,
  storeBranch: string | undefined,
  department: string,
): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = normalizeDepartmentLabel(department);
    const key = getSessionDepartmentStorageKey(userId, storeBranch);
    if (clean) {
      window.localStorage.setItem(key, clean);
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage error
  }
}

export async function syncPendingStockReceipts(): Promise<number> {
  if (!authTokenGetter() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return 0;
  }
  try {
    const db = await openDatabase();
    const pending = ((await getMeta<StockReceiptRecord[]>(db, META_PENDING_RECEIPTS)) ?? []).filter(
      Boolean,
    );
    if (pending.length === 0) {
      return 0;
    }

    const remaining: StockReceiptRecord[] = [];
    let syncedCount = 0;

    for (const item of pending) {
      try {
        const res = await authedFetch('/api/stock-receipts', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            itemCode: item.itemCode,
            itemName: item.itemName,
            barcode: item.barcode,
            department: normalizeDepartmentLabel(item.department) || 'GENERAL',
            storeBranch: item.storeBranch,
            cartons: item.cartons ?? item.quantity,
            quantity: item.quantity,
            receivedDate: item.receivedDate,
            expiryDate: item.expiryDate,
          }),
          skipUnauthorizedRedirect: true,
        });
        if (res.ok) {
          syncedCount += 1;
        } else {
          remaining.push(item);
        }
      } catch {
        remaining.push(item);
      }
    }

    await setMetaEntries(db, [[META_PENDING_RECEIPTS, remaining]]);
    return syncedCount;
  } catch {
    return 0;
  }
}

export async function fetchStockReceipts(
  isOnline: boolean,
  options?:
    | string
    | {
        branchFilter?: string;
        departmentFilter?: string;
        userStoreBranch?: string;
        isAdmin?: boolean;
      },
): Promise<{
  receipts: StockReceiptRecord[];
  branches: string[];
  departments: string[];
  activities: StoreDepartmentActivity[];
  pendingCount: number;
}> {
  const opts = typeof options === 'string' ? {branchFilter: options, isAdmin: true} : options;
  const branchFilter = opts?.branchFilter;
  const departmentFilter = opts?.departmentFilter;

  const db = await openDatabase().catch(() => null);
  const localDepts = await getKnownCatalogDepartments();

  if (isOnline && authTokenGetter()) {
    await syncPendingStockReceipts();
    try {
      const params = new URLSearchParams();
      if (branchFilter) params.set('branch', branchFilter);
      if (departmentFilter) params.set('department', departmentFilter);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await authedFetch(`/api/stock-receipts${qs}`, {skipUnauthorizedRedirect: true});
      if (res.ok) {
        const data = (await res.json()) as {
          receipts?: StockReceiptRecord[];
          branches?: string[];
          departments?: string[];
          activities?: StoreDepartmentActivity[];
        };
        const serverReceipts = Array.isArray(data.receipts) ? data.receipts : [];
        const rawPending = db
          ? ((await getMeta<StockReceiptRecord[]>(db, META_PENDING_RECEIPTS)) ?? [])
          : [];
        const scopedPending = filterReceiptsForStoreScope(rawPending, opts);
        if (db && !branchFilter && !departmentFilter) {
          await setMetaEntries(db, [[META_CACHED_RECEIPTS, serverReceipts]]).catch(() => {});
        }
        return {
          receipts: [...scopedPending, ...serverReceipts],
          branches: Array.isArray(data.branches) ? data.branches : [],
          departments: mergeDepartmentOptions(
            localDepts,
            Array.isArray(data.departments) ? data.departments : [],
          ),
          activities: Array.isArray(data.activities) ? data.activities : [],
          pendingCount: scopedPending.length,
        };
      }
    } catch {
      // Fall through to cached local receipts
    }
  }

  if (!db) {
    return {
      receipts: [],
      branches: [],
      departments: localDepts,
      activities: [],
      pendingCount: 0,
    };
  }
  const [cached, pending] = await Promise.all([
    getMeta<StockReceiptRecord[]>(db, META_CACHED_RECEIPTS),
    getMeta<StockReceiptRecord[]>(db, META_PENDING_RECEIPTS),
  ]);
  const pendingList = filterReceiptsForStoreScope(Array.isArray(pending) ? pending : [], opts);
  const cachedList = filterReceiptsForStoreScope(Array.isArray(cached) ? cached : [], opts);
  const mergedDepts = mergeDepartmentOptions(
    localDepts,
    cachedList.map((r) => r.department || 'GENERAL'),
    pendingList.map((r) => r.department || 'GENERAL'),
  );
  return {
    receipts: [...pendingList, ...cachedList],
    branches: opts?.userStoreBranch ? [opts.userStoreBranch] : [],
    departments: mergedDepts,
    activities: [],
    pendingCount: pendingList.length,
  };
}

export async function saveStockReceipt(
  input: {
    itemCode: string;
    itemName: string;
    barcode?: string;
    department: string;
    cartons: number;
    quantity: number;
    receivedDate: string;
    expiryDate: string;
    storeBranch?: string;
    receivedBy: string;
    receivedByName?: string;
  },
  isOnline: boolean,
): Promise<{receipt: StockReceiptRecord; savedOffline: boolean}> {
  const cleanDepartment = normalizeDepartmentLabel(input.department);
  if (!cleanDepartment) {
    throw new Error('Select a department before saving stock receipts.');
  }

  if (isOnline && authTokenGetter()) {
    let validationError: Error | null = null;
    try {
      const res = await authedFetch('/api/stock-receipts', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          itemCode: input.itemCode,
          itemName: input.itemName,
          barcode: input.barcode,
          department: cleanDepartment,
          storeBranch: input.storeBranch,
          cartons: input.cartons,
          quantity: input.quantity,
          receivedDate: input.receivedDate,
          expiryDate: input.expiryDate,
        }),
        skipUnauthorizedRedirect: true,
      });
      const data = (await res.json().catch(() => ({}))) as {
        receipt?: StockReceiptRecord;
        message?: string;
      };
      if (res.ok && data.receipt) {
        const db = await openDatabase().catch(() => null);
        if (db) {
          const cached = (await getMeta<StockReceiptRecord[]>(db, META_CACHED_RECEIPTS)) ?? [];
          await setMetaEntries(db, [[META_CACHED_RECEIPTS, [data.receipt, ...cached]]]).catch(
            () => {},
          );
        }
        return {receipt: data.receipt, savedOffline: false};
      }
      if (res.status >= 400 && res.status < 500) {
        validationError = new Error(
          data.message || 'Please check the department, cartons, qty, and dates.',
        );
      }
    } catch {
      // Network/server error -> fall through to offline queue
    }
    if (validationError) {
      throw validationError;
    }
  }

  const now = new Date().toISOString();
  const offlineReceipt: StockReceiptRecord = {
    id: `offline-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    itemCode: normalizeCode(input.itemCode),
    itemName: input.itemName.trim() || normalizeCode(input.itemCode),
    barcode: input.barcode ? normalizeCode(input.barcode) : undefined,
    department: cleanDepartment,
    cartons: input.cartons,
    quantity: input.quantity,
    receivedDate: input.receivedDate,
    expiryDate: input.expiryDate,
    storeBranch: resolveKnownOrCustomBranch(input.storeBranch || '') || undefined,
    receivedBy: input.receivedBy,
    receivedByName: input.receivedByName,
    status: 'saved',
    createdAt: now,
    updatedAt: now,
  };

  const db = await openDatabase();
  const pending = ((await getMeta<StockReceiptRecord[]>(db, META_PENDING_RECEIPTS)) ?? []).filter(
    Boolean,
  );
  await setMetaEntries(db, [[META_PENDING_RECEIPTS, [offlineReceipt, ...pending]]]);
  return {receipt: offlineReceipt, savedOffline: true};
}

export interface D1ScanPayload {
  barcode: string;
  itemCode?: string;
  productName: string;
  price?: string | number;
  store?: string;
  department?: string;
  cartons?: number;
  quantity?: number;
  expiryDate?: string;
  receiptDate?: string;
  entryDate?: string;
  userId?: string;
  username?: string;
}

export async function saveScanToD1(
  input: D1ScanPayload,
  isOnline = typeof navigator === 'undefined' ? true : navigator.onLine,
): Promise<{ok: boolean; queuedOffline?: boolean}> {
  const barcode = normalizeCode(input.barcode || input.itemCode || '');
  const productName = (input.productName || input.itemCode || barcode || '').trim();
  if (!barcode || !productName) {
    return {ok: false};
  }

  const payload: D1ScanPayload = {
    barcode,
    itemCode: normalizeCode(input.itemCode || barcode),
    productName,
    price: input.price ?? '',
    store: 'Melcom',
    department: input.department ? normalizeDepartmentLabel(input.department) : undefined,
    cartons: input.cartons,
    quantity: input.quantity,
    expiryDate: (input.expiryDate || '').trim(),
    receiptDate: (input.receiptDate || '').trim(),
    entryDate: (input.entryDate || getTodayDateString()).trim(),
    userId: input.userId,
    username: input.username,
  };

  if (isOnline) {
    try {
      const res = await authedFetch('/api/scans', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
        skipUnauthorizedRedirect: true,
      });
      if (res.ok) {
        return {ok: true, queuedOffline: false};
      }
    } catch {
      // Queue below for reconnect sync
    }
  }

  try {
    const db = await openDatabase();
    const pending = ((await getMeta<D1ScanPayload[]>(db, META_PENDING_D1_SCANS)) ?? []).filter(
      Boolean,
    );
    await setMetaEntries(db, [[META_PENDING_D1_SCANS, [payload, ...pending].slice(0, 500)]]);
    return {ok: false, queuedOffline: true};
  } catch {
    return {ok: false};
  }
}

export async function syncPendingD1Scans(): Promise<number> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return 0;
  }
  try {
    const db = await openDatabase();
    const pending = ((await getMeta<D1ScanPayload[]>(db, META_PENDING_D1_SCANS)) ?? []).filter(
      Boolean,
    );
    if (pending.length === 0) {
      return 0;
    }

    const remaining: D1ScanPayload[] = [];
    let synced = 0;

    for (const item of pending) {
      try {
        const res = await authedFetch('/api/scans', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({...item, store: 'Melcom'}),
          skipUnauthorizedRedirect: true,
        });
        if (res.ok) {
          synced += 1;
        } else {
          remaining.push(item);
        }
      } catch {
        remaining.push(item);
      }
    }

    await setMetaEntries(db, [[META_PENDING_D1_SCANS, remaining]]);
    return synced;
  } catch {
    return 0;
  }
}

// --- Expiry Register Database (Server + IndexedDB Offline Cache) ---

export type ExpiryRegisterPreset =
  | 'all'
  | 'expired'
  | '1day'
  | '7days'
  | '14days'
  | '30days'
  | 'thisMonth';

export type ExpiryRegisterSortBy =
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

export const EXPIRY_SORT_OPTION_LABELS: Record<ExpiryRegisterSortBy, string> = {
  expiryAsc: 'Expiry Date (Earliest First)',
  expiryDesc: 'Expiry Date (Latest First)',
  valueDesc: 'Highest Value (GH₵)',
  valueAsc: 'Lowest Value (GH₵)',
  qtyDesc: 'Highest Balance Qty',
  qtyAsc: 'Lowest Balance Qty',
  nameAsc: 'Item Description (A–Z)',
  nameDesc: 'Item Description (Z–A)',
  zoneAsc: 'Zone (A–Z)',
  storeAsc: 'Store (A–Z)',
  deptAsc: 'Department (A–Z)',
};

export interface ExpiryRegisterFilterParams {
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
  preset?: ExpiryRegisterPreset;
  expiryFrom?: string;
  expiryTo?: string;
  expiryExactDate?: string;
  withinDays?: number | null;
  q?: string;
  sortBy?: ExpiryRegisterSortBy;
  page?: number;
  pageSize?: number;
}

export interface ExpiryRegisterSummaryInfo {
  available: boolean;
  version: string;
  reportDate: string;
  sourceFile: string;
  uploadedAt: string;
  zonesCount: number;
  departmentsCount: number;
  groupsCount: number;
  subGroupsCount: number;
  summary: ExpiryRegisterSummary;
  syncedOffline: boolean;
}

interface StoredExpirySnapshotRecord {
  id: 'active';
  dataset: ExpiryRegisterDataset;
  syncedAt: string;
}

let cachedOfflineExpiryDataset: ExpiryRegisterDataset | null = null;

function addDaysToIsoString(baseIso: string, days: number): string {
  const [yStr, mStr, dStr] = baseIso.split('-');
  const dt = new Date(Number(yStr), Number(mStr) - 1, Number(dStr) + days);
  return getTodayDateString(dt);
}

function getMonthBoundsIso(baseIso: string): {start: string; end: string} {
  const [yStr, mStr] = baseIso.split('-');
  const lastDay = new Date(Number(yStr), Number(mStr), 0).getDate();
  return {
    start: `${yStr}-${mStr}-01`,
    end: `${yStr}-${mStr}-${String(lastDay).padStart(2, '0')}`,
  };
}

function normalizeMultiFilterValues(single?: string, multi?: string[]): string[] {
  const out: string[] = [];
  const push = (v?: string) => {
    const clean = (v ?? '').trim();
    if (clean && !out.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      out.push(clean);
    }
  };
  if (single) push(single);
  if (Array.isArray(multi)) {
    for (const v of multi) push(v);
  }
  return out;
}

function buildLocalIndexBitmap(list: string[], values: string[]): Uint8Array | null {
  if (values.length === 0) return null;
  const targetSet = new Set(values.map((v) => v.toLowerCase()));
  const bitmap = new Uint8Array(list.length);
  for (let i = 0; i < list.length; i += 1) {
    if (targetSet.has(list[i].trim().toLowerCase())) {
      bitmap[i] = 1;
    }
  }
  return bitmap;
}

async function getOfflineExpiryDataset(): Promise<ExpiryRegisterDataset | null> {
  if (cachedOfflineExpiryDataset) {
    return cachedOfflineExpiryDataset;
  }
  try {
    const db = await openDatabase();
    if (!db.objectStoreNames.contains(STORE_EXPIRY)) return null;
    const tx = db.transaction(STORE_EXPIRY, 'readonly');
    const rec = (await idbRequest(
      tx.objectStore(STORE_EXPIRY).get('active'),
    )) as StoredExpirySnapshotRecord | undefined;
    if (rec?.dataset && Array.isArray(rec.dataset.items)) {
      cachedOfflineExpiryDataset = rec.dataset;
      return rec.dataset;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

async function saveOfflineExpiryDataset(dataset: ExpiryRegisterDataset): Promise<void> {
  cachedOfflineExpiryDataset = dataset;
  try {
    const db = await openDatabase();
    if (!db.objectStoreNames.contains(STORE_EXPIRY)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_EXPIRY, 'readwrite');
      tx.objectStore(STORE_EXPIRY).put({
        id: 'active',
        dataset,
        syncedAt: new Date().toISOString(),
      } satisfies StoredExpirySnapshotRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore quota errors
  }
}

function queryLocalExpiryDataset(
  dataset: ExpiryRegisterDataset,
  params: ExpiryRegisterFilterParams,
): ExpiryRegisterQueryResponse & {filtersSummary: string; todayStr: string} {
  const todayStr = getTodayDateString();
  const selectedStores = normalizeMultiFilterValues(params.store, params.stores);
  const selectedZones = normalizeMultiFilterValues(params.zone, params.zones);
  const selectedDepts = normalizeMultiFilterValues(params.department, params.departments);
  const selectedGroups = normalizeMultiFilterValues(params.group, params.groups);
  const selectedSubGroups = normalizeMultiFilterValues(params.subGroup, params.subGroups);

  const zoneStores = dataset.zones.map((z) => deriveStoreFromZone(z));
  const storeSet = new Set(selectedStores.map((s) => s.toLowerCase()));
  const storeBitmap =
    storeSet.size > 0
      ? Uint8Array.from(zoneStores, (s) => (storeSet.has(s.toLowerCase()) ? 1 : 0))
      : null;

  const zoneBitmapFilter = buildLocalIndexBitmap(dataset.zones, selectedZones);
  const deptBitmapFilter = buildLocalIndexBitmap(dataset.departments, selectedDepts);
  const groupBitmapFilter = buildLocalIndexBitmap(dataset.groups, selectedGroups);
  const subGroupBitmapFilter = buildLocalIndexBitmap(dataset.subGroups, selectedSubGroups);

  const preset = params.preset || 'all';
  let minExpiry = params.expiryFrom || '';
  let maxExpiry = params.expiryTo || '';
  const exactExpiry = params.expiryExactDate || '';
  const withinDays =
    typeof params.withinDays === 'number' && Number.isFinite(params.withinDays) && params.withinDays >= 0
      ? Math.floor(params.withinDays)
      : null;

  let onlyExpired = false;
  if (preset === 'expired') {
    onlyExpired = true;
  } else if (preset === '1day') {
    minExpiry = minExpiry && minExpiry > todayStr ? minExpiry : todayStr;
    const b = addDaysToIsoString(todayStr, 1);
    maxExpiry = maxExpiry && maxExpiry < b ? maxExpiry : b;
  } else if (preset === '7days') {
    minExpiry = minExpiry && minExpiry > todayStr ? minExpiry : todayStr;
    const b = addDaysToIsoString(todayStr, 7);
    maxExpiry = maxExpiry && maxExpiry < b ? maxExpiry : b;
  } else if (preset === '14days') {
    minExpiry = minExpiry && minExpiry > todayStr ? minExpiry : todayStr;
    const b = addDaysToIsoString(todayStr, 14);
    maxExpiry = maxExpiry && maxExpiry < b ? maxExpiry : b;
  } else if (preset === '30days') {
    minExpiry = minExpiry && minExpiry > todayStr ? minExpiry : todayStr;
    const b = addDaysToIsoString(todayStr, 30);
    maxExpiry = maxExpiry && maxExpiry < b ? maxExpiry : b;
  } else if (preset === 'thisMonth') {
    const {start, end} = getMonthBoundsIso(todayStr);
    minExpiry = minExpiry && minExpiry > start ? minExpiry : start;
    maxExpiry = maxExpiry && maxExpiry < end ? maxExpiry : end;
  }

  if (withinDays !== null) {
    minExpiry = minExpiry && minExpiry > todayStr ? minExpiry : todayStr;
    const b = addDaysToIsoString(todayStr, withinDays);
    maxExpiry = maxExpiry && maxExpiry < b ? maxExpiry : b;
  }

  const plus7Str = addDaysToIsoString(todayStr, 7);
  const plus14Str = addDaysToIsoString(todayStr, 14);
  const plus30Str = addDaysToIsoString(todayStr, 30);
  const rawSearch = (params.q ?? '').trim().toUpperCase();
  const hasSearch = rawSearch.length > 0;

  const zoneBitmap = new Uint8Array(dataset.zones.length);
  const deptBitmap = new Uint8Array(dataset.departments.length);
  const groupBitmap = new Uint8Array(dataset.groups.length);
  const subGroupBitmap = new Uint8Array(dataset.subGroups.length);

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

    if (storeBitmap && storeBitmap[zIdx] === 0) continue;
    zoneBitmap[zIdx] = 1;
    if (zoneBitmapFilter && zoneBitmapFilter[zIdx] === 0) continue;
    deptBitmap[dIdx] = 1;
    if (deptBitmapFilter && deptBitmapFilter[dIdx] === 0) continue;
    groupBitmap[gIdx] = 1;
    if (groupBitmapFilter && groupBitmapFilter[gIdx] === 0) continue;
    subGroupBitmap[sgIdx] = 1;
    if (subGroupBitmapFilter && subGroupBitmapFilter[sgIdx] === 0) continue;

    const expDate = t[6];
    if (onlyExpired && expDate >= todayStr) continue;
    if (exactExpiry && expDate !== exactExpiry) continue;
    if (minExpiry && expDate < minExpiry) continue;
    if (maxExpiry && expDate > maxExpiry) continue;

    if (hasSearch) {
      const hit =
        t[4].toUpperCase().includes(rawSearch) ||
        t[5].toUpperCase().includes(rawSearch) ||
        (dataset.zones[zIdx]?.toUpperCase().includes(rawSearch) ?? false) ||
        (zoneStores[zIdx]?.toUpperCase().includes(rawSearch) ?? false) ||
        (dataset.subGroups[sgIdx]?.toUpperCase().includes(rawSearch) ?? false);
      if (!hit) continue;
    }

    matchedIndices.push(i);
    totalQty += t[7];
    totalValue += t[9];
    if (expDate < todayStr) {
      expiredCount += 1;
      expiredValue += t[9];
    } else {
      if (expDate <= plus7Str) expiring7DaysCount += 1;
      if (expDate <= plus14Str) expiring14DaysCount += 1;
      if (expDate <= plus30Str) {
        expiring30DaysCount += 1;
        expiring30DaysValue += t[9];
      }
    }
  }

  const sortBy = params.sortBy || 'expiryAsc';
  if (sortBy === 'expiryAsc') {
    matchedIndices.sort(
      (ia, ib) => tuples[ia][6].localeCompare(tuples[ib][6]) || tuples[ib][9] - tuples[ia][9],
    );
  } else if (sortBy === 'expiryDesc') {
    matchedIndices.sort(
      (ia, ib) => tuples[ib][6].localeCompare(tuples[ia][6]) || tuples[ib][9] - tuples[ia][9],
    );
  } else if (sortBy === 'valueDesc') {
    matchedIndices.sort((ia, ib) => tuples[ib][9] - tuples[ia][9]);
  } else if (sortBy === 'valueAsc') {
    matchedIndices.sort((ia, ib) => tuples[ia][9] - tuples[ib][9]);
  } else if (sortBy === 'qtyDesc') {
    matchedIndices.sort((ia, ib) => tuples[ib][7] - tuples[ia][7]);
  } else if (sortBy === 'qtyAsc') {
    matchedIndices.sort((ia, ib) => tuples[ia][7] - tuples[ib][7]);
  } else if (sortBy === 'nameAsc') {
    matchedIndices.sort((ia, ib) => tuples[ia][4].localeCompare(tuples[ib][4]));
  } else if (sortBy === 'nameDesc') {
    matchedIndices.sort((ia, ib) => tuples[ib][4].localeCompare(tuples[ia][4]));
  } else if (sortBy === 'zoneAsc') {
    matchedIndices.sort(
      (ia, ib) =>
        (dataset.zones[tuples[ia][0]] ?? '').localeCompare(dataset.zones[tuples[ib][0]] ?? '') ||
        tuples[ia][6].localeCompare(tuples[ib][6]),
    );
  } else if (sortBy === 'storeAsc') {
    matchedIndices.sort(
      (ia, ib) =>
        (zoneStores[tuples[ia][0]] ?? '').localeCompare(zoneStores[tuples[ib][0]] ?? '') ||
        tuples[ia][6].localeCompare(tuples[ib][6]),
    );
  } else if (sortBy === 'deptAsc') {
    matchedIndices.sort(
      (ia, ib) =>
        (dataset.departments[tuples[ia][1]] ?? '').localeCompare(
          dataset.departments[tuples[ib][1]] ?? '',
        ) || tuples[ia][6].localeCompare(tuples[ib][6]),
    );
  }

  const pageSize = Math.max(10, Math.min(200, Number(params.pageSize) || 50));
  const totalPages = Math.max(1, Math.ceil(matchedIndices.length / pageSize));
  const page = Math.min(Math.max(1, Math.floor(Number(params.page) || 1)), totalPages);
  const start = (page - 1) * pageSize;

  const records: ExpiryRegisterRecord[] = matchedIndices.slice(start, start + pageSize).map((idx) => {
    const t = tuples[idx];
    const zoneName = dataset.zones[t[0]] ?? 'UNSPECIFIED';
    return {
      id: `exp-${idx}`,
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
  });

  const collect = (arr: string[], bitmap?: Uint8Array) =>
    arr
      .filter((label, idx) => label !== 'UNSPECIFIED' && (!bitmap || bitmap[idx] === 1))
      .sort((a, b) => a.localeCompare(b));

  const storesSet = new Set<string>();
  for (let i = 0; i < zoneStores.length; i += 1) {
    if (zoneStores[i] && zoneStores[i] !== 'Unspecified') {
      storesSet.add(zoneStores[i]);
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
    ok: true,
    version: dataset.version,
    reportDate: dataset.reportDate,
    sourceFile: dataset.sourceFile,
    uploadedAt: dataset.uploadedAt,
    page,
    pageSize,
    totalPages,
    records,
    todayStr,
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
      stores: Array.from(storesSet).sort((a, b) => a.localeCompare(b)),
      zones: collect(dataset.zones, zoneBitmap),
      departments: collect(dataset.departments, deptBitmap),
      groups: collect(dataset.groups, groupBitmap),
      subGroups: collect(dataset.subGroups, subGroupBitmap),
    },
  };
}

function buildExpirySearchParams(params: ExpiryRegisterFilterParams): URLSearchParams {
  const qs = new URLSearchParams();
  for (const s of normalizeMultiFilterValues(params.store, params.stores)) {
    qs.append('stores', s);
  }
  for (const z of normalizeMultiFilterValues(params.zone, params.zones)) {
    qs.append('zones', z);
  }
  for (const d of normalizeMultiFilterValues(params.department, params.departments)) {
    qs.append('departments', d);
  }
  for (const g of normalizeMultiFilterValues(params.group, params.groups)) {
    qs.append('groups', g);
  }
  for (const sg of normalizeMultiFilterValues(params.subGroup, params.subGroups)) {
    qs.append('subGroups', sg);
  }
  if (params.preset && params.preset !== 'all') qs.set('preset', params.preset);
  if (params.expiryFrom) qs.set('expiryFrom', params.expiryFrom);
  if (params.expiryTo) qs.set('expiryTo', params.expiryTo);
  if (params.expiryExactDate) qs.set('expiryExactDate', params.expiryExactDate);
  if (typeof params.withinDays === 'number' && Number.isFinite(params.withinDays)) {
    qs.set('withinDays', String(params.withinDays));
  }
  if (params.q) qs.set('q', params.q);
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  return qs;
}

export async function syncExpiryRegisterSnapshot(): Promise<{
  ok: boolean;
  count: number;
  version: string;
}> {
  if (!authTokenGetter() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return {ok: false, count: 0, version: ''};
  }
  try {
    const res = await authedFetch('/api/expiry-register/snapshot', {
      skipUnauthorizedRedirect: true,
    });
    if (!res.ok) return {ok: false, count: 0, version: ''};
    const dataset = (await res.json()) as ExpiryRegisterDataset;
    if (!dataset || !Array.isArray(dataset.items)) {
      return {ok: false, count: 0, version: ''};
    }
    await saveOfflineExpiryDataset(dataset);
    return {ok: true, count: dataset.count, version: dataset.version};
  } catch {
    return {ok: false, count: 0, version: ''};
  }
}

export async function fetchExpiryRegisterSummary(
  isOnline: boolean,
): Promise<ExpiryRegisterSummaryInfo | null> {
  const offlineDs = await getOfflineExpiryDataset().catch(() => null);
  if (isOnline && authTokenGetter()) {
    try {
      const res = await authedFetch('/api/expiry-register/summary', {
        skipUnauthorizedRedirect: true,
      });
      if (res.ok) {
        const data = (await res.json()) as Omit<ExpiryRegisterSummaryInfo, 'syncedOffline'>;
        return {
          ...data,
          syncedOffline: Boolean(offlineDs && offlineDs.version === data.version),
        };
      }
    } catch {
      // Fall through to offline summary
    }
  }

  if (offlineDs) {
    const queried = queryLocalExpiryDataset(offlineDs, {page: 1, pageSize: 10});
    return {
      available: true,
      version: offlineDs.version,
      reportDate: offlineDs.reportDate,
      sourceFile: offlineDs.sourceFile,
      uploadedAt: offlineDs.uploadedAt,
      zonesCount: queried.facets.zones.length,
      departmentsCount: queried.facets.departments.length,
      groupsCount: queried.facets.groups.length,
      subGroupsCount: queried.facets.subGroups.length,
      summary: queried.summary,
      syncedOffline: true,
    };
  }
  return null;
}

export async function fetchExpiryRegisterQuery(
  params: ExpiryRegisterFilterParams,
  isOnline: boolean,
): Promise<ExpiryRegisterQueryResponse> {
  if (isOnline && authTokenGetter()) {
    try {
      const qs = buildExpirySearchParams(params).toString();
      const res = await authedFetch(`/api/expiry-register${qs ? `?${qs}` : ''}`, {
        skipUnauthorizedRedirect: true,
      });
      if (res.ok) {
        return (await res.json()) as ExpiryRegisterQueryResponse;
      }
    } catch {
      // Fall through to offline query
    }
  }

  const offlineDs = await getOfflineExpiryDataset();
  if (offlineDs) {
    return queryLocalExpiryDataset(offlineDs, params);
  }

  return {
    ok: true,
    version: 'empty',
    reportDate: '',
    sourceFile: '',
    uploadedAt: '',
    page: 1,
    pageSize: params.pageSize || 50,
    totalPages: 1,
    records: [],
    summary: {
      totalRecords: 0,
      matchingRecords: 0,
      totalQty: 0,
      totalValue: 0,
      expiredCount: 0,
      expiredValue: 0,
      expiring7DaysCount: 0,
      expiring14DaysCount: 0,
      expiring30DaysCount: 0,
      expiring30DaysValue: 0,
    },
    facets: {stores: [], zones: [], departments: [], groups: [], subGroups: []},
  };
}

export async function uploadExpiryRegisterCsv(
  fileName: string,
  csvContent: string,
): Promise<ExpiryUploadResponse> {
  const res = await authedFetch('/api/expiry-register/upload', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({fileName, csvContent}),
    skipUnauthorizedRedirect: true,
  });
  const data = (await res.json().catch(() => ({}))) as Partial<ExpiryUploadResponse> & {
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'Failed to upload Item Expiry Register CSV.');
  }
  void syncExpiryRegisterSnapshot();
  return data as ExpiryUploadResponse;
}

export async function reimportBundledExpiryRegister(): Promise<ExpiryUploadResponse> {
  const res = await authedFetch('/api/expiry-register/reimport-bundled', {
    method: 'POST',
    skipUnauthorizedRedirect: true,
  });
  const data = (await res.json().catch(() => ({}))) as Partial<ExpiryUploadResponse> & {
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'Failed to re-import bundled EXPIRY CSV.');
  }
  void syncExpiryRegisterSnapshot();
  return data as ExpiryUploadResponse;
}

export async function downloadExpiryRegisterFile(
  params: ExpiryRegisterFilterParams,
  format: ReportExportFormat,
  isOnline: boolean,
): Promise<void> {
  const ext = format === 'xlsx' ? 'xlsx' : format === 'pdf' ? 'pdf' : 'csv';
  let filename = `expiry-register-${getTodayDateString()}.${ext}`;

  if (isOnline && authTokenGetter()) {
    try {
      const qs = buildExpirySearchParams(params);
      qs.set('format', format);
      const res = await authedFetch(`/api/expiry-register/export?${qs.toString()}`, {
        skipUnauthorizedRedirect: true,
      });
      if (res.ok) {
        const disp = res.headers.get('content-disposition') || '';
        const fnMatch = disp.match(/filename="([^"]+)"/);
        if (fnMatch?.[1]) filename = fnMatch[1];
        const blob = await res.blob();
        triggerBlobDownload(blob, filename);
        return;
      }
    } catch {
      // Fallback to offline export below
    }
  }

  const offlineDs = await getOfflineExpiryDataset();
  if (!offlineDs) return;

  const allMatched = queryLocalExpiryDataset(offlineDs, {
    ...params,
    page: 1,
    pageSize: Math.max(100, offlineDs.count),
  });
  const sortKey = params.sortBy || 'expiryAsc';
  await exportExpiryRegisterOffline(format, {
    records: allMatched.records,
    summary: allMatched.summary,
    reportDate: offlineDs.reportDate,
    todayStr: allMatched.todayStr,
    filtersSummary: allMatched.filtersSummary,
    sortLabel: EXPIRY_SORT_OPTION_LABELS[sortKey] || EXPIRY_SORT_OPTION_LABELS.expiryAsc,
  });
}

export async function downloadExpiryRegisterCsv(
  params: ExpiryRegisterFilterParams,
  isOnline: boolean,
): Promise<void> {
  return downloadExpiryRegisterFile(params, 'csv', isOnline);
}

// --- Daily Database vs item.melcom.com Price & Promo Comparison Engine ---

async function syncPriceComparisonRecordsToServer(
  records: PriceComparisonRecord[],
): Promise<void> {
  if (records.length === 0 || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return;
  }
  const chunkSize = 100;
  for (let i = 0; i < records.length; i += chunkSize) {
    const slice = records.slice(i, i + chunkSize);
    await authedFetch('/api/catalog/price-comparisons', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({records: slice}),
      skipUnauthorizedRedirect: true,
    }).catch(() => {});
  }
}

export async function listPriceComparisonRecords(
  reportDate?: string,
  options?: {syncFromServer?: boolean},
): Promise<PriceComparisonRecord[]> {
  await ensureCatalogSeeded().catch(() => {});
  const db = await openDatabase();
  if (!db.objectStoreNames.contains(STORE_PRICE_COMPARISONS)) {
    return [];
  }

  if (options?.syncFromServer && (typeof navigator === 'undefined' || navigator.onLine)) {
    try {
      const qs = reportDate ? `?date=${encodeURIComponent(reportDate)}` : '';
      const res = await authedFetch(`/api/catalog/price-comparisons${qs}`, {
        skipUnauthorizedRedirect: true,
      });
      if (res.ok) {
        const data = (await res.json()) as {records?: PriceComparisonRecord[]};
        if (Array.isArray(data.records) && data.records.length > 0) {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(STORE_PRICE_COMPARISONS, 'readwrite');
            const store = tx.objectStore(STORE_PRICE_COMPARISONS);
            for (const rec of data.records!) {
              if (rec?.id && rec?.reportDate && rec?.itemCode) {
                store.put(rec);
              }
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          }).catch(() => {});
        }
      }
    } catch {
      // Ignore network error; serve from local IndexedDB
    }
  }

  const tx = db.transaction(STORE_PRICE_COMPARISONS, 'readonly');
  const store = tx.objectStore(STORE_PRICE_COMPARISONS);
  let records: PriceComparisonRecord[];
  if (reportDate && store.indexNames.contains('reportDate')) {
    records = (await idbRequest(
      store.index('reportDate').getAll(reportDate),
    )) as PriceComparisonRecord[];
  } else {
    records = (await idbRequest(store.getAll())) as PriceComparisonRecord[];
    if (reportDate) {
      records = records.filter((r) => r.reportDate === reportDate);
    }
  }
  return records.sort((a, b) => b.checkedAt.localeCompare(a.checkedAt));
}

export async function getPriceComparisonDates(): Promise<string[]> {
  await ensureCatalogSeeded().catch(() => {});
  const db = await openDatabase();
  if (!db.objectStoreNames.contains(STORE_PRICE_COMPARISONS)) {
    return [];
  }
  const tx = db.transaction(STORE_PRICE_COMPARISONS, 'readonly');
  const all = (await idbRequest(
    tx.objectStore(STORE_PRICE_COMPARISONS).getAll(),
  )) as PriceComparisonRecord[];
  const dates = new Set<string>();
  for (const r of all) {
    if (r.reportDate) dates.add(r.reportDate);
  }
  return Array.from(dates).sort((a, b) => b.localeCompare(a));
}

function summarizeComparisonRecords(
  reportDate: string,
  records: PriceComparisonRecord[],
  metaSummary?: Partial<PriceComparisonRunSummary> | null,
): PriceComparisonRunSummary {
  let priceChangeCount = 0;
  let promoChangeCount = 0;
  let newPromoCount = 0;
  let endedPromoCount = 0;
  let latestCheckedAt: string | null = null;

  for (const r of records) {
    if (r.hasPriceChange) priceChangeCount += 1;
    if (r.hasPromoChange) promoChangeCount += 1;
    if (r.isNewPromo) newPromoCount += 1;
    if (r.isEndedPromo) endedPromoCount += 1;
    if (!latestCheckedAt || r.checkedAt > latestCheckedAt) {
      latestCheckedAt = r.checkedAt;
    }
  }

  const sameDateMeta = metaSummary && metaSummary.reportDate === reportDate ? metaSummary : null;
  return {
    reportDate,
    comparedCount: sameDateMeta?.comparedCount ?? records.length,
    totalTargetCount: sameDateMeta?.totalTargetCount ?? records.length,
    notFoundCount: sameDateMeta?.notFoundCount ?? 0,
    errorCount: sameDateMeta?.errorCount ?? 0,
    priceChangeCount,
    promoChangeCount,
    newPromoCount,
    endedPromoCount,
    lastRunAt: sameDateMeta?.lastRunAt ?? latestCheckedAt,
    status: sameDateMeta?.status ?? 'idle',
  };
}

export async function getPriceComparisonRunSummary(
  reportDate = getTodayDateString(),
): Promise<PriceComparisonRunSummary> {
  await ensureCatalogSeeded().catch(() => {});
  const db = await openDatabase();
  const [records, savedMeta] = await Promise.all([
    listPriceComparisonRecords(reportDate),
    getMeta<PriceComparisonRunSummary>(db, META_LAST_PRICE_COMPARE_SUMMARY).catch(() => null),
  ]);
  return summarizeComparisonRecords(reportDate, records, savedMeta);
}

export type PriceComparisonScope = 'priority' | 'department' | 'all';

export async function runDailyPriceComparison(options?: {
  scope?: PriceComparisonScope;
  departments?: string[];
  batchSize?: number;
  onProgress?: (summary: PriceComparisonRunSummary) => void;
  signal?: AbortSignal;
}): Promise<PriceComparisonRunSummary> {
  await ensureCatalogSeeded();
  const db = await openDatabase();
  const today = getTodayDateString();
  const scope: PriceComparisonScope = options?.scope ?? 'priority';
  const batchSize = Math.max(10, Math.min(45, options?.batchSize ?? COMPARE_BATCH_SIZE));

  const readTx = db.transaction(STORE_ITEMS, 'readonly');
  const allItems = (await idbRequest(readTx.objectStore(STORE_ITEMS).getAll())) as StoredItemRecord[];

  const deptSet = new Set(
    (options?.departments ?? [])
      .map((d) => normalizeDepartmentLabel(d).toLowerCase())
      .filter(Boolean),
  );

  let targetItems: StoredItemRecord[] = [];
  if (scope === 'department' && deptSet.size > 0) {
    targetItems = allItems.filter((item) =>
      deptSet.has(normalizeDepartmentLabel(item.department || 'GENERAL').toLowerCase()),
    );
  } else if (scope === 'all') {
    targetItems = allItems;
  } else {
    const cachedReceipts =
      ((await getMeta<StockReceiptRecord[]>(db, META_CACHED_RECEIPTS).catch(() => null)) ?? []);
    const pendingReceipts =
      ((await getMeta<StockReceiptRecord[]>(db, META_PENDING_RECEIPTS).catch(() => null)) ?? []);
    const receiptCodes = new Set<string>();
    for (const r of [...cachedReceipts, ...pendingReceipts]) {
      if (r.itemCode) receiptCodes.add(normalizeCode(r.itemCode));
    }
    const priority = allItems.filter(
      (item) =>
        item.origin === 'live' ||
        (Array.isArray(item.barcodes) && item.barcodes.length > 0) ||
        receiptCodes.has(item.itemCode),
    );
    if (priority.length < 200) {
      const seen = new Set(priority.map((i) => i.itemCode));
      for (const item of allItems) {
        if (seen.has(item.itemCode)) continue;
        if (parseNumericPrice(item.sellingPrice) > 0) {
          priority.push(item);
          seen.add(item.itemCode);
        }
        if (priority.length >= 240) break;
      }
    }
    targetItems = priority;
  }

  const targetCodes = targetItems.map((i) => i.itemCode).filter(Boolean);
  let comparedCount = 0;
  let notFoundCount = 0;
  let errorCount = 0;

  const buildSummary = async (
    status: PriceComparisonRunSummary['status'],
  ): Promise<PriceComparisonRunSummary> => {
    const records = await listPriceComparisonRecords(today);
    const summary = summarizeComparisonRecords(today, records, {
      reportDate: today,
      comparedCount,
      totalTargetCount: targetCodes.length,
      notFoundCount,
      errorCount,
      lastRunAt: new Date().toISOString(),
      status,
    });
    await setMetaEntries(db, [[META_LAST_PRICE_COMPARE_SUMMARY, summary]]).catch(() => {});
    return summary;
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const offlineSummary = await buildSummary('paused');
    options?.onProgress?.(offlineSummary);
    return offlineSummary;
  }

  options?.onProgress?.(await buildSummary('running'));

  for (let cursor = 0; cursor < targetCodes.length; cursor += batchSize) {
    if (options?.signal?.aborted || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      const paused = await buildSummary('paused');
      options?.onProgress?.(paused);
      return paused;
    }

    const slice = targetCodes.slice(cursor, cursor + batchSize);
    try {
      const res = await authedFetch('/api/catalog/sync-batch', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({codes: slice}),
        skipUnauthorizedRedirect: true,
        signal: options?.signal,
      });

      if (!res.ok) {
        errorCount += slice.length;
        comparedCount += slice.length;
        const paused = await buildSummary('paused');
        options?.onProgress?.(paused);
        return paused;
      }

      const batchData = (await res.json()) as SyncBatchResponse;
      const {comparisonRecords} = await upsertBatchFromSync(db, batchData.items || []);
      if (comparisonRecords.length > 0) {
        void syncPriceComparisonRecordsToServer(comparisonRecords);
      }

      comparedCount += slice.length;
      notFoundCount += Array.isArray(batchData.notFoundCodes) ? batchData.notFoundCodes.length : 0;
      errorCount += Array.isArray(batchData.errorCodes) ? batchData.errorCodes.length : 0;

      const currentSummary = await buildSummary(
        comparedCount < targetCodes.length ? 'running' : 'completed',
      );
      options?.onProgress?.(currentSummary);

      await new Promise((resolve) => window.setTimeout(resolve, 30));
    } catch {
      const paused = await buildSummary('paused');
      options?.onProgress?.(paused);
      return paused;
    }
  }

  const finalSummary = await buildSummary('completed');
  options?.onProgress?.(finalSummary);
  return finalSummary;
}


