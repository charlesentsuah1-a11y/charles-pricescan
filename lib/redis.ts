import crypto from 'crypto';
import {Redis} from '@upstash/redis';
import {FileBackedRedis} from './localRedisFallback.ts';
import {
  DEFAULT_STORE_BRANCHES,
  resolveKnownOrCustomBranch,
} from '../src/constants/storeBranches.ts';
import {
  DEFAULT_STORE_DEPARTMENTS,
  mergeDepartmentOptions,
  normalizeDepartmentLabel,
  slugifyRedisSegment,
} from '../src/constants/departments.ts';
import {
  evaluatePromoHistoryRetention,
  getMonitorDateString,
} from '../src/utils/pricePromoMonitor.ts';
import type {
  AdRecord,
  AdStatus,
  AppCollectionName,
  AppEntityRecord,
  AppUsageStats,
  AuthUser,
  ItemPriceBaseline,
  LookupDataSource,
  PriceHistoryRecord,
  PromoHistoryRecord,
  ScanHistoryEntry,
  ShopLookupEntry,
  ShopReportSummary,
  ShopReportsResponse,
  StockReceiptRecord,
  StoreDepartmentActivity,
  SubscriptionStatus,
  UserRole,
  UserStatus,
} from '../src/types/catalog.ts';

export const APP_COLLECTIONS: readonly AppCollectionName[] = [
  'products',
  'sales',
  'expenses',
  'customers',
  'staff',
  'officers',
] as const;

export const SESSION_TTL_SECONDS = 400 * 24 * 60 * 60; // 400 days (sliding, refreshed on session check)
const MAX_SHOP_RECENT_LOOKUPS = 40;
const MAX_CONNECTED_DEVICES = 5000;
const MAX_HISTORY_ITEMS = 15;
const BARCODE_PATTERN = /^[A-Z0-9\-_./]{1,64}$/;

export interface RedisUserRecord {
  id: string;
  name: string;
  fullName: string;
  email: string;
  username: string;
  storeBranch?: string;
  passwordHash: string;
  role: UserRole;
  status: UserStatus;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  lastUsedAt?: string;
  signInCount?: number;
  useCount?: number;
  adminResetRequested?: boolean;
  adminResetRequestedAt?: string;
  resetRequestNote?: string;
  recoveryCodeHash?: string;
  recoveryCodeExpiresAt?: string;
  subscriptionStatus?: SubscriptionStatus;
  trialStartedAt?: string;
  trialExpiresAt?: string;
  trialTermsAcceptedAt?: string;
  subscriptionActivatedAt?: string;
  subscriptionPaymentRequested?: boolean;
  subscriptionPaymentRef?: string;
  subscriptionPaymentRequestedAt?: string;
  phoneNumber?: string;
  subscriptionStartDate?: string;
  subscriptionEndDate?: string;
  momoPaymentNumber?: string;
  momoNetwork?: 'MTN' | 'Telecel' | 'AT';
  paystackReference?: string;
}

export interface ConnectedDeviceRecord {
  id: string;
  macAddress?: string;
  deviceType: 'mac' | 'device_id';
  firstSeenAt: string;
  lastSeenAt: string;
  lastUsername?: string;
  storeBranch?: string;
}

interface StoredShopReport {
  storeBranch: string;
  totalLookups: number;
  totalBarcodesLinked: number;
  lastActivityAt: string;
  recentLookups: ShopLookupEntry[];
}

let localRedisInstance: FileBackedRedis | null = null;
let upstashRedisInstance: Redis | null = null;
let resilientRedisProxy: Redis | null = null;
let upstashCooldownUntil = 0;
let lastFailoverLogAt = 0;

const UPSTASH_QUOTA_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours after quota/auth limit to avoid repeated errors
const UPSTASH_TRANSIENT_COOLDOWN_MS = 60 * 1000; // 1 minute for transient network failures

const REDIS_MUTATING_METHODS = new Set([
  'set',
  'del',
  'expire',
  'incr',
  'hset',
  'hdel',
  'hincrby',
  'sadd',
  'srem',
  'lpush',
  'rpush',
  'lpop',
  'lrem',
  'ltrim',
]);

const REDIS_COMMAND_METHODS = [
  'get',
  'set',
  'del',
  'exists',
  'expire',
  'incr',
  'hget',
  'hset',
  'hdel',
  'hgetall',
  'hlen',
  'hexists',
  'hincrby',
  'sadd',
  'srem',
  'smembers',
  'scard',
  'lpush',
  'rpush',
  'lpop',
  'lrange',
  'lrem',
  'ltrim',
] as const;

function getLocalRedisFallback(): FileBackedRedis {
  if (!localRedisInstance) {
    localRedisInstance = new FileBackedRedis();
  }
  return localRedisInstance;
}

function classifyUpstashError(err: unknown): {shouldFailover: boolean; isQuotaOrAuth: boolean} {
  if (!err || typeof err !== 'object') {
    const msg = String(err || '').toLowerCase();
    const isQuota =
      msg.includes('max requests limit') ||
      msg.includes('limit exceeded') ||
      msg.includes('rate limit') ||
      msg.includes('too many requests');
    return {shouldFailover: isQuota, isQuotaOrAuth: isQuota};
  }
  const e = err as {name?: unknown; message?: unknown; status?: unknown; statusCode?: unknown; cause?: unknown};
  const name = typeof e.name === 'string' ? e.name.toLowerCase() : '';
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : String(err).toLowerCase();
  const causeMsg = e.cause instanceof Error ? e.cause.message.toLowerCase() : '';
  const combined = `${name} ${msg} ${causeMsg}`;
  const status = Number(e.status ?? e.statusCode ?? 0);

  const isQuotaOrAuth =
    status === 429 ||
    status === 401 ||
    status === 403 ||
    combined.includes('max requests limit') ||
    combined.includes('max daily request limit') ||
    combined.includes('max monthly request limit') ||
    combined.includes('limit exceeded') ||
    combined.includes('rate limit') ||
    combined.includes('too many requests') ||
    combined.includes('quota') ||
    combined.includes('wrongpass') ||
    combined.includes('unauthorized') ||
    combined.includes('invalid token') ||
    combined.includes('noperms');

  if (isQuotaOrAuth) {
    return {shouldFailover: true, isQuotaOrAuth: true};
  }

  const isTransient =
    status >= 500 ||
    name.includes('upstasherror') ||
    combined.includes('fetch failed') ||
    combined.includes('econnrefused') ||
    combined.includes('enotfound') ||
    combined.includes('etimedout') ||
    combined.includes('econnreset') ||
    combined.includes('ehostunreach') ||
    combined.includes('socket') ||
    combined.includes('network') ||
    combined.includes('timeout');

  return {shouldFailover: isTransient, isQuotaOrAuth: false};
}

function tripUpstashFailover(_err: unknown, isQuotaOrAuth: boolean): void {
  const now = Date.now();
  const duration = isQuotaOrAuth ? UPSTASH_QUOTA_COOLDOWN_MS : UPSTASH_TRANSIENT_COOLDOWN_MS;
  upstashCooldownUntil = Math.max(upstashCooldownUntil, now + duration);
  if (now - lastFailoverLogAt > duration) {
    lastFailoverLogAt = now;
    const reason = isQuotaOrAuth ? 'quota limit reached' : 'temporary network issue';
    console.log(
      `[Redis] Using local persistent store (${reason}; next remote check in ${Math.round(
        duration / 60_000,
      )}m).`,
    );
  }
}

function createResilientRedisProxy(primary: Redis, fallback: FileBackedRedis): Redis {
  const runMethod = async (method: string, args: unknown[]): Promise<unknown> => {
    const fallbackFn = (fallback as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method];
    const primaryFn = (primary as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method];

    if (Date.now() < upstashCooldownUntil || typeof primaryFn !== 'function') {
      return fallbackFn.apply(fallback, args);
    }

    try {
      const result = await primaryFn.apply(primary, args);
      if (REDIS_MUTATING_METHODS.has(method)) {
        Promise.resolve(fallbackFn.apply(fallback, args)).catch(() => {
          // Keep fallback warm quietly
        });
      }
      return result;
    } catch (err) {
      const {shouldFailover, isQuotaOrAuth} = classifyUpstashError(err);
      if (!shouldFailover) {
        throw err;
      }
      tripUpstashFailover(err, isQuotaOrAuth);
      return fallbackFn.apply(fallback, args);
    }
  };

  const proxy: Record<string, unknown> = {};
  for (const method of REDIS_COMMAND_METHODS) {
    proxy[method] = (...args: unknown[]) => runMethod(method, args);
  }

  proxy.pipeline = () => {
    const ops: Array<{method: string; args: unknown[]}> = [];
    const chain: Record<string, unknown> = {};

    for (const method of REDIS_COMMAND_METHODS) {
      chain[method] = (...args: unknown[]) => {
        ops.push({method, args});
        return chain;
      };
    }

    const runPipelineOn = (target: unknown): Promise<unknown[]> => {
      const pipe = (target as {pipeline: () => Record<string, (...a: unknown[]) => unknown>}).pipeline();
      for (const op of ops) {
        const fn = pipe[op.method];
        if (typeof fn === 'function') {
          fn.apply(pipe, op.args);
        }
      }
      return (pipe.exec as () => Promise<unknown[]>)();
    };

    chain.exec = async <T extends unknown[] = unknown[]>(): Promise<T> => {
      if (ops.length === 0) {
        return [] as unknown as T;
      }
      if (Date.now() < upstashCooldownUntil) {
        return (await runPipelineOn(fallback)) as T;
      }

      try {
        const results = await runPipelineOn(primary);
        if (Array.isArray(results)) {
          for (const item of results) {
            if (item instanceof Error) {
              const classified = classifyUpstashError(item);
              if (classified.shouldFailover) {
                tripUpstashFailover(item, classified.isQuotaOrAuth);
                return (await runPipelineOn(fallback)) as T;
              }
            }
          }
        }
        const hasMutating = ops.some((op) => REDIS_MUTATING_METHODS.has(op.method));
        if (hasMutating) {
          const mutatingPipe = fallback.pipeline();
          for (const op of ops) {
            if (REDIS_MUTATING_METHODS.has(op.method)) {
              const fn = (mutatingPipe as unknown as Record<string, (...a: unknown[]) => unknown>)[op.method];
              if (typeof fn === 'function') {
                fn.apply(mutatingPipe, op.args);
              }
            }
          }
          mutatingPipe.exec().catch(() => {
            // Keep fallback warm quietly
          });
        }
        return results as T;
      } catch (err) {
        const {shouldFailover, isQuotaOrAuth} = classifyUpstashError(err);
        if (!shouldFailover) {
          throw err;
        }
        tripUpstashFailover(err, isQuotaOrAuth);
        return (await runPipelineOn(fallback)) as T;
      }
    };

    return chain;
  };

  return proxy as unknown as Redis;
}

