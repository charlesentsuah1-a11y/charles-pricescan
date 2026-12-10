import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';
import zlib from 'zlib';
import {
  type AuthenticatedRequest,
  createAuthRouter,
  ensureAuthStoreLoadedAsync,
  getAppUsageSummary,
  getScopedShopReports,
  isTrustedOriginUrl,
  recordAppUsageEvent,
  recordOfflineShopLookups,
  recordShopBarcodeLinkEvent,
  recordShopLookupDetail,
  requireApprovedUser,
} from './server/auth.ts';
import {
  getActivePersistenceMode,
  readLocalOrTmpJson,
  readRemoteJson,
  writeLocalOrTmpJson,
  writeRemoteJson,
} from './server/remoteStore.ts';
import type {
  BarcodeSyncResponse,
  CatalogItem,
  CatalogSeedPayload,
  LookupResponse,
  SyncStatusResponse,
} from './src/types/catalog.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const UPSTREAM_HOST = ['item', 'melcom', 'com'].join('.');
const DEFAULT_UPSTREAM_LOOKUP_URL = `http://${UPSTREAM_HOST}/postfolder/ajaxpost.php`;
const INTERNAL_PORTAL_REFERER = `http://${UPSTREAM_HOST}/`;
const PUBLIC_SOURCE_LABEL = 'Company Live Catalog';
const BARCODE_PATTERN = /^[A-Z0-9\-_./]{1,64}$/;

const BARCODE_STORE_PATH = path.resolve(__dirname, 'data/barcode_mappings.json');
const BARCODE_STORE_OPTIONS = {
  primaryFilePath: BARCODE_STORE_PATH,
  bundledSeedPaths: [path.resolve(process.cwd(), 'data/barcode_mappings.json')],
  tmpFileName: 'barcode_mappings.json',
  kvKey: 'demaadi:barcode_mappings',
  githubDefaultPath: process.env.GITHUB_BARCODES_PATH?.trim() || 'data/barcode_mappings.json',
};

interface EmbeddedCatalogCache {
  version: string;
  count: number;
  byCode: Map<string, CatalogItem>;
  rawJson: string;
  gzippedJson: Buffer;
}

interface PersistedBarcodeStore {
  version: number;
  updatedAt: string;
  byItemCode: Record<string, string[]>;
}

let cachedCatalog: EmbeddedCatalogCache | null = null;
let barcodeStoreLoaded = false;
const itemCodeToBarcodes = new Map<string, string[]>();
const barcodeToItemCode = new Map<string, string>();

function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase();
}

function isDistinctBarcode(candidate: string, itemCode: string): boolean {
  const normCandidate = normalizeCode(candidate);
  const normItemCode = normalizeCode(itemCode);
  if (!normCandidate || !normItemCode || !BARCODE_PATTERN.test(normCandidate)) {
    return false;
  }
  if (normCandidate === normItemCode) {
    return false;
  }
  const strippedCandidate = normCandidate.replace(/^0+/, '');
  const strippedItemCode = normItemCode.replace(/^0+/, '');
  if (strippedCandidate && strippedCandidate === strippedItemCode) {
    return false;
  }
  return true;
}

function addBarcodeToMemoryMaps(itemCode: string, candidates: string[]): boolean {
  const normItem = normalizeCode(itemCode);
  if (!normItem || !BARCODE_PATTERN.test(normItem)) {
    return false;
  }

  const existing = itemCodeToBarcodes.get(normItem) ?? [];
  const merged = [...existing];
  let changed = false;

  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const normBc = normalizeCode(raw);
    if (!isDistinctBarcode(normBc, normItem)) {
      continue;
    }
    if (!merged.includes(normBc)) {
      merged.push(normBc);
      changed = true;
    }
    if (barcodeToItemCode.get(normBc) !== normItem) {
      barcodeToItemCode.set(normBc, normItem);
      changed = true;
    }
  }

  if (merged.length > 0) {
    itemCodeToBarcodes.set(normItem, merged);
  }
  return changed;
}

function ensureBarcodeStoreLoaded(): void {
  if (barcodeStoreLoaded) {
    return;
  }
  barcodeStoreLoaded = true;

  try {
    const raw = readLocalOrTmpJson(BARCODE_STORE_OPTIONS);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedBarcodeStore>;
      if (parsed.byItemCode && typeof parsed.byItemCode === 'object') {
        for (const [itemCode, list] of Object.entries(parsed.byItemCode)) {
          if (Array.isArray(list)) {
            addBarcodeToMemoryMaps(
              itemCode,
              list.filter((b): b is string => typeof b === 'string'),
            );
          }
        }
      }
    }
  } catch {
    // Ignore malformed persisted barcode map and start clean
  }
}

