import type {
  AppUsageStats,
  AuthUser,
  BarcodeSyncResponse,
  CatalogItem,
  CatalogSeedPayload,
  DatabaseStats,
  DatabaseSyncProgress,
  LocalSignupRecord,
  LookupResponse,
  LookupSyncChange,
  RememberedAuthSummary,
  ShopReportsResponse,
  SyncBatchResponse,
  SyncStatusResponse,
  UserRole,
  UserStatus,
} from '../types/catalog.ts';
import {apiUrl} from '../utils/apiUrl.ts';

const DB_NAME = 'demaadi_catalog_db';
const DB_VERSION = 3;
const STORE_ITEMS = 'items';
const STORE_ALIASES = 'aliases';
const STORE_META = 'meta';
const STORE_AUTH_RECORDS = 'auth_records';
const STORE_SIGNUP_HISTORY = 'signup_history';
const DEVICE_ID_STORAGE_KEY = 'demaadi_device_id_v1';

const META_SEED_VERSION = 'seedVersion';
const META_LAST_SYNC_DATE = 'lastDailySyncDate';
const META_LAST_SYNC_AT = 'lastDailySyncAt';
const META_LAST_SYNC_SUMMARY = 'lastSyncSummary';
const META_SYNC_TARGET_DATE = 'syncTargetDate';
const META_SYNC_CURSOR = 'syncCursor';
const META_SYNC_UPDATED_COUNT = 'syncUpdatedCount';
const META_SYNC_ADDED_COUNT = 'syncAddedCount';
const META_ACTIVE_AUTH_USER = 'activeRememberedUsername';
const META_LOCAL_APP_USES = 'localAppUses';
const META_PENDING_USAGE_USES = 'pendingUsageUses';
const META_PENDING_USAGE_LOOKUPS = 'pendingUsageLookups';
const META_SERVER_TOTAL_USES = 'serverTotalUses';
const META_SERVER_TOTAL_LOOKUPS = 'serverTotalLookups';
const META_SERVER_TOTAL_SIGNINS = 'serverTotalSignIns';
const META_ADMIN_USERS_CACHE = 'adminUsersCache';
const META_ADMIN_PENDING_OPS = 'adminPendingOps';

export interface AdminUsersCachePayload {
  users: AuthUser[];
  branches: string[];
  appUsage: AppUsageStats | null;
  isEphemeralServerless: boolean;
  cachedAt: string;
}

export type AdminPendingOp =
  | {
      id: string;
      type: 'create';
      tempId: string;
      payload: {
        fullName: string;
        storeBranch: string;
        username: string;
        email: string;
        password: string;
        role: UserRole;
        status: UserStatus;
      };
      createdAt: string;
    }
  | {
      id: string;
      type: 'update';
      userId: string;
      payload: {
        fullName?: string;
        username?: string;
        email?: string;
        storeBranch?: string;
        role?: UserRole;
        status?: UserStatus;
      };
      createdAt: string;
    }
  | {
      id: string;
      type: 'reset_password';
      userId: string;
      payload: {newPassword: string};
      createdAt: string;
    }
  | {
      id: string;
      type: 'delete';
      userId: string;
      createdAt: string;
    };

const SYNC_BATCH_SIZE = 100;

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

interface StoredRememberedAuthRecord {
  username: string;
  email: string;
  user: AuthUser;
  hasSignedInBefore: boolean;
  activeSession: boolean;
  signedOutExplicitly: boolean;
  offlineSalt?: string;
  offlineVerifier?: string;
  verifierAlgo?: 'pbkdf2-sha256' | 'fnv1a-salted';
  lastSignedInAt: string;
  lastVerifiedOnlineAt: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;
let seedPromise: Promise<void> | null = null;
let dailySyncPromise: Promise<DatabaseStats> | null = null;
let authTokenGetter: () => string | null = () => null;
let unauthorizedHandler: (() => void) | null = null;
let inMemoryDeviceId: string | null = null;

export function getOrCreateClientDeviceId(): string {
  if (inMemoryDeviceId) {
    return inMemoryDeviceId;
  }
  if (typeof window !== 'undefined') {
    try {
      const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY)?.trim();
      if (existing && /^[a-zA-Z0-9._:-]{6,80}$/.test(existing)) {
        inMemoryDeviceId = existing;
        return existing;
      }
    } catch {
      // Ignore storage read errors
    }
  }

  let generated = '';
  if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
    generated = `dev_${window.crypto.randomUUID()}`;
  } else {
    generated = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }
  inMemoryDeviceId = generated;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, generated);
    } catch {
      // Ignore storage write errors
    }
  }
  return generated;
}