export function isUpstashConfigured(): boolean {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim() || '';
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim() || '';
  return Boolean(url && token);
}

export function getRedisBackendStatus(): 'upstash-redis' | 'local-redis-fallback' {
  if (!isUpstashConfigured() || Date.now() < upstashCooldownUntil) {
    return 'local-redis-fallback';
  }
  return 'upstash-redis';
}

export function getRedis(): Redis {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim() || '';
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim() || '';
  const fallback = getLocalRedisFallback();
  if (!url || !token) {
    return fallback as unknown as Redis;
  }
  if (!upstashRedisInstance) {
    upstashRedisInstance = new Redis({url, token});
  }
  if (!resilientRedisProxy) {
    resilientRedisProxy = createResilientRedisProxy(upstashRedisInstance, fallback);
  }
  return resilientRedisProxy;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length === 2) {
    const [salt, expectedHex] = parts;
    if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) {
      return false;
    }
    try {
      const derived = crypto.scryptSync(password, salt, 64);
      const expected = Buffer.from(expectedHex, 'hex');
      if (derived.length !== expected.length) {
        return false;
      }
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }
  if (parts.length === 3 && parts[0] === 'pbkdf2') {
    const [, saltHex, expectedHex] = parts;
    if (!saltHex || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) {
      return false;
    }
    try {
      const derived = crypto.pbkdf2Sync(password, saltHex, 100_000, 32, 'sha256');
      const expected = Buffer.from(expectedHex, 'hex');
      if (derived.length !== expected.length) {
        return false;
      }
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }
  return false;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

function asString(val: unknown, fallback = ''): string {
  if (val === null || val === undefined) return fallback;
  return String(val);
}

function asOptionalString(val: unknown): string | undefined {
  if (val === null || val === undefined) return undefined;
  const s = String(val).trim();
  return s ? s : undefined;
}

function asNonNegativeInt(val: unknown, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function safeJsonParse<T>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') return raw as T;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      return null;
    }
  }
  return null;
}

function hydrateUserRecord(raw: Record<string, unknown> | null): RedisUserRecord | null {
  if (!raw || Object.keys(raw).length === 0) {
    return null;
  }
  const email = normalizeEmail(asString(raw.email));
  const id = asString(raw.id);
  const passwordHash = asString(raw.passwordHash);
  if (!email || !id) {
    return null;
  }
  const name = asString(raw.name || raw.fullName || email.split('@')[0] || 'User');
  const fullName = asString(raw.fullName || raw.name || name);
  const username = normalizeUsername(
    asString(raw.username || email.split('@')[0] || email),
  );
  const role: UserRole = raw.role === 'admin' ? 'admin' : 'user';
  const status: UserStatus =
    raw.status === 'pending' ||
    raw.status === 'rejected' ||
    raw.status === 'suspended' ||
    raw.status === 'disabled'
      ? raw.status
      : 'approved';
  const createdAt = asString(raw.createdAt, new Date().toISOString());
  const updatedAt = asString(raw.updatedAt, createdAt);

  return {
    id,
    name,
    fullName,
    email,
    username,
    storeBranch: asOptionalString(raw.storeBranch),
    passwordHash,
    role,
    status,
    createdAt,
    updatedAt,
    lastLoginAt: asOptionalString(raw.lastLoginAt),
    lastUsedAt: asOptionalString(raw.lastUsedAt),
    signInCount: asNonNegativeInt(raw.signInCount, 0),
    useCount: asNonNegativeInt(raw.useCount, 0),
    adminResetRequested:
      raw.adminResetRequested === true ||
      raw.adminResetRequested === 'true' ||
      raw.adminResetRequested === '1' ||
      raw.adminResetRequested === 1,
    adminResetRequestedAt: asOptionalString(raw.adminResetRequestedAt),
    resetRequestNote: asOptionalString(raw.resetRequestNote),
    recoveryCodeHash: asOptionalString(raw.recoveryCodeHash),
    recoveryCodeExpiresAt: asOptionalString(raw.recoveryCodeExpiresAt),
    subscriptionStatus:
      raw.subscriptionStatus === 'trial' ||
      raw.subscriptionStatus === 'active' ||
      raw.subscriptionStatus === 'expired' ||
      raw.subscriptionStatus === 'exempt'
        ? raw.subscriptionStatus
        : undefined,
    trialStartedAt: asOptionalString(raw.trialStartedAt),
    trialExpiresAt: asOptionalString(raw.trialExpiresAt),
    trialTermsAcceptedAt: asOptionalString(raw.trialTermsAcceptedAt),
    subscriptionActivatedAt: asOptionalString(raw.subscriptionActivatedAt),
    subscriptionPaymentRequested:
      raw.subscriptionPaymentRequested === true ||
      raw.subscriptionPaymentRequested === 'true' ||
      raw.subscriptionPaymentRequested === '1' ||
      raw.subscriptionPaymentRequested === 1,
    subscriptionPaymentRef: asOptionalString(raw.subscriptionPaymentRef),
    subscriptionPaymentRequestedAt: asOptionalString(raw.subscriptionPaymentRequestedAt),
    phoneNumber: asOptionalString(raw.phoneNumber),
    subscriptionStartDate: asOptionalString(raw.subscriptionStartDate),
    subscriptionEndDate: asOptionalString(raw.subscriptionEndDate),
    momoPaymentNumber:
      asOptionalString(raw.momoPaymentNumber),
    momoNetwork:
      raw.momoNetwork === 'MTN' || raw.momoNetwork === 'Telecel' || raw.momoNetwork === 'AT'
        ? raw.momoNetwork
        : undefined,
    paystackReference: asOptionalString(raw.paystackReference),
  };
}

function serializeUserHashFields(user: RedisUserRecord): Record<string, string | number> {
  return {
    id: user.id,
    name: user.name,
    fullName: user.fullName,
    email: user.email,
    username: user.username,
    storeBranch: user.storeBranch ?? '',
    passwordHash: user.passwordHash,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastLoginAt: user.lastLoginAt ?? '',
    lastUsedAt: user.lastUsedAt ?? '',
    signInCount: user.signInCount ?? 0,
    useCount: user.useCount ?? 0,
    adminResetRequested: user.adminResetRequested ? '1' : '0',
    adminResetRequestedAt: user.adminResetRequestedAt ?? '',
    resetRequestNote: user.resetRequestNote ?? '',
    recoveryCodeHash: user.recoveryCodeHash ?? '',
    recoveryCodeExpiresAt: user.recoveryCodeExpiresAt ?? '',
    subscriptionStatus: user.subscriptionStatus ?? '',
    trialStartedAt: user.trialStartedAt ?? '',
    trialExpiresAt: user.trialExpiresAt ?? '',
    trialTermsAcceptedAt: user.trialTermsAcceptedAt ?? '',
    subscriptionActivatedAt: user.subscriptionActivatedAt ?? '',
    subscriptionPaymentRequested: user.subscriptionPaymentRequested ? '1' : '0',
    subscriptionPaymentRef: user.subscriptionPaymentRef ?? '',
    subscriptionPaymentRequestedAt: user.subscriptionPaymentRequestedAt ?? '',
    phoneNumber: user.phoneNumber ?? '',
    subscriptionStartDate: user.subscriptionStartDate ?? '',
    subscriptionEndDate: user.subscriptionEndDate ?? '',
    momoPaymentNumber: user.momoPaymentNumber ?? '',
    momoNetwork: user.momoNetwork ?? '',
    paystackReference: user.paystackReference ?? '',
  };
}

export function evaluateUserTrialAccess(
  user: RedisUserRecord,
  nowMs = Date.now(),
): {
  hasAccess: boolean;
  effectiveStatus: SubscriptionStatus;
  isTrialExpired: boolean;
  trialDaysRemaining?: number;
} {
  // Admins, exempt accounts, and legacy accounts (without trial metadata) retain full access
  if (
    user.role === 'admin' ||
    user.subscriptionStatus === 'exempt' ||
    !user.subscriptionStatus
  ) {
    return {
      hasAccess: true,
      effectiveStatus: user.subscriptionStatus || 'exempt',
      isTrialExpired: false,
      trialDaysRemaining: undefined,
    };
  }

  if (user.subscriptionStatus === 'active') {
    if (user.subscriptionEndDate) {
      const todayStr = new Date(nowMs).toISOString().slice(0, 10);
      if (user.subscriptionEndDate < todayStr) {
        return {
          hasAccess: false,
          effectiveStatus: 'expired',
          isTrialExpired: true,
          trialDaysRemaining: 0,
        };
      }
    }
    return {
      hasAccess: true,
      effectiveStatus: 'active',
      isTrialExpired: false,
      trialDaysRemaining: undefined,
    };
  }

  if (user.subscriptionStatus === 'expired') {
    return {
      hasAccess: false,
      effectiveStatus: 'expired',
      isTrialExpired: true,
      trialDaysRemaining: 0,
    };
  }

  const expiresMs = user.trialExpiresAt ? Date.parse(user.trialExpiresAt) : Number.NaN;
  if (!Number.isFinite(expiresMs)) {
    return {
      hasAccess: true,
      effectiveStatus: 'trial',
      isTrialExpired: false,
      trialDaysRemaining: 30,
    };
  }

  if (nowMs >= expiresMs) {
    return {
      hasAccess: false,
      effectiveStatus: 'expired',
      isTrialExpired: true,
      trialDaysRemaining: 0,
    };
  }

  const daysRemaining = Math.max(1, Math.ceil((expiresMs - nowMs) / (24 * 60 * 60 * 1000)));
  return {
    hasAccess: true,
    effectiveStatus: 'trial',
    isTrialExpired: false,
    trialDaysRemaining: daysRemaining,
  };
}