function buildBarcodePayloadJson(): string {
  const byItemCode: Record<string, string[]> = {};
  for (const [itemCode, barcodes] of itemCodeToBarcodes.entries()) {
    if (barcodes.length > 0) {
      byItemCode[itemCode] = barcodes;
    }
  }
  const payload: PersistedBarcodeStore = {
    version: 1,
    updatedAt: new Date().toISOString(),
    byItemCode,
  };
  return JSON.stringify(payload);
}

function persistBarcodeStore(): void {
  try {
    writeLocalOrTmpJson(BARCODE_STORE_OPTIONS, buildBarcodePayloadJson());
  } catch {
    // Ignore filesystem write errors in read-only environments
  }
}

let lastBarcodeRemoteSyncAt = 0;

async function ensureBarcodeStoreLoadedAsync(): Promise<void> {
  ensureBarcodeStoreLoaded();
  const mode = getActivePersistenceMode(BARCODE_STORE_OPTIONS.githubDefaultPath);
  if (mode === 'file') {
    return;
  }
  const now = Date.now();
  if (lastBarcodeRemoteSyncAt > 0 && now - lastBarcodeRemoteSyncAt < 30000) {
    return;
  }
  try {
    const raw = await readRemoteJson(BARCODE_STORE_OPTIONS);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedBarcodeStore>;
      if (parsed.byItemCode && typeof parsed.byItemCode === 'object') {
        for (const [itemCode, list] of Object.entries(parsed.byItemCode)) {
          if (Array.isArray(list)) {
            addBarcodeToMemoryMaps(
              itemCode,
              list.filter((b): b is string => typeof b === 'string'),
            );
          }
        }
      }
    }
    lastBarcodeRemoteSyncAt = Date.now();
  } catch {
    // Keep in-memory / local barcode mappings on transient remote error
  }
}

async function persistBarcodeStoreAsync(): Promise<void> {
  try {
    await writeRemoteJson(BARCODE_STORE_OPTIONS, buildBarcodePayloadJson());
    lastBarcodeRemoteSyncAt = Date.now();
  } catch {
    // Keep local/tmp copy
  }
}

function registerItemBarcodes(
  itemCode: string,
  candidates: string[],
  persistImmediately = true,
): boolean {
  ensureBarcodeStoreLoaded();
  const changed = addBarcodeToMemoryMaps(itemCode, candidates);
  if (changed && persistImmediately) {
    persistBarcodeStore();
  }
  return changed;
}

function resolveMappedItemCode(rawQuery: string): string | null {
  ensureBarcodeStoreLoaded();
  const norm = normalizeCode(rawQuery);
  if (!norm) return null;

  const candidates = [norm];
  const stripped = norm.replace(/^0+/, '');
  if (stripped && stripped !== norm) {
    candidates.push(stripped);
  }
  if (/^\d{12}$/.test(norm)) {
    candidates.push(`0${norm}`);
  } else if (/^0\d{12}$/.test(norm)) {
    candidates.push(norm.slice(1));
  }

  for (const candidate of candidates) {
    const mapped = barcodeToItemCode.get(candidate);
    if (mapped) {
      return mapped;
    }
  }
  return null;
}

function enrichItemWithBarcodes(item: CatalogItem): CatalogItem {
  ensureBarcodeStoreLoaded();
  const normItem = normalizeCode(item.itemCode);
  const stored = itemCodeToBarcodes.get(normItem) ?? [];
  const combined: string[] = [];

  const pushUnique = (raw?: string) => {
    if (!raw) return;
    const norm = normalizeCode(raw);
    if (isDistinctBarcode(norm, normItem) && !combined.includes(norm)) {
      combined.push(norm);
    }
  };

  pushUnique(item.barcode);
  if (Array.isArray(item.barcodes)) {
    for (const b of item.barcodes) pushUnique(b);
  }
  for (const b of stored) pushUnique(b);

  if (combined.length === 0) {
    return item;
  }

  return {
    ...item,
    barcode: combined[0],
    barcodes: combined,
  };
}

