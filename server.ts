import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';
import zlib from 'zlib';
import {
  clearScanHistory,
  deleteCollectionItem,
  findProductByCodeOrBarcodeInRedis,
  getAllBarcodeMappingsFromRedis,
  getAppUsageSummary,
  getCollectionItem,
  getCollectionsSummary,
  getItemBarcodesFromRedis,
  getRedis,
  getScanHistory,
  getScopedShopReports,
  getUserById,
  isAppCollectionName,
  isDistinctBarcode,
  isUpstashConfigured,
  listAllUsers,
  listCollectionItems,
  listKnownBranches,
  listReceiptDepartmentsFromRedis,
  listStockReceiptsFromRedis,
  pushScanHistoryEntry,
  recordAppUsageEvent,
  recordOfflineShopLookups,
  recordShopBarcodeLinkEvent,
  recordShopLookupDetail,
  registerItemBarcodesInRedis,
  resolveMappedItemCodeFromRedis,
  saveCollectionItem,
  saveStockReceiptInRedis,
  toPublicUser,
} from './lib/redis.ts';
import {
  type AuthenticatedRequest,
  createAuthRouter,
  isTrustedOriginUrl,
  optionalApprovedUser,
  requireAdmin,
  requireApprovedUser,
} from './server/auth.ts';
import {parseExpiryRegisterCsv} from './server/expiryCsvParser.ts';
import {
  type ExpiryPresetFilter,
  type ExpiryQueryParams,
  type ExpirySortOption,
  getExpiryRegisterSnapshotGzip,
  getFilteredExpiryExportPayload,
  loadExpiryRegisterDataset,
  queryExpiryRegister,
  reimportBundledExpiryCsv,
  saveExpiryRegisterDataset,
} from './server/expiryStore.ts';
import {
  buildExpiryCsvBuffer,
  buildExpiryPdfBuffer,
  buildExpiryXlsxBuffer,
} from './server/reportExporter.ts';
import {
  mergeDepartmentOptions,
  normalizeDepartmentLabel,
} from './src/constants/departments.ts';
import {resolveKnownOrCustomBranch} from './src/constants/storeBranches.ts';
import type {
  AppEntityRecord,
  BarcodeSyncResponse,
  CatalogItem,
  CatalogSeedPayload,
  ExpiryRegisterQueryResponse,
  ExpiryUploadResponse,
  LookupResponse,
  PriceComparisonRecord,
  ScanHistoryEntry,
  StockReceiptRecord,
  StoreDepartmentActivity,
  SyncStatusResponse,
} from './src/types/catalog.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const UPSTREAM_HOST = ['item', 'melcom', 'com'].join('.');
const DEFAULT_UPSTREAM_LOOKUP_URL = `http://${UPSTREAM_HOST}/postfolder/ajaxpost.php`;
const INTERNAL_PORTAL_REFERER = `http://${UPSTREAM_HOST}/`;
const PUBLIC_SOURCE_LABEL = 'Company Live Catalog';
const BARCODE_PATTERN = /^[A-Z0-9\-_./]{1,64}$/;

function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase();
}