export function toPublicUser(user: RedisUserRecord): AuthUser {
  const signInCount =
    typeof user.signInCount === 'number' ? user.signInCount : user.lastLoginAt ? 1 : 0;
  const useCount = typeof user.useCount === 'number' ? user.useCount : signInCount;
  const trialEval = evaluateUserTrialAccess(user);
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    fullName: user.fullName || user.name,
    storeBranch: user.storeBranch,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastLoginAt: user.lastLoginAt,
    lastUsedAt: user.lastUsedAt || user.lastLoginAt,
    signInCount,
    useCount,
    hasSignedInBefore: Boolean(user.lastLoginAt || signInCount > 0),
    adminResetRequested: Boolean(user.adminResetRequested),
    adminResetRequestedAt: user.adminResetRequestedAt,
    resetRequestNote: user.resetRequestNote,
    subscriptionStatus: trialEval.effectiveStatus,
    trialStartedAt: user.trialStartedAt,
    trialExpiresAt: user.trialExpiresAt,
    trialTermsAcceptedAt: user.trialTermsAcceptedAt,
    trialDaysRemaining: trialEval.trialDaysRemaining,
    isTrialExpired: trialEval.isTrialExpired,
    subscriptionActivatedAt: user.subscriptionActivatedAt,
    subscriptionPaymentRequested: Boolean(user.subscriptionPaymentRequested),
    subscriptionPaymentRef: user.subscriptionPaymentRef,
    subscriptionPaymentRequestedAt: user.subscriptionPaymentRequestedAt,
    phoneNumber: user.phoneNumber,
    signupDate: (user.trialStartedAt || user.createdAt || '').slice(0, 10) || undefined,
    trialEndDate: (user.trialExpiresAt || '').slice(0, 10) || undefined,
    subscriptionStartDate: user.subscriptionStartDate || null,
    subscriptionEndDate: user.subscriptionEndDate || null,
    momoPaymentNumber: user.momoPaymentNumber,
    momoNetwork: user.momoNetwork,
    paystackReference: user.paystackReference,
  };
}

// --- Users in Redis (user:{email}) ---

export async function userExistsByEmail(email: string): Promise<boolean> {
  const norm = normalizeEmail(email);
  if (!norm) return false;
  const count = await getRedis().exists(`user:${norm}`);
  return count > 0;
}

export async function getUserByEmail(email: string): Promise<RedisUserRecord | null> {
  const norm = normalizeEmail(email);
  if (!norm) return null;
  const raw = await getRedis().hgetall<Record<string, unknown>>(`user:${norm}`);
  return hydrateUserRecord(raw);
}

export async function getUserByUsername(username: string): Promise<RedisUserRecord | null> {
  const norm = normalizeUsername(username);
  if (!norm) return null;
  const email = await getRedis().get<string>(`user:username:${norm}`);
  if (!email) return null;
  return getUserByEmail(email);
}

export async function getUserById(id: string): Promise<RedisUserRecord | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const email = await getRedis().get<string>(`user:id:${cleanId}`);
  if (email) {
    return getUserByEmail(email);
  }
  const all = await listAllUsers();
  return all.find((u) => u.id === cleanId) ?? null;
}

export async function getUserByIdentifier(identifier: string): Promise<RedisUserRecord | null> {
  const clean = identifier.trim().toLowerCase();
  if (!clean) return null;
  const byEmail = await getUserByEmail(clean);
  if (byEmail) return byEmail;
  const byUsername = await getUserByUsername(clean);
  if (byUsername) return byUsername;

  const digits = clean.replace(/\D/g, '');
  const normalizedPhone =
    digits.startsWith('233') && digits.length === 12 ? `0${digits.slice(3)}` : digits;
  if (normalizedPhone && /^0[1-9]\d{8}$/.test(normalizedPhone)) {
    const byPhoneEmail = await getUserByEmail(`${normalizedPhone}@gh.demaadi.local`);
    if (byPhoneEmail) return byPhoneEmail;
    const byPhoneUser = await getUserByUsername(normalizedPhone);
    if (byPhoneUser) return byPhoneUser;
    const all = await listAllUsers().catch(() => []);
    const phoneMatch = all.find((u) => u.phoneNumber === normalizedPhone);
    if (phoneMatch) return phoneMatch;
  }

  return getUserByEmail(`${clean}@demaadi.local`);
}

export async function countUsers(): Promise<number> {
  return getRedis().scard('users:emails');
}

export async function listAllUsers(): Promise<RedisUserRecord[]> {
  const redis = getRedis();
  const emails = await redis.smembers('users:emails');
  if (!Array.isArray(emails) || emails.length === 0) {
    return [];
  }
  const pipeline = redis.pipeline();
  for (const email of emails) {
    pipeline.hgetall(`user:${normalizeEmail(String(email))}`);
  }
  const results = await pipeline.exec<Array<Record<string, unknown> | null>>();
  const users: RedisUserRecord[] = [];
  for (const row of results) {
    const hydrated = hydrateUserRecord(row);
    if (hydrated) {
      users.push(hydrated);
    }
  }
  return users;
}

function flushLocalAuthStore(throwOnFailure = true): void {
  const fallback = getLocalRedisFallback();
  if (!isUpstashConfigured() || Date.now() < upstashCooldownUntil) {
    if (throwOnFailure) {
      fallback.flushSyncOrThrow();
    } else {
      fallback.flushSync();
    }
    return;
  }
  fallback.flushSync();
}

export async function saveNewUser(user: RedisUserRecord): Promise<RedisUserRecord> {
  const redis = getRedis();
  const normEmail = normalizeEmail(user.email);
  const normUsername = normalizeUsername(user.username);
  const cleanRecord: RedisUserRecord = {
    ...user,
    email: normEmail,
    username: normUsername,
  };

  const pipeline = redis.pipeline();
  pipeline.hset(`user:${normEmail}`, serializeUserHashFields(cleanRecord));
  pipeline.sadd('users:emails', normEmail);
  pipeline.set(`user:id:${cleanRecord.id}`, normEmail);
  if (normUsername) {
    pipeline.set(`user:username:${normUsername}`, normEmail);
  }
  if (cleanRecord.storeBranch) {
    pipeline.sadd('branches:set', cleanRecord.storeBranch);
  }
  await pipeline.exec();
  flushLocalAuthStore(true);
  return cleanRecord;
}

export async function updateExistingUser(
  previousUser: RedisUserRecord,
  nextUser: RedisUserRecord,
): Promise<RedisUserRecord> {
  const redis = getRedis();
  const prevEmail = normalizeEmail(previousUser.email);
  const nextEmail = normalizeEmail(nextUser.email);
  const prevUsername = normalizeUsername(previousUser.username);
  const nextUsername = normalizeUsername(nextUser.username);
  const cleanRecord: RedisUserRecord = {
    ...nextUser,
    email: nextEmail,
    username: nextUsername,
  };

  const pipeline = redis.pipeline();
  if (prevEmail !== nextEmail) {
    pipeline.del(`user:${prevEmail}`);
    pipeline.srem('users:emails', prevEmail);
  }
  if (prevUsername && prevUsername !== nextUsername) {
    pipeline.del(`user:username:${prevUsername}`);
  }
  pipeline.hset(`user:${nextEmail}`, serializeUserHashFields(cleanRecord));
  pipeline.sadd('users:emails', nextEmail);
  pipeline.set(`user:id:${cleanRecord.id}`, nextEmail);
  if (nextUsername) {
    pipeline.set(`user:username:${nextUsername}`, nextEmail);
  }
  if (cleanRecord.storeBranch) {
    pipeline.sadd('branches:set', cleanRecord.storeBranch);
  }
  await pipeline.exec();
  flushLocalAuthStore(true);
  return cleanRecord;
}

export async function deleteUserRecord(target: RedisUserRecord): Promise<void> {
  const redis = getRedis();
  const normEmail = normalizeEmail(target.email);
  const normUsername = normalizeUsername(target.username);
  await revokeAllUserSessionsRedis(normEmail);
  const pipeline = redis.pipeline();
  pipeline.del(`user:${normEmail}`);
  pipeline.srem('users:emails', normEmail);
  pipeline.del(`user:id:${target.id}`);
  if (normUsername) {
    pipeline.del(`user:username:${normUsername}`);
  }
  await pipeline.exec();
  flushLocalAuthStore(true);
}

// --- Sessions in Redis (session:{token} -> email, TTL 7 days) ---

export async function createSession(email: string): Promise<{token: string; expiresAt: string}> {
  const normEmail = normalizeEmail(email);
  const token = crypto.randomBytes(32).toString('hex');
  const key = `session:${token}`;
  const setKey = `user:sessions:${normEmail}`;
  const redis = getRedis();
  const pipeline = redis.pipeline();
  pipeline.set(key, normEmail, {ex: SESSION_TTL_SECONDS});
  pipeline.sadd(setKey, token);
  pipeline.expire(setKey, SESSION_TTL_SECONDS * 2);
  await pipeline.exec();
  if (isUpstashConfigured()) {
    try {
      const fb = getLocalRedisFallback();
      await fb.set(key, normEmail, {ex: SESSION_TTL_SECONDS});
      await fb.sadd(setKey, token);
      await fb.expire(setKey, SESSION_TTL_SECONDS * 2);
    } catch {
      // Non-fatal fallback mirror failure
    }
  }
  flushLocalAuthStore(true);
  return {
    token,
    expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString(),
  };
}