function buildBarcodeMappingsObject(): {mappings: Record<string, string[]>; totalBarcodes: number} {
  ensureBarcodeStoreLoaded();
  const mappings: Record<string, string[]> = {};
  let totalBarcodes = 0;
  for (const [itemCode, barcodes] of itemCodeToBarcodes.entries()) {
    if (barcodes.length > 0) {
      mappings[itemCode] = [...barcodes];
      totalBarcodes += barcodes.length;
    }
  }
  return {mappings, totalBarcodes};
}

function loadEmbeddedCatalog(): EmbeddedCatalogCache | null {
  if (cachedCatalog) {
    return cachedCatalog;
  }

  ensureBarcodeStoreLoaded();

  const candidatePaths = [
    path.resolve(__dirname, 'data/company_catalog.json'),
    path.resolve(process.cwd(), 'data/company_catalog.json'),
    path.resolve(__dirname, 'public/default-catalog.json'),
    path.resolve(process.cwd(), 'public/default-catalog.json'),
    path.resolve(__dirname, 'dist/default-catalog.json'),
  ];

  for (const filePath of candidatePaths) {
    if (!fs.existsSync(filePath)) {
      continue;
    }
    try {
      const rawJson = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(rawJson) as CatalogSeedPayload;
      const byCode = new Map<string, CatalogItem>();
      if (Array.isArray(parsed.items)) {
        for (const tuple of parsed.items) {
          const [code, itemName, displayArea, sellingPrice, closingQty, rawBarcode] = tuple;
          if (!code) continue;
          const normalizedCode = code.trim().toUpperCase();
          const tupleBarcodes = Array.isArray(rawBarcode)
            ? rawBarcode.filter((b): b is string => typeof b === 'string')
            : typeof rawBarcode === 'string' && rawBarcode.trim()
              ? [rawBarcode]
              : [];
          if (tupleBarcodes.length > 0) {
            addBarcodeToMemoryMaps(normalizedCode, tupleBarcodes);
          }
          const baseItem: CatalogItem = {
            itemCode: normalizedCode,
            itemName: itemName || '',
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
          };
          byCode.set(normalizedCode, enrichItemWithBarcodes(baseItem));
        }
      }
      cachedCatalog = {
        version: parsed.version || 'csv-seed-2',
        count: byCode.size,
        byCode,
        rawJson,
        gzippedJson: zlib.gzipSync(rawJson),
      };
      return cachedCatalog;
    } catch {
      // Ignore malformed catalog candidate
    }
  }

  return null;
}

function resolveSafeLookupUrl(): URL {
  const configured = process.env.COMPANY_LOOKUP_URL?.trim();
  const candidate = configured && configured.length > 0 ? configured : DEFAULT_UPSTREAM_LOOKUP_URL;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return new URL(DEFAULT_UPSTREAM_LOOKUP_URL);
    }
    const host = parsed.hostname.toLowerCase();
    const isBlockedHost =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host);

    if (isBlockedHost) {
      return new URL(DEFAULT_UPSTREAM_LOOKUP_URL);
    }
    return parsed;
  } catch {
    return new URL(DEFAULT_UPSTREAM_LOOKUP_URL);
  }
}

function asCleanString(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value).trim();
}

