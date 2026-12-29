import {
  type D1Database,
  type D1PreparedStatement,
  type D1UserRow,
  type WorkerEnv,
  addDaysToDateStr,
  checkD1RateLimit,
  cleanupExpiredSessions,
  clearD1RateLimit,
  d1UserToPublic,
  ensureD1Schema,
  extractBearerOrCookieToken,
  findWorkerUserByIdentifier,
  generateTokenHex,
  getClientIpForRateLimit,
  getTodayDateStr,
  hashPasswordWorker,
  isBlockedAccountStatus,
  isUniqueConstraintError,
  jsonResponse,
  optionsResponse,
  recordD1RateLimitFailure,
  revokeAllUserSessions,
  validateEmailFormat,
  verifyPasswordWorker,
  verifyPaystackReference,
  verifyWorkerMutationOrigin,
} from '../functions/api/_d1.ts';
import {handlePricesRequest} from '../functions/api/prices.ts';
import {handleProductsRequest} from '../functions/api/products.ts';
import {handleScansRequest} from '../functions/api/scans.ts';
import {handleUsersRequest} from '../functions/api/users.ts';
import {
  CURRENT_APP_VERSION,
  DEFAULT_UPGRADE_RECOMMENDATION,
  DEFAULT_WHATS_NEW,
} from './constants/appRelease.ts';
import {DEFAULT_STORE_BRANCHES} from './constants/storeBranches.ts';
import {hydrateCatalogSeedPayload} from './utils/datasetCodec.ts';
import type {
  AdRecord,
  CatalogItem,
  DailySyncProgress,
  DailySyncStatusResponse,
  PriceComparisonCategory,
  PriceComparisonRecord,
  PriceHistoryRecord,
  PromoHistoryRecord,
  SyncAttentionItem,
} from './types/catalog.ts';
import {
  APP_TIMEZONE,
  computePromoLifecycleStatus,
  evaluatePromoHistoryRetention,
  extractUpstreamPromoDates,
  getMonitorDateString,
  normalizeMonitorDate,
  shouldRetainPriceHistoryRecord,
} from './utils/pricePromoMonitor.ts';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const FIFTEEN_MIN_MS = 15 * 60 * 1000;
const LOGIN_ID_MAX_ATTEMPTS = 8;
const LOGIN_IP_MAX_ATTEMPTS = 25;
const SIGNUP_IP_MAX_ATTEMPTS = 15;
const RECOVER_REQ_IP_MAX_ATTEMPTS = 10;
const RECOVER_COMPLETE_ID_MAX_ATTEMPTS = 6;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const UPSTREAM_HOST = atob('aXRlbS5tZWxjb20uY29t');
const DEFAULT_UPSTREAM_LOOKUP_URL = `http://${UPSTREAM_HOST}/postfolder/ajaxpost.php`;
const DAILY_SYNC_SETTINGS_KEY = 'daily_sync_status';
const DAILY_SYNC_CONCURRENCY = 24;
const DAILY_SYNC_CHUNK_SIZE = 35;
const DAILY_SYNC_PARALLEL_CHUNKS = 3;
const DAILY_SYNC_D1_BATCH_SIZE = 80;
const DAILY_SYNC_STALE_RUNNING_MS = 5 * 60 * 1000;
const DAILY_SYNC_CONSECUTIVE_ERROR_ABORT = 10;

interface WorkerExecutionContext {
  waitUntil?: (promise: Promise<unknown>) => void;
}

interface StoredWorkerDailySyncMeta {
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
  running?: boolean;
  runningStartedAt?: string | null;
  resumeOffset?: number;
  totalCount?: number;
  progress?: DailySyncProgress | null;
}

let workerDailySyncRunning = false;
let workerDailySyncProgress: DailySyncProgress | null = null;
let syncedEnvAdminFingerprint: string | null = null;
let cachedWorkerBundledItems: Array<{
  itemCode: string;
  itemName: string;
  department: string;
  sellingPrice: string;
}> | null = null;

function isSecureRequest(request: Request): boolean {
  if (request.url.startsWith('https://')) return true;
  const proto = request.headers.get('X-Forwarded-Proto')?.split(',')[0]?.trim().toLowerCase();
  return proto === 'https';
}