export async function getSessionEmail(token: string): Promise<string | null> {
  const cleanToken = token.trim();
  if (!cleanToken) return null;
  const key = `session:${cleanToken}`;
  const email = await getRedis().get<string>(key);
  if (email) {
    return normalizeEmail(String(email));
  }
  if (isUpstashConfigured()) {
    try {
      const fallbackEmail = await getLocalRedisFallback().get<string>(key);
      if (fallbackEmail) {
        return normalizeEmail(String(fallbackEmail));
      }
    } catch {
      // Non-fatal fallback read failure
    }
  }
  return null;
}

export async function refreshSession(token: string): Promise<void> {
  const cleanToken = token.trim();
  if (!cleanToken) return;
  const key = `session:${cleanToken}`;
  await getRedis().expire(key, SESSION_TTL_SECONDS);
  if (isUpstashConfigured()) {
    try {
      await getLocalRedisFallback().expire(key, SESSION_TTL_SECONDS);
    } catch {
      // Non-fatal fallback mirror failure
    }
  }
  flushLocalAuthStore(false);
}

export async function deleteSession(token: string): Promise<void> {
  const cleanToken = token.trim();
  if (!cleanToken) return;
  const key = `session:${cleanToken}`;
  const email = await getSessionEmail(cleanToken).catch(() => null);
  await getRedis().del(key);
  if (email) {
    await getRedis().srem(`user:sessions:${email}`, cleanToken).catch(() => {});
  }
  if (isUpstashConfigured()) {
    try {
      const fb = getLocalRedisFallback();
      await fb.del(key);
      if (email) await fb.srem(`user:sessions:${email}`, cleanToken);
    } catch {
      // Non-fatal fallback mirror failure
    }
  }
  flushLocalAuthStore(true);
}

export async function revokeAllUserSessionsRedis(
  email: string,
  exceptToken?: string,
): Promise<void> {
  const normEmail = normalizeEmail(email);
  if (!normEmail) return;
  const setKey = `user:sessions:${normEmail}`;
  const redis = getRedis();
  const fb = getLocalRedisFallback();
  const tokens = new Set<string>();

  try {
    const remoteTokens = await redis.smembers(setKey);
    if (Array.isArray(remoteTokens)) {
      for (const t of remoteTokens) {
        if (t) tokens.add(String(t));
      }
    }
  } catch {
    // Ignore read failure on primary set
  }

  if (isUpstashConfigured()) {
    try {
      const fbTokens = await fb.smembers(setKey);
      if (Array.isArray(fbTokens)) {
        for (const t of fbTokens) {
          if (t) tokens.add(String(t));
        }
      }
    } catch {
      // Non-fatal fallback read failure
    }
  }

  const keepToken = exceptToken?.trim() || '';
  const toDelete = Array.from(tokens).filter((t) => t !== keepToken);
  if (toDelete.length > 0) {
    const pipe = redis.pipeline();
    for (const t of toDelete) {
      pipe.del(`session:${t}`);
      pipe.srem(setKey, t);
    }
    await pipe.exec();
    if (isUpstashConfigured()) {
      try {
        for (const t of toDelete) {
          await fb.del(`session:${t}`);
          await fb.srem(setKey, t);
        }
      } catch {
        // Non-fatal fallback mirror failure
      }
    }
  }
  if (!keepToken) {
    await redis.del(setKey).catch(() => {});
    if (isUpstashConfigured()) {
      await fb.del(setKey).catch(() => {});
    }
  }
  flushLocalAuthStore(true);
}

export async function reindexSessionEmail(
  token: string,
  oldEmail: string,
  newEmail: string,
): Promise<void> {
  const cleanToken = token.trim();
  const prev = normalizeEmail(oldEmail);
  const next = normalizeEmail(newEmail);
  if (!cleanToken || !next) return;
  const redis = getRedis();
  const pipe = redis.pipeline();
  pipe.set(`session:${cleanToken}`, next, {ex: SESSION_TTL_SECONDS});
  if (prev && prev !== next) {
    pipe.srem(`user:sessions:${prev}`, cleanToken);
  }
  pipe.sadd(`user:sessions:${next}`, cleanToken);
  pipe.expire(`user:sessions:${next}`, SESSION_TTL_SECONDS * 2);
  await pipe.exec();
  if (isUpstashConfigured()) {
    try {
      const fb = getLocalRedisFallback();
      await fb.set(`session:${cleanToken}`, next, {ex: SESSION_TTL_SECONDS});
      if (prev && prev !== next) {
        await fb.srem(`user:sessions:${prev}`, cleanToken);
      }
      await fb.sadd(`user:sessions:${next}`, cleanToken);
      await fb.expire(`user:sessions:${next}`, SESSION_TTL_SECONDS * 2);
    } catch {
      // Non-fatal fallback mirror failure
    }
  }
  flushLocalAuthStore(true);
}

// --- App Data Collections in Redis (Hash + List of IDs) ---
// Collections: products, sales, expenses, customers, staff, officers

export function isAppCollectionName(value: string): value is AppCollectionName {
  return (APP_COLLECTIONS as readonly string[]).includes(value);
}

export async function listCollectionItems<T extends AppEntityRecord = AppEntityRecord>(
  collection: AppCollectionName,
): Promise<T[]> {
  const redis = getRedis();
  const [ids, hashMap] = await Promise.all([
    redis.lrange<string>(`${collection}:ids`, 0, -1),
    redis.hgetall<Record<string, unknown>>(collection),
  ]);

  if (!hashMap || Object.keys(hashMap).length === 0) {
    return [];
  }

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(ids)) {
    for (const rawId of ids) {
      const id = String(rawId);
      if (id && !seen.has(id) && Object.prototype.hasOwnProperty.call(hashMap, id)) {
        seen.add(id);
        orderedIds.push(id);
      }
    }
  }
  for (const key of Object.keys(hashMap)) {
    if (!seen.has(key)) {
      seen.add(key);
      orderedIds.push(key);
    }
  }

  const items: T[] = [];
  for (const id of orderedIds) {
    const parsed = safeJsonParse<T>(hashMap[id]);
    if (parsed && typeof parsed === 'object') {
      items.push(parsed);
    }
  }
  return items;
}

export async function getCollectionItem<T extends AppEntityRecord = AppEntityRecord>(
  collection: AppCollectionName,
  id: string,
): Promise<T | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const raw = await getRedis().hget<unknown>(collection, cleanId);
  return safeJsonParse<T>(raw);
}

export async function saveCollectionItem<T extends AppEntityRecord = AppEntityRecord>(
  collection: AppCollectionName,
  input: Omit<T, 'id' | 'createdAt' | 'updatedAt'> & {
    id?: string;
    createdAt?: string;
    updatedAt?: string;
  },
): Promise<T> {
  const redis = getRedis();
  const id = (input.id || crypto.randomUUID()).trim();
  const existing = await getCollectionItem<T>(collection, id);
  const now = new Date().toISOString();

  const record = {
    ...(existing ?? {}),
    ...input,
    id,
    createdAt: existing?.createdAt || input.createdAt || now,
    updatedAt: now,
  } as T;

  const existingIds = await redis.lrange<string>(`${collection}:ids`, 0, -1);
  const hasIdInList = Array.isArray(existingIds) && existingIds.some((itemId) => String(itemId) === id);

  const pipeline = redis.pipeline();
  pipeline.hset(collection, {[id]: JSON.stringify(record)});
  if (!hasIdInList) {
    pipeline.rpush(`${collection}:ids`, id);
  }
  await pipeline.exec();
  return record;
}

export async function deleteCollectionItem(
  collection: AppCollectionName,
  id: string,
): Promise<boolean> {
  const cleanId = id.trim();
  if (!cleanId) return false;
  const redis = getRedis();
  const existed = await redis.hexists(collection, cleanId);
  const pipeline = redis.pipeline();
  pipeline.hdel(collection, cleanId);
  pipeline.lrem(`${collection}:ids`, 0, cleanId);
  await pipeline.exec();
  return existed > 0;
}

export async function getCollectionsSummary(): Promise<Record<AppCollectionName, number>> {
  const redis = getRedis();
  const pipeline = redis.pipeline();
  for (const collection of APP_COLLECTIONS) {
    pipeline.hlen(collection);
  }
  const counts = await pipeline.exec<number[]>();
  const summary: Record<AppCollectionName, number> = {
    products: 0,
    sales: 0,
    expenses: 0,
    customers: 0,
    staff: 0,
    officers: 0,
  };
  APP_COLLECTIONS.forEach((collection, index) => {
    summary[collection] = Math.max(0, Number(counts[index]) || 0);
  });
  return summary;
}

// --- Branches ---

let cachedBranchesResult: {branches: string[]; expiresAt: number} | null = null;

export async function listKnownBranches(): Promise<string[]> {
  if (cachedBranchesResult && Date.now() < cachedBranchesResult.expiresAt) {
    return [...cachedBranchesResult.branches];
  }
  const redis = getRedis();
  const stored = await redis.smembers('branches:set');
  const merged = [...DEFAULT_STORE_BRANCHES];
  if (Array.isArray(stored)) {
    for (const raw of stored) {
      const clean = resolveKnownOrCustomBranch(raw);
      if (clean && !merged.some((b) => b.toLowerCase() === clean.toLowerCase())) {
        merged.push(clean);
      }
    }
  }
  cachedBranchesResult = {branches: merged, expiresAt: Date.now() + 60_000};
  return [...merged];
}

export async function registerKnownBranch(branchName: unknown): Promise<string> {
  const clean = resolveKnownOrCustomBranch(branchName);
  if (!clean) return '';
  const branches = await listKnownBranches();
  const canonical =
    branches.find((b) => b.toLowerCase() === clean.toLowerCase()) || clean;
  await getRedis().sadd('branches:set', canonical);
  cachedBranchesResult = null;
  return canonical;
}

// --- Barcodes in Redis ---

function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isDistinctBarcode(candidate: string, itemCode: string): boolean {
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
  if (
    strippedCandidate &&
    strippedCandidate === strippedItemCode &&
    Math.max(normCandidate.length, normItemCode.length) < 8
  ) {
    return false;
  }
  return true;
}

