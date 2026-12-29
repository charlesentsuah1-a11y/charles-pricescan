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
  deleteAdInRedis,
  deleteCollectionItem,
  findProductByCodeOrBarcodeInRedis,
  getAdsGloballyEnabledFromRedis,
  getAllBarcodeMappingsFromRedis,
  getAllItemBaselinesFromRedis,
  getAppUsageSummary,
  getCollectionItem,
  getCollectionsSummary,
  getItemBarcodesFromRedis,
  getRedis,
  getRedisBackendStatus,
  getScanHistory,
  getScopedShopReports,
  getUserById,
  isAppCollectionName,
  isDistinctBarcode,
  listActiveAdsFromRedis,
  listAllAdsFromRedis,
  listAllUsers,
  listCollectionItems,
  listKnownBranches,
  listPriceHistoryFromRedis,
  listPromoHistoryFromRedis,
  listReceiptDepartmentsFromRedis,
  listStockReceiptsFromRedis,
  pushScanHistoryEntry,
  recordAppUsageEvent,
  recordOfflineShopLookups,
  recordShopBarcodeLinkEvent,
  registerItemBarcodesInRedis,
  resolveMappedItemCodeFromRedis,
  restoreItemBaselineInRedis,
  runHistoryRetentionInRedis,
  sanitizeAdLinkUrl,
  saveAdInRedis,
  saveCollectionItem,
  saveItemBaselineInRedis,
  saveStockReceiptInRedis,
  setAdsGloballyEnabledInRedis,
  toPublicUser,
  upsertPriceHistoryInRedis,
  upsertPromoHistoryInRedis,
} from './lib/redis.ts';
import {
  type AuthenticatedRequest,
  createAuthRouter,
  isTrustedOriginUrl,
  optionalApprovedUser,
  requireAdmin,
  requireApprovedUser,
  verifyCookieMutationOrigin,
} from './server/auth.ts';
import {parseExpiryRegisterCsv} from './server/expiryCsvParser.ts';
import {
  type ExpiryPresetFilter,
  type ExpiryQueryParams,
  type ExpirySortOption,
  findItemInExpiryRegister,
  getExpiryRegisterSnapshotGzip,
  getFilteredExpiryExportPayload,
  loadExpiryRegisterDataset,
  queryExpiryRegister,
  reimportBundledExpiryCsv,
  saveExpiryRegisterDataset,
} from './server/expiryStore.ts';
import {
  buildExpiryCsvBuffer,
  buildExpiryOdsBuffer,
  buildExpiryPdfBuffer,
  buildExpiryXlsBuffer,
  buildExpiryXlsxBuffer,
} from './server/reportExporter.ts';
import {
  CURRENT_APP_VERSION,
  DEFAULT_UPGRADE_RECOMMENDATION,
  DEFAULT_WHATS_NEW,
} from './src/constants/appRelease.ts';
import {
  mergeDepartmentOptions,
  normalizeDepartmentLabel,
} from './src/constants/departments.ts';
import {resolveKnownOrCustomBranch} from './src/constants/storeBranches.ts';
import {hydrateCatalogSeedPayload} from './src/utils/datasetCodec.ts';
import {
  APP_TIMEZONE,
  computePromoLifecycleStatus,
  extractUpstreamPromoDates,
  getMonitorDateString,
  normalizeMonitorDate,
} from './src/utils/pricePromoMonitor.ts';
import type {
  AdRecord,
  AppEntityRecord,
  BarcodeSyncResponse,
  CatalogItem,
  CatalogSeedPayload,
  DailySyncProgress,
  DailySyncStatusResponse,
  ExpiryRegisterQueryResponse,
  ExpiryUploadResponse,
  ItemPriceBaseline,
  LookupResponse,
  PriceComparisonCategory,
  PriceComparisonRecord,
  PriceHistoryRecord,
  PromoHistoryRecord,
  ScanHistoryEntry,
  StockReceiptRecord,
  StoreDepartmentActivity,
  SyncAttentionItem,
  SyncStatusResponse,
} from './src/types/catalog.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const UPSTREAM_HOST = Buffer.from('aXRlbS5tZWxjb20uY29t', 'base64').toString('utf8');
const DEFAULT_UPSTREAM_LOOKUP_URL = `http://${UPSTREAM_HOST}/postfolder/ajaxpost.php`;
const PUBLIC_SOURCE_LABEL = 'Company Live Catalog';
const BARCODE_PATTERN = /^[A-Z0-9\-_./]{1,64}$/;

function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase();
}

let cachedBundledCatalog: {
  filePath: string;
  mtimeMs: number;
  rawJson: string;
  gzipBuffer: Buffer;
  parsed: CatalogSeedPayload;
} | null = null;

function readBundledCatalogFile(): {
  rawJson: string;
  gzipBuffer: Buffer;
  parsed: CatalogSeedPayload;
} | null {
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
      const stat = fs.statSync(filePath);
      if (
        cachedBundledCatalog &&
        cachedBundledCatalog.filePath === filePath &&
        cachedBundledCatalog.mtimeMs === stat.mtimeMs
      ) {
        return cachedBundledCatalog;
      }
      const rawJson = fs.readFileSync(filePath, 'utf8');
      const parsed = hydrateCatalogSeedPayload(JSON.parse(rawJson) as unknown);
      if (!parsed) continue;
      cachedBundledCatalog = {
        filePath,
        mtimeMs: stat.mtimeMs,
        rawJson,
        gzipBuffer: zlib.gzipSync(rawJson),
        parsed,
      };
      return cachedBundledCatalog;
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

  const promoDates = extractUpstreamPromoDates(row);
  const nowIso = new Date().toISOString();
  const branchName =
    asCleanString(row['BRANCH']) ||
    asCleanString(row['STORE']) ||
    asCleanString(row['SHOP_NAME']) ||
    undefined;
  const stockStatus =
    asCleanString(row['STOCK_STATUS']) || asCleanString(row['STATUS']) || undefined;
  const category =
    asCleanString(row['CATEGORY']) || asCleanString(row['GROUP']) || undefined;

  return enrichItemWithBarcodes({
    itemName: asCleanString(row['ITEM_NAME']),
    itemCode,
    barcode: candidateBarcodes[0],
    barcodes: candidateBarcodes.length > 0 ? candidateBarcodes : undefined,
    sellingPrice: asCleanString(row['SELLING_PRICE']),
    promoPrice: asCleanString(row['PROMO_PRICE']),
    promoStartDate: promoDates.promoStartDate,
    promoEndDate: promoDates.promoEndDate,
    department: asCleanString(row['DEPT']),
    packSize: asCleanString(row['PACK_SIZE']),
    type: asCleanString(row['TYPE']),
    grnDate: asCleanString(row['DT_GRN_DATE']),
    penPo: asCleanString(row['PEN_PO']),
    wh: asCleanString(row['WH']),
    shop: asCleanString(row['SHOP']),
    sales: asCleanString(row['SALES']),
    branchName,
    stockStatus,
    category,
    updatedAt: nowIso,
    lastLiveLookupAt: nowIso,
    origin: 'live',
  });
}

const UPSTREAM_BACKOFF_MS = 30_000;
const CONFIGURED_LOOKUP_BYPASS_MS = 5 * 60_000;
let upstreamBackoffUntilMs = 0;
let upstreamBackoffMessage = 'Live catalog is currently unreachable — using local database.';
let configuredLookupBypassUntilMs = 0;

function isSameLookupEndpoint(a: URL, b: URL): boolean {
  return (
    a.hostname.toLowerCase() === b.hostname.toLowerCase() &&
    a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '')
  );
}

function buildCandidateLookupUrls(baseUrl: URL, options?: {fastMode?: boolean}): {
  candidates: Array<{url: URL; isConfiguredOverride: boolean}>;
} {
  const defaultUrl = new URL(DEFAULT_UPSTREAM_LOOKUP_URL);
  const usingConfiguredOverride = !isSameLookupEndpoint(baseUrl, defaultUrl);
  const fastMode = Boolean(options?.fastMode);
  const bypassConfigured = usingConfiguredOverride && Date.now() < configuredLookupBypassUntilMs;

  const candidates: Array<{url: URL; isConfiguredOverride: boolean}> = [];
  const pushUnique = (u: URL, isConfiguredOverride: boolean) => {
    const key = u.toString();
    if (!candidates.some((entry) => entry.url.toString() === key)) {
      candidates.push({url: u, isConfiguredOverride});
    }
  };

  if (bypassConfigured) {
    // Configured override recently returned HTML/non-JSON or failed; hit the working live endpoint first.
    pushUnique(defaultUrl, false);
    if (!fastMode) {
      pushUnique(new URL(baseUrl.toString()), true);
    }
    return {candidates};
  }

  // Always try the configured/default protocol first (item.melcom.com serves HTTP only;
  // forcing HTTPS first wasted a timeout/502 round-trip on every single lookup and sync).
  pushUnique(new URL(baseUrl.toString()), usingConfiguredOverride);

  if (usingConfiguredOverride) {
    // Always include the default JSON catalog endpoint as fallback so a misconfigured
    // COMPANY_LOOKUP_URL (e.g. pointing at an HTML SPA) never breaks live lookups or Daily Sync.
    pushUnique(defaultUrl, false);
  } else if (!fastMode) {
    if (baseUrl.protocol === 'http:') {
      const httpsAlt = new URL(baseUrl.toString());
      httpsAlt.protocol = 'https:';
      pushUnique(httpsAlt, false);
    } else if (baseUrl.protocol === 'https:') {
      const httpAlt = new URL(baseUrl.toString());
      httpAlt.protocol = 'http:';
      pushUnique(httpAlt, false);
    }
  }

  return {candidates};
}

