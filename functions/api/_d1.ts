export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{results: T[]; success: boolean; meta?: unknown}>;
  run(): Promise<{success: boolean; meta?: {changes?: number; last_row_id?: number}}>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<Array<{results?: T[]; success: boolean}>>;
  exec(query: string): Promise<unknown>;
}

export interface AssetsFetcher {
  fetch(request: Request | string, init?: RequestInit): Promise<Response>;
}

export interface WorkerEnv {
  DB: D1Database;
  ASSETS: AssetsFetcher;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD?: string;
  COMPANY_LOOKUP_URL?: string;
  APP_URL?: string;
  ALLOWED_ORIGINS?: string;
  PAYSTACK_SECRET_KEY?: string;
}

export interface PagesFunctionContext {
  request: Request;
  env: WorkerEnv;
  params?: Record<string, string>;
}

let schemaBootstrapped = false;

export async function ensureD1Schema(db: D1Database): Promise<void> {
  if (schemaBootstrapped) return;
  const statements = [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      phone_number TEXT,
      store_branch TEXT DEFAULT 'Main Store',
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'approved',
      password_hash TEXT NOT NULL,
      recovery_code_hash TEXT,
      recovery_code_expires_at TEXT,
      admin_reset_requested INTEGER NOT NULL DEFAULT 0,
      admin_reset_requested_at TEXT,
      reset_request_note TEXT,
      subscription_status TEXT NOT NULL DEFAULT 'trial',
      signup_date TEXT NOT NULL,
      trial_end_date TEXT NOT NULL,
      subscription_start_date TEXT,
      subscription_end_date TEXT,
      momo_payment_number TEXT,
      momo_network TEXT,
      paystack_reference TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_login_at TEXT,
      sign_in_count INTEGER NOT NULL DEFAULT 0,
      email_verified INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)`,
    `CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`,
    `CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone_number)`,
    `CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)`,
    `CREATE TABLE IF NOT EXISTS login_attempts (
      key TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL DEFAULT 0,
      first_attempt_at TEXT NOT NULL,
      last_attempt_at TEXT NOT NULL,
      locked_until TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_login_attempts_locked_until ON login_attempts(locked_until)`,
    `CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      item_code TEXT NOT NULL UNIQUE,
      barcode TEXT,
      barcodes_json TEXT,
      item_name TEXT NOT NULL,
      department TEXT,
      pack_size TEXT,
      type TEXT,
      store_branch TEXT DEFAULT 'Demaadi',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS prices (
      id TEXT PRIMARY KEY,
      item_code TEXT NOT NULL UNIQUE,
      barcode TEXT,
      selling_price TEXT NOT NULL DEFAULT '',
      promo_price TEXT DEFAULT '',
      promo_start_date TEXT DEFAULT '',
      promo_end_date TEXT DEFAULT '',
      currency TEXT NOT NULL DEFAULT 'GHS',
      store TEXT NOT NULL DEFAULT 'Demaadi',
      wh_qty TEXT DEFAULT '0',
      shop_qty TEXT DEFAULT '0',
      sales_qty TEXT DEFAULT '0',
      grn_date TEXT DEFAULT '',
      pen_po TEXT DEFAULT '0',
      updated_at TEXT NOT NULL,
      primary_price_source TEXT DEFAULT 'https://item.melcom.com',
      secondary_price_source TEXT DEFAULT 'https://www.melcom.com',
      primary_regular_price TEXT DEFAULT '',
      primary_promo_price TEXT DEFAULT '',
      secondary_regular_price TEXT DEFAULT '',
      secondary_promo_price TEXT DEFAULT '',
      source_url TEXT DEFAULT '',
      last_price_verification_date TEXT DEFAULT '',
      last_promo_verification_date TEXT DEFAULT '',
      price_discrepancy_status TEXT DEFAULT 'normal',
      source_verification_status TEXT DEFAULT 'verified_primary'
    )`,
    `CREATE TABLE IF NOT EXISTS scans (
      id TEXT PRIMARY KEY,
      barcode TEXT NOT NULL,
      item_code TEXT,
      product_name TEXT NOT NULL,
      price TEXT NOT NULL DEFAULT '',
      store TEXT NOT NULL DEFAULT 'Demaadi',
      department TEXT,
      cartons REAL DEFAULT 0,
      quantity REAL DEFAULT 0,
      expiry_date TEXT DEFAULT '',
      receipt_date TEXT DEFAULT '',
      entry_date TEXT NOT NULL,
      user_id TEXT,
      username TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS price_comparisons (
      id TEXT PRIMARY KEY,
      report_date TEXT NOT NULL,
      item_code TEXT NOT NULL,
      barcode TEXT DEFAULT '',
      item_name TEXT NOT NULL,
      department TEXT DEFAULT '',
      db_selling_price REAL NOT NULL DEFAULT 0,
      db_promo_price REAL NOT NULL DEFAULT 0,
      live_selling_price REAL NOT NULL DEFAULT 0,
      live_promo_price REAL NOT NULL DEFAULT 0,
      price_diff REAL NOT NULL DEFAULT 0,
      price_diff_pct REAL,
      promo_diff REAL NOT NULL DEFAULT 0,
      promo_diff_pct REAL,
      has_price_change INTEGER NOT NULL DEFAULT 0,
      has_promo_change INTEGER NOT NULL DEFAULT 0,
      is_new_promo INTEGER NOT NULL DEFAULT 0,
      is_ended_promo INTEGER NOT NULL DEFAULT 0,
      categories_json TEXT NOT NULL DEFAULT '[]',
      checked_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS price_history (
      id TEXT PRIMARY KEY,
      date_recorded TEXT NOT NULL,
      item_code TEXT NOT NULL,
      barcode TEXT DEFAULT '',
      item_name TEXT NOT NULL,
      department TEXT DEFAULT '',
      previous_price REAL NOT NULL DEFAULT 0,
      new_price REAL NOT NULL DEFAULT 0,
      price_diff REAL NOT NULL DEFAULT 0,
      price_diff_pct REAL,
      change_type TEXT NOT NULL,
      detected_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS promo_history (
      id TEXT PRIMARY KEY,
      date_recorded TEXT NOT NULL,
      item_code TEXT NOT NULL,
      barcode TEXT DEFAULT '',
      item_name TEXT NOT NULL,
      department TEXT DEFAULT '',
      normal_price REAL NOT NULL DEFAULT 0,
      promo_price REAL NOT NULL DEFAULT 0,
      promo_start_date TEXT DEFAULT '',
      promo_end_date TEXT DEFAULT '',
      promo_status TEXT NOT NULL DEFAULT 'Active',
      change_reason TEXT NOT NULL DEFAULT 'new_promo',
      ended_date TEXT DEFAULT '',
      detected_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS app_ads (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT DEFAULT '',
      link_url TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Active',
      start_date TEXT DEFAULT '',
      end_date TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS barcode_discoveries (
      id TEXT PRIMARY KEY,
      item_code TEXT NOT NULL,
      sku TEXT DEFAULT '',
      item_name TEXT NOT NULL,
      brand TEXT DEFAULT '',
      category TEXT DEFAULT '',
      size_variant TEXT DEFAULT '',
      barcode TEXT NOT NULL,
      barcode_type TEXT DEFAULT 'EAN-13',
      source_name TEXT NOT NULL,
      source_url TEXT DEFAULT '',
      verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
      discovery_date TEXT NOT NULL,
      last_verification_date TEXT NOT NULL,
      discovered_by TEXT DEFAULT 'system'
    )`,
    `CREATE INDEX IF NOT EXISTS idx_barcode_discoveries_code ON barcode_discoveries(item_code)`,
    `CREATE INDEX IF NOT EXISTS idx_barcode_discoveries_barcode ON barcode_discoveries(barcode)`,
    `CREATE INDEX IF NOT EXISTS idx_barcode_discoveries_status ON barcode_discoveries(verification_status)`,
    `CREATE INDEX IF NOT EXISTS idx_products_item_code ON products(item_code)`,
    `CREATE INDEX IF NOT EXISTS idx_products_item_code_lower ON products(LOWER(item_code))`,
    `CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode)`,
    `CREATE INDEX IF NOT EXISTS idx_products_department ON products(department)`,
    `CREATE INDEX IF NOT EXISTS idx_products_updated_at ON products(updated_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_prices_item_code ON prices(item_code)`,
    `CREATE INDEX IF NOT EXISTS idx_prices_item_code_lower ON prices(LOWER(item_code))`,
    `CREATE INDEX IF NOT EXISTS idx_prices_barcode ON prices(barcode)`,
    `CREATE INDEX IF NOT EXISTS idx_prices_promo_end_date ON prices(promo_end_date)`,
    `CREATE INDEX IF NOT EXISTS idx_scans_barcode ON scans(barcode)`,
    `CREATE INDEX IF NOT EXISTS idx_scans_store ON scans(store)`,
    `CREATE INDEX IF NOT EXISTS idx_scans_entry_date ON scans(entry_date)`,
    `CREATE INDEX IF NOT EXISTS idx_scans_expiry_date ON scans(expiry_date)`,
    `CREATE INDEX IF NOT EXISTS idx_scans_item_code ON scans(item_code)`,
    `CREATE INDEX IF NOT EXISTS idx_scans_department ON scans(department)`,
    `CREATE INDEX IF NOT EXISTS idx_scans_user_id ON scans(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_scans_created_at ON scans(created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_price_cmp_date ON price_comparisons(report_date)`,
    `CREATE INDEX IF NOT EXISTS idx_price_cmp_code ON price_comparisons(item_code)`,
    `CREATE INDEX IF NOT EXISTS idx_price_cmp_date_checked ON price_comparisons(report_date, checked_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_price_comparisons_report_checked ON price_comparisons(report_date, checked_at)`,
    `CREATE INDEX IF NOT EXISTS idx_price_hist_date ON price_history(date_recorded)`,
    `CREATE INDEX IF NOT EXISTS idx_price_hist_code ON price_history(item_code)`,
    `CREATE INDEX IF NOT EXISTS idx_price_hist_date_detected ON price_history(date_recorded, detected_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_promo_hist_date ON promo_history(date_recorded)`,
    `CREATE INDEX IF NOT EXISTS idx_promo_hist_code ON promo_history(item_code)`,
    `CREATE INDEX IF NOT EXISTS idx_promo_history_item_code_lower ON promo_history(LOWER(item_code))`,
    `CREATE INDEX IF NOT EXISTS idx_promo_hist_status ON promo_history(promo_status)`,
    `CREATE INDEX IF NOT EXISTS idx_promo_hist_date_detected ON promo_history(date_recorded, detected_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_promo_hist_status_date ON promo_history(promo_status, date_recorded)`,
    `CREATE INDEX IF NOT EXISTS idx_app_ads_status_updated ON app_ads(status, updated_at DESC)`,
  ];

  await db.batch(statements.map((sql) => db.prepare(sql)));
  for (const alterSql of [
    `ALTER TABLE prices ADD COLUMN promo_start_date TEXT DEFAULT ''`,
    `ALTER TABLE prices ADD COLUMN promo_end_date TEXT DEFAULT ''`,
    `ALTER TABLE sessions ADD COLUMN last_used_at TEXT`,
    `ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0`,
  ]) {
    try {
      await db.prepare(alterSql).run();
    } catch {
      // Column already exists on upgraded D1 tables
    }
  }
  schemaBootstrapped = true;
}

export function resetD1SchemaCache(): void {
  schemaBootstrapped = false;
}

export function isTrustedWorkerOrigin(origin: string, request: Request, env?: WorkerEnv): boolean {
  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') {
      return false;
    }
    const originHost = parsedOrigin.host.toLowerCase();
    const originHostname = parsedOrigin.hostname.toLowerCase();

    const reqHost = (
      request.headers.get('X-Forwarded-Host')?.split(',')[0].trim() ||
      request.headers.get('Host') ||
      new URL(request.url).host
    ).toLowerCase();
    if (reqHost && originHost === reqHost) {
      return true;
    }

    if (
      originHostname === 'neworthprimeltd.com' ||
      originHostname === 'portal.neworthprimeltd.com' ||
      originHostname === 'demaadi.neworthprimeltd.com' ||
      originHostname === 'charles-pricescan.vercel.app' ||
      (parsedOrigin.protocol === 'https:' && originHostname.endsWith('.neworthprimeltd.com')) ||
      (parsedOrigin.protocol === 'https:' && originHostname.endsWith('.vercel.app')) ||
      (parsedOrigin.protocol === 'https:' && originHostname.endsWith('.workers.dev')) ||
      (parsedOrigin.protocol === 'https:' && originHostname.endsWith('.pages.dev')) ||
      (parsedOrigin.protocol === 'https:' && originHostname.endsWith('.run.app')) ||
      originHostname === 'localhost' ||
      originHostname === '127.0.0.1'
    ) {
      return true;
    }

    if (env?.APP_URL) {
      try {
        if (new URL(env.APP_URL).origin.toLowerCase() === parsedOrigin.origin.toLowerCase()) {
          return true;
        }
      } catch {
        // ignore invalid APP_URL
      }
    }

    if (env?.ALLOWED_ORIGINS) {
      const extras = env.ALLOWED_ORIGINS.split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (extras.includes(parsedOrigin.origin.toLowerCase()) || extras.includes(originHost)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function buildCorsHeaders(request: Request, env?: WorkerEnv): Record<string, string> {
  const origin = request.headers.get('Origin');
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, X-Requested-With, X-Device-Id, X-Client-Mac',
  };
  if (origin && isTrustedWorkerOrigin(origin, request, env)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Vary'] = 'Origin';
  }
  return headers;
}

export function verifyWorkerMutationOrigin(request: Request, env?: WorkerEnv): boolean {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  const authHeader = request.headers.get('Authorization') || '';
  if (authHeader.startsWith('Bearer ') && authHeader.slice('Bearer '.length).trim()) {
    return true;
  }
  const cookieHeader = request.headers.get('Cookie') || '';
  if (!cookieHeader.includes('demaadi_session=')) {
    return true;
  }
  const origin = request.headers.get('Origin');
  if (origin) {
    return isTrustedWorkerOrigin(origin, request, env);
  }
  const secFetchSite = (request.headers.get('Sec-Fetch-Site') || '').toLowerCase();
  if (secFetchSite === 'cross-site') {
    return Boolean(request.headers.get('X-Requested-With'));
  }
  return true;
}

export function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /unique constraint failed|sqlite_constraint/i.test(msg);
}

export function validateEmailFormat(email: string): boolean {
  if (!email || email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function normalizePhoneLookupCandidates(raw: string): string[] {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  const set = new Set<string>();
  if (trimmed) set.add(trimmed);
  if (digits.length >= 7) {
    set.add(digits);
    if (digits.startsWith('233') && digits.length === 12) {
      const local = `0${digits.slice(3)}`;
      set.add(local);
      set.add(`+${digits}`);
    } else if (digits.startsWith('0') && digits.length === 10) {
      const intl = `233${digits.slice(1)}`;
      set.add(intl);
      set.add(`+${intl}`);
    }
  }
  return Array.from(set).slice(0, 6);
}

export async function findWorkerUserByIdentifier(
  db: D1Database,
  rawIdentifier: string,
): Promise<D1UserRow | null> {
  const identifier = rawIdentifier.trim().toLowerCase();
  if (!identifier) return null;

  const direct = await db
    .prepare('SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ? LIMIT 1')
    .bind(identifier, identifier)
    .first<D1UserRow>();
  if (direct) return direct;

  const phoneCandidates = normalizePhoneLookupCandidates(rawIdentifier);
  if (phoneCandidates.length === 0) return null;

  const placeholders = phoneCandidates.map(() => '?').join(', ');
  return db
    .prepare(
      `SELECT * FROM users
       WHERE replace(replace(replace(coalesce(phone_number, ''), ' ', ''), '-', ''), '+', '') IN (${placeholders})
          OR phone_number IN (${placeholders})
       LIMIT 1`,
    )
    .bind(
      ...phoneCandidates.map((p) => p.replace(/^\+/, '')),
      ...phoneCandidates,
    )
    .first<D1UserRow>();
}

export function getClientIpForRateLimit(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  if (cfIp) return cfIp.slice(0, 64);
  const xff = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim();
  if (xff) return xff.slice(0, 64);
  return 'unknown';
}

export async function checkD1RateLimit(
  db: D1Database,
  key: string,
  maxAttempts: number,
  windowMs: number,
): Promise<{allowed: boolean; retryAfterSec?: number; attempts: number}> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const row = await db
    .prepare('SELECT attempts, first_attempt_at, locked_until FROM login_attempts WHERE key = ?')
    .bind(key)
    .first<{attempts: number; first_attempt_at: string; locked_until: string | null}>();

  if (!row) return {allowed: true, attempts: 0};

  if (row.locked_until && row.locked_until > nowIso) {
    const retryAfterSec = Math.max(1, Math.ceil((Date.parse(row.locked_until) - nowMs) / 1000));
    return {allowed: false, retryAfterSec, attempts: row.attempts};
  }

  const firstMs = Date.parse(row.first_attempt_at);
  if (!Number.isFinite(firstMs) || nowMs - firstMs > windowMs) {
    await db.prepare('DELETE FROM login_attempts WHERE key = ?').bind(key).run().catch(() => {});
    return {allowed: true, attempts: 0};
  }

  if (row.attempts >= maxAttempts) {
    const retryAfterSec = Math.max(1, Math.ceil((firstMs + windowMs - nowMs) / 1000));
    return {allowed: false, retryAfterSec, attempts: row.attempts};
  }

  return {allowed: true, attempts: row.attempts};
}

export async function recordD1RateLimitFailure(
  db: D1Database,
  key: string,
  maxAttempts: number,
  windowMs: number,
  lockoutMs: number,
): Promise<{locked: boolean; retryAfterSec?: number}> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const existing = await db
    .prepare('SELECT attempts, first_attempt_at FROM login_attempts WHERE key = ?')
    .bind(key)
    .first<{attempts: number; first_attempt_at: string}>();

  let attempts = 1;
  let firstAttemptAt = nowIso;
  if (existing) {
    const firstMs = Date.parse(existing.first_attempt_at);
    if (Number.isFinite(firstMs) && nowMs - firstMs <= windowMs) {
      attempts = existing.attempts + 1;
      firstAttemptAt = existing.first_attempt_at;
    }
  }

  const lockedUntil = attempts >= maxAttempts ? new Date(nowMs + lockoutMs).toISOString() : null;
  await db
    .prepare(
      `INSERT INTO login_attempts (key, attempts, first_attempt_at, last_attempt_at, locked_until)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         attempts = excluded.attempts,
         first_attempt_at = excluded.first_attempt_at,
         last_attempt_at = excluded.last_attempt_at,
         locked_until = excluded.locked_until`,
    )
    .bind(key, attempts, firstAttemptAt, nowIso, lockedUntil)
    .run();

  if (lockedUntil) {
    return {locked: true, retryAfterSec: Math.max(1, Math.ceil(lockoutMs / 1000))};
  }
  return {locked: false};
}

export async function clearD1RateLimit(db: D1Database, key: string): Promise<void> {
  await db.prepare('DELETE FROM login_attempts WHERE key = ?').bind(key).run().catch(() => {});
}

export async function revokeAllUserSessions(
  db: D1Database,
  userId: string,
  exceptToken?: string,
): Promise<void> {
  if (exceptToken) {
    await db
      .prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?')
      .bind(userId, exceptToken)
      .run();
    return;
  }
  await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
}

export async function cleanupExpiredSessions(db: D1Database): Promise<void> {
  const nowIso = new Date().toISOString();
  await db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(nowIso).run().catch(() => {});
}

export function isBlockedAccountStatus(status: string | undefined): boolean {
  return status === 'suspended' || status === 'rejected' || status === 'disabled';
}

export async function requireWorkerUser(
  db: D1Database,
  request: Request,
): Promise<D1UserRow | null> {
  const token = extractBearerOrCookieToken(request);
  if (!token) return null;
  const session = await db
    .prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?')
    .bind(token)
    .first<{user_id: string; expires_at: string}>();
  const nowIso = new Date().toISOString();
  if (!session) return null;
  if (session.expires_at < nowIso) {
    await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run().catch(() => {});
    return null;
  }
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(session.user_id).first<D1UserRow>();
  if (!user || isBlockedAccountStatus(user.status) || user.status === 'pending') {
    return null;
  }
  return user;
}

export async function verifyPaystackReference(
  reference: string,
  env: WorkerEnv,
): Promise<{verified: boolean; reason?: 'unconfigured' | 'failed'; message?: string}> {
  const secretKey = env.PAYSTACK_SECRET_KEY?.trim();
  if (!secretKey) {
    return {
      verified: false,
      reason: 'unconfigured',
      message: 'Payment verification is not configured on this server yet. Contact an administrator.',
    };
  }
  const cleanRef = reference.trim();
  if (!/^[A-Za-z0-9._-]{3,100}$/.test(cleanRef)) {
    return {verified: false, reason: 'failed', message: 'Invalid payment reference format.'};
  }
  try {
    const res = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(cleanRef)}`,
      {
        headers: {
          Authorization: `Bearer ${secretKey}`,
          Accept: 'application/json',
        },
      },
    );
    if (!res.ok) {
      return {
        verified: false,
        reason: 'failed',
        message: 'Could not verify payment reference with Paystack.',
      };
    }
    const payload = (await res.json().catch(() => null)) as {
      status?: boolean;
      data?: {status?: string};
    } | null;
    if (payload?.status === true && payload?.data?.status === 'success') {
      return {verified: true};
    }
    return {
      verified: false,
      reason: 'failed',
      message: 'Payment reference has not been confirmed as paid.',
    };
  } catch {
    return {
      verified: false,
      reason: 'failed',
      message: 'Payment verification service is temporarily unavailable.',
    };
  }
}

export function jsonResponse(
  request: Request,
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
  env?: WorkerEnv,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...buildCorsHeaders(request, env),
      ...(extraHeaders || {}),
    },
  });
}

export function optionsResponse(request: Request, env?: WorkerEnv): Response {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(request, env),
  });
}

export function getTodayDateStr(date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysToDateStr(dateStr: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const base = match
    ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
    : new Date();
  base.setUTCDate(base.getUTCDate() + days);
  return getTodayDateStr(base);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function hashPasswordWorker(password: string): Promise<string> {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const saltHex = bytesToHex(saltBytes);

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode(saltHex),
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  return `pbkdf2:${saltHex}:${bytesToHex(new Uint8Array(derived))}`;
}

export async function verifyPasswordWorker(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length === 2) {
    const [salt, expectedHex] = parts;
    if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) {
      return false;
    }
    try {
      const {scryptSync} = await import('node:crypto');
      const derived = scryptSync(password, salt, 64);
      const derivedHex = bytesToHex(new Uint8Array(derived));
      return constantTimeEqual(derivedHex, expectedHex.toLowerCase());
    } catch {
      return false;
    }
  }
  if (parts.length !== 3 || parts[0] !== 'pbkdf2') {
    return false;
  }
  const [, saltHex, expectedHex] = parts;
  if (!saltHex || !expectedHex) {
    return false;
  }
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode(saltHex),
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  return constantTimeEqual(bytesToHex(new Uint8Array(derived)), expectedHex);
}

export function generateTokenHex(byteLen = 32): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function extractBearerOrCookieToken(request: Request): string | null {
  const authHeader = request.headers.get('Authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token) return token;
  }
  const cookieHeader = request.headers.get('Cookie') || '';
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === 'demaadi_session') {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return null;
}

export interface D1UserRow {
  id: string;
  username: string;
  email: string;
  full_name: string;
  phone_number: string | null;
  store_branch: string | null;
  role: 'admin' | 'user';
  status: 'approved' | 'pending' | 'rejected' | 'suspended' | 'disabled';
  password_hash: string;
  recovery_code_hash: string | null;
  recovery_code_expires_at: string | null;
  admin_reset_requested: number;
  admin_reset_requested_at: string | null;
  reset_request_note: string | null;
  subscription_status: 'trial' | 'active' | 'expired' | 'exempt';
  signup_date: string;
  trial_end_date: string;
  subscription_start_date: string | null;
  subscription_end_date: string | null;
  momo_payment_number: string | null;
  momo_network: string | null;
  paystack_reference: string | null;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
  sign_in_count: number;
  email_verified?: number;
}

export function d1UserToPublic(row: D1UserRow) {
  const today = getTodayDateStr();
  let effectiveSubStatus = row.subscription_status || 'trial';
  let isTrialExpired = false;
  let trialDaysRemaining: number | undefined = undefined;

  if (row.role === 'admin' || effectiveSubStatus === 'exempt') {
    effectiveSubStatus = 'exempt';
  } else if (row.subscription_end_date) {
    if (row.subscription_end_date >= today) {
      effectiveSubStatus = 'active';
    } else {
      effectiveSubStatus = 'expired';
      isTrialExpired = true;
    }
  } else if (row.trial_end_date) {
    if (row.trial_end_date >= today) {
      effectiveSubStatus = 'trial';
      const msDiff = Date.parse(`${row.trial_end_date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`);
      trialDaysRemaining = Math.max(0, Math.round(msDiff / 86_400_000));
    } else {
      effectiveSubStatus = 'expired';
      isTrialExpired = true;
      trialDaysRemaining = 0;
    }
  }

  return {
    id: row.id,
    username: row.username,
    email: row.email,
    fullName: row.full_name,
    phoneNumber: row.phone_number || undefined,
    storeBranch: row.store_branch || 'Main Store',
    role: row.role,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at || undefined,
    signInCount: row.sign_in_count,
    hasSignedInBefore: row.sign_in_count > 0 || Boolean(row.last_login_at),
    adminResetRequested: Boolean(row.admin_reset_requested),
    adminResetRequestedAt: row.admin_reset_requested_at || undefined,
    resetRequestNote: row.reset_request_note || undefined,
    subscriptionStatus: effectiveSubStatus,
    signupDate: row.signup_date,
    trialStartedAt: row.signup_date,
    trialEndDate: row.trial_end_date,
    trialExpiresAt: row.trial_end_date,
    trialDaysRemaining,
    isTrialExpired,
    subscriptionStartDate: row.subscription_start_date,
    subscriptionEndDate: row.subscription_end_date,
    subscriptionActivatedAt: row.subscription_start_date || undefined,
    momoPaymentNumber: row.momo_payment_number || undefined,
    momoNetwork: (row.momo_network as 'MTN' | 'Telecel' | 'AT' | null) || undefined,
    paystackReference: row.paystack_reference || undefined,
    emailVerified: Boolean(row.email_verified),
  };
}