export async function registerItemBarcodesInRedis(
  itemCode: string,
  candidates: string[],
): Promise<boolean> {
  const normItem = normalizeCode(itemCode);
  if (!normItem || !BARCODE_PATTERN.test(normItem)) {
    return false;
  }

  const redis = getRedis();
  const existingRaw = await redis.hget<unknown>('barcodes:by_item', normItem);
  const parsedExisting = safeJsonParse<string[]>(existingRaw);
  const existing = Array.isArray(parsedExisting) ? parsedExisting : [];
  const merged = [...existing];
  const newCodeMappings: Record<string, string> = {};
  let changed = false;

  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const normBc = normalizeCode(raw);
    if (!isDistinctBarcode(normBc, normItem)) continue;
    if (!merged.includes(normBc)) {
      merged.push(normBc);
      changed = true;
    }
    newCodeMappings[normBc] = normItem;
  }

  if (merged.length > 0 && (changed || Object.keys(newCodeMappings).length > 0)) {
    const pipeline = redis.pipeline();
    if (changed) {
      pipeline.hset('barcodes:by_item', {[normItem]: JSON.stringify(merged)});
    }
    if (Object.keys(newCodeMappings).length > 0) {
      pipeline.hset('barcodes:by_code', newCodeMappings);
    }
    await pipeline.exec();
  }

  return changed;
}

export async function resolveMappedItemCodeFromRedis(rawQuery: string): Promise<string | null> {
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

  const redis = getRedis();
  const pipeline = redis.pipeline();
  for (const candidate of candidates) {
    pipeline.hget('barcodes:by_code', candidate);
  }
  const results = await pipeline.exec<Array<string | null>>();
  for (const mapped of results) {
    if (mapped) {
      return normalizeCode(String(mapped));
    }
  }
  return null;
}

export async function getItemBarcodesFromRedis(itemCode: string): Promise<string[]> {
  const normItem = normalizeCode(itemCode);
  if (!normItem) return [];
  const stripped = normItem.replace(/^0+/, '');
  const keys = stripped && stripped !== normItem ? [normItem, stripped] : [normItem];

  const redis = getRedis();
  const pipeline = redis.pipeline();
  for (const k of keys) {
    pipeline.hget('barcodes:by_item', k);
    pipeline.hget('products', k);
  }
  const results = await pipeline.exec<unknown[]>();

  const combined: string[] = [];
  const pushValid = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const norm = normalizeCode(raw);
    if (isDistinctBarcode(norm, normItem) && !combined.includes(norm)) {
      combined.push(norm);
    }
  };

  for (let i = 0; i < keys.length; i += 1) {
    const barcodeList = safeJsonParse<string[]>(results[i * 2]);
    if (Array.isArray(barcodeList)) {
      for (const b of barcodeList) pushValid(b);
    }
    const productRec = safeJsonParse<AppEntityRecord>(results[i * 2 + 1]);
    if (productRec && typeof productRec === 'object') {
      pushValid(productRec.barcode);
      if (Array.isArray(productRec.barcodes)) {
        for (const b of productRec.barcodes) pushValid(b);
      }
    }
  }

  return combined;
}

export async function findProductByCodeOrBarcodeInRedis(
  rawQuery: string,
): Promise<AppEntityRecord | null> {
  const norm = normalizeCode(rawQuery);
  if (!norm) return null;

  const candidates = [norm];
  const stripped = norm.replace(/^0+/, '');
  if (stripped && !candidates.includes(stripped)) {
    candidates.push(stripped);
  }
  if (/^\d{12}$/.test(norm)) {
    candidates.push(`0${norm}`);
  } else if (/^0\d{12}$/.test(norm)) {
    candidates.push(norm.slice(1));
  }

  for (const candidate of candidates) {
    const direct = await getCollectionItem('products', candidate);
    if (direct) {
      return direct;
    }
  }

  const mappedCode = await resolveMappedItemCodeFromRedis(norm);
  if (mappedCode) {
    const mappedProduct = await getCollectionItem('products', mappedCode);
    if (mappedProduct) {
      return mappedProduct;
    }
  }

  const allProducts = await listCollectionItems('products');
  const candidateSet = new Set(candidates);
  for (const product of allProducts) {
    const prodCode = normalizeCode(product.code || product.id || '');
    const prodStripped = prodCode.replace(/^0+/, '');
    if (
      (prodCode && candidateSet.has(prodCode)) ||
      (prodStripped && candidateSet.has(prodStripped))
    ) {
      return product;
    }
    if (product.barcode && candidateSet.has(normalizeCode(product.barcode))) {
      return product;
    }
    if (
      Array.isArray(product.barcodes) &&
      product.barcodes.some((bc) => typeof bc === 'string' && candidateSet.has(normalizeCode(bc)))
    ) {
      return product;
    }
  }

  return null;
}

export async function getAllBarcodeMappingsFromRedis(): Promise<{
  mappings: Record<string, string[]>;
  totalBarcodes: number;
}> {
  const rawMap = await getRedis().hgetall<Record<string, unknown>>('barcodes:by_item');
  const mappings: Record<string, string[]> = {};
  let totalBarcodes = 0;
  if (!rawMap) {
    return {mappings, totalBarcodes};
  }
  for (const [itemCode, rawList] of Object.entries(rawMap)) {
    const list = safeJsonParse<string[]>(rawList);
    if (Array.isArray(list) && list.length > 0) {
      const cleanList = list.map((b) => normalizeCode(String(b))).filter(Boolean);
      if (cleanList.length > 0) {
        mappings[normalizeCode(itemCode)] = cleanList;
        totalBarcodes += cleanList.length;
      }
    }
  }
  return {mappings, totalBarcodes};
}

// --- Scan History in Redis (replaces localStorage history) ---

function historyKeyForUser(user: Pick<RedisUserRecord, 'email' | 'storeBranch'>): string {
  const scope = (user.storeBranch || user.email || 'default')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `history:${scope || 'default'}`;
}

export async function getScanHistory(
  user: Pick<RedisUserRecord, 'email' | 'storeBranch'>,
): Promise<ScanHistoryEntry[]> {
  const key = historyKeyForUser(user);
  const rawList = await getRedis().lrange<unknown>(key, 0, MAX_HISTORY_ITEMS - 1);
  if (!Array.isArray(rawList)) return [];
  const entries: ScanHistoryEntry[] = [];
  for (const item of rawList) {
    const parsed = safeJsonParse<ScanHistoryEntry>(item);
    if (parsed && parsed.barcode) {
      entries.push(parsed);
    }
  }
  return entries;
}

export async function pushScanHistoryEntry(
  user: Pick<RedisUserRecord, 'email' | 'storeBranch'>,
  entry: ScanHistoryEntry,
): Promise<ScanHistoryEntry[]> {
  const key = historyKeyForUser(user);
  const existing = await getScanHistory(user);
  const filtered = existing.filter((item) => item.barcode !== entry.barcode);
  const next = [entry, ...filtered].slice(0, MAX_HISTORY_ITEMS);

  const redis = getRedis();
  const pipeline = redis.pipeline();
  pipeline.del(key);
  for (const item of next) {
    pipeline.rpush(key, JSON.stringify(item));
  }
  await pipeline.exec();
  return next;
}

export async function clearScanHistory(
  user: Pick<RedisUserRecord, 'email' | 'storeBranch'>,
): Promise<void> {
  await getRedis().del(historyKeyForUser(user));
}

// --- Connected Devices, Usage, Shop Reports & Rate Limiting in Redis ---

const DEVICE_TOUCH_CACHE_TTL_MS = 5 * 60_000;
const deviceTouchMemory = new Map<string, number>();

export async function recordConnectedDeviceInRedis(
  deviceInfo: {
    id: string;
    macAddress?: string;
    deviceType: 'mac' | 'device_id';
  } | null,
  user?: Pick<RedisUserRecord, 'username' | 'storeBranch'>,
): Promise<void> {
  if (!deviceInfo) return;
  const branch = user?.storeBranch ? resolveKnownOrCustomBranch(user.storeBranch) : '';
  const username = user?.username || '';
  const touchKey = `${deviceInfo.id}|${username}|${branch}|${deviceInfo.macAddress || ''}`;
  const lastTouch = deviceTouchMemory.get(touchKey);
  if (lastTouch && Date.now() - lastTouch < DEVICE_TOUCH_CACHE_TTL_MS) {
    return;
  }
  deviceTouchMemory.set(touchKey, Date.now());
  if (deviceTouchMemory.size > 1000) {
    deviceTouchMemory.clear();
    deviceTouchMemory.set(touchKey, Date.now());
  }

  const redis = getRedis();
  const now = new Date().toISOString();
  const existingRaw = await redis.hget<unknown>('app:devices', deviceInfo.id);
  const existing = safeJsonParse<ConnectedDeviceRecord>(existingRaw);
  const resolvedBranch = branch || existing?.storeBranch;
  const resolvedUsername = username || existing?.lastUsername;

  if (existing) {
    const prevMs = new Date(existing.lastSeenAt).getTime();
    const metadataChanged =
      (username && existing.lastUsername !== username) ||
      (branch && existing.storeBranch !== branch) ||
      (deviceInfo.macAddress && existing.macAddress !== deviceInfo.macAddress);

    if (!metadataChanged && !Number.isNaN(prevMs) && Date.now() - prevMs < 60_000) {
      return;
    }

    const updated: ConnectedDeviceRecord = {
      ...existing,
      macAddress: deviceInfo.macAddress ?? existing.macAddress,
      deviceType: deviceInfo.macAddress ? 'mac' : existing.deviceType,
      lastSeenAt: now,
      lastUsername: resolvedUsername,
      storeBranch: resolvedBranch,
    };
    await redis.hset('app:devices', {[deviceInfo.id]: JSON.stringify(updated)});
    return;
  }

  const deviceCount = await redis.hlen('app:devices');
  if (deviceCount >= MAX_CONNECTED_DEVICES) {
    const oldestId = await redis.lpop<string>('app:devices:ids');
    if (oldestId) {
      await redis.hdel('app:devices', String(oldestId));
    }
  }

  const created: ConnectedDeviceRecord = {
    id: deviceInfo.id,
    macAddress: deviceInfo.macAddress,
    deviceType: deviceInfo.deviceType,
    firstSeenAt: now,
    lastSeenAt: now,
    lastUsername: resolvedUsername,
    storeBranch: resolvedBranch,
  };
  const pipeline = redis.pipeline();
  pipeline.hset('app:devices', {[deviceInfo.id]: JSON.stringify(created)});
  pipeline.rpush('app:devices:ids', deviceInfo.id);
  await pipeline.exec();
}