function parseServerUpstreamJsonArray(rawText: string): unknown[] | null {
  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return null;
  try {
    const parsed = JSON.parse(cleaned) as unknown;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    const startIdx = cleaned.indexOf('[');
    const endIdx = cleaned.lastIndexOf(']');
    if (startIdx >= 0 && endIdx > startIdx) {
      try {
        const sliced = JSON.parse(cleaned.slice(startIdx, endIdx + 1)) as unknown;
        return Array.isArray(sliced) ? sliced : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function fetchWithServerTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      redirect: 'follow',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function queryUpstreamCatalog(
  queryCode: string,
  options?: {fastMode?: boolean},
): Promise<LookupResponse> {
  const fastMode = Boolean(options?.fastMode);
  const checkedAt = new Date().toISOString();
  if (Date.now() < upstreamBackoffUntilMs) {
    return {
      status: 'upstream_error',
      queryCode,
      sourceUrl: PUBLIC_SOURCE_LABEL,
      message: upstreamBackoffMessage,
      checkedAt,
    };
  }
  const primaryUrl = resolveSafeLookupUrl();
  const {candidates: candidateEntries} = buildCandidateLookupUrls(primaryUrl, {fastMode});
  const timeoutMs = fastMode ? 3500 : 8000;

  let lastStatus: number | undefined;
  let lastErrorMessage = 'Live catalog is currently unreachable — using local database.';
  let sawAnyHttpResponse = false;
  let configuredOverrideFailed = false;

  for (let cIdx = 0; cIdx < candidateEntries.length; cIdx += 1) {
    const {url: candidate, isConfiguredOverride} = candidateEntries[cIdx];
    const getUrl = new URL(candidate.toString());
    getUrl.searchParams.set('itemCode', queryCode);
    const commonHeaders = {
      Accept: 'application/json, text/plain, */*',
    };

    const maxAttempts = !fastMode && cIdx === 0 ? 2 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let upstreamResponse: Response;
      let responseText = '';
      try {
        upstreamResponse = await fetchWithServerTimeout(
          getUrl.toString(),
          {method: 'GET', headers: commonHeaders},
          timeoutMs,
        );

        if (upstreamResponse.status === 405) {
          upstreamResponse = await fetchWithServerTimeout(
            candidate.toString(),
            {
              method: 'POST',
              headers: {
                ...commonHeaders,
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
              },
              body: new URLSearchParams({itemCode: queryCode}).toString(),
            },
            timeoutMs,
          );
        }

        sawAnyHttpResponse = true;
        lastStatus = upstreamResponse.status;
        responseText = await upstreamResponse.text();
      } catch (error) {
        if (isConfiguredOverride) configuredOverrideFailed = true;
        const isTimeout =
          error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
        lastErrorMessage = isTimeout
          ? 'Connection to the live catalog timed out — using local database.'
          : 'Live catalog is currently unreachable — using local database.';
        if (attempt < maxAttempts && !isConfiguredOverride) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        break;
      }

      if (!upstreamResponse.ok) {
        if (isConfiguredOverride) configuredOverrideFailed = true;
        lastErrorMessage = `Live catalog returned HTTP ${upstreamResponse.status}.`;
        if (upstreamResponse.status >= 500 && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        break;
      }

      const parsed = parseServerUpstreamJsonArray(responseText);
      if (!parsed) {
        if (isConfiguredOverride) configuredOverrideFailed = true;
        lastErrorMessage = 'Live catalog returned an unexpected non-JSON response.';
        break;
      }

      upstreamBackoffUntilMs = 0;
      if (isConfiguredOverride) {
        configuredLookupBypassUntilMs = 0;
      } else if (configuredOverrideFailed) {
        configuredLookupBypassUntilMs = Date.now() + CONFIGURED_LOOKUP_BYPASS_MS;
      }

      if (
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
          syncStatus: 'online_updated',
          lastLiveLookupAt: item.lastLiveLookupAt || checkedAt,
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
    }
  }

  if (!sawAnyHttpResponse) {
    upstreamBackoffUntilMs = Date.now() + UPSTREAM_BACKOFF_MS;
    upstreamBackoffMessage = lastErrorMessage;
  }

  return {
    status: 'upstream_error',
    queryCode,
    sourceUrl: PUBLIC_SOURCE_LABEL,
    upstreamStatus: lastStatus,
    message: lastErrorMessage,
    checkedAt,
  };
}

const DAILY_SYNC_META_KEY = 'catalog:daily_sync_meta';

interface StoredDailySyncMeta {
  syncRef: string | null;
  lastSyncDate: string | null;
  lastSyncAt: string | null;
  lastSyncSummary: string | null;
  lastTriggerSource: 'scheduled' | 'manual' | null;
  lastTriggerBy: string | null;
  checkedCount: number;
  scannedCount: number;
  priceChangeCount: number;
  promoChangeCount: number;
  newPromoCount: number;
  promoUpdatedCount: number;
  endedPromoCount: number;
  updatedProductsCount: number;
  attentionCount: number;
  failedCount: number;
  attentionItems: SyncAttentionItem[];
}

let dailyServerSyncRunning = false;
let liveDailySyncProgress: DailySyncProgress | null = null;
let dailyMidnightTimer: ReturnType<typeof setTimeout> | null = null;

function getNextMidnightAccraIso(from: Date = new Date()): {iso: string; delayMs: number} {
  // Africa/Accra is GMT+0 all year without DST
  const next = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + 1, 0, 0, 5, 0),
  );
  const delayMs = Math.max(10_000, next.getTime() - from.getTime());
  return {iso: next.toISOString(), delayMs};
}

function parseServerPrice(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.max(0, Math.round(raw * 100) / 100) : 0;
  }
  const str = String(raw ?? '').replace(/[^0-9.\-]/g, '');
  const n = Number(str);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

function parseBaselineFromNotes(notes?: string): {
  regularPrice: number;
  promoPrice: number;
  promoStartDate: string;
  promoEndDate: string;
} {
  const txt = String(notes || '');
  const regMatch = /REG:([0-9.]+)/i.exec(txt);
  const promoMatch = /PROMO:([0-9.]+)/i.exec(txt);
  const startMatch = /START:([0-9\-/]+)/i.exec(txt);
  const endMatch = /END:([0-9\-/]+)/i.exec(txt);
  return {
    regularPrice: regMatch ? parseServerPrice(regMatch[1]) : 0,
    promoPrice: promoMatch ? parseServerPrice(promoMatch[1]) : 0,
    promoStartDate: startMatch ? normalizeMonitorDate(startMatch[1]) : '',
    promoEndDate: endMatch ? normalizeMonitorDate(endMatch[1]) : '',
  };
}

async function readDailySyncMeta(): Promise<StoredDailySyncMeta> {
  try {
    const raw = await getRedis().get<string | StoredDailySyncMeta>(DAILY_SYNC_META_KEY);
    if (raw) {
      const parsed =
        typeof raw === 'string'
          ? (JSON.parse(raw) as Partial<StoredDailySyncMeta>)
          : (raw as Partial<StoredDailySyncMeta>);
      const checkedCount = Number(parsed.checkedCount ?? 0);
      return {
        syncRef: parsed.syncRef ?? null,
        lastSyncDate: parsed.lastSyncDate ?? null,
        lastSyncAt: parsed.lastSyncAt ?? null,
        lastSyncSummary: parsed.lastSyncSummary ?? null,
        lastTriggerSource:
          parsed.lastTriggerSource === 'manual' || parsed.lastTriggerSource === 'scheduled'
            ? parsed.lastTriggerSource
            : null,
        lastTriggerBy: parsed.lastTriggerBy ?? null,
        checkedCount,
        scannedCount: Number(parsed.scannedCount ?? checkedCount),
        priceChangeCount: Number(parsed.priceChangeCount ?? 0),
        promoChangeCount: Number(parsed.promoChangeCount ?? 0),
        newPromoCount: Number(parsed.newPromoCount ?? 0),
        promoUpdatedCount: Number(parsed.promoUpdatedCount ?? 0),
        endedPromoCount: Number(parsed.endedPromoCount ?? 0),
        updatedProductsCount: Number(parsed.updatedProductsCount ?? 0),
        attentionCount: Number(parsed.attentionCount ?? 0),
        failedCount: Number(parsed.failedCount ?? 0),
        attentionItems: Array.isArray(parsed.attentionItems) ? parsed.attentionItems.slice(0, 25) : [],
      };
    }
  } catch {
    // Ignore storage read failure
  }
  return {
    syncRef: null,
    lastSyncDate: null,
    lastSyncAt: null,
    lastSyncSummary: null,
    lastTriggerSource: null,
    lastTriggerBy: null,
    checkedCount: 0,
    scannedCount: 0,
    priceChangeCount: 0,
    promoChangeCount: 0,
    newPromoCount: 0,
    promoUpdatedCount: 0,
    endedPromoCount: 0,
    updatedProductsCount: 0,
    attentionCount: 0,
    failedCount: 0,
    attentionItems: [],
  };
}

async function buildDailySyncStatusResponse(): Promise<DailySyncStatusResponse> {
  const meta = await readDailySyncMeta();
  const next = getNextMidnightAccraIso();
  const currentGmtDate = getMonitorDateString();
  const scanned = Number(meta.scannedCount ?? meta.checkedCount ?? 0);
  const priceChanges = Number(meta.priceChangeCount ?? 0);
  const promoChanges = Number(meta.promoChangeCount ?? 0);
  const newPromos = Number(meta.newPromoCount ?? 0);
  const promoUpdated = Number(meta.promoUpdatedCount ?? 0);
  const ended = Number(meta.endedPromoCount ?? 0);
  const dbUpdated = Number(meta.updatedProductsCount ?? 0);
  const attention = Number(meta.attentionCount ?? 0);
  const failed = Number(meta.failedCount ?? 0);
  const ref = meta.syncRef ?? null;
  return {
    ok: true,
    schedulerActive: true,
    scheduleTime: '00:00',
    timezone: APP_TIMEZONE,
    running: dailyServerSyncRunning,
    syncRef: ref,
    ref,
    lastSyncDate: meta.lastSyncDate,
    lastSyncAt: meta.lastSyncAt,
    lastSyncSummary: meta.lastSyncSummary,
    currentGmtDate,
    syncedToday: meta.lastSyncDate === currentGmtDate,
    lastTriggerSource: meta.lastTriggerSource,
    lastTriggerBy: meta.lastTriggerBy,
    nextScheduledSyncAt: next.iso,
    checkedCount: Number(meta.checkedCount ?? scanned),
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
    attentionItems: Array.isArray(meta.attentionItems) ? meta.attentionItems : [],
    progress: liveDailySyncProgress,
  };
}

async function runServerDailyMidnightSync(options?: {
  force?: boolean;
  triggerSource?: 'scheduled' | 'manual';
  triggeredBy?: string | null;
}): Promise<DailySyncStatusResponse> {
  const today = getMonitorDateString();
  if (dailyServerSyncRunning) {
    return buildDailySyncStatusResponse();
  }
  const existingMeta = await readDailySyncMeta();
  if (dailyServerSyncRunning) {
    return buildDailySyncStatusResponse();
  }
  if (!options?.force && existingMeta.lastSyncDate === today) {
    return buildDailySyncStatusResponse();
  }
  if (
    !options?.force &&
    options?.triggeredBy === 'boot-after-00:00-gmt' &&
    existingMeta.lastSyncAt
  ) {
    const lastAttemptMs = Date.parse(existingMeta.lastSyncAt);
    if (Number.isFinite(lastAttemptMs) && Date.now() - lastAttemptMs < 30 * 60_000) {
      return buildDailySyncStatusResponse();
    }
  }
  const effectiveTriggerSource: 'scheduled' | 'manual' =
    options?.triggerSource ?? (options?.force ? 'manual' : 'scheduled');
  const effectiveTriggeredBy =
    options?.triggeredBy ??
    (effectiveTriggerSource === 'manual' ? 'manual-user' : 'auto-00:00-gmt');

  dailyServerSyncRunning = true;
  const syncRef = `SYNC-${today.replace(/-/g, '')}-${Date.now().toString(36).toUpperCase()}`;
  const syncStartedAt = new Date().toISOString();
  liveDailySyncProgress = {
    phase: 'loading',
    syncRef,
    totalCount: 0,
    processedCount: 0,
    percent: 0,
    startedAt: syncStartedAt,
    priceChangeCount: 0,
    promoChangeCount: 0,
    newPromoCount: 0,
    promoUpdatedCount: 0,
    endedPromoCount: 0,
    updatedProductsCount: 0,
    attentionCount: 0,
    failedCount: 0,
  };
  try {
    const [existingProducts, existingBaselines, barcodeData, existingPromoHist] = await Promise.all([
      listCollectionItems('products').catch(() => [] as AppEntityRecord[]),
      getAllItemBaselinesFromRedis().catch(() => ({} as Record<string, ItemPriceBaseline>)),
      getAllBarcodeMappingsFromRedis().catch(() => ({mappings: {}, totalBarcodes: 0})),
      listPromoHistoryFromRedis().catch(() => [] as PromoHistoryRecord[]),
    ]);

    const productByCode = new Map<string, AppEntityRecord>();
    const targetCodesSet = new Set<string>();
    for (const p of existingProducts) {
      const code = normalizeCode(p.code || p.id);
      if (!code || !BARCODE_PATTERN.test(code)) continue;
      productByCode.set(code, p);
      targetCodesSet.add(code);
    }
    for (const code of Object.keys(existingBaselines)) {
      if (code && BARCODE_PATTERN.test(code)) {
        targetCodesSet.add(code);
      }
    }
    for (const itemCode of Object.keys(barcodeData.mappings || {})) {
      const code = normalizeCode(itemCode);
      if (code && BARCODE_PATTERN.test(code)) {
        targetCodesSet.add(code);
      }
    }

    // Include ALL items from the full bundled catalog so every item is scanned daily (no 300 cap)
    const bundled = readBundledCatalogFile();
    if (bundled && Array.isArray(bundled.parsed.items) && bundled.parsed.items.length > 0) {
      for (const tuple of bundled.parsed.items) {
        const code = normalizeCode(String(tuple?.[0] || ''));
        if (!code || !BARCODE_PATTERN.test(code)) continue;
        targetCodesSet.add(code);
      }
    }

    // Map latest historical promo per item code (for fallback baseline when catalog:item_baselines is not yet seeded)
    const latestPromoByItem = new Map<string, PromoHistoryRecord>();
    for (const rec of existingPromoHist) {
      const key = normalizeCode(rec.itemCode);
      if (!latestPromoByItem.has(key)) {
        latestPromoByItem.set(key, rec);
      }
    }

    const targetCodes = Array.from(targetCodesSet);
    const nowIso = new Date().toISOString();
    const comparisonRecords: PriceComparisonRecord[] = [];
    const priceHistoryRecords: PriceHistoryRecord[] = [];
    const promoHistoryRecords: PromoHistoryRecord[] = [];
    const attentionItems: SyncAttentionItem[] = [];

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

    const CONCURRENCY = 24;
    let cursor = 0;
    let abortedDueToUpstream = false;
    let lastProgressAt = 0;

    liveDailySyncProgress = {
      phase: 'scanning',
      syncRef,
      totalCount: targetCodes.length,
      processedCount: 0,
      percent: 0,
      startedAt: syncStartedAt,
      priceChangeCount: 0,
      promoChangeCount: 0,
      newPromoCount: 0,
      promoUpdatedCount: 0,
      endedPromoCount: 0,
      updatedProductsCount: 0,
      attentionCount: 0,
      failedCount: 0,
    };

    const syncProgressSnapshot = (_currentItemCode?: string, forceUpdate = false) => {
      const nowMs = Date.now();
      if (!forceUpdate && checkedCount % 25 !== 0 && nowMs - lastProgressAt < 250) {
        return;
      }
      lastProgressAt = nowMs;
      const total = targetCodes.length;
      const pct =
        total > 0
          ? checkedCount >= total
            ? 100
            : Math.min(99.9, Math.floor((checkedCount / total) * 1000) / 10)
          : 0;
      liveDailySyncProgress = {
        phase: 'scanning',
        syncRef,
        totalCount: total,
        processedCount: checkedCount,
        percent: pct,
        startedAt: syncStartedAt,
        priceChangeCount,
        promoChangeCount,
        newPromoCount,
        promoUpdatedCount,
        endedPromoCount,
        updatedProductsCount,
        attentionCount,
        failedCount,
      };
    };

    // Fail fast with a single reachability probe before spawning workers over all catalog items
    if (targetCodes.length > 0) {
      const probe = await queryUpstreamCatalog(targetCodes[0]);
      if (probe.status === 'upstream_error') {
        abortedDueToUpstream = true;
      }
    }

    async function worker() {
      while (cursor < targetCodes.length) {
        if (abortedDueToUpstream || Date.now() < upstreamBackoffUntilMs) {
          abortedDueToUpstream = true;
          break;
        }
        const idx = cursor;
        cursor += 1;
        const code = targetCodes[idx];
        const lookup = await queryUpstreamCatalog(code, {fastMode: true});
        checkedCount += 1;
        syncProgressSnapshot(code);
        if (lookup.status === 'upstream_error' && Date.now() < upstreamBackoffUntilMs) {
          abortedDueToUpstream = true;
          break;
        }
        if (lookup.status !== 'found' || !lookup.item) {
          continue;
        }
        reachableCount += 1;
        const live = lookup.item;
        const itemCode = normalizeCode(live.itemCode);
        const existing = productByCode.get(itemCode);
        const existingBaseline = existingBaselines[itemCode] || null;
        const notesParsed = parseBaselineFromNotes(existing?.notes);
        const fallbackTuple = existing || existingBaseline ? null : findInBundledCatalog(itemCode);
        const prevPromoRec = latestPromoByItem.get(itemCode);

        // Dynamic baseline: ALWAYS compare against the LATEST verified database baseline
        // Regular selling price baseline never conflates with promo price
        const dbSellingPrice =
          existingBaseline && existingBaseline.sellingPrice > 0
            ? existingBaseline.sellingPrice
            : notesParsed.regularPrice > 0
              ? notesParsed.regularPrice
              : existing
                ? parseServerPrice(existing.price)
                : parseServerPrice(fallbackTuple?.sellingPrice);

        const dbPromoPrice = existingBaseline
          ? existingBaseline.promoStatus === 'Ended' || existingBaseline.promoStatus === 'None'
            ? 0
            : existingBaseline.promoPrice
          : notesParsed.promoPrice > 0
            ? notesParsed.promoPrice
            : prevPromoRec && prevPromoRec.promoStatus !== 'Ended'
              ? parseServerPrice(prevPromoRec.promoPrice)
              : 0;

        const prevPromoStart = existingBaseline
          ? existingBaseline.promoStartDate
          : notesParsed.promoStartDate || normalizeMonitorDate(prevPromoRec?.promoStartDate);
        const prevPromoEnd = existingBaseline
          ? existingBaseline.promoEndDate
          : notesParsed.promoEndDate || normalizeMonitorDate(prevPromoRec?.promoEndDate);

        const liveSellingPrice = parseServerPrice(live.sellingPrice);
        const rawLivePromoPrice = parseServerPrice(live.promoPrice);
        const livePromoStart = normalizeMonitorDate(live.promoStartDate);
        const livePromoEnd = normalizeMonitorDate(live.promoEndDate);

        // Determine whether live promo is genuinely ended (missing price or end date in past)
        const livePromoExpiredByDate = Boolean(livePromoEnd && livePromoEnd < today);
        const hasValidLivePromo = rawLivePromoPrice > 0 && !livePromoExpiredByDate;
        const effectiveLivePromoPrice = hasValidLivePromo ? rawLivePromoPrice : 0;

        const hasPriceChange =
          dbSellingPrice > 0 &&
          liveSellingPrice > 0 &&
          Math.abs(liveSellingPrice - dbSellingPrice) >= 0.005;
        const priceDiff = hasPriceChange
          ? Math.round((liveSellingPrice - dbSellingPrice) * 100) / 100
          : 0;
        const priceDiffPct =
          hasPriceChange && dbSellingPrice > 0
            ? Math.round((priceDiff / dbSellingPrice) * 10000) / 100
            : null;

        // Replacement promo check: if a promo existed and the source gives a DIFFERENT active promo
        const isPromoPriceChanged =
          dbPromoPrice > 0 &&
          hasValidLivePromo &&
          Math.abs(effectiveLivePromoPrice - dbPromoPrice) >= 0.005;
        const isPromoPeriodChanged =
          dbPromoPrice > 0 &&
          hasValidLivePromo &&
          ((Boolean(livePromoStart) && livePromoStart !== prevPromoStart) ||
            (Boolean(livePromoEnd) && livePromoEnd !== prevPromoEnd));

        const isNewPromo = dbPromoPrice <= 0 && hasValidLivePromo;
        const isEndedPromo = dbPromoPrice > 0 && !hasValidLivePromo;
        const hasPromoChange = isPromoPriceChanged;
        const promoDiff = hasPromoChange
          ? Math.round((effectiveLivePromoPrice - dbPromoPrice) * 100) / 100
          : 0;
        const promoDiffPct =
          hasPromoChange && dbPromoPrice > 0
            ? Math.round((promoDiff / dbPromoPrice) * 10000) / 100
            : null;

        const resolvedSellingPrice = liveSellingPrice > 0 ? liveSellingPrice : dbSellingPrice;
        const promoDiscount =
          hasValidLivePromo && resolvedSellingPrice > effectiveLivePromoPrice
            ? Math.round((resolvedSellingPrice - effectiveLivePromoPrice) * 100) / 100
            : 0;
        const promoDiscountPct =
          hasValidLivePromo && resolvedSellingPrice > 0 && promoDiscount > 0
            ? Math.round((promoDiscount / resolvedSellingPrice) * 10000) / 100
            : null;

        const resolvedPromoStatus = hasValidLivePromo
          ? computePromoLifecycleStatus({
              promoPrice: effectiveLivePromoPrice,
              promoStartDate: livePromoStart || prevPromoStart,
              promoEndDate: livePromoEnd || prevPromoEnd,
              todayStr: today,
            })
          : isEndedPromo
            ? 'Ended'
            : 'None';

        const anyChange =
          hasPriceChange || isNewPromo || isEndedPromo || hasPromoChange || isPromoPeriodChanged;
        const needsBaselineInit = !existingBaseline && resolvedSellingPrice > 0;
        const hasCatalogMetadataChange =
          !existing ||
          Boolean(live.itemName && live.itemName !== existing.name) ||
          Boolean(live.department && live.department !== existing.category) ||
          Boolean(live.barcode && live.barcode !== existing.barcode) ||
          Boolean(
            Array.isArray(live.barcodes) &&
              live.barcodes.some((bc) => !existing.barcodes?.includes(bc)),
          );

        // If NO change against latest baseline AND no new/changed catalog metadata, skip writes
        if (!anyChange && !needsBaselineInit && !hasCatalogMetadataChange) {
          continue;
        }

        const effectiveActivePrice = hasValidLivePromo
          ? effectiveLivePromoPrice
          : resolvedSellingPrice;

        const newBaseline: ItemPriceBaseline = {
          itemCode,
          sellingPrice: resolvedSellingPrice,
          promoPrice: hasValidLivePromo ? effectiveLivePromoPrice : 0,
          promoStartDate: hasValidLivePromo ? livePromoStart || prevPromoStart : '',
          promoEndDate: hasValidLivePromo ? livePromoEnd || prevPromoEnd : '',
          promoStatus: resolvedPromoStatus,
          promoDiscount,
          promoDiscountPct,
          updatedAt: nowIso,
          lastSyncRef: syncRef,
        };

        const notesString = hasValidLivePromo
          ? `PROMO:${effectiveLivePromoPrice.toFixed(2)}|REG:${resolvedSellingPrice.toFixed(2)}|START:${newBaseline.promoStartDate}|END:${newBaseline.promoEndDate}|STATUS:${resolvedPromoStatus}|DISC:${promoDiscount.toFixed(2)}`
          : `REG:${resolvedSellingPrice.toFixed(2)}|STATUS:${isEndedPromo ? 'Ended' : 'Regular'}`;

        // Snapshot previous state for atomic rollback if commit fails
        const previousProductSnapshot = existing ? {...existing} : null;
        const previousBaselineSnapshot = existingBaseline ? {...existingBaseline} : null;

        try {
          await saveCollectionItem('products', {
            ...(existing ?? {}),
            id: itemCode,
            code: itemCode,
            barcode: live.barcode || existing?.barcode,
            barcodes: live.barcodes ?? existing?.barcodes,
            name: live.itemName || existing?.name || itemCode,
            category: live.department || existing?.category,
            price: effectiveActivePrice > 0 ? effectiveActivePrice : existing?.price,
            quantity: Number.isFinite(Number(live.shop))
              ? Number(live.shop)
              : existing?.quantity,
            notes: notesString,
            storeBranch: existing?.storeBranch || 'Demaadi',
            createdBy: existing?.createdBy || 'daily-00:00-sync',
          });
          if (anyChange || needsBaselineInit) {
            await saveItemBaselineInRedis(newBaseline);
            existingBaselines[itemCode] = newBaseline;
          }
          if (anyChange || hasCatalogMetadataChange) {
            updatedProductsCount += 1;
          }
        } catch (err) {
          // Roll back to pre-update snapshot on failure so baseline & product never diverge
          try {
            if (previousProductSnapshot) {
              await saveCollectionItem('products', previousProductSnapshot);
            }
            await restoreItemBaselineInRedis(itemCode, previousBaselineSnapshot);
          } catch {
            // Preserve original error
          }
          const errMsg = err instanceof Error ? err.message : 'Database update failed';
          failedCount += 1;
          attentionCount += 1;
          if (attentionItems.length < 25) {
            attentionItems.push({
              itemCode,
              itemName: live.itemName || existing?.name || itemCode,
              reason: errMsg,
              occurredAt: nowIso,
            });
          }
          // Record failed attempt in permanent history without advancing baseline
          if (hasPriceChange) {
            priceHistoryRecords.push({
              id: `${today}::${itemCode}::${syncRef}::ERR`,
              itemCode,
              itemName: live.itemName || existing?.name || itemCode,
              barcode: live.barcode || existing?.barcode,
              department: live.department || existing?.category || 'GENERAL',
              previousPrice: dbSellingPrice,
              newPrice: liveSellingPrice,
              priceDiff,
              priceDiffPct,
              previousPromoPrice: dbPromoPrice > 0 ? dbPromoPrice : undefined,
              newPromoPrice: hasValidLivePromo ? effectiveLivePromoPrice : 0,
              changeType: priceDiff > 0 ? 'increase' : 'reduction',
              dateRecorded: today,
              detectedAt: nowIso,
              syncRef,
              updateStatus: 'failed',
              errorMessage: errMsg,
            });
          }
          continue;
        }

        if (!anyChange) {
          continue;
        }

        if (hasPriceChange) priceChangeCount += 1;
        if (hasPromoChange) promoChangeCount += 1;
        if (isNewPromo) newPromoCount += 1;
        if (hasPromoChange || isPromoPeriodChanged) promoUpdatedCount += 1;
        if (isEndedPromo) endedPromoCount += 1;

        const categories: PriceComparisonCategory[] = [];
        if (hasPriceChange) categories.push('price_change');
        if (hasPromoChange) categories.push('promo_change');
        if (isNewPromo) categories.push('new_promo');
        if (isEndedPromo) categories.push('ended_promo');

        comparisonRecords.push({
          id: `${today}::${itemCode}`,
          reportDate: today,
          itemCode,
          itemName: live.itemName || existing?.name || itemCode,
          barcode: live.barcode || existing?.barcode,
          department: live.department || existing?.category || 'GENERAL',
          dbSellingPrice,
          liveSellingPrice: resolvedSellingPrice,
          priceDiff,
          priceDiffPct,
          dbPromoPrice,
          livePromoPrice: effectiveLivePromoPrice,
          promoDiff,
          promoDiffPct,
          hasPriceChange,
          hasPromoChange,
          isNewPromo,
          isEndedPromo,
          categories,
          checkedAt: nowIso,
          syncRef,
          updateStatus: 'updated',
        });

        // Permanent history record with unique ID per syncRef (never overwrites prior changes!)
        if (hasPriceChange) {
          priceHistoryRecords.push({
            id: `${today}::${itemCode}::${syncRef}`,
            itemCode,
            itemName: live.itemName || existing?.name || itemCode,
            barcode: live.barcode || existing?.barcode,
            department: live.department || existing?.category || 'GENERAL',
            previousPrice: dbSellingPrice,
            newPrice: liveSellingPrice,
            priceDiff,
            priceDiffPct,
            previousPromoPrice: dbPromoPrice > 0 ? dbPromoPrice : undefined,
            newPromoPrice: hasValidLivePromo ? effectiveLivePromoPrice : 0,
            changeType: priceDiff > 0 ? 'increase' : 'reduction',
            dateRecorded: today,
            detectedAt: nowIso,
            syncRef,
            updateStatus: 'updated',
          });
        }

        if (
          isNewPromo ||
          isEndedPromo ||
          hasPromoChange ||
          isPromoPeriodChanged ||
          (hasPriceChange && hasValidLivePromo)
        ) {
          const promoStatus = isEndedPromo
            ? 'Ended'
            : computePromoLifecycleStatus({
                promoPrice: effectiveLivePromoPrice,
                promoStartDate: newBaseline.promoStartDate,
                promoEndDate: newBaseline.promoEndDate,
                todayStr: today,
              });
          promoHistoryRecords.push({
            id: `${today}::${itemCode}::${syncRef}`,
            itemCode,
            itemName: live.itemName || existing?.name || itemCode,
            barcode: live.barcode || existing?.barcode,
            department: live.department || existing?.category || 'GENERAL',
            normalPrice: resolvedSellingPrice,
            previousNormalPrice: dbSellingPrice > 0 ? dbSellingPrice : resolvedSellingPrice,
            newNormalPrice: resolvedSellingPrice,
            promoPrice: isEndedPromo ? dbPromoPrice : effectiveLivePromoPrice,
            previousPromoPrice: dbPromoPrice > 0 ? dbPromoPrice : undefined,
            newPromoPrice: isEndedPromo ? 0 : effectiveLivePromoPrice,
            promoDiscount: isEndedPromo ? 0 : promoDiscount,
            promoDiscountPct: isEndedPromo ? null : promoDiscountPct,
            promoStartDate: isEndedPromo
              ? prevPromoStart || ''
              : newBaseline.promoStartDate,
            promoEndDate: isEndedPromo
              ? livePromoEnd || prevPromoEnd || today
              : newBaseline.promoEndDate,
            previousPromoStartDate: prevPromoStart || undefined,
            previousPromoEndDate: prevPromoEnd || undefined,
            dateRecorded: today,
            promoStatus,
            changeReason: isNewPromo
              ? 'new_promo'
              : isEndedPromo
                ? 'ended'
                : hasPromoChange
                  ? 'price_changed'
                  : isPromoPeriodChanged
                    ? 'period_changed'
                    : 'regular_price_changed',
            endedDate: isEndedPromo ? livePromoEnd || prevPromoEnd || today : undefined,
            detectedAt: nowIso,
            syncRef,
            updateStatus: 'updated',
          });
        }
      }
    }

    if (!abortedDueToUpstream && targetCodes.length > 0) {
      await Promise.all(
        Array.from({length: Math.min(CONCURRENCY, Math.max(1, targetCodes.length))}, () => worker()),
      );
    }

    liveDailySyncProgress = {
      phase: 'saving',
      syncRef,
      totalCount: targetCodes.length,
      processedCount: checkedCount,
      percent:
        targetCodes.length > 0
          ? checkedCount >= targetCodes.length && !abortedDueToUpstream
            ? 100
            : Math.min(99.9, Math.floor((checkedCount / targetCodes.length) * 1000) / 10)
          : 0,
      startedAt: syncStartedAt,
      priceChangeCount,
      promoChangeCount,
      newPromoCount,
      promoUpdatedCount,
      endedPromoCount,
      updatedProductsCount,
      attentionCount,
      failedCount,
    };

    if (comparisonRecords.length > 0) {
      const redis = getRedis();
      const CHUNK_SIZE = 500;
      for (let i = 0; i < comparisonRecords.length; i += CHUNK_SIZE) {
        const chunk = comparisonRecords.slice(i, i + CHUNK_SIZE);
        const allMap: Record<string, string> = {};
        for (const rec of chunk) {
          allMap[rec.id] = JSON.stringify(rec);
        }
        await redis.hset('d1:price_comparisons', allMap);
      }
    }
    if (priceHistoryRecords.length > 0) {
      await upsertPriceHistoryInRedis(priceHistoryRecords);
    }
    if (promoHistoryRecords.length > 0) {
      await upsertPromoHistoryInRedis(promoHistoryRecords);
    }

    const syncCompleted = !abortedDueToUpstream && (reachableCount > 0 || targetCodes.length === 0);
    if (syncCompleted) {
      // Status-sync only; permanent history records are NEVER deleted
      await runHistoryRetentionInRedis(today).catch(() => {});
    }

    const summary = syncCompleted
      ? `Sync ${syncRef} complete — scanned ${checkedCount} item(s), ${priceChangeCount} price change(s), ${promoChangeCount} promo price change(s), ${newPromoCount} new promo(s), ${promoUpdatedCount} promo(s) updated, ${endedPromoCount} promo(s) ended, ${updatedProductsCount} DB record(s) updated, ${attentionCount} attention, ${failedCount} failed.`
      : abortedDueToUpstream
        ? `Sync ${syncRef} stopped early — live catalog portal unreachable (existing database & baseline preserved).`
        : `Sync ${syncRef} scanned ${checkedCount} item(s); live catalog portal was unreachable (existing database & baseline preserved).`;

    const nextMeta: StoredDailySyncMeta = {
      syncRef,
      lastSyncDate: syncCompleted ? today : existingMeta.lastSyncDate,
      lastSyncAt: nowIso,
      lastSyncSummary: summary,
      lastTriggerSource: effectiveTriggerSource,
      lastTriggerBy: null,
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
      attentionItems,
    };
    await getRedis().set(DAILY_SYNC_META_KEY, JSON.stringify(nextMeta));
    if (failedCount > 0) {
      console.warn(`[Demaadi Sync] ${summary}`);
    } else {
      console.log(
        `[Demaadi Sync] ${syncRef} (${effectiveTriggerSource}) complete — scanned ${checkedCount} item(s), ${priceChangeCount} price change(s), ${promoChangeCount} promo price change(s), ${newPromoCount} new promo(s), ${promoUpdatedCount} promo(s) updated, ${endedPromoCount} promo(s) ended, ${updatedProductsCount} DB record(s) updated.`,
      );
    }
    return buildDailySyncStatusResponse();
  } finally {
    dailyServerSyncRunning = false;
    liveDailySyncProgress = null;
  }
}

function scheduleNextMidnightServerSync() {
  if (dailyMidnightTimer) {
    clearTimeout(dailyMidnightTimer);
    dailyMidnightTimer = null;
  }
  const {iso, delayMs} = getNextMidnightAccraIso();
  const targetMs = Date.parse(iso);
  console.log(`[Demaadi 00:00 GMT Sync] Scheduled next automatic sync at ${iso} (${APP_TIMEZONE})`);
  dailyMidnightTimer = setTimeout(() => {
    const remainingMs = targetMs - Date.now();
    // Guard against timer jitter firing slightly before 00:00:00 GMT
    if (remainingMs > 1000) {
      dailyMidnightTimer = setTimeout(() => {
        void runServerDailyMidnightSync({
          force: false,
          triggerSource: 'scheduled',
          triggeredBy: 'auto-00:00-gmt',
        })
          .catch((err) => {
            console.error('[Demaadi 00:00 GMT Sync] Failed:', err);
          })
          .finally(() => {
            scheduleNextMidnightServerSync();
          });
      }, remainingMs + 1000);
      dailyMidnightTimer.unref?.();
      return;
    }
    void runServerDailyMidnightSync({
      force: false,
      triggerSource: 'scheduled',
      triggeredBy: 'auto-00:00-gmt',
    })
      .catch((err) => {
        console.error('[Demaadi 00:00 GMT Sync] Failed:', err);
      })
      .finally(() => {
        scheduleNextMidnightServerSync();
      });
  }, delayMs);
  dailyMidnightTimer.unref?.();
}

function startDailyMidnightScheduler() {
  scheduleNextMidnightServerSync();
  // Defer boot check by 15s so initial page loads & mobile clients stay responsive
  const bootTimer = setTimeout(() => {
    void runServerDailyMidnightSync({
      force: false,
      triggerSource: 'scheduled',
      triggeredBy: 'boot-after-00:00-gmt',
    }).catch((err) => {
      console.error('[Demaadi Boot Sync] Failed:', err);
    });
  }, 15_000);
  bootTimer.unref?.();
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
    const database = getRedisBackendStatus();
    const isEphemeralServerless = Boolean(process.env.VERCEL) && database !== 'upstash-redis';
    res.status(isEphemeralServerless ? 503 : 200).json({
      ok: !isEphemeralServerless,
      status: isEphemeralServerless ? 'ephemeral-storage-warning' : 'ready',
      database,
      databaseOk: !isEphemeralServerless,
      ...(isEphemeralServerless
        ? {
            warning:
              'Running on serverless environment without UPSTASH_REDIS_REST_URL/TOKEN; local JSON storage is ephemeral.',
          }
        : {}),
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

  app.get('/api/scans', requireApprovedUser, async (req, res, next) => {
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

  app.post('/api/scans', requireApprovedUser, async (req, res, next) => {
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
      const store = 'Demaadi';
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

  app.post('/api/products', requireApprovedUser, async (req, res, next) => {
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
        storeBranch: typeof body.storeBranch === 'string' ? body.storeBranch.trim() : 'Demaadi',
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
                store: match.storeBranch || 'Demaadi',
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
        store: item.storeBranch || 'Demaadi',
      }));
      res.json({ok: true, prices});
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/prices', requireApprovedUser, async (req, res, next) => {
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
            : existing?.storeBranch || 'Demaadi',
        createdBy: existing?.createdBy || 'staff',
      });
      res.status(201).json({
        ok: true,
        price: {
          item_code: saved.code || saved.id,
          barcode: saved.barcode || null,
          selling_price: saved.price !== undefined ? String(saved.price) : '',
          store: saved.storeBranch || 'Demaadi',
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

      const recordAndRespond = async (payload: LookupResponse) => {
        if (payload.status === 'found' && payload.item) {
          const itemCode = normalizeCode(payload.item.itemCode);
          let storedRedisBarcodes: string[] = [];
          let existingProduct: AppEntityRecord | null = null;
          try {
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
          );

          const finalItem: CatalogItem = {
            ...payload.item,
            itemCode,
            barcode: mergedBarcodes[0],
            barcodes: mergedBarcodes.length > 0 ? mergedBarcodes : undefined,
          };

          res.json({
            ...payload,
            item: finalItem,
          });
          return;
        }
        res.json(payload);
      };

      void activeShopBranch;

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
          message:
            upstreamResult.status === 'upstream_error'
              ? 'Live catalog unavailable — served from local database.'
              : upstreamResult.message,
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
          await recordAndRespond({
            status: 'found',
            queryCode,
            sourceUrl: PUBLIC_SOURCE_LABEL,
            upstreamStatus: upstreamResult.upstreamStatus,
            item: await enrichItemWithBarcodes(fallbackItem),
            message:
              upstreamResult.status === 'upstream_error'
                ? 'Live catalog unavailable — served from local database.'
                : upstreamResult.message,
            checkedAt,
            dataSource: 'database',
          });
          return;
        }
      }

      if (canFallbackToStoredCatalog) {
        const expiryFallback = await findItemInExpiryRegister(mappedItemCode || queryCode).catch(
          () => null,
        );
        if (expiryFallback) {
          const expiryAsItem: CatalogItem = {
            itemCode: expiryFallback.itemCode,
            itemName: expiryFallback.itemName,
            sellingPrice: expiryFallback.sellingPrice,
            promoPrice: '',
            department: expiryFallback.department,
            packSize: '',
            type: '',
            grnDate: '',
            penPo: '0',
            wh: '0',
            shop: expiryFallback.shop || '0',
            sales: '0',
            origin: 'embedded',
          };
          await recordAndRespond({
            status: 'found',
            queryCode,
            sourceUrl: PUBLIC_SOURCE_LABEL,
            upstreamStatus: upstreamResult.upstreamStatus,
            item: await enrichItemWithBarcodes(expiryAsItem),
            message: 'Live catalog unavailable — served from local expiry database.',
            checkedAt,
            dataSource: 'database',
          });
          return;
        }
      }

      if (upstreamResult.status === 'upstream_error') {
        res.json({
          ...upstreamResult,
          message: 'Live catalog unavailable right now and item was not found in the local database.',
        });
        return;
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
      // Single source of truth: filter by reportDate from d1:price_comparisons (eliminates duplicate per-date hashes).
      const map = await redis.hgetall<Record<string, unknown>>('d1:price_comparisons');
      const records: PriceComparisonRecord[] = [];
      if (map && typeof map === 'object') {
        const datePrefix = reportDate ? `${reportDate}::` : '';
        for (const [key, raw] of Object.entries(map)) {
          if (!raw) continue;
          if (datePrefix && !key.startsWith(datePrefix)) continue;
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
        const allPayload: Record<string, string> = {};
        for (const rec of incoming) {
          if (!rec?.id || !rec?.reportDate || !rec?.itemCode) continue;
          allPayload[rec.id] = JSON.stringify(rec);
        }
        if (Object.keys(allPayload).length > 0) {
          await redis.hset('d1:price_comparisons', allPayload);
        }
      }
      res.json({ok: true, saved: incoming.length});
    } catch {
      res.json({ok: true, saved: 0});
    }
  });

  // --- Daily Price & Promo Monitoring History + Retention APIs ---

  app.get('/api/catalog/price-history', optionalApprovedUser, async (req, res) => {
    try {
      const dateFilter = typeof req.query.date === 'string' ? req.query.date.trim() : '';
      const records = await listPriceHistoryFromRedis(dateFilter || undefined);
      res.json({ok: true, records: records.slice(0, 3000)});
    } catch {
      res.json({ok: true, records: []});
    }
  });

  app.post('/api/catalog/price-history', requireApprovedUser, async (req, res) => {
    try {
      const incoming = Array.isArray((req.body as {records?: unknown})?.records)
        ? ((req.body as {records: PriceHistoryRecord[]}).records ?? []).slice(0, 300)
        : [];
      const saved = await upsertPriceHistoryInRedis(incoming);
      res.json({ok: true, saved});
    } catch {
      res.json({ok: true, saved: 0});
    }
  });

  app.get('/api/catalog/promo-history', optionalApprovedUser, async (req, res) => {
    try {
      const dateFilter = typeof req.query.date === 'string' ? req.query.date.trim() : '';
      const records = await listPromoHistoryFromRedis(dateFilter || undefined);
      res.json({ok: true, records: records.slice(0, 3000)});
    } catch {
      res.json({ok: true, records: []});
    }
  });

  app.post('/api/catalog/promo-history', requireApprovedUser, async (req, res) => {
    try {
      const incoming = Array.isArray((req.body as {records?: unknown})?.records)
        ? ((req.body as {records: PromoHistoryRecord[]}).records ?? []).slice(0, 300)
        : [];
      const saved = await upsertPromoHistoryInRedis(incoming);
      res.json({ok: true, saved});
    } catch {
      res.json({ok: true, saved: 0});
    }
  });

  app.post('/api/catalog/history-retention', requireApprovedUser, async (req, res, next) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        syncCompleted?: unknown;
        referenceDate?: unknown;
      };
      if (body.syncCompleted !== true) {
        res.status(400).json({
          ok: false,
          message: 'Retention cleanup only runs after a completed daily sync.',
        });
        return;
      }
      const refDate =
        typeof body.referenceDate === 'string' && DATE_YYYY_MM_DD.test(body.referenceDate.trim())
          ? body.referenceDate.trim()
          : getMonitorDateString();
      const result = await runHistoryRetentionInRedis(refDate);
      res.json({ok: true, ...result});
    } catch (err) {
      next(err);
    }
  });

  // --- Automated Daily 0:00 Sync Status & Manual Trigger APIs ---

  app.get('/api/catalog/daily-sync/status', optionalApprovedUser, async (_req, res) => {
    const status = await buildDailySyncStatusResponse();
    res.json(status);
  });

  app.post('/api/catalog/daily-sync/run', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!verifyCookieMutationOrigin(req)) {
        res.status(403).json({ok: false, message: 'Forbidden origin.'});
        return;
      }
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        force?: unknown;
        async?: unknown;
      };
      // Default to manual (force: true) for direct user triggers; automated clients send { force: false }.
      const force = body.force !== false;
      const runAsync = body.async === true;
      const triggerSource: 'scheduled' | 'manual' = force ? 'manual' : 'scheduled';
      const triggeredBy = force
        ? req.authUser?.username || req.authUser?.email || 'manual-user'
        : 'auto-00:00-gmt';

      if (runAsync) {
        if (!dailyServerSyncRunning) {
          void runServerDailyMidnightSync({force, triggerSource, triggeredBy}).catch((err) => {
            console.error('[Demaadi Manual Sync] Async run failed:', err);
          });
          // Return immediate running snapshot so mobile clients stream progress via /status
          const snapshot = await buildDailySyncStatusResponse();
          res.status(202).json({
            ...snapshot,
            ok: true,
            running: true,
            progress: snapshot.progress ?? {
              phase: 'loading',
              syncRef: snapshot.syncRef || `SYNC-${getMonitorDateString().replace(/-/g, '')}-PENDING`,
              totalCount: 0,
              processedCount: 0,
              percent: 0,
              startedAt: new Date().toISOString(),
              priceChangeCount: 0,
              promoChangeCount: 0,
              newPromoCount: 0,
              promoUpdatedCount: 0,
              endedPromoCount: 0,
              updatedProductsCount: 0,
              attentionCount: 0,
              failedCount: 0,
            },
          });
          return;
        }
        const status = await buildDailySyncStatusResponse();
        res.status(202).json(status);
        return;
      }

      const status = await runServerDailyMidnightSync({
        force,
        triggerSource,
        triggeredBy,
      });
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  // --- Application Version Manifest API ---

  app.get('/api/app/version', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    const candidateFiles =
      process.env.NODE_ENV === 'production'
        ? [
            path.resolve(__dirname, 'dist/version.json'),
            path.resolve(process.cwd(), 'dist/version.json'),
            path.resolve(__dirname, 'public/version.json'),
          ]
        : [
            path.resolve(__dirname, 'public/version.json'),
            path.resolve(process.cwd(), 'public/version.json'),
            path.resolve(__dirname, 'dist/version.json'),
          ];
    for (const filePath of candidateFiles) {
      if (!fs.existsSync(filePath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
          version?: string;
          buildId?: string;
          releasedAt?: string;
          whatsNew?: string[];
          recommendedAction?: string;
        };
        res.json({
          ok: true,
          version: parsed.version || CURRENT_APP_VERSION,
          ...(typeof parsed.buildId === 'string' && parsed.buildId ? {buildId: parsed.buildId} : {}),
          releasedAt: parsed.releasedAt || new Date().toISOString(),
          whatsNew: Array.isArray(parsed.whatsNew) && parsed.whatsNew.length > 0 ? parsed.whatsNew : [...DEFAULT_WHATS_NEW],
          recommendedAction: parsed.recommendedAction || DEFAULT_UPGRADE_RECOMMENDATION,
        });
        return;
      } catch {
        // try next candidate
      }
    }
    res.json({
      ok: true,
      version: CURRENT_APP_VERSION,
      releasedAt: new Date().toISOString(),
      whatsNew: [...DEFAULT_WHATS_NEW],
      recommendedAction: DEFAULT_UPGRADE_RECOMMENDATION,
    });
  });

  // --- Application Advertising APIs (Public Active + Admin-Only Management) ---

  app.get('/api/ads/active', async (_req, res, next) => {
    try {
      const {adsEnabled, ads} = await listActiveAdsFromRedis(getMonitorDateString());
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.json({
        ok: true,
        adsEnabled,
        ads,
        checkedAt: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/admin/ads', requireApprovedUser, requireAdmin, async (_req, res, next) => {
    try {
      const [adsEnabled, ads] = await Promise.all([
        getAdsGloballyEnabledFromRedis(),
        listAllAdsFromRedis(),
      ]);
      res.json({ok: true, adsEnabled, ads});
    } catch (err) {
      next(err);
    }
  });

  app.put(
    '/api/admin/ads/settings',
    requireApprovedUser,
    requireAdmin,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        if (!verifyCookieMutationOrigin(req)) {
          res.status(403).json({ok: false, message: 'Cross-origin request rejected.'});
          return;
        }
        const rawEnabled = (req.body as {adsEnabled?: unknown})?.adsEnabled;
        if (typeof rawEnabled !== 'boolean') {
          res.status(400).json({ok: false, message: 'adsEnabled boolean is required.'});
          return;
        }
        const adsEnabled = await setAdsGloballyEnabledInRedis(rawEnabled);
        res.json({ok: true, adsEnabled});
      } catch (err) {
        next(err);
      }
    },
  );

  const validateAndBuildAdInput = (body: Record<string, unknown>, existingId?: string) => {
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
    const code = typeof body.code === 'string' ? body.code.trim().slice(0, 24000) : '';
    const linkCheck = sanitizeAdLinkUrl(body.linkUrl);
    if (!name) {
      return {error: 'Advertisement Name / Identification is required.'};
    }
    if (!linkCheck.valid) {
      return {error: 'Advertising URL / Link must start with http:// or https://.'};
    }
    const status: AdRecord['status'] = body.status === 'Inactive' ? 'Inactive' : 'Active';
    const startDate = typeof body.startDate === 'string' ? body.startDate.trim().slice(0, 10) : '';
    const endDate = typeof body.endDate === 'string' ? body.endDate.trim().slice(0, 10) : '';
    if (startDate && !DATE_YYYY_MM_DD.test(startDate)) {
      return {error: 'Start Date must be in YYYY-MM-DD format.'};
    }
    if (endDate && !DATE_YYYY_MM_DD.test(endDate)) {
      return {error: 'End Date must be in YYYY-MM-DD format.'};
    }
    if (startDate && endDate && endDate < startDate) {
      return {error: 'End Date cannot be earlier than Start Date.'};
    }
    return {
      payload: {
        ...(existingId ? {id: existingId} : {}),
        name,
        code,
        linkUrl: linkCheck.url,
        status,
        startDate,
        endDate,
      },
    };
  };

  app.post(
    '/api/admin/ads',
    requireApprovedUser,
    requireAdmin,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        if (!verifyCookieMutationOrigin(req)) {
          res.status(403).json({ok: false, message: 'Cross-origin request rejected.'});
          return;
        }
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
          string,
          unknown
        >;
        const validated = validateAndBuildAdInput(body);
        if ('error' in validated) {
          res.status(400).json({ok: false, message: validated.error});
          return;
        }
        const ad = await saveAdInRedis({
          ...validated.payload,
          updatedBy: req.authUser?.username || req.authUser?.email,
        });
        res.status(201).json({ok: true, ad});
      } catch (err) {
        next(err);
      }
    },
  );

  const handleAdminAdUpdate = async (
    req: AuthenticatedRequest,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    try {
      if (!verifyCookieMutationOrigin(req)) {
        res.status(403).json({ok: false, message: 'Cross-origin request rejected.'});
        return;
      }
      const adId = (req.params.id || '').trim();
      if (!adId || adId === 'settings') {
        res.status(400).json({ok: false, message: 'Invalid advertisement ID.'});
        return;
      }
      const existingAds = await listAllAdsFromRedis();
      const existing = existingAds.find((a) => a.id === adId);
      if (!existing) {
        res.status(404).json({ok: false, message: 'Advertisement not found.'});
        return;
      }
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const mergedBody: Record<string, unknown> = {
        name: body.name ?? existing.name,
        code: body.code ?? existing.code,
        linkUrl: body.linkUrl ?? existing.linkUrl,
        status: body.status ?? existing.status,
        startDate: body.startDate ?? existing.startDate,
        endDate: body.endDate ?? existing.endDate,
      };
      const validated = validateAndBuildAdInput(mergedBody, adId);
      if ('error' in validated) {
        res.status(400).json({ok: false, message: validated.error});
        return;
      }
      const ad = await saveAdInRedis({
        ...validated.payload,
        updatedBy: req.authUser?.username || req.authUser?.email,
      });
      res.json({ok: true, ad});
    } catch (err) {
      next(err);
    }
  };

  app.put('/api/admin/ads/:id', requireApprovedUser, requireAdmin, handleAdminAdUpdate);
  app.patch('/api/admin/ads/:id', requireApprovedUser, requireAdmin, handleAdminAdUpdate);

  app.delete(
    '/api/admin/ads/:id',
    requireApprovedUser,
    requireAdmin,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        if (!verifyCookieMutationOrigin(req)) {
          res.status(403).json({ok: false, message: 'Cross-origin request rejected.'});
          return;
        }
        const removed = await deleteAdInRedis(req.params.id || '');
        if (!removed) {
          res.status(404).json({ok: false, message: 'Advertisement not found.'});
          return;
        }
        res.json({ok: true});
      } catch (err) {
        next(err);
      }
    },
  );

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

  app.get('/api/catalog/offline-bundle', requireApprovedUser, async (_req, res, next) => {
    try {
      const [products, {mappings}, baselines, priceHistory, promoHistory] = await Promise.all([
        listCollectionItems('products').catch(() => []),
        getAllBarcodeMappingsFromRedis().catch(() => ({mappings: {} as Record<string, string[]>, totalBarcodes: 0})),
        getAllItemBaselinesFromRedis().catch(() => ({})),
        listPriceHistoryFromRedis().catch(() => [] as PriceHistoryRecord[]),
        listPromoHistoryFromRedis().catch(() => [] as PromoHistoryRecord[]),
      ]);

      const redis = getRedis();
      const cmpMap = await redis
        .hgetall<Record<string, unknown>>('d1:price_comparisons')
        .catch(() => null);
      const priceComparisons: PriceComparisonRecord[] = [];
      if (cmpMap && typeof cmpMap === 'object') {
        for (const raw of Object.values(cmpMap)) {
          if (!raw) continue;
          try {
            const parsed =
              typeof raw === 'string'
                ? (JSON.parse(raw) as PriceComparisonRecord)
                : (raw as PriceComparisonRecord);
            if (parsed?.id && parsed?.itemCode) {
              priceComparisons.push(parsed);
            }
          } catch {
            // Skip malformed entry
          }
        }
      }

      const itemsByCode = new Map<string, CatalogItem>();
      const pushOrMerge = (codeRaw: string, partial: Partial<CatalogItem>) => {
        const code = normalizeCode(codeRaw);
        if (!code) return;
        const existing = itemsByCode.get(code);
        const mergedBarcodes = mergeDistinctBarcodes(
          code,
          existing?.barcode,
          existing?.barcodes,
          partial.barcode,
          partial.barcodes,
          mappings[code],
        );
        itemsByCode.set(code, {
          itemCode: code,
          itemName: partial.itemName || existing?.itemName || code,
          department: partial.department || existing?.department || '',
          sellingPrice: partial.sellingPrice || existing?.sellingPrice || '',
          promoPrice: partial.promoPrice ?? existing?.promoPrice ?? '',
          promoStartDate: partial.promoStartDate ?? existing?.promoStartDate ?? '',
          promoEndDate: partial.promoEndDate ?? existing?.promoEndDate ?? '',
          packSize: partial.packSize || existing?.packSize || '',
          type: partial.type || existing?.type || '',
          grnDate: partial.grnDate || existing?.grnDate || '',
          penPo: partial.penPo || existing?.penPo || '0',
          wh: partial.wh || existing?.wh || '0',
          shop: partial.shop || existing?.shop || '0',
          sales: partial.sales || existing?.sales || '0',
          barcode: mergedBarcodes[0],
          barcodes: mergedBarcodes.length > 0 ? mergedBarcodes : undefined,
          updatedAt: partial.updatedAt || existing?.updatedAt || new Date().toISOString(),
          origin: 'live',
        });
      };

      for (const p of products) {
        const code = normalizeCode(p.code || p.id || '');
        if (!code) continue;
        pushOrMerge(code, {
          itemName: p.name || p.title || code,
          department: p.category || '',
          sellingPrice: typeof p.price === 'number' && p.price > 0 ? p.price.toFixed(2) : '',
          shop: typeof p.quantity === 'number' ? String(p.quantity) : '0',
          barcode: p.barcode,
          barcodes: Array.isArray(p.barcodes) ? p.barcodes : undefined,
          updatedAt: p.updatedAt,
        });
      }

      for (const [rawCode, baseline] of Object.entries(baselines)) {
        const code = normalizeCode(baseline?.itemCode || rawCode);
        if (!code || !baseline) continue;
        pushOrMerge(code, {
          sellingPrice:
            typeof baseline.sellingPrice === 'number' && baseline.sellingPrice > 0
              ? baseline.sellingPrice.toFixed(2)
              : undefined,
          promoPrice:
            typeof baseline.promoPrice === 'number' && baseline.promoPrice > 0
              ? baseline.promoPrice.toFixed(2)
              : '',
          promoStartDate: baseline.promoStartDate || '',
          promoEndDate: baseline.promoEndDate || '',
          updatedAt: baseline.updatedAt,
        });
      }

      res.json({
        ok: true,
        checkedAt: new Date().toISOString(),
        items: Array.from(itemsByCode.values()),
        priceComparisons,
        priceHistory,
        promoHistory,
      });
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
      res.send(catalog.gzipBuffer);
      return;
    }
    res.send(catalog.rawJson);
  });

  // --- Item Expiry Register Database APIs (83,824+ Demaadi register lots) ---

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
      const format: 'csv' | 'xlsx' | 'xls' | 'ods' | 'pdf' =
        formatRaw === 'xlsx' || formatRaw === 'excel'
          ? 'xlsx'
          : formatRaw === 'xls'
            ? 'xls'
            : formatRaw === 'ods'
              ? 'ods'
              : formatRaw === 'pdf'
                ? 'pdf'
                : 'csv';

      const payload = getFilteredExpiryExportPayload(dataset, params);
      const dateTag = dataset.reportDate || new Date().toISOString().slice(0, 10);
      const exportMeta = {
        title: 'Item Expiry Register Report',
        reportDate: dataset.reportDate,
        todayStr: payload.todayStr,
        filtersSummary: payload.filtersSummary,
        sortLabel: payload.sortLabel,
        summary: payload.summary,
      };

      if (format === 'xlsx') {
        const buf = buildExpiryXlsxBuffer(payload.records, exportMeta);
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

      if (format === 'xls') {
        const buf = buildExpiryXlsBuffer(payload.records, exportMeta);
        res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="expiry-register-${dateTag}.xls"`,
        );
        res.send(buf);
        return;
      }

      if (format === 'ods') {
        const buf = buildExpiryOdsBuffer(payload.records, exportMeta);
        res.setHeader('Content-Type', 'application/vnd.oasis.opendocument.spreadsheet');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="expiry-register-${dateTag}.ods"`,
        );
        res.send(buf);
        return;
      }

      if (format === 'pdf') {
        const buf = buildExpiryPdfBuffer(payload.records, exportMeta);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="expiry-register-${dateTag}.pdf"`,
        );
        res.send(buf);
        return;
      }

      const csvBuf = buildExpiryCsvBuffer(payload.records, payload.todayStr, exportMeta);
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
              'No valid expiry items were found in the uploaded CSV. Verify the Demaadi Item Expiry Register format.',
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
  app.use(['/data', '/server', '/lib', '/server.ts', '/assets/aistudio'], (_req, res) => {
    res.status(403).json({error: 'Forbidden'});
  });

  // Ensure unknown API routes return JSON 404 instead of falling through to SPA index.html
  app.use('/api', (_req, res) => {
    res.status(404).json({ok: false, message: 'API endpoint not found.'});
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
            const baseName = path.basename(filePath);
            if (
              baseName === 'sw.js' ||
              baseName === 'registerSW.js' ||
              baseName === 'index.html' ||
              baseName === 'version.json' ||
              baseName === 'manifest.webmanifest' ||
              /^workbox-.*\.js$/i.test(baseName)
            ) {
              res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
              res.setHeader('Pragma', 'no-cache');
            } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
              res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            }
          },
        }),
      );
      app.get('*', (req, res) => {
        if (req.path.startsWith('/assets/')) {
          res.status(404).setHeader('Cache-Control', 'no-store');
          res.type('text/plain').send('Asset not found.');
          return;
        }
        const indexFile = path.join(distDir, 'index.html');
        if (fs.existsSync(indexFile)) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.setHeader('Pragma', 'no-cache');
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
    startDailyMidnightScheduler();
  });

  const shutdown = () => {
    if (dailyMidnightTimer) {
      clearTimeout(dailyMidnightTimer);
      dailyMidnightTimer = null;
    }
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
