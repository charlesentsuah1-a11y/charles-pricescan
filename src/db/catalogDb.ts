import {
  DEMAADI_CSV_DEPARTMENTS,
  getDepartmentForArea,
} from '../constants/csvDepartments.ts';
import {
  DEFAULT_STORE_DEPARTMENTS,
  mergeDepartmentOptions,
  normalizeDepartmentLabel,
} from '../constants/departments.ts';
import {resolveKnownOrCustomBranch} from '../constants/storeBranches.ts';
import {reportSourceDbStatus} from '../hooks/useOnlineStatus.ts';
import type {
  AdRecord,
  AdsAdminResponse,
  AdsPublicResponse,
  AppCollectionName,
  AppEntityRecord,
  AppUsageStats,
  AppVersionManifest,
  AuthUser,
  BarcodeSyncResponse,
  CatalogItem,
  CatalogSeedPayload,
  DailySyncStatusResponse,
  DatabaseStats,
  DatabaseSyncProgress,
  ExpiryRegisterDataset,
  ExpiryRegisterQueryResponse,
  ExpiryRegisterRecord,
  ExpiryRegisterSummary,
  ExpiryUploadResponse,
  LookupResponse,
  PriceComparisonCategory,
  PriceComparisonRecord,
  PriceComparisonRunSummary,
  PriceHistoryRecord,
  PromoHistoryRecord,
  ScanHistoryEntry,
  ShopReportsResponse,
  StockReceiptDraft,
  StockReceiptRecord,
  StoreDepartmentActivity,
  SyncAttentionItem,
  SyncBatchResponse,
  SyncStatusResponse,
} from '../types/catalog.ts';
import {apiUrl} from '../utils/apiUrl.ts';
import {
  compactExpiryDataset,
  type CompactExpiryRegisterDataset,
  hydrateCatalogSeedPayload,
  hydrateExpiryDataset,
} from '../utils/datasetCodec.ts';
import {deriveStoreFromZone} from '../utils/expiryStoreMapping.ts';
import {
  addCatalogCodeEntry,
  type CatalogCodeNameIndex,
  createCatalogCodeNameIndex,
  lookupItemCodeByName,
  normalizeItemCodeNumber,
} from '../utils/itemCode.ts';
import {
  computeExactPercent,
  computePromoLifecycleStatus,
  evaluatePromoHistoryRetention,
  getMonitorDateString,
} from '../utils/pricePromoMonitor.ts';
import {
  exportExpiryRegisterOffline,
  type ReportExportFormat,
} from '../utils/reportExporters.ts';
import {type SaveReportResult, saveReportBlob} from '../utils/reportSaveLocation.ts';
import {
  consolidateExpiryRegisterRecords,
  sortExpiryRegisterRecords,
} from '../utils/reportStandards.ts';

const DB_NAME = 'demaadi_catalog_db';
const DB_VERSION = 6;
const STORE_ITEMS = 'items';
const STORE_ALIASES = 'aliases';
const STORE_META = 'meta';
const STORE_EXPIRY = 'expiry_records';
const STORE_PRICE_COMPARISONS = 'price_comparisons';
const STORE_PRICE_HISTORY = 'price_history';
const STORE_PROMO_HISTORY = 'promo_history';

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
let tokenRefreshedHandler: ((token: string, user?: AuthUser) => void) | null = null;
let inMemoryDeviceId: string | null = null;

const PERSISTED_AUTH_TOKEN_FALLBACK_KEY = 'demaadi_auth_token_v1';

function readFallbackAuthToken(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(PERSISTED_AUTH_TOKEN_FALLBACK_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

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
  onTokenRefreshed?: (token: string, user?: AuthUser) => void;
}): void {
  authTokenGetter = options.getToken;
  unauthorizedHandler = options.onUnauthorized ?? null;
  tokenRefreshedHandler = options.onTokenRefreshed ?? null;
}

interface AuthedFetchOptions extends RequestInit {
  skipUnauthorizedRedirect?: boolean;
}