export async function getConnectedDevicesCount(): Promise<number> {
  return getRedis().hlen('app:devices');
}

export async function getAppUsageSummary(userEmail?: string): Promise<AppUsageStats> {
  const redis = getRedis();
  const [rawUsage, devicesCount, user] = await Promise.all([
    redis.hgetall<Record<string, unknown>>('app:usage'),
    redis.hlen('app:devices'),
    userEmail ? getUserByEmail(userEmail) : Promise.resolve(null),
  ]);

  return {
    totalUses: asNonNegativeInt(rawUsage?.totalUses, 0),
    totalLookups: asNonNegativeInt(rawUsage?.totalLookups, 0),
    totalSignIns: asNonNegativeInt(rawUsage?.totalSignIns, 0),
    connectedDevicesCount: devicesCount,
    userUses: user ? (user.useCount ?? user.signInCount ?? 0) : undefined,
    updatedAt: asString(rawUsage?.updatedAt, new Date(0).toISOString()),
  };
}

export async function recordAppUsageEvent(
  userEmail: string | undefined,
  eventType: 'lookup' | 'signin' | 'sync',
  usesDelta = 1,
  lookupsDelta = 0,
): Promise<AppUsageStats> {
  const redis = getRedis();
  const safeUses = Math.max(0, Math.min(10000, Math.floor(usesDelta)));
  const safeLookups = Math.max(0, Math.min(10000, Math.floor(lookupsDelta)));
  const now = new Date().toISOString();

  const pipeline = redis.pipeline();
  if (safeUses > 0) {
    pipeline.hincrby('app:usage', 'totalUses', safeUses);
  }
  const actualLookups = eventType === 'lookup' ? safeUses : safeLookups;
  if (actualLookups > 0) {
    pipeline.hincrby('app:usage', 'totalLookups', actualLookups);
  }
  if (eventType === 'signin' && safeUses > 0) {
    pipeline.hincrby('app:usage', 'totalSignIns', safeUses);
  }
  pipeline.hset('app:usage', {updatedAt: now});

  if (userEmail && (safeUses > 0 || safeLookups > 0)) {
    const normEmail = normalizeEmail(userEmail);
    pipeline.hincrby(`user:${normEmail}`, 'useCount', safeUses);
    pipeline.hset(`user:${normEmail}`, {lastUsedAt: now});
  }
  await pipeline.exec();

  return getAppUsageSummary(userEmail);
}