export function setCatalogAuthCallbacks(options: {
  getToken: () => string | null;
  onUnauthorized?: () => void;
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

  const response = await fetch(apiUrl(input), {...fetchInit, headers});

  if (
    !skipUnauthorizedRedirect &&
    (response.status === 401 || response.status === 403) &&
    unauthorizedHandler
  ) {
    // Never kick user out if a newer token has already been set in memory
    if (authTokenGetter() !== tokenUsed) {
      return response;
    }
    // Check if the cookie session can silently confirm or recover before invalidating the user
    if (response.status === 401) {
      try {
        const sessionRes = await fetch(apiUrl('/api/auth/session'), {
          method: 'POST',
          credentials: 'include',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            'X-Device-Id': getOrCreateClientDeviceId(),
          },
        });
        if (sessionRes.ok) {
          const sessionBody = (await sessionRes.json().catch(() => ({}))) as {token?: string};
          if (sessionBody.token) {
            const retryHeaders = new Headers(fetchInit.headers);
            retryHeaders.set('Authorization', `Bearer ${sessionBody.token}`);
            retryHeaders.set('X-Device-Id', getOrCreateClientDeviceId());
            return fetch(apiUrl(input), {...fetchInit, headers: retryHeaders});
          }
        }
        // Only bounce to Sign In if account is actually suspended/pending/revoked
        if (sessionRes.status === 403) {
          unauthorizedHandler();
        }
      } catch {
        // Network error during verification: do not falsely log the user out
      }
      return response;
    }

    // For 403 on an endpoint, only sign out if the user's account access was revoked/suspended
    try {
      const cloned = response.clone();
      const errBody = (await cloned.json().catch(() => ({}))) as {status?: string};
      if (
        errBody.status === 'suspended' ||
        errBody.status === 'pending' ||
        errBody.status === 'rejected'
      ) {
        unauthorizedHandler();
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
  if (strippedCandidate && strippedCandidate === strippedItem) {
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
      if (!db.objectStoreNames.contains(STORE_AUTH_RECORDS)) {
        db.createObjectStore(STORE_AUTH_RECORDS, {keyPath: 'username'});
      }
      if (!db.objectStoreNames.contains(STORE_SIGNUP_HISTORY)) {
        db.createObjectStore(STORE_SIGNUP_HISTORY, {keyPath: 'username'});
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

  const readTx = db.transaction(STORE_ITEMS, 'readonly');
  const existing = (await idbRequest(readTx.objectStore(STORE_ITEMS).get(itemKey))) as
    | StoredItemRecord
    | undefined;

  const extraBarcode = isDistinctBarcode(normalizedQuery, itemKey) ? normalizedQuery : undefined;
  const {record, isNew, isUpdated} = buildMergedRecord(existing, liveItem, itemKey, nowIso, extraBarcode);

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_ITEMS, STORE_ALIASES], 'readwrite');
    tx.objectStore(STORE_ITEMS).put(record);
    writeAliasesForItem(tx.objectStore(STORE_ALIASES), itemKey, record.barcodes);

    if (normalizedQuery && normalizedQuery !== itemKey) {
      tx.objectStore(STORE_ALIASES).put({
        code: normalizedQuery,
        targetItemCode: itemKey,
      } satisfies AliasRecord);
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
): Promise<{updatedCount: number; addedCount: number}> {
  if (incomingItems.length === 0) {
    return {updatedCount: 0, addedCount: 0};
  }

  const nowIso = new Date().toISOString();
  const readTx = db.transaction(STORE_ITEMS, 'readonly');
  const itemReadStore = readTx.objectStore(STORE_ITEMS);

  const existingEntries = await Promise.all(
    incomingItems.map(async (item) => {
      const key = normalizeCode(item.itemCode);
      const existing = (await idbRequest(itemReadStore.get(key))) as StoredItemRecord | undefined;
      return {key, item, existing};
    }),
  );

  let updatedCount = 0;
  let addedCount = 0;

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_ITEMS, STORE_ALIASES], 'readwrite');
    const itemStore = tx.objectStore(STORE_ITEMS);
    const aliasStore = tx.objectStore(STORE_ALIASES);

    for (const {key, item, existing} of existingEntries) {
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
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return {updatedCount, addedCount};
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

  if (isOnline && authTokenGetter()) {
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
            if (byCodeData.status === 'found' && byCodeData.item && byCodeData.dataSource === 'live') {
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
                dataSource: 'live',
                syncChange: isNewItem ? 'added' : isUpdated ? 'updated' : 'unchanged',
              };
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
  if (isOnline && authTokenGetter()) {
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
      // Fall back to offline cached report below
    }
  }

  try {
    const snapshot = await getCachedAdminUsersSnapshot(user);
    const userBranch = (user.storeBranch || 'Head Office / Unassigned').trim();
    const isAdmin = user.role === 'admin';
    const ownUsers = snapshot.users.filter((u) => {
      const b = (u.storeBranch || '').trim().toLowerCase();
      return isAdmin ? true : b === userBranch.toLowerCase();
    });
    const branches = isAdmin
      ? Array.from(new Set([...snapshot.branches, userBranch].filter(Boolean)))
      : [userBranch];

    const shops = branches.map((branch) => {
      const members = ownUsers.filter(
        (u) => (u.storeBranch || '').trim().toLowerCase() === branch.toLowerCase(),
      );
      return {
        storeBranch: branch,
        userCount: members.length,
        approvedUserCount: members.filter((m) => m.status === 'approved').length,
        pendingUserCount: members.filter((m) => m.status === 'pending').length,
        totalSignIns: members.reduce((acc, m) => acc + (m.signInCount ?? 0), 0),
        totalUses: members.reduce((acc, m) => acc + (m.useCount ?? m.signInCount ?? 0), 0),
        totalLookups: 0,
        totalBarcodesLinked: 0,
        lastActivityAt: '',
        recentLookups: [],
      };
    });

    const stats = snapshot.appUsage ?? {
      totalUses: user.useCount ?? 0,
      totalLookups: 0,
      totalSignIns: user.signInCount ?? 0,
      updatedAt: new Date().toISOString(),
    };

    return {
      scope: isAdmin ? 'all' : 'shop',
      userBranch,
      companyUsage: stats,
      companyTotalBranchesActive: Math.max(1, shops.filter((s) => s.approvedUserCount > 0).length),
      companyTotalLookups: stats.totalLookups,
      companyTotalBarcodesLinked: 0,
      shops,
      generatedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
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

    if (!authTokenGetter() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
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

        if (statusData.version && statusData.version !== currentSeedVersion) {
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

    // Two-way barcode sync before batch item sync so new barcodes are shared and pulled
    const {updatedFromServer: barcodeUpdates, missingItemCodes} = await syncBarcodesWithServer(db);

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

// --- Offline & Online Remembered Credentials + Signup History ---

function randomSaltHex(): string {
  const bytes = new Uint8Array(16);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function legacySaltedDigest(password: string, salt: string): string {
  // Pure JS fallback only used on legacy non-HTTPS WebViews without crypto.subtle
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const input = `${salt}:${password}:${salt}`;
  for (let round = 0; round < 64; round += 1) {
    for (let i = 0; i < input.length; i += 1) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ (ch + round), 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (ch + i + round), 0x85ebca6b) >>> 0;
    }
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

async function computeOfflineVerifier(
  password: string,
  saltHex: string,
  preferredAlgo?: 'pbkdf2-sha256' | 'fnv1a-salted',
): Promise<{verifier: string; algo: 'pbkdf2-sha256' | 'fnv1a-salted'}> {
  if (
    preferredAlgo !== 'fnv1a-salted' &&
    typeof window !== 'undefined' &&
    window.crypto?.subtle &&
    typeof TextEncoder !== 'undefined'
  ) {
    try {
      const encoder = new TextEncoder();
      const keyMaterial = await window.crypto.subtle.importKey(
        'raw',
        encoder.encode(password),
        'PBKDF2',
        false,
        ['deriveBits'],
      );
      const saltBytes = encoder.encode(saltHex);
      const derived = await window.crypto.subtle.deriveBits(
        {
          name: 'PBKDF2',
          salt: saltBytes,
          iterations: 100000,
          hash: 'SHA-256',
        },
        keyMaterial,
        256,
      );
      const hex = Array.from(new Uint8Array(derived), (b) => b.toString(16).padStart(2, '0')).join('');
      return {verifier: hex, algo: 'pbkdf2-sha256'};
    } catch {
      // Fallback for restricted WebViews
    }
  }
  return {verifier: legacySaltedDigest(password, saltHex), algo: 'fnv1a-salted'};
}

function constantTimeHexMatch(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function saveRememberedLogin(
  user: AuthUser,
  passwordPlaintext?: string,
): Promise<void> {
  try {
    const db = await openDatabase();
    const normUsername = user.username.trim().toLowerCase();
    const existingTx = db.transaction(STORE_AUTH_RECORDS, 'readonly');
    const existing = (await idbRequest(
      existingTx.objectStore(STORE_AUTH_RECORDS).get(normUsername),
    )) as StoredRememberedAuthRecord | undefined;

    let offlineSalt = existing?.offlineSalt;
    let offlineVerifier = existing?.offlineVerifier;
    let verifierAlgo = existing?.verifierAlgo;

    if (passwordPlaintext) {
      offlineSalt = randomSaltHex();
      const derived = await computeOfflineVerifier(passwordPlaintext, offlineSalt);
      offlineVerifier = derived.verifier;
      verifierAlgo = derived.algo;
    }

    const now = new Date().toISOString();
    const record: StoredRememberedAuthRecord = {
      username: normUsername,
      email: (user.email || '').trim().toLowerCase(),
      user: {
        ...user,
        username: normUsername,
        hasSignedInBefore: true,
      },
      hasSignedInBefore: true,
      activeSession: user.status === 'approved',
      signedOutExplicitly: false,
      offlineSalt,
      offlineVerifier,
      verifierAlgo,
      lastSignedInAt: now,
      lastVerifiedOnlineAt: now,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_AUTH_RECORDS, STORE_META, STORE_SIGNUP_HISTORY], 'readwrite');
      tx.objectStore(STORE_AUTH_RECORDS).put(record);
      if (user.status === 'approved') {
        tx.objectStore(STORE_META).put({
          key: META_ACTIVE_AUTH_USER,
          value: normUsername,
        } satisfies MetaRecord);
      }
      if (user.role === 'user') {
        tx.objectStore(STORE_SIGNUP_HISTORY).put({
          username: normUsername,
          email: (user.email || '').trim().toLowerCase(),
          fullName: user.fullName,
          storeBranch: user.storeBranch || '',
          status: user.status,
          submittedAt: user.createdAt || now,
          updatedAt: now,
        } satisfies LocalSignupRecord);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore storage errors in restricted browsing contexts
  }
}

export async function saveSignedUpUserCredentials(
  user: {
    id?: string;
    username: string;
    email?: string;
    fullName: string;
    storeBranch?: string;
    role?: UserRole;
    status: UserStatus;
    createdAt?: string;
  },
  passwordPlaintext?: string,
): Promise<void> {
  try {
    const normUsername = user.username.trim().toLowerCase();
    if (!normUsername) return;
    const db = await openDatabase();
    const existingTx = db.transaction(STORE_AUTH_RECORDS, 'readonly');
    const existing = (await idbRequest(
      existingTx.objectStore(STORE_AUTH_RECORDS).get(normUsername),
    )) as StoredRememberedAuthRecord | undefined;

    let offlineSalt = existing?.offlineSalt;
    let offlineVerifier = existing?.offlineVerifier;
    let verifierAlgo = existing?.verifierAlgo;

    if (passwordPlaintext) {
      offlineSalt = randomSaltHex();
      const derived = await computeOfflineVerifier(passwordPlaintext, offlineSalt);
      offlineVerifier = derived.verifier;
      verifierAlgo = derived.algo;
    }

    const now = new Date().toISOString();
    const cleanEmail = (user.email ?? existing?.email ?? '').trim().toLowerCase();
    const cleanBranch = (user.storeBranch ?? existing?.user.storeBranch ?? '').trim();
    const role: UserRole = user.role ?? existing?.user.role ?? 'user';

    const record: StoredRememberedAuthRecord = {
      username: normUsername,
      email: cleanEmail,
      user: {
        id: user.id || existing?.user.id || `local-${normUsername}`,
        username: normUsername,
        email: cleanEmail,
        fullName: user.fullName.trim() || existing?.user.fullName || normUsername,
        storeBranch: cleanBranch || undefined,
        role,
        status: user.status,
        createdAt: user.createdAt || existing?.user.createdAt || now,
        updatedAt: now,
        hasSignedInBefore: existing?.hasSignedInBefore ?? false,
      },
      hasSignedInBefore: existing?.hasSignedInBefore ?? false,
      activeSession: user.status === 'approved' ? (existing?.activeSession ?? false) : false,
      signedOutExplicitly: existing?.signedOutExplicitly ?? false,
      offlineSalt,
      offlineVerifier,
      verifierAlgo,
      lastSignedInAt: existing?.lastSignedInAt || now,
      lastVerifiedOnlineAt: now,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_AUTH_RECORDS, STORE_SIGNUP_HISTORY], 'readwrite');
      tx.objectStore(STORE_AUTH_RECORDS).put(record);
      if (role === 'user') {
        tx.objectStore(STORE_SIGNUP_HISTORY).put({
          username: normUsername,
          email: cleanEmail,
          fullName: record.user.fullName,
          storeBranch: cleanBranch,
          status: user.status,
          submittedAt: record.user.createdAt || now,
          updatedAt: now,
        } satisfies LocalSignupRecord);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore storage errors in restricted browsing contexts
  }
}

export async function syncUsersStatusesToLocalAuthStore(serverUsers: AuthUser[]): Promise<void> {
  if (!Array.isArray(serverUsers) || serverUsers.length === 0) return;
  try {
    const db = await openDatabase();
    const byUsername = new Map<string, AuthUser>();
    for (const u of serverUsers) {
      if (u?.username) {
        byUsername.set(u.username.trim().toLowerCase(), u);
      }
    }

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_AUTH_RECORDS, STORE_SIGNUP_HISTORY, STORE_META], 'readwrite');
      const authStore = tx.objectStore(STORE_AUTH_RECORDS);
      const signupStore = tx.objectStore(STORE_SIGNUP_HISTORY);
      const now = new Date().toISOString();

      const authReq = authStore.getAll();
      authReq.onsuccess = () => {
        const records = (authReq.result as StoredRememberedAuthRecord[]) || [];
        for (const rec of records) {
          const match = byUsername.get(rec.username.toLowerCase());
          if (match) {
            const isRejected = match.status === 'rejected';
            authStore.put({
              ...rec,
              email: (match.email || rec.email).trim().toLowerCase(),
              activeSession: match.status === 'approved' ? rec.activeSession : false,
              hasSignedInBefore: isRejected ? false : rec.hasSignedInBefore,
              offlineSalt: isRejected ? undefined : rec.offlineSalt,
              offlineVerifier: isRejected ? undefined : rec.offlineVerifier,
              verifierAlgo: isRejected ? undefined : rec.verifierAlgo,
              user: {
                ...rec.user,
                ...match,
                username: match.username.toLowerCase(),
                hasSignedInBefore: isRejected ? false : rec.hasSignedInBefore,
              },
              lastVerifiedOnlineAt: now,
            } satisfies StoredRememberedAuthRecord);
            if (match.status !== 'approved' && rec.activeSession) {
              tx.objectStore(STORE_META).delete(META_ACTIVE_AUTH_USER);
            }
          }
        }
      };

      const signupReq = signupStore.getAll();
      signupReq.onsuccess = () => {
        const signups = (signupReq.result as LocalSignupRecord[]) || [];
        for (const s of signups) {
          const match = byUsername.get(s.username.toLowerCase());
          if (match && s.status !== match.status) {
            signupStore.put({
              ...s,
              email: (match.email || s.email).trim().toLowerCase(),
              fullName: match.fullName || s.fullName,
              storeBranch: match.storeBranch || s.storeBranch,
              status: match.status,
              updatedAt: now,
            } satisfies LocalSignupRecord);
          }
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore storage errors
  }
}

export async function getRememberedActiveSession(): Promise<AuthUser | null> {
  try {
    const db = await openDatabase();
    const activeUsername = await getMeta<string>(db, META_ACTIVE_AUTH_USER);
    if (activeUsername) {
      const tx = db.transaction(STORE_AUTH_RECORDS, 'readonly');
      const rec = (await idbRequest(
        tx.objectStore(STORE_AUTH_RECORDS).get(activeUsername.toLowerCase()),
      )) as StoredRememberedAuthRecord | undefined;
      if (
        rec &&
        rec.activeSession &&
        !rec.signedOutExplicitly &&
        rec.hasSignedInBefore &&
        rec.user.status === 'approved'
      ) {
        return rec.user;
      }
    }

    const txAll = db.transaction(STORE_AUTH_RECORDS, 'readonly');
    const all = (await idbRequest(
      txAll.objectStore(STORE_AUTH_RECORDS).getAll(),
    )) as StoredRememberedAuthRecord[];
    const activeMatches = all
      .filter(
        (r) =>
          r.activeSession &&
          !r.signedOutExplicitly &&
          r.hasSignedInBefore &&
          r.user.status === 'approved',
      )
      .sort((a, b) => b.lastSignedInAt.localeCompare(a.lastSignedInAt));
    return activeMatches[0]?.user ?? null;
  } catch {
    return null;
  }
}

export async function getRememberedAuthSummary(
  identifier?: string,
): Promise<RememberedAuthSummary | null> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_AUTH_RECORDS, 'readonly');
    const all = (await idbRequest(
      tx.objectStore(STORE_AUTH_RECORDS).getAll(),
    )) as StoredRememberedAuthRecord[];
    const approved = all
      .filter(
        (r) =>
          r.user.status === 'approved' &&
          (r.hasSignedInBefore || Boolean(r.offlineSalt && r.offlineVerifier)),
      )
      .sort((a, b) => b.lastSignedInAt.localeCompare(a.lastSignedInAt));

    const norm = (identifier || '').trim().toLowerCase();
    const match = norm
      ? approved.find((r) => r.username === norm || (r.email && r.email === norm))
      : approved[0];
    if (!match) return null;

    return {
      username: match.user.username,
      email: match.user.email,
      fullName: match.user.fullName,
      storeBranch: match.user.storeBranch,
      role: match.user.role,
      status: match.user.status,
      hasSignedInBefore: match.hasSignedInBefore,
      hasOfflineVerifier: Boolean(match.offlineSalt && match.offlineVerifier),
      lastSignedInAt: match.lastSignedInAt,
    };
  } catch {
    return null;
  }
}

export async function verifyRememberedOfflineLogin(
  identifier: string,
  password: string,
): Promise<{ok: true; user: AuthUser} | {ok: false; reason: string}> {
  const norm = identifier.trim().toLowerCase();
  if (!norm || !password) {
    return {ok: false, reason: 'Enter your username/email and password.'};
  }

  try {
    const db = await openDatabase();
    const tx = db.transaction([STORE_AUTH_RECORDS, STORE_SIGNUP_HISTORY], 'readonly');
    const all = (await idbRequest(
      tx.objectStore(STORE_AUTH_RECORDS).getAll(),
    )) as StoredRememberedAuthRecord[];
    const match = all.find((r) => r.username === norm || (r.email && r.email === norm));

    if (!match) {
      const signups = (await idbRequest(
        tx.objectStore(STORE_SIGNUP_HISTORY).getAll(),
      )) as LocalSignupRecord[];
      const localSignup = signups.find((r) => r.username === norm || (r.email && r.email === norm));
      if (localSignup?.status === 'pending') {
        return {
          ok: false,
          reason: 'Your signup is still awaiting administrator approval.',
        };
      }
      if (localSignup?.status === 'suspended') {
        return {
          ok: false,
          reason: 'Your account is marked as suspended. Contact your administrator.',
        };
      }
      if (localSignup?.status === 'rejected') {
        return {
          ok: false,
          reason: 'Your signup request was cancelled by the administrator.',
        };
      }
      return {
        ok: false,
        reason:
          'You are offline and this account has not been synced on this device yet. Connect to the internet once after approval to sync credentials.',
      };
    }

    if (match.user.status !== 'approved') {
      return {
        ok: false,
        reason:
          match.user.status === 'suspended'
            ? 'Your account is marked as suspended. Contact your administrator.'
            : match.user.status === 'rejected'
              ? 'Your signup request was cancelled by the administrator.'
              : 'Your signup is still awaiting administrator approval.',
      };
    }

    if (!match.offlineSalt || !match.offlineVerifier) {
      return {
        ok: false,
        reason: 'Offline credential verifier unavailable. Connect once to refresh login.',
      };
    }

    const derived = await computeOfflineVerifier(
      password,
      match.offlineSalt,
      match.verifierAlgo,
    );
    if (!constantTimeHexMatch(derived.verifier, match.offlineVerifier)) {
      return {ok: false, reason: 'Incorrect offline password for remembered account.'};
    }

    const now = new Date().toISOString();
    const updatedUser: AuthUser = {
      ...match.user,
      hasSignedInBefore: true,
    };
    const updated: StoredRememberedAuthRecord = {
      ...match,
      hasSignedInBefore: true,
      activeSession: true,
      signedOutExplicitly: false,
      lastSignedInAt: now,
      user: updatedUser,
    };

    await new Promise<void>((resolve, reject) => {
      const writeTx = db.transaction(
        [STORE_AUTH_RECORDS, STORE_META, STORE_SIGNUP_HISTORY],
        'readwrite',
      );
      writeTx.objectStore(STORE_AUTH_RECORDS).put(updated);
      writeTx.objectStore(STORE_META).put({
        key: META_ACTIVE_AUTH_USER,
        value: updated.username,
      } satisfies MetaRecord);
      if (updatedUser.role === 'user') {
        writeTx.objectStore(STORE_SIGNUP_HISTORY).put({
          username: updated.username,
          email: updated.email,
          fullName: updatedUser.fullName,
          storeBranch: updatedUser.storeBranch || '',
          status: updatedUser.status,
          submittedAt: updatedUser.createdAt || now,
          updatedAt: now,
        } satisfies LocalSignupRecord);
      }
      writeTx.oncomplete = () => resolve();
      writeTx.onerror = () => reject(writeTx.error);
    });

    return {ok: true, user: updatedUser};
  } catch {
    return {ok: false, reason: 'Unable to check offline login store on this device.'};
  }
}

export async function markRememberedSignedOut(username?: string): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_AUTH_RECORDS, STORE_META], 'readwrite');
      const authStore = tx.objectStore(STORE_AUTH_RECORDS);
      const metaStore = tx.objectStore(STORE_META);
      metaStore.delete(META_ACTIVE_AUTH_USER);

      const norm = (username || '').trim().toLowerCase();
      if (norm) {
        const req = authStore.get(norm);
        req.onsuccess = () => {
          const existing = req.result as StoredRememberedAuthRecord | undefined;
          if (existing) {
            authStore.put({
              ...existing,
              activeSession: false,
              signedOutExplicitly: true,
            } satisfies StoredRememberedAuthRecord);
          }
        };
      } else {
        const req = authStore.getAll();
        req.onsuccess = () => {
          const all = (req.result as StoredRememberedAuthRecord[]) || [];
          for (const rec of all) {
            if (rec.activeSession) {
              authStore.put({
                ...rec,
                activeSession: false,
                signedOutExplicitly: true,
              } satisfies StoredRememberedAuthRecord);
            }
          }
        };
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore storage errors
  }
}

export async function updateRememberedUserStatus(
  identifier: string,
  status: UserStatus,
): Promise<void> {
  try {
    const norm = identifier.trim().toLowerCase();
    if (!norm) return;
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_AUTH_RECORDS, STORE_META], 'readwrite');
      const authStore = tx.objectStore(STORE_AUTH_RECORDS);
      const req = authStore.getAll();
      req.onsuccess = () => {
        const all = (req.result as StoredRememberedAuthRecord[]) || [];
        const isRejected = status === 'rejected';
        for (const rec of all) {
          if (rec.username === norm || (rec.email && rec.email === norm)) {
            authStore.put({
              ...rec,
              activeSession: status === 'approved' ? rec.activeSession : false,
              hasSignedInBefore: isRejected ? false : rec.hasSignedInBefore,
              offlineSalt: isRejected ? undefined : rec.offlineSalt,
              offlineVerifier: isRejected ? undefined : rec.offlineVerifier,
              verifierAlgo: isRejected ? undefined : rec.verifierAlgo,
              user: {
                ...rec.user,
                status,
                hasSignedInBefore: isRejected ? false : rec.user.hasSignedInBefore,
                updatedAt: new Date().toISOString(),
              },
            } satisfies StoredRememberedAuthRecord);
            if (status !== 'approved') {
              tx.objectStore(STORE_META).delete(META_ACTIVE_AUTH_USER);
            }
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore storage errors
  }
}

export async function removeUserFromLocalAuthStore(identifier: string): Promise<void> {
  const norm = identifier.trim().toLowerCase();
  if (!norm) return;
  try {
    const db = await openDatabase();
    const activeUsername = await getMeta<string>(db, META_ACTIVE_AUTH_USER);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_AUTH_RECORDS, STORE_SIGNUP_HISTORY, STORE_META], 'readwrite');
      const authStore = tx.objectStore(STORE_AUTH_RECORDS);
      const signupStore = tx.objectStore(STORE_SIGNUP_HISTORY);

      const authReq = authStore.getAll();
      authReq.onsuccess = () => {
        const all = (authReq.result as StoredRememberedAuthRecord[]) || [];
        for (const rec of all) {
          if (rec.username === norm || (rec.email && rec.email === norm)) {
            authStore.delete(rec.username);
            if (activeUsername && activeUsername.toLowerCase() === rec.username.toLowerCase()) {
              tx.objectStore(STORE_META).delete(META_ACTIVE_AUTH_USER);
            }
          }
        }
      };

      const signupReq = signupStore.getAll();
      signupReq.onsuccess = () => {
        const signups = (signupReq.result as LocalSignupRecord[]) || [];
        for (const s of signups) {
          if (s.username === norm || (s.email && s.email === norm)) {
            signupStore.delete(s.username);
          }
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore storage errors
  }
}

export async function saveLocalSignupRecord(
  record: Omit<LocalSignupRecord, 'submittedAt' | 'updatedAt'> & {
    submittedAt?: string;
    updatedAt?: string;
  },
): Promise<void> {
  try {
    const db = await openDatabase();
    const now = new Date().toISOString();
    const normUsername = record.username.trim().toLowerCase();
    if (!normUsername) return;
    const clean: LocalSignupRecord = {
      username: normUsername,
      email: record.email.trim().toLowerCase(),
      fullName: record.fullName.trim(),
      storeBranch: record.storeBranch.trim(),
      status: record.status,
      submittedAt: record.submittedAt || now,
      updatedAt: record.updatedAt || now,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SIGNUP_HISTORY, 'readwrite');
      tx.objectStore(STORE_SIGNUP_HISTORY).put(clean);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore storage errors
  }
}

export async function getLatestLocalSignupRecord(): Promise<LocalSignupRecord | null> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_SIGNUP_HISTORY, 'readonly');
    const all = (await idbRequest(
      tx.objectStore(STORE_SIGNUP_HISTORY).getAll(),
    )) as LocalSignupRecord[];
    if (all.length === 0) return null;
    all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return all[0];
  } catch {
    return null;
  }
}

export async function findLocalSignupRecord(identifier: string): Promise<LocalSignupRecord | null> {
  const norm = identifier.trim().toLowerCase();
  if (!norm) return null;
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_SIGNUP_HISTORY, 'readonly');
    const all = (await idbRequest(
      tx.objectStore(STORE_SIGNUP_HISTORY).getAll(),
    )) as LocalSignupRecord[];
    return all.find((r) => r.username === norm || (r.email && r.email === norm)) ?? null;
  } catch {
    return null;
  }
}