async function authedFetch(input: string, init: AuthedFetchOptions = {}): Promise<Response> {
  const {skipUnauthorizedRedirect = false, ...fetchInit} = init;
  const tokenUsed = authTokenGetter() || readFallbackAuthToken();
  const isCatalogFootprintFree =
    input.includes('/api/catalog/lookup') ||
    input.includes('/api/catalog/daily-sync') ||
    input.includes('/api/catalog/sync-') ||
    input.includes('/api/catalog/data');
  const headers = new Headers(fetchInit.headers);
  if (tokenUsed) {
    headers.set('Authorization', `Bearer ${tokenUsed}`);
  }
  if (!isCatalogFootprintFree) {
    headers.set('X-Device-Id', getOrCreateClientDeviceId());
  }

  const response = await fetch(apiUrl(input), {
    credentials: 'include',
    ...fetchInit,
    headers,
  });

  if (response.status === 401) {
    try {
      const refreshHeaders = new Headers();
      if (!isCatalogFootprintFree) {
        refreshHeaders.set('X-Device-Id', getOrCreateClientDeviceId());
      }
      if (tokenUsed) {
        refreshHeaders.set('Authorization', `Bearer ${tokenUsed}`);
      }
      const sessionRes = await fetch(apiUrl('/api/auth/session'), {
        method: 'GET',
        credentials: 'include',
        headers: refreshHeaders,
      });
      if (sessionRes.ok) {
        const sessionBody = (await sessionRes.json().catch(() => ({}))) as {
          token?: string;
          user?: AuthUser;
        };
        if (sessionBody.token) {
          tokenRefreshedHandler?.(sessionBody.token, sessionBody.user);
          const retryHeaders = new Headers(fetchInit.headers);
          retryHeaders.set('Authorization', `Bearer ${sessionBody.token}`);
          if (!isCatalogFootprintFree) {
            retryHeaders.set('X-Device-Id', getOrCreateClientDeviceId());
          }
          return fetch(apiUrl(input), {
            credentials: 'include',
            ...fetchInit,
            headers: retryHeaders,
          });
        }
      }
      if (!skipUnauthorizedRedirect && tokenUsed && unauthorizedHandler) {
        unauthorizedHandler();
      }
    } catch {
      // Network error during verification
    }
    return response;
  }

  if (
    !skipUnauthorizedRedirect &&
    tokenUsed &&
    response.status === 403 &&
    unauthorizedHandler
  ) {
    if ((authTokenGetter() || readFallbackAuthToken()) !== tokenUsed) {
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
      if (!db.objectStoreNames.contains(STORE_PRICE_HISTORY)) {
        const phStore = db.createObjectStore(STORE_PRICE_HISTORY, {keyPath: 'id'});
        phStore.createIndex('dateRecorded', 'dateRecorded', {unique: false});
        phStore.createIndex('itemCode', 'itemCode', {unique: false});
      } else if (tx) {
        const phStore = tx.objectStore(STORE_PRICE_HISTORY);
        if (!phStore.indexNames.contains('dateRecorded')) {
          phStore.createIndex('dateRecorded', 'dateRecorded', {unique: false});
        }
        if (!phStore.indexNames.contains('itemCode')) {
          phStore.createIndex('itemCode', 'itemCode', {unique: false});
        }
      }
      if (!db.objectStoreNames.contains(STORE_PROMO_HISTORY)) {
        const prStore = db.createObjectStore(STORE_PROMO_HISTORY, {keyPath: 'id'});
        prStore.createIndex('dateRecorded', 'dateRecorded', {unique: false});
        prStore.createIndex('itemCode', 'itemCode', {unique: false});
      } else if (tx) {
        const prStore = tx.objectStore(STORE_PROMO_HISTORY);
        if (!prStore.indexNames.contains('dateRecorded')) {
          prStore.createIndex('dateRecorded', 'dateRecorded', {unique: false});
        }
        if (!prStore.indexNames.contains('itemCode')) {
          prStore.createIndex('itemCode', 'itemCode', {unique: false});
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

function makeSyncRef(reportDate: string): string {
  return `SYNC-${reportDate.replace(/-/g, '')}-${Date.now().toString(36).toUpperCase()}`;
}

function evaluatePriceComparison(
  reportDate: string,
  baselineSelling: number,
  baselinePromo: number,
  existingItemPresent: boolean,
  liveItem: CatalogItem,
  checkedAt: string,
  syncRef?: string,
): PriceComparisonRecord | null {
  // Dynamic baseline: ALWAYS compare against the LATEST verified database baseline
  const dbSelling = baselineSelling;
  const dbPromo = baselinePromo;
  const liveSelling = parseNumericPrice(liveItem.sellingPrice);
  const rawLivePromo = parseNumericPrice(liveItem.promoPrice);
  const livePromoEnd = (liveItem.promoEndDate || '').trim();
  const isExpiredByDate = Boolean(livePromoEnd && livePromoEnd < reportDate);
  const livePromo = rawLivePromo > 0 && !isExpiredByDate ? rawLivePromo : 0;

  const hasPriceChange =
    existingItemPresent &&
    dbSelling > 0 &&
    liveSelling > 0 &&
    Math.abs(liveSelling - dbSelling) >= 0.005;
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

  const priceDiff = hasPriceChange ? Math.round((liveSelling - dbSelling) * 100) / 100 : 0;
  const priceDiffPct =
    hasPriceChange && dbSelling > 0
      ? Math.round(((liveSelling - dbSelling) / dbSelling) * 10000) / 100
      : null;
  const promoDiff = hasPromoChange ? Math.round((livePromo - dbPromo) * 100) / 100 : 0;
  const promoDiffPct =
    hasPromoChange && dbPromo > 0
      ? Math.round(((livePromo - dbPromo) / dbPromo) * 10000) / 100
      : null;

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
    liveSellingPrice: liveSelling > 0 ? liveSelling : dbSelling,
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
    syncRef,
    updateStatus: 'updated',
  };
}

function evaluatePriceHistoryEntry(
  reportDate: string,
  baselineSelling: number,
  baselinePromo: number,
  existingItemPresent: boolean,
  liveItem: CatalogItem,
  detectedAt: string,
  syncRef: string,
): PriceHistoryRecord | null {
  // Dynamic baseline: ALWAYS compare against latest verified DB selling price
  const prevPrice = baselineSelling;
  const newPrice = parseNumericPrice(liveItem.sellingPrice);
  if (!existingItemPresent || prevPrice <= 0 || newPrice <= 0) {
    return null;
  }
  const diff = Math.round((newPrice - prevPrice) * 100) / 100;
  if (Math.abs(diff) < 0.005) {
    return null;
  }
  const diffPct = prevPrice > 0 ? Math.round(((newPrice - prevPrice) / prevPrice) * 10000) / 100 : null;
  const itemCode = normalizeCode(liveItem.itemCode);
  const rawLivePromo = parseNumericPrice(liveItem.promoPrice);
  const livePromoEnd = (liveItem.promoEndDate || '').trim();
  const effectiveLivePromo =
    rawLivePromo > 0 && !(livePromoEnd && livePromoEnd < reportDate) ? rawLivePromo : 0;

  return {
    // Unique permanent ID per change event so prior changes are NEVER overwritten
    id: `${reportDate}::${itemCode}::${syncRef}`,
    itemCode,
    barcode: liveItem.barcode,
    itemName: liveItem.itemName || itemCode,
    department: liveItem.department || 'GENERAL',
    previousPrice: prevPrice,
    newPrice,
    priceDiff: diff,
    priceDiffPct: diffPct,
    previousPromoPrice: baselinePromo > 0 ? baselinePromo : undefined,
    newPromoPrice: effectiveLivePromo,
    changeType: diff >= 0 ? 'increase' : 'reduction',
    dateRecorded: reportDate,
    detectedAt,
    syncRef,
    updateStatus: 'updated',
  };
}

function evaluatePromoHistoryEntry(
  reportDate: string,
  existingItem: StoredItemRecord | undefined,
  liveItem: CatalogItem,
  detectedAt: string,
  syncRef: string,
): PromoHistoryRecord | null {
  const itemCode = normalizeCode(liveItem.itemCode);
  const prevPromo = parseNumericPrice(existingItem?.promoPrice);
  const rawLivePromo = parseNumericPrice(liveItem.promoPrice);
  const prevStart = (existingItem?.promoStartDate || '').trim();
  const prevEnd = (existingItem?.promoEndDate || '').trim();
  const liveStart = (liveItem.promoStartDate || '').trim();
  const liveEnd = (liveItem.promoEndDate || '').trim();
  const isExpiredByDate = Boolean(liveEnd && liveEnd < reportDate);
  const livePromo = rawLivePromo > 0 && !isExpiredByDate ? rawLivePromo : 0;
  const prevNormal = parseNumericPrice(existingItem?.sellingPrice);
  const newNormal = parseNumericPrice(liveItem.sellingPrice || existingItem?.sellingPrice);
  const normalPrice = newNormal;

  const nextStart = livePromo > 0 ? liveStart || prevStart : '';
  const nextEnd = livePromo > 0 ? liveEnd || prevEnd : liveEnd || prevEnd;

  const isNewPromo = prevPromo <= 0 && livePromo > 0;
  const isEndedPromo = Boolean(existingItem) && prevPromo > 0 && livePromo <= 0;
  const isPromoPriceChanged =
    Boolean(existingItem) &&
    prevPromo > 0 &&
    livePromo > 0 &&
    Math.abs(livePromo - prevPromo) >= 0.005;
  const periodChanged =
    Boolean(existingItem) &&
    prevPromo > 0 &&
    livePromo > 0 &&
    ((Boolean(liveStart) && liveStart !== prevStart) ||
      (Boolean(liveEnd) && liveEnd !== prevEnd));
  const regularPriceChangedDuringPromo =
    Boolean(existingItem) &&
    prevPromo > 0 &&
    livePromo > 0 &&
    prevNormal > 0 &&
    newNormal > 0 &&
    Math.abs(newNormal - prevNormal) >= 0.005;

  // Deduplication: if nothing changed against the latest verified baseline, do NOT create duplicate promo record
  let changeReason: PromoHistoryRecord['changeReason'] | null = null;
  if (isNewPromo) {
    changeReason = 'new_promo';
  } else if (isEndedPromo) {
    changeReason = 'ended';
  } else if (isPromoPriceChanged) {
    changeReason = 'price_changed';
  } else if (periodChanged) {
    changeReason = 'period_changed';
  } else if (regularPriceChangedDuringPromo) {
    changeReason = 'regular_price_changed';
  } else {
    return null;
  }

  const promoStatus = isEndedPromo
    ? 'Ended'
    : computePromoLifecycleStatus({
        promoPrice: livePromo,
        promoStartDate: nextStart,
        promoEndDate: nextEnd,
        referenceDate: reportDate,
      });

  const promoDiscount =
    !isEndedPromo && livePromo > 0 && normalPrice > livePromo
      ? Math.round((normalPrice - livePromo) * 100) / 100
      : 0;
  const promoDiscountPct =
    !isEndedPromo && promoDiscount > 0 && normalPrice > 0
      ? Math.round((promoDiscount / normalPrice) * 10000) / 100
      : null;

  return {
    id: `${reportDate}::${itemCode}::${syncRef}`,
    itemCode,
    barcode: liveItem.barcode,
    itemName: liveItem.itemName || itemCode,
    department: liveItem.department || 'GENERAL',
    normalPrice,
    previousNormalPrice: prevNormal > 0 ? prevNormal : normalPrice,
    newNormalPrice: normalPrice,
    promoPrice: isEndedPromo ? prevPromo : livePromo,
    previousPromoPrice: prevPromo > 0 ? prevPromo : undefined,
    newPromoPrice: isEndedPromo ? 0 : livePromo,
    promoDiscount,
    promoDiscountPct,
    promoStartDate: isEndedPromo ? prevStart : nextStart || (isNewPromo ? reportDate : ''),
    promoEndDate: isEndedPromo ? liveEnd || prevEnd || reportDate : nextEnd,
    previousPromoStartDate: prevStart || undefined,
    previousPromoEndDate: prevEnd || undefined,
    dateRecorded: reportDate,
    promoStatus,
    changeReason,
    endedDate: isEndedPromo ? liveEnd || prevEnd || reportDate : undefined,
    detectedAt,
    syncRef,
    updateStatus: 'updated',
  };
}

function hasItemChanged(existing: StoredItemRecord, incoming: CatalogItem): boolean {
  if ((existing.itemName || '').trim() !== (incoming.itemName || '').trim()) return true;
  if (normalizePriceVal(existing.sellingPrice) !== normalizePriceVal(incoming.sellingPrice)) return true;
  if (normalizePriceVal(existing.promoPrice) !== normalizePriceVal(incoming.promoPrice)) return true;
  if ((existing.promoStartDate || '').trim() !== (incoming.promoStartDate || '').trim()) return true;
  if ((existing.promoEndDate || '').trim() !== (incoming.promoEndDate || '').trim()) return true;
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
  reportDate: string = getTodayDateString(),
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

  // Determine whether live promo is active/upcoming or ended (restore regular selling price when ended)
  const rawLivePromo = parseNumericPrice(liveItem.promoPrice);
  const livePromoEnd = (liveItem.promoEndDate || '').trim();
  const promoExpiredByDate = Boolean(livePromoEnd && livePromoEnd < reportDate);
  const hasValidLivePromo = rawLivePromo > 0 && !promoExpiredByDate;

  const resolvedPromoPrice = hasValidLivePromo ? rawLivePromo.toFixed(2) : '';
  const resolvedPromoStart = hasValidLivePromo
    ? (liveItem.promoStartDate || existing?.promoStartDate || '').trim() || undefined
    : undefined;
  const resolvedPromoEnd = hasValidLivePromo
    ? livePromoEnd || (existing?.promoEndDate || '').trim() || undefined
    : undefined;

  const normalizedIncoming: CatalogItem = {
    ...liveItem,
    barcode: mergedBarcodes.barcode,
    barcodes: mergedBarcodes.barcodes,
    promoPrice: resolvedPromoPrice,
    promoStartDate: resolvedPromoStart,
    promoEndDate: resolvedPromoEnd,
  };
  const isUpdated = existing ? hasItemChanged(existing, normalizedIncoming) : false;

  const record: StoredItemRecord = {
    itemName: liveItem.itemName || existing?.itemName || '',
    itemCode: itemKey,
    barcode: mergedBarcodes.barcode,
    barcodes: mergedBarcodes.barcodes,
    sellingPrice: liveItem.sellingPrice || existing?.sellingPrice || '',
    promoPrice: resolvedPromoPrice,
    promoStartDate: resolvedPromoStart,
    promoEndDate: resolvedPromoEnd,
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

  invalidateCatalogItemsCache();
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
    const payload = hydrateCatalogSeedPayload(await response.json());
    if (payload && Array.isArray(payload.items) && payload.items.length > 0) {
      return payload;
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
  const hasPriceHistoryStore = db.objectStoreNames.contains(STORE_PRICE_HISTORY);
  const hasPromoHistoryStore = db.objectStoreNames.contains(STORE_PROMO_HISTORY);

  const readStores = [STORE_ITEMS];
  if (hasCompStore) readStores.push(STORE_PRICE_COMPARISONS);
  if (hasPriceHistoryStore) readStores.push(STORE_PRICE_HISTORY);
  if (hasPromoHistoryStore) readStores.push(STORE_PROMO_HISTORY);

  const readTx = db.transaction(readStores, 'readonly');
  let existing = (await idbRequest(readTx.objectStore(STORE_ITEMS).get(itemKey))) as
    | StoredItemRecord
    | undefined;
  const existingComp = hasCompStore
    ? ((await idbRequest(readTx.objectStore(STORE_PRICE_COMPARISONS).get(compId))) as
        | PriceComparisonRecord
        | undefined)
    : undefined;
  const existingPriceHist = hasPriceHistoryStore
    ? ((await idbRequest(readTx.objectStore(STORE_PRICE_HISTORY).get(compId))) as
        | PriceHistoryRecord
        | undefined)
    : undefined;
  const existingPromoHist = hasPromoHistoryStore
    ? ((await idbRequest(readTx.objectStore(STORE_PROMO_HISTORY).get(compId))) as
        | PromoHistoryRecord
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
  const syncRef = makeSyncRef(reportDate);
  const {record, isNew, isUpdated} = buildMergedRecord(
    existing,
    liveItem,
    itemKey,
    nowIso,
    extraBarcode,
    reportDate,
  );
  const prevSelling = parseNumericPrice(existing?.sellingPrice);
  const prevPromo = parseNumericPrice(existing?.promoPrice);
  const comparison = hasCompStore
    ? evaluatePriceComparison(
        reportDate,
        prevSelling,
        prevPromo,
        Boolean(existing),
        liveItem,
        nowIso,
        syncRef,
      )
    : null;
  const priceHistEntry = hasPriceHistoryStore
    ? evaluatePriceHistoryEntry(
        reportDate,
        prevSelling,
        prevPromo,
        Boolean(existing),
        liveItem,
        nowIso,
        syncRef,
      )
    : null;
  const promoHistEntry = hasPromoHistoryStore
    ? evaluatePromoHistoryEntry(
        reportDate,
        existing,
        liveItem,
        nowIso,
        syncRef,
      )
    : null;
  void existingPriceHist;
  void existingPromoHist;

  await new Promise<void>((resolve, reject) => {
    const writeStores = [STORE_ITEMS, STORE_ALIASES];
    if (hasCompStore) writeStores.push(STORE_PRICE_COMPARISONS);
    if (hasPriceHistoryStore) writeStores.push(STORE_PRICE_HISTORY);
    if (hasPromoHistoryStore) writeStores.push(STORE_PROMO_HISTORY);

    const tx = db.transaction(writeStores, 'readwrite');
    tx.objectStore(STORE_ITEMS).put(record);
    invalidateCatalogItemsCache();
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

    if (hasPriceHistoryStore && priceHistEntry) {
      tx.objectStore(STORE_PRICE_HISTORY).put(priceHistEntry);
    }
    if (hasPromoHistoryStore && promoHistEntry) {
      tx.objectStore(STORE_PROMO_HISTORY).put(promoHistEntry);
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  if (typeof navigator === 'undefined' || navigator.onLine) {
    if (priceHistEntry) void syncPriceHistoryToServer([priceHistEntry]);
    if (promoHistEntry) void syncPromoHistoryToServer([promoHistEntry]);
  }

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
  invalidateCatalogItemsCache();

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

let cachedAllCatalogItems: StoredItemRecord[] | null = null;
let cachedAllCatalogItemsAt = 0;

function invalidateCatalogItemsCache(): void {
  cachedAllCatalogItems = null;
  cachedAllCatalogItemsAt = 0;
  cachedOfflineCodeIndex = null;
  cachedOfflineCodeIndexAt = 0;
}

async function getCachedCatalogItems(db?: IDBDatabase): Promise<StoredItemRecord[]> {
  const now = Date.now();
  if (cachedAllCatalogItems && now - cachedAllCatalogItemsAt < 60_000) {
    return cachedAllCatalogItems;
  }
  const activeDb = db ?? (await openDatabase());
  const tx = activeDb.transaction(STORE_ITEMS, 'readonly');
  const allItems = (await idbRequest(tx.objectStore(STORE_ITEMS).getAll())) as StoredItemRecord[];
  cachedAllCatalogItems = allItems;
  cachedAllCatalogItemsAt = now;
  return allItems;
}

export async function searchLocalItems(rawQuery: string, limit = 20): Promise<CatalogItem[]> {
  const query = normalizeCode(rawQuery);
  if (!query) {
    return [];
  }

  await ensureCatalogSeeded();
  const allItems = await getCachedCatalogItems();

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
  explicitSyncRef?: string,
): Promise<{
  updatedCount: number;
  addedCount: number;
  promoUpdatedCount: number;
  comparisonRecords: PriceComparisonRecord[];
  priceHistoryRecords: PriceHistoryRecord[];
  promoHistoryRecords: PromoHistoryRecord[];
}> {
  if (incomingItems.length === 0) {
    return {
      updatedCount: 0,
      addedCount: 0,
      promoUpdatedCount: 0,
      comparisonRecords: [],
      priceHistoryRecords: [],
      promoHistoryRecords: [],
    };
  }

  const nowIso = new Date().toISOString();
  const reportDate = getTodayDateString();
  const syncRef = explicitSyncRef || makeSyncRef(reportDate);
  const hasCompStore = db.objectStoreNames.contains(STORE_PRICE_COMPARISONS);
  const hasPriceHistoryStore = db.objectStoreNames.contains(STORE_PRICE_HISTORY);
  const hasPromoHistoryStore = db.objectStoreNames.contains(STORE_PROMO_HISTORY);

  const readStores = [STORE_ITEMS];
  if (hasCompStore) readStores.push(STORE_PRICE_COMPARISONS);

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
  let promoUpdatedCount = 0;
  const comparisonRecords: PriceComparisonRecord[] = [];
  const priceHistoryRecords: PriceHistoryRecord[] = [];
  const promoHistoryRecords: PromoHistoryRecord[] = [];

  await new Promise<void>((resolve, reject) => {
    const writeStores = [STORE_ITEMS, STORE_ALIASES];
    if (hasCompStore) writeStores.push(STORE_PRICE_COMPARISONS);
    if (hasPriceHistoryStore) writeStores.push(STORE_PRICE_HISTORY);
    if (hasPromoHistoryStore) writeStores.push(STORE_PROMO_HISTORY);

    const tx = db.transaction(writeStores, 'readwrite');
    const itemStore = tx.objectStore(STORE_ITEMS);
    const aliasStore = tx.objectStore(STORE_ALIASES);
    const cmpStore = hasCompStore ? tx.objectStore(STORE_PRICE_COMPARISONS) : null;
    const priceHistStore = hasPriceHistoryStore ? tx.objectStore(STORE_PRICE_HISTORY) : null;
    const promoHistStore = hasPromoHistoryStore ? tx.objectStore(STORE_PROMO_HISTORY) : null;

    for (const {key, compId, item, existing, existingComp} of existingEntries) {
      if (!key) continue;
      const prevSelling = parseNumericPrice(existing?.sellingPrice);
      const prevPromo = parseNumericPrice(existing?.promoPrice);
      const {record, isNew, isUpdated} = buildMergedRecord(
        existing,
        item,
        key,
        nowIso,
        undefined,
        reportDate,
      );
      if (isNew) {
        addedCount += 1;
      } else if (isUpdated) {
        updatedCount += 1;
      }
      if (isNew || isUpdated || existing?.origin !== 'live') {
        itemStore.put(record);
        invalidateCatalogItemsCache();
      }
      writeAliasesForItem(aliasStore, key, record.barcodes);

      if (cmpStore) {
        const comparison = evaluatePriceComparison(
          reportDate,
          prevSelling,
          prevPromo,
          Boolean(existing),
          item,
          nowIso,
          syncRef,
        );
        if (comparison) {
          cmpStore.put(comparison);
          comparisonRecords.push(comparison);
        } else if (existingComp) {
          // Second lookup with NO CHANGE clears stale diff indicator while keeping permanent history untouched
          cmpStore.delete(compId);
        }
      }

      if (priceHistStore) {
        const priceHist = evaluatePriceHistoryEntry(
          reportDate,
          prevSelling,
          prevPromo,
          Boolean(existing),
          item,
          nowIso,
          syncRef,
        );
        if (priceHist) {
          priceHistStore.put(priceHist);
          priceHistoryRecords.push(priceHist);
        }
      }

      if (promoHistStore) {
        const promoHist = evaluatePromoHistoryEntry(
          reportDate,
          existing,
          item,
          nowIso,
          syncRef,
        );
        if (promoHist) {
          if (promoHist.changeReason === 'price_changed' || promoHist.changeReason === 'period_changed') {
            promoUpdatedCount += 1;
          }
          promoHistStore.put(promoHist);
          promoHistoryRecords.push(promoHist);
        }
      }
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Atomic database transaction aborted'));
  });

  return {
    updatedCount,
    addedCount,
    promoUpdatedCount,
    comparisonRecords,
    priceHistoryRecords,
    promoHistoryRecords,
  };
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
    invalidateCatalogItemsCache();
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

export async function syncOfflineBundleFromServer(): Promise<{
  itemsSynced: number;
  comparisonsSynced: number;
  priceHistorySynced: number;
  promoHistorySynced: number;
}> {
  const empty = {
    itemsSynced: 0,
    comparisonsSynced: 0,
    priceHistorySynced: 0,
    promoHistorySynced: 0,
  };
  if (!authTokenGetter() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return empty;
  }
  try {
    await ensureCatalogSeeded();
    const res = await authedFetch('/api/catalog/offline-bundle', {
      skipUnauthorizedRedirect: true,
    });
    if (!res.ok) {
      return empty;
    }
    const payload = (await res.json()) as {
      items?: CatalogItem[];
      priceComparisons?: PriceComparisonRecord[];
      priceHistory?: PriceHistoryRecord[];
      promoHistory?: PromoHistoryRecord[];
    };
    const db = await openDatabase();
    const nowIso = new Date().toISOString();
    let itemsSynced = 0;
    let comparisonsSynced = 0;
    let priceHistorySynced = 0;
    let promoHistorySynced = 0;

    if (Array.isArray(payload.items) && payload.items.length > 0) {
      const readTx = db.transaction(STORE_ITEMS, 'readonly');
      const existingAll = (await idbRequest(
        readTx.objectStore(STORE_ITEMS).getAll(),
      )) as StoredItemRecord[];
      const existingMap = new Map(existingAll.map((r) => [r.itemCode, r]));

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_ITEMS, STORE_ALIASES], 'readwrite');
        const itemStore = tx.objectStore(STORE_ITEMS);
        const aliasStore = tx.objectStore(STORE_ALIASES);
        for (const incoming of payload.items!) {
          const code = normalizeCode(incoming?.itemCode || '');
          if (!code) continue;
          const prev = existingMap.get(code);
          const mergedBarcodes = mergeBarcodes(
            code,
            prev?.barcode,
            prev?.barcodes,
            incoming.barcode,
            incoming.barcodes,
          );
          const nextRec: StoredItemRecord = {
            itemCode: code,
            itemName: incoming.itemName || prev?.itemName || code,
            department: incoming.department || prev?.department || '',
            sellingPrice: incoming.sellingPrice || prev?.sellingPrice || '',
            promoPrice: incoming.promoPrice ?? prev?.promoPrice ?? '',
            promoStartDate: incoming.promoStartDate ?? prev?.promoStartDate ?? '',
            promoEndDate: incoming.promoEndDate ?? prev?.promoEndDate ?? '',
            packSize: incoming.packSize || prev?.packSize || '',
            type: incoming.type || prev?.type || '',
            grnDate: incoming.grnDate || prev?.grnDate || '',
            penPo: incoming.penPo || prev?.penPo || '0',
            wh: incoming.wh || prev?.wh || '0',
            shop: incoming.shop || prev?.shop || '0',
            sales: incoming.sales || prev?.sales || '0',
            barcode: mergedBarcodes.barcode,
            barcodes: mergedBarcodes.barcodes,
            updatedAt: incoming.updatedAt || nowIso,
            origin: 'live',
          };
          itemStore.put(nextRec);
          writeAliasesForItem(aliasStore, code, nextRec.barcodes);
          itemsSynced += 1;
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      invalidateCatalogItemsCache();
    }

    if (
      Array.isArray(payload.priceComparisons) &&
      payload.priceComparisons.length > 0 &&
      db.objectStoreNames.contains(STORE_PRICE_COMPARISONS)
    ) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_PRICE_COMPARISONS, 'readwrite');
        const store = tx.objectStore(STORE_PRICE_COMPARISONS);
        for (const rec of payload.priceComparisons!) {
          if (rec?.id && rec?.itemCode) {
            store.put(rec);
            comparisonsSynced += 1;
          }
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    if (
      Array.isArray(payload.priceHistory) &&
      payload.priceHistory.length > 0 &&
      db.objectStoreNames.contains(STORE_PRICE_HISTORY)
    ) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_PRICE_HISTORY, 'readwrite');
        const store = tx.objectStore(STORE_PRICE_HISTORY);
        for (const rec of payload.priceHistory!) {
          if (rec?.id && rec?.itemCode) {
            store.put(rec);
            priceHistorySynced += 1;
          }
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    if (
      Array.isArray(payload.promoHistory) &&
      payload.promoHistory.length > 0 &&
      db.objectStoreNames.contains(STORE_PROMO_HISTORY)
    ) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_PROMO_HISTORY, 'readwrite');
        const store = tx.objectStore(STORE_PROMO_HISTORY);
        for (const rec of payload.promoHistory!) {
          if (rec?.id && rec?.itemCode) {
            store.put(rec);
            promoHistorySynced += 1;
          }
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    return {itemsSynced, comparisonsSynced, priceHistorySynced, promoHistorySynced};
  } catch {
    return empty;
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

  if (isOnline) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller
      ? window.setTimeout(() => controller.abort(), 6500)
      : null;
    try {
      const response = await authedFetch(
        `/api/catalog/lookup?code=${encodeURIComponent(normalized)}`,
        {
          skipUnauthorizedRedirect: true,
          signal: controller?.signal,
        },
      );
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      if (response.status >= 500) {
        reportSourceDbStatus(false);
      }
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
      const data = (await response.json()) as LookupResponse;
      reportSourceDbStatus(data.status !== 'upstream_error');

      if (data.status === 'found' && data.item) {
        return {
          ...data,
          dataSource: data.dataSource ?? 'live',
          syncChange: 'unchanged',
        };
      }

      const localItem = await lookupLocalItem(normalized).catch(() => null);
      if (localItem) {
        if (localItem.itemCode && localItem.itemCode !== normalized) {
          try {
            const byCodeRes = await authedFetch(
              `/api/catalog/lookup?code=${encodeURIComponent(localItem.itemCode)}`,
              {skipUnauthorizedRedirect: true},
            );
            if (byCodeRes.status >= 500) {
              reportSourceDbStatus(false);
            }
            if (byCodeRes.ok) {
              const byCodeData = (await byCodeRes.json()) as LookupResponse;
              if (byCodeData.status === 'found' && byCodeData.item) {
                reportSourceDbStatus(true);
                const mergedBarcodes = Array.from(
                  new Set([
                    ...getNormalizedBarcodeList(byCodeData.item),
                    ...getNormalizedBarcodeList(localItem),
                  ]),
                );
                return {
                  ...byCodeData,
                  queryCode: normalized,
                  item: {
                    ...byCodeData.item,
                    barcode: byCodeData.item.barcode || mergedBarcodes[0],
                    barcodes: mergedBarcodes.length > 0 ? mergedBarcodes : undefined,
                  },
                  dataSource: byCodeData.dataSource ?? 'database',
                  syncChange: 'unchanged',
                };
              }
            }
          } catch {
            // Fall through to local database record
          }
        }

        return {
          status: 'found',
          queryCode: normalized,
          sourceUrl: 'Company Catalog',
          upstreamStatus: data.upstreamStatus,
          item: localItem,
          checkedAt,
          dataSource: 'database',
          syncChange: 'unchanged',
          message:
            data.status === 'upstream_error'
              ? 'Live catalog unavailable — served from local database.'
              : 'Served from local database.',
        };
      }

      if (data.status === 'upstream_error') {
        return {
          ...data,
          message:
            data.message ||
            'Live catalog unavailable right now and item was not found in the local database.',
        };
      }

      return data;
    } catch {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      // Network failed or timed out; fall through to local database lookup
    }
  }

  const offlineItem = await lookupLocalItem(normalized).catch(() => null);
  if (offlineItem) {
    return {
      status: 'found',
      queryCode: normalized,
      sourceUrl: 'Company Catalog',
      item: offlineItem,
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
  const today = getMonitorDateString();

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
    const today = getMonitorDateString();
    const lastSyncDate = await getMeta<string>(db, META_LAST_SYNC_DATE);

    // Run once daily after 00:00 GMT unless forced manually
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

        const preKeysTx = db.transaction(STORE_ITEMS, 'readonly');
        const preLocalKeys = (await idbRequest(
          preKeysTx.objectStore(STORE_ITEMS).getAllKeys(),
        )) as string[];
        const serverHasMoreItems =
          typeof statusData.count === 'number' && statusData.count > preLocalKeys.length;
        const versionChanged = Boolean(statusData.version && statusData.version !== currentSeedVersion);

        if ((versionChanged || serverHasMoreItems || force) && authTokenGetter()) {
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
        const {
          updatedCount,
          addedCount,
          comparisonRecords,
          priceHistoryRecords,
          promoHistoryRecords,
        } = await upsertBatchFromSync(db, batchData.items);

        if (comparisonRecords.length > 0) {
          void syncPriceComparisonRecordsToServer(comparisonRecords);
        }
        if (priceHistoryRecords.length > 0) {
          void syncPriceHistoryToServer(priceHistoryRecords);
        }
        if (promoHistoryRecords.length > 0) {
          void syncPromoHistoryToServer(promoHistoryRecords);
        }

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

    // Sync completed successfully -> run strict automated retention rules (never on failed/paused syncs)
    await runAutomatedHistoryRetention(db, today).catch(() => {});
    if (authTokenGetter()) {
      void authedFetch('/api/catalog/history-retention', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({syncCompleted: true, referenceDate: today}),
        skipUnauthorizedRedirect: true,
      }).catch(() => {});
    }

    // Pull latest server-side price/promo change snapshots (including 00:00 server sync results)
    if (authTokenGetter()) {
      await Promise.all([
        listPriceComparisonRecords(today, {syncFromServer: true}).catch(() => []),
        listPriceHistoryRecords(undefined, {syncFromServer: true}).catch(() => []),
        listPromoHistoryRecords(undefined, {syncFromServer: true}).catch(() => []),
      ]);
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
            const raw = item.department.trim();
            const parentDept = getDepartmentForArea(raw);
            depts.push(parentDept || raw);
          }
        }
        resolve(mergeDepartmentOptions(DEMAADI_CSV_DEPARTMENTS, depts));
      };
      req.onerror = () => resolve([...DEMAADI_CSV_DEPARTMENTS]);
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
    departmentArea?: string;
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
  const cleanDepartmentArea = input.departmentArea?.trim() || undefined;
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
          departmentArea: cleanDepartmentArea,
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
        const mergedReceipt: StockReceiptRecord =
          cleanDepartmentArea && !data.receipt.departmentArea
            ? {...data.receipt, departmentArea: cleanDepartmentArea}
            : data.receipt;
        const db = await openDatabase().catch(() => null);
        if (db) {
          const cached = (await getMeta<StockReceiptRecord[]>(db, META_CACHED_RECEIPTS)) ?? [];
          await setMetaEntries(db, [[META_CACHED_RECEIPTS, [mergedReceipt, ...cached]]]).catch(
            () => {},
          );
        }
        return {receipt: mergedReceipt, savedOffline: false};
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
    departmentArea: cleanDepartmentArea,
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
    store: 'Demaadi',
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
          body: JSON.stringify({...item, store: 'Demaadi'}),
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
  dataset: ExpiryRegisterDataset | CompactExpiryRegisterDataset;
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
    const hydrated = rec?.dataset ? hydrateExpiryDataset(rec.dataset) : null;
    if (hydrated && Array.isArray(hydrated.items)) {
      cachedOfflineExpiryDataset = hydrated;
      return hydrated;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

async function saveOfflineExpiryDataset(dataset: ExpiryRegisterDataset): Promise<void> {
  const hydrated = hydrateExpiryDataset(dataset) ?? dataset;
  cachedOfflineExpiryDataset = hydrated;
  const compact = compactExpiryDataset(hydrated);
  try {
    const db = await openDatabase();
    if (!db.objectStoreNames.contains(STORE_EXPIRY)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_EXPIRY, 'readwrite');
      tx.objectStore(STORE_EXPIRY).put({
        id: 'active',
        dataset: compact,
        syncedAt: new Date().toISOString(),
      } satisfies StoredExpirySnapshotRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore quota errors
  }
}

let cachedOfflineCodeIndex: CatalogCodeNameIndex | null = null;
let cachedOfflineCodeIndexAt = 0;

async function getOfflineCatalogCodeIndex(): Promise<CatalogCodeNameIndex> {
  const now = Date.now();
  if (cachedOfflineCodeIndex && now - cachedOfflineCodeIndexAt < 60_000) {
    return cachedOfflineCodeIndex;
  }
  const index = createCatalogCodeNameIndex();
  try {
    const allItems = await getCachedCatalogItems();
    for (const item of allItems) {
      addCatalogCodeEntry(index, item.itemCode, item.itemName, item.sellingPrice);
    }
  } catch {
    // Fallback to empty index when IndexedDB is unavailable
  }
  cachedOfflineCodeIndex = index;
  cachedOfflineCodeIndexAt = now;
  return index;
}

export async function getCatalogSellingPriceMap(): Promise<Map<string, number>> {
  const prices = new Map<string, number>();
  try {
    const allItems = await getCachedCatalogItems();
    for (const item of allItems) {
      const code = normalizeItemCodeNumber(item.itemCode);
      const price = parseNumericPrice(item.sellingPrice);
      if (code && price > 0) {
        prices.set(code, price);
      }
    }
  } catch {
    // Fallback to empty map when IndexedDB is unavailable
  }
  return prices;
}

function resolveLocalExpiryItemCode(
  t: ExpiryRegisterDataset['items'][number],
  codeIndex?: CatalogCodeNameIndex,
): string {
  const explicit = normalizeItemCodeNumber(t[10]);
  if (explicit) return explicit;
  if (!codeIndex) return '';
  return lookupItemCodeByName(codeIndex, t[4], t[8]);
}

function queryLocalExpiryDataset(
  dataset: ExpiryRegisterDataset,
  params: ExpiryRegisterFilterParams,
  codeIndex?: CatalogCodeNameIndex,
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

  const rawSearch = (params.q ?? '').trim().toUpperCase();
  const hasSearch = rawSearch.length > 0;

  const zoneBitmap = new Uint8Array(dataset.zones.length);
  const deptBitmap = new Uint8Array(dataset.departments.length);
  const groupBitmap = new Uint8Array(dataset.groups.length);
  const subGroupBitmap = new Uint8Array(dataset.subGroups.length);

  const matchedIndices: number[] = [];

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
      const resolvedCode = resolveLocalExpiryItemCode(t, codeIndex);
      const hit =
        t[4].toUpperCase().includes(rawSearch) ||
        t[5].toUpperCase().includes(rawSearch) ||
        (resolvedCode ? resolvedCode.toUpperCase().includes(rawSearch) : false) ||
        (dataset.zones[zIdx]?.toUpperCase().includes(rawSearch) ?? false) ||
        (zoneStores[zIdx]?.toUpperCase().includes(rawSearch) ?? false) ||
        (dataset.subGroups[sgIdx]?.toUpperCase().includes(rawSearch) ?? false);
      if (!hit) continue;
    }

    matchedIndices.push(i);
  }

  const rawMatched: ExpiryRegisterRecord[] = new Array(matchedIndices.length);
  for (let i = 0; i < matchedIndices.length; i += 1) {
    const idx = matchedIndices[i];
    const t = tuples[idx];
    const zoneName = dataset.zones[t[0]] ?? 'UNSPECIFIED';
    const itemCode = resolveLocalExpiryItemCode(t, codeIndex) || undefined;
    rawMatched[i] = {
      id: `exp-${idx}`,
      itemCode,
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

  const sortBy = params.sortBy || 'expiryAsc';
  const consolidated = consolidateExpiryRegisterRecords(rawMatched, todayStr);
  const sortedRecords = sortExpiryRegisterRecords(consolidated.records, sortBy);

  const pageSize = Math.max(10, Math.min(200, Number(params.pageSize) || 50));
  const totalPages = Math.max(1, Math.ceil(sortedRecords.length / pageSize));
  const page = Math.min(Math.max(1, Math.floor(Number(params.page) || 1)), totalPages);
  const start = (page - 1) * pageSize;
  const records = sortedRecords.slice(start, start + pageSize);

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
  if (withinDays !== null) {
    filterParts.push(`Within: ${withinDays} ${withinDays === 1 ? 'day' : 'days'}`);
  }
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
      ...consolidated.summary,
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
    const dataset = hydrateExpiryDataset(await res.json());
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
      zonesCount: queried?.facets?.zones?.length ?? 0,
      departmentsCount: queried?.facets?.departments?.length ?? 0,
      groupsCount: queried?.facets?.groups?.length ?? 0,
      subGroupsCount: queried?.facets?.subGroups?.length ?? 0,
      summary: queried?.summary,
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
        const raw = (await res.json().catch(() => null)) as
          | (Partial<ExpiryRegisterQueryResponse> & {
              filterOptions?: Partial<ExpiryRegisterQueryResponse['facets']>;
            })
          | null;
        if (raw && typeof raw === 'object') {
          const rawFacets = raw.facets ?? raw.filterOptions;
          const rawSummary = raw.summary;
          return {
            ok: raw.ok !== false,
            version: raw.version || 'empty',
            reportDate: raw.reportDate || '',
            sourceFile: raw.sourceFile || '',
            uploadedAt: raw.uploadedAt || '',
            page: Number(raw.page ?? 1) || 1,
            pageSize: Number(raw.pageSize ?? params.pageSize ?? 50) || 50,
            totalPages: Number(raw.totalPages ?? 1) || 1,
            records: Array.isArray(raw.records) ? raw.records : [],
            summary: {
              totalRecords: Number(rawSummary?.totalRecords ?? 0),
              matchingRecords: Number(rawSummary?.matchingRecords ?? rawSummary?.totalRecords ?? 0),
              totalQty: Number(rawSummary?.totalQty ?? 0),
              totalValue: Number(rawSummary?.totalValue ?? 0),
              expiredCount: Number(rawSummary?.expiredCount ?? 0),
              expiredValue: Number(rawSummary?.expiredValue ?? 0),
              expiring7DaysCount: Number(rawSummary?.expiring7DaysCount ?? 0),
              expiring14DaysCount: Number(rawSummary?.expiring14DaysCount ?? 0),
              expiring30DaysCount: Number(rawSummary?.expiring30DaysCount ?? 0),
              expiring30DaysValue: Number(rawSummary?.expiring30DaysValue ?? 0),
            },
            facets: {
              stores: Array.isArray(rawFacets?.stores) ? rawFacets.stores : [],
              zones: Array.isArray(rawFacets?.zones) ? rawFacets.zones : [],
              departments: Array.isArray(rawFacets?.departments) ? rawFacets.departments : [],
              groups: Array.isArray(rawFacets?.groups) ? rawFacets.groups : [],
              subGroups: Array.isArray(rawFacets?.subGroups) ? rawFacets.subGroups : [],
            },
          };
        }
      }
    } catch {
      // Fall through to offline query
    }
  }

  const offlineDs = await getOfflineExpiryDataset();
  if (offlineDs) {
    const codeIndex = await getOfflineCatalogCodeIndex();
    return queryLocalExpiryDataset(offlineDs, params, codeIndex);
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
  reportMeta?: {
    title?: string;
    filenameBase?: string;
    sheetName?: string;
  },
): Promise<SaveReportResult | null> {
  const ext =
    format === 'xlsx'
      ? 'xlsx'
      : format === 'xls'
        ? 'xls'
        : format === 'ods'
          ? 'ods'
          : format === 'pdf'
            ? 'pdf'
            : 'csv';
  const defaultBase =
    reportMeta?.filenameBase ||
    (params.preset === 'expired'
      ? `expired-report-${getTodayDateString()}`
      : params.preset === '1day'
        ? `close-to-expiry-1-day-report-${getTodayDateString()}`
        : params.preset === '7days'
          ? `close-to-expiry-7-days-report-${getTodayDateString()}`
          : params.preset === '14days'
            ? `close-to-expiry-14-days-report-${getTodayDateString()}`
            : params.preset === '30days'
              ? `close-to-expiry-30-days-report-${getTodayDateString()}`
              : params.preset === 'thisMonth'
                ? `close-to-expiry-this-month-report-${getTodayDateString()}`
                : params.withinDays !== null && params.withinDays !== undefined
                  ? `close-to-expiry-${params.withinDays}-days-report-${getTodayDateString()}`
                  : `expiry-report-${getTodayDateString()}`);
  let filename = `${defaultBase}.${ext}`;

  if (isOnline && authTokenGetter()) {
    try {
      const qs = buildExpirySearchParams(params);
      qs.set('format', format);
      const res = await authedFetch(`/api/expiry-register/export?${qs.toString()}`, {
        skipUnauthorizedRedirect: true,
      });
      if (res.ok) {
        if (!reportMeta?.filenameBase) {
          filename = `${defaultBase}.${ext}`;
        }
        const blob = await res.blob();
        return saveReportBlob(blob, filename);
      }
    } catch {
      // Fallback to offline export below
    }
  }

  const offlineDs = await getOfflineExpiryDataset();
  if (!offlineDs) return null;

  const codeIndex = await getOfflineCatalogCodeIndex();
  const allMatched = queryLocalExpiryDataset(
    offlineDs,
    {
      ...params,
      page: 1,
      pageSize: Math.max(100, offlineDs.count),
    },
    codeIndex,
  );
  const sortKey = params.sortBy || 'expiryAsc';
  return exportExpiryRegisterOffline(format, {
    records: allMatched.records,
    summary: allMatched.summary,
    reportDate: offlineDs.reportDate,
    todayStr: allMatched.todayStr,
    filtersSummary: allMatched.filtersSummary,
    sortLabel: EXPIRY_SORT_OPTION_LABELS[sortKey] || EXPIRY_SORT_OPTION_LABELS.expiryAsc,
    title: reportMeta?.title,
    filenameBase: defaultBase,
    sheetName: reportMeta?.sheetName,
  });
}

export async function downloadExpiryRegisterCsv(
  params: ExpiryRegisterFilterParams,
  isOnline: boolean,
): Promise<SaveReportResult | null> {
  return downloadExpiryRegisterFile(params, 'csv', isOnline);
}

// --- Daily Database vs Demaadi Live Catalog Price & Promo Comparison Engine ---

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

  if (options?.syncFromServer) {
    try {
      const res = await authedFetch('/api/catalog/price-comparisons', {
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
    syncRef: sameDateMeta?.syncRef,
    comparedCount: sameDateMeta?.comparedCount ?? records.length,
    totalTargetCount: sameDateMeta?.totalTargetCount ?? records.length,
    notFoundCount: sameDateMeta?.notFoundCount ?? 0,
    errorCount: sameDateMeta?.errorCount ?? 0,
    priceChangeCount: sameDateMeta?.priceChangeCount ?? priceChangeCount,
    promoChangeCount: sameDateMeta?.promoChangeCount ?? promoChangeCount,
    newPromoCount: sameDateMeta?.newPromoCount ?? newPromoCount,
    promoUpdatedCount: sameDateMeta?.promoUpdatedCount ?? 0,
    endedPromoCount: sameDateMeta?.endedPromoCount ?? endedPromoCount,
    updatedProductsCount: sameDateMeta?.updatedProductsCount ?? 0,
    attentionCount: sameDateMeta?.attentionCount ?? 0,
    failedCount: sameDateMeta?.failedCount ?? 0,
    attentionItems: sameDateMeta?.attentionItems ?? [],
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
  const scope: PriceComparisonScope = options?.scope ?? 'all';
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
  } else if (scope === 'priority') {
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
    targetItems = priority.length > 0 ? priority : allItems;
  } else {
    targetItems = allItems;
  }

  const targetCodes = targetItems.map((i) => i.itemCode).filter(Boolean);
  const syncRef = makeSyncRef(today);
  let comparedCount = 0;
  let notFoundCount = 0;
  let errorCount = 0;
  let runPriceChangeCount = 0;
  let runPromoChangeCount = 0;
  let runNewPromoCount = 0;
  let runPromoUpdatedCount = 0;
  let runEndedPromoCount = 0;
  let runUpdatedProductsCount = 0;
  let runFailedCount = 0;
  let runAttentionCount = 0;
  const attentionItems: SyncAttentionItem[] = [];

  const buildSummary = async (
    status: PriceComparisonRunSummary['status'],
  ): Promise<PriceComparisonRunSummary> => {
    const records = await listPriceComparisonRecords(today);
    const summary = summarizeComparisonRecords(today, records, {
      reportDate: today,
      syncRef,
      comparedCount,
      totalTargetCount: targetCodes.length,
      notFoundCount,
      errorCount,
      priceChangeCount: runPriceChangeCount,
      promoChangeCount: runPromoChangeCount,
      newPromoCount: runNewPromoCount,
      promoUpdatedCount: runPromoUpdatedCount,
      endedPromoCount: runEndedPromoCount,
      updatedProductsCount: runUpdatedProductsCount,
      attentionCount: runAttentionCount,
      failedCount: runFailedCount,
      attentionItems: attentionItems.slice(0, 25),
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
        runFailedCount += slice.length;
        runAttentionCount += slice.length;
        comparedCount += slice.length;
        const paused = await buildSummary('paused');
        options?.onProgress?.(paused);
        return paused;
      }

      const batchData = (await res.json()) as SyncBatchResponse;
      try {
        const {
          updatedCount,
          addedCount,
          promoUpdatedCount,
          comparisonRecords,
          priceHistoryRecords,
          promoHistoryRecords,
        } = await upsertBatchFromSync(db, batchData.items || [], syncRef);
        runUpdatedProductsCount += updatedCount + addedCount;
        runPromoUpdatedCount += promoUpdatedCount;
        for (const rec of comparisonRecords) {
          if (rec.hasPriceChange) runPriceChangeCount += 1;
          if (rec.hasPromoChange) runPromoChangeCount += 1;
          if (rec.isNewPromo) runNewPromoCount += 1;
          if (rec.isEndedPromo) runEndedPromoCount += 1;
        }
        if (comparisonRecords.length > 0) {
          void syncPriceComparisonRecordsToServer(comparisonRecords);
        }
        if (priceHistoryRecords.length > 0) {
          void syncPriceHistoryToServer(priceHistoryRecords);
        }
        if (promoHistoryRecords.length > 0) {
          void syncPromoHistoryToServer(promoHistoryRecords);
        }
      } catch (txErr) {
        const reason =
          txErr instanceof Error ? txErr.message : 'Atomic IndexedDB update rolled back';
        runFailedCount += slice.length;
        runAttentionCount += slice.length;
        if (attentionItems.length < 25) {
          attentionItems.push({
            itemCode: slice[0] || 'BATCH',
            reason,
            occurredAt: new Date().toISOString(),
          });
        }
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
      runFailedCount += slice.length;
      runAttentionCount += slice.length;
      const paused = await buildSummary('paused');
      options?.onProgress?.(paused);
      return paused;
    }
  }

  // Sync/compare finished cleanly -> run non-destructive promo status update
  await runAutomatedHistoryRetention(db, today).catch(() => {});
  if (authTokenGetter()) {
    void authedFetch('/api/catalog/history-retention', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({syncCompleted: true, referenceDate: today}),
      skipUnauthorizedRedirect: true,
    }).catch(() => {});
  }

  const finalSummary = await buildSummary('completed');
  options?.onProgress?.(finalSummary);
  return finalSummary;
}

// --- Price & Promo History Sync, Retention & Queries ---

async function syncPriceHistoryToServer(records: PriceHistoryRecord[]): Promise<void> {
  if (records.length === 0 || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return;
  }
  const chunkSize = 100;
  for (let i = 0; i < records.length; i += chunkSize) {
    const slice = records.slice(i, i + chunkSize);
    await authedFetch('/api/catalog/price-history', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({records: slice}),
      skipUnauthorizedRedirect: true,
    }).catch(() => {});
  }
}

async function syncPromoHistoryToServer(records: PromoHistoryRecord[]): Promise<void> {
  if (records.length === 0 || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return;
  }
  const chunkSize = 100;
  for (let i = 0; i < records.length; i += chunkSize) {
    const slice = records.slice(i, i + chunkSize);
    await authedFetch('/api/catalog/promo-history', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({records: slice}),
      skipUnauthorizedRedirect: true,
    }).catch(() => {});
  }
}

export async function runAutomatedHistoryRetention(
  dbInstance?: IDBDatabase,
  referenceDate: string = getTodayDateString(),
): Promise<{removedPriceCount: number; removedPromoCount: number}> {
  // Permanent historical audit trail: NEVER delete previous price or promo records.
  // Only transition expired promotions to Ended status when their end date has passed.
  const db = dbInstance ?? (await openDatabase());
  const hasPromoHist = db.objectStoreNames.contains(STORE_PROMO_HISTORY);
  if (!hasPromoHist) {
    return {removedPriceCount: 0, removedPromoCount: 0};
  }

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_PROMO_HISTORY], 'readwrite');
    const prStore = tx.objectStore(STORE_PROMO_HISTORY);
    const req = prStore.getAll();
    req.onsuccess = () => {
      const list = (req.result as PromoHistoryRecord[]) || [];
      for (const rec of list) {
        const verdict = evaluatePromoHistoryRetention(rec, referenceDate);
        if (verdict.updatedRecord) {
          prStore.put(verdict.updatedRecord);
        }
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return {removedPriceCount: 0, removedPromoCount: 0};
}

export async function listPriceHistoryRecords(
  dateFilter?: string,
  options?: {syncFromServer?: boolean},
): Promise<PriceHistoryRecord[]> {
  await ensureCatalogSeeded().catch(() => {});
  const db = await openDatabase();
  if (!db.objectStoreNames.contains(STORE_PRICE_HISTORY)) {
    return [];
  }

  if (options?.syncFromServer) {
    try {
      const qs = dateFilter ? `?date=${encodeURIComponent(dateFilter)}` : '';
      const res = await authedFetch(`/api/catalog/price-history${qs}`, {
        skipUnauthorizedRedirect: true,
      });
      if (res.ok) {
        const data = (await res.json()) as {records?: PriceHistoryRecord[]};
        if (Array.isArray(data.records) && data.records.length > 0) {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(STORE_PRICE_HISTORY, 'readwrite');
            const store = tx.objectStore(STORE_PRICE_HISTORY);
            for (const rec of data.records!) {
              if (rec?.id && rec?.itemCode && rec?.dateRecorded) {
                store.put(rec);
              }
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          }).catch(() => {});
        }
      }
    } catch {
      // Serve local records on failure
    }
  }

  const tx = db.transaction(STORE_PRICE_HISTORY, 'readonly');
  const store = tx.objectStore(STORE_PRICE_HISTORY);
  let records = (await idbRequest(
    dateFilter && store.indexNames.contains('dateRecorded')
      ? store.index('dateRecorded').getAll(dateFilter)
      : store.getAll(),
  )) as PriceHistoryRecord[];
  if (dateFilter) {
    records = records.filter((r) => r.dateRecorded === dateFilter);
  }
  return records.sort(
    (a, b) =>
      b.dateRecorded.localeCompare(a.dateRecorded) || b.detectedAt.localeCompare(a.detectedAt),
  );
}

export async function listPromoHistoryRecords(
  dateFilter?: string,
  options?: {syncFromServer?: boolean},
): Promise<PromoHistoryRecord[]> {
  await ensureCatalogSeeded().catch(() => {});
  const db = await openDatabase();
  if (!db.objectStoreNames.contains(STORE_PROMO_HISTORY)) {
    return [];
  }

  if (options?.syncFromServer) {
    try {
      const qs = dateFilter ? `?date=${encodeURIComponent(dateFilter)}` : '';
      const res = await authedFetch(`/api/catalog/promo-history${qs}`, {
        skipUnauthorizedRedirect: true,
      });
      if (res.ok) {
        const data = (await res.json()) as {records?: PromoHistoryRecord[]};
        if (Array.isArray(data.records) && data.records.length > 0) {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(STORE_PROMO_HISTORY, 'readwrite');
            const store = tx.objectStore(STORE_PROMO_HISTORY);
            for (const rec of data.records!) {
              if (rec?.id && rec?.itemCode && rec?.dateRecorded) {
                store.put(rec);
              }
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          }).catch(() => {});
        }
      }
    } catch {
      // Serve local records on failure
    }
  }

  const today = getTodayDateString();
  const tx = db.transaction(STORE_PROMO_HISTORY, 'readonly');
  const store = tx.objectStore(STORE_PROMO_HISTORY);
  let records = (await idbRequest(
    dateFilter && store.indexNames.contains('dateRecorded')
      ? store.index('dateRecorded').getAll(dateFilter)
      : store.getAll(),
  )) as PromoHistoryRecord[];
  if (dateFilter) {
    records = records.filter((r) => r.dateRecorded === dateFilter);
  }
  return records
    .map((r) => ({
      ...r,
      promoStatus: computePromoLifecycleStatus({
        promoPrice: r.promoPrice,
        promoStartDate: r.promoStartDate,
        promoEndDate: r.promoEndDate,
        existingStatus: r.promoStatus,
        referenceDate: today,
      }),
    }))
    .sort(
      (a, b) =>
        b.dateRecorded.localeCompare(a.dateRecorded) || b.detectedAt.localeCompare(a.detectedAt),
    );
}

// --- Application Version & Advertising API Clients ---

export async function fetchPublicAppVersion(): Promise<AppVersionManifest | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return null;
  }
  try {
    const res = await fetch(`/version.json?ts=${Date.now()}`, {cache: 'no-store'});
    if (res.ok) {
      const data = (await res.json()) as Partial<AppVersionManifest>;
      if (data?.version) {
        return {
          version: data.version,
          buildId: typeof data.buildId === 'string' && data.buildId ? data.buildId : undefined,
          releasedAt: data.releasedAt || new Date().toISOString(),
          whatsNew: Array.isArray(data.whatsNew) ? data.whatsNew : [],
          recommendedAction:
            data.recommendedAction || 'We recommend upgrading to enjoy the latest improvements.',
        };
      }
    }
  } catch {
    // Fallback to API endpoint
  }
  try {
    const res = await fetch(apiUrl('/api/app/version'), {cache: 'no-store'});
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<AppVersionManifest>;
    if (!data?.version) return null;
    return {
      version: data.version,
      buildId: typeof data.buildId === 'string' && data.buildId ? data.buildId : undefined,
      releasedAt: data.releasedAt || new Date().toISOString(),
      whatsNew: Array.isArray(data.whatsNew) ? data.whatsNew : [],
      recommendedAction:
        data.recommendedAction || 'We recommend upgrading to enjoy the latest improvements.',
    };
  } catch {
    return null;
  }
}

export async function fetchActivePublicAds(): Promise<AdsPublicResponse> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {ok: false, adsEnabled: false, ads: []};
  }
  try {
    const res = await fetch(apiUrl('/api/ads/active'), {
      cache: 'no-store',
      credentials: 'include',
    });
    if (!res.ok) return {ok: false, adsEnabled: false, ads: []};
    const data = (await res.json()) as Partial<AdsPublicResponse>;
    return {
      ok: Boolean(data.ok),
      adsEnabled: Boolean(data.adsEnabled),
      ads: Array.isArray(data.ads) ? data.ads : [],
      checkedAt: data.checkedAt,
    };
  } catch {
    return {ok: false, adsEnabled: false, ads: []};
  }
}

export async function fetchAdminAds(): Promise<AdsAdminResponse> {
  const res = await authedFetch('/api/admin/ads', {skipUnauthorizedRedirect: true});
  const data = (await res.json().catch(() => ({}))) as Partial<AdsAdminResponse> & {
    message?: string;
  };
  if (!res.ok) {
    throw new Error(data.message || 'Failed to load advertisements.');
  }
  return {
    ok: true,
    adsEnabled: data.adsEnabled !== false,
    ads: Array.isArray(data.ads) ? data.ads : [],
  };
}

export async function saveAdminAd(
  payload: Partial<AdRecord> & {name: string},
): Promise<AdRecord> {
  const isEdit = Boolean(payload.id);
  const res = await authedFetch(
    isEdit ? `/api/admin/ads/${encodeURIComponent(payload.id!)}` : '/api/admin/ads',
    {
      method: isEdit ? 'PUT' : 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
      skipUnauthorizedRedirect: true,
    },
  );
  const data = (await res.json().catch(() => ({}))) as {ad?: AdRecord; message?: string};
  if (!res.ok || !data.ad) {
    throw new Error(data.message || 'Failed to save advertisement.');
  }
  return data.ad;
}

export async function deleteAdminAd(id: string): Promise<void> {
  const res = await authedFetch(`/api/admin/ads/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    skipUnauthorizedRedirect: true,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as {message?: string};
    throw new Error(data.message || 'Failed to delete advertisement.');
  }
}

export async function updateAdminAdsSettings(adsEnabled: boolean): Promise<boolean> {
  const res = await authedFetch('/api/admin/ads/settings', {
    method: 'PUT',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({adsEnabled}),
    skipUnauthorizedRedirect: true,
  });
  const data = (await res.json().catch(() => ({}))) as {
    adsEnabled?: boolean;
    message?: string;
  };
  if (!res.ok) {
    throw new Error(data.message || 'Failed to update advertising setting.');
  }
  return data.adsEnabled !== false;
}

export async function fetchDailySyncStatus(): Promise<DailySyncStatusResponse | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return null;
  }
  try {
    const res = await authedFetch('/api/catalog/daily-sync/status', {
      skipUnauthorizedRedirect: true,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<DailySyncStatusResponse>;
    if (!data?.scheduleTime) return null;
    const scanned = Number(data.scannedCount ?? data.checkedCount ?? data.scanned ?? data.sync?.scanned ?? 0);
    const priceChanges = Number(data.priceChangeCount ?? data.priceChanges ?? data.sync?.priceChanges ?? 0);
    const promoChanges = Number(data.promoChangeCount ?? data.promoChanges ?? data.sync?.promoChanges ?? 0);
    const newPromos = Number(data.newPromoCount ?? data.sync?.newPromos ?? 0);
    const promoUpdated = Number(data.promoUpdatedCount ?? data.sync?.promoUpdated ?? 0);
    const ended = Number(data.endedPromoCount ?? data.sync?.ended ?? 0);
    const dbUpdated = Number(data.updatedProductsCount ?? data.dbUpdated ?? data.sync?.dbUpdated ?? 0);
    const attention = Number(data.attentionCount ?? data.attention ?? data.sync?.attention ?? 0);
    const failed = Number(data.failedCount ?? data.failed ?? data.sync?.failed ?? 0);
    const ref = data.syncRef ?? data.ref ?? data.sync?.ref ?? null;
    return {
      ok: Boolean(data.ok),
      schedulerActive: Boolean(data.schedulerActive),
      scheduleTime: data.scheduleTime,
      timezone: data.timezone || 'Africa/Accra',
      running: Boolean(data.running),
      syncRef: ref,
      ref,
      lastSyncDate: data.lastSyncDate ?? null,
      lastSyncAt: data.lastSyncAt ?? null,
      lastSyncSummary: data.lastSyncSummary ?? null,
      currentGmtDate: data.currentGmtDate,
      syncedToday: Boolean(data.syncedToday),
      lastTriggerSource:
        data.lastTriggerSource === 'manual' || data.lastTriggerSource === 'scheduled'
          ? data.lastTriggerSource
          : null,
      lastTriggerBy: data.lastTriggerBy ?? null,
      nextScheduledSyncAt: data.nextScheduledSyncAt || '',
      checkedCount: Number(data.checkedCount ?? scanned),
      scannedCount: scanned,
      priceChangeCount: priceChanges,
      promoChangeCount: promoChanges,
      newPromoCount: newPromos,
      promoUpdatedCount: promoUpdated,
      endedPromoCount: ended,
      updatedProductsCount: dbUpdated,
      attentionCount: attention,
      failedCount: failed,
      scanned,
      priceChanges,
      promoChanges,
      dbUpdated,
      attention,
      failed,
      sync: {
        scanned,
        priceChanges,
        promoChanges,
        newPromos,
        promoUpdated,
        ended,
        dbUpdated,
        attention,
        failed,
        ref,
      },
      attentionItems: Array.isArray(data.attentionItems) ? data.attentionItems : [],
      progress: data.progress ?? null,
    };
  } catch {
    return null;
  }
}

export interface TriggerServerDailySyncResult {
  ok: boolean;
  status: DailySyncStatusResponse | null;
  httpStatus?: number;
  error?: string;
}

export async function syncDailyHistoryFromServer(): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return;
  }
  await Promise.all([
    listPriceComparisonRecords(getMonitorDateString(), {syncFromServer: true}).catch(() => []),
    listPriceHistoryRecords(undefined, {syncFromServer: true}).catch(() => []),
    listPromoHistoryRecords(undefined, {syncFromServer: true}).catch(() => []),
  ]);
}

export async function getPendingOfflineSyncCount(): Promise<number> {
  try {
    const db = await openDatabase();
    const [pendingReceipts, pendingScans, pendingUsage] = await Promise.all([
      getMeta<unknown[]>(db, META_PENDING_RECEIPTS).catch(() => []),
      getMeta<unknown[]>(db, META_PENDING_D1_SCANS).catch(() => []),
      getMeta<number>(db, META_PENDING_USAGE_USES).catch(() => 0),
    ]);
    const rCount = Array.isArray(pendingReceipts) ? pendingReceipts.length : 0;
    const sCount = Array.isArray(pendingScans) ? pendingScans.length : 0;
    const uCount = typeof pendingUsage === 'number' && pendingUsage > 0 ? 1 : 0;
    return rCount + sCount + uCount;
  } catch {
    return 0;
  }
}

function normalizeDailySyncStatusResponse(
  rawBody: Partial<DailySyncStatusResponse>,
): DailySyncStatusResponse {
  const scanned = Number(
    rawBody?.scannedCount ??
      rawBody?.checkedCount ??
      rawBody?.scanned ??
      rawBody?.sync?.scanned ??
      0,
  );
  const priceChanges = Number(
    rawBody?.priceChangeCount ??
      rawBody?.priceChanges ??
      rawBody?.sync?.priceChanges ??
      0,
  );
  const promoChanges = Number(
    rawBody?.promoChangeCount ??
      rawBody?.promoChanges ??
      rawBody?.sync?.promoChanges ??
      0,
  );
  const newPromos = Number(
    rawBody?.newPromoCount ?? rawBody?.sync?.newPromos ?? 0,
  );
  const promoUpdated = Number(
    rawBody?.promoUpdatedCount ?? rawBody?.sync?.promoUpdated ?? 0,
  );
  const ended = Number(
    rawBody?.endedPromoCount ?? rawBody?.sync?.ended ?? 0,
  );
  const dbUpdated = Number(
    rawBody?.updatedProductsCount ??
      rawBody?.dbUpdated ??
      rawBody?.sync?.dbUpdated ??
      0,
  );
  const attention = Number(
    rawBody?.attentionCount ?? rawBody?.attention ?? rawBody?.sync?.attention ?? 0,
  );
  const failed = Number(
    rawBody?.failedCount ?? rawBody?.failed ?? rawBody?.sync?.failed ?? 0,
  );
  const ref = rawBody?.syncRef ?? rawBody?.ref ?? rawBody?.sync?.ref ?? null;
  return {
    ...(rawBody as DailySyncStatusResponse),
    ok: rawBody?.ok !== false,
    schedulerActive: Boolean(rawBody?.schedulerActive ?? true),
    scheduleTime: rawBody?.scheduleTime || '00:00',
    timezone: rawBody?.timezone || 'Africa/Accra',
    running: Boolean(rawBody?.running),
    syncRef: ref,
    ref,
    lastSyncDate: rawBody?.lastSyncDate ?? null,
    lastSyncAt: rawBody?.lastSyncAt ?? null,
    lastSyncSummary: rawBody?.lastSyncSummary ?? null,
    nextScheduledSyncAt: rawBody?.nextScheduledSyncAt || '',
    checkedCount: Number(rawBody?.checkedCount ?? scanned),
    scannedCount: scanned,
    priceChangeCount: priceChanges,
    promoChangeCount: promoChanges,
    newPromoCount: newPromos,
    promoUpdatedCount: promoUpdated,
    endedPromoCount: ended,
    updatedProductsCount: dbUpdated,
    attentionCount: attention,
    failedCount: failed,
    scanned,
    priceChanges,
    promoChanges,
    dbUpdated,
    attention,
    failed,
    sync: {
      scanned,
      priceChanges,
      promoChanges,
      newPromos,
      promoUpdated,
      ended,
      dbUpdated,
      attention,
      failed,
      ref,
    },
    attentionItems: Array.isArray(rawBody?.attentionItems)
      ? rawBody.attentionItems
      : [],
    progress: rawBody?.progress ?? null,
  };
}

export async function triggerServerDailySyncWithResult(options?: {
  force?: boolean;
  async?: boolean;
  onProgress?: (status: DailySyncStatusResponse) => void;
}): Promise<TriggerServerDailySyncResult> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      ok: false,
      status: null,
      error: 'Offline mode — online synchronization is unavailable until reconnected.',
    };
  }
  const force = options?.force ?? true;
  const runAsync = Boolean(options?.async);
  try {
    const res = await authedFetch('/api/catalog/daily-sync/run', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({force, async: runAsync, supportsChunked: true}),
    });
    const rawBody = (await res.json().catch(() => ({}))) as Partial<DailySyncStatusResponse> & {
      message?: string;
    };
    if (!res.ok) {
      const errorMsg =
        res.status === 401
          ? 'Online sync session could not be verified — check connection or sign in again.'
          : res.status === 403
            ? rawBody.message || 'You do not have permission to run a manual sync.'
            : rawBody.message || `Manual sync failed (HTTP ${res.status}).`;
      return {
        ok: false,
        status: null,
        httpStatus: res.status,
        error: errorMsg,
      };
    }

    const initialData = normalizeDailySyncStatusResponse(rawBody);

    // Cloudflare Worker parallel chunked mode: keeps each invocation under
    // the 50-subrequest limit while processing 3 chunks concurrently.
    if (rawBody.mode === 'worker_chunked') {
      const syncRef =
        initialData.syncRef ||
        `SYNC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Date.now().toString(36).toUpperCase()}`;
      const totalCount = Math.max(0, Number(rawBody.totalCount || 0));
      const chunkSize = Math.max(1, Math.min(100, Number(rawBody.chunkSize || 35)));
      const parallelChunks = Math.max(
        1,
        Math.min(5, Number(rawBody.parallelChunks || 3)),
      );
      const startedAt =
        initialData.progress?.startedAt || new Date().toISOString();

      options?.onProgress?.({
        ...initialData,
        running: true,
        syncRef,
        ref: syncRef,
      });

      const offsets: number[] = [];
      for (let off = 0; off < totalCount; off += chunkSize) {
        offsets.push(off);
      }

      let cursor = 0;
      let checkedCount = 0;
      let reachableCount = 0;
      let priceChangeCount = 0;
      let promoChangeCount = 0;
      let newPromoCount = 0;
      let promoUpdatedCount = 0;
      let endedPromoCount = 0;
      let updatedProductsCount = 0;
      let attentionCount = 0;
      let failedCount = 0;
      let abortedDueToUpstream = false;
      let stopRequested = false;
      let consecutiveChunkErrors = 0;
      const attentionItems: DailySyncStatusResponse['attentionItems'] = [];

      const emitChunkProgress = () => {
        const processedCount = Math.min(totalCount, checkedCount);
        const percent = computeExactPercent(processedCount, totalCount);
        const progressStatus = normalizeDailySyncStatusResponse({
          ...initialData,
          running: true,
          syncRef,
          ref: syncRef,
          checkedCount,
          scannedCount: checkedCount,
          priceChangeCount,
          promoChangeCount,
          newPromoCount,
          promoUpdatedCount,
          endedPromoCount,
          updatedProductsCount,
          attentionCount,
          failedCount,
          attentionItems: attentionItems.slice(0, 25),
          progress: {
            phase: 'scanning',
            syncRef,
            totalCount,
            processedCount,
            percent,
            startedAt,
            priceChangeCount,
            promoChangeCount,
            newPromoCount,
            promoUpdatedCount,
            endedPromoCount,
            updatedProductsCount,
            attentionCount,
            failedCount,
          },
        });
        options?.onProgress?.(progressStatus);
      };

      const runChunkWorker = async () => {
        while (!stopRequested) {
          const idx = cursor;
          cursor += 1;
          if (idx >= offsets.length) break;
          const offset = offsets[idx];
          try {
            const chunkRes = await authedFetch('/api/catalog/daily-sync/run', {
              method: 'POST',
              headers: {'Content-Type': 'application/json'},
              body: JSON.stringify({
                force,
                chunkMode: 'chunk',
                syncRef,
                offset,
                limit: chunkSize,
              }),
            });
            const chunkBody = (await chunkRes.json().catch(() => ({}))) as {
              ok?: boolean;
              message?: string;
              checkedCount?: number;
              reachableCount?: number;
              priceChangeCount?: number;
              promoChangeCount?: number;
              newPromoCount?: number;
              promoUpdatedCount?: number;
              endedPromoCount?: number;
              updatedProductsCount?: number;
              attentionCount?: number;
              failedCount?: number;
              abortedDueToUpstream?: boolean;
              attentionItems?: DailySyncStatusResponse['attentionItems'];
            };
            if (!chunkRes.ok) {
              consecutiveChunkErrors += 1;
              failedCount += 1;
              attentionCount += 1;
              if (attentionItems.length < 25) {
                attentionItems.push({
                  itemCode: `OFFSET-${offset}`,
                  itemName: `Batch starting at ${offset + 1}`,
                  reason:
                    chunkBody.message || `Chunk request failed (HTTP ${chunkRes.status}).`,
                  occurredAt: new Date().toISOString(),
                });
              }
              if (consecutiveChunkErrors >= 3 && reachableCount === 0) {
                abortedDueToUpstream = true;
                stopRequested = true;
              } else {
                await new Promise((r) => setTimeout(r, 250));
              }
              emitChunkProgress();
              continue;
            }

            consecutiveChunkErrors = 0;
            checkedCount += Number(chunkBody.checkedCount || 0);
            reachableCount += Number(chunkBody.reachableCount || 0);
            priceChangeCount += Number(chunkBody.priceChangeCount || 0);
            promoChangeCount += Number(chunkBody.promoChangeCount || 0);
            newPromoCount += Number(chunkBody.newPromoCount || 0);
            promoUpdatedCount += Number(chunkBody.promoUpdatedCount || 0);
            endedPromoCount += Number(chunkBody.endedPromoCount || 0);
            updatedProductsCount += Number(chunkBody.updatedProductsCount || 0);
            attentionCount += Number(chunkBody.attentionCount || 0);
            failedCount += Number(chunkBody.failedCount || 0);
            if (Array.isArray(chunkBody.attentionItems)) {
              for (const item of chunkBody.attentionItems) {
                if (attentionItems.length >= 25) break;
                attentionItems.push(item);
              }
            }
            if (chunkBody.abortedDueToUpstream && reachableCount === 0) {
              abortedDueToUpstream = true;
              stopRequested = true;
            }
            emitChunkProgress();
          } catch (chunkErr) {
            consecutiveChunkErrors += 1;
            failedCount += 1;
            attentionCount += 1;
            if (attentionItems.length < 25) {
              attentionItems.push({
                itemCode: `OFFSET-${offset}`,
                itemName: `Batch starting at ${offset + 1}`,
                reason:
                  chunkErr instanceof Error && chunkErr.message
                    ? chunkErr.message
                    : 'Network error during sync batch.',
                occurredAt: new Date().toISOString(),
              });
            }
            if (consecutiveChunkErrors >= 3 && reachableCount === 0) {
              abortedDueToUpstream = true;
              stopRequested = true;
            } else {
              await new Promise((r) => setTimeout(r, 250));
            }
            emitChunkProgress();
          }
        }
      };

      const workerCount = Math.min(parallelChunks, Math.max(1, offsets.length));
      if (offsets.length > 0) {
        await Promise.all(
          Array.from({length: workerCount}, () => runChunkWorker()),
        );
      }

      const finalRes = await authedFetch('/api/catalog/daily-sync/run', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          force,
          chunkMode: 'finalize',
          syncRef,
          totals: {
            checkedCount,
            reachableCount,
            priceChangeCount,
            promoChangeCount,
            newPromoCount,
            promoUpdatedCount,
            endedPromoCount,
            updatedProductsCount,
            attentionCount,
            failedCount,
            totalCount,
            abortedDueToUpstream,
            attentionItems: attentionItems.slice(0, 25),
          },
        }),
      });
      const finalBody = (await finalRes.json().catch(() => ({}))) as Partial<DailySyncStatusResponse> & {
        message?: string;
      };
      if (!finalRes.ok) {
        return {
          ok: false,
          status: null,
          httpStatus: finalRes.status,
          error:
            finalBody.message ||
            `Could not finalize sync (HTTP ${finalRes.status}).`,
        };
      }
      const finalData = normalizeDailySyncStatusResponse(finalBody);
      await syncDailyHistoryFromServer();
      return {ok: true, status: finalData, httpStatus: finalRes.status};
    }

    if (!initialData.running) {
      await syncDailyHistoryFromServer();
    }
    return {ok: true, status: initialData, httpStatus: res.status};
  } catch (err) {
    return {
      ok: false,
      status: null,
      error:
        err instanceof Error && err.message
          ? `Could not reach sync server: ${err.message}`
          : 'Could not reach sync server. Please try again.',
    };
  }
}

export async function triggerServerDailySync(options?: {
  force?: boolean;
}): Promise<DailySyncStatusResponse | null> {
  const result = await triggerServerDailySyncWithResult({
    force: options?.force ?? true,
    async: false,
  });
  return result.status;
}