function readBundledCatalogFile(): {rawJson: string; parsed: CatalogSeedPayload} | null {
  const candidatePaths = [
    path.resolve(__dirname, 'data/company_catalog.json'),
    path.resolve(process.cwd(), 'data/company_catalog.json'),
    path.resolve(__dirname, 'public/default-catalog.json'),
    path.resolve(process.cwd(), 'public/default-catalog.json'),
    path.resolve(__dirname, 'dist/default-catalog.json'),
  ];

  for (const filePath of candidatePaths) {
    if (!fs.existsSync(filePath)) continue;
    try {
      const rawJson = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(rawJson) as CatalogSeedPayload;
      return {rawJson, parsed};
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function findInBundledCatalog(queryCode: string, altCode?: string | null): CatalogItem | null {
  const catalog = readBundledCatalogFile();
  if (!catalog || !Array.isArray(catalog.parsed.items)) {
    return null;
  }
  const targets = new Set<string>();
  const addTarget = (raw?: string | null) => {
    if (!raw) return;
    const norm = normalizeCode(raw);
    if (!norm) return;
    targets.add(norm);
    const stripped = norm.replace(/^0+/, '');
    if (stripped) targets.add(stripped);
  };
  addTarget(queryCode);
  addTarget(altCode);

  for (const tuple of catalog.parsed.items) {
    const [code, itemName, displayArea, sellingPrice, closingQty, rawBarcode] = tuple;
    if (!code) continue;
    const normalizedCode = code.trim().toUpperCase();
    const strippedCode = normalizedCode.replace(/^0+/, '');
    const tupleBarcodes = Array.isArray(rawBarcode)
      ? rawBarcode.filter((b): b is string => typeof b === 'string').map((b) => normalizeCode(b))
      : typeof rawBarcode === 'string' && rawBarcode.trim()
        ? [normalizeCode(rawBarcode)]
        : [];

    const matched =
      targets.has(normalizedCode) ||
      (strippedCode.length > 0 && targets.has(strippedCode)) ||
      tupleBarcodes.some((bc) => targets.has(bc));
    if (!matched) continue;

    return {
      itemCode: normalizedCode,
      itemName: itemName || '',
      barcode: tupleBarcodes[0],
      barcodes: tupleBarcodes.length > 0 ? tupleBarcodes : undefined,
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
  }
  return null;
}

function mergeDistinctBarcodes(
  itemCode: string,
  ...sources: Array<string | string[] | undefined>
): string[] {
  const normItem = normalizeCode(itemCode);
  const combined: string[] = [];

  const pushUnique = (raw?: string) => {
    if (typeof raw !== 'string') return;
    const norm = normalizeCode(raw);
    if (isDistinctBarcode(norm, normItem) && !combined.includes(norm)) {
      combined.push(norm);
    }
  };

  for (const src of sources) {
    if (Array.isArray(src)) {
      for (const entry of src) pushUnique(entry);
    } else if (typeof src === 'string') {
      pushUnique(src);
    }
  }

  return combined;
}

async function enrichItemWithBarcodes(item: CatalogItem): Promise<CatalogItem> {
  const normItem = normalizeCode(item.itemCode);
  let stored: string[] = [];
  try {
    stored = await getItemBarcodesFromRedis(normItem);
  } catch {
    stored = [];
  }
  const combined = mergeDistinctBarcodes(normItem, item.barcode, item.barcodes, stored);

  if (combined.length === 0) {
    return item;
  }

  return {
    ...item,
    barcode: combined[0],
    barcodes: combined,
  };
}

async function syncProductRecordBarcodes(
  itemCode: string,
  extraBarcodes?: string[],
): Promise<string[]> {
  const normItem = normalizeCode(itemCode);
  if (!normItem || !BARCODE_PATTERN.test(normItem)) {
    return [];
  }
  const [existingProduct, storedBarcodes] = await Promise.all([
    getCollectionItem('products', normItem),
    getItemBarcodesFromRedis(normItem),
  ]);
  const merged = mergeDistinctBarcodes(
    normItem,
    storedBarcodes,
    existingProduct?.barcode,
    existingProduct?.barcodes,
    extraBarcodes,
  );
  if (merged.length > 0 && merged.some((bc) => !storedBarcodes.includes(bc))) {
    await registerItemBarcodesInRedis(normItem, merged);
  }
  if (existingProduct) {
    const existingList = mergeDistinctBarcodes(
      normItem,
      existingProduct.barcode,
      existingProduct.barcodes,
    );
    const needsProductUpdate =
      merged.length !== existingList.length ||
      merged.some((bc, idx) => existingList[idx] !== bc) ||
      (merged[0] || undefined) !== existingProduct.barcode;
    if (needsProductUpdate) {
      await saveCollectionItem('products', {
        ...existingProduct,
        id: existingProduct.id,
        barcode: merged[0],
        barcodes: merged.length > 0 ? merged : undefined,
      });
    }
  }
  return merged;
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

async function mapCatalogRow(
  row: Record<string, unknown>,
  fallbackCode: string,
): Promise<CatalogItem> {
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
  if (
    isDistinctBarcode(fallbackCode, itemCode) &&
    !candidateBarcodes.includes(normalizeCode(fallbackCode))
  ) {
    candidateBarcodes.push(normalizeCode(fallbackCode));
  }

  if (candidateBarcodes.length > 0) {
    try {
      await registerItemBarcodesInRedis(itemCode, candidateBarcodes);
    } catch {
      // Ignore Redis unavailability during live catalog mapping
    }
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

async function queryUpstreamCatalog(queryCode: string): Promise<LookupResponse> {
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

    if (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      typeof parsed[0] === 'object' &&
      parsed[0] !== null
    ) {
      const item = await mapCatalogRow(parsed[0] as Record<string, unknown>, queryCode);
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
    const isTimeout =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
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

function sanitizeEntityInput(
  rawBody: Record<string, unknown>,
  username: string,
): Omit<AppEntityRecord, 'id' | 'createdAt' | 'updatedAt'> {
  const cleanStr = (v: unknown, max = 160) =>
    typeof v === 'string' ? v.trim().slice(0, max) : undefined;
  const cleanNum = (v: unknown) => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const cleanBarcode = cleanStr(rawBody.barcode, 64)?.toUpperCase();
  const cleanBarcodes = Array.isArray(rawBody.barcodes)
    ? Array.from(
        new Set(
          rawBody.barcodes
            .filter((v): v is string => typeof v === 'string')
            .map((v) => v.trim().slice(0, 64).toUpperCase())
            .filter((v) => BARCODE_PATTERN.test(v)),
        ),
      )
    : undefined;

  return {
    title: cleanStr(rawBody.title),
    name: cleanStr(rawBody.name),
    code: cleanStr(rawBody.code, 64)?.toUpperCase(),
    barcode: cleanBarcode || cleanBarcodes?.[0],
    barcodes:
      cleanBarcodes && cleanBarcodes.length > 0
        ? cleanBarcode && !cleanBarcodes.includes(cleanBarcode)
          ? [cleanBarcode, ...cleanBarcodes]
          : cleanBarcodes
        : cleanBarcode
          ? [cleanBarcode]
          : undefined,
    category: cleanStr(rawBody.category, 80),
    amount: cleanNum(rawBody.amount),
    price: cleanNum(rawBody.price),
    quantity: cleanNum(rawBody.quantity),
    phone: cleanStr(rawBody.phone, 40),
    email: cleanStr(rawBody.email, 120)?.toLowerCase(),
    role: cleanStr(rawBody.role, 80),
    department: cleanStr(rawBody.department, 80),
    storeBranch: cleanStr(rawBody.storeBranch, 80),
    status: cleanStr(rawBody.status, 40),
    notes: cleanStr(rawBody.notes, 400),
    date: cleanStr(rawBody.date, 40),
    createdBy: username,
  };
}

export async function createExpressApp(options?: {
  httpServer?: http.Server;
  enableStaticAndVite?: boolean;
}): Promise<express.Express> {
  const app = express();
  app.set('trust proxy', 1);
  app.use('/api/expiry-register/upload', express.json({limit: '30mb'}));
  app.use('/api/expiry-register/upload', express.text({limit: '30mb', type: ['text/csv', 'text/plain']}));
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
    res.json({
      ok: true,
      status: 'ready',
      database: isUpstashConfigured() ? 'upstash-redis' : 'local-redis-fallback',
    });
  });

  app.use('/api', createAuthRouter());

  // --- Redis App Data CRUD APIs (products, sales, expenses, customers, staff, officers) ---

  app.get('/api/data/summary', requireApprovedUser, async (_req, res, next) => {
    try {
      const counts = await getCollectionsSummary();
      res.json({counts, checkedAt: new Date().toISOString()});
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/data/:collection', requireApprovedUser, async (req, res, next) => {
    try {
      const {collection} = req.params;
      if (!isAppCollectionName(collection)) {
        res.status(400).json({ok: false, message: 'Unsupported data collection.'});
        return;
      }
      const items = await listCollectionItems(collection);
      items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      res.json({collection, items, total: items.length});
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/data/:collection', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      const {collection} = req.params;
      if (!isAppCollectionName(collection)) {
        res.status(400).json({ok: false, message: 'Unsupported data collection.'});
        return;
      }
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const sanitized = sanitizeEntityInput(body, req.authUser?.email || 'staff');
      const id =
        typeof body.id === 'string' && body.id.trim()
          ? body.id.trim().slice(0, 80)
          : collection === 'products' && sanitized.code
            ? sanitized.code
            : undefined;

      if (
        !sanitized.name &&
        !sanitized.title &&
        !sanitized.code &&
        sanitized.amount === undefined &&
        sanitized.price === undefined
      ) {
        res.status(400).json({
          ok: false,
          message: 'Provide a name, title, code, or amount to save this record.',
        });
        return;
      }

      if (collection === 'products' && sanitized.code) {
        const candidates = mergeDistinctBarcodes(
          sanitized.code,
          sanitized.barcode,
          sanitized.barcodes,
        );
        if (candidates.length > 0) {
          await registerItemBarcodesInRedis(sanitized.code, candidates);
          sanitized.barcode = candidates[0];
          sanitized.barcodes = candidates;
        }
      }

      const saved = await saveCollectionItem(collection, {
        ...sanitized,
        ...(id ? {id} : {}),
      });
      res.status(201).json({ok: true, collection, item: saved});
    } catch (err) {
      next(err);
    }
  });

  app.patch(
    '/api/data/:collection/:id',
    requireApprovedUser,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const {collection, id} = req.params;
        if (!isAppCollectionName(collection)) {
          res.status(400).json({ok: false, message: 'Unsupported data collection.'});
          return;
        }
        const existing = await getCollectionItem(collection, id);
        if (!existing) {
          res.status(404).json({ok: false, message: 'Record not found.'});
          return;
        }
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
          string,
          unknown
        >;
        const updates = sanitizeEntityInput(body, req.authUser?.email || 'staff');
        const cleanedUpdates: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(updates)) {
          if (v !== undefined && k !== 'createdBy') {
            cleanedUpdates[k] = v;
          }
        }
        const saved = await saveCollectionItem(collection, {
          ...existing,
          ...cleanedUpdates,
          id: existing.id,
        });
        if (collection === 'products') {
          const itemCode = normalizeCode(saved.code || saved.id);
          const candidates = mergeDistinctBarcodes(itemCode, saved.barcode, saved.barcodes);
          if (candidates.length > 0) {
            await registerItemBarcodesInRedis(itemCode, candidates);
          }
        }
        res.json({ok: true, collection, item: saved});
      } catch (err) {
        next(err);
      }
    },
  );

  app.delete('/api/data/:collection/:id', requireApprovedUser, async (req, res, next) => {
    try {
      const {collection, id} = req.params;
      if (!isAppCollectionName(collection)) {
        res.status(400).json({ok: false, message: 'Unsupported data collection.'});
        return;
      }
      const deleted = await deleteCollectionItem(collection, id);
      if (!deleted) {
        res.status(404).json({ok: false, message: 'Record not found.'});
        return;
      }
      res.json({ok: true, collection, deletedId: id});
    } catch (err) {
      next(err);
    }
  });

  // --- Scan History in Redis ---

  app.get('/api/catalog/history', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      const entries = await getScanHistory(req.authUser!);
      res.json({entries});
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/catalog/history', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      const entry = req.body as Partial<ScanHistoryEntry>;
      if (!entry || typeof entry.barcode !== 'string' || !entry.barcode.trim()) {
        res.status(400).json({ok: false, message: 'Invalid scan history entry.'});
        return;
      }
      const cleanEntry: ScanHistoryEntry = {
        id: typeof entry.id === 'string' && entry.id ? entry.id : `${entry.barcode}-${Date.now()}`,
        barcode: entry.barcode.trim().toUpperCase(),
        status:
          entry.status === 'found' || entry.status === 'not_found' || entry.status === 'upstream_error'
            ? entry.status
            : 'found',
        item: entry.item,
        message: typeof entry.message === 'string' ? entry.message : undefined,
        scannedAt: typeof entry.scannedAt === 'string' ? entry.scannedAt : new Date().toISOString(),
        dataSource: entry.dataSource,
        syncChange: entry.syncChange,
        storeBranch: req.authUser?.storeBranch,
        username: req.authUser?.username,
      };
      const entries = await pushScanHistoryEntry(req.authUser!, cleanEntry);
      res.json({ok: true, entries});
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/catalog/history', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      await clearScanHistory(req.authUser!);
      res.json({ok: true, entries: []});
    } catch (err) {
      next(err);
    }
  });

  // --- Stock Receipts & Expiry Tracking in Redis (Store-wise & Department-wise) ---

  const DATE_YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;

  app.get('/api/stock-receipts', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = req.authUser!;
      const isAdmin = user.role === 'admin';
      const userBranch = resolveKnownOrCustomBranch(user.storeBranch || '') || 'Main Store';
      const requestedBranch = resolveKnownOrCustomBranch(
        typeof req.query.branch === 'string'
          ? req.query.branch
          : typeof req.query.store === 'string'
            ? req.query.store
            : '',
      );
      const requestedDepartment = normalizeDepartmentLabel(
        typeof req.query.department === 'string' ? req.query.department : '',
      );

      if (
        !isAdmin &&
        requestedBranch &&
        (!userBranch || requestedBranch.toLowerCase() !== userBranch.toLowerCase())
      ) {
        res.status(403).json({
          ok: false,
          message:
            'Access restricted: store staff can only view stock receipts and reports for their own store.',
        });
        return;
      }

      const [allReceipts, allBranches, knownDepartments] = await Promise.all([
        listStockReceiptsFromRedis(),
        listKnownBranches(),
        listReceiptDepartmentsFromRedis(),
      ]);

      if (!isAdmin && !userBranch) {
        res.json({
          ok: true,
          receipts: [],
          branches: [],
          departments: knownDepartments,
          activities: [],
        });
        return;
      }

      const branchScope = isAdmin ? requestedBranch : userBranch;
      const normBranchScope = branchScope.trim().toLowerCase();

      const receivedFrom =
        typeof req.query.receivedFrom === 'string' && DATE_YYYY_MM_DD.test(req.query.receivedFrom)
          ? req.query.receivedFrom
          : '';
      const receivedTo =
        typeof req.query.receivedTo === 'string' && DATE_YYYY_MM_DD.test(req.query.receivedTo)
          ? req.query.receivedTo
          : '';
      const expiryFrom =
        typeof req.query.expiryFrom === 'string' && DATE_YYYY_MM_DD.test(req.query.expiryFrom)
          ? req.query.expiryFrom
          : '';
      const expiryTo =
        typeof req.query.expiryTo === 'string' && DATE_YYYY_MM_DD.test(req.query.expiryTo)
          ? req.query.expiryTo
          : '';
      const itemFilter =
        typeof req.query.item === 'string' ? req.query.item.trim().toUpperCase() : '';

      const storeScopedReceipts = allReceipts.filter((rec: StockReceiptRecord) => {
        const recBranch = resolveKnownOrCustomBranch(rec.storeBranch || '').toLowerCase();
        if (!isAdmin) {
          return Boolean(recBranch) && recBranch === normBranchScope;
        }
        if (normBranchScope) {
          return recBranch === normBranchScope;
        }
        return true;
      });

      const normDeptFilter = requestedDepartment.toLowerCase();
      const filtered = storeScopedReceipts.filter((rec: StockReceiptRecord) => {
        if (normDeptFilter) {
          const recDept = normalizeDepartmentLabel(rec.department || 'GENERAL').toLowerCase();
          if (recDept !== normDeptFilter) return false;
        }
        if (receivedFrom && rec.receivedDate < receivedFrom) return false;
        if (receivedTo && rec.receivedDate > receivedTo) return false;
        if (expiryFrom && rec.expiryDate < expiryFrom) return false;
        if (expiryTo && rec.expiryDate > expiryTo) return false;
        if (itemFilter) {
          const codeMatch = rec.itemCode.toUpperCase().includes(itemFilter);
          const nameMatch = rec.itemName.toUpperCase().includes(itemFilter);
          const bcMatch = (rec.barcode || '').toUpperCase().includes(itemFilter);
          if (!codeMatch && !nameMatch && !bcMatch) return false;
        }
        return true;
      });

      const activityMap = new Map<string, StoreDepartmentActivity>();
      for (const rec of filtered) {
        const storeLabel = resolveKnownOrCustomBranch(rec.storeBranch || '') || 'Unassigned';
        const deptLabel = normalizeDepartmentLabel(rec.department) || 'GENERAL';
        const key = `${storeLabel.toLowerCase()}::${deptLabel.toLowerCase()}`;
        const cur = activityMap.get(key) ?? {
          storeBranch: storeLabel,
          department: deptLabel,
          receiptCount: 0,
          totalCartons: 0,
          totalQty: 0,
          lastReceivedDate: rec.receivedDate,
          lastUpdatedAt: rec.updatedAt || rec.createdAt,
        };
        const cartonsVal =
          typeof rec.cartons === 'number' && rec.cartons > 0 ? rec.cartons : rec.quantity;
        cur.receiptCount += 1;
        cur.totalCartons = Math.round((cur.totalCartons + cartonsVal) * 1000) / 1000;
        cur.totalQty = Math.round(((cur.totalQty || 0) + rec.quantity) * 1000) / 1000;
        if (rec.receivedDate > cur.lastReceivedDate) cur.lastReceivedDate = rec.receivedDate;
        if ((rec.updatedAt || rec.createdAt) > cur.lastUpdatedAt) {
          cur.lastUpdatedAt = rec.updatedAt || rec.createdAt;
        }
        activityMap.set(key, cur);
      }

      const departments = mergeDepartmentOptions(
        knownDepartments,
        storeScopedReceipts.map((r) => r.department || 'GENERAL'),
      );
      const branches = isAdmin ? allBranches : userBranch ? [userBranch] : [];

      res.json({
        ok: true,
        receipts: filtered,
        branches,
        departments,
        activities: Array.from(activityMap.values()).sort(
          (a, b) =>
            a.storeBranch.localeCompare(b.storeBranch) || a.department.localeCompare(b.department),
        ),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/stock-receipts', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = req.authUser!;
      const isAdmin = user.role === 'admin';
      const userBranch = resolveKnownOrCustomBranch(user.storeBranch || '') || 'Main Store';

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const department = normalizeDepartmentLabel(body.department);
      const itemCode =
        typeof body.itemCode === 'string' ? body.itemCode.trim().toUpperCase().slice(0, 64) : '';
      const itemName =
        typeof body.itemName === 'string' ? body.itemName.trim().slice(0, 200) : '';
      const rawBarcode =
        typeof body.barcode === 'string' ? body.barcode.trim().toUpperCase().slice(0, 64) : '';
      const quantity = Number(body.quantity ?? body.qty);
      const hasExplicitCartons =
        body.cartons !== undefined && body.cartons !== null && String(body.cartons).trim() !== '';
      const cartons = hasExplicitCartons ? Number(body.cartons) : quantity;
      const receivedDate =
        typeof body.receivedDate === 'string' ? body.receivedDate.trim() : '';
      const expiryDate = typeof body.expiryDate === 'string' ? body.expiryDate.trim() : '';

      const effectiveBranch = isAdmin
        ? resolveKnownOrCustomBranch(body.storeBranch) || userBranch || 'Head Office'
        : userBranch;

      if (!department) {
        res.status(400).json({
          ok: false,
          message: 'Select a department before recording stock receipts.',
        });
        return;
      }
      if (!itemCode || !BARCODE_PATTERN.test(itemCode)) {
        res.status(400).json({ok: false, message: 'Scan or enter a valid item code.'});
        return;
      }
      if (!itemName) {
        res.status(400).json({ok: false, message: 'Item description is required.'});
        return;
      }
      if (rawBarcode && !BARCODE_PATTERN.test(rawBarcode)) {
        res.status(400).json({ok: false, message: 'Invalid barcode format.'});
        return;
      }
      if (!Number.isFinite(cartons) || cartons <= 0 || cartons > 1_000_000) {
        res.status(400).json({
          ok: false,
          message: 'Enter a valid number of cartons greater than 0.',
        });
        return;
      }
      if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 10_000_000) {
        res.status(400).json({
          ok: false,
          message: 'Enter a valid Qty greater than 0.',
        });
        return;
      }
      if (!DATE_YYYY_MM_DD.test(receivedDate)) {
        res.status(400).json({ok: false, message: 'Valid receipt date (YYYY-MM-DD) is required.'});
        return;
      }
      if (!DATE_YYYY_MM_DD.test(expiryDate)) {
        res.status(400).json({ok: false, message: 'Valid expiry date (YYYY-MM-DD) is required.'});
        return;
      }

      if (rawBarcode && isDistinctBarcode(rawBarcode, itemCode)) {
        await registerItemBarcodesInRedis(itemCode, [rawBarcode]);
        await syncProductRecordBarcodes(itemCode, [rawBarcode]);
      }

      const receipt = await saveStockReceiptInRedis({
        itemCode,
        itemName,
        barcode: rawBarcode && isDistinctBarcode(rawBarcode, itemCode) ? rawBarcode : undefined,
        department,
        cartons: Math.round(cartons * 1000) / 1000,
        quantity: Math.round(quantity * 1000) / 1000,
        receivedDate,
        expiryDate,
        storeBranch: effectiveBranch,
        receivedBy: user.email,
        receivedByName: user.fullName || user.username,
      });

      res.status(201).json({ok: true, receipt});
    } catch (err) {
      next(err);
    }
  });

  const blockImmutableStockReceiptMutation = (
    _req: AuthenticatedRequest,
    res: express.Response,
  ) => {
    res.status(403).json({
      ok: false,
      message: 'Saved stock receipts cannot be edited or deleted once saved.',
    });
  };

  app.put('/api/stock-receipts/:id', requireApprovedUser, blockImmutableStockReceiptMutation);
  app.patch('/api/stock-receipts/:id', requireApprovedUser, blockImmutableStockReceiptMutation);
  app.delete('/api/stock-receipts/:id', requireApprovedUser, blockImmutableStockReceiptMutation);

  // --- D1-Compatible REST Routes (/api/scans, /api/products, /api/prices, /api/users) ---

  app.get('/api/scans', async (req, res, next) => {
    try {
      const barcodeFilter =
        typeof req.query.barcode === 'string' ? req.query.barcode.trim().toUpperCase() : '';
      const storeFilter = typeof req.query.store === 'string' ? req.query.store.trim().toLowerCase() : '';
      const limit = Math.max(1, Math.min(1000, Number(req.query.limit || 200)));

      const redis = getRedis();
      const [ids, map] = await Promise.all([
        redis.lrange<string>('d1:scans:ids', 0, limit * 2),
        redis.hgetall<Record<string, unknown>>('d1:scans'),
      ]);

      const scans: Array<Record<string, unknown>> = [];
      if (map && typeof map === 'object') {
        const orderedIds = Array.isArray(ids) && ids.length > 0 ? ids : Object.keys(map);
        for (const id of orderedIds) {
          const raw = map[String(id)];
          if (!raw) continue;
          const parsed =
            typeof raw === 'string'
              ? (JSON.parse(raw) as Record<string, unknown>)
              : (raw as Record<string, unknown>);
          if (barcodeFilter) {
            const bc = String(parsed.barcode || '').toUpperCase();
            const ic = String(parsed.item_code || '').toUpperCase();
            if (bc !== barcodeFilter && ic !== barcodeFilter) continue;
          }
          if (storeFilter && String(parsed.store || '').toLowerCase() !== storeFilter) continue;
          scans.push(parsed);
          if (scans.length >= limit) break;
        }
      }
      res.json({ok: true, scans});
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/scans', async (req, res, next) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const barcode = String(body.barcode || body.itemCode || '')
        .trim()
        .toUpperCase()
        .slice(0, 64);
      const itemCode = String(body.itemCode || body.barcode || '')
        .trim()
        .toUpperCase()
        .slice(0, 64);
      const productName = String(body.productName || body.itemName || itemCode || '')
        .trim()
        .slice(0, 200);
      const price = String(body.price ?? body.sellingPrice ?? '').trim().slice(0, 40);
      const store = 'Melcom';
      const expiryDate = String(body.expiryDate || '').trim().slice(0, 20);
      const receiptDate = String(body.receiptDate || body.receivedDate || '').trim().slice(0, 20);
      const entryDate = String(body.entryDate || new Date().toISOString().slice(0, 10))
        .trim()
        .slice(0, 20);
      const department = body.department ? String(body.department).trim().slice(0, 80) : null;
      const cartons = Number.isFinite(Number(body.cartons)) ? Number(body.cartons) : 0;
      const quantity = Number.isFinite(Number(body.quantity ?? body.qty))
        ? Number(body.quantity ?? body.qty)
        : 0;
      const userId = body.userId ? String(body.userId).trim().slice(0, 80) : null;
      const username = body.username ? String(body.username).trim().slice(0, 80) : null;

      if (!barcode || !productName) {
        res.status(400).json({
          ok: false,
          message: 'barcode and productName are required to record a scan.',
        });
        return;
      }

      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      const scanRecord = {
        id,
        barcode,
        item_code: itemCode || barcode,
        product_name: productName,
        price,
        store,
        department,
        cartons,
        quantity,
        expiry_date: expiryDate,
        receipt_date: receiptDate,
        entry_date: entryDate,
        user_id: userId,
        username,
        created_at: nowIso,
      };

      const redis = getRedis();
      const pipeline = redis.pipeline();
      pipeline.hset('d1:scans', {[id]: JSON.stringify(scanRecord)});
      pipeline.lpush('d1:scans:ids', id);
      await pipeline.exec();

      if (itemCode) {
        const numericPrice = Number(price);
        await saveCollectionItem('products', {
          id: itemCode,
          code: itemCode,
          barcode,
          name: productName,
          category: department || undefined,
          price: Number.isFinite(numericPrice) ? numericPrice : undefined,
          storeBranch: store,
          createdBy: username || 'staff',
        });
      }

      res.status(201).json({ok: true, scan: scanRecord});
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/products', async (req, res, next) => {
    try {
      const code =
        typeof req.query.code === 'string'
          ? req.query.code.trim().toUpperCase()
          : typeof req.query.barcode === 'string'
            ? req.query.barcode.trim().toUpperCase()
            : '';
      const q = typeof req.query.q === 'string' ? req.query.q.trim().toUpperCase() : '';
      const items = await listCollectionItems('products');
      if (code) {
        const match = items.find(
          (item) =>
            normalizeCode(item.code || item.id) === code ||
            normalizeCode(item.barcode || '') === code,
        );
        res.json({ok: true, product: match ?? null});
        return;
      }
      const filtered = q
        ? items.filter(
            (item) =>
              (item.name || '').toUpperCase().includes(q) ||
              (item.code || '').toUpperCase().includes(q) ||
              (item.barcode || '').toUpperCase().includes(q),
          )
        : items;
      res.json({ok: true, products: filtered.slice(0, 200)});
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/products', async (req, res, next) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const itemCode = String(body.itemCode || body.code || body.barcode || '')
        .trim()
        .toUpperCase()
        .slice(0, 64);
      const itemName = String(body.itemName || body.name || '').trim().slice(0, 200);
      if (!itemCode || !itemName) {
        res.status(400).json({ok: false, message: 'itemCode and itemName are required.'});
        return;
      }
      const saved = await saveCollectionItem('products', {
        id: itemCode,
        code: itemCode,
        barcode: typeof body.barcode === 'string' ? body.barcode.trim().toUpperCase() : undefined,
        name: itemName,
        category: typeof body.department === 'string' ? body.department.trim() : undefined,
        storeBranch: typeof body.storeBranch === 'string' ? body.storeBranch.trim() : 'Melcom',
        createdBy: 'staff',
      });
      res.status(201).json({ok: true, product: saved});
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/prices', async (req, res, next) => {
    try {
      const code =
        typeof req.query.code === 'string'
          ? req.query.code.trim().toUpperCase()
          : typeof req.query.barcode === 'string'
            ? req.query.barcode.trim().toUpperCase()
            : '';
      const items = await listCollectionItems('products');
      if (code) {
        const match = items.find(
          (item) =>
            normalizeCode(item.code || item.id) === code ||
            normalizeCode(item.barcode || '') === code,
        );
        res.json({
          ok: true,
          price: match
            ? {
                item_code: match.code || match.id,
                barcode: match.barcode || null,
                selling_price: match.price !== undefined ? String(match.price) : '',
                item_name: match.name || '',
                store: match.storeBranch || 'Melcom',
              }
            : null,
        });
        return;
      }
      const prices = items.slice(0, 200).map((item) => ({
        item_code: item.code || item.id,
        barcode: item.barcode || null,
        selling_price: item.price !== undefined ? String(item.price) : '',
        item_name: item.name || '',
        store: item.storeBranch || 'Melcom',
      }));
      res.json({ok: true, prices});
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/prices', async (req, res, next) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const itemCode = String(body.itemCode || body.code || body.barcode || '')
        .trim()
        .toUpperCase()
        .slice(0, 64);
      if (!itemCode) {
        res.status(400).json({ok: false, message: 'itemCode is required.'});
        return;
      }
      const existing = await getCollectionItem('products', itemCode);
      const numericPrice = Number(body.sellingPrice ?? body.price);
      const saved = await saveCollectionItem('products', {
        ...(existing ?? {}),
        id: itemCode,
        code: itemCode,
        name: existing?.name || itemCode,
        barcode:
          typeof body.barcode === 'string' && body.barcode.trim()
            ? body.barcode.trim().toUpperCase()
            : existing?.barcode,
        price: Number.isFinite(numericPrice) ? numericPrice : existing?.price,
        storeBranch:
          typeof body.store === 'string' && body.store.trim()
            ? body.store.trim()
            : existing?.storeBranch || 'Melcom',
        createdBy: existing?.createdBy || 'staff',
      });
      res.status(201).json({
        ok: true,
        price: {
          item_code: saved.code || saved.id,
          barcode: saved.barcode || null,
          selling_price: saved.price !== undefined ? String(saved.price) : '',
          store: saved.storeBranch || 'Melcom',
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/users', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      const authUser = req.authUser!;
      if (authUser.role !== 'admin') {
        res.json({ok: true, users: [toPublicUser(authUser)]});
        return;
      }
      const idFilter = typeof req.query.id === 'string' ? req.query.id.trim() : '';
      if (idFilter) {
        const found = await getUserById(idFilter);
        res.json({ok: true, users: found ? [toPublicUser(found)] : []});
        return;
      }
      const all = await listAllUsers();
      res.json({ok: true, users: all.map(toPublicUser)});
    } catch (err) {
      next(err);
    }
  });

  // --- Catalog Lookup & Barcodes (backed by Upstash Redis) ---

  app.get('/api/catalog/lookup', optionalApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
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
          message:
            'Enter a valid barcode or item code (letters, numbers, -, _, ., / up to 64 characters).',
          checkedAt,
        } satisfies LookupResponse);
        return;
      }

      if (req.authUser?.email) {
        await recordAppUsageEvent(req.authUser.email, 'lookup', 1, 1).catch(() => {});
      }

      const recordAndRespond = async (payload: LookupResponse) => {
        if (payload.status === 'found' && payload.item) {
          const itemCode = normalizeCode(payload.item.itemCode);
          let storedRedisBarcodes: string[] = [];
          let existingProduct: AppEntityRecord | null = null;
          try {
            if (isDistinctBarcode(queryCode, itemCode)) {
              await registerItemBarcodesInRedis(itemCode, [queryCode]);
            }
            [existingProduct, storedRedisBarcodes] = await Promise.all([
              getCollectionItem('products', itemCode),
              getItemBarcodesFromRedis(itemCode),
            ]);
          } catch {
            storedRedisBarcodes = [];
            existingProduct = null;
          }
          const mergedBarcodes = mergeDistinctBarcodes(
            itemCode,
            payload.item.barcode,
            payload.item.barcodes,
            storedRedisBarcodes,
            existingProduct?.barcode,
            existingProduct?.barcodes,
            isDistinctBarcode(queryCode, itemCode) ? queryCode : undefined,
          );
          if (
            mergedBarcodes.length > 0 &&
            mergedBarcodes.some((bc) => !storedRedisBarcodes.includes(bc))
          ) {
            await registerItemBarcodesInRedis(itemCode, mergedBarcodes).catch(() => {});
          }

          const finalItem: CatalogItem = {
            ...payload.item,
            itemCode,
            barcode: mergedBarcodes[0],
            barcodes: mergedBarcodes.length > 0 ? mergedBarcodes : undefined,
          };

          const parsedPrice = Number(finalItem.promoPrice || finalItem.sellingPrice || 0);
          const parsedQty = Number(finalItem.shop || 0);
          await saveCollectionItem('products', {
            id: finalItem.itemCode,
            code: finalItem.itemCode,
            barcode: finalItem.barcode,
            barcodes: finalItem.barcodes,
            name: finalItem.itemName || finalItem.itemCode,
            category: finalItem.department || undefined,
            price: Number.isFinite(parsedPrice) ? parsedPrice : undefined,
            quantity: Number.isFinite(parsedQty) ? parsedQty : undefined,
            storeBranch: activeShopBranch || undefined,
            createdBy: req.authUser?.email || activeUsername,
          }).catch(() => {});
          if (activeShopBranch) {
            await recordShopLookupDetail({
              storeBranch: activeShopBranch,
              itemCode: finalItem.itemCode,
              itemName: finalItem.itemName,
              barcode:
                finalItem.barcode ||
                (queryCode !== finalItem.itemCode ? queryCode : undefined),
              sellingPrice: finalItem.promoPrice || finalItem.sellingPrice,
              shopQty: finalItem.shop,
              dataSource: payload.dataSource ?? 'live',
              username: activeUsername,
            }).catch(() => {});
          }
          res.json({
            ...payload,
            item: finalItem,
          });
          return;
        }
        res.json(payload);
      };

      let upstreamResult = await queryUpstreamCatalog(queryCode);
      if (upstreamResult.status === 'found' && upstreamResult.item) {
        await recordAndRespond({
          ...upstreamResult,
          item: await enrichItemWithBarcodes(upstreamResult.item),
        });
        return;
      }

      const mappedItemCode = await resolveMappedItemCodeFromRedis(queryCode).catch(() => null);
      if (upstreamResult.status === 'not_found' && mappedItemCode && mappedItemCode !== queryCode) {
        const mappedUpstream = await queryUpstreamCatalog(mappedItemCode);
        if (mappedUpstream.status === 'found' && mappedUpstream.item) {
          await registerItemBarcodesInRedis(mappedUpstream.item.itemCode, [queryCode]).catch(() => {});
          await recordAndRespond({
            ...mappedUpstream,
            queryCode,
            item: await enrichItemWithBarcodes(mappedUpstream.item),
          });
          return;
        }
        upstreamResult = mappedUpstream;
      }

      if (upstreamResult.status === 'not_found') {
        const altVariant = /^\d{12}$/.test(queryCode)
          ? `0${queryCode}`
          : /^0\d{12}$/.test(queryCode)
            ? queryCode.slice(1)
            : null;
        if (altVariant) {
          const altUpstream = await queryUpstreamCatalog(altVariant);
          if (altUpstream.status === 'found' && altUpstream.item) {
            await registerItemBarcodesInRedis(altUpstream.item.itemCode, [queryCode, altVariant]).catch(() => {});
            await recordAndRespond({
              ...altUpstream,
              queryCode,
              item: await enrichItemWithBarcodes(altUpstream.item),
            });
            return;
          }
        }
      }

      const canFallbackToStoredCatalog =
        upstreamResult.status === 'upstream_error' ||
        (upstreamResult.status === 'not_found' && Boolean(mappedItemCode));

      const redisProduct = await findProductByCodeOrBarcodeInRedis(mappedItemCode || queryCode).catch(() => null);
      if (redisProduct) {
        const productCode = normalizeCode(redisProduct.code || redisProduct.id);
        if (isDistinctBarcode(queryCode, productCode)) {
          await registerItemBarcodesInRedis(productCode, [queryCode]).catch(() => {});
        }
        const productAsItem: CatalogItem = {
          itemCode: productCode,
          itemName: redisProduct.name || redisProduct.title || redisProduct.id,
          barcode: redisProduct.barcode,
          barcodes: redisProduct.barcodes,
          sellingPrice: redisProduct.price !== undefined ? String(redisProduct.price) : '',
          promoPrice: '',
          department: redisProduct.category || '',
          packSize: '',
          type: '',
          grnDate: '',
          penPo: '0',
          wh: '0',
          shop: redisProduct.quantity !== undefined ? String(redisProduct.quantity) : '0',
          sales: '0',
          origin: 'embedded',
        };
        await recordAndRespond({
          status: 'found',
          queryCode,
          sourceUrl: PUBLIC_SOURCE_LABEL,
          upstreamStatus: upstreamResult.upstreamStatus,
          item: await enrichItemWithBarcodes(productAsItem),
          message: upstreamResult.message,
          checkedAt,
          dataSource: 'database',
        });
        return;
      }

      const fallbackItem = findInBundledCatalog(queryCode, mappedItemCode);
      if (fallbackItem) {
        const fallbackStoredBarcodes = await getItemBarcodesFromRedis(fallbackItem.itemCode).catch(() => []);
        if (
          canFallbackToStoredCatalog ||
          isDistinctBarcode(queryCode, fallbackItem.itemCode) ||
          fallbackStoredBarcodes.length > 0
        ) {
          if (isDistinctBarcode(queryCode, fallbackItem.itemCode)) {
            await registerItemBarcodesInRedis(fallbackItem.itemCode, [queryCode]).catch(() => {});
          }
          await recordAndRespond({
            status: 'found',
            queryCode,
            sourceUrl: PUBLIC_SOURCE_LABEL,
            upstreamStatus: upstreamResult.upstreamStatus,
            item: await enrichItemWithBarcodes(fallbackItem),
            message: upstreamResult.message,
            checkedAt,
            dataSource: 'database',
          });
          return;
        }
      }

      res.json(upstreamResult);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/catalog/sync-status', optionalApprovedUser, async (_req, res, next) => {
    try {
      const catalog = readBundledCatalogFile();
      const probe = await queryUpstreamCatalog('170036');
      res.json({
        version: catalog?.parsed.version || 'csv-seed-2',
        count: Array.isArray(catalog?.parsed.items) ? catalog.parsed.items.length : 0,
        upstreamReachable: probe.status !== 'upstream_error',
        upstreamStatus: probe.upstreamStatus,
        checkedAt: new Date().toISOString(),
      } satisfies SyncStatusResponse);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/catalog/sync-batch', optionalApprovedUser, async (req, res, next) => {
    try {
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

      async function worker() {
        while (index < validCodes.length) {
          const currentIndex = index;
          index += 1;
          const code = validCodes[currentIndex];
          const result = await queryUpstreamCatalog(code);
          if (result.status === 'found' && result.item) {
            items.push(await enrichItemWithBarcodes(result.item));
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

      res.json({
        items,
        notFoundCodes,
        errorCodes,
        checkedAt: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/catalog/price-comparisons', optionalApprovedUser, async (req, res) => {
    try {
      const reportDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
      const redis = getRedis();
      const map = await redis.hgetall<Record<string, unknown>>(
        reportDate ? `d1:price_comparisons:${reportDate}` : 'd1:price_comparisons',
      );
      const records: PriceComparisonRecord[] = [];
      if (map && typeof map === 'object') {
        for (const raw of Object.values(map)) {
          if (!raw) continue;
          const parsed =
            typeof raw === 'string'
              ? (JSON.parse(raw) as PriceComparisonRecord)
              : (raw as PriceComparisonRecord);
          if (!reportDate || parsed.reportDate === reportDate) {
            records.push(parsed);
          }
        }
      }
      records.sort((a, b) => b.checkedAt.localeCompare(a.checkedAt));
      res.json({ok: true, records: records.slice(0, 2000)});
    } catch {
      res.json({ok: true, records: []});
    }
  });

  app.post('/api/catalog/price-comparisons', optionalApprovedUser, async (req, res) => {
    try {
      const incoming = Array.isArray((req.body as {records?: unknown})?.records)
        ? ((req.body as {records: PriceComparisonRecord[]}).records ?? []).slice(0, 200)
        : [];
      if (incoming.length > 0) {
        const redis = getRedis();
        const pipeline = redis.pipeline();
        const allPayload: Record<string, string> = {};
        const byDate: Record<string, Record<string, string>> = {};
        for (const rec of incoming) {
          if (!rec?.id || !rec?.reportDate || !rec?.itemCode) continue;
          const serialized = JSON.stringify(rec);
          allPayload[rec.id] = serialized;
          byDate[rec.reportDate] = byDate[rec.reportDate] || {};
          byDate[rec.reportDate][rec.id] = serialized;
        }
        if (Object.keys(allPayload).length > 0) {
          pipeline.hset('d1:price_comparisons', allPayload);
        }
        for (const [dt, fields] of Object.entries(byDate)) {
          pipeline.hset(`d1:price_comparisons:${dt}`, fields);
        }
        await pipeline.exec();
      }
      res.json({ok: true, saved: incoming.length});
    } catch {
      res.json({ok: true, saved: 0});
    }
  });

  app.get('/api/catalog/usage', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(await getAppUsageSummary(req.authUser?.email));
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/catalog/usage/sync',
    requireApprovedUser,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const body = req.body as {offlineUsesDelta?: unknown; offlineLookupsDelta?: unknown};
        const rawUses = Number(body?.offlineUsesDelta ?? 0);
        const rawLookups = Number(body?.offlineLookupsDelta ?? 0);
        const usesDelta = Number.isFinite(rawUses)
          ? Math.max(0, Math.min(10000, Math.floor(rawUses)))
          : 0;
        const lookupsDelta = Number.isFinite(rawLookups)
          ? Math.max(0, Math.min(10000, Math.floor(rawLookups)))
          : 0;
        if (lookupsDelta > 0 && req.authUser?.storeBranch) {
          await recordOfflineShopLookups(req.authUser.storeBranch, lookupsDelta);
        }
        const summary = await recordAppUsageEvent(
          req.authUser?.email,
          'sync',
          usesDelta,
          lookupsDelta,
        );
        res.json(summary);
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/catalog/shop-report',
    requireApprovedUser,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const requestedBranch =
          typeof req.query.branch === 'string' ? req.query.branch.trim() : '';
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
        res.json(await getScopedShopReports(user, requestedBranch || undefined));
      } catch (err) {
        next(err);
      }
    },
  );

  app.get('/api/catalog/barcodes', requireApprovedUser, async (_req, res, next) => {
    try {
      const {mappings, totalBarcodes} = await getAllBarcodeMappingsFromRedis();
      res.json({
        mappings,
        totalBarcodes,
        checkedAt: new Date().toISOString(),
      } satisfies BarcodeSyncResponse);
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/catalog/sync-barcodes',
    requireApprovedUser,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const rawMappings = (req.body as {mappings?: unknown})?.mappings;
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
            if (candidates.length > 0) {
              const registered = await registerItemBarcodesInRedis(itemCode, candidates);
              if (registered) {
                linkedCount += 1;
              }
              await syncProductRecordBarcodes(itemCode, candidates);
            }
          }
        }

        if (req.authUser?.storeBranch && linkedCount > 0) {
          await recordShopBarcodeLinkEvent(req.authUser.storeBranch, linkedCount);
        }

        const {mappings, totalBarcodes} = await getAllBarcodeMappingsFromRedis();
        res.json({
          mappings,
          totalBarcodes,
          checkedAt: new Date().toISOString(),
        } satisfies BarcodeSyncResponse);
      } catch (err) {
        next(err);
      }
    },
  );

  app.get('/api/catalog/data', requireApprovedUser, (req, res) => {
    const catalog = readBundledCatalogFile();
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
      res.send(zlib.gzipSync(catalog.rawJson));
      return;
    }
    res.send(catalog.rawJson);
  });

  // --- Item Expiry Register Database APIs (83,824+ Melcom register lots) ---

  const parseExpiryQueryParams = (query: express.Request['query']): ExpiryQueryParams => {
    const str = (val: unknown) => (typeof val === 'string' ? val.trim() : '');
    const strList = (...vals: unknown[]): string[] => {
      const out: string[] = [];
      for (const val of vals) {
        if (Array.isArray(val)) {
          for (const item of val) {
            if (typeof item === 'string' && item.trim()) out.push(item.trim());
          }
        } else if (typeof val === 'string' && val.trim()) {
          out.push(val.trim());
        }
      }
      return out;
    };

    const presetRaw = str(query.preset);
    const validPresets: readonly ExpiryPresetFilter[] = [
      'all',
      'expired',
      '1day',
      '7days',
      '14days',
      '30days',
      'thisMonth',
    ];
    const preset = validPresets.includes(presetRaw as ExpiryPresetFilter)
      ? (presetRaw as ExpiryPresetFilter)
      : 'all';

    const sortRaw = str(query.sortBy);
    const validSorts: readonly ExpirySortOption[] = [
      'expiryAsc',
      'expiryDesc',
      'valueDesc',
      'valueAsc',
      'qtyDesc',
      'qtyAsc',
      'nameAsc',
      'nameDesc',
      'zoneAsc',
      'storeAsc',
      'deptAsc',
    ];
    const sortBy = validSorts.includes(sortRaw as ExpirySortOption)
      ? (sortRaw as ExpirySortOption)
      : 'expiryAsc';

    const withinRaw = str(query.withinDays);
    const withinDays =
      withinRaw !== '' && Number.isFinite(Number(withinRaw)) ? Number(withinRaw) : null;

    return {
      stores: strList(query.stores, query.store),
      zones: strList(query.zones, query.zone),
      departments: strList(query.departments, query.department),
      groups: strList(query.groups, query.group),
      subGroups: strList(query.subGroups, query.subGroup),
      preset,
      expiryFrom: str(query.expiryFrom),
      expiryTo: str(query.expiryTo),
      expiryExactDate: str(query.expiryExactDate),
      withinDays,
      q: str(query.q),
      sortBy,
      page: Number(query.page) || 1,
      pageSize: Number(query.pageSize) || 50,
    };
  };

  app.get('/api/expiry-register', requireApprovedUser, async (req, res, next) => {
    try {
      const dataset = await loadExpiryRegisterDataset();
      if (!dataset) {
        res.json({
          ok: true,
          version: 'empty',
          reportDate: '',
          sourceFile: '',
          uploadedAt: '',
          page: 1,
          pageSize: 50,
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
        } satisfies ExpiryRegisterQueryResponse);
        return;
      }
      const params = parseExpiryQueryParams(req.query);
      res.json(queryExpiryRegister(dataset, params));
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/expiry-register/summary', requireApprovedUser, async (_req, res, next) => {
    try {
      const dataset = await loadExpiryRegisterDataset();
      if (!dataset) {
        res.json({
          ok: true,
          available: false,
          version: 'empty',
          reportDate: '',
          sourceFile: '',
          uploadedAt: '',
          zonesCount: 0,
          departmentsCount: 0,
          groupsCount: 0,
          subGroupsCount: 0,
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
        });
        return;
      }
      const full = queryExpiryRegister(dataset, {page: 1, pageSize: 10});
      res.json({
        ok: true,
        available: true,
        version: dataset.version,
        reportDate: dataset.reportDate,
        sourceFile: dataset.sourceFile,
        uploadedAt: dataset.uploadedAt,
        zonesCount: full.facets.zones.length,
        departmentsCount: full.facets.departments.length,
        groupsCount: full.facets.groups.length,
        subGroupsCount: full.facets.subGroups.length,
        summary: full.summary,
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/expiry-register/snapshot', requireApprovedUser, async (req, res, next) => {
    try {
      const snap = await getExpiryRegisterSnapshotGzip();
      if (!snap) {
        res.status(404).json({ok: false, message: 'Expiry register dataset not found.'});
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('Vary', 'Accept-Encoding');
      const acceptEncoding = String(req.headers['accept-encoding'] || '');
      if (acceptEncoding.includes('gzip')) {
        res.setHeader('Content-Encoding', 'gzip');
        res.send(snap.gzipBuffer);
        return;
      }
      res.send(zlib.gunzipSync(snap.gzipBuffer));
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/expiry-register/export', requireApprovedUser, async (req, res, next) => {
    try {
      const dataset = await loadExpiryRegisterDataset();
      if (!dataset) {
        res.status(404).json({ok: false, message: 'Expiry register dataset not found.'});
        return;
      }
      const params = parseExpiryQueryParams(req.query);
      const formatRaw =
        typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : 'csv';
      const format: 'csv' | 'xlsx' | 'pdf' =
        formatRaw === 'xlsx' || formatRaw === 'excel'
          ? 'xlsx'
          : formatRaw === 'pdf'
            ? 'pdf'
            : 'csv';

      const payload = getFilteredExpiryExportPayload(dataset, params);
      const dateTag = dataset.reportDate || new Date().toISOString().slice(0, 10);

      if (format === 'xlsx') {
        const buf = buildExpiryXlsxBuffer(payload.records, {
          title: 'Item Expiry Register Report',
          reportDate: dataset.reportDate,
          todayStr: payload.todayStr,
          filtersSummary: payload.filtersSummary,
          sortLabel: payload.sortLabel,
          summary: payload.summary,
        });
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="expiry-register-${dateTag}.xlsx"`,
        );
        res.send(buf);
        return;
      }

      if (format === 'pdf') {
        const buf = buildExpiryPdfBuffer(payload.records, {
          title: 'Item Expiry Register Report',
          reportDate: dataset.reportDate,
          todayStr: payload.todayStr,
          filtersSummary: payload.filtersSummary,
          sortLabel: payload.sortLabel,
          summary: payload.summary,
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="expiry-register-${dateTag}.pdf"`,
        );
        res.send(buf);
        return;
      }

      const csvBuf = buildExpiryCsvBuffer(payload.records, payload.todayStr);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="expiry-register-${dateTag}.csv"`,
      );
      res.send(csvBuf);
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/expiry-register/upload',
    requireApprovedUser,
    requireAdmin,
    async (req, res, next) => {
      try {
        const csvContent =
          typeof req.body === 'string'
            ? req.body
            : req.body && typeof (req.body as {csvContent?: unknown}).csvContent === 'string'
              ? (req.body as {csvContent: string}).csvContent
              : '';
        const fileName =
          req.body && typeof (req.body as {fileName?: unknown}).fileName === 'string'
            ? (req.body as {fileName: string}).fileName.trim().slice(0, 120) || 'EXPIRY.csv'
            : 'EXPIRY.csv';

        if (!csvContent.trim()) {
          res.status(400).json({
            ok: false,
            message: 'Select a valid Item Expiry Register CSV file to upload.',
          });
          return;
        }

        const parsed = parseExpiryRegisterCsv(csvContent, fileName);
        if (parsed.count === 0) {
          res.status(400).json({
            ok: false,
            message:
              'No valid expiry items were found in the uploaded CSV. Verify the Melcom Item Expiry Register format.',
          });
          return;
        }

        const saved = await saveExpiryRegisterDataset(parsed);
        res.status(201).json({
          ok: true,
          message: `Uploaded ${saved.count.toLocaleString()} item expiry records into the database.`,
          version: saved.version,
          reportDate: saved.reportDate,
          sourceFile: saved.sourceFile,
          uploadedAt: saved.uploadedAt,
          count: saved.count,
          zonesCount: saved.zones.filter((z) => z !== 'UNSPECIFIED').length,
          departmentsCount: saved.departments.filter((d) => d !== 'UNSPECIFIED').length,
          groupsCount: saved.groups.filter((g) => g !== 'UNSPECIFIED').length,
          subGroupsCount: saved.subGroups.filter((s) => s !== 'UNSPECIFIED').length,
        } satisfies ExpiryUploadResponse);
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/expiry-register/reimport-bundled',
    requireApprovedUser,
    requireAdmin,
    async (_req, res, next) => {
      try {
        const saved = await reimportBundledExpiryCsv();
        if (!saved) {
          res.status(404).json({
            ok: false,
            message: 'Bundled EXPIRY CSV file could not be found on the server.',
          });
          return;
        }
        res.json({
          ok: true,
          message: `Re-imported ${saved.count.toLocaleString()} expiry records from ${saved.sourceFile}.`,
          version: saved.version,
          reportDate: saved.reportDate,
          sourceFile: saved.sourceFile,
          uploadedAt: saved.uploadedAt,
          count: saved.count,
          zonesCount: saved.zones.filter((z) => z !== 'UNSPECIFIED').length,
          departmentsCount: saved.departments.filter((d) => d !== 'UNSPECIFIED').length,
          groupsCount: saved.groups.filter((g) => g !== 'UNSPECIFIED').length,
          subGroupsCount: saved.subGroups.filter((s) => s !== 'UNSPECIFIED').length,
        } satisfies ExpiryUploadResponse);
      } catch (err) {
        next(err);
      }
    },
  );

  // Block direct HTTP access to private server-side data and source files
  app.use(['/data', '/server', '/lib', '/server.ts'], (_req, res) => {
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
        const message = err instanceof Error ? err.message : 'Internal server error.';
        res.status(500).json({ok: false, message});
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