export async function updateLocalSignupStatus(
  identifier: string,
  status: UserStatus,
): Promise<void> {
  const norm = identifier.trim().toLowerCase();
  if (!norm) return;
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SIGNUP_HISTORY, 'readwrite');
      const store = tx.objectStore(STORE_SIGNUP_HISTORY);
      const req = store.getAll();
      req.onsuccess = () => {
        const all = (req.result as LocalSignupRecord[]) || [];
        for (const rec of all) {
          if (rec.username === norm || (rec.email && rec.email === norm)) {
            store.put({
              ...rec,
              status,
              updatedAt: new Date().toISOString(),
            } satisfies LocalSignupRecord);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore storage errors
  }
}

// --- Offline Admin User Control Cache & Sync Queue ---

export async function getCachedAdminUsersSnapshot(
  currentAdminUser?: AuthUser | null,
): Promise<AdminUsersCachePayload> {
  try {
    const db = await openDatabase();
    const cached = await getMeta<AdminUsersCachePayload>(db, META_ADMIN_USERS_CACHE);

    // Always merge remembered local accounts & local signup records so new local signups are visible offline
    const tx = db.transaction([STORE_AUTH_RECORDS, STORE_SIGNUP_HISTORY, STORE_META], 'readonly');
    const authRecords = (await idbRequest(
      tx.objectStore(STORE_AUTH_RECORDS).getAll(),
    )) as StoredRememberedAuthRecord[];
    const signupRecords = (await idbRequest(
      tx.objectStore(STORE_SIGNUP_HISTORY).getAll(),
    )) as LocalSignupRecord[];
    const metaList = (await idbRequest(tx.objectStore(STORE_META).getAll())) as MetaRecord[];
    const metaMap = new Map(metaList.map((m) => [m.key, m.value]));

    const userMap = new Map<string, AuthUser>();
    if (cached && Array.isArray(cached.users)) {
      for (const u of cached.users) {
        if (u?.username) {
          userMap.set(u.username.toLowerCase(), u);
        }
      }
    }
    if (currentAdminUser) {
      userMap.set(currentAdminUser.username.toLowerCase(), currentAdminUser);
    }
    for (const rec of authRecords) {
      const key = rec.user?.username?.toLowerCase();
      if (!key) continue;
      const existing = userMap.get(key);
      if (!existing || (rec.user.updatedAt && (!existing.updatedAt || rec.user.updatedAt > existing.updatedAt))) {
        userMap.set(key, existing ? {...existing, ...rec.user, id: existing.id || rec.user.id} : rec.user);
      }
    }
    for (const s of signupRecords) {
      const key = s.username.toLowerCase();
      const existing = userMap.get(key);
      if (!existing) {
        userMap.set(key, {
          id: `local-${key}`,
          username: s.username,
          email: s.email,
          fullName: s.fullName,
          storeBranch: s.storeBranch,
          role: 'user',
          status: s.status,
          createdAt: s.submittedAt,
          updatedAt: s.updatedAt,
          signInCount: 0,
        });
      } else if (s.updatedAt && (!existing.updatedAt || s.updatedAt > existing.updatedAt)) {
        userMap.set(key, {
          ...existing,
          status: s.status,
          updatedAt: s.updatedAt,
        });
      }
    }

    const users = Array.from(userMap.values());
    const branches = Array.from(
      new Set([
        ...(cached?.branches ?? []),
        ...users.map((u) => (u.storeBranch || '').trim()).filter(Boolean),
      ]),
    ).sort((a, b) => a.localeCompare(b));

    const serverUses = Number(metaMap.get(META_SERVER_TOTAL_USES) ?? 0);
    const localUses = Number(metaMap.get(META_LOCAL_APP_USES) ?? 0);
    const pendingUses = Number(metaMap.get(META_PENDING_USAGE_USES) ?? 0);
    const totalUses = Math.max(localUses, serverUses + pendingUses);
    const fallbackAppUsage: AppUsageStats | null =
      totalUses > 0
        ? {
            totalUses,
            totalLookups:
              Number(metaMap.get(META_SERVER_TOTAL_LOOKUPS) ?? 0) +
              Number(metaMap.get(META_PENDING_USAGE_LOOKUPS) ?? 0),
            totalSignIns: Number(metaMap.get(META_SERVER_TOTAL_SIGNINS) ?? 0),
            updatedAt: new Date().toISOString(),
          }
        : null;

    return {
      users,
      branches,
      appUsage: cached?.appUsage ?? fallbackAppUsage,
      isEphemeralServerless: Boolean(cached?.isEphemeralServerless),
      cachedAt: cached?.cachedAt || new Date().toISOString(),
    };
  } catch {
    return {
      users: currentAdminUser ? [currentAdminUser] : [],
      branches: [],
      appUsage: null,
      isEphemeralServerless: false,
      cachedAt: new Date().toISOString(),
    };
  }
}

export async function saveCachedAdminUsersSnapshot(
  payload: AdminUsersCachePayload,
): Promise<void> {
  try {
    const db = await openDatabase();
    await setMetaEntries(db, [[META_ADMIN_USERS_CACHE, payload]]);
  } catch {
    // Ignore storage errors
  }
}

export async function getPendingAdminOps(): Promise<AdminPendingOp[]> {
  try {
    const db = await openDatabase();
    const list = await getMeta<AdminPendingOp[]>(db, META_ADMIN_PENDING_OPS);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function enqueuePendingAdminOp(op: AdminPendingOp): Promise<AdminPendingOp[]> {
  try {
    const db = await openDatabase();
    const existing = await getPendingAdminOps();
    let next = [...existing];

    if (op.type === 'update') {
      const createIdx = next.findIndex((item) => item.type === 'create' && item.tempId === op.userId);
      if (createIdx >= 0 && next[createIdx].type === 'create') {
        next[createIdx] = {
          ...next[createIdx],
          payload: {
            ...next[createIdx].payload,
            ...op.payload,
          },
        };
      } else {
        next.push(op);
      }
    } else if (op.type === 'reset_password') {
      const createIdx = next.findIndex((item) => item.type === 'create' && item.tempId === op.userId);
      if (createIdx >= 0 && next[createIdx].type === 'create') {
        next[createIdx] = {
          ...next[createIdx],
          payload: {
            ...next[createIdx].payload,
            password: op.payload.newPassword,
          },
        };
      } else {
        next.push(op);
      }
    } else if (op.type === 'delete') {
      const hadUnsyncedCreate = next.some(
        (item) => item.type === 'create' && item.tempId === op.userId,
      );
      if (hadUnsyncedCreate) {
        next = next.filter(
          (item) =>
            !(
              (item.type === 'create' && item.tempId === op.userId) ||
              (item.type !== 'create' && item.userId === op.userId)
            ),
        );
      } else {
        next = next.filter((item) => !(item.type !== 'create' && item.userId === op.userId));
        next.push(op);
      }
    } else {
      next.push(op);
    }

    await setMetaEntries(db, [[META_ADMIN_PENDING_OPS, next]]);
    return next;
  } catch {
    return [];
  }
}

export async function syncPendingAdminOps(): Promise<{
  syncedCount: number;
  failedCount: number;
  remainingCount: number;
  lastError?: string;
}> {
  if ((typeof navigator !== 'undefined' && !navigator.onLine) || !authTokenGetter()) {
    const current = await getPendingAdminOps();
    return {syncedCount: 0, failedCount: 0, remainingCount: current.length};
  }

  const db = await openDatabase();
  let queue = await getPendingAdminOps();
  if (queue.length === 0) {
    return {syncedCount: 0, failedCount: 0, remainingCount: 0};
  }

  let syncedCount = 0;
  let failedCount = 0;
  let lastError: string | undefined;
  const remaining: AdminPendingOp[] = [];
  const tempIdMap = new Map<string, string>();

  for (let i = 0; i < queue.length; i += 1) {
    const rawOp = queue[i];
    const resolvedUserId =
      rawOp.type !== 'create' ? (tempIdMap.get(rawOp.userId) ?? rawOp.userId) : undefined;

    try {
      let res: Response;
      if (rawOp.type === 'create') {
        res = await authedFetch('/api/admin/users', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(rawOp.payload),
          skipUnauthorizedRedirect: true,
        });
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as {user?: AuthUser};
          if (body.user?.id) {
            tempIdMap.set(rawOp.tempId, body.user.id);
          }
          syncedCount += 1;
          continue;
        }
      } else if (rawOp.type === 'update' && resolvedUserId) {
        res = await authedFetch(`/api/admin/users/${encodeURIComponent(resolvedUserId)}`, {
          method: 'PATCH',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(rawOp.payload),
          skipUnauthorizedRedirect: true,
        });
        if (res.ok) {
          syncedCount += 1;
          continue;
        }
      } else if (rawOp.type === 'reset_password' && resolvedUserId) {
        res = await authedFetch(
          `/api/admin/users/${encodeURIComponent(resolvedUserId)}/reset-password`,
          {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(rawOp.payload),
            skipUnauthorizedRedirect: true,
          },
        );
        if (res.ok) {
          syncedCount += 1;
          continue;
        }
      } else if (rawOp.type === 'delete' && resolvedUserId) {
        res = await authedFetch(`/api/admin/users/${encodeURIComponent(resolvedUserId)}`, {
          method: 'DELETE',
          skipUnauthorizedRedirect: true,
        });
        if (res.ok || res.status === 404) {
          syncedCount += 1;
          continue;
        }
      } else {
        continue;
      }

      // Drop unrecoverable 4xx client validation/conflict ops so they don't block the queue forever
      const errBody = (await res.json().catch(() => ({}))) as {message?: string};
      lastError = errBody.message || `HTTP ${res.status}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 429) {
        failedCount += 1;
        continue;
      }

      remaining.push(rawOp, ...queue.slice(i + 1));
      break;
    } catch {
      remaining.push(rawOp, ...queue.slice(i + 1));
      lastError = 'Network interrupted while syncing offline admin changes.';
      break;
    }
  }

  await setMetaEntries(db, [[META_ADMIN_PENDING_OPS, remaining]]);
  return {
    syncedCount,
    failedCount,
    remainingCount: remaining.length,
    lastError,
  };
}