function mapCatalogRow(
  row: Record<string, unknown>,
  fallbackCode: string,
  persistImmediately = true,
): CatalogItem {
  const itemCode = asCleanString(row['VC_ITEM_CODE']).toUpperCase() || fallbackCode;
  const upstreamBarcodeRaw =
    asCleanString(row['BARCODE']) ||
    asCleanString(row['VC_BARCODE']) ||
    asCleanString(row['ITEM_BARCODE']) ||
    asCleanString(row['BAR_CODE']) ||
    asCleanString(row['EAN']) ||
    asCleanString(row['EAN13']) ||
    asCleanString(row['UPC']) ||
    asCleanString(row['GTIN']);

  const candidateBarcodes: string[] = [];
  if (upstreamBarcodeRaw) {
    for (const part of upstreamBarcodeRaw.split(/[,\s;]+/)) {
      const clean = normalizeCode(part);
      if (isDistinctBarcode(clean, itemCode) && !candidateBarcodes.includes(clean)) {
        candidateBarcodes.push(clean);
      }
    }
  }
  if (isDistinctBarcode(fallbackCode, itemCode) && !candidateBarcodes.includes(normalizeCode(fallbackCode))) {
    candidateBarcodes.push(normalizeCode(fallbackCode));
  }

  if (candidateBarcodes.length > 0) {
    registerItemBarcodes(itemCode, candidateBarcodes, persistImmediately);
  }

  return enrichItemWithBarcodes({
    itemName: asCleanString(row['ITEM_NAME']),
    itemCode,
    barcode: candidateBarcodes[0],
    barcodes: candidateBarcodes.length > 0 ? candidateBarcodes : undefined,
    sellingPrice: asCleanString(row['SELLING_PRICE']),
    promoPrice: asCleanString(row['PROMO_PRICE']),
    department: asCleanString(row['DEPT']),
    packSize: asCleanString(row['PACK_SIZE']),
    type: asCleanString(row['TYPE']),
    grnDate: asCleanString(row['DT_GRN_DATE']),
    penPo: asCleanString(row['PEN_PO']),
    wh: asCleanString(row['WH']),
    shop: asCleanString(row['SHOP']),
    sales: asCleanString(row['SALES']),
    updatedAt: new Date().toISOString(),
    origin: 'live',
  });
}