function buildSessionCookie(token: string, request: Request, maxAgeSeconds = 30 * 24 * 3600): string {
  const parts = [
    `demaadi_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecureRequest(request)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

function clearSessionCookieHeader(request: Request): string {
  return buildSessionCookie('', request, 0);
}

function generateRecoveryCode(length = 8): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += RECOVERY_ALPHABET[bytes[i]! % RECOVERY_ALPHABET.length];
  }
  return out;
}

function asCleanStr(v: unknown): string {
  return v === null || v === undefined ? '' : String(v).trim();
}

function resolveWorkerLookupUrl(env: WorkerEnv): URL {
  const configured = env.COMPANY_LOOKUP_URL?.trim();
  const candidate = configured && configured.length > 0 ? configured : DEFAULT_UPSTREAM_LOOKUP_URL;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed;
    }
  } catch {
    // Fallback to default
  }
  return new URL(DEFAULT_UPSTREAM_LOOKUP_URL);
}

function mapWorkerUpstreamRow(row: Record<string, unknown>, fallbackCode: string): CatalogItem {
  const itemCode = asCleanStr(row['VC_ITEM_CODE']).toUpperCase() || fallbackCode;
  const rawBarcode =
    asCleanStr(row['BARCODE']) ||
    asCleanStr(row['VC_BARCODE']) ||
    asCleanStr(row['ITEM_BARCODE']) ||
    asCleanStr(row['BAR_CODE']) ||
    asCleanStr(row['EAN']) ||
    asCleanStr(row['EAN13']);
  const barcodes: string[] = [];
  if (rawBarcode) {
    for (const part of rawBarcode.split(/[,\s;]+/)) {
      const clean = part.trim().toUpperCase();
      if (clean && clean !== itemCode && !barcodes.includes(clean)) {
        barcodes.push(clean);
      }
    }
  }
  if (fallbackCode && fallbackCode !== itemCode && !barcodes.includes(fallbackCode)) {
    barcodes.push(fallbackCode);
  }
  const promoDates = extractUpstreamPromoDates(row);
  return {
    itemName: asCleanStr(row['ITEM_NAME']),
    itemCode,
    barcode: barcodes[0],
    barcodes: barcodes.length > 0 ? barcodes : undefined,
    sellingPrice: asCleanStr(row['SELLING_PRICE']),
    promoPrice: asCleanStr(row['PROMO_PRICE']),
    promoStartDate: promoDates.promoStartDate,
    promoEndDate: promoDates.promoEndDate,
    department: asCleanStr(row['DEPT']),
    packSize: asCleanStr(row['PACK_SIZE']),
    type: asCleanStr(row['TYPE']),
    grnDate: asCleanStr(row['DT_GRN_DATE']),
    penPo: asCleanStr(row['PEN_PO']) || '0',
    wh: asCleanStr(row['WH']) || '0',
    shop: asCleanStr(row['SHOP']) || '0',
    sales: asCleanStr(row['SALES']) || '0',
    updatedAt: new Date().toISOString(),
    origin: 'live',
  };
}

function parseUpstreamJsonArray(rawText: string): unknown[] | null {
  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return null;
  try {
    const parsed = JSON.parse(cleaned) as unknown;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    // Upstream PHP/WAMP server may prepend whitespace or HTML notices before the JSON array.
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

async function fetchWithWorkerTimeout(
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

const WORKER_OVERRIDE_BYPASS_MS = 5 * 60_000;
let workerOverrideBypassUntilMs = 0;

function isSameWorkerEndpoint(a: URL, b: URL): boolean {
  return (
    a.hostname.toLowerCase() === b.hostname.toLowerCase() &&
    a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '')
  );
}

function buildWorkerCandidateLookupUrls(
  primary: URL,
  options?: {fastMode?: boolean},
): Array<{url: URL; isConfiguredOverride: boolean}> {
  const defaultUrl = new URL(DEFAULT_UPSTREAM_LOOKUP_URL);
  const usingOverride = !isSameWorkerEndpoint(primary, defaultUrl);
  const fastMode = Boolean(options?.fastMode);
  const bypassOverride = usingOverride && Date.now() < workerOverrideBypassUntilMs;

  const candidates: Array<{url: URL; isConfiguredOverride: boolean}> = [];
  const pushUnique = (u: URL, isConfiguredOverride: boolean) => {
    const key = u.toString();
    if (!candidates.some((entry) => entry.url.toString() === key)) {
      candidates.push({url: u, isConfiguredOverride});
    }
  };

  if (bypassOverride) {
    pushUnique(defaultUrl, false);
    if (!fastMode) {
      pushUnique(new URL(primary.toString()), true);
    }
    return candidates;
  }

  // Always try the configured/default protocol first (item.melcom.com serves HTTP only;
  // forcing HTTPS first wasted a timeout/502 round-trip on every single lookup and sync).
  pushUnique(new URL(primary.toString()), usingOverride);
  if (usingOverride) {
    pushUnique(defaultUrl, false);
  } else if (!fastMode) {
    if (primary.protocol === 'http:') {
      const httpsAlt = new URL(primary.toString());
      httpsAlt.protocol = 'https:';
      pushUnique(httpsAlt, false);
    } else if (primary.protocol === 'https:') {
      const httpAlt = new URL(primary.toString());
      httpAlt.protocol = 'http:';
      pushUnique(httpAlt, false);
    }
  }
  return candidates;
}

async function queryUpstreamCatalogWorker(
  queryCode: string,
  env: WorkerEnv,
  options?: {fastMode?: boolean},
): Promise<{
  status: 'found' | 'not_found' | 'upstream_error';
  item?: CatalogItem;
  upstreamStatus?: number;
  message?: string;
}> {
  const fastMode = Boolean(options?.fastMode);
  const primary = resolveWorkerLookupUrl(env);
  const candidates = buildWorkerCandidateLookupUrls(primary, {fastMode});
  const timeoutMs = fastMode ? 3500 : 8000;

  let lastStatus: number | undefined;
  let lastMessage = 'Unable to reach Live Catalog right now.';
  let configuredOverrideFailed = false;

  for (let cIdx = 0; cIdx < candidates.length; cIdx += 1) {
    const {url: candidate, isConfiguredOverride} = candidates[cIdx];
    const targetUrl = new URL(candidate.toString());
    targetUrl.searchParams.set('itemCode', queryCode);
    const headers = {
      Accept: 'application/json, text/plain, */*',
    };

    // Single lookups retry once on the primary endpoint; bulk sync fails fast so slow items never stall workers.
    const maxAttempts = !fastMode && cIdx === 0 ? 2 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        let res = await fetchWithWorkerTimeout(
          targetUrl.toString(),
          {method: 'GET', headers},
          timeoutMs,
        );
        if (res.status === 405) {
          res = await fetchWithWorkerTimeout(
            candidate.toString(),
            {
              method: 'POST',
              headers: {
                ...headers,
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
              },
              body: new URLSearchParams({itemCode: queryCode}).toString(),
            },
            timeoutMs,
          );
        }
        lastStatus = res.status;
        const text = await res.text();
        if (!res.ok) {
          if (isConfiguredOverride) configuredOverrideFailed = true;
          lastMessage = `Upstream HTTP ${res.status}`;
          if (res.status >= 500 && attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 250));
            continue;
          }
          break;
        }
        const parsed = parseUpstreamJsonArray(text);
        if (!parsed) {
          if (isConfiguredOverride) configuredOverrideFailed = true;
          lastMessage = 'Upstream returned non-JSON response.';
          break;
        }
        if (isConfiguredOverride) {
          workerOverrideBypassUntilMs = 0;
        } else if (configuredOverrideFailed) {
          workerOverrideBypassUntilMs = Date.now() + WORKER_OVERRIDE_BYPASS_MS;
        }
        if (parsed.length > 0 && typeof parsed[0] === 'object' && parsed[0] !== null) {
          return {
            status: 'found',
            upstreamStatus: res.status,
            item: mapWorkerUpstreamRow(parsed[0] as Record<string, unknown>, queryCode),
          };
        }
        return {
          status: 'not_found',
          upstreamStatus: res.status,
          message: 'Item not found on live catalog portal.',
        };
      } catch (err) {
        if (isConfiguredOverride) configuredOverrideFailed = true;
        const isAbort =
          err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
        lastMessage = isAbort
          ? 'Live catalog connection timed out.'
          : err instanceof Error && err.message
            ? `Unable to reach Live Catalog (${err.message.slice(0, 80)}).`
            : 'Unable to reach Live Catalog right now.';
        if (attempt < maxAttempts && !isConfiguredOverride) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        break;
      }
    }
  }

  return {status: 'upstream_error', upstreamStatus: lastStatus, message: lastMessage};
}

async function getSessionUser(db: D1Database, request: Request): Promise<{user: D1UserRow; token: string; expiresAt: string} | null> {
  const token = extractBearerOrCookieToken(request);
  if (!token) return null;
  const session = await db
    .prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?')
    .bind(token)
    .first<{user_id: string; expires_at: string}>();
  if (!session) return null;
  if (session.expires_at < new Date().toISOString()) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run().catch(() => {});
    return null;
  }
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(session.user_id).first<D1UserRow>();
  if (!user) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run().catch(() => {});
    return null;
  }
  return {user, token, expiresAt: session.expires_at};
}

async function ensureEnvAdminInD1(db: D1Database, env: WorkerEnv): Promise<void> {
  const password = env.ADMIN_PASSWORD?.trim();
  if (!password) return;

  const rawUsername = (env.ADMIN_USERNAME?.trim() || 'admin').toLowerCase();
  const fingerprint = `${rawUsername}:${password.length}`;
  if (syncedEnvAdminFingerprint === fingerprint) {
    return;
  }

  const email = rawUsername.includes('@') ? rawUsername : `${rawUsername}@demaadi.local`;
  const username = rawUsername.includes('@') ? rawUsername.split('@')[0] || 'admin' : rawUsername;

  const existing = await db
    .prepare('SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ?')
    .bind(username, email)
    .first<D1UserRow>();

  const nowIso = new Date().toISOString();
  const today = getTodayDateStr();

  if (!existing) {
    const passwordHash = await hashPasswordWorker(password);
    try {
      await db
        .prepare(
          `INSERT INTO users (
            id, username, email, full_name, store_branch, role, status,
            password_hash, subscription_status, signup_date, trial_end_date,
            created_at, updated_at, sign_in_count, email_verified
          ) VALUES (?, ?, ?, ?, 'Head Office', 'admin', 'approved', ?, 'exempt', ?, ?, ?, ?, 0, 1)`,
        )
        .bind(
          crypto.randomUUID(),
          username,
          email,
          'Administrator',
          passwordHash,
          today,
          today,
          nowIso,
          nowIso,
        )
        .run();
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
    }
    syncedEnvAdminFingerprint = fingerprint;
    return;
  }

  const valid = await verifyPasswordWorker(password, existing.password_hash);
  if (!valid || existing.role !== 'admin' || existing.status !== 'approved') {
    const nextHash = valid ? existing.password_hash : await hashPasswordWorker(password);
    await db
      .prepare(
        `UPDATE users SET password_hash = ?, role = 'admin', status = 'approved',
         subscription_status = 'exempt', updated_at = ? WHERE id = ?`,
      )
      .bind(nextHash, nowIso, existing.id)
      .run();
  }
  syncedEnvAdminFingerprint = fingerprint;
}

function parseWorkerPrice(raw: unknown): number {
  if (raw === null || raw === undefined) return 0;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? raw : 0;
  }
  const cleaned = String(raw).replace(/[^0-9.-]/g, '').trim();
  if (!cleaned) return 0;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function getNextMidnightGmtIso(now: Date = new Date()): string {
  const nextUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0),
  );
  return nextUtc.toISOString();
}

function createEmptyDailySyncMeta(): StoredWorkerDailySyncMeta {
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
    running: false,
    runningStartedAt: null,
    progress: null,
  };
}

async function readWorkerDailySyncMeta(db: D1Database): Promise<StoredWorkerDailySyncMeta> {
  try {
    const row = await db
      .prepare('SELECT value FROM app_settings WHERE key = ?')
      .bind(DAILY_SYNC_SETTINGS_KEY)
      .first<{value: string}>();
    if (!row?.value) return createEmptyDailySyncMeta();
    const parsed = JSON.parse(row.value) as Partial<StoredWorkerDailySyncMeta>;
    const runningStartedAt =
      typeof parsed.runningStartedAt === 'string' ? parsed.runningStartedAt : null;
    const isFreshRunning =
      Boolean(parsed.running) &&
      Boolean(runningStartedAt) &&
      Date.now() - Date.parse(runningStartedAt || '') < DAILY_SYNC_STALE_RUNNING_MS;
    return {
      syncRef: typeof parsed.syncRef === 'string' ? parsed.syncRef : null,
      lastSyncDate: typeof parsed.lastSyncDate === 'string' ? parsed.lastSyncDate : null,
      lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null,
      lastSyncSummary: typeof parsed.lastSyncSummary === 'string' ? parsed.lastSyncSummary : null,
      lastTriggerSource:
        parsed.lastTriggerSource === 'manual' || parsed.lastTriggerSource === 'scheduled'
          ? parsed.lastTriggerSource
          : null,
      lastTriggerBy: typeof parsed.lastTriggerBy === 'string' ? parsed.lastTriggerBy : null,
      checkedCount: Number(parsed.checkedCount ?? 0),
      scannedCount: Number(parsed.scannedCount ?? parsed.checkedCount ?? 0),
      priceChangeCount: Number(parsed.priceChangeCount ?? 0),
      promoChangeCount: Number(parsed.promoChangeCount ?? 0),
      newPromoCount: Number(parsed.newPromoCount ?? 0),
      promoUpdatedCount: Number(parsed.promoUpdatedCount ?? 0),
      endedPromoCount: Number(parsed.endedPromoCount ?? 0),
      updatedProductsCount: Number(parsed.updatedProductsCount ?? 0),
      attentionCount: Number(parsed.attentionCount ?? 0),
      failedCount: Number(parsed.failedCount ?? 0),
      attentionItems: Array.isArray(parsed.attentionItems) ? parsed.attentionItems : [],
      running: isFreshRunning,
      runningStartedAt: isFreshRunning ? runningStartedAt : null,
      progress: isFreshRunning ? (parsed.progress ?? null) : null,
    };
  } catch {
    return createEmptyDailySyncMeta();
  }
}

async function writeWorkerDailySyncMeta(
  db: D1Database,
  meta: StoredWorkerDailySyncMeta,
): Promise<void> {
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(DAILY_SYNC_SETTINGS_KEY, JSON.stringify(meta), nowIso)
    .run();
}

async function buildWorkerDailySyncStatusResponse(
  db: D1Database,
  override?: {running?: boolean; progress?: DailySyncProgress | null},
): Promise<DailySyncStatusResponse> {
  const meta = await readWorkerDailySyncMeta(db);
  const currentGmtDate = getMonitorDateString();
  const running = override?.running ?? (workerDailySyncRunning || Boolean(meta.running));
  const progress =
    override?.progress !== undefined
      ? override.progress
      : workerDailySyncRunning
        ? workerDailySyncProgress
        : meta.running
          ? meta.progress ?? null
          : null;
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
    running,
    syncRef: ref,
    ref,
    lastSyncDate: meta.lastSyncDate,
    lastSyncAt: meta.lastSyncAt,
    lastSyncSummary: meta.lastSyncSummary,
    currentGmtDate,
    syncedToday: meta.lastSyncDate === currentGmtDate,
    lastTriggerSource: meta.lastTriggerSource,
    lastTriggerBy: meta.lastTriggerBy,
    nextScheduledSyncAt: getNextMidnightGmtIso(),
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
    progress,
  };
}

async function loadWorkerBundledCatalogItems(
  env: WorkerEnv,
  requestOrigin?: string,
): Promise<Array<{itemCode: string; itemName: string; department: string; sellingPrice: string}>> {
  if (cachedWorkerBundledItems && cachedWorkerBundledItems.length > 0) {
    return cachedWorkerBundledItems;
  }
  const origins: string[] = [];
  if (requestOrigin && /^https?:\/\//i.test(requestOrigin)) {
    origins.push(requestOrigin.replace(/\/+$/, ''));
  }
  origins.push('https://assets.local');

  for (const origin of origins) {
    try {
      const assetUrl = `${origin}/default-catalog.json`;
      const res = env.ASSETS
        ? await env.ASSETS.fetch(new Request(assetUrl, {method: 'GET'}))
        : await fetch(assetUrl, {method: 'GET'});
      if (!res.ok) continue;
      const parsed = hydrateCatalogSeedPayload(await res.json());
      if (!parsed || !Array.isArray(parsed.items) || parsed.items.length === 0) continue;
      const items: Array<{
        itemCode: string;
        itemName: string;
        department: string;
        sellingPrice: string;
      }> = [];
      for (const tuple of parsed.items) {
        if (!Array.isArray(tuple)) continue;
        const code = String(tuple[0] ?? '').trim().toUpperCase();
        if (!code) continue;
        items.push({
          itemCode: code,
          itemName: String(tuple[1] ?? '').trim(),
          department: String(tuple[2] ?? '').trim(),
          sellingPrice: String(tuple[3] ?? '').trim(),
        });
      }
      if (items.length > 0) {
        cachedWorkerBundledItems = items;
        return items;
      }
    } catch {
      // Try next origin
    }
  }
  return [];
}

async function flushWorkerD1Batch(
  db: D1Database,
  stmts: D1PreparedStatement[],
): Promise<{ok: boolean; error?: string}> {
  if (stmts.length === 0) return {ok: true};
  try {
    await db.batch(stmts);
    return {ok: true};
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Database batch write failed.',
    };
  }
}

async function loadWorkerCatalogCodesOrdered(
  db: D1Database,
  env: WorkerEnv,
  requestOrigin?: string,
): Promise<{
  codes: string[];
  bundledByCode: Map<
    string,
    {itemCode: string; itemName: string; department: string; sellingPrice: string}
  >;
}> {
  const [d1Res, bundledItems] = await Promise.all([
    db.prepare('SELECT item_code FROM products ORDER BY upper(item_code) ASC').all<{
      item_code: string;
    }>(),
    loadWorkerBundledCatalogItems(env, requestOrigin),
  ]);
  const codeSet = new Set<string>();
  const bundledByCode = new Map<
    string,
    {itemCode: string; itemName: string; department: string; sellingPrice: string}
  >();
  for (const r of d1Res.results || []) {
    const code = typeof r.item_code === 'string' ? r.item_code.trim().toUpperCase() : '';
    if (code) codeSet.add(code);
  }
  for (const b of bundledItems) {
    bundledByCode.set(b.itemCode, b);
    codeSet.add(b.itemCode);
  }
  return {codes: Array.from(codeSet), bundledByCode};
}

async function processWorkerSyncSlice(
  db: D1Database,
  env: WorkerEnv,
  params: {
    targetRows: Array<Record<string, unknown>>;
    latestPromoByItem: Map<string, Record<string, unknown>>;
    syncRef: string;
    today: string;
    nowIso: string;
    concurrency: number;
    onProgress?: (currentCode: string, forcePersist?: boolean) => void;
    abortOnFirstTenUnreachable?: boolean;
  },
) {
  const {
    targetRows,
    latestPromoByItem,
    syncRef,
    today,
    nowIso,
    concurrency,
    onProgress,
    abortOnFirstTenUnreachable = true,
  } = params;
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
  let consecutiveUpstreamErrors = 0;
  let abortedDueToUpstream = false;
  const attentionItems: SyncAttentionItem[] = [];
  const pendingStmts: D1PreparedStatement[] = [];
  let pendingUpdatesCount = 0;
  let pendingPriceChanges = 0;
  let pendingPromoChanges = 0;
  let pendingNewPromos = 0;
  let pendingPromoUpdates = 0;
  let pendingEndedPromos = 0;
  let flushingChain: Promise<void> = Promise.resolve();

  const queueFlush = (force = false) => {
    if (!force && pendingStmts.length < DAILY_SYNC_D1_BATCH_SIZE) return;
    if (pendingStmts.length === 0) return;
    const batch = pendingStmts.splice(0, pendingStmts.length);
    const upd = pendingUpdatesCount;
    const pChg = pendingPriceChanges;
    const prChg = pendingPromoChanges;
    const nPr = pendingNewPromos;
    const uPr = pendingPromoUpdates;
    const ePr = pendingEndedPromos;
    pendingUpdatesCount = 0;
    pendingPriceChanges = 0;
    pendingPromoChanges = 0;
    pendingNewPromos = 0;
    pendingPromoUpdates = 0;
    pendingEndedPromos = 0;
    flushingChain = flushingChain.then(async () => {
      const res = await flushWorkerD1Batch(db, batch);
      if (res.ok) {
        updatedProductsCount += upd;
        priceChangeCount += pChg;
        promoChangeCount += prChg;
        newPromoCount += nPr;
        promoUpdatedCount += uPr;
        endedPromoCount += ePr;
      } else {
        failedCount += Math.max(1, upd);
        attentionCount += Math.max(1, upd);
        if (attentionItems.length < 25) {
          attentionItems.push({
            itemCode: 'BATCH',
            itemName: `${upd} item(s)`,
            reason: res.error || 'Database batch write failed.',
            occurredAt: new Date().toISOString(),
          });
        }
      }
    });
  };

  let cursor = 0;
  async function sliceWorker() {
    while (cursor < targetRows.length) {
      if (abortedDueToUpstream) break;
      const idx = cursor;
      cursor += 1;
      const row = targetRows[idx];
      const itemCode = String(row.item_code || '').trim().toUpperCase();
      if (!itemCode) continue;

      const lookup = await queryUpstreamCatalogWorker(itemCode, env, {fastMode: true});
      checkedCount += 1;

      if (lookup.status === 'upstream_error') {
        consecutiveUpstreamErrors += 1;
        failedCount += 1;
        attentionCount += 1;
        if (attentionItems.length < 25) {
          attentionItems.push({
            itemCode,
            itemName: String(row.item_name || itemCode),
            reason: lookup.message || 'Upstream catalog lookup failed.',
            occurredAt: new Date().toISOString(),
          });
        }
        if (
          abortOnFirstTenUnreachable &&
          reachableCount === 0 &&
          consecutiveUpstreamErrors >= DAILY_SYNC_CONSECUTIVE_ERROR_ABORT
        ) {
          abortedDueToUpstream = true;
        }
        if (onProgress && (checkedCount % 10 === 0 || abortedDueToUpstream)) {
          onProgress(itemCode, abortedDueToUpstream);
        }
        continue;
      }

      consecutiveUpstreamErrors = 0;
      reachableCount += 1;

      if (lookup.status !== 'found' || !lookup.item) {
        if (onProgress && checkedCount % 25 === 0) onProgress(itemCode);
        continue;
      }

      const live = lookup.item;
      const liveCode = (live.itemCode || itemCode).trim().toUpperCase();
      const prevPromoRec = latestPromoByItem.get(liveCode);

      const dbSellingPrice = parseWorkerPrice(row.selling_price);
      const rawDbPromo = parseWorkerPrice(row.promo_price);
      const dbPromoPrice =
        rawDbPromo > 0
          ? rawDbPromo
          : prevPromoRec && String(prevPromoRec.promo_status || '') !== 'Ended'
            ? parseWorkerPrice(prevPromoRec.promo_price)
            : 0;
      const prevPromoStart =
        normalizeMonitorDate(row.promo_start_date) ||
        normalizeMonitorDate(prevPromoRec?.promo_start_date);
      const prevPromoEnd =
        normalizeMonitorDate(row.promo_end_date) ||
        normalizeMonitorDate(prevPromoRec?.promo_end_date);

      const liveSellingPrice = parseWorkerPrice(live.sellingPrice);
      const rawLivePromoPrice = parseWorkerPrice(live.promoPrice);
      const livePromoStart = normalizeMonitorDate(live.promoStartDate);
      const livePromoEnd = normalizeMonitorDate(live.promoEndDate);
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
      const existingBarcode = row.barcode ? String(row.barcode).trim().toUpperCase() : '';
      const existingBarcodes = new Set<string>();
      if (existingBarcode) existingBarcodes.add(existingBarcode);
      if (row.barcodes_json) {
        try {
          const parsedBc = JSON.parse(String(row.barcodes_json));
          if (Array.isArray(parsedBc)) {
            for (const b of parsedBc) {
              if (typeof b === 'string' && b.trim()) existingBarcodes.add(b.trim().toUpperCase());
            }
          }
        } catch {
          // ignore malformed JSON
        }
      }
      const mergedBarcodes = new Set<string>(existingBarcodes);
      const liveBarcode = live.barcode ? String(live.barcode).trim().toUpperCase() : '';
      if (liveBarcode) mergedBarcodes.add(liveBarcode);
      if (Array.isArray(live.barcodes)) {
        for (const b of live.barcodes) {
          if (typeof b === 'string' && b.trim()) mergedBarcodes.add(b.trim().toUpperCase());
        }
      }

      const existingName = String(row.item_name || '').trim();
      const existingDept = String(row.department || '').trim();
      const liveName = String(live.itemName || '').trim();
      const liveDept = String(live.department || '').trim();
      const hasCatalogMetadataChange =
        Boolean(liveName && liveName !== existingName) ||
        Boolean(liveDept && liveDept !== existingDept) ||
        Boolean(liveBarcode && liveBarcode !== existingBarcode) ||
        mergedBarcodes.size > existingBarcodes.size;
      const anyChange =
        hasPriceChange || isNewPromo || isEndedPromo || hasPromoChange || isPromoPeriodChanged;

      if (!anyChange && !hasCatalogMetadataChange) {
        if (onProgress && checkedCount % 25 === 0) onProgress(liveCode);
        continue;
      }

      const finalName = liveName || existingName || liveCode;
      const finalDept = liveDept || existingDept || '';
      const finalBarcode = liveBarcode || existingBarcode || '';
      const finalBarcodesJson = JSON.stringify(Array.from(mergedBarcodes));
      const finalPromoStart = hasValidLivePromo ? livePromoStart || prevPromoStart : '';
      const finalPromoEnd = hasValidLivePromo ? livePromoEnd || prevPromoEnd : '';
      const finalSellingPriceStr =
        resolvedSellingPrice > 0 ? String(resolvedSellingPrice) : String(row.selling_price || '');
      const finalPromoPriceStr = hasValidLivePromo ? String(effectiveLivePromoPrice) : '';

      pendingStmts.push(
        db
          .prepare(
            `INSERT INTO products (
               id, item_code, barcode, barcodes_json, item_name, department, pack_size, type, store_branch, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(item_code) DO UPDATE SET
               barcode = CASE WHEN excluded.barcode != '' THEN excluded.barcode ELSE products.barcode END,
               barcodes_json = excluded.barcodes_json,
               item_name = CASE WHEN excluded.item_name != '' THEN excluded.item_name ELSE products.item_name END,
               department = CASE WHEN excluded.department != '' THEN excluded.department ELSE products.department END,
               pack_size = CASE WHEN excluded.pack_size != '' THEN excluded.pack_size ELSE products.pack_size END,
               type = CASE WHEN excluded.type != '' THEN excluded.type ELSE products.type END,
               updated_at = excluded.updated_at`,
          )
          .bind(
            liveCode,
            liveCode,
            finalBarcode,
            finalBarcodesJson,
            finalName,
            finalDept,
            String(live.packSize || row.pack_size || ''),
            String(live.type || row.type || ''),
            String(row.store_branch || 'Demaadi'),
            nowIso,
            nowIso,
          ),
        db
          .prepare(
            `INSERT INTO prices (
               id, item_code, barcode, selling_price, promo_price, promo_start_date, promo_end_date,
               currency, store, wh_qty, shop_qty, sales_qty, grn_date, pen_po, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 'GHS', ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(item_code) DO UPDATE SET
               barcode = CASE WHEN excluded.barcode != '' THEN excluded.barcode ELSE prices.barcode END,
               selling_price = CASE WHEN excluded.selling_price != '' THEN excluded.selling_price ELSE prices.selling_price END,
               promo_price = excluded.promo_price,
               promo_start_date = excluded.promo_start_date,
               promo_end_date = excluded.promo_end_date,
               wh_qty = excluded.wh_qty,
               shop_qty = excluded.shop_qty,
               sales_qty = excluded.sales_qty,
               grn_date = CASE WHEN excluded.grn_date != '' THEN excluded.grn_date ELSE prices.grn_date END,
               pen_po = excluded.pen_po,
               updated_at = excluded.updated_at`,
          )
          .bind(
            liveCode,
            liveCode,
            finalBarcode,
            finalSellingPriceStr,
            finalPromoPriceStr,
            finalPromoStart,
            finalPromoEnd,
            String(row.store_branch || 'Demaadi'),
            String(live.wh || row.wh_qty || '0'),
            String(live.shop || row.shop_qty || '0'),
            String(live.sales || row.sales_qty || '0'),
            String(live.grnDate || row.grn_date || ''),
            String(live.penPo || row.pen_po || '0'),
            nowIso,
          ),
      );

      if (anyChange) {
        const categories: PriceComparisonCategory[] = [];
        if (hasPriceChange) categories.push('price_change');
        if (hasPromoChange) categories.push('promo_change');
        if (isNewPromo) categories.push('new_promo');
        if (isEndedPromo) categories.push('ended_promo');

        pendingStmts.push(
          db
            .prepare(
              `INSERT INTO price_comparisons (
                 id, report_date, item_code, barcode, item_name, department,
                 db_selling_price, db_promo_price, live_selling_price, live_promo_price,
                 price_diff, price_diff_pct, promo_diff, promo_diff_pct,
                 has_price_change, has_promo_change, is_new_promo, is_ended_promo,
                 categories_json, checked_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 barcode = excluded.barcode,
                 item_name = excluded.item_name,
                 department = excluded.department,
                 db_selling_price = excluded.db_selling_price,
                 db_promo_price = excluded.db_promo_price,
                 live_selling_price = excluded.live_selling_price,
                 live_promo_price = excluded.live_promo_price,
                 price_diff = excluded.price_diff,
                 price_diff_pct = excluded.price_diff_pct,
                 promo_diff = excluded.promo_diff,
                 promo_diff_pct = excluded.promo_diff_pct,
                 has_price_change = excluded.has_price_change,
                 has_promo_change = excluded.has_promo_change,
                 is_new_promo = excluded.is_new_promo,
                 is_ended_promo = excluded.is_ended_promo,
                 categories_json = excluded.categories_json,
                 checked_at = excluded.checked_at`,
            )
            .bind(
              `${today}::${liveCode}`,
              today,
              liveCode,
              finalBarcode,
              finalName,
              finalDept || 'GENERAL',
              dbSellingPrice,
              dbPromoPrice,
              resolvedSellingPrice,
              effectiveLivePromoPrice,
              priceDiff,
              priceDiffPct,
              promoDiff,
              promoDiffPct,
              hasPriceChange ? 1 : 0,
              hasPromoChange ? 1 : 0,
              isNewPromo ? 1 : 0,
              isEndedPromo ? 1 : 0,
              JSON.stringify(categories),
              nowIso,
            ),
        );

        if (hasPriceChange) {
          pendingStmts.push(
            db
              .prepare(
                `INSERT INTO price_history (
                   id, item_code, barcode, item_name, department,
                   previous_price, new_price, price_diff, price_diff_pct, change_type,
                   date_recorded, detected_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                   new_price = excluded.new_price,
                   price_diff = excluded.price_diff,
                   price_diff_pct = excluded.price_diff_pct,
                   change_type = excluded.change_type,
                   detected_at = excluded.detected_at`,
              )
              .bind(
                `${today}::${liveCode}::${syncRef}`,
                liveCode,
                finalBarcode,
                finalName,
                finalDept || 'GENERAL',
                dbSellingPrice,
                liveSellingPrice,
                priceDiff,
                priceDiffPct,
                priceDiff > 0 ? 'increase' : 'reduction',
                today,
                nowIso,
              ),
          );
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
                promoStartDate: finalPromoStart,
                promoEndDate: finalPromoEnd,
                todayStr: today,
              });
          const changeReason: PromoHistoryRecord['changeReason'] = isNewPromo
            ? 'new_promo'
            : isEndedPromo
              ? 'ended'
              : hasPromoChange
                ? 'price_changed'
                : isPromoPeriodChanged
                  ? 'period_changed'
                  : 'regular_price_changed';
          pendingStmts.push(
            db
              .prepare(
                `INSERT INTO promo_history (
                   id, item_code, barcode, item_name, department,
                   normal_price, promo_price, promo_start_date, promo_end_date,
                   date_recorded, promo_status, change_reason, ended_date, detected_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                   normal_price = excluded.normal_price,
                   promo_price = excluded.promo_price,
                   promo_start_date = excluded.promo_start_date,
                   promo_end_date = excluded.promo_end_date,
                   promo_status = excluded.promo_status,
                   change_reason = excluded.change_reason,
                   ended_date = excluded.ended_date,
                   detected_at = excluded.detected_at`,
              )
              .bind(
                `${today}::${liveCode}::${syncRef}`,
                liveCode,
                finalBarcode,
                finalName,
                finalDept || 'GENERAL',
                resolvedSellingPrice,
                isEndedPromo ? dbPromoPrice : effectiveLivePromoPrice,
                isEndedPromo ? prevPromoStart || '' : finalPromoStart,
                isEndedPromo ? livePromoEnd || prevPromoEnd || today : finalPromoEnd,
                today,
                promoStatus,
                changeReason,
                isEndedPromo ? livePromoEnd || prevPromoEnd || today : '',
                nowIso,
              ),
          );
        }
      }

      pendingUpdatesCount += 1;
      if (hasPriceChange) pendingPriceChanges += 1;
      if (hasPromoChange) pendingPromoChanges += 1;
      if (isNewPromo) pendingNewPromos += 1;
      if (hasPromoChange || isPromoPeriodChanged) pendingPromoUpdates += 1;
      if (isEndedPromo) pendingEndedPromos += 1;
      queueFlush(false);

      if (onProgress && checkedCount % 25 === 0) {
        onProgress(liveCode);
      }
    }
  }

  if (targetRows.length > 0) {
    await Promise.all(
      Array.from({length: Math.min(concurrency, Math.max(1, targetRows.length))}, () =>
        sliceWorker(),
      ),
    );
  }
  queueFlush(true);
  await flushingChain;

  return {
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
    abortedDueToUpstream,
    attentionItems,
  };
}

async function runWorkerDailySyncChunk(
  db: D1Database,
  env: WorkerEnv,
  params: {
    syncRef: string;
    offset: number;
    limit: number;
    requestOrigin?: string;
  },
) {
  const today = getMonitorDateString();
  const nowIso = new Date().toISOString();
  const {codes, bundledByCode} = await loadWorkerCatalogCodesOrdered(
    db,
    env,
    params.requestOrigin,
  );
  const start = Math.max(0, Math.floor(params.offset));
  const safeLimit = Math.min(DAILY_SYNC_CHUNK_SIZE, Math.max(1, Math.floor(params.limit)));
  const sliceCodes = codes.slice(start, start + safeLimit);
  if (sliceCodes.length === 0) {
    return {
      ok: true,
      syncRef: params.syncRef,
      offset: start,
      nextOffset: codes.length,
      totalCount: codes.length,
      hasMore: false,
      checkedCount: 0,
      reachableCount: 0,
      priceChangeCount: 0,
      promoChangeCount: 0,
      newPromoCount: 0,
      promoUpdatedCount: 0,
      endedPromoCount: 0,
      updatedProductsCount: 0,
      attentionCount: 0,
      failedCount: 0,
      abortedDueToUpstream: false,
      attentionItems: [] as SyncAttentionItem[],
    };
  }

  const placeholders = sliceCodes.map(() => '?').join(',');
  const [{results: productRows}, {results: promoRows}] = await Promise.all([
    db
      .prepare(
        `SELECT
           p.item_code, p.barcode, p.barcodes_json, p.item_name, p.department,
           p.pack_size, p.type, p.store_branch, pr.selling_price, pr.promo_price,
           pr.promo_start_date, pr.promo_end_date, pr.wh_qty, pr.shop_qty,
           pr.sales_qty, pr.grn_date, pr.pen_po
         FROM products p
         LEFT JOIN prices pr ON upper(pr.item_code) = upper(p.item_code)
         WHERE upper(p.item_code) IN (${placeholders})`,
      )
      .bind(...sliceCodes)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT * FROM promo_history WHERE upper(item_code) IN (${placeholders}) ORDER BY detected_at DESC`,
      )
      .bind(...sliceCodes)
      .all<Record<string, unknown>>(),
  ]);

  const d1ByCode = new Map<string, Record<string, unknown>>();
  for (const r of productRows || []) {
    const c = String(r.item_code || '').trim().toUpperCase();
    if (c) d1ByCode.set(c, r);
  }
  const latestPromoByItem = new Map<string, Record<string, unknown>>();
  for (const pr of promoRows || []) {
    const c = String(pr.item_code || '').trim().toUpperCase();
    if (c && !latestPromoByItem.has(c)) latestPromoByItem.set(c, pr);
  }

  const targetRows: Array<Record<string, unknown>> = sliceCodes.map((code) => {
    const existing = d1ByCode.get(code);
    if (existing) return existing;
    const b = bundledByCode.get(code);
    return {
      item_code: code,
      barcode: '',
      barcodes_json: '[]',
      item_name: b?.itemName || code,
      department: b?.department || '',
      pack_size: '',
      type: '',
      store_branch: '',
      selling_price: b?.sellingPrice || '',
      promo_price: '0',
      promo_start_date: '',
      promo_end_date: '',
      wh_qty: '0',
      shop_qty: '0',
      sales_qty: '0',
      grn_date: '',
      pen_po: '0',
    };
  });

  const delta = await processWorkerSyncSlice(db, env, {
    targetRows,
    latestPromoByItem,
    syncRef: params.syncRef,
    today,
    nowIso,
    concurrency: Math.min(20, targetRows.length),
    abortOnFirstTenUnreachable: true,
  });

  const nextOffset = start + sliceCodes.length;
  return {
    ok: true,
    syncRef: params.syncRef,
    offset: start,
    nextOffset,
    totalCount: codes.length,
    hasMore: nextOffset < codes.length && !delta.abortedDueToUpstream,
    ...delta,
  };
}

async function runWorkerDailySync(
  db: D1Database,
  env: WorkerEnv,
  options?: {
    force?: boolean;
    triggerSource?: 'scheduled' | 'manual';
    triggeredBy?: string | null;
    requestOrigin?: string;
  },
): Promise<DailySyncStatusResponse> {
  const today = getMonitorDateString();
  if (workerDailySyncRunning) {
    return buildWorkerDailySyncStatusResponse(db);
  }
  const existingMeta = await readWorkerDailySyncMeta(db);
  if (!options?.force && existingMeta.lastSyncDate === today) {
    return buildWorkerDailySyncStatusResponse(db);
  }

  const effectiveTriggerSource: 'scheduled' | 'manual' =
    options?.triggerSource ?? (options?.force ? 'manual' : 'scheduled');
  const effectiveTriggeredBy =
    options?.triggeredBy ??
    (effectiveTriggerSource === 'manual' ? 'manual-user' : 'auto-00:00-gmt');

  workerDailySyncRunning = true;
  const syncRef = `SYNC-${today.replace(/-/g, '')}-${Date.now().toString(36).toUpperCase()}`;
  const syncStartedAt = new Date().toISOString();
  workerDailySyncProgress = {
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
    await writeWorkerDailySyncMeta(db, {
      ...existingMeta,
      running: true,
      runningStartedAt: syncStartedAt,
      progress: workerDailySyncProgress,
    }).catch(() => {});

    const [{results: productRows}, {results: promoRows}, bundledItems] = await Promise.all([
      db
        .prepare(
          `SELECT
             p.item_code,
             p.barcode,
             p.barcodes_json,
             p.item_name,
             p.department,
             p.pack_size,
             p.type,
             p.store_branch,
             pr.selling_price,
             pr.promo_price,
             pr.promo_start_date,
             pr.promo_end_date,
             pr.wh_qty,
             pr.shop_qty,
             pr.sales_qty,
             pr.grn_date,
             pr.pen_po
           FROM products p
           LEFT JOIN prices pr ON upper(pr.item_code) = upper(p.item_code)
           ORDER BY upper(p.item_code) ASC`,
        )
        .all<Record<string, unknown>>(),
      db
        .prepare('SELECT * FROM promo_history ORDER BY detected_at DESC LIMIT 5000')
        .all<Record<string, unknown>>(),
      loadWorkerBundledCatalogItems(env, options?.requestOrigin),
    ]);

    // Merge D1 products with ALL items from the bundled catalog (12,149+ items) so daily
    // and manual sync never stop at just the few rows currently stored in D1.
    const rowByCode = new Map<string, Record<string, unknown>>();
    for (const r of productRows || []) {
      const code = typeof r.item_code === 'string' ? r.item_code.trim().toUpperCase() : '';
      if (code) {
        rowByCode.set(code, r);
      }
    }
    for (const b of bundledItems) {
      if (!rowByCode.has(b.itemCode)) {
        rowByCode.set(b.itemCode, {
          item_code: b.itemCode,
          barcode: '',
          barcodes_json: '[]',
          item_name: b.itemName,
          department: b.department,
          pack_size: '',
          type: '',
          store_branch: '',
          selling_price: b.sellingPrice,
          promo_price: '0',
          promo_start_date: '',
          promo_end_date: '',
          wh_qty: '0',
          shop_qty: '0',
          sales_qty: '0',
          grn_date: '',
          pen_po: '0',
        });
      }
    }
    const targetRows = Array.from(rowByCode.values());

    const latestPromoByItem = new Map<string, Record<string, unknown>>();
    for (const pr of promoRows || []) {
      const code = String(pr.item_code || '').trim().toUpperCase();
      if (code && !latestPromoByItem.has(code)) {
        latestPromoByItem.set(code, pr);
      }
    }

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
    let consecutiveUpstreamErrors = 0;
    let abortedDueToUpstream = false;
    const attentionItems: SyncAttentionItem[] = [];
    const nowIso = new Date().toISOString();

    workerDailySyncProgress = {
      phase: 'scanning',
      syncRef,
      totalCount: targetRows.length,
      processedCount: 0,
      percent: targetRows.length === 0 ? 100 : 0,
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

    let lastPersistedProgressAt = 0;
    const recordProgress = (_currentItemCode: string, forcePersist = false) => {
      const pct =
        targetRows.length > 0
          ? checkedCount >= targetRows.length
            ? 100
            : Math.min(99.9, Math.floor((checkedCount / targetRows.length) * 1000) / 10)
          : 0;
      workerDailySyncProgress = {
        phase: 'scanning',
        syncRef,
        totalCount: targetRows.length,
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
      const nowMs = Date.now();
      if (forcePersist || checkedCount % 100 === 0 || nowMs - lastPersistedProgressAt >= 4000) {
        lastPersistedProgressAt = nowMs;
        void writeWorkerDailySyncMeta(db, {
          ...existingMeta,
          running: true,
          runningStartedAt: syncStartedAt,
          progress: workerDailySyncProgress,
        }).catch(() => {});
      }
    };

    let cursor = 0;
    async function syncWorker() {
      while (cursor < targetRows.length) {
        if (abortedDueToUpstream) break;
        const idx = cursor;
        cursor += 1;
        const row = targetRows[idx];
        const itemCode = String(row.item_code || '').trim().toUpperCase();
        if (!itemCode) continue;

        const lookup = await queryUpstreamCatalogWorker(itemCode, env, {fastMode: true});
        checkedCount += 1;

        if (lookup.status === 'upstream_error') {
          consecutiveUpstreamErrors += 1;
          failedCount += 1;
          attentionCount += 1;
          if (attentionItems.length < 25) {
            attentionItems.push({
              itemCode,
              itemName: String(row.item_name || itemCode),
              reason: lookup.message || 'Upstream catalog lookup failed.',
              occurredAt: new Date().toISOString(),
            });
          }
          if (
            reachableCount === 0 &&
            consecutiveUpstreamErrors >= DAILY_SYNC_CONSECUTIVE_ERROR_ABORT
          ) {
            abortedDueToUpstream = true;
          }
          recordProgress(itemCode, abortedDueToUpstream);
          continue;
        }

        consecutiveUpstreamErrors = 0;
        reachableCount += 1;

        if (lookup.status !== 'found' || !lookup.item) {
          if (checkedCount % 25 === 0) {
            recordProgress(itemCode);
          }
          continue;
        }

        const live = lookup.item;
        const liveCode = (live.itemCode || itemCode).trim().toUpperCase();
        const prevPromoRec = latestPromoByItem.get(liveCode);

        const dbSellingPrice = parseWorkerPrice(row.selling_price);
        const rawDbPromo = parseWorkerPrice(row.promo_price);
        const dbPromoPrice =
          rawDbPromo > 0
            ? rawDbPromo
            : prevPromoRec && String(prevPromoRec.promo_status || '') !== 'Ended'
              ? parseWorkerPrice(prevPromoRec.promo_price)
              : 0;
        const prevPromoStart =
          normalizeMonitorDate(row.promo_start_date) ||
          normalizeMonitorDate(prevPromoRec?.promo_start_date);
        const prevPromoEnd =
          normalizeMonitorDate(row.promo_end_date) ||
          normalizeMonitorDate(prevPromoRec?.promo_end_date);

        const liveSellingPrice = parseWorkerPrice(live.sellingPrice);
        const rawLivePromoPrice = parseWorkerPrice(live.promoPrice);
        const livePromoStart = normalizeMonitorDate(live.promoStartDate);
        const livePromoEnd = normalizeMonitorDate(live.promoEndDate);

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
        const existingBarcode = row.barcode ? String(row.barcode).trim().toUpperCase() : '';
        const existingBarcodes = new Set<string>();
        if (existingBarcode) existingBarcodes.add(existingBarcode);
        if (row.barcodes_json) {
          try {
            const parsedBc = JSON.parse(String(row.barcodes_json));
            if (Array.isArray(parsedBc)) {
              for (const b of parsedBc) {
                if (typeof b === 'string' && b.trim()) {
                  existingBarcodes.add(b.trim().toUpperCase());
                }
              }
            }
          } catch {
            // ignore malformed JSON
          }
        }
        const mergedBarcodes = new Set<string>(existingBarcodes);
        const liveBarcode = live.barcode ? String(live.barcode).trim().toUpperCase() : '';
        if (liveBarcode) mergedBarcodes.add(liveBarcode);
        if (Array.isArray(live.barcodes)) {
          for (const b of live.barcodes) {
            if (typeof b === 'string' && b.trim()) mergedBarcodes.add(b.trim().toUpperCase());
          }
        }

        const existingName = String(row.item_name || '').trim();
        const existingDept = String(row.department || '').trim();
        const liveName = String(live.itemName || '').trim();
        const liveDept = String(live.department || '').trim();

        const hasCatalogMetadataChange =
          Boolean(liveName && liveName !== existingName) ||
          Boolean(liveDept && liveDept !== existingDept) ||
          Boolean(liveBarcode && liveBarcode !== existingBarcode) ||
          mergedBarcodes.size > existingBarcodes.size;

        const anyChange =
          hasPriceChange || isNewPromo || isEndedPromo || hasPromoChange || isPromoPeriodChanged;

        if (!anyChange && !hasCatalogMetadataChange) {
          continue;
        }

        const finalName = liveName || existingName || liveCode;
        const finalDept = liveDept || existingDept || '';
        const finalBarcode = liveBarcode || existingBarcode || '';
        const finalBarcodesJson = JSON.stringify(Array.from(mergedBarcodes));
        const finalPromoStart = hasValidLivePromo ? livePromoStart || prevPromoStart : '';
        const finalPromoEnd = hasValidLivePromo ? livePromoEnd || prevPromoEnd : '';
        const finalSellingPriceStr =
          resolvedSellingPrice > 0
            ? String(resolvedSellingPrice)
            : String(row.selling_price || '');
        const finalPromoPriceStr = hasValidLivePromo ? String(effectiveLivePromoPrice) : '';

        const stmts = [
          db
            .prepare(
              `INSERT INTO products (
                 id, item_code, barcode, barcodes_json, item_name, department, pack_size, type, store_branch, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(item_code) DO UPDATE SET
                 barcode = CASE WHEN excluded.barcode != '' THEN excluded.barcode ELSE products.barcode END,
                 barcodes_json = excluded.barcodes_json,
                 item_name = CASE WHEN excluded.item_name != '' THEN excluded.item_name ELSE products.item_name END,
                 department = CASE WHEN excluded.department != '' THEN excluded.department ELSE products.department END,
                 pack_size = CASE WHEN excluded.pack_size != '' THEN excluded.pack_size ELSE products.pack_size END,
                 type = CASE WHEN excluded.type != '' THEN excluded.type ELSE products.type END,
                 updated_at = excluded.updated_at`,
            )
            .bind(
              liveCode,
              liveCode,
              finalBarcode,
              finalBarcodesJson,
              finalName,
              finalDept,
              String(live.packSize || row.pack_size || ''),
              String(live.type || row.type || ''),
              String(row.store_branch || 'Demaadi'),
              nowIso,
              nowIso,
            ),
          db
            .prepare(
              `INSERT INTO prices (
                 id, item_code, barcode, selling_price, promo_price, promo_start_date, promo_end_date,
                 currency, store, wh_qty, shop_qty, sales_qty, grn_date, pen_po, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, 'GHS', ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(item_code) DO UPDATE SET
                 barcode = CASE WHEN excluded.barcode != '' THEN excluded.barcode ELSE prices.barcode END,
                 selling_price = CASE WHEN excluded.selling_price != '' THEN excluded.selling_price ELSE prices.selling_price END,
                 promo_price = excluded.promo_price,
                 promo_start_date = excluded.promo_start_date,
                 promo_end_date = excluded.promo_end_date,
                 wh_qty = excluded.wh_qty,
                 shop_qty = excluded.shop_qty,
                 sales_qty = excluded.sales_qty,
                 grn_date = CASE WHEN excluded.grn_date != '' THEN excluded.grn_date ELSE prices.grn_date END,
                 pen_po = excluded.pen_po,
                 updated_at = excluded.updated_at`,
            )
            .bind(
              liveCode,
              liveCode,
              finalBarcode,
              finalSellingPriceStr,
              finalPromoPriceStr,
              finalPromoStart,
              finalPromoEnd,
              String(row.store_branch || 'Demaadi'),
              String(live.wh || row.wh_qty || '0'),
              String(live.shop || row.shop_qty || '0'),
              String(live.sales || row.sales_qty || '0'),
              String(live.grnDate || row.grn_date || ''),
              String(live.penPo || row.pen_po || '0'),
              nowIso,
            ),
        ];

        if (anyChange) {
          const categories: PriceComparisonCategory[] = [];
          if (hasPriceChange) categories.push('price_change');
          if (hasPromoChange) categories.push('promo_change');
          if (isNewPromo) categories.push('new_promo');
          if (isEndedPromo) categories.push('ended_promo');

          stmts.push(
            db
              .prepare(
                `INSERT INTO price_comparisons (
                   id, report_date, item_code, barcode, item_name, department,
                   db_selling_price, db_promo_price, live_selling_price, live_promo_price,
                   price_diff, price_diff_pct, promo_diff, promo_diff_pct,
                   has_price_change, has_promo_change, is_new_promo, is_ended_promo,
                   categories_json, checked_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                   barcode = excluded.barcode,
                   item_name = excluded.item_name,
                   department = excluded.department,
                   db_selling_price = excluded.db_selling_price,
                   db_promo_price = excluded.db_promo_price,
                   live_selling_price = excluded.live_selling_price,
                   live_promo_price = excluded.live_promo_price,
                   price_diff = excluded.price_diff,
                   price_diff_pct = excluded.price_diff_pct,
                   promo_diff = excluded.promo_diff,
                   promo_diff_pct = excluded.promo_diff_pct,
                   has_price_change = excluded.has_price_change,
                   has_promo_change = excluded.has_promo_change,
                   is_new_promo = excluded.is_new_promo,
                   is_ended_promo = excluded.is_ended_promo,
                   categories_json = excluded.categories_json,
                   checked_at = excluded.checked_at`,
              )
              .bind(
                `${today}::${liveCode}`,
                today,
                liveCode,
                finalBarcode,
                finalName,
                finalDept || 'GENERAL',
                dbSellingPrice,
                dbPromoPrice,
                resolvedSellingPrice,
                effectiveLivePromoPrice,
                priceDiff,
                priceDiffPct,
                promoDiff,
                promoDiffPct,
                hasPriceChange ? 1 : 0,
                hasPromoChange ? 1 : 0,
                isNewPromo ? 1 : 0,
                isEndedPromo ? 1 : 0,
                JSON.stringify(categories),
                nowIso,
              ),
          );

          if (hasPriceChange) {
            stmts.push(
              db
                .prepare(
                  `INSERT INTO price_history (
                     id, item_code, barcode, item_name, department,
                     previous_price, new_price, price_diff, price_diff_pct, change_type,
                     date_recorded, detected_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(id) DO UPDATE SET
                     new_price = excluded.new_price,
                     price_diff = excluded.price_diff,
                     price_diff_pct = excluded.price_diff_pct,
                     change_type = excluded.change_type,
                     detected_at = excluded.detected_at`,
                )
                .bind(
                  `${today}::${liveCode}::${syncRef}`,
                  liveCode,
                  finalBarcode,
                  finalName,
                  finalDept || 'GENERAL',
                  dbSellingPrice,
                  liveSellingPrice,
                  priceDiff,
                  priceDiffPct,
                  priceDiff > 0 ? 'increase' : 'reduction',
                  today,
                  nowIso,
                ),
            );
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
                  promoStartDate: finalPromoStart,
                  promoEndDate: finalPromoEnd,
                  todayStr: today,
                });
            const changeReason = isNewPromo
              ? 'new_promo'
              : isEndedPromo
                ? 'ended'
                : hasPromoChange
                  ? 'price_changed'
                  : isPromoPeriodChanged
                    ? 'period_changed'
                    : 'regular_price_changed';
            stmts.push(
              db
                .prepare(
                  `INSERT INTO promo_history (
                     id, item_code, barcode, item_name, department,
                     normal_price, promo_price, promo_start_date, promo_end_date,
                     date_recorded, promo_status, change_reason, ended_date, detected_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(id) DO UPDATE SET
                     normal_price = excluded.normal_price,
                     promo_price = excluded.promo_price,
                     promo_start_date = excluded.promo_start_date,
                     promo_end_date = excluded.promo_end_date,
                     promo_status = excluded.promo_status,
                     change_reason = excluded.change_reason,
                     ended_date = excluded.ended_date,
                     detected_at = excluded.detected_at`,
                )
                .bind(
                  `${today}::${liveCode}::${syncRef}`,
                  liveCode,
                  finalBarcode,
                  finalName,
                  finalDept || 'GENERAL',
                  resolvedSellingPrice,
                  isEndedPromo ? dbPromoPrice : effectiveLivePromoPrice,
                  isEndedPromo ? prevPromoStart || '' : finalPromoStart,
                  isEndedPromo ? livePromoEnd || prevPromoEnd || today : finalPromoEnd,
                  today,
                  promoStatus,
                  changeReason,
                  isEndedPromo ? livePromoEnd || prevPromoEnd || today : '',
                  nowIso,
                ),
            );
          }
        }

        try {
          await db.batch(stmts);
          updatedProductsCount += 1;
          if (hasPriceChange) priceChangeCount += 1;
          if (hasPromoChange) promoChangeCount += 1;
          if (isNewPromo) newPromoCount += 1;
          if (hasPromoChange || isPromoPeriodChanged) promoUpdatedCount += 1;
          if (isEndedPromo) endedPromoCount += 1;
        } catch (err) {
          failedCount += 1;
          attentionCount += 1;
          if (attentionItems.length < 25) {
            attentionItems.push({
              itemCode: liveCode,
              itemName: finalName,
              reason: err instanceof Error ? err.message : 'Database update failed.',
              occurredAt: new Date().toISOString(),
            });
          }
        }

        if (checkedCount % 25 === 0) {
          recordProgress(liveCode);
        }
      }
    }

    if (targetRows.length > 0) {
      await Promise.all(
        Array.from(
          {length: Math.min(DAILY_SYNC_CONCURRENCY, Math.max(1, targetRows.length))},
          () => syncWorker(),
        ),
      );
    }

    // Status-sync existing promo history records (marks expired promos as Ended without deleting audit history)
    const syncCompleted = !abortedDueToUpstream && (reachableCount > 0 || targetRows.length === 0);
    if (syncCompleted && promoRows && promoRows.length > 0) {
      const statusUpdates = [];
      for (const r of promoRows) {
        const rec: PromoHistoryRecord = {
          id: String(r.id),
          itemCode: String(r.item_code),
          itemName: String(r.item_name),
          department: String(r.department || ''),
          normalPrice: Number(r.normal_price || 0),
          promoPrice: Number(r.promo_price || 0),
          promoStartDate: String(r.promo_start_date || ''),
          promoEndDate: String(r.promo_end_date || ''),
          dateRecorded: String(r.date_recorded),
          promoStatus:
            r.promo_status === 'Upcoming' || r.promo_status === 'Ended' ? r.promo_status : 'Active',
          changeReason: (r.change_reason as PromoHistoryRecord['changeReason']) || 'new_promo',
          endedDate: r.ended_date ? String(r.ended_date) : undefined,
          detectedAt: String(r.detected_at),
        };
        const verdict = evaluatePromoHistoryRetention(rec, today);
        if (verdict.updatedRecord) {
          statusUpdates.push(
            db
              .prepare('UPDATE promo_history SET promo_status = ?, ended_date = ? WHERE id = ?')
              .bind(verdict.updatedRecord.promoStatus, verdict.updatedRecord.endedDate || '', rec.id),
          );
        }
      }
      if (statusUpdates.length > 0) {
        await db.batch(statusUpdates).catch(() => {});
      }
    }

    const firstErrorReason = attentionItems[0]?.reason?.trim() || '';
    const errorSuffix = firstErrorReason ? ` — ${firstErrorReason}` : '';
    const queuedTotal = targetRows.length;
    const summary = syncCompleted
      ? `Sync ${syncRef} complete — scanned ${checkedCount.toLocaleString()} of ${queuedTotal.toLocaleString()} item(s), ${priceChangeCount} price change(s), ${promoChangeCount} promo price change(s), ${newPromoCount} new promo(s), ${promoUpdatedCount} promo(s) updated, ${endedPromoCount} promo(s) ended, ${updatedProductsCount} DB record(s) updated, ${attentionCount} attention, ${failedCount} failed.`
      : abortedDueToUpstream
        ? `Sync ${syncRef} stopped early after ${checkedCount.toLocaleString()} of ${queuedTotal.toLocaleString()} item(s) — live catalog portal unreachable${errorSuffix} (existing database preserved).`
        : `Sync ${syncRef} scanned ${checkedCount.toLocaleString()} of ${queuedTotal.toLocaleString()} item(s); live catalog portal was unreachable${errorSuffix} (existing database preserved).`;

    const finishedAt = new Date().toISOString();
    const nextMeta: StoredWorkerDailySyncMeta = {
      syncRef,
      lastSyncDate: syncCompleted ? today : existingMeta.lastSyncDate,
      lastSyncAt: finishedAt,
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
      running: false,
      runningStartedAt: null,
      progress: null,
    };

    await writeWorkerDailySyncMeta(db, nextMeta);
    return buildWorkerDailySyncStatusResponse(db, {running: false, progress: null});
  } finally {
    workerDailySyncRunning = false;
    workerDailySyncProgress = null;
  }
}

async function handleApiRoute(
  request: Request,
  env: WorkerEnv,
  rawPathname: string,
  ctx?: WorkerExecutionContext,
): Promise<Response> {
  const pathname =
    rawPathname.length > 1 && rawPathname.endsWith('/')
      ? rawPathname.slice(0, -1)
      : rawPathname;
  if (request.method === 'OPTIONS') {
    return optionsResponse(request, env);
  }

  if (pathname === '/health' || pathname === '/api/health') {
    if (!env.DB) {
      return jsonResponse(
        request,
        {
          ok: false,
          status: 'unconfigured',
          database: 'unconfigured',
          databaseOk: false,
          binding: 'DB',
        },
        503,
        undefined,
        env,
      );
    }
    try {
      await ensureD1Schema(env.DB);
      const ping = await env.DB.prepare('SELECT 1 AS ok').first<{ok: number}>();
      const userCountRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM users').first<{cnt: number}>();
      const dbOk = ping?.ok === 1;
      return jsonResponse(
        request,
        {
          ok: dbOk,
          status: dbOk ? 'ready' : 'degraded',
          database: 'cloudflare-d1',
          databaseOk: dbOk,
          binding: 'DB',
          userCount: userCountRow?.cnt ?? 0,
        },
        dbOk ? 200 : 503,
        undefined,
        env,
      );
    } catch {
      return jsonResponse(
        request,
        {
          ok: false,
          status: 'degraded',
          database: 'cloudflare-d1',
          databaseOk: false,
          binding: 'DB',
        },
        503,
        undefined,
        env,
      );
    }
  }

  const db = env.DB;
  if (!db) {
    return jsonResponse(
      request,
      {ok: false, message: 'D1 database binding "DB" is not configured in Wrangler.'},
      500,
      undefined,
      env,
    );
  }

  await ensureD1Schema(db);
  if (
    pathname.startsWith('/api/auth/') ||
    pathname.startsWith('/api/admin/') ||
    pathname === '/api/users'
  ) {
    await ensureEnvAdminInD1(db, env);
  }

  // CSRF check on cookie-authenticated mutating requests
  if (!verifyWorkerMutationOrigin(request, env)) {
    return jsonResponse(
      request,
      {ok: false, message: 'Cross-origin request rejected.'},
      403,
      undefined,
      env,
    );
  }

  // Required D1 REST routes (backed by functions/api/*)
  if (pathname === '/api/users') {
    return handleUsersRequest(request, env);
  }
  if (pathname === '/api/products') {
    return handleProductsRequest(request, env);
  }
  if (pathname === '/api/prices') {
    return handlePricesRequest(request, env);
  }
  if (pathname === '/api/scans') {
    return handleScansRequest(request, env);
  }

  // Auth status
  if (pathname === '/api/auth/status' && request.method === 'GET') {
    return jsonResponse(
      request,
      {
        bootstrapRequired: false,
        defaultAdminUsername: env.ADMIN_USERNAME?.trim() || 'admin',
        emailDeliveryConfigured: false,
        envAdminOverride: Boolean(env.ADMIN_PASSWORD?.trim()),
        availableBranches: [...DEFAULT_STORE_BRANCHES],
        defaultBranch: '',
      },
      200,
      undefined,
      env,
    );
  }

  // Sign Up
  if (pathname === '/api/auth/signup' && request.method === 'POST') {
    const clientIp = getClientIpForRateLimit(request);
    const signupIpKey = `signup:ip:${clientIp}`;
    const ipLimit = await checkD1RateLimit(db, signupIpKey, SIGNUP_IP_MAX_ATTEMPTS, FIFTEEN_MIN_MS);
    if (!ipLimit.allowed) {
      return jsonResponse(
        request,
        {ok: false, message: 'Too many signup attempts. Please wait a few minutes and try again.'},
        429,
        {'Retry-After': String(ipLimit.retryAfterSec ?? 60)},
        env,
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      fullName?: string;
      name?: string;
      username?: string;
      email?: string;
      phoneNumber?: string;
      storeBranch?: string;
      password?: string;
    };

    const fullName = String(body.fullName || body.name || '').trim().slice(0, 80);
    const rawEmail = String(body.email || '').trim().toLowerCase();
    const rawPhone = String(body.phoneNumber || '').trim();
    const rawUsername = String(body.username || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '.')
      .replace(/[^a-z0-9._-]/g, '')
      .slice(0, 32);
    const password = String(body.password || '');

    const email =
      rawEmail ||
      (rawPhone
        ? `${rawPhone.replace(/\D/g, '')}@gh.demaadi.local`
        : rawUsername
          ? `${rawUsername}@demaadi.local`
          : '');

    if (fullName.length < 2) {
      return jsonResponse(
        request,
        {ok: false, message: 'Please enter your full name.'},
        400,
        undefined,
        env,
      );
    }
    if (!email || !validateEmailFormat(email)) {
      return jsonResponse(
        request,
        {ok: false, message: 'Please enter a valid email address or username.'},
        400,
        undefined,
        env,
      );
    }
    if (password.length < 4 || password.length > 128) {
      return jsonResponse(
        request,
        {ok: false, message: 'Password must be between 4 and 128 characters.'},
        400,
        undefined,
        env,
      );
    }

    const username =
      rawUsername ||
      (email.includes('@') ? email.split('@')[0] : email)
        .replace(/[^a-z0-9._-]+/g, '.')
        .slice(0, 32) ||
      `user_${Date.now().toString(36)}`;

    if (username.length < 3) {
      return jsonResponse(
        request,
        {ok: false, message: 'Username must be at least 3 characters.'},
        400,
        undefined,
        env,
      );
    }

    const existing = await db
      .prepare('SELECT id FROM users WHERE lower(email) = ? OR lower(username) = ?')
      .bind(email, username)
      .first<{id: string}>();
    if (existing) {
      return jsonResponse(
        request,
        {ok: false, existingAccount: true, message: 'Account already exists. Please sign in.'},
        409,
        undefined,
        env,
      );
    }

    const countRow = await db.prepare('SELECT COUNT(*) AS cnt FROM users').first<{cnt: number}>();
    const isBootstrapAdmin = (countRow?.cnt ?? 0) === 0;
    const role = isBootstrapAdmin ? 'admin' : 'user';
    const today = getTodayDateStr();
    const trialEndDate = addDaysToDateStr(today, 30);
    const nowIso = new Date().toISOString();
    const id = crypto.randomUUID();
    const passwordHash = await hashPasswordWorker(password);
    const storeBranch = String(body.storeBranch || '').trim().slice(0, 80) || 'Main Store';

    try {
      const insertRes = await db
        .prepare(
          `INSERT INTO users (
            id, username, email, full_name, phone_number, store_branch, role, status,
            password_hash, subscription_status, signup_date, trial_end_date,
            created_at, updated_at, last_login_at, sign_in_count, email_verified
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?, ?, 1, 0)`,
        )
        .bind(
          id,
          username,
          email,
          fullName,
          rawPhone || null,
          storeBranch,
          role,
          passwordHash,
          isBootstrapAdmin ? 'exempt' : 'trial',
          today,
          trialEndDate,
          nowIso,
          nowIso,
          nowIso,
        )
        .run();

      if (!insertRes.success) {
        return jsonResponse(
          request,
          {ok: false, message: 'Unable to save your account to the database. Please try again.'},
          500,
          undefined,
          env,
        );
      }
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return jsonResponse(
          request,
          {ok: false, existingAccount: true, message: 'Account already exists. Please sign in.'},
          409,
          undefined,
          env,
        );
      }
      return jsonResponse(
        request,
        {ok: false, message: 'Database error while creating your account. Please try again.'},
        500,
        undefined,
        env,
      );
    }

    const created = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<D1UserRow>();
    if (!created) {
      return jsonResponse(
        request,
        {ok: false, message: 'Account persistence could not be verified. Please try again.'},
        500,
        undefined,
        env,
      );
    }

    const token = generateTokenHex(32);
    const expiresAt = new Date(Date.now() + THIRTY_DAYS_MS).toISOString();
    const sessionRes = await db
      .prepare(
        'INSERT INTO sessions (token, user_id, expires_at, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(token, id, expiresAt, nowIso, nowIso)
      .run();

    if (!sessionRes.success) {
      return jsonResponse(
        request,
        {
          ok: false,
          message: 'Your account was saved, but your session could not start. Please sign in.',
        },
        500,
        undefined,
        env,
      );
    }

    await recordD1RateLimitFailure(db, signupIpKey, SIGNUP_IP_MAX_ATTEMPTS, FIFTEEN_MIN_MS, FIFTEEN_MIN_MS).catch(
      () => {},
    );

    return jsonResponse(
      request,
      {
        ok: true,
        token,
        expiresAt,
        user: d1UserToPublic(created),
      },
      201,
      {'Set-Cookie': buildSessionCookie(token, request)},
      env,
    );
  }

  // Login (username, email, or phone number + password)
  if (pathname === '/api/auth/login' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      identifier?: string;
      email?: string;
      username?: string;
      password?: string;
    };
    const rawIdentifier = String(body.identifier || body.email || body.username || '').trim();
    const identifier = rawIdentifier.toLowerCase();
    const password = String(body.password || '');

    if (!identifier || !password) {
      return jsonResponse(
        request,
        {ok: false, message: 'Enter your username/email and password.'},
        400,
        undefined,
        env,
      );
    }

    const clientIp = getClientIpForRateLimit(request);
    const idRateKey = `login:id:${identifier}`;
    const ipRateKey = `login:ip:${clientIp}`;
    const [idLimit, ipLimit] = await Promise.all([
      checkD1RateLimit(db, idRateKey, LOGIN_ID_MAX_ATTEMPTS, FIFTEEN_MIN_MS),
      checkD1RateLimit(db, ipRateKey, LOGIN_IP_MAX_ATTEMPTS, FIFTEEN_MIN_MS),
    ]);
    if (!idLimit.allowed || !ipLimit.allowed) {
      const retryAfter = Math.max(idLimit.retryAfterSec ?? 0, ipLimit.retryAfterSec ?? 0, 60);
      return jsonResponse(
        request,
        {
          ok: false,
          message: `Too many failed sign-in attempts. Please wait ${Math.ceil(retryAfter / 60)} minute(s) and try again.`,
        },
        429,
        {'Retry-After': String(retryAfter)},
        env,
      );
    }

    const user = await findWorkerUserByIdentifier(db, rawIdentifier);

    if (!user || !(await verifyPasswordWorker(password, user.password_hash))) {
      await Promise.all([
        recordD1RateLimitFailure(db, idRateKey, LOGIN_ID_MAX_ATTEMPTS, FIFTEEN_MIN_MS, FIFTEEN_MIN_MS),
        recordD1RateLimitFailure(db, ipRateKey, LOGIN_IP_MAX_ATTEMPTS, FIFTEEN_MIN_MS, FIFTEEN_MIN_MS),
      ]).catch(() => {});
      return jsonResponse(
        request,
        {ok: false, message: 'Invalid username/email or password.'},
        401,
        undefined,
        env,
      );
    }

    if (!user.password_hash.startsWith('pbkdf2:')) {
      const upgradedHash = await hashPasswordWorker(password).catch(() => null);
      if (upgradedHash) {
        await db
          .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
          .bind(upgradedHash, new Date().toISOString(), user.id)
          .run()
          .catch(() => {});
        user.password_hash = upgradedHash;
      }
    }

    if (isBlockedAccountStatus(user.status)) {
      return jsonResponse(
        request,
        {
          ok: false,
          status: user.status,
          message:
            user.status === 'suspended'
              ? 'Your account has been suspended by the administrator.'
              : user.status === 'disabled'
                ? 'Your account has been disabled by the administrator.'
                : 'Your account access was cancelled by the administrator.',
        },
        403,
        undefined,
        env,
      );
    }

    if (user.status === 'pending') {
      return jsonResponse(
        request,
        {
          ok: false,
          status: 'pending',
          message: 'Your account is pending administrator approval.',
        },
        403,
        undefined,
        env,
      );
    }

    const pubUser = d1UserToPublic(user);
    if (pubUser.isTrialExpired) {
      return jsonResponse(
        request,
        {
          ok: false,
          code: 'TRIAL_EXPIRED',
          trialExpired: true,
          trialExpiresAt: pubUser.trialEndDate,
          user: pubUser,
          message: 'Your Trial Version has expired. Please renew your subscription to continue.',
        },
        403,
        undefined,
        env,
      );
    }

    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `UPDATE users SET
          admin_reset_requested = 0, admin_reset_requested_at = NULL,
          reset_request_note = NULL, recovery_code_hash = NULL, recovery_code_expires_at = NULL,
          last_login_at = ?, sign_in_count = sign_in_count + 1, updated_at = ?
         WHERE id = ?`,
      )
      .bind(nowIso, nowIso, user.id)
      .run();

    await clearD1RateLimit(db, idRateKey);
    await cleanupExpiredSessions(db);

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first<D1UserRow>();
    const token = generateTokenHex(32);
    const expiresAt = new Date(Date.now() + THIRTY_DAYS_MS).toISOString();
    const sessionRes = await db
      .prepare(
        'INSERT INTO sessions (token, user_id, expires_at, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(token, user.id, expiresAt, nowIso, nowIso)
      .run();

    if (!sessionRes.success) {
      return jsonResponse(
        request,
        {ok: false, message: 'Could not create your session. Please try again.'},
        500,
        undefined,
        env,
      );
    }

    return jsonResponse(
      request,
      {
        ok: true,
        token,
        expiresAt,
        user: updated ? d1UserToPublic(updated) : pubUser,
      },
      200,
      {'Set-Cookie': buildSessionCookie(token, request)},
      env,
    );
  }

  // Check active session (with real sliding expiration in D1)
  if (pathname === '/api/auth/session' && (request.method === 'GET' || request.method === 'POST')) {
    const auth = await getSessionUser(db, request);
    if (!auth) {
      return jsonResponse(request, {ok: false, message: 'No active session.'}, 401, undefined, env);
    }
    if (isBlockedAccountStatus(auth.user.status)) {
      await revokeAllUserSessions(db, auth.user.id);
      return jsonResponse(
        request,
        {ok: false, status: auth.user.status, message: 'Account access restricted.'},
        403,
        {'Set-Cookie': clearSessionCookieHeader(request)},
        env,
      );
    }
    if (auth.user.status === 'pending') {
      return jsonResponse(
        request,
        {ok: false, status: 'pending', message: 'Your account is pending administrator approval.'},
        403,
        undefined,
        env,
      );
    }
    const pub = d1UserToPublic(auth.user);
    if (pub.isTrialExpired) {
      return jsonResponse(
        request,
        {
          ok: false,
          code: 'TRIAL_EXPIRED',
          trialExpired: true,
          trialExpiresAt: pub.trialEndDate,
          user: pub,
          message: 'Your subscription or trial has expired.',
        },
        403,
        undefined,
        env,
      );
    }

    const nowIso = new Date().toISOString();
    const renewedExpiresAt = new Date(Date.now() + THIRTY_DAYS_MS).toISOString();
    const updateRes = await db
      .prepare('UPDATE sessions SET expires_at = ?, last_used_at = ? WHERE token = ?')
      .bind(renewedExpiresAt, nowIso, auth.token)
      .run()
      .catch(() => ({success: false}));
    const effectiveExpiresAt = updateRes.success ? renewedExpiresAt : auth.expiresAt;

    return jsonResponse(
      request,
      {
        ok: true,
        token: auth.token,
        expiresAt: effectiveExpiresAt,
        user: pub,
      },
      200,
      {'Set-Cookie': buildSessionCookie(auth.token, request)},
      env,
    );
  }

  if (pathname === '/api/auth/logout' && request.method === 'POST') {
    const token = extractBearerOrCookieToken(request);
    if (token) {
      await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    }
    return jsonResponse(
      request,
      {ok: true, message: 'Signed out.'},
      200,
      {'Set-Cookie': clearSessionCookieHeader(request)},
      env,
    );
  }

  // Account recovery step 1: request one-time code (non-enumerating + rate limited)
  if (pathname === '/api/auth/recover-request' && request.method === 'POST') {
    const clientIp = getClientIpForRateLimit(request);
    const ipLimit = await checkD1RateLimit(
      db,
      `recover-req:ip:${clientIp}`,
      RECOVER_REQ_IP_MAX_ATTEMPTS,
      FIFTEEN_MIN_MS,
    );
    if (!ipLimit.allowed) {
      return jsonResponse(
        request,
        {ok: false, message: 'Too many recovery requests. Please wait and try again.'},
        429,
        {'Retry-After': String(ipLimit.retryAfterSec ?? 60)},
        env,
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      identifier?: string;
      email?: string;
      username?: string;
      note?: string;
    };
    const rawIdentifier = String(body.identifier || body.email || body.username || '').trim();
    const note = String(body.note || '').trim().slice(0, 240);
    if (!rawIdentifier) {
      return jsonResponse(
        request,
        {ok: false, message: 'Enter your username or email.'},
        400,
        undefined,
        env,
      );
    }

    await recordD1RateLimitFailure(
      db,
      `recover-req:ip:${clientIp}`,
      RECOVER_REQ_IP_MAX_ATTEMPTS,
      FIFTEEN_MIN_MS,
      FIFTEEN_MIN_MS,
    ).catch(() => {});

    const user = await findWorkerUserByIdentifier(db, rawIdentifier);
    if (user && user.status === 'approved') {
      const nowIso = new Date().toISOString();
      await db
        .prepare(
          `UPDATE users SET admin_reset_requested = 1, admin_reset_requested_at = ?,
           reset_request_note = ?, updated_at = ? WHERE id = ?`,
        )
        .bind(nowIso, note || 'Requested via Sign In page', nowIso, user.id)
        .run();
    }
    return jsonResponse(
      request,
      {
        ok: true,
        adminResetRequested: true,
        message:
          'If a matching active account exists, the recovery request has been recorded. Ask your administrator for a one-time recovery code, then enter it below.',
      },
      200,
      undefined,
      env,
    );
  }

  // Account recovery step 2: verify recovery code & set new password (revokes all old sessions)
  if (pathname === '/api/auth/recover-complete' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      identifier?: string;
      email?: string;
      recoveryCode?: string;
      newPassword?: string;
    };
    const rawIdentifier = String(body.identifier || body.email || '').trim();
    const identifier = rawIdentifier.toLowerCase();
    const recoveryCode = String(body.recoveryCode || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    const newPassword = String(body.newPassword || '');

    if (!identifier || recoveryCode.length < 6) {
      return jsonResponse(
        request,
        {ok: false, message: 'Enter your username/email and valid recovery code.'},
        400,
        undefined,
        env,
      );
    }
    if (newPassword.length < 4 || newPassword.length > 128) {
      return jsonResponse(
        request,
        {ok: false, message: 'New password must be between 4 and 128 characters.'},
        400,
        undefined,
        env,
      );
    }

    const rateKey = `recover-complete:id:${identifier}`;
    const limit = await checkD1RateLimit(db, rateKey, RECOVER_COMPLETE_ID_MAX_ATTEMPTS, FIFTEEN_MIN_MS);
    if (!limit.allowed) {
      return jsonResponse(
        request,
        {ok: false, message: 'Too many invalid recovery attempts. Please wait and try again.'},
        429,
        {'Retry-After': String(limit.retryAfterSec ?? 60)},
        env,
      );
    }

    const user = await findWorkerUserByIdentifier(db, rawIdentifier);
    const validCode =
      user &&
      !isBlockedAccountStatus(user.status) &&
      user.recovery_code_hash &&
      user.recovery_code_expires_at &&
      user.recovery_code_expires_at > new Date().toISOString() &&
      (await verifyPasswordWorker(recoveryCode, user.recovery_code_hash));

    if (!user || !validCode) {
      await recordD1RateLimitFailure(
        db,
        rateKey,
        RECOVER_COMPLETE_ID_MAX_ATTEMPTS,
        FIFTEEN_MIN_MS,
        FIFTEEN_MIN_MS,
      ).catch(() => {});
      return jsonResponse(
        request,
        {ok: false, message: 'Invalid or expired recovery code.'},
        401,
        undefined,
        env,
      );
    }

    const nowIso = new Date().toISOString();
    const newHash = await hashPasswordWorker(newPassword);
    await db
      .prepare(
        `UPDATE users SET
          password_hash = ?, admin_reset_requested = 0, admin_reset_requested_at = NULL,
          reset_request_note = NULL, recovery_code_hash = NULL, recovery_code_expires_at = NULL,
          last_login_at = ?, sign_in_count = sign_in_count + 1, updated_at = ?
         WHERE id = ?`,
      )
      .bind(newHash, nowIso, nowIso, user.id)
      .run();

    // Revoke all previous sessions after password reset
    await revokeAllUserSessions(db, user.id);
    await clearD1RateLimit(db, rateKey);
    await clearD1RateLimit(db, `login:id:${identifier}`);

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first<D1UserRow>();
    const token = generateTokenHex(32);
    const expiresAt = new Date(Date.now() + THIRTY_DAYS_MS).toISOString();
    await db
      .prepare(
        'INSERT INTO sessions (token, user_id, expires_at, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(token, user.id, expiresAt, nowIso, nowIso)
      .run();

    return jsonResponse(
      request,
      {
        ok: true,
        token,
        expiresAt,
        user: updated ? d1UserToPublic(updated) : null,
      },
      200,
      {'Set-Cookie': buildSessionCookie(token, request)},
      env,
    );
  }

  // Paystack Mobile Money subscription activation for D1 user
  if (pathname === '/api/auth/subscription-activate' && request.method === 'POST') {
    const auth = await getSessionUser(db, request);
    const body = (await request.json().catch(() => ({}))) as {
      identifier?: string;
      password?: string;
      momoPaidNumber?: string;
      momoNetwork?: string;
      paystackReference?: string;
    };

    let targetUser: D1UserRow | null = auth?.user ?? null;
    if (!targetUser && body.identifier) {
      const cleanId = body.identifier.trim().toLowerCase();
      const rateKey = `sub-act:id:${cleanId}`;
      const limit = await checkD1RateLimit(db, rateKey, LOGIN_ID_MAX_ATTEMPTS, FIFTEEN_MIN_MS);
      if (!limit.allowed) {
        return jsonResponse(
          request,
          {ok: false, message: 'Too many attempts. Please wait and try again.'},
          429,
          {'Retry-After': String(limit.retryAfterSec ?? 60)},
          env,
        );
      }
      const candidate = await findWorkerUserByIdentifier(db, body.identifier);
      if (candidate && body.password && (await verifyPasswordWorker(body.password, candidate.password_hash))) {
        await clearD1RateLimit(db, rateKey);
        targetUser = candidate;
      } else {
        await recordD1RateLimitFailure(
          db,
          rateKey,
          LOGIN_ID_MAX_ATTEMPTS,
          FIFTEEN_MIN_MS,
          FIFTEEN_MIN_MS,
        ).catch(() => {});
      }
    }

    if (!targetUser || isBlockedAccountStatus(targetUser.status)) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401, undefined, env);
    }

    const ref = String(body.paystackReference || '').trim();
    if (ref.length < 3) {
      return jsonResponse(
        request,
        {ok: false, message: 'Please enter a valid Paystack reference.'},
        400,
        undefined,
        env,
      );
    }

    const payCheck = await verifyPaystackReference(ref, env);
    if (!payCheck.verified) {
      return jsonResponse(
        request,
        {ok: false, message: payCheck.message || 'Payment verification failed.'},
        payCheck.reason === 'unconfigured' ? 503 : 402,
        undefined,
        env,
      );
    }

    const today = getTodayDateStr();
    const subEndDate = addDaysToDateStr(today, 30);
    const nowIso = new Date().toISOString();

    await db
      .prepare(
        `UPDATE users SET
          subscription_status = 'active',
          subscription_start_date = ?,
          subscription_end_date = ?,
          momo_payment_number = ?,
          momo_network = ?,
          paystack_reference = ?,
          updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        today,
        subEndDate,
        String(body.momoPaidNumber || '').trim() || null,
        String(body.momoNetwork || '').trim() || null,
        ref,
        nowIso,
        targetUser.id,
      )
      .run();

    const updated = await db
      .prepare('SELECT * FROM users WHERE id = ?')
      .bind(targetUser.id)
      .first<D1UserRow>();
    return jsonResponse(
      request,
      {
        ok: true,
        user: updated ? d1UserToPublic(updated) : null,
        message: `Payment received. Your subscription is active until ${subEndDate}`,
      },
      200,
      undefined,
      env,
    );
  }

  // Profile update
  if (pathname === '/api/auth/profile' && request.method === 'PATCH') {
    const auth = await getSessionUser(db, request);
    if (!auth) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401, undefined, env);
    }
    if (isBlockedAccountStatus(auth.user.status)) {
      return jsonResponse(request, {ok: false, message: 'Account access restricted.'}, 403, undefined, env);
    }
    const body = (await request.json().catch(() => ({}))) as {
      fullName?: string;
      email?: string;
      storeBranch?: string;
    };
    const nextName = String(body.fullName || auth.user.full_name).trim().slice(0, 80);
    const nextEmail = body.email ? body.email.trim().toLowerCase() : auth.user.email;
    const nextBranch = body.storeBranch ? body.storeBranch.trim().slice(0, 80) : auth.user.store_branch;
    const nowIso = new Date().toISOString();

    if (nextName.length < 2) {
      return jsonResponse(request, {ok: false, message: 'Full name must be at least 2 characters.'}, 400, undefined, env);
    }
    if (!validateEmailFormat(nextEmail)) {
      return jsonResponse(request, {ok: false, message: 'Please enter a valid email address.'}, 400, undefined, env);
    }

    if (nextEmail !== auth.user.email.toLowerCase()) {
      const clash = await db
        .prepare('SELECT id FROM users WHERE lower(email) = ? AND id != ? LIMIT 1')
        .bind(nextEmail, auth.user.id)
        .first<{id: string}>();
      if (clash) {
        return jsonResponse(
          request,
          {ok: false, message: 'That email address is already in use by another account.'},
          409,
          undefined,
          env,
        );
      }
    }

    try {
      await db
        .prepare('UPDATE users SET full_name = ?, email = ?, store_branch = ?, updated_at = ? WHERE id = ?')
        .bind(nextName, nextEmail, nextBranch, nowIso, auth.user.id)
        .run();
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return jsonResponse(
          request,
          {ok: false, message: 'That email address is already in use by another account.'},
          409,
          undefined,
          env,
        );
      }
      return jsonResponse(request, {ok: false, message: 'Could not update profile.'}, 500, undefined, env);
    }

    const updated = await db
      .prepare('SELECT * FROM users WHERE id = ?')
      .bind(auth.user.id)
      .first<D1UserRow>();
    return jsonResponse(request, {ok: true, user: updated ? d1UserToPublic(updated) : null}, 200, undefined, env);
  }

  // Change password (revokes all other sessions for this user)
  if (pathname === '/api/auth/change-password' && request.method === 'POST') {
    const auth = await getSessionUser(db, request);
    if (!auth) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401, undefined, env);
    }
    const body = (await request.json().catch(() => ({}))) as {
      currentPassword?: string;
      newPassword?: string;
    };
    const currentPw = String(body.currentPassword || '');
    const newPw = String(body.newPassword || '');
    if (!(await verifyPasswordWorker(currentPw, auth.user.password_hash))) {
      return jsonResponse(request, {ok: false, message: 'Current password is incorrect.'}, 401, undefined, env);
    }
    if (newPw.length < 4 || newPw.length > 128) {
      return jsonResponse(request, {ok: false, message: 'New password must be 4-128 characters.'}, 400, undefined, env);
    }

    const nowIso = new Date().toISOString();
    const newHash = await hashPasswordWorker(newPw);
    await db
      .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .bind(newHash, nowIso, auth.user.id)
      .run();
    await revokeAllUserSessions(db, auth.user.id, auth.token);

    const updated = await db
      .prepare('SELECT * FROM users WHERE id = ?')
      .bind(auth.user.id)
      .first<D1UserRow>();
    return jsonResponse(
      request,
      {
        ok: true,
        token: auth.token,
        user: updated ? d1UserToPublic(updated) : null,
      },
      200,
      undefined,
      env,
    );
  }

  // Admin: list users & issue recovery code
  if (pathname === '/api/admin/users' && request.method === 'GET') {
    const auth = await getSessionUser(db, request);
    if (!auth) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401, undefined, env);
    }
    if (auth.user.role !== 'admin') {
      return jsonResponse(request, {ok: false, message: 'Administrator access required.'}, 403, undefined, env);
    }
    const {results} = await db
      .prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT 500')
      .all<D1UserRow>();
    return jsonResponse(
      request,
      {
        ok: true,
        users: (results || []).map(d1UserToPublic),
      },
      200,
      undefined,
      env,
    );
  }

  const issueCodeMatch = /^\/api\/admin\/users\/([^/]+)\/issue-recovery-code$/.exec(pathname);
  if (issueCodeMatch && request.method === 'POST') {
    const auth = await getSessionUser(db, request);
    if (!auth) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401, undefined, env);
    }
    if (auth.user.role !== 'admin') {
      return jsonResponse(request, {ok: false, message: 'Administrator access required.'}, 403, undefined, env);
    }
    const targetId = decodeURIComponent(issueCodeMatch[1]!);
    const target = await db.prepare('SELECT id FROM users WHERE id = ?').bind(targetId).first<{id: string}>();
    if (!target) {
      return jsonResponse(request, {ok: false, message: 'User not found.'}, 404, undefined, env);
    }
    const code = generateRecoveryCode(8);
    const codeHash = await hashPasswordWorker(code);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const res = await db
      .prepare(
        `UPDATE users SET recovery_code_hash = ?, recovery_code_expires_at = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(codeHash, expiresAt, new Date().toISOString(), targetId)
      .run();
    if (!res.success) {
      return jsonResponse(request, {ok: false, message: 'Failed to save recovery code.'}, 500, undefined, env);
    }
    return jsonResponse(request, {ok: true, recoveryCode: code, expiresAt}, 200, undefined, env);
  }

  // Stock Receipts backed by D1 scans table
  if (pathname === '/api/stock-receipts') {
    if (request.method === 'GET') {
      const {results} = await db
        .prepare('SELECT * FROM scans ORDER BY created_at DESC LIMIT 500')
        .all<{
          id: string;
          barcode: string;
          item_code: string | null;
          product_name: string;
          store: string;
          department: string | null;
          cartons: number;
          quantity: number;
          expiry_date: string;
          receipt_date: string;
          entry_date: string;
          username: string | null;
          created_at: string;
        }>();
      const receipts = (results || []).map((r) => ({
        id: r.id,
        itemCode: r.item_code || r.barcode,
        itemName: r.product_name,
        barcode: r.barcode,
        department: r.department || 'GENERAL',
        cartons: r.cartons || r.quantity || 1,
        quantity: r.quantity || 1,
        receivedDate: r.receipt_date || r.entry_date,
        expiryDate: r.expiry_date || '',
        storeBranch: r.store || 'Demaadi',
        receivedBy: r.username || 'staff',
        receivedByName: r.username || 'Staff',
        status: 'saved' as const,
        createdAt: r.created_at,
        updatedAt: r.created_at,
      }));
      return jsonResponse(request, {
        ok: true,
        receipts,
        branches: ['Demaadi', ...DEFAULT_STORE_BRANCHES],
        departments: [],
        activities: [],
      });
    }
    if (request.method === 'POST') {
      const cloned = new Request(new URL('/api/scans', request.url).toString(), request);
      return handleScansRequest(cloned, env);
    }
  }

  // Catalog lookup: Demaadi live catalog first, then D1 products & prices fallback
  if (pathname === '/api/catalog/lookup' && request.method === 'GET') {
    const url = new URL(request.url);
    const code = (url.searchParams.get('code') || '').trim().toUpperCase();
    const checkedAt = new Date().toISOString();
    if (!code) {
      return jsonResponse(
        request,
        {
          status: 'upstream_error',
          queryCode: code,
          sourceUrl: 'Company Live Catalog',
          message: 'Enter a valid item code or barcode.',
          checkedAt,
        },
        400,
      );
    }

    const liveResult = await queryUpstreamCatalogWorker(code, env);
    if (liveResult.status === 'found' && liveResult.item) {
      return jsonResponse(request, {
        status: 'found',
        queryCode: code,
        sourceUrl: 'Company Live Catalog',
        upstreamStatus: liveResult.upstreamStatus,
        dataSource: 'live',
        checkedAt,
        item: liveResult.item,
      });
    }

    const d1Candidates = [code];
    const strippedCode = code.replace(/^0+/, '');
    if (strippedCode && !d1Candidates.includes(strippedCode)) {
      d1Candidates.push(strippedCode);
    }
    if (/^\d{12}$/.test(code)) {
      d1Candidates.push(`0${code}`);
    } else if (/^0\d{12}$/.test(code)) {
      d1Candidates.push(code.slice(1));
    }

    let row: Record<string, unknown> | null = null;
    for (const candidate of d1Candidates) {
      row = await db
        .prepare(
          `SELECT p.item_code, p.barcode, p.barcodes_json, p.item_name, p.department, p.pack_size, p.type,
                  pr.selling_price, pr.promo_price, pr.promo_start_date, pr.promo_end_date, pr.wh_qty, pr.shop_qty, pr.sales_qty, pr.grn_date, pr.pen_po
           FROM products p
           LEFT JOIN prices pr ON upper(pr.item_code) = upper(p.item_code)
           WHERE upper(p.item_code) = ? OR upper(p.barcode) = ? OR p.barcodes_json LIKE ?
           LIMIT 1`,
        )
        .bind(candidate, candidate, `%${candidate}%`)
        .first<Record<string, unknown>>();
      if (row) break;
    }

    if (row) {
      const dbItemCode = String(row.item_code || code);
      if (dbItemCode.toUpperCase() !== code && liveResult.status === 'not_found') {
        const retryLive = await queryUpstreamCatalogWorker(dbItemCode, env);
        if (retryLive.status === 'found' && retryLive.item) {
          const enriched = {
            ...retryLive.item,
            barcode: retryLive.item.barcode || code,
            barcodes: Array.from(new Set([...(retryLive.item.barcodes || []), code])),
          };
          return jsonResponse(request, {
            status: 'found',
            queryCode: code,
            sourceUrl: 'Company Live Catalog',
            upstreamStatus: retryLive.upstreamStatus,
            dataSource: 'live',
            checkedAt,
            item: enriched,
          });
        }
      }

      return jsonResponse(request, {
        status: 'found',
        queryCode: code,
        sourceUrl: 'Demaadi D1 Catalog',
        dataSource: 'database',
        upstreamStatus: liveResult.upstreamStatus,
        checkedAt,
        message:
          liveResult.status === 'upstream_error'
            ? 'Live catalog unavailable — served from local database.'
            : 'Served from local database.',
        item: {
          itemCode: dbItemCode,
          itemName: String(row.item_name || ''),
          barcode: row.barcode ? String(row.barcode) : undefined,
          barcodes: (() => {
            const set = new Set<string>();
            if (row.barcode) set.add(String(row.barcode).trim().toUpperCase());
            if (row.barcodes_json) {
              try {
                const parsed = JSON.parse(String(row.barcodes_json));
                if (Array.isArray(parsed)) {
                  for (const b of parsed) {
                    if (typeof b === 'string' && b.trim()) set.add(b.trim().toUpperCase());
                  }
                }
              } catch {
                // ignore malformed JSON
              }
            }
            return set.size > 0 ? Array.from(set) : undefined;
          })(),
          sellingPrice: String(row.selling_price || ''),
          promoPrice: String(row.promo_price || ''),
          promoStartDate: row.promo_start_date ? String(row.promo_start_date) : undefined,
          promoEndDate: row.promo_end_date ? String(row.promo_end_date) : undefined,
          department: String(row.department || ''),
          packSize: String(row.pack_size || ''),
          type: String(row.type || ''),
          grnDate: String(row.grn_date || ''),
          penPo: String(row.pen_po || '0'),
          wh: String(row.wh_qty || '0'),
          shop: String(row.shop_qty || '0'),
          sales: String(row.sales_qty || '0'),
          origin: 'live',
        },
      });
    }

    return jsonResponse(request, {
      status: liveResult.status === 'upstream_error' ? 'upstream_error' : 'not_found',
      queryCode: code,
      sourceUrl: 'Company Live Catalog',
      upstreamStatus: liveResult.upstreamStatus,
      checkedAt,
      message:
        liveResult.status === 'upstream_error'
          ? 'Live catalog unavailable right now and item was not found in the local database.'
          : liveResult.message || 'Item not found in live or local database.',
    });
  }

  // Batch lookup against Demaadi Live Catalog for daily price & promo comparison
  if (pathname === '/api/catalog/sync-batch' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {codes?: unknown};
    const rawCodes = Array.isArray(body?.codes) ? body.codes : [];
    const validCodes = Array.from(
      new Set(
        rawCodes
          .filter((c): c is string => typeof c === 'string')
          .map((c) => c.trim().toUpperCase())
          .filter((c) => /^[A-Z0-9\-_./]{1,64}$/.test(c)),
      ),
    ).slice(0, 45);

    if (validCodes.length === 0) {
      return jsonResponse(
        request,
        {items: [], notFoundCodes: [], errorCodes: [], checkedAt: new Date().toISOString()},
        400,
      );
    }

    const items: CatalogItem[] = [];
    const notFoundCodes: string[] = [];
    const errorCodes: string[] = [];
    let cursor = 0;

    async function batchWorker() {
      while (cursor < validCodes.length) {
        const idx = cursor;
        cursor += 1;
        const code = validCodes[idx]!;
        const res = await queryUpstreamCatalogWorker(code, env);
        if (res.status === 'found' && res.item) {
          items.push(res.item);
        } else if (res.status === 'not_found') {
          notFoundCodes.push(code);
        } else {
          errorCodes.push(code);
        }
      }
    }

    await Promise.all(Array.from({length: Math.min(12, validCodes.length)}, () => batchWorker()));
    return jsonResponse(request, {
      items,
      notFoundCodes,
      errorCodes,
      checkedAt: new Date().toISOString(),
    });
  }

  // Price & Promo daily comparisons stored in D1
  if (pathname === '/api/catalog/price-comparisons') {
    if (request.method === 'GET') {
      const url = new URL(request.url);
      const reportDate = (url.searchParams.get('date') || '').trim();
      const {results} = reportDate
        ? await db
            .prepare(
              'SELECT * FROM price_comparisons WHERE report_date = ? ORDER BY checked_at DESC LIMIT 2000',
            )
            .bind(reportDate)
            .all<Record<string, unknown>>()
        : await db
            .prepare('SELECT * FROM price_comparisons ORDER BY report_date DESC, checked_at DESC LIMIT 2000')
            .all<Record<string, unknown>>();
      const records: PriceComparisonRecord[] = (results || []).map((r) => {
        let cats: PriceComparisonRecord['categories'] = [];
        try {
          const parsed = JSON.parse(String(r.categories_json || '[]'));
          if (Array.isArray(parsed)) cats = parsed;
        } catch {
          // ignore
        }
        return {
          id: String(r.id),
          reportDate: String(r.report_date),
          itemCode: String(r.item_code),
          barcode: r.barcode ? String(r.barcode) : undefined,
          itemName: String(r.item_name),
          department: String(r.department || ''),
          dbSellingPrice: Number(r.db_selling_price || 0),
          dbPromoPrice: Number(r.db_promo_price || 0),
          liveSellingPrice: Number(r.live_selling_price || 0),
          livePromoPrice: Number(r.live_promo_price || 0),
          priceDiff: Number(r.price_diff || 0),
          priceDiffPct: r.price_diff_pct === null || r.price_diff_pct === undefined ? null : Number(r.price_diff_pct),
          promoDiff: Number(r.promo_diff || 0),
          promoDiffPct: r.promo_diff_pct === null || r.promo_diff_pct === undefined ? null : Number(r.promo_diff_pct),
          hasPriceChange: Boolean(r.has_price_change),
          hasPromoChange: Boolean(r.has_promo_change),
          isNewPromo: Boolean(r.is_new_promo),
          isEndedPromo: Boolean(r.is_ended_promo),
          categories: cats,
          checkedAt: String(r.checked_at),
        };
      });
      return jsonResponse(request, {ok: true, records});
    }

    if (request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {records?: PriceComparisonRecord[]};
      const incoming = Array.isArray(body?.records) ? body.records.slice(0, 200) : [];
      if (incoming.length > 0) {
        const stmts = incoming.map((r) =>
          db
            .prepare(
              `INSERT INTO price_comparisons (
                id, report_date, item_code, barcode, item_name, department,
                db_selling_price, db_promo_price, live_selling_price, live_promo_price,
                price_diff, price_diff_pct, promo_diff, promo_diff_pct,
                has_price_change, has_promo_change, is_new_promo, is_ended_promo,
                categories_json, checked_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                barcode = excluded.barcode,
                item_name = excluded.item_name,
                department = excluded.department,
                live_selling_price = excluded.live_selling_price,
                live_promo_price = excluded.live_promo_price,
                price_diff = excluded.price_diff,
                price_diff_pct = excluded.price_diff_pct,
                promo_diff = excluded.promo_diff,
                promo_diff_pct = excluded.promo_diff_pct,
                has_price_change = excluded.has_price_change,
                has_promo_change = excluded.has_promo_change,
                is_new_promo = excluded.is_new_promo,
                is_ended_promo = excluded.is_ended_promo,
                categories_json = excluded.categories_json,
                checked_at = excluded.checked_at`,
            )
            .bind(
              r.id,
              r.reportDate,
              r.itemCode,
              r.barcode || '',
              r.itemName,
              r.department || '',
              r.dbSellingPrice,
              r.dbPromoPrice,
              r.liveSellingPrice,
              r.livePromoPrice,
              r.priceDiff,
              r.priceDiffPct ?? null,
              r.promoDiff,
              r.promoDiffPct ?? null,
              r.hasPriceChange ? 1 : 0,
              r.hasPromoChange ? 1 : 0,
              r.isNewPromo ? 1 : 0,
              r.isEndedPromo ? 1 : 0,
              JSON.stringify(r.categories || []),
              r.checkedAt,
            ),
        );
        await db.batch(stmts);
      }
      return jsonResponse(request, {ok: true, saved: incoming.length});
    }
  }

  // Daily Price History (D1)
  if (pathname === '/api/catalog/price-history') {
    if (request.method === 'GET') {
      const url = new URL(request.url);
      const dateFilter = (url.searchParams.get('date') || '').trim();
      const {results} = dateFilter
        ? await db
            .prepare(
              'SELECT * FROM price_history WHERE date_recorded = ? ORDER BY detected_at DESC LIMIT 3000',
            )
            .bind(dateFilter)
            .all<Record<string, unknown>>()
        : await db
            .prepare('SELECT * FROM price_history ORDER BY date_recorded DESC, detected_at DESC LIMIT 3000')
            .all<Record<string, unknown>>();
      const records: PriceHistoryRecord[] = (results || []).map((r) => ({
        id: String(r.id),
        itemCode: String(r.item_code),
        barcode: r.barcode ? String(r.barcode) : undefined,
        itemName: String(r.item_name),
        department: String(r.department || ''),
        previousPrice: Number(r.previous_price || 0),
        newPrice: Number(r.new_price || 0),
        priceDiff: Number(r.price_diff || 0),
        priceDiffPct: r.price_diff_pct === null || r.price_diff_pct === undefined ? null : Number(r.price_diff_pct),
        changeType: Number(r.price_diff || 0) >= 0 ? 'increase' : 'reduction',
        dateRecorded: String(r.date_recorded),
        detectedAt: String(r.detected_at),
      }));
      return jsonResponse(request, {ok: true, records});
    }
    if (request.method === 'POST') {
      const auth = await getSessionUser(db, request);
      if (!auth) {
        return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401);
      }
      const body = (await request.json().catch(() => ({}))) as {records?: PriceHistoryRecord[]};
      const incoming = Array.isArray(body?.records) ? body.records.slice(0, 300) : [];
      if (incoming.length > 0) {
        const stmts = incoming
          .filter((r) => r?.itemCode && r?.dateRecorded)
          .map((r) =>
            db
              .prepare(
                `INSERT INTO price_history (
                  id, item_code, barcode, item_name, department,
                  previous_price, new_price, price_diff, price_diff_pct, change_type,
                  date_recorded, detected_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  new_price = excluded.new_price,
                  price_diff = excluded.price_diff,
                  price_diff_pct = excluded.price_diff_pct,
                  change_type = excluded.change_type,
                  detected_at = excluded.detected_at`,
              )
              .bind(
                r.id || `${r.dateRecorded}::${r.itemCode}`,
                r.itemCode.toUpperCase(),
                r.barcode || '',
                r.itemName,
                r.department || '',
                r.previousPrice,
                r.newPrice,
                r.priceDiff,
                r.priceDiffPct ?? null,
                r.changeType,
                r.dateRecorded,
                r.detectedAt,
              ),
          );
        if (stmts.length > 0) await db.batch(stmts);
      }
      return jsonResponse(request, {ok: true, saved: incoming.length});
    }
  }

  // Daily Promo History (D1)
  if (pathname === '/api/catalog/promo-history') {
    if (request.method === 'GET') {
      const url = new URL(request.url);
      const dateFilter = (url.searchParams.get('date') || '').trim();
      const {results} = dateFilter
        ? await db
            .prepare(
              'SELECT * FROM promo_history WHERE date_recorded = ? ORDER BY detected_at DESC LIMIT 3000',
            )
            .bind(dateFilter)
            .all<Record<string, unknown>>()
        : await db
            .prepare('SELECT * FROM promo_history ORDER BY date_recorded DESC, detected_at DESC LIMIT 3000')
            .all<Record<string, unknown>>();
      const records: PromoHistoryRecord[] = (results || []).map((r) => ({
        id: String(r.id),
        itemCode: String(r.item_code),
        barcode: r.barcode ? String(r.barcode) : undefined,
        itemName: String(r.item_name),
        department: String(r.department || ''),
        normalPrice: Number(r.normal_price || 0),
        promoPrice: Number(r.promo_price || 0),
        promoStartDate: String(r.promo_start_date || ''),
        promoEndDate: String(r.promo_end_date || ''),
        dateRecorded: String(r.date_recorded),
        promoStatus:
          r.promo_status === 'Upcoming' || r.promo_status === 'Ended' ? r.promo_status : 'Active',
        changeReason:
          (r.change_reason as PromoHistoryRecord['changeReason']) || 'new_promo',
        endedDate: r.ended_date ? String(r.ended_date) : undefined,
        detectedAt: String(r.detected_at),
      }));
      return jsonResponse(request, {ok: true, records});
    }
    if (request.method === 'POST') {
      const auth = await getSessionUser(db, request);
      if (!auth) {
        return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401);
      }
      const body = (await request.json().catch(() => ({}))) as {records?: PromoHistoryRecord[]};
      const incoming = Array.isArray(body?.records) ? body.records.slice(0, 300) : [];
      if (incoming.length > 0) {
        const stmts = incoming
          .filter((r) => r?.itemCode && r?.dateRecorded)
          .map((r) =>
            db
              .prepare(
                `INSERT INTO promo_history (
                  id, item_code, barcode, item_name, department,
                  normal_price, promo_price, promo_start_date, promo_end_date,
                  date_recorded, promo_status, change_reason, ended_date, detected_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  normal_price = excluded.normal_price,
                  promo_price = excluded.promo_price,
                  promo_start_date = excluded.promo_start_date,
                  promo_end_date = excluded.promo_end_date,
                  promo_status = excluded.promo_status,
                  change_reason = excluded.change_reason,
                  ended_date = excluded.ended_date,
                  detected_at = excluded.detected_at`,
              )
              .bind(
                r.id || `${r.dateRecorded}::${r.itemCode}`,
                r.itemCode.toUpperCase(),
                r.barcode || '',
                r.itemName,
                r.department || '',
                r.normalPrice,
                r.promoPrice,
                r.promoStartDate || '',
                r.promoEndDate || '',
                r.dateRecorded,
                r.promoStatus,
                r.changeReason,
                r.endedDate || '',
                r.detectedAt,
              ),
          );
        if (stmts.length > 0) await db.batch(stmts);
      }
      return jsonResponse(request, {ok: true, saved: incoming.length});
    }
  }

  // Sync-only automated history retention (D1)
  if (pathname === '/api/catalog/history-retention' && request.method === 'POST') {
    const auth = await getSessionUser(db, request);
    if (!auth) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401);
    }
    const body = (await request.json().catch(() => ({}))) as {
      syncCompleted?: unknown;
      referenceDate?: unknown;
    };
    if (body.syncCompleted !== true) {
      return jsonResponse(
        request,
        {ok: false, message: 'Retention cleanup only runs after a completed daily sync.'},
        400,
      );
    }
    const refDate =
      typeof body.referenceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.referenceDate.trim())
        ? body.referenceDate.trim()
        : getMonitorDateString();

    const [{results: priceRows}, {results: promoRows}] = await Promise.all([
      db.prepare('SELECT id, date_recorded FROM price_history').all<{id: string; date_recorded: string}>(),
      db.prepare('SELECT * FROM promo_history').all<Record<string, unknown>>(),
    ]);

    let removedPriceCount = 0;
    const priceDeletes = [];
    for (const row of priceRows || []) {
      if (!shouldRetainPriceHistoryRecord({dateRecorded: row.date_recorded}, refDate)) {
        priceDeletes.push(db.prepare('DELETE FROM price_history WHERE id = ?').bind(row.id));
        removedPriceCount += 1;
      }
    }
    if (priceDeletes.length > 0) await db.batch(priceDeletes);

    let removedPromoCount = 0;
    const promoMutations = [];
    for (const r of promoRows || []) {
      const rec: PromoHistoryRecord = {
        id: String(r.id),
        itemCode: String(r.item_code),
        itemName: String(r.item_name),
        department: String(r.department || ''),
        normalPrice: Number(r.normal_price || 0),
        promoPrice: Number(r.promo_price || 0),
        promoStartDate: String(r.promo_start_date || ''),
        promoEndDate: String(r.promo_end_date || ''),
        dateRecorded: String(r.date_recorded),
        promoStatus:
          r.promo_status === 'Upcoming' || r.promo_status === 'Ended' ? r.promo_status : 'Active',
        changeReason: (r.change_reason as PromoHistoryRecord['changeReason']) || 'new_promo',
        endedDate: r.ended_date ? String(r.ended_date) : undefined,
        detectedAt: String(r.detected_at),
      };
      const verdict = evaluatePromoHistoryRetention(rec, refDate);
      if (!verdict.retain) {
        promoMutations.push(db.prepare('DELETE FROM promo_history WHERE id = ?').bind(rec.id));
        removedPromoCount += 1;
      } else if (verdict.updatedRecord) {
        promoMutations.push(
          db
            .prepare('UPDATE promo_history SET promo_status = ?, ended_date = ? WHERE id = ?')
            .bind(verdict.updatedRecord.promoStatus, verdict.updatedRecord.endedDate || '', rec.id),
        );
      }
    }
    if (promoMutations.length > 0) await db.batch(promoMutations);

    return jsonResponse(request, {ok: true, removedPriceCount, removedPromoCount});
  }

  // Daily Midnight Sync Status & Manual Trigger (Cloudflare Worker + D1)
  if (pathname === '/api/catalog/daily-sync/status' && request.method === 'GET') {
    try {
      const status = await buildWorkerDailySyncStatusResponse(db);
      return jsonResponse(request, status, 200, undefined, env);
    } catch (err) {
      return jsonResponse(
        request,
        {
          ok: false,
          message: err instanceof Error ? err.message : 'Unable to load daily sync status.',
        },
        500,
        undefined,
        env,
      );
    }
  }

  if (pathname === '/api/catalog/daily-sync/run' && request.method === 'POST') {
    try {
      const auth = await getSessionUser(db, request);
      if (!auth) {
        return jsonResponse(
          request,
          {ok: false, message: 'Authentication required.'},
          401,
          undefined,
          env,
        );
      }
      if (isBlockedAccountStatus(auth.user.status)) {
        return jsonResponse(
          request,
          {ok: false, status: auth.user.status, message: 'Account access restricted.'},
          403,
          undefined,
          env,
        );
      }
      if (auth.user.status === 'pending') {
        return jsonResponse(
          request,
          {ok: false, status: auth.user.status, message: 'Your account is pending approval.'},
          403,
          undefined,
          env,
        );
      }

      const body = (await request.json().catch(() => ({}))) as {
        force?: unknown;
        async?: unknown;
        supportsChunked?: unknown;
        chunkMode?: 'init' | 'chunk' | 'finalize';
        syncRef?: string;
        offset?: number;
        limit?: number;
        totals?: {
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
          totalCount?: number;
          abortedDueToUpstream?: boolean;
          attentionItems?: SyncAttentionItem[];
        };
      };
      const force = body.force !== false;
      const runAsync = body.async === true;
      const triggerSource: 'scheduled' | 'manual' = force ? 'manual' : 'scheduled';
      const triggeredBy = force
        ? auth.user.username || auth.user.email || 'manual-user'
        : 'auto-00:00-gmt';
      const requestOrigin = new URL(request.url).origin;

      // Chunked parallel sync path for Cloudflare Workers (keeps every request under the 50-subrequest limit
      // while letting the frontend run 3 chunks in parallel across all 12,149+ catalog items).
      if (body.chunkMode === 'init' || (body.supportsChunked === true && !body.chunkMode)) {
        const today = getMonitorDateString();
        const existingMeta = await readWorkerDailySyncMeta(db);
        const {codes} = await loadWorkerCatalogCodesOrdered(db, env, requestOrigin);
        const syncRef = `SYNC-${today.replace(/-/g, '')}-${Date.now().toString(36).toUpperCase()}`;
        const startedAt = new Date().toISOString();
        const initProgress: DailySyncProgress = {
          phase: 'scanning',
          syncRef,
          totalCount: codes.length,
          processedCount: 0,
          percent: codes.length === 0 ? 100 : 0,
          startedAt,
          priceChangeCount: 0,
          promoChangeCount: 0,
          newPromoCount: 0,
          promoUpdatedCount: 0,
          endedPromoCount: 0,
          updatedProductsCount: 0,
          attentionCount: 0,
          failedCount: 0,
        };
        await writeWorkerDailySyncMeta(db, {
          ...existingMeta,
          syncRef,
          lastTriggerSource: triggerSource,
          lastTriggerBy: null,
          running: true,
          runningStartedAt: startedAt,
          resumeOffset: 0,
          totalCount: codes.length,
          progress: initProgress,
        }).catch(() => {});
        const snapshot = await buildWorkerDailySyncStatusResponse(db, {
          running: true,
          progress: initProgress,
        });
        return jsonResponse(
          request,
          {
            ...snapshot,
            mode: 'worker_chunked',
            syncRef,
            ref: syncRef,
            totalCount: codes.length,
            chunkSize: DAILY_SYNC_CHUNK_SIZE,
            parallelChunks: DAILY_SYNC_PARALLEL_CHUNKS,
            resumeOffset: 0,
            hasMore: codes.length > 0,
          },
          200,
          undefined,
          env,
        );
      }

      if (body.chunkMode === 'chunk') {
        const syncRef =
          (typeof body.syncRef === 'string' && body.syncRef.trim()) ||
          `SYNC-${getMonitorDateString().replace(/-/g, '')}-${Date.now().toString(36).toUpperCase()}`;
        const result = await runWorkerDailySyncChunk(db, env, {
          syncRef,
          offset: Number(body.offset || 0),
          limit: Number(body.limit || DAILY_SYNC_CHUNK_SIZE),
          requestOrigin,
        });
        return jsonResponse(request, result, 200, undefined, env);
      }

      if (body.chunkMode === 'finalize') {
        const today = getMonitorDateString();
        const existingMeta = await readWorkerDailySyncMeta(db);
        const t = body.totals || {};
        const syncRef =
          (typeof body.syncRef === 'string' && body.syncRef.trim()) ||
          existingMeta.syncRef ||
          `SYNC-${today.replace(/-/g, '')}-${Date.now().toString(36).toUpperCase()}`;
        const checkedCount = Number(t.checkedCount || 0);
        const reachableCount = Number(t.reachableCount || 0);
        const priceChangeCount = Number(t.priceChangeCount || 0);
        const promoChangeCount = Number(t.promoChangeCount || 0);
        const newPromoCount = Number(t.newPromoCount || 0);
        const promoUpdatedCount = Number(t.promoUpdatedCount || 0);
        const endedPromoCount = Number(t.endedPromoCount || 0);
        const updatedProductsCount = Number(t.updatedProductsCount || 0);
        const attentionCount = Number(t.attentionCount || 0);
        const failedCount = Number(t.failedCount || 0);
        const totalCount = Number(t.totalCount || existingMeta.totalCount || checkedCount);
        const abortedDueToUpstream = Boolean(t.abortedDueToUpstream);
        const attentionItems = Array.isArray(t.attentionItems) ? t.attentionItems.slice(0, 25) : [];
        const syncCompleted = !abortedDueToUpstream && (reachableCount > 0 || totalCount === 0);

        if (syncCompleted) {
          const {results: promoRows} = await db
            .prepare('SELECT * FROM promo_history ORDER BY detected_at DESC LIMIT 5000')
            .all<Record<string, unknown>>();
          if (promoRows && promoRows.length > 0) {
            const statusUpdates: D1PreparedStatement[] = [];
            for (const r of promoRows) {
              const rec: PromoHistoryRecord = {
                id: String(r.id),
                itemCode: String(r.item_code),
                itemName: String(r.item_name),
                department: String(r.department || ''),
                normalPrice: Number(r.normal_price || 0),
                promoPrice: Number(r.promo_price || 0),
                promoStartDate: String(r.promo_start_date || ''),
                promoEndDate: String(r.promo_end_date || ''),
                dateRecorded: String(r.date_recorded),
                promoStatus:
                  r.promo_status === 'Upcoming' || r.promo_status === 'Ended'
                    ? r.promo_status
                    : 'Active',
                changeReason:
                  (r.change_reason as PromoHistoryRecord['changeReason']) || 'new_promo',
                endedDate: r.ended_date ? String(r.ended_date) : undefined,
                detectedAt: String(r.detected_at),
              };
              const verdict = evaluatePromoHistoryRetention(rec, today);
              if (verdict.updatedRecord) {
                statusUpdates.push(
                  db
                    .prepare('UPDATE promo_history SET promo_status = ?, ended_date = ? WHERE id = ?')
                    .bind(
                      verdict.updatedRecord.promoStatus,
                      verdict.updatedRecord.endedDate || '',
                      rec.id,
                    ),
                );
              }
            }
            for (let i = 0; i < statusUpdates.length; i += DAILY_SYNC_D1_BATCH_SIZE) {
              await db.batch(statusUpdates.slice(i, i + DAILY_SYNC_D1_BATCH_SIZE)).catch(() => {});
            }
          }
        }

        const firstErrorReason = attentionItems[0]?.reason?.trim() || '';
        const errorSuffix = firstErrorReason ? ` — ${firstErrorReason}` : '';
        const summary = syncCompleted
          ? `Sync ${syncRef} complete — scanned ${checkedCount.toLocaleString()} of ${totalCount.toLocaleString()} item(s), ${priceChangeCount} price change(s), ${promoChangeCount} promo price change(s), ${newPromoCount} new promo(s), ${promoUpdatedCount} promo(s) updated, ${endedPromoCount} promo(s) ended, ${updatedProductsCount} DB record(s) updated, ${attentionCount} attention, ${failedCount} failed.`
          : abortedDueToUpstream
            ? `Sync ${syncRef} stopped early after ${checkedCount.toLocaleString()} of ${totalCount.toLocaleString()} item(s) — live catalog portal unreachable${errorSuffix} (existing database preserved).`
            : `Sync ${syncRef} scanned ${checkedCount.toLocaleString()} of ${totalCount.toLocaleString()} item(s); live catalog portal was unreachable${errorSuffix} (existing database preserved).`;

        await writeWorkerDailySyncMeta(db, {
          syncRef,
          lastSyncDate: syncCompleted ? today : existingMeta.lastSyncDate,
          lastSyncAt: new Date().toISOString(),
          lastSyncSummary: summary,
          lastTriggerSource: triggerSource,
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
          running: false,
          runningStartedAt: null,
          resumeOffset: 0,
          totalCount,
          progress: null,
        });
        workerDailySyncRunning = false;
        workerDailySyncProgress = null;
        const finalStatus = await buildWorkerDailySyncStatusResponse(db, {
          running: false,
          progress: null,
        });
        return jsonResponse(request, finalStatus, 200, undefined, env);
      }

      if (runAsync && ctx?.waitUntil) {
        if (!workerDailySyncRunning) {
          const startedAt = new Date().toISOString();
          const pendingProgress: DailySyncProgress = {
            phase: 'loading',
            syncRef: `SYNC-${getMonitorDateString().replace(/-/g, '')}-PENDING`,
            totalCount: 0,
            processedCount: 0,
            percent: 0,
            startedAt,
            priceChangeCount: 0,
            promoChangeCount: 0,
            newPromoCount: 0,
            promoUpdatedCount: 0,
            endedPromoCount: 0,
            updatedProductsCount: 0,
            attentionCount: 0,
            failedCount: 0,
          };
          const task = runWorkerDailySync(db, env, {
            force,
            triggerSource,
            triggeredBy,
            requestOrigin,
          }).catch((err) => {
            console.error('[Demaadi Worker Sync] Async run failed:', err);
          });
          ctx.waitUntil(task);
          const snapshot = await buildWorkerDailySyncStatusResponse(db, {
            running: true,
            progress: workerDailySyncProgress ?? pendingProgress,
          });
          return jsonResponse(request, snapshot, 202, undefined, env);
        }
        const status = await buildWorkerDailySyncStatusResponse(db);
        return jsonResponse(request, status, 202, undefined, env);
      }

      const status = await runWorkerDailySync(db, env, {
        force,
        triggerSource,
        triggeredBy,
        requestOrigin,
      });
      return jsonResponse(request, status, 200, undefined, env);
    } catch (err) {
      return jsonResponse(
        request,
        {
          ok: false,
          message: err instanceof Error ? err.message : 'Daily sync failed.',
        },
        500,
        undefined,
        env,
      );
    }
  }

  // Application Version API
  if (pathname === '/api/app/version' && request.method === 'GET') {
    let manifestPayload: {
      ok: true;
      version: string;
      buildId?: string;
      releasedAt: string;
      whatsNew: string[];
      recommendedAction: string;
    } = {
      ok: true,
      version: CURRENT_APP_VERSION,
      releasedAt: '',
      whatsNew: [...DEFAULT_WHATS_NEW],
      recommendedAction: DEFAULT_UPGRADE_RECOMMENDATION,
    };
    if (env.ASSETS) {
      try {
        const versionUrl = new URL('/version.json', request.url);
        const assetRes = await env.ASSETS.fetch(new Request(versionUrl.toString(), {method: 'GET'}));
        if (assetRes.ok) {
          const parsed = (await assetRes.json()) as {
            version?: string;
            buildId?: string;
            releasedAt?: string;
            whatsNew?: string[];
            recommendedAction?: string;
          };
          manifestPayload = {
            ok: true,
            version: parsed.version || CURRENT_APP_VERSION,
            ...(typeof parsed.buildId === 'string' && parsed.buildId
              ? {buildId: parsed.buildId}
              : {}),
            releasedAt: parsed.releasedAt || '',
            whatsNew:
              Array.isArray(parsed.whatsNew) && parsed.whatsNew.length > 0
                ? parsed.whatsNew
                : [...DEFAULT_WHATS_NEW],
            recommendedAction: parsed.recommendedAction || DEFAULT_UPGRADE_RECOMMENDATION,
          };
        }
      } catch {
        // Fallback to compiled version metadata
      }
    }
    const resp = jsonResponse(request, manifestPayload);
    resp.headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
    resp.headers.set('Pragma', 'no-cache');
    return resp;
  }

  // Public Active Ads API
  if (pathname === '/api/ads/active' && request.method === 'GET') {
    const setting = await db
      .prepare("SELECT value FROM app_settings WHERE key = 'ads_enabled'")
      .first<{value: string}>();
    const adsEnabled = !setting || (setting.value !== 'false' && setting.value !== '0');
    if (!adsEnabled) {
      return jsonResponse(request, {ok: true, adsEnabled: false, ads: [], checkedAt: new Date().toISOString()});
    }
    const today = getMonitorDateString();
    const {results} = await db
      .prepare("SELECT * FROM app_ads WHERE status = 'Active' ORDER BY updated_at DESC")
      .all<Record<string, unknown>>();
    const ads: AdRecord[] = [];
    for (const r of results || []) {
      const startDate = String(r.start_date || '');
      const endDate = String(r.end_date || '');
      if (startDate && startDate > today) continue;
      if (endDate && endDate < today) continue;
      ads.push({
        id: String(r.id),
        name: String(r.name),
        code: String(r.code || ''),
        linkUrl: String(r.link_url || ''),
        status: 'Active',
        startDate,
        endDate,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
        updatedBy: r.updated_by ? String(r.updated_by) : undefined,
      });
    }
    return jsonResponse(request, {ok: true, adsEnabled: true, ads, checkedAt: new Date().toISOString()});
  }

  // Admin-only Ads Management APIs
  if (pathname === '/api/admin/ads' || pathname.startsWith('/api/admin/ads/')) {
    const auth = await getSessionUser(db, request);
    if (!auth || auth.user.role !== 'admin') {
      return jsonResponse(request, {ok: false, message: 'Administrator access required.'}, 403);
    }
    const sanitizeUrl = (raw: unknown): {valid: boolean; url: string} => {
      if (typeof raw !== 'string' || !raw.trim()) return {valid: true, url: ''};
      try {
        const parsed = new URL(raw.trim().slice(0, 600));
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return {valid: false, url: ''};
        return {valid: true, url: parsed.toString()};
      } catch {
        return {valid: false, url: ''};
      }
    };

    if (pathname === '/api/admin/ads/settings' && request.method === 'PUT') {
      const body = (await request.json().catch(() => ({}))) as {adsEnabled?: unknown};
      if (typeof body.adsEnabled !== 'boolean') {
        return jsonResponse(request, {ok: false, message: 'adsEnabled boolean is required.'}, 400);
      }
      await db
        .prepare(
          `INSERT INTO app_settings (key, value, updated_at) VALUES ('ads_enabled', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .bind(body.adsEnabled ? 'true' : 'false', new Date().toISOString())
        .run();
      return jsonResponse(request, {ok: true, adsEnabled: body.adsEnabled});
    }

    if (pathname === '/api/admin/ads' && request.method === 'GET') {
      const [setting, {results}] = await Promise.all([
        db.prepare("SELECT value FROM app_settings WHERE key = 'ads_enabled'").first<{value: string}>(),
        db.prepare('SELECT * FROM app_ads ORDER BY updated_at DESC').all<Record<string, unknown>>(),
      ]);
      const adsEnabled = !setting || (setting.value !== 'false' && setting.value !== '0');
      const ads: AdRecord[] = (results || []).map((r) => ({
        id: String(r.id),
        name: String(r.name),
        code: String(r.code || ''),
        linkUrl: String(r.link_url || ''),
        status: r.status === 'Inactive' ? 'Inactive' : 'Active',
        startDate: String(r.start_date || ''),
        endDate: String(r.end_date || ''),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
        updatedBy: r.updated_by ? String(r.updated_by) : undefined,
      }));
      return jsonResponse(request, {ok: true, adsEnabled, ads});
    }

    if (pathname === '/api/admin/ads' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
      const linkCheck = sanitizeUrl(body.linkUrl);
      if (!name) return jsonResponse(request, {ok: false, message: 'Advertisement Name is required.'}, 400);
      if (!linkCheck.valid) return jsonResponse(request, {ok: false, message: 'Invalid URL protocol.'}, 400);
      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      const status = body.status === 'Inactive' ? 'Inactive' : 'Active';
      const code = typeof body.code === 'string' ? body.code.trim().slice(0, 24000) : '';
      const startDate = typeof body.startDate === 'string' ? body.startDate.trim().slice(0, 10) : '';
      const endDate = typeof body.endDate === 'string' ? body.endDate.trim().slice(0, 10) : '';
      await db
        .prepare(
          `INSERT INTO app_ads (id, name, code, link_url, status, start_date, end_date, created_at, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, name, code, linkCheck.url, status, startDate, endDate, nowIso, nowIso, auth.user.username)
        .run();
      const ad: AdRecord = {
        id,
        name,
        code,
        linkUrl: linkCheck.url,
        status,
        startDate,
        endDate,
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: auth.user.username,
      };
      return jsonResponse(request, {ok: true, ad}, 201);
    }

    const adMatch = /^\/api\/admin\/ads\/([^/]+)$/.exec(pathname);
    if (adMatch) {
      const adId = decodeURIComponent(adMatch[1]!);
      if (request.method === 'DELETE') {
        await db.prepare('DELETE FROM app_ads WHERE id = ?').bind(adId).run();
        return jsonResponse(request, {ok: true});
      }
      if (request.method === 'PUT' || request.method === 'PATCH') {
        const existing = await db.prepare('SELECT * FROM app_ads WHERE id = ?').bind(adId).first<Record<string, unknown>>();
        if (!existing) return jsonResponse(request, {ok: false, message: 'Advertisement not found.'}, 404);
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : String(existing.name);
        const linkCheck = sanitizeUrl(body.linkUrl ?? existing.link_url);
        if (!name) return jsonResponse(request, {ok: false, message: 'Advertisement Name is required.'}, 400);
        if (!linkCheck.valid) return jsonResponse(request, {ok: false, message: 'Invalid URL protocol.'}, 400);
        const status = body.status === 'Inactive' ? 'Inactive' : body.status === 'Active' ? 'Active' : existing.status === 'Inactive' ? 'Inactive' : 'Active';
        const code = typeof body.code === 'string' ? body.code.trim().slice(0, 24000) : String(existing.code || '');
        const startDate = typeof body.startDate === 'string' ? body.startDate.trim().slice(0, 10) : String(existing.start_date || '');
        const endDate = typeof body.endDate === 'string' ? body.endDate.trim().slice(0, 10) : String(existing.end_date || '');
        const nowIso = new Date().toISOString();
        await db
          .prepare(
            `UPDATE app_ads SET name = ?, code = ?, link_url = ?, status = ?, start_date = ?, end_date = ?, updated_at = ?, updated_by = ? WHERE id = ?`,
          )
          .bind(name, code, linkCheck.url, status, startDate, endDate, nowIso, auth.user.username, adId)
          .run();
        const ad: AdRecord = {
          id: adId,
          name,
          code,
          linkUrl: linkCheck.url,
          status,
          startDate,
          endDate,
          createdAt: String(existing.created_at),
          updatedAt: nowIso,
          updatedBy: auth.user.username,
        };
        return jsonResponse(request, {ok: true, ad});
      }
    }
  }

  // Scan history backed by D1 scans table
  if (pathname === '/api/catalog/history') {
    if (request.method === 'GET') {
      const {results} = await db
        .prepare('SELECT * FROM scans ORDER BY created_at DESC LIMIT 15')
        .all<{
          id: string;
          barcode: string;
          item_code: string | null;
          product_name: string;
          price: string;
          store: string;
          department: string | null;
          username: string | null;
          created_at: string;
        }>();
      const entries = (results || []).map((r) => ({
        id: r.id,
        barcode: r.barcode,
        status: 'found' as const,
        scannedAt: r.created_at,
        dataSource: 'database' as const,
        storeBranch: r.store || 'Demaadi',
        username: r.username || undefined,
        item: {
          itemCode: r.item_code || r.barcode,
          itemName: r.product_name,
          barcode: r.barcode,
          sellingPrice: r.price || '',
          promoPrice: '',
          department: r.department || '',
          packSize: '',
          type: '',
          grnDate: '',
          penPo: '0',
          wh: '0',
          shop: '0',
          sales: '0',
          origin: 'live' as const,
        },
      }));
      return jsonResponse(request, {entries});
    }
    if (request.method === 'POST' || request.method === 'DELETE') {
      return jsonResponse(request, {ok: true, entries: []});
    }
  }

  // Usage & Sync Status backed by D1 counts
  if (pathname === '/api/catalog/usage' && request.method === 'GET') {
    const scansRow = await db.prepare('SELECT COUNT(*) AS cnt FROM scans').first<{cnt: number}>();
    const usersRow = await db.prepare('SELECT COUNT(*) AS cnt FROM users').first<{cnt: number}>();
    const totalLookups = scansRow?.cnt ?? 0;
    return jsonResponse(request, {
      totalUses: totalLookups,
      totalLookups,
      totalSignIns: usersRow?.cnt ?? 0,
      connectedDevicesCount: usersRow?.cnt ?? 0,
      updatedAt: new Date().toISOString(),
    });
  }

  if (pathname === '/api/catalog/usage/sync' && request.method === 'POST') {
    const scansRow = await db.prepare('SELECT COUNT(*) AS cnt FROM scans').first<{cnt: number}>();
    const totalLookups = scansRow?.cnt ?? 0;
    return jsonResponse(request, {
      totalUses: totalLookups,
      totalLookups,
      totalSignIns: 1,
      updatedAt: new Date().toISOString(),
    });
  }

  if (pathname === '/api/catalog/sync-status' && request.method === 'GET') {
    const prodRow = await db.prepare('SELECT COUNT(*) AS cnt FROM products').first<{cnt: number}>();
    const probe = await queryUpstreamCatalogWorker('170036', env);
    return jsonResponse(request, {
      version: 'd1-v1',
      count: prodRow?.cnt ?? 0,
      upstreamReachable: probe.status !== 'upstream_error',
      upstreamStatus: probe.upstreamStatus,
      checkedAt: new Date().toISOString(),
    });
  }

  if (pathname === '/api/catalog/barcodes' && request.method === 'GET') {
    const {results} = await db
      .prepare(
        "SELECT item_code, barcode, barcodes_json FROM products WHERE (barcode IS NOT NULL AND barcode != '') OR (barcodes_json IS NOT NULL AND barcodes_json != '') LIMIT 20000",
      )
      .all<{item_code: string; barcode: string | null; barcodes_json: string | null}>();
    const mappings: Record<string, string[]> = {};
    let totalBarcodes = 0;
    for (const row of results || []) {
      const list = new Set<string>();
      if (row.barcode) list.add(row.barcode);
      if (row.barcodes_json) {
        try {
          const parsed = JSON.parse(row.barcodes_json);
          if (Array.isArray(parsed)) {
            for (const b of parsed) if (typeof b === 'string' && b) list.add(b);
          }
        } catch {
          // ignore malformed JSON
        }
      }
      if (list.size > 0) {
        mappings[row.item_code] = Array.from(list);
        totalBarcodes += list.size;
      }
    }
    return jsonResponse(request, {
      mappings,
      totalBarcodes,
      checkedAt: new Date().toISOString(),
    });
  }

  if (pathname === '/api/catalog/offline-bundle' && request.method === 'GET') {
    const auth = await getSessionUser(db, request);
    if (!auth) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401);
    }
    const [prodRes, cmpRes, phRes, prhRes] = await Promise.all([
      db
        .prepare(
          `SELECT p.item_code, p.barcode, p.barcodes_json, p.item_name, p.department, p.pack_size, p.type, p.updated_at,
                  pr.selling_price, pr.promo_price, pr.promo_start_date, pr.promo_end_date, pr.wh_qty, pr.shop_qty, pr.sales_qty, pr.grn_date, pr.pen_po
           FROM products p
           LEFT JOIN prices pr ON upper(pr.item_code) = upper(p.item_code)
           LIMIT 20000`,
        )
        .all<Record<string, unknown>>(),
      db
        .prepare('SELECT * FROM price_comparisons ORDER BY checked_at DESC LIMIT 2000')
        .all<Record<string, unknown>>(),
      db
        .prepare('SELECT * FROM price_history ORDER BY detected_at DESC LIMIT 2000')
        .all<Record<string, unknown>>(),
      db
        .prepare('SELECT * FROM promo_history ORDER BY detected_at DESC LIMIT 2000')
        .all<Record<string, unknown>>(),
    ]);

    const items = (prodRes.results || []).map((row) => {
      let barcodes: string[] | undefined;
      if (row.barcodes_json) {
        try {
          const parsed = JSON.parse(String(row.barcodes_json));
          if (Array.isArray(parsed)) barcodes = parsed.filter((b): b is string => typeof b === 'string');
        } catch {
          barcodes = undefined;
        }
      }
      return {
        itemCode: String(row.item_code || ''),
        itemName: String(row.item_name || ''),
        barcode: row.barcode ? String(row.barcode) : undefined,
        barcodes,
        department: String(row.department || ''),
        packSize: String(row.pack_size || ''),
        type: String(row.type || ''),
        sellingPrice: String(row.selling_price || ''),
        promoPrice: String(row.promo_price || ''),
        promoStartDate: row.promo_start_date ? String(row.promo_start_date) : '',
        promoEndDate: row.promo_end_date ? String(row.promo_end_date) : '',
        wh: String(row.wh_qty || '0'),
        shop: String(row.shop_qty || '0'),
        sales: String(row.sales_qty || '0'),
        grnDate: String(row.grn_date || ''),
        penPo: String(row.pen_po || '0'),
        updatedAt: String(row.updated_at || new Date().toISOString()),
        origin: 'live' as const,
      };
    });

    const priceComparisons = (cmpRes.results || []).map((row) => {
      let categories: string[] = [];
      try {
        const parsed = JSON.parse(String(row.categories_json || '[]'));
        if (Array.isArray(parsed)) categories = parsed;
      } catch {
        categories = [];
      }
      return {
        id: String(row.id || ''),
        reportDate: String(row.report_date || ''),
        itemCode: String(row.item_code || ''),
        barcode: String(row.barcode || ''),
        itemName: String(row.item_name || ''),
        department: String(row.department || ''),
        dbSellingPrice: Number(row.db_selling_price || 0),
        dbPromoPrice: Number(row.db_promo_price || 0),
        liveSellingPrice: Number(row.live_selling_price || 0),
        livePromoPrice: Number(row.live_promo_price || 0),
        priceDiff: Number(row.price_diff || 0),
        priceDiffPct: row.price_diff_pct === null ? null : Number(row.price_diff_pct),
        promoDiff: Number(row.promo_diff || 0),
        promoDiffPct: row.promo_diff_pct === null ? null : Number(row.promo_diff_pct),
        hasPriceChange: Boolean(row.has_price_change),
        hasPromoChange: Boolean(row.has_promo_change),
        isNewPromo: Boolean(row.is_new_promo),
        isEndedPromo: Boolean(row.is_ended_promo),
        categories,
        checkedAt: String(row.checked_at || ''),
      };
    });

    const priceHistory = (phRes.results || []).map((row) => ({
      id: String(row.id || ''),
      dateRecorded: String(row.date_recorded || ''),
      itemCode: String(row.item_code || ''),
      barcode: String(row.barcode || ''),
      itemName: String(row.item_name || ''),
      department: String(row.department || ''),
      previousPrice: Number(row.previous_price || 0),
      newPrice: Number(row.new_price || 0),
      priceDiff: Number(row.price_diff || 0),
      priceDiffPct: row.price_diff_pct === null ? null : Number(row.price_diff_pct),
      changeType: String(row.change_type || 'increase'),
      detectedAt: String(row.detected_at || ''),
    }));

    const promoHistory = (prhRes.results || []).map((row) => ({
      id: String(row.id || ''),
      dateRecorded: String(row.date_recorded || ''),
      itemCode: String(row.item_code || ''),
      barcode: String(row.barcode || ''),
      itemName: String(row.item_name || ''),
      department: String(row.department || ''),
      normalPrice: Number(row.normal_price || 0),
      promoPrice: Number(row.promo_price || 0),
      promoStartDate: String(row.promo_start_date || ''),
      promoEndDate: String(row.promo_end_date || ''),
      promoStatus: String(row.promo_status || 'Active'),
      changeReason: String(row.change_reason || 'new_promo'),
      endedDate: String(row.ended_date || ''),
      detectedAt: String(row.detected_at || ''),
    }));

    return jsonResponse(request, {
      ok: true,
      checkedAt: new Date().toISOString(),
      items,
      priceComparisons,
      priceHistory,
      promoHistory,
    });
  }

  if (pathname === '/api/catalog/sync-barcodes' && request.method === 'POST') {
    const auth = await getSessionUser(db, request);
    if (!auth) {
      return jsonResponse(request, {ok: false, message: 'Authentication required.'}, 401);
    }
    const body = (await request.json().catch(() => ({}))) as {mappings?: unknown};
    const rawMappings = body?.mappings;
    const nowIso = new Date().toISOString();
    let linkedCount = 0;

    if (rawMappings && typeof rawMappings === 'object' && !Array.isArray(rawMappings)) {
      const entries = Object.entries(rawMappings as Record<string, unknown>).slice(0, 5000);
      for (const [rawItemCode, rawVal] of entries) {
        const itemCode = String(rawItemCode || '').trim().toUpperCase();
        if (!itemCode || !/^[A-Z0-9-]{1,32}$/.test(itemCode)) continue;
        const incoming = (Array.isArray(rawVal) ? rawVal : [rawVal])
          .map((v) => (typeof v === 'string' ? v.trim().toUpperCase() : ''))
          .filter((v) => v && v !== itemCode && /^[A-Z0-9-]{3,32}$/.test(v));
        if (incoming.length === 0) continue;

        const existing = await db
          .prepare('SELECT item_code, barcode, barcodes_json FROM products WHERE upper(item_code) = ? LIMIT 1')
          .bind(itemCode)
          .first<{item_code: string; barcode: string | null; barcodes_json: string | null}>();

        if (!existing) continue;

        const merged = new Set<string>();
        if (existing.barcode && existing.barcode.trim()) {
          merged.add(existing.barcode.trim().toUpperCase());
        }
        if (existing.barcodes_json) {
          try {
            const parsed = JSON.parse(existing.barcodes_json);
            if (Array.isArray(parsed)) {
              for (const b of parsed) {
                if (typeof b === 'string' && b.trim()) merged.add(b.trim().toUpperCase());
              }
            }
          } catch {
            // ignore malformed existing JSON
          }
        }
        const beforeSize = merged.size;
        for (const bc of incoming) merged.add(bc);

        const list = Array.from(merged);
        const primary = list[0] || existing.barcode || null;
        if (merged.size > beforeSize || (!existing.barcode && primary)) {
          await db
            .prepare('UPDATE products SET barcode = ?, barcodes_json = ?, updated_at = ? WHERE item_code = ?')
            .bind(primary, JSON.stringify(list), nowIso, existing.item_code)
            .run();
          linkedCount += 1;
        }
      }
    }

    const {results} = await db
      .prepare(
        "SELECT item_code, barcode, barcodes_json FROM products WHERE (barcode IS NOT NULL AND barcode != '') OR (barcodes_json IS NOT NULL AND barcodes_json != '') LIMIT 20000",
      )
      .all<{item_code: string; barcode: string | null; barcodes_json: string | null}>();

    const mappings: Record<string, string[]> = {};
    let totalBarcodes = 0;
    for (const row of results || []) {
      const list = new Set<string>();
      if (row.barcode && row.barcode.trim()) list.add(row.barcode.trim().toUpperCase());
      if (row.barcodes_json) {
        try {
          const parsed = JSON.parse(row.barcodes_json);
          if (Array.isArray(parsed)) {
            for (const b of parsed) {
              if (typeof b === 'string' && b.trim()) list.add(b.trim().toUpperCase());
            }
          }
        } catch {
          // ignore malformed JSON
        }
      }
      if (list.size > 0) {
        mappings[row.item_code] = Array.from(list);
        totalBarcodes += list.size;
      }
    }

    return jsonResponse(request, {
      ok: true,
      linkedCount,
      totalBarcodes,
      mappings,
      checkedAt: nowIso,
    });
  }

  if (pathname === '/api/catalog/shop-report' && request.method === 'GET') {
    const scansRow = await db.prepare('SELECT COUNT(*) AS cnt FROM scans').first<{cnt: number}>();
    const totalLookups = scansRow?.cnt ?? 0;
    return jsonResponse(request, {
      scope: 'all',
      userBranch: 'Demaadi',
      companyUsage: {
        totalUses: totalLookups,
        totalLookups,
        totalSignIns: 1,
        updatedAt: new Date().toISOString(),
      },
      companyTotalBranchesActive: 1,
      companyTotalLookups: totalLookups,
      companyTotalBarcodesLinked: 0,
      shops: [],
      generatedAt: new Date().toISOString(),
    });
  }

  if (pathname === '/api/expiry-register/summary' && request.method === 'GET') {
    return jsonResponse(request, {
      ok: true,
      loaded: false,
      count: 0,
      summary: {
        totalRecords: 0,
        totalClosingQty: 0,
        totalStockValue: 0,
        totalCostValue: 0,
        expiredCount: 0,
        criticalCount: 0,
        warningCount: 0,
        watchCount: 0,
        safeCount: 0,
      },
    });
  }

  if (pathname === '/api/expiry-register' && request.method === 'GET') {
    return jsonResponse(request, {
      ok: true,
      loaded: false,
      version: 'empty',
      reportDate: '',
      sourceFile: '',
      uploadedAt: '',
      count: 0,
      filteredCount: 0,
      page: 1,
      pageSize: 100,
      totalPages: 1,
      records: [],
      facets: {zones: [], stores: [], departments: [], groups: [], subGroups: []},
      filterOptions: {zones: [], stores: [], departments: [], groups: [], subGroups: []},
      summary: {
        totalRecords: 0,
        matchingRecords: 0,
        totalQty: 0,
        totalValue: 0,
        totalClosingQty: 0,
        totalStockValue: 0,
        totalCostValue: 0,
        expiredCount: 0,
        expiredValue: 0,
        expiring7DaysCount: 0,
        expiring14DaysCount: 0,
        expiring30DaysCount: 0,
        expiring30DaysValue: 0,
        criticalCount: 0,
        warningCount: 0,
        watchCount: 0,
        safeCount: 0,
      },
    });
  }

  return jsonResponse(request, {ok: false, message: `Unknown API endpoint: ${pathname}`}, 404);
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx?: WorkerExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
      return handleApiRoute(request, env, url.pathname, ctx);
    }

    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      const pathname = url.pathname;
      const contentType = assetRes.headers.get('content-type') || '';

      if (pathname.startsWith('/assets/') && contentType.includes('text/html')) {
        return new Response('Asset not found', {
          status: 404,
          headers: {'Cache-Control': 'no-store'},
        });
      }

      const headers = new Headers(assetRes.headers);
      if (
        pathname === '/' ||
        pathname === '/index.html' ||
        pathname === '/sw.js' ||
        pathname === '/registerSW.js' ||
        pathname === '/manifest.webmanifest' ||
        pathname === '/version.json' ||
        /^\/workbox-.*\.js$/i.test(pathname) ||
        contentType.includes('text/html')
      ) {
        headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        headers.set('Pragma', 'no-cache');
      } else if (pathname.startsWith('/assets/') && assetRes.ok) {
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      }

      return new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      });
    }

    return new Response('Static assets binding ASSETS is not configured.', {status: 500});
  },

  async scheduled(
    _controller: unknown,
    env: WorkerEnv,
    ctx?: WorkerExecutionContext,
  ): Promise<void> {
    if (!env.DB) return;
    const task = ensureD1Schema(env.DB)
      .then(() =>
        runWorkerDailySync(env.DB, env, {
          force: false,
          triggerSource: 'scheduled',
          triggeredBy: 'auto-00:00-gmt',
        }),
      )
      .catch((err) => {
        console.error('[Demaadi 00:00 GMT Cron Sync] Failed:', err);
      });
    if (ctx?.waitUntil) {
      ctx.waitUntil(task);
    } else {
      await task;
    }
  },
};