export async function recordShopLookupDetail(params: {
  storeBranch?: string;
  itemCode: string;
  itemName: string;
  barcode?: string;
  sellingPrice: string;
  shopQty: string;
  dataSource: LookupDataSource;
  username: string;
}): Promise<void> {
  const canonical = await registerKnownBranch(params.storeBranch || '');
  if (!canonical) return;

  const key = canonical.toLowerCase();
  const redis = getRedis();
  const existingRaw = await redis.hget<unknown>('app:shop_reports', key);
  const existing = safeJsonParse<StoredShopReport>(existingRaw) ?? {
    storeBranch: canonical,
    totalLookups: 0,
    totalBarcodesLinked: 0,
    lastActivityAt: '',
    recentLookups: [],
  };

  const now = new Date().toISOString();
  const entry: ShopLookupEntry = {
    id: `${params.itemCode}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    storeBranch: canonical,
    itemCode: params.itemCode,
    itemName: params.itemName || params.itemCode,
    barcode: params.barcode,
    sellingPrice: params.sellingPrice || '',
    shopQty: params.shopQty || '0',
    dataSource: params.dataSource,
    username: params.username || 'staff',
    checkedAt: now,
  };

  const nextReport: StoredShopReport = {
    storeBranch: canonical,
    totalLookups: existing.totalLookups + 1,
    totalBarcodesLinked: existing.totalBarcodesLinked,
    lastActivityAt: now,
    recentLookups: [
      entry,
      ...existing.recentLookups.filter(
        (prev) => !(prev.itemCode === entry.itemCode && prev.username === entry.username),
      ),
    ].slice(0, MAX_SHOP_RECENT_LOOKUPS),
  };

  await redis.hset('app:shop_reports', {[key]: JSON.stringify(nextReport)});
}

export async function recordShopBarcodeLinkEvent(
  storeBranch: string | undefined,
  count = 1,
): Promise<void> {
  const canonical = await registerKnownBranch(storeBranch || '');
  if (!canonical) return;
  const key = canonical.toLowerCase();
  const redis = getRedis();
  const existingRaw = await redis.hget<unknown>('app:shop_reports', key);
  const existing = safeJsonParse<StoredShopReport>(existingRaw) ?? {
    storeBranch: canonical,
    totalLookups: 0,
    totalBarcodesLinked: 0,
    lastActivityAt: '',
    recentLookups: [],
  };

  const safeCount = Math.max(1, Math.min(500, Math.floor(count)));
  existing.totalBarcodesLinked += safeCount;
  existing.lastActivityAt = new Date().toISOString();
  await redis.hset('app:shop_reports', {[key]: JSON.stringify(existing)});
}

export async function recordOfflineShopLookups(
  storeBranch: string | undefined,
  lookupsDelta: number,
): Promise<void> {
  if (lookupsDelta <= 0) return;
  const canonical = await registerKnownBranch(storeBranch || '');
  if (!canonical) return;
  const key = canonical.toLowerCase();
  const redis = getRedis();
  const existingRaw = await redis.hget<unknown>('app:shop_reports', key);
  const existing = safeJsonParse<StoredShopReport>(existingRaw) ?? {
    storeBranch: canonical,
    totalLookups: 0,
    totalBarcodesLinked: 0,
    lastActivityAt: '',
    recentLookups: [],
  };

  existing.totalLookups += Math.max(0, Math.min(10000, Math.floor(lookupsDelta)));
  existing.lastActivityAt = new Date().toISOString();
  await redis.hset('app:shop_reports', {[key]: JSON.stringify(existing)});
}

export async function getScopedShopReports(
  user: RedisUserRecord,
  requestedBranch?: string,
): Promise<ShopReportsResponse> {
  const redis = getRedis();
  const [branches, rawReports, users, companyUsage] = await Promise.all([
    listKnownBranches(),
    redis.hgetall<Record<string, unknown>>('app:shop_reports'),
    listAllUsers(),
    getAppUsageSummary(user.email),
  ]);

  const shopReportsMap: Record<string, StoredShopReport> = {};
  if (rawReports) {
    for (const [k, rawVal] of Object.entries(rawReports)) {
      const parsed = safeJsonParse<StoredShopReport>(rawVal);
      if (parsed && parsed.storeBranch) {
        shopReportsMap[k] = parsed;
      }
    }
  }

  const isAdmin = user.role === 'admin';
  const userBranch = resolveKnownOrCustomBranch(user.storeBranch || '') || 'Head Office / Unassigned';
  const targetBranchFilter = isAdmin
    ? resolveKnownOrCustomBranch(requestedBranch || '')
    : userBranch;

  const summariesByKey = new Map<string, ShopReportSummary>();

  const ensureSummary = (branchName: string): ShopReportSummary => {
    const key = resolveKnownOrCustomBranch(branchName).toLowerCase();
    const existing = summariesByKey.get(key);
    if (existing) return existing;
    const stored = shopReportsMap[key];
    const next: ShopReportSummary = {
      storeBranch: stored?.storeBranch || branchName,
      userCount: 0,
      approvedUserCount: 0,
      pendingUserCount: 0,
      totalSignIns: 0,
      totalUses: 0,
      totalLookups: stored?.totalLookups ?? 0,
      totalBarcodesLinked: stored?.totalBarcodesLinked ?? 0,
      lastActivityAt: stored?.lastActivityAt ?? '',
      recentLookups: stored?.recentLookups ?? [],
    };
    summariesByKey.set(key, next);
    return next;
  };

  if (isAdmin) {
    for (const branch of branches) {
      ensureSummary(branch);
    }
    for (const stored of Object.values(shopReportsMap)) {
      ensureSummary(stored.storeBranch);
    }
  } else {
    ensureSummary(userBranch);
  }

  let companyTotalLookups = 0;
  let companyTotalBarcodesLinked = 0;
  const activeBranchesSet = new Set<string>();

  for (const stored of Object.values(shopReportsMap)) {
    companyTotalLookups += stored.totalLookups;
    companyTotalBarcodesLinked += stored.totalBarcodesLinked;
    if (stored.totalLookups > 0 || stored.totalBarcodesLinked > 0) {
      activeBranchesSet.add(resolveKnownOrCustomBranch(stored.storeBranch).toLowerCase());
    }
  }
  companyTotalLookups = Math.max(companyTotalLookups, companyUsage.totalLookups);

  for (const u of users) {
    if (u.status === 'rejected') continue;
    const branch = resolveKnownOrCustomBranch(u.storeBranch || '');
    if (!branch) continue;
    const key = branch.toLowerCase();
    if (u.status === 'approved') {
      activeBranchesSet.add(key);
    }
    if (!isAdmin && key !== userBranch.toLowerCase()) {
      continue;
    }
    const summary = ensureSummary(branch);
    summary.userCount += 1;
    if (u.status === 'approved') summary.approvedUserCount += 1;
    if (u.status === 'pending') summary.pendingUserCount += 1;
    summary.totalSignIns += u.signInCount ?? (u.lastLoginAt ? 1 : 0);
    summary.totalUses += u.useCount ?? u.signInCount ?? 0;
    const uActivity = u.lastUsedAt || u.lastLoginAt || '';
    if (uActivity && uActivity > summary.lastActivityAt) {
      summary.lastActivityAt = uActivity;
    }
  }

  let shops = Array.from(summariesByKey.values());
  if (!isAdmin) {
    shops = shops.filter(
      (s) => resolveKnownOrCustomBranch(s.storeBranch).toLowerCase() === userBranch.toLowerCase(),
    );
  } else if (targetBranchFilter) {
    const filterKey = targetBranchFilter.toLowerCase();
    shops = shops.filter(
      (s) => resolveKnownOrCustomBranch(s.storeBranch).toLowerCase() === filterKey,
    );
  }

  shops.sort((a, b) => {
    const activityDiff =
      b.totalLookups + b.totalUses + b.userCount - (a.totalLookups + a.totalUses + a.userCount);
    if (activityDiff !== 0) return activityDiff;
    return a.storeBranch.localeCompare(b.storeBranch);
  });

  return {
    scope: isAdmin ? 'all' : 'shop',
    userBranch,
    companyUsage,
    companyTotalBranchesActive: Math.max(1, activeBranchesSet.size),
    companyTotalLookups,
    companyTotalBarcodesLinked,
    shops,
    generatedAt: new Date().toISOString(),
  };
}

export async function checkRedisRateLimit(
  scope: string,
  ip: string,
  maxRequests = 30,
  windowSeconds = 300,
): Promise<boolean> {
  const redis = getRedis();
  const safeIp = ip.replace(/[^a-zA-Z0-9.:_-]/g, '_').slice(0, 64) || 'unknown';
  const key = `ratelimit:${scope}:${safeIp}`;
  const count = await redis.incr(key);
  if (count === 1) {
    await redis.expire(key, windowSeconds);
  }
  return count <= maxRequests;
}

export async function clearRedisRateLimit(scope: string, identifier: string): Promise<void> {
  const safeKey = identifier.replace(/[^a-zA-Z0-9.:_-]/g, '_').slice(0, 64) || 'unknown';
  await getRedis().del(`ratelimit:${scope}:${safeKey}`).catch(() => {});
}

// --- Stock Receipts & Expiry Records in Redis (Store-wise & Department-wise) ---

export async function saveStockReceiptInRedis(
  input: Omit<StockReceiptRecord, 'id' | 'createdAt' | 'updatedAt' | 'status'> & {id?: string},
): Promise<StockReceiptRecord> {
  const redis = getRedis();
  const id = (input.id || crypto.randomUUID()).trim();
  const alreadySaved = await redis.hexists('stock_receipts', id);
  if (alreadySaved > 0) {
    throw new Error('Saved stock receipts cannot be edited or overwritten.');
  }

  const now = new Date().toISOString();
  const canonicalBranch = input.storeBranch
    ? resolveKnownOrCustomBranch(input.storeBranch)
    : '';
  const cleanDepartment = normalizeDepartmentLabel(input.department) || 'GENERAL';
  const resolvedCartons =
    typeof input.cartons === 'number' && Number.isFinite(input.cartons) && input.cartons > 0
      ? input.cartons
      : input.quantity;

  const record: StockReceiptRecord = {
    id,
    itemCode: normalizeCode(input.itemCode),
    itemName: input.itemName.trim() || normalizeCode(input.itemCode),
    barcode: input.barcode ? normalizeCode(input.barcode) : undefined,
    department: cleanDepartment,
    cartons: resolvedCartons,
    quantity: input.quantity,
    receivedDate: input.receivedDate.trim(),
    expiryDate: input.expiryDate.trim(),
    storeBranch: canonicalBranch || undefined,
    receivedBy: normalizeEmail(input.receivedBy),
    receivedByName: input.receivedByName?.trim() || undefined,
    status: 'saved',
    createdAt: now,
    updatedAt: now,
  };

  const branchSlug = slugifyRedisSegment(canonicalBranch || 'unassigned');
  const deptSlug = slugifyRedisSegment(cleanDepartment);
  const activityKey = `stock_receipts:activity:${branchSlug}`;
  const existingActivityRaw = await redis.hget<unknown>(activityKey, cleanDepartment);
  const existingActivity = safeJsonParse<StoreDepartmentActivity>(existingActivityRaw);

  const nextActivity: StoreDepartmentActivity = {
    storeBranch: canonicalBranch || 'Unassigned',
    department: cleanDepartment,
    receiptCount: (existingActivity?.receiptCount || 0) + 1,
    totalCartons:
      Math.round(((existingActivity?.totalCartons || 0) + resolvedCartons) * 1000) / 1000,
    totalQty:
      Math.round(
        ((existingActivity?.totalQty ?? existingActivity?.totalCartons ?? 0) + record.quantity) *
          1000,
      ) / 1000,
    lastReceivedDate:
      !existingActivity?.lastReceivedDate || record.receivedDate >= existingActivity.lastReceivedDate
        ? record.receivedDate
        : existingActivity.lastReceivedDate,
    lastUpdatedAt: now,
  };

  const pipeline = redis.pipeline();
  pipeline.hset('stock_receipts', {[id]: JSON.stringify(record)});
  pipeline.lpush('stock_receipts:ids', id);
  pipeline.sadd('stock_receipts:departments', cleanDepartment);
  pipeline.lpush(`stock_receipts:store:${branchSlug}`, id);
  pipeline.lpush(`stock_receipts:store_dept:${branchSlug}:${deptSlug}`, id);
  pipeline.hset(activityKey, {[cleanDepartment]: JSON.stringify(nextActivity)});
  if (canonicalBranch) {
    pipeline.sadd('branches:set', canonicalBranch);
  }
  await pipeline.exec();
  return record;
}

export async function getStockReceiptFromRedis(id: string): Promise<StockReceiptRecord | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const raw = await getRedis().hget<unknown>('stock_receipts', cleanId);
  const parsed = safeJsonParse<StockReceiptRecord>(raw);
  if (!parsed) return null;
  return {
    ...parsed,
    department: normalizeDepartmentLabel(parsed.department) || 'GENERAL',
    cartons:
      typeof parsed.cartons === 'number' && parsed.cartons > 0 ? parsed.cartons : parsed.quantity,
    status: 'saved',
  };
}

export async function listStockReceiptsFromRedis(): Promise<StockReceiptRecord[]> {
  const redis = getRedis();
  const [ids, hashMap] = await Promise.all([
    redis.lrange<string>('stock_receipts:ids', 0, -1),
    redis.hgetall<Record<string, unknown>>('stock_receipts'),
  ]);

  if (!hashMap || Object.keys(hashMap).length === 0) {
    return [];
  }

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(ids)) {
    for (const rawId of ids) {
      const id = String(rawId);
      if (id && !seen.has(id) && Object.prototype.hasOwnProperty.call(hashMap, id)) {
        seen.add(id);
        orderedIds.push(id);
      }
    }
  }
  for (const key of Object.keys(hashMap)) {
    if (!seen.has(key)) {
      seen.add(key);
      orderedIds.push(key);
    }
  }

  const records: StockReceiptRecord[] = [];
  for (const id of orderedIds) {
    const parsed = safeJsonParse<StockReceiptRecord>(hashMap[id]);
    if (parsed && typeof parsed === 'object' && parsed.itemCode) {
      records.push({
        ...parsed,
        department: normalizeDepartmentLabel(parsed.department) || 'GENERAL',
        cartons:
          typeof parsed.cartons === 'number' && parsed.cartons > 0
            ? parsed.cartons
            : parsed.quantity,
        status: 'saved',
      });
    }
  }

  records.sort((a, b) => {
    const dateCmp = b.receivedDate.localeCompare(a.receivedDate);
    if (dateCmp !== 0) return dateCmp;
    return b.createdAt.localeCompare(a.createdAt);
  });

  return records;
}

export async function listReceiptDepartmentsFromRedis(): Promise<string[]> {
  const stored = await getRedis().smembers('stock_receipts:departments');
  const normalizedStored = Array.isArray(stored)
    ? stored.map((d) => normalizeDepartmentLabel(d)).filter(Boolean)
    : [];
  return mergeDepartmentOptions(DEFAULT_STORE_DEPARTMENTS, normalizedStored);
}

// --- Price & Promo Monitoring History + Retention (Redis) ---

export async function listPriceHistoryFromRedis(dateFilter?: string): Promise<PriceHistoryRecord[]> {
  const redis = getRedis();
  const map = await redis.hgetall<Record<string, unknown>>('catalog:price_history');
  const out: PriceHistoryRecord[] = [];
  if (map && typeof map === 'object') {
    for (const raw of Object.values(map)) {
      const parsed = safeJsonParse<PriceHistoryRecord>(raw);
      if (!parsed || !parsed.itemCode || !parsed.dateRecorded) continue;
      if (dateFilter && parsed.dateRecorded !== dateFilter) continue;
      out.push(parsed);
    }
  }
  return out.sort(
    (a, b) =>
      b.dateRecorded.localeCompare(a.dateRecorded) ||
      (b.detectedAt || '').localeCompare(a.detectedAt || ''),
  );
}

export async function upsertPriceHistoryInRedis(
  records: PriceHistoryRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  const payload: Record<string, string> = {};
  let count = 0;
  for (const rec of records) {
    if (!rec?.itemCode || !rec?.dateRecorded) continue;
    const itemCode = normalizeCode(rec.itemCode);
    const id = rec.id || `${rec.dateRecorded}::${itemCode}`;
    const normalized: PriceHistoryRecord = {
      ...rec,
      id,
      itemCode,
    };
    payload[id] = JSON.stringify(normalized);
    count += 1;
  }
  if (count > 0) {
    await getRedis().hset('catalog:price_history', payload);
  }
  return count;
}

export async function listPromoHistoryFromRedis(dateFilter?: string): Promise<PromoHistoryRecord[]> {
  const redis = getRedis();
  const map = await redis.hgetall<Record<string, unknown>>('catalog:promo_history');
  const out: PromoHistoryRecord[] = [];
  if (map && typeof map === 'object') {
    for (const raw of Object.values(map)) {
      const parsed = safeJsonParse<PromoHistoryRecord>(raw);
      if (!parsed || !parsed.itemCode || !parsed.dateRecorded) continue;
      if (dateFilter && parsed.dateRecorded !== dateFilter) continue;
      out.push(parsed);
    }
  }
  return out.sort(
    (a, b) =>
      b.dateRecorded.localeCompare(a.dateRecorded) ||
      (b.detectedAt || '').localeCompare(a.detectedAt || ''),
  );
}

export async function upsertPromoHistoryInRedis(
  records: PromoHistoryRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  const payload: Record<string, string> = {};
  let count = 0;
  for (const rec of records) {
    if (!rec?.itemCode || !rec?.dateRecorded) continue;
    const itemCode = normalizeCode(rec.itemCode);
    const id = rec.id || `${rec.dateRecorded}::${itemCode}`;
    const normalized: PromoHistoryRecord = {
      ...rec,
      id,
      itemCode,
    };
    payload[id] = JSON.stringify(normalized);
    count += 1;
  }
  if (count > 0) {
    await getRedis().hset('catalog:promo_history', payload);
  }
  return count;
}

function compactBaseline(baseline: ItemPriceBaseline, code: string): Record<string, unknown> {
  const out: Record<string, unknown> = {
    itemCode: code,
    sellingPrice: baseline.sellingPrice,
  };
  if (baseline.promoPrice) out.promoPrice = baseline.promoPrice;
  if (baseline.promoStartDate) out.promoStartDate = baseline.promoStartDate;
  if (baseline.promoEndDate) out.promoEndDate = baseline.promoEndDate;
  if (baseline.promoStatus && baseline.promoStatus !== 'None') {
    out.promoStatus = baseline.promoStatus;
  }
  if (baseline.promoDiscount) out.promoDiscount = baseline.promoDiscount;
  if (baseline.promoDiscountPct !== null && baseline.promoDiscountPct !== undefined) {
    out.promoDiscountPct = baseline.promoDiscountPct;
  }
  if (baseline.updatedAt) out.updatedAt = baseline.updatedAt;
  if (baseline.lastSyncRef) out.lastSyncRef = baseline.lastSyncRef;
  return out;
}

function hydrateBaseline(raw: Partial<ItemPriceBaseline>, fallbackCode: string): ItemPriceBaseline {
  return {
    itemCode: normalizeCode(raw.itemCode || fallbackCode),
    sellingPrice: typeof raw.sellingPrice === 'number' ? raw.sellingPrice : 0,
    promoPrice: typeof raw.promoPrice === 'number' ? raw.promoPrice : 0,
    promoStartDate: raw.promoStartDate || '',
    promoEndDate: raw.promoEndDate || '',
    promoStatus: raw.promoStatus || 'None',
    promoDiscount: typeof raw.promoDiscount === 'number' ? raw.promoDiscount : 0,
    promoDiscountPct:
      typeof raw.promoDiscountPct === 'number' ? raw.promoDiscountPct : null,
    updatedAt: raw.updatedAt || '',
    lastSyncRef: raw.lastSyncRef || '',
  };
}

export async function getAllItemBaselinesFromRedis(): Promise<Record<string, ItemPriceBaseline>> {
  const map = await getRedis().hgetall<Record<string, unknown>>('catalog:item_baselines');
  const out: Record<string, ItemPriceBaseline> = {};
  if (map && typeof map === 'object') {
    for (const [k, raw] of Object.entries(map)) {
      const parsed = safeJsonParse<Partial<ItemPriceBaseline>>(raw);
      if (parsed && (parsed.itemCode || k)) {
        const code = normalizeCode(parsed.itemCode || k);
        out[code] = hydrateBaseline(parsed, code);
      }
    }
  }
  return out;
}

export async function saveItemBaselineInRedis(baseline: ItemPriceBaseline): Promise<void> {
  const code = normalizeCode(baseline.itemCode);
  if (!code) return;
  await getRedis().hset('catalog:item_baselines', {
    [code]: JSON.stringify(compactBaseline(baseline, code)),
  });
}

export async function restoreItemBaselineInRedis(
  itemCode: string,
  previousBaseline: ItemPriceBaseline | null,
): Promise<void> {
  const code = normalizeCode(itemCode);
  if (!code) return;
  if (previousBaseline) {
    await getRedis().hset('catalog:item_baselines', {
      [code]: JSON.stringify(compactBaseline(previousBaseline, code)),
    });
  } else {
    await getRedis().hdel('catalog:item_baselines', code);
  }
}

export async function runHistoryRetentionInRedis(
  referenceDate: string = getMonitorDateString(),
): Promise<{removedPriceCount: number; removedPromoCount: number}> {
  // Permanent historical audit trail: NEVER delete previous price or promo records.
  // Only transition expired promotions to Ended status when their end date has passed.
  const promoRecords = await listPromoHistoryFromRedis();
  const updatedPromos: PromoHistoryRecord[] = [];
  for (const rec of promoRecords) {
    const verdict = evaluatePromoHistoryRetention(rec, referenceDate);
    if (verdict.updatedRecord) {
      updatedPromos.push(verdict.updatedRecord);
    }
  }

  if (updatedPromos.length > 0) {
    await upsertPromoHistoryInRedis(updatedPromos);
  }

  return {removedPriceCount: 0, removedPromoCount: 0};
}

// --- Application Advertising System (Redis) ---

export function sanitizeAdLinkUrl(raw: unknown): {valid: boolean; url: string} {
  if (typeof raw !== 'string') {
    return {valid: true, url: ''};
  }
  const trimmed = raw.trim().slice(0, 600);
  if (!trimmed) {
    return {valid: true, url: ''};
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {valid: false, url: ''};
    }
    return {valid: true, url: parsed.toString()};
  } catch {
    return {valid: false, url: ''};
  }
}

let cachedAdsEnabled: {value: boolean; expiresAt: number} | null = null;
let cachedAllAds: {ads: AdRecord[]; expiresAt: number} | null = null;

function invalidateAdsCache(): void {
  cachedAdsEnabled = null;
  cachedAllAds = null;
}

export async function getAdsGloballyEnabledFromRedis(): Promise<boolean> {
  if (cachedAdsEnabled && Date.now() < cachedAdsEnabled.expiresAt) {
    return cachedAdsEnabled.value;
  }
  const raw = await getRedis().hget<unknown>('app:settings', 'ads_enabled');
  const value =
    raw === null || raw === undefined
      ? true
      : typeof raw === 'boolean'
        ? raw
        : String(raw).toLowerCase() !== 'false' && String(raw) !== '0';
  cachedAdsEnabled = {value, expiresAt: Date.now() + 60_000};
  return value;
}

export async function setAdsGloballyEnabledInRedis(enabled: boolean): Promise<boolean> {
  await getRedis().hset('app:settings', {ads_enabled: enabled ? 'true' : 'false'});
  invalidateAdsCache();
  return enabled;
}

export async function listAllAdsFromRedis(): Promise<AdRecord[]> {
  if (cachedAllAds && Date.now() < cachedAllAds.expiresAt) {
    return cachedAllAds.ads;
  }
  const map = await getRedis().hgetall<Record<string, unknown>>('app:ads');
  const ads: AdRecord[] = [];
  if (map && typeof map === 'object') {
    for (const raw of Object.values(map)) {
      const parsed = safeJsonParse<AdRecord>(raw);
      if (parsed && parsed.id && parsed.name) {
        ads.push({
          ...parsed,
          status: parsed.status === 'Inactive' ? 'Inactive' : 'Active',
        });
      }
    }
  }
  const sorted = ads.sort((a, b) =>
    (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt),
  );
  cachedAllAds = {ads: sorted, expiresAt: Date.now() + 60_000};
  return sorted;
}

export async function listActiveAdsFromRedis(
  todayStr: string = getMonitorDateString(),
): Promise<{adsEnabled: boolean; ads: AdRecord[]}> {
  const [adsEnabled, allAds] = await Promise.all([
    getAdsGloballyEnabledFromRedis(),
    listAllAdsFromRedis(),
  ]);
  if (!adsEnabled) {
    return {adsEnabled: false, ads: []};
  }
  const active = allAds.filter((ad) => {
    if (ad.status !== 'Active') return false;
    if (ad.startDate && ad.startDate > todayStr) return false;
    if (ad.endDate && ad.endDate < todayStr) return false;
    return true;
  });
  return {adsEnabled: true, ads: active};
}

export async function saveAdInRedis(
  input: Partial<AdRecord> & {name: string; updatedBy?: string},
): Promise<AdRecord> {
  const redis = getRedis();
  const id = (input.id || crypto.randomUUID()).trim();
  const existingRaw = await redis.hget<unknown>('app:ads', id);
  const existing = safeJsonParse<AdRecord>(existingRaw);
  const nowIso = new Date().toISOString();
  const status: AdStatus = input.status === 'Inactive' ? 'Inactive' : 'Active';
  const cleanLink = sanitizeAdLinkUrl(input.linkUrl ?? existing?.linkUrl ?? '');

  const record: AdRecord = {
    id,
    name: input.name.trim().slice(0, 120),
    code: typeof input.code === 'string' ? input.code.trim().slice(0, 8000) : existing?.code || '',
    linkUrl: cleanLink.valid ? cleanLink.url : '',
    status,
    startDate:
      typeof input.startDate === 'string'
        ? input.startDate.trim().slice(0, 10)
        : existing?.startDate || '',
    endDate:
      typeof input.endDate === 'string'
        ? input.endDate.trim().slice(0, 10)
        : existing?.endDate || '',
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
    updatedBy: input.updatedBy || existing?.updatedBy,
  };

  await redis.hset('app:ads', {[id]: JSON.stringify(record)});
  invalidateAdsCache();
  return record;
}

export async function deleteAdInRedis(id: string): Promise<boolean> {
  const cleanId = id.trim();
  if (!cleanId) return false;
  const removed = await getRedis().hdel('app:ads', cleanId);
  invalidateAdsCache();
  return removed > 0;
}