async function queryUpstreamCatalog(
  queryCode: string,
  persistImmediately = true,
): Promise<LookupResponse> {
  const checkedAt = new Date().toISOString();
  const targetUrl = resolveSafeLookupUrl();
  targetUrl.searchParams.set('itemCode', queryCode);

  try {
    const upstreamResponse = await fetch(targetUrl.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain, */*',
        Referer: INTERNAL_PORTAL_REFERER,
        'X-Requested-With': 'XMLHttpRequest',
        'User-Agent': 'Demaadi-Stock-Query/1.0',
      },
      signal: AbortSignal.timeout(4500),
    });

    const responseText = await upstreamResponse.text();

    if (!upstreamResponse.ok) {
      return {
        status: 'upstream_error',
        queryCode,
        sourceUrl: PUBLIC_SOURCE_LABEL,
        upstreamStatus: upstreamResponse.status,
        message: `Live catalog portal returned HTTP ${upstreamResponse.status}.`,
        checkedAt,
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(responseText);
    } catch {
      return {
        status: 'upstream_error',
        queryCode,
        sourceUrl: PUBLIC_SOURCE_LABEL,
        upstreamStatus: upstreamResponse.status,
        message: 'Live catalog portal returned an unexpected non-JSON response.',
        checkedAt,
      };
    }

    if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object' && parsed[0] !== null) {
      const item = mapCatalogRow(
        parsed[0] as Record<string, unknown>,
        queryCode,
        persistImmediately,
      );
      return {
        status: 'found',
        queryCode,
        sourceUrl: PUBLIC_SOURCE_LABEL,
        upstreamStatus: upstreamResponse.status,
        item,
        checkedAt,
        dataSource: 'live',
      };
    }

    return {
      status: 'not_found',
      queryCode,
      sourceUrl: PUBLIC_SOURCE_LABEL,
      upstreamStatus: upstreamResponse.status,
      message: 'Item not found on the live catalog portal.',
      checkedAt,
    };
  } catch (error) {
    const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return {
      status: 'upstream_error',
      queryCode,
      sourceUrl: PUBLIC_SOURCE_LABEL,
      message: isTimeout
        ? 'Connection to the live catalog portal timed out.'
        : 'Unable to reach the live catalog portal from the server right now.',
      checkedAt,
    };
  }
}

export async function createExpressApp(options?: {
  httpServer?: http.Server;
  enableStaticAndVite?: boolean;
}): Promise<express.Express> {
  ensureBarcodeStoreLoaded();
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({limit: '2mb'}));

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isTrustedOriginUrl(origin, req)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Requested-With, X-Device-Id, X-Client-Mac',
      );
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get(['/health', '/api/health'], (_req, res) => {
    res.json({ok: true, status: 'ready'});
  });

  app.use('/api', createAuthRouter());

  app.get('/api/catalog/lookup', requireApprovedUser, async (req: AuthenticatedRequest, res) => {
    const rawCode = typeof req.query.code === 'string' ? req.query.code : '';
    const queryCode = rawCode.trim().toUpperCase();
    const checkedAt = new Date().toISOString();
    const activeShopBranch = req.authUser?.storeBranch || '';
    const activeUsername = req.authUser?.username || 'staff';

    if (!queryCode || !BARCODE_PATTERN.test(queryCode)) {
      res.status(400).json({
        status: 'upstream_error',
        queryCode,
        sourceUrl: PUBLIC_SOURCE_LABEL,
        message: 'Enter a valid barcode or item code (letters, numbers, -, _, ., / up to 64 characters).',
        checkedAt,
      } satisfies LookupResponse);
      return;
    }

    void recordAppUsageEvent(req.authUser?.id, 'lookup', 1, 1);
    await ensureBarcodeStoreLoadedAsync();

    const recordAndRespond = (payload: LookupResponse) => {
      if (payload.status === 'found' && payload.item && activeShopBranch) {
        recordShopLookupDetail({
          storeBranch: activeShopBranch,
          itemCode: payload.item.itemCode,
          itemName: payload.item.itemName,
          barcode: payload.item.barcode || (queryCode !== payload.item.itemCode ? queryCode : undefined),
          sellingPrice: payload.item.promoPrice || payload.item.sellingPrice,
          shopQty: payload.item.shop,
          dataSource: payload.dataSource ?? 'live',
          username: activeUsername,
        });
      }
      res.json(payload);
    };

    let upstreamResult = await queryUpstreamCatalog(queryCode);
    if (upstreamResult.status === 'found' && upstreamResult.item) {
      if (upstreamResult.item.barcodes && upstreamResult.item.barcodes.length > 0) {
        void persistBarcodeStoreAsync();
      }
      recordAndRespond({
        ...upstreamResult,
        item: enrichItemWithBarcodes(upstreamResult.item),
      });
      return;
    }

    // If not found directly by scanned barcode, check if local barcode registry maps it to an itemCode
    const mappedItemCode = resolveMappedItemCode(queryCode);
    if (upstreamResult.status === 'not_found' && mappedItemCode && mappedItemCode !== queryCode) {
      const mappedUpstream = await queryUpstreamCatalog(mappedItemCode);
      if (mappedUpstream.status === 'found' && mappedUpstream.item) {
        registerItemBarcodes(mappedUpstream.item.itemCode, [queryCode]);
        void persistBarcodeStoreAsync();
        recordAndRespond({
          ...mappedUpstream,
          queryCode,
          item: enrichItemWithBarcodes(mappedUpstream.item),
        });
        return;
      }
      upstreamResult = mappedUpstream;
    }

    // Check UPC-A / EAN-13 leading-zero variant if direct upstream lookup missed
    if (upstreamResult.status === 'not_found') {
      const altVariant = /^\d{12}$/.test(queryCode)
        ? `0${queryCode}`
        : /^0\d{12}$/.test(queryCode)
          ? queryCode.slice(1)
          : null;
      if (altVariant) {
        const altUpstream = await queryUpstreamCatalog(altVariant);
        if (altUpstream.status === 'found' && altUpstream.item) {
          registerItemBarcodes(altUpstream.item.itemCode, [queryCode, altVariant]);
          void persistBarcodeStoreAsync();
          recordAndRespond({
            ...altUpstream,
            queryCode,
            item: enrichItemWithBarcodes(altUpstream.item),
          });
          return;
        }
      }
    }

    // Fall back to server-side embedded catalog snapshot if live upstream didn't return a match
    const catalog = loadEmbeddedCatalog();
    const lookupKey = mappedItemCode || queryCode;
    const fallbackItem = catalog?.byCode.get(queryCode) || catalog?.byCode.get(lookupKey);
    if (fallbackItem && upstreamResult.status === 'upstream_error') {
      recordAndRespond({
        status: 'found',
        queryCode,
        sourceUrl: PUBLIC_SOURCE_LABEL,
        upstreamStatus: upstreamResult.upstreamStatus,
        item: enrichItemWithBarcodes(fallbackItem),
        message: upstreamResult.message,
        checkedAt,
        dataSource: 'database',
      } satisfies LookupResponse);
      return;
    }

    res.json(upstreamResult);
  });

  app.get('/api/catalog/sync-status', requireApprovedUser, async (_req, res) => {
    const catalog = loadEmbeddedCatalog();
    const probe = await queryUpstreamCatalog('170036');
    res.json({
      version: catalog?.version || 'csv-seed-2',
      count: catalog?.count || 0,
      upstreamReachable: probe.status !== 'upstream_error',
      upstreamStatus: probe.upstreamStatus,
      checkedAt: new Date().toISOString(),
    } satisfies SyncStatusResponse);
  });

  app.post('/api/catalog/sync-batch', requireApprovedUser, async (req, res) => {
    const rawCodes = Array.isArray((req.body as {codes?: unknown})?.codes)
      ? ((req.body as {codes: unknown[]}).codes ?? [])
      : [];

    const validCodes = Array.from(
      new Set(
        rawCodes
          .filter((c): c is string => typeof c === 'string')
          .map((c) => c.trim().toUpperCase())
          .filter((c) => BARCODE_PATTERN.test(c)),
      ),
    ).slice(0, 150);

    if (validCodes.length === 0) {
      res.status(400).json({
        items: [],
        notFoundCodes: [],
        errorCodes: [],
        checkedAt: new Date().toISOString(),
      });
      return;
    }

    const items: CatalogItem[] = [];
    const notFoundCodes: string[] = [];
    const errorCodes: string[] = [];

    const CONCURRENCY = 20;
    let index = 0;
    let discoveredBarcodes = false;

    async function worker() {
      while (index < validCodes.length) {
        const currentIndex = index;
        index += 1;
        const code = validCodes[currentIndex];
        const result = await queryUpstreamCatalog(code, false);
        if (result.status === 'found' && result.item) {
          if (result.item.barcodes && result.item.barcodes.length > 0) {
            discoveredBarcodes = true;
          }
          items.push(enrichItemWithBarcodes(result.item));
        } else if (result.status === 'not_found') {
          notFoundCodes.push(code);
        } else {
          errorCodes.push(code);
        }
      }
    }

    await Promise.all(
      Array.from({length: Math.min(CONCURRENCY, validCodes.length)}, () => worker()),
    );

    if (discoveredBarcodes) {
      persistBarcodeStore();
    }

    res.json({
      items,
      notFoundCodes,
      errorCodes,
      checkedAt: new Date().toISOString(),
    });
  });

  app.get('/api/catalog/usage', requireApprovedUser, (req: AuthenticatedRequest, res) => {
    res.json(getAppUsageSummary(req.authUser?.id));
  });

  app.post('/api/catalog/usage/sync', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      const body = req.body as {offlineUsesDelta?: unknown; offlineLookupsDelta?: unknown};
      const rawUses = Number(body?.offlineUsesDelta ?? 0);
      const rawLookups = Number(body?.offlineLookupsDelta ?? 0);
      const usesDelta = Number.isFinite(rawUses) ? Math.max(0, Math.min(10000, Math.floor(rawUses))) : 0;
      const lookupsDelta = Number.isFinite(rawLookups)
        ? Math.max(0, Math.min(10000, Math.floor(rawLookups)))
        : 0;
      if (lookupsDelta > 0 && req.authUser?.storeBranch) {
        recordOfflineShopLookups(req.authUser.storeBranch, lookupsDelta);
      }
      const summary = await recordAppUsageEvent(req.authUser?.id, 'sync', usesDelta, lookupsDelta);
      res.json(summary);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/catalog/shop-report', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      await ensureAuthStoreLoadedAsync();
      const requestedBranch = typeof req.query.branch === 'string' ? req.query.branch.trim() : '';
      const user = req.authUser!;
      if (
        requestedBranch &&
        user.role !== 'admin' &&
        requestedBranch.toLowerCase() !== (user.storeBranch || '').trim().toLowerCase()
      ) {
        res.status(403).json({
          ok: false,
          message: 'Access restricted: users can only view reports for their assigned shop.',
        });
        return;
      }
      res.json(getScopedShopReports(user, requestedBranch || undefined));
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/catalog/barcodes', requireApprovedUser, async (_req, res, next) => {
    try {
      await ensureBarcodeStoreLoadedAsync();
      const {mappings, totalBarcodes} = buildBarcodeMappingsObject();
      res.json({
        mappings,
        totalBarcodes,
        checkedAt: new Date().toISOString(),
      } satisfies BarcodeSyncResponse);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/catalog/sync-barcodes', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      await ensureBarcodeStoreLoadedAsync();
    const rawMappings = (req.body as {mappings?: unknown})?.mappings;
    let changed = false;
    let linkedCount = 0;

    if (rawMappings && typeof rawMappings === 'object' && !Array.isArray(rawMappings)) {
      const entries = Object.entries(rawMappings as Record<string, unknown>).slice(0, 50000);
      for (const [rawItemCode, rawVal] of entries) {
        const itemCode = normalizeCode(rawItemCode);
        if (!itemCode || !BARCODE_PATTERN.test(itemCode)) {
          continue;
        }
        const candidates = Array.isArray(rawVal)
          ? rawVal.filter((v): v is string => typeof v === 'string')
          : typeof rawVal === 'string'
            ? [rawVal]
            : [];
        if (candidates.length > 0 && addBarcodeToMemoryMaps(itemCode, candidates)) {
          changed = true;
          linkedCount += 1;
        }
      }
    }

    if (changed) {
      await persistBarcodeStoreAsync();
      if (req.authUser?.storeBranch && linkedCount > 0) {
        recordShopBarcodeLinkEvent(req.authUser.storeBranch, linkedCount);
      }
    }

      const {mappings, totalBarcodes} = buildBarcodeMappingsObject();
      res.json({
        mappings,
        totalBarcodes,
        checkedAt: new Date().toISOString(),
      } satisfies BarcodeSyncResponse);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/catalog/data', requireApprovedUser, (req, res) => {
    const catalog = loadEmbeddedCatalog();
    if (!catalog) {
      res.status(404).json({error: 'Embedded catalog not found.'});
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Vary', 'Accept-Encoding');
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (acceptEncoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      res.send(catalog.gzippedJson);
      return;
    }
    res.send(catalog.rawJson);
  });

  // Block direct HTTP access to private server-side data and source files
  app.use(['/data', '/server', '/server.ts'], (_req, res) => {
    res.status(403).json({error: 'Forbidden'});
  });

  const enableStaticAndVite =
    options?.enableStaticAndVite ?? !Boolean(process.env.VERCEL);

  if (enableStaticAndVite) {
    if (process.env.NODE_ENV !== 'production') {
      const {createServer: createViteServer} = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          ...(options?.httpServer ? {ws: {server: options.httpServer}} : {}),
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(__dirname, 'dist');
      const assetsDir = path.resolve(distDir, 'assets');
      const gzipAssetCache = new Map<string, {gzipped: Buffer; contentType: string}>();

      app.get('/assets/*', (req, res, next) => {
        const acceptEncoding = String(req.headers['accept-encoding'] || '');
        if (!acceptEncoding.includes('gzip')) {
          next();
          return;
        }
        const rel = req.path.replace(/^\/assets\//, '');
        const resolved = path.resolve(assetsDir, rel);
        if (!resolved.startsWith(assetsDir + path.sep)) {
          res.status(403).end();
          return;
        }
        if (!resolved.endsWith('.js') && !resolved.endsWith('.css')) {
          next();
          return;
        }
        let cached = gzipAssetCache.get(resolved);
        if (!cached && fs.existsSync(resolved)) {
          const rawBuf = fs.readFileSync(resolved);
          cached = {
            gzipped: zlib.gzipSync(rawBuf),
            contentType: resolved.endsWith('.css')
              ? 'text/css; charset=utf-8'
              : 'application/javascript; charset=utf-8',
          };
          gzipAssetCache.set(resolved, cached);
        }
        if (!cached) {
          next();
          return;
        }
        res.setHeader('Content-Type', cached.contentType);
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.send(cached.gzipped);
      });

      app.use(
        express.static(distDir, {
          setHeaders: (res, filePath) => {
            if (filePath.endsWith('sw.js') || filePath.endsWith('index.html')) {
              res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
              res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            }
          },
        }),
      );
      app.get('*', (_req, res) => {
        const indexFile = path.join(distDir, 'index.html');
        if (fs.existsSync(indexFile)) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.sendFile(indexFile);
        } else {
          res.status(404).send('Build output not found.');
        }
      });
    }
  }

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error('Unhandled API error:', err);
      if (!res.headersSent) {
        res.status(500).json({ok: false, message: 'Internal server error.'});
      }
    },
  );

  return app;
}

async function startStandaloneServer() {
  const httpServer = http.createServer();
  const app = await createExpressApp({httpServer, enableStaticAndVite: true});
  httpServer.on('request', app);

  const port = Number(process.env.PORT) || 3000;
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Demaadi server listening on http://0.0.0.0:${port}`);
  });

  const shutdown = () => {
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (!process.env.VERCEL) {
  startStandaloneServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
