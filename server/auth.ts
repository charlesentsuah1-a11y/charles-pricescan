import crypto from 'crypto';
import express, {type NextFunction, type Request, type Response} from 'express';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {
  getActivePersistenceMode,
  readLocalOrTmpJson,
  readRemoteJson,
  writeLocalOrTmpJson,
  writeRemoteJson,
} from './remoteStore.ts';
import {
  DEFAULT_STORE_BRANCHES,
  resolveKnownOrCustomBranch,
} from '../src/constants/storeBranches.ts';
import type {
  AppUsageStats,
  AuthMessageResponse,
  AuthSessionResponse,
  AuthStatusResponse,
  AuthUser,
  LookupDataSource,
  ShopLookupEntry,
  ShopReportSummary,
  ShopReportsResponse,
  UserRole,
  UserStatus,
} from '../src/types/catalog.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AUTH_STORE_PATH = path.resolve(__dirname, '../data/auth_store.json');
const AUTH_STORE_OPTIONS = {
  primaryFilePath: AUTH_STORE_PATH,
  bundledSeedPaths: [path.resolve(process.cwd(), 'data/auth_store.json')],
  tmpFileName: 'auth_store.json',
  kvKey: 'demaadi:auth_store',
  githubDefaultPath: process.env.GITHUB_AUTH_PATH?.trim() || 'data/auth_store.json',
};

const ENV_SESSION_SECRET = process.env.SESSION_SECRET?.trim() || '';
const SESSION_COOKIE_NAME = 'demaadi_session';
const TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const RECOVERY_TTL_MS = 30 * 60 * 1000;
const MAX_SHOP_RECENT_LOOKUPS = 40;
const MAX_CONNECTED_DEVICES = 5000;

const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,32}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAC_ADDRESS_PATTERN = /^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/;
const DEVICE_ID_PATTERN = /^[a-zA-Z0-9._:-]{6,80}$/;

export interface StoredUserRecord {
  id: string;
  username: string;
  email: string;
  fullName: string;
  storeBranch?: string;
  role: UserRole;
  status: UserStatus;
  passwordHash: string;
  tokenVersion: number;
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
  reminderCount?: number;
  lastReminderAt?: string;
  reminderNote?: string;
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

interface PersistedAuthStore {
  version: number;
  users: StoredUserRecord[];
  knownBranches?: string[];
  lastSignupBranch?: string;
  envAdminDigest?: string;
  sessionSecret?: string;
  appUsage?: AppUsageStats;
  shopReports?: Record<string, StoredShopReport>;
  connectedDevices?: Record<string, ConnectedDeviceRecord>;
}

export interface AuthenticatedRequest extends Request {
  authUser?: StoredUserRecord;
  authJti?: string;
}

interface TokenPayload {
  uid: string;
  ver: number;
  jti: string;
  exp: number;
  uname?: string;
  role?: UserRole;
  status?: UserStatus;
  branch?: string;
  fname?: string;
  email?: string;
}

let storeLoaded = false;
let lastRemoteSyncAt = 0;
let remoteLoadInFlight: Promise<void> | null = null;
let usersList: StoredUserRecord[] = [];
let knownBranches: string[] = [...DEFAULT_STORE_BRANCHES];
let lastSignupBranch = '';
let envAdminDigest = '';
let fallbackSessionSecret = '';
let shopReportsMap: Record<string, StoredShopReport> = {};
let connectedDevicesMap: Record<string, ConnectedDeviceRecord> = {};
let appUsageState: AppUsageStats = {
  totalUses: 0,
  totalLookups: 0,
  totalSignIns: 0,
  updatedAt: new Date(0).toISOString(),
};
let remoteUsageSyncTimer: ReturnType<typeof setTimeout> | null = null;
const revokedJtis = new Set<string>();
const rateBuckets = new Map<string, {count: number; resetAt: number}>();

function getDeterministicSessionFallback(): string {
  const seed =
    process.env.VERCEL_PROJECT_ID?.trim() ||
    process.env.APP_URL?.trim() ||
    process.env.ADMIN_USERNAME?.trim() ||
    'demaadi-stock-query-session-v1';
  return crypto.createHash('sha256').update(`demaadi:${seed}`).digest('hex');
}

function getSessionSecret(): string {
  if (ENV_SESSION_SECRET) {
    return ENV_SESSION_SECRET;
  }
  if (!fallbackSessionSecret) {
    fallbackSessionSecret = getDeterministicSessionFallback();
  }
  return fallbackSessionSecret;
}

function getEnvAdminDisplayUsername(): string {
  const configured = process.env.ADMIN_USERNAME?.trim();
  return configured && USERNAME_PATTERN.test(configured) ? configured : 'Admin';
}

function getEnvAdminUsername(): string {
  return getEnvAdminDisplayUsername().toLowerCase();
}

function getEnvAdminPassword(): string {
  return process.env.ADMIN_PASSWORD?.trim() || '';
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function safeEqualText(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) {
    return false;
  }
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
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

function signToken(user: StoredUserRecord): {token: string; expiresAt: string} {
  const exp = Date.now() + TOKEN_TTL_MS;
  const payload: TokenPayload = {
    uid: user.id,
    ver: user.tokenVersion,
    jti: crypto.randomBytes(16).toString('hex'),
    exp,
    uname: user.username,
    role: user.role,
    status: user.status,
    branch: user.storeBranch,
    fname: user.fullName,
    email: user.email,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encodedPayload)
    .digest('base64url');
  return {
    token: `${encodedPayload}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

function verifyToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) {
    return null;
  }
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encodedPayload)
    .digest('base64url');
  if (!safeEqualText(providedSig, expectedSig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as Partial<TokenPayload>;
    if (
      typeof parsed.uid !== 'string' ||
      typeof parsed.ver !== 'number' ||
      typeof parsed.jti !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (parsed.exp <= Date.now() || revokedJtis.has(parsed.jti)) {
      return null;
    }
    return parsed as TokenPayload;
  } catch {
    return null;
  }
}

function parseCookieToken(req: Request): string | null {
  const rawCookie = req.headers.cookie;
  if (!rawCookie) {
    return null;
  }
  for (const part of rawCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === SESSION_COOKIE_NAME) {
      const value = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return null;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure || Boolean(process.env.VERCEL)) {
    return true;
  }
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const maxAgeSec = Math.floor(TOKEN_TTL_MS / 1000);
  const encoded = encodeURIComponent(token);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encoded}`,
    'Path=/api',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/api', 'Max-Age=0', 'HttpOnly'];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function isTrustedOriginUrl(origin: string, req: Request): boolean {
  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') {
      return false;
    }
    const originHost = parsedOrigin.host.toLowerCase();
    const originHostname = parsedOrigin.hostname.toLowerCase();

    const forwardedHost =
      typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0].trim().toLowerCase()
        : '';
    const expectedHost = (forwardedHost || req.headers.host || '').toLowerCase();
    if (expectedHost && originHost === expectedHost) {
      return true;
    }

    if (
      originHostname === 'charles-pricescan.vercel.app' ||
      (parsedOrigin.protocol === 'https:' && originHostname.endsWith('.vercel.app')) ||
      originHostname === 'localhost' ||
      originHostname === '127.0.0.1'
    ) {
      return true;
    }

    const appUrl = process.env.APP_URL?.trim();
    if (appUrl) {
      try {
        if (new URL(appUrl).origin.toLowerCase() === parsedOrigin.origin.toLowerCase()) {
          return true;
        }
      } catch {
        // Ignore invalid APP_URL
      }
    }

    const extraAllowed = (process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (extraAllowed.includes(parsedOrigin.origin.toLowerCase()) || extraAllowed.includes(originHost)) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

function verifyCookieMutationOrigin(req: Request): boolean {
  if (req.headers['x-requested-with'] !== 'XMLHttpRequest') {
    return false;
  }
  const origin = req.headers.origin;
  if (!origin) {
    return true;
  }
  return isTrustedOriginUrl(origin, req);
}

function normalizeBranchName(raw: unknown): string {
  return resolveKnownOrCustomBranch(raw);
}

function seedDefaultBranches(): void {
  for (const branch of DEFAULT_STORE_BRANCHES) {
    if (!knownBranches.some((b) => b.toLowerCase() === branch.toLowerCase())) {
      knownBranches.push(branch);
    }
  }
}

function registerKnownBranch(branchName: string, markAsLatest = true): string {
  const clean = normalizeBranchName(branchName);
  if (!clean) return '';
  const existingIdx = knownBranches.findIndex((b) => b.toLowerCase() === clean.toLowerCase());
  const canonical = existingIdx >= 0 ? knownBranches[existingIdx] : clean;
  if (existingIdx < 0) {
    knownBranches.push(canonical);
  }
  if (markAsLatest) {
    lastSignupBranch = canonical;
  }
  return canonical;
}

function extractClientDeviceInfo(req: Request): {
  id: string;
  macAddress?: string;
  deviceType: 'mac' | 'device_id';
} | null {
  const rawMac = typeof req.headers['x-client-mac'] === 'string' ? req.headers['x-client-mac'].trim() : '';
  if (rawMac && MAC_ADDRESS_PATTERN.test(rawMac)) {
    const normalizedMac = rawMac.replace(/-/g, ':').toUpperCase();
    return {
      id: `mac:${normalizedMac}`,
      macAddress: normalizedMac,
      deviceType: 'mac',
    };
  }

  const headerDeviceId =
    typeof req.headers['x-device-id'] === 'string' ? req.headers['x-device-id'].trim() : '';
  const bodyDeviceId =
    req.body && typeof req.body === 'object' && typeof (req.body as {deviceId?: unknown}).deviceId === 'string'
      ? String((req.body as {deviceId: string}).deviceId).trim()
      : '';
  const rawDeviceId = headerDeviceId || bodyDeviceId;
  if (rawDeviceId && DEVICE_ID_PATTERN.test(rawDeviceId)) {
    return {
      id: rawDeviceId,
      deviceType: 'device_id',
    };
  }
  return null;
}

function recordConnectedDevice(
  req: Request,
  user?: Pick<StoredUserRecord, 'username' | 'storeBranch'>,
): boolean {
  ensureAuthStoreLoaded();
  const info = extractClientDeviceInfo(req);
  if (!info) {
    return false;
  }

  const now = new Date().toISOString();
  const existing = connectedDevicesMap[info.id];
  const branch = user?.storeBranch ? normalizeBranchName(user.storeBranch) : existing?.storeBranch;
  const username = user?.username || existing?.lastUsername;

  if (existing) {
    const prevMs = new Date(existing.lastSeenAt).getTime();
    const metadataChanged =
      (username && existing.lastUsername !== username) ||
      (branch && existing.storeBranch !== branch) ||
      (info.macAddress && existing.macAddress !== info.macAddress);

    if (!metadataChanged && !Number.isNaN(prevMs) && Date.now() - prevMs < 60_000) {
      return false;
    }

    connectedDevicesMap[info.id] = {
      ...existing,
      macAddress: info.macAddress ?? existing.macAddress,
      deviceType: info.macAddress ? 'mac' : existing.deviceType,
      lastSeenAt: now,
      lastUsername: username,
      storeBranch: branch,
    };
    return true;
  }

  const keys = Object.keys(connectedDevicesMap);
  if (keys.length >= MAX_CONNECTED_DEVICES) {
    let oldestKey = keys[0];
    let oldestTime = connectedDevicesMap[oldestKey]?.lastSeenAt || '';
    for (const k of keys) {
      const t = connectedDevicesMap[k]?.lastSeenAt || '';
      if (t < oldestTime) {
        oldestTime = t;
        oldestKey = k;
      }
    }
    if (oldestKey) {
      delete connectedDevicesMap[oldestKey];
    }
  }

  connectedDevicesMap[info.id] = {
    id: info.id,
    macAddress: info.macAddress,
    deviceType: info.deviceType,
    firstSeenAt: now,
    lastSeenAt: now,
    lastUsername: username,
    storeBranch: branch,
  };
  return true;
}

function getConnectedDevicesCount(): number {
  ensureAuthStoreLoaded();
  return Object.keys(connectedDevicesMap).length;
}

function shopKeyForBranch(branchName: string): string {
  return normalizeBranchName(branchName).toLowerCase();
}

function getOrCreateShopReport(branchName: string): StoredShopReport | null {
  const canonical = normalizeBranchName(branchName);
  if (!canonical) return null;
  const key = canonical.toLowerCase();
  const existing = shopReportsMap[key];
  if (existing) {
    return existing;
  }
  const created: StoredShopReport = {
    storeBranch: canonical,
    totalLookups: 0,
    totalBarcodesLinked: 0,
    lastActivityAt: '',
    recentLookups: [],
  };
  shopReportsMap[key] = created;
  return created;
}

function applyLoadedAuthStoreJson(raw: string | null): void {
  if (!raw) {
    return;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedAuthStore>;
    if (Array.isArray(parsed.users)) {
      usersList = parsed.users.filter(
        (u): u is StoredUserRecord =>
          Boolean(u && typeof u.id === 'string' && typeof u.username === 'string'),
      );
    }
    seedDefaultBranches();
    if (Array.isArray(parsed.knownBranches)) {
      for (const b of parsed.knownBranches) {
        registerKnownBranch(b, false);
      }
    }
    for (const u of usersList) {
      if (u.storeBranch) {
        u.storeBranch = registerKnownBranch(u.storeBranch, false) || u.storeBranch;
      }
    }
    if (typeof parsed.lastSignupBranch === 'string' && parsed.lastSignupBranch.trim()) {
      lastSignupBranch = registerKnownBranch(parsed.lastSignupBranch, false);
    }
    if (typeof parsed.envAdminDigest === 'string') {
      envAdminDigest = parsed.envAdminDigest;
    }
    if (typeof parsed.sessionSecret === 'string' && parsed.sessionSecret.length >= 32) {
      fallbackSessionSecret = parsed.sessionSecret;
    }
    if (parsed.shopReports && typeof parsed.shopReports === 'object') {
      for (const report of Object.values(parsed.shopReports)) {
        if (!report || typeof report.storeBranch !== 'string') continue;
        const canonical = registerKnownBranch(report.storeBranch, false);
        const key = canonical.toLowerCase();
        if (!key) continue;
        const existing = shopReportsMap[key];
        const incomingLookups = Array.isArray(report.recentLookups)
          ? report.recentLookups.filter(
              (entry): entry is ShopLookupEntry =>
                Boolean(entry && typeof entry.id === 'string' && typeof entry.itemCode === 'string'),
            )
          : [];
        if (!existing) {
          shopReportsMap[key] = {
            storeBranch: canonical,
            totalLookups: Math.max(0, Number(report.totalLookups) || 0),
            totalBarcodesLinked: Math.max(0, Number(report.totalBarcodesLinked) || 0),
            lastActivityAt: typeof report.lastActivityAt === 'string' ? report.lastActivityAt : '',
            recentLookups: incomingLookups.slice(0, MAX_SHOP_RECENT_LOOKUPS),
          };
        } else {
          const seenIds = new Set(existing.recentLookups.map((l) => l.id));
          const mergedLookups = [...existing.recentLookups];
          for (const item of incomingLookups) {
            if (!seenIds.has(item.id)) {
              seenIds.add(item.id);
              mergedLookups.push(item);
            }
          }
          mergedLookups.sort((a, b) => b.checkedAt.localeCompare(a.checkedAt));
          existing.totalLookups = Math.max(
            existing.totalLookups,
            Number(report.totalLookups) || 0,
          );
          existing.totalBarcodesLinked = Math.max(
            existing.totalBarcodesLinked,
            Number(report.totalBarcodesLinked) || 0,
          );
          if (report.lastActivityAt && report.lastActivityAt > existing.lastActivityAt) {
            existing.lastActivityAt = report.lastActivityAt;
          }
          existing.recentLookups = mergedLookups.slice(0, MAX_SHOP_RECENT_LOOKUPS);
        }
      }
    }
    if (parsed.connectedDevices && typeof parsed.connectedDevices === 'object') {
      for (const [id, rec] of Object.entries(parsed.connectedDevices)) {
        if (!rec || typeof rec.id !== 'string' || typeof rec.lastSeenAt !== 'string') continue;
        const existing = connectedDevicesMap[id];
        if (!existing || rec.lastSeenAt > existing.lastSeenAt) {
          connectedDevicesMap[id] = {
            id: rec.id,
            macAddress: typeof rec.macAddress === 'string' ? rec.macAddress : existing?.macAddress,
            deviceType: rec.deviceType === 'mac' ? 'mac' : 'device_id',
            firstSeenAt:
              existing && existing.firstSeenAt < rec.firstSeenAt
                ? existing.firstSeenAt
                : rec.firstSeenAt || rec.lastSeenAt,
            lastSeenAt: rec.lastSeenAt,
            lastUsername: rec.lastUsername || existing?.lastUsername,
            storeBranch: rec.storeBranch || existing?.storeBranch,
          };
        }
      }
    }
    if (parsed.appUsage && typeof parsed.appUsage === 'object') {
      const nextUses = Math.max(appUsageState.totalUses, Number(parsed.appUsage.totalUses) || 0);
      const nextLookups = Math.max(appUsageState.totalLookups, Number(parsed.appUsage.totalLookups) || 0);
      const nextSignIns = Math.max(appUsageState.totalSignIns, Number(parsed.appUsage.totalSignIns) || 0);
      appUsageState = {
        totalUses: nextUses,
        totalLookups: nextLookups,
        totalSignIns: nextSignIns,
        updatedAt:
          typeof parsed.appUsage.updatedAt === 'string' && parsed.appUsage.updatedAt
            ? parsed.appUsage.updatedAt
            : new Date().toISOString(),
      };
    } else if (appUsageState.totalUses === 0) {
      const baselineSignIns = usersList.reduce(
        (sum, u) => sum + (typeof u.signInCount === 'number' ? u.signInCount : u.lastLoginAt ? 1 : 0),
        0,
      );
      if (baselineSignIns > 0) {
        appUsageState = {
          totalUses: baselineSignIns,
          totalLookups: 0,
          totalSignIns: baselineSignIns,
          updatedAt: new Date().toISOString(),
        };
      }
    }
  } catch {
    // Keep existing memory state if parsed payload is invalid
  }
}

function ensureAuthStoreLoaded(): void {
  if (storeLoaded) {
    return;
  }
  storeLoaded = true;
  knownBranches = [...DEFAULT_STORE_BRANCHES];
  try {
    const raw = readLocalOrTmpJson(AUTH_STORE_OPTIONS);
    applyLoadedAuthStoreJson(raw);
  } catch {
    usersList = [];
    knownBranches = [...DEFAULT_STORE_BRANCHES];
    lastSignupBranch = '';
    envAdminDigest = '';
  }
  seedDefaultBranches();
  if (!ENV_SESSION_SECRET && !fallbackSessionSecret) {
    fallbackSessionSecret = getDeterministicSessionFallback();
  }
  syncEnvAdminOverride();
}

export async function ensureAuthStoreLoadedAsync(forceRefresh = false): Promise<void> {
  ensureAuthStoreLoaded();
  const mode = getActivePersistenceMode(AUTH_STORE_OPTIONS.githubDefaultPath);
  if (mode === 'file' && lastRemoteSyncAt > 0 && !forceRefresh) {
    return;
  }
  const now = Date.now();
  if (!forceRefresh && lastRemoteSyncAt > 0 && now - lastRemoteSyncAt < 15000) {
    return;
  }
  if (remoteLoadInFlight) {
    return remoteLoadInFlight;
  }
  remoteLoadInFlight = (async () => {
    try {
      if (mode !== 'file') {
        const remoteRaw = await readRemoteJson(AUTH_STORE_OPTIONS);
        if (remoteRaw) {
          applyLoadedAuthStoreJson(remoteRaw);
          syncEnvAdminOverride();
        }
      }
      lastRemoteSyncAt = Date.now();
    } catch {
      // Keep local/tmp state on transient remote read errors
    } finally {
      remoteLoadInFlight = null;
    }
  })();
  return remoteLoadInFlight;
}

function serializeAuthStore(): string {
  const payload: PersistedAuthStore = {
    version: 1,
    users: usersList,
    knownBranches,
    lastSignupBranch,
    envAdminDigest: envAdminDigest || undefined,
    sessionSecret: fallbackSessionSecret || undefined,
    appUsage: appUsageState,
    shopReports: shopReportsMap,
    connectedDevices: connectedDevicesMap,
  };
  return JSON.stringify(payload, null, 2);
}

function persistAuthStore(): void {
  try {
    writeLocalOrTmpJson(AUTH_STORE_OPTIONS, serializeAuthStore());
  } catch (err) {
    console.error('Failed to persist auth store:', err);
  }
}

async function persistAuthStoreAsync(): Promise<void> {
  try {
    await writeRemoteJson(AUTH_STORE_OPTIONS, serializeAuthStore());
    lastRemoteSyncAt = Date.now();
  } catch (err) {
    console.error('Failed to persist auth store:', err);
  }
}

function scheduleRemoteUsagePersist(): void {
  if (getActivePersistenceMode(AUTH_STORE_OPTIONS.githubDefaultPath) === 'file') {
    return;
  }
  if (remoteUsageSyncTimer) {
    return;
  }
  remoteUsageSyncTimer = setTimeout(() => {
    remoteUsageSyncTimer = null;
    void persistAuthStoreAsync();
  }, 15000);
  if (typeof remoteUsageSyncTimer.unref === 'function') {
    remoteUsageSyncTimer.unref();
  }
}

export function getAppUsageSummary(userId?: string): AppUsageStats {
  ensureAuthStoreLoaded();
  const user = userId ? usersList.find((u) => u.id === userId) : undefined;
  return {
    totalUses: appUsageState.totalUses,
    totalLookups: appUsageState.totalLookups,
    totalSignIns: appUsageState.totalSignIns,
    connectedDevicesCount: getConnectedDevicesCount(),
    userUses: user ? (user.useCount ?? user.signInCount ?? 0) : undefined,
    updatedAt: appUsageState.updatedAt,
  };
}

export async function recordAppUsageEvent(
  userId: string | undefined,
  eventType: 'lookup' | 'signin' | 'sync',
  usesDelta = 1,
  lookupsDelta = 0,
): Promise<AppUsageStats> {
  ensureAuthStoreLoaded();
  const safeUses = Math.max(0, Math.min(10000, Math.floor(usesDelta)));
  const safeLookups = Math.max(0, Math.min(10000, Math.floor(lookupsDelta)));
  const now = new Date().toISOString();

  if (safeUses > 0 || safeLookups > 0) {
    appUsageState = {
      totalUses: appUsageState.totalUses + safeUses,
      totalLookups:
        appUsageState.totalLookups + (eventType === 'lookup' ? safeUses : safeLookups),
      totalSignIns: appUsageState.totalSignIns + (eventType === 'signin' ? safeUses : 0),
      updatedAt: now,
    };
  }

  if (userId) {
    const user = usersList.find((u) => u.id === userId);
    if (user && (safeUses > 0 || safeLookups > 0)) {
      const prevUses = user.useCount ?? user.signInCount ?? 0;
      user.useCount = prevUses + safeUses;
      user.lastUsedAt = now;
    }
  }

  persistAuthStore();
  if (eventType === 'sync') {
    await persistAuthStoreAsync();
  } else {
    scheduleRemoteUsagePersist();
  }

  return getAppUsageSummary(userId);
}

export function recordShopLookupDetail(params: {
  storeBranch?: string;
  itemCode: string;
  itemName: string;
  barcode?: string;
  sellingPrice: string;
  shopQty: string;
  dataSource: LookupDataSource;
  username: string;
}): void {
  ensureAuthStoreLoaded();
  const branch = normalizeBranchName(params.storeBranch || '');
  if (!branch) return;

  const canonical = registerKnownBranch(branch, false);
  const report = getOrCreateShopReport(canonical);
  if (!report) return;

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

  report.totalLookups += 1;
  report.lastActivityAt = now;
  report.recentLookups = [
    entry,
    ...report.recentLookups.filter(
      (prev) => !(prev.itemCode === entry.itemCode && prev.username === entry.username),
    ),
  ].slice(0, MAX_SHOP_RECENT_LOOKUPS);

  persistAuthStore();
  scheduleRemoteUsagePersist();
}

export function recordShopBarcodeLinkEvent(storeBranch: string | undefined, count = 1): void {
  ensureAuthStoreLoaded();
  const branch = normalizeBranchName(storeBranch || '');
  if (!branch) return;
  const canonical = registerKnownBranch(branch, false);
  const report = getOrCreateShopReport(canonical);
  if (!report) return;

  const safeCount = Math.max(1, Math.min(500, Math.floor(count)));
  report.totalBarcodesLinked += safeCount;
  report.lastActivityAt = new Date().toISOString();
  persistAuthStore();
  scheduleRemoteUsagePersist();
}

export function recordOfflineShopLookups(
  storeBranch: string | undefined,
  lookupsDelta: number,
): void {
  ensureAuthStoreLoaded();
  const branch = normalizeBranchName(storeBranch || '');
  if (!branch || lookupsDelta <= 0) return;
  const canonical = registerKnownBranch(branch, false);
  const report = getOrCreateShopReport(canonical);
  if (!report) return;

  report.totalLookups += Math.max(0, Math.min(10000, Math.floor(lookupsDelta)));
  report.lastActivityAt = new Date().toISOString();
  persistAuthStore();
}

export function getScopedShopReports(
  user: StoredUserRecord,
  requestedBranch?: string,
): ShopReportsResponse {
  ensureAuthStoreLoaded();
  const isAdmin = user.role === 'admin';
  const userBranch = normalizeBranchName(user.storeBranch || '') || 'Head Office / Unassigned';
  const targetBranchFilter = isAdmin ? normalizeBranchName(requestedBranch || '') : userBranch;

  const summariesByKey = new Map<string, ShopReportSummary>();

  const ensureSummary = (branchName: string): ShopReportSummary => {
    const key = shopKeyForBranch(branchName);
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
    for (const branch of knownBranches) {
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
      activeBranchesSet.add(shopKeyForBranch(stored.storeBranch));
    }
  }
  companyTotalLookups = Math.max(companyTotalLookups, appUsageState.totalLookups);

  for (const u of usersList) {
    if (u.status === 'rejected') continue;
    const branch = normalizeBranchName(u.storeBranch || '');
    if (!branch) continue;
    const key = shopKeyForBranch(branch);
    if (u.status === 'approved') {
      activeBranchesSet.add(key);
    }
    if (!isAdmin && key !== shopKeyForBranch(userBranch)) {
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
      (s) => shopKeyForBranch(s.storeBranch) === shopKeyForBranch(userBranch),
    );
  } else if (targetBranchFilter) {
    const filterKey = shopKeyForBranch(targetBranchFilter);
    shops = shops.filter((s) => shopKeyForBranch(s.storeBranch) === filterKey);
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
    companyUsage: getAppUsageSummary(user.id),
    companyTotalBranchesActive: Math.max(1, activeBranchesSet.size),
    companyTotalLookups,
    companyTotalBarcodesLinked,
    shops,
    generatedAt: new Date().toISOString(),
  };
}

function toPublicUser(user: StoredUserRecord): AuthUser {
  const signInCount = typeof user.signInCount === 'number' ? user.signInCount : user.lastLoginAt ? 1 : 0;
  const useCount = typeof user.useCount === 'number' ? user.useCount : signInCount;
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    fullName: user.fullName,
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
    reminderCount: user.reminderCount ?? 0,
    lastReminderAt: user.lastReminderAt,
    reminderNote: user.reminderNote,
  };
}

function findUserByIdentifier(identifier: string): StoredUserRecord | undefined {
  const norm = identifier.trim().toLowerCase();
  if (!norm) return undefined;
  return usersList.find((u) => u.username === norm || (u.email && u.email === norm));
}

function hasAnyAdmin(): boolean {
  ensureAuthStoreLoaded();
  return usersList.some((u) => u.role === 'admin' && u.status === 'approved');
}

function syncEnvAdminOverride(): StoredUserRecord | null {
  const envPass = getEnvAdminPassword();
  if (!envPass) {
    return null;
  }
  const envUsername = getEnvAdminUsername();
  const nextDigest = sha256Hex(`${envUsername}:${envPass}`);
  const digestChanged = envAdminDigest !== nextDigest;
  let existing = usersList.find((u) => u.username === envUsername);
  const now = new Date().toISOString();
  let changed = false;

  if (!existing) {
    existing = {
      id: crypto.randomUUID(),
      username: envUsername,
      email: '',
      fullName: 'Administrator',
      role: 'admin',
      status: 'approved',
      passwordHash: '',
      tokenVersion: 1,
      createdAt: now,
      updatedAt: now,
    };
    usersList.push(existing);
    changed = true;
  } else if (
    digestChanged ||
    existing.role !== 'admin' ||
    existing.status !== 'approved' ||
    Boolean(existing.passwordHash) ||
    Boolean(existing.recoveryCodeHash)
  ) {
    existing.role = 'admin';
    existing.status = 'approved';
    existing.passwordHash = '';
    existing.recoveryCodeHash = undefined;
    existing.recoveryCodeExpiresAt = undefined;
    existing.adminResetRequested = false;
    existing.resetRequestNote = undefined;
    if (digestChanged) {
      existing.tokenVersion += 1;
    }
    existing.updatedAt = now;
    changed = true;
  }

  if (digestChanged) {
    envAdminDigest = nextDigest;
    changed = true;
  }

  if (changed) {
    persistAuthStore();
  }
  return existing;
}

function ensureEnvAdminRecord(): StoredUserRecord | null {
  ensureAuthStoreLoaded();
  return syncEnvAdminOverride();
}

function checkRateLimit(req: Request, res: Response, scope: string, maxRequests = 25): boolean {
  const now = Date.now();
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const key = `${scope}:${ip}`;
  const existing = rateBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    rateBuckets.set(key, {count: 1, resetAt: now + 5 * 60 * 1000});
    return true;
  }
  if (existing.count >= maxRequests) {
    res.status(429).json({
      ok: false,
      message: 'Too many attempts. Please wait a few minutes and try again.',
    } satisfies AuthMessageResponse);
    return false;
  }
  existing.count += 1;
  return true;
}

async function sendRecoveryEmailIfConfigured(
  toEmail: string,
  username: string,
  code: string,
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !from || !toEmail) {
    return false;
  }

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [toEmail],
        subject: 'Demaadi Account Recovery Code',
        text: `Hello ${username},\n\nYour Demaadi account recovery code is: ${code}\n\nThis code expires in 30 minutes. If you did not request this, contact your administrator.`,
      }),
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function sendAdminReminderEmailIfConfigured(
  pendingUser: StoredUserRecord,
  adminEmails: string[],
  note: string,
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  const recipients = adminEmails.filter((email) => EMAIL_PATTERN.test(email));
  if (!apiKey || !from || recipients.length === 0) {
    return false;
  }

  try {
    const branchLabel = pendingUser.storeBranch || 'Unspecified branch';
    const noteLine = note ? `\nNote from applicant: ${note}\n` : '';
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: recipients,
        subject: `Demaadi Approval Reminder: ${pendingUser.fullName || pendingUser.username} (${branchLabel})`,
        text: `Hello Administrator,\n\n${pendingUser.fullName || pendingUser.username} (@${pendingUser.username}) from ${branchLabel} pushed a reminder requesting approval for their Demaadi signup.${noteLine}\nOpen Admin User Control in Demaadi to approve or cancel this registration.`,
      }),
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function requireApprovedUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await ensureAuthStoreLoadedAsync();
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ok: false, message: 'Authentication required.'});
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const payload = verifyToken(token);
    if (!payload) {
      res.status(401).json({ok: false, message: 'Session expired or invalid. Please sign in.'});
      return;
    }

    let user = usersList.find((u) => u.id === payload.uid);
    if (!user && payload.uname && payload.uname === getEnvAdminUsername() && getEnvAdminPassword()) {
      user = ensureEnvAdminRecord() ?? undefined;
    }

    const persistenceMode = getActivePersistenceMode(AUTH_STORE_OPTIONS.githubDefaultPath);
    if (!user && Boolean(process.env.VERCEL) && persistenceMode === 'file' && payload.status === 'approved' && payload.uname) {
      const now = new Date().toISOString();
      user = {
        id: payload.uid,
        username: payload.uname,
        email: payload.email || '',
        fullName: payload.fname || payload.uname,
        storeBranch: payload.branch,
        role: payload.role === 'admin' ? 'admin' : 'user',
        status: 'approved',
        passwordHash: '',
        tokenVersion: payload.ver,
        createdAt: now,
        updatedAt: now,
      };
    }

    if (!user) {
      res.status(401).json({ok: false, message: 'Session is no longer valid. Please sign in again.'});
      return;
    }

    if (user.status !== 'approved') {
      res.status(403).json({
        ok: false,
        status: user.status,
        message:
          user.status === 'suspended'
            ? 'Your account has been suspended by the administrator.'
            : user.status === 'rejected'
              ? 'Your signup request was cancelled by the administrator.'
              : 'Your account is waiting for admin approval.',
      });
      return;
    }

    if (
      usersList.some((u) => u.id === user!.id) &&
      user.tokenVersion !== payload.ver
    ) {
      res.status(401).json({ok: false, message: 'Session is no longer valid. Please sign in again.'});
      return;
    }

    if (recordConnectedDevice(req, user)) {
      persistAuthStore();
      scheduleRemoteUsagePersist();
    }

    req.authUser = user;
    req.authJti = payload.jti;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!req.authUser || req.authUser.role !== 'admin') {
    res.status(403).json({ok: false, message: 'Administrator access required.'});
    return;
  }
  next();
}

export function createAuthRouter(): express.Router {
  const router = express.Router();
  ensureAuthStoreLoaded();

  router.use(async (_req, _res, next) => {
    try {
      if (!storeLoaded || lastRemoteSyncAt === 0) {
        await ensureAuthStoreLoadedAsync();
      }
      next();
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/status', (req, res) => {
    ensureAuthStoreLoaded();
    if (recordConnectedDevice(req)) {
      persistAuthStore();
      scheduleRemoteUsagePersist();
    }
    const envPass = getEnvAdminPassword();
    const envOverride = Boolean(envPass);
    const bootstrapRequired = !envOverride && !hasAnyAdmin();
    const emailDeliveryConfigured = Boolean(
      process.env.RESEND_API_KEY?.trim() && process.env.EMAIL_FROM?.trim(),
    );

    res.json({
      bootstrapRequired,
      defaultAdminUsername: getEnvAdminDisplayUsername(),
      emailDeliveryConfigured,
      envAdminOverride: envOverride,
      availableBranches: knownBranches,
      defaultBranch: '',
    } satisfies AuthStatusResponse);
  });

  router.post('/auth/bootstrap-admin', async (req, res) => {
    if (!checkRateLimit(req, res, 'bootstrap', 10)) return;
    ensureAuthStoreLoaded();

    if (getEnvAdminPassword() || hasAnyAdmin()) {
      res.status(403).json({
        ok: false,
        message: 'Admin account is already initialized.',
      } satisfies AuthMessageResponse);
      return;
    }

    const body = req.body as {
      username?: unknown;
      email?: unknown;
      fullName?: unknown;
      password?: unknown;
    };

    const username =
      typeof body.username === 'string' && body.username.trim()
        ? body.username.trim().toLowerCase()
        : getEnvAdminUsername();
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const fullName =
      typeof body.fullName === 'string' && body.fullName.trim()
        ? body.fullName.trim().slice(0, 80)
        : 'Administrator';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!USERNAME_PATTERN.test(username)) {
      res.status(400).json({
        ok: false,
        message: 'Username must be 3–32 characters (letters, numbers, ., _, -).',
      } satisfies AuthMessageResponse);
      return;
    }
    if (email && !EMAIL_PATTERN.test(email)) {
      res.status(400).json({
        ok: false,
        message: 'Enter a valid email address or leave email blank.',
      } satisfies AuthMessageResponse);
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({
        ok: false,
        message: 'Admin password must be between 8 and 128 characters.',
      } satisfies AuthMessageResponse);
      return;
    }
    if (usersList.some((u) => u.username === username || (email && u.email === email))) {
      res.status(409).json({
        ok: false,
        message: 'Username or email is already taken.',
      } satisfies AuthMessageResponse);
      return;
    }

    const now = new Date().toISOString();
    const adminUser: StoredUserRecord = {
      id: crypto.randomUUID(),
      username,
      email,
      fullName,
      role: 'admin',
      status: 'approved',
      passwordHash: hashPassword(password),
      tokenVersion: 1,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
      lastUsedAt: now,
      signInCount: 1,
      useCount: 1,
    };

    appUsageState = {
      totalUses: appUsageState.totalUses + 1,
      totalLookups: appUsageState.totalLookups,
      totalSignIns: appUsageState.totalSignIns + 1,
      updatedAt: now,
    };
    usersList.push(adminUser);
    recordConnectedDevice(req, adminUser);
    await persistAuthStoreAsync();

    const {token, expiresAt} = signToken(adminUser);
    setSessionCookie(req, res, token);
    res.status(201).json({
      token,
      expiresAt,
      user: toPublicUser(adminUser),
    } satisfies AuthSessionResponse);
  });

  router.post('/auth/signup', async (req, res, next) => {
    try {
      if (!checkRateLimit(req, res, 'signup', 20)) return;
      await ensureAuthStoreLoadedAsync(true);

    const body = req.body as {
      fullName?: unknown;
      username?: unknown;
      email?: unknown;
      storeBranch?: unknown;
      password?: unknown;
    };

    const fullName = typeof body.fullName === 'string' ? body.fullName.trim().slice(0, 80) : '';
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const rawBranch = normalizeBranchName(body.storeBranch);
    const password = typeof body.password === 'string' ? body.password : '';

    if (fullName.length < 2) {
      res.status(400).json({
        ok: false,
        message: 'Please enter your full name.',
      } satisfies AuthMessageResponse);
      return;
    }
    if (rawBranch.length < 2) {
      res.status(400).json({
        ok: false,
        message: 'Please select or enter your store branch.',
      } satisfies AuthMessageResponse);
      return;
    }
    if (!USERNAME_PATTERN.test(username)) {
      res.status(400).json({
        ok: false,
        message: 'Username must be 3–32 characters (letters, numbers, ., _, -).',
      } satisfies AuthMessageResponse);
      return;
    }
    if (!EMAIL_PATTERN.test(email)) {
      res.status(400).json({
        ok: false,
        message: 'Please enter a valid email address for account recovery.',
      } satisfies AuthMessageResponse);
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({
        ok: false,
        message: 'Password must be between 8 and 128 characters.',
      } satisfies AuthMessageResponse);
      return;
    }

    if (username === getEnvAdminUsername() && getEnvAdminPassword()) {
      res.status(409).json({
        ok: false,
        message: 'That username is reserved.',
      } satisfies AuthMessageResponse);
      return;
    }

    // Check existing signup history by username or email and treat accordingly
    const matchingAccounts = usersList.filter(
      (u) => u.username === username || (email && u.email === email),
    );
    const blockingAccount = matchingAccounts.find((u) => u.status !== 'rejected');
    if (blockingAccount) {
      if (blockingAccount.status === 'approved') {
        res.status(409).json({
          ok: false,
          status: 'approved',
          existingAccount: true,
          message:
            'This account already exists in our records and is approved. Please sign in with your credentials instead.',
        } satisfies AuthMessageResponse);
        return;
      }
      if (blockingAccount.status === 'suspended') {
        res.status(403).json({
          ok: false,
          status: 'suspended',
          existingAccount: true,
          message:
            'Signup history shows this account was suspended by an administrator. Contact your administrator to reactivate it.',
        } satisfies AuthMessageResponse);
        return;
      }
      res.status(409).json({
        ok: false,
        status: 'pending',
        existingAccount: true,
        message:
          'You have already signed up with these details and your account is awaiting administrator approval.',
      } satisfies AuthMessageResponse);
      return;
    }

    const rejectedResubmission = matchingAccounts.find(
      (u) => u.status === 'rejected' && u.role === 'user' && !u.lastLoginAt,
    );
    if (matchingAccounts.some((u) => u.status === 'rejected' && (u.role !== 'user' || Boolean(u.lastLoginAt)))) {
      res.status(403).json({
        ok: false,
        status: 'rejected',
        existingAccount: true,
        message: 'This account was rejected by an administrator. Contact your administrator for help.',
      } satisfies AuthMessageResponse);
      return;
    }

    const storeBranch = registerKnownBranch(rawBranch, true);
    const now = new Date().toISOString();
    let activeRecord: StoredUserRecord;
    if (rejectedResubmission) {
      // Remove any extra stale rejected record sharing the other identifier
      usersList = usersList.filter(
        (u) =>
          u.id === rejectedResubmission.id ||
          !(u.status === 'rejected' && u.role === 'user' && !u.lastLoginAt && (u.username === username || (email && u.email === email))),
      );
      rejectedResubmission.username = username;
      rejectedResubmission.email = email;
      rejectedResubmission.fullName = fullName;
      rejectedResubmission.storeBranch = storeBranch;
      rejectedResubmission.status = 'pending';
      rejectedResubmission.passwordHash = hashPassword(password);
      rejectedResubmission.tokenVersion += 1;
      rejectedResubmission.reminderCount = 0;
      rejectedResubmission.lastReminderAt = undefined;
      rejectedResubmission.reminderNote = undefined;
      rejectedResubmission.updatedAt = now;
      activeRecord = rejectedResubmission;
    } else {
      activeRecord = {
        id: crypto.randomUUID(),
        username,
        email,
        fullName,
        storeBranch,
        role: 'user',
        status: 'pending',
        passwordHash: hashPassword(password),
        tokenVersion: 1,
        createdAt: now,
        updatedAt: now,
        signInCount: 0,
      };
      usersList.push(activeRecord);
    }

    recordConnectedDevice(req, activeRecord);
    await persistAuthStoreAsync();

      res.status(201).json({
        ok: true,
        status: 'pending',
        message: `Account registered for ${storeBranch}. An administrator must approve your account before you can access the app.`,
      } satisfies AuthMessageResponse);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/signup-status', async (req, res, next) => {
    try {
      if (!checkRateLimit(req, res, 'signup-status', 30)) return;
      await ensureAuthStoreLoadedAsync(true);

      const body = req.body as {identifier?: unknown};
    const identifier = typeof body.identifier === 'string' ? body.identifier.trim().toLowerCase() : '';
    if (!identifier) {
      res.status(400).json({
        found: false,
        message: 'Enter a username or email to check signup history.',
      });
      return;
    }

    const existing = findUserByIdentifier(identifier);
    if (!existing) {
      res.json({
        found: false,
        message: 'No previous signup found for those details.',
      });
      return;
    }

    const hasSignedInBefore = Boolean(
      existing.lastLoginAt || (typeof existing.signInCount === 'number' && existing.signInCount > 0),
    );
    if (existing.status === 'approved') {
      res.json({
        found: true,
        status: 'approved',
        hasSignedInBefore,
        message: hasSignedInBefore
          ? 'Your account is approved and has signed in before. Sign in directly.'
          : 'Your signup has been approved! You can sign in now.',
      });
      return;
    }
    if (existing.status === 'suspended') {
      res.json({
        found: true,
        status: 'suspended',
        hasSignedInBefore,
        message: 'Your account is currently suspended. Contact your administrator.',
      });
      return;
    }
    if (existing.status === 'rejected') {
      res.json({
        found: true,
        status: 'rejected',
        hasSignedInBefore: false,
        message:
          'Your signup request was cancelled by the administrator. You can submit a new signup if needed.',
      });
      return;
    }

      res.json({
        found: true,
        status: 'pending',
        hasSignedInBefore: false,
        reminderCount: existing.reminderCount ?? 0,
        lastReminderAt: existing.lastReminderAt,
        message: 'Your signup is still awaiting administrator approval.',
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/signup-reminder', async (req, res, next) => {
    try {
      if (!checkRateLimit(req, res, 'signup-reminder', 20)) return;
      await ensureAuthStoreLoadedAsync(true);

      const body = req.body as {identifier?: unknown; note?: unknown};
      const identifier =
        typeof body.identifier === 'string' ? body.identifier.trim().toLowerCase() : '';
      const rawNote = typeof body.note === 'string' ? body.note : '';
      const cleanNote = rawNote
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);

      if (!identifier) {
        res.status(400).json({
          ok: false,
          message: 'Enter your username or email to send an approval reminder.',
        } satisfies AuthMessageResponse);
        return;
      }

      const existing = findUserByIdentifier(identifier);
      if (!existing) {
        res.status(404).json({
          ok: false,
          message: 'No signup record found for those details.',
        } satisfies AuthMessageResponse);
        return;
      }

      if (existing.status === 'approved') {
        res.json({
          ok: true,
          status: 'approved',
          message: 'Your account is already approved! You can sign in now.',
        } satisfies AuthMessageResponse);
        return;
      }

      if (existing.status === 'suspended') {
        res.status(403).json({
          ok: false,
          status: 'suspended',
          message: 'Your account is currently suspended. Contact your administrator.',
        } satisfies AuthMessageResponse);
        return;
      }

      if (existing.status === 'rejected') {
        res.status(403).json({
          ok: false,
          status: 'rejected',
          message:
            'Your signup request was cancelled by the administrator. Please submit a new signup.',
        } satisfies AuthMessageResponse);
        return;
      }

      const REMINDER_COOLDOWN_MS = 60 * 1000;
      if (existing.lastReminderAt) {
        const elapsed = Date.now() - new Date(existing.lastReminderAt).getTime();
        if (elapsed >= 0 && elapsed < REMINDER_COOLDOWN_MS) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((REMINDER_COOLDOWN_MS - elapsed) / 1000),
          );
          res.status(429).json({
            ok: false,
            status: 'pending',
            retryAfterSeconds,
            reminderCount: existing.reminderCount ?? 0,
            lastReminderAt: existing.lastReminderAt,
            message: `Reminder already pushed. Please wait ${retryAfterSeconds}s before sending another.`,
          } satisfies AuthMessageResponse);
          return;
        }
      }

      const now = new Date().toISOString();
      existing.reminderCount = (existing.reminderCount ?? 0) + 1;
      existing.lastReminderAt = now;
      if (cleanNote) {
        existing.reminderNote = cleanNote;
      }
      existing.updatedAt = now;
      await persistAuthStoreAsync();

      const adminEmails = usersList
        .filter((u) => u.role === 'admin' && u.status === 'approved' && Boolean(u.email))
        .map((u) => u.email);
      const emailSent =
        adminEmails.length > 0
          ? await sendAdminReminderEmailIfConfigured(existing, adminEmails, cleanNote)
          : false;

      res.json({
        ok: true,
        status: 'pending',
        emailSent,
        reminderCount: existing.reminderCount,
        lastReminderAt: now,
        message: 'Approval reminder pushed to the administrator!',
      } satisfies AuthMessageResponse);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login', async (req, res, next) => {
    try {
      if (!checkRateLimit(req, res, 'login', 25)) return;
      await ensureAuthStoreLoadedAsync(true);

    const body = req.body as {identifier?: unknown; username?: unknown; password?: unknown};
    const rawIdentifier =
      typeof body.identifier === 'string'
        ? body.identifier
        : typeof body.username === 'string'
          ? body.username
          : '';
    const identifier = rawIdentifier.trim().toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';

    if (!identifier || !password) {
      res.status(400).json({
        ok: false,
        message: 'Enter your username or email and password.',
      } satisfies AuthMessageResponse);
      return;
    }

    const envPass = getEnvAdminPassword();
    const envAdminUsername = getEnvAdminUsername();
    const matchedUser = findUserByIdentifier(identifier);

    // If ADMIN_PASSWORD is set in env, it overrides any previous credentials for the admin account
    if (
      envPass &&
      (identifier === envAdminUsername ||
        (matchedUser && matchedUser.username === envAdminUsername))
    ) {
      if (!safeEqualText(password, envPass)) {
        res.status(401).json({
          ok: false,
          message: 'Invalid username/email or password.',
        } satisfies AuthMessageResponse);
        return;
      }
      const envAdminUser = ensureEnvAdminRecord();
      if (!envAdminUser) {
        res.status(500).json({ok: false, message: 'Admin record initialization failed.'});
        return;
      }
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      rateBuckets.delete(`login:${ip}`);
      const now = new Date().toISOString();
      envAdminUser.lastLoginAt = now;
      envAdminUser.lastUsedAt = now;
      envAdminUser.signInCount = (envAdminUser.signInCount ?? 0) + 1;
      envAdminUser.useCount = (envAdminUser.useCount ?? envAdminUser.signInCount - 1) + 1;
      appUsageState = {
        totalUses: appUsageState.totalUses + 1,
        totalLookups: appUsageState.totalLookups,
        totalSignIns: appUsageState.totalSignIns + 1,
        updatedAt: now,
      };
      recordConnectedDevice(req, envAdminUser);
      await persistAuthStoreAsync();
      const {token, expiresAt} = signToken(envAdminUser);
      setSessionCookie(req, res, token);
      res.json({
        token,
        expiresAt,
        user: toPublicUser(envAdminUser),
      } satisfies AuthSessionResponse);
      return;
    }

    const user = matchedUser;
    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({
        ok: false,
        message: 'Invalid username/email or password.',
      } satisfies AuthMessageResponse);
      return;
    }

    if (user.status === 'pending') {
      res.status(403).json({
        ok: false,
        status: 'pending',
        message: 'Your signup is awaiting administrator approval before you can sign in.',
      } satisfies AuthMessageResponse);
      return;
    }

    if (user.status === 'suspended') {
      res.status(403).json({
        ok: false,
        status: 'suspended',
        message: 'Your account has been suspended. Please contact the administrator.',
      } satisfies AuthMessageResponse);
      return;
    }

    if (user.status === 'rejected') {
      res.status(403).json({
        ok: false,
        status: 'rejected',
        message: 'Your signup request was cancelled by the administrator.',
      } satisfies AuthMessageResponse);
      return;
    }

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    rateBuckets.delete(`login:${ip}`);
    const now = new Date().toISOString();
    user.lastLoginAt = now;
    user.lastUsedAt = now;
    user.signInCount = (user.signInCount ?? 0) + 1;
    user.useCount = (user.useCount ?? user.signInCount - 1) + 1;
    appUsageState = {
      totalUses: appUsageState.totalUses + 1,
      totalLookups: appUsageState.totalLookups,
      totalSignIns: appUsageState.totalSignIns + 1,
      updatedAt: now,
    };
    recordConnectedDevice(req, user);
    await persistAuthStoreAsync();

    const {token, expiresAt} = signToken(user);
    setSessionCookie(req, res, token);
      res.json({
        token,
        expiresAt,
        user: toPublicUser(user),
      } satisfies AuthSessionResponse);
    } catch (err) {
      next(err);
    }
  });

  // Restore remembered online session via HttpOnly cookie
  router.post('/auth/session', async (req, res, next) => {
    try {
      await ensureAuthStoreLoadedAsync();
      if (!verifyCookieMutationOrigin(req)) {
        res.status(403).json({ok: false, message: 'Cross-origin session check rejected.'});
        return;
      }

      const cookieToken = parseCookieToken(req);
      if (!cookieToken) {
        res.status(401).json({ok: false, message: 'No active remembered session.'});
        return;
      }

      const payload = verifyToken(cookieToken);
      if (!payload) {
        clearSessionCookie(req, res);
        res.status(401).json({ok: false, message: 'Remembered session expired. Please sign in.'});
        return;
      }

      let user = usersList.find((u) => u.id === payload.uid);
      if (!user && payload.uname && payload.uname === getEnvAdminUsername() && getEnvAdminPassword()) {
        user = ensureEnvAdminRecord() ?? undefined;
      }
      const persistenceMode = getActivePersistenceMode(AUTH_STORE_OPTIONS.githubDefaultPath);
      if (!user && Boolean(process.env.VERCEL) && persistenceMode === 'file' && payload.status === 'approved' && payload.uname) {
        const now = new Date().toISOString();
        user = {
          id: payload.uid,
          username: payload.uname,
          email: payload.email || '',
          fullName: payload.fname || payload.uname,
          storeBranch: payload.branch,
          role: payload.role === 'admin' ? 'admin' : 'user',
          status: 'approved',
          passwordHash: '',
          tokenVersion: payload.ver,
          createdAt: now,
          updatedAt: now,
        };
      }

      if (!user) {
        clearSessionCookie(req, res);
        res.status(401).json({ok: false, message: 'Session is no longer valid. Please sign in.'});
        return;
      }

      if (user.status !== 'approved') {
        clearSessionCookie(req, res);
        res.status(403).json({
          ok: false,
          status: user.status,
          message:
            user.status === 'suspended'
              ? 'Your account has been suspended by the administrator.'
              : user.status === 'rejected'
                ? 'Your signup request was cancelled by the administrator.'
                : 'Your account is waiting for administrator approval.',
        });
        return;
      }

      if (usersList.some((u) => u.id === user!.id) && user.tokenVersion !== payload.ver) {
        clearSessionCookie(req, res);
        res.status(401).json({ok: false, message: 'Session is no longer valid. Please sign in.'});
        return;
      }

      const now = new Date().toISOString();
      user.lastUsedAt = now;
      user.useCount = (user.useCount ?? user.signInCount ?? 0) + 1;
      appUsageState = {
        totalUses: appUsageState.totalUses + 1,
        totalLookups: appUsageState.totalLookups,
        totalSignIns: appUsageState.totalSignIns + 1,
        updatedAt: now,
      };
      recordConnectedDevice(req, user);
      persistAuthStore();
      scheduleRemoteUsagePersist();

      const {token, expiresAt} = signToken(user);
      setSessionCookie(req, res, token);
      res.json({
        token,
        expiresAt,
        user: toPublicUser(user),
      } satisfies AuthSessionResponse);
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/me', requireApprovedUser, (req: AuthenticatedRequest, res) => {
    res.json({user: toPublicUser(req.authUser!)});
  });

  router.post('/auth/logout', async (req, res) => {
    ensureAuthStoreLoaded();
    const authHeader = req.headers.authorization;
    const bearer =
      authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const cookieToken = verifyCookieMutationOrigin(req) ? parseCookieToken(req) : null;
    const rawToken = bearer || cookieToken;
    if (rawToken) {
      const payload = verifyToken(rawToken);
      if (payload) {
        revokedJtis.add(payload.jti);
        const user = usersList.find((u) => u.id === payload.uid);
        if (user && user.tokenVersion === payload.ver) {
          user.tokenVersion += 1;
          await persistAuthStoreAsync();
        }
      }
    }
    clearSessionCookie(req, res);
    res.json({ok: true, message: 'Signed out.'} satisfies AuthMessageResponse);
  });

  router.patch('/auth/profile', requireApprovedUser, async (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const body = req.body as {fullName?: unknown; email?: unknown};

    const nextFullName =
      typeof body.fullName === 'string' ? body.fullName.trim().slice(0, 80) : user.fullName;
    const nextEmail =
      typeof body.email === 'string' ? body.email.trim().toLowerCase() : user.email;

    if (nextFullName.length < 2) {
      res.status(400).json({ok: false, message: 'Full name must be at least 2 characters.'});
      return;
    }
    if (nextEmail && !EMAIL_PATTERN.test(nextEmail)) {
      res.status(400).json({ok: false, message: 'Enter a valid email address.'});
      return;
    }
    if (nextEmail && usersList.some((u) => u.id !== user.id && u.email === nextEmail)) {
      res.status(409).json({ok: false, message: 'That email is already used by another account.'});
      return;
    }

    user.fullName = nextFullName;
    user.email = nextEmail;
    user.updatedAt = new Date().toISOString();
    await persistAuthStoreAsync();

    res.json({user: toPublicUser(user)});
  });

  router.post('/auth/change-password', requireApprovedUser, async (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    if (getEnvAdminPassword() && user.username === getEnvAdminUsername()) {
      res.status(400).json({
        ok: false,
        message: 'This admin password is controlled by ADMIN_PASSWORD in environment secrets.',
      } satisfies AuthMessageResponse);
      return;
    }

    const body = req.body as {currentPassword?: unknown; newPassword?: unknown};
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    if (!currentPassword || !verifyPassword(currentPassword, user.passwordHash)) {
      res.status(400).json({
        ok: false,
        message: 'Current password is incorrect.',
      } satisfies AuthMessageResponse);
      return;
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      res.status(400).json({
        ok: false,
        message: 'New password must be between 8 and 128 characters.',
      } satisfies AuthMessageResponse);
      return;
    }
    if (currentPassword === newPassword) {
      res.status(400).json({
        ok: false,
        message: 'New password must be different from your current password.',
      } satisfies AuthMessageResponse);
      return;
    }

    user.passwordHash = hashPassword(newPassword);
    user.tokenVersion += 1;
    user.adminResetRequested = false;
    user.recoveryCodeHash = undefined;
    user.recoveryCodeExpiresAt = undefined;
    user.updatedAt = new Date().toISOString();
    await persistAuthStoreAsync();

    if (req.authJti) {
      revokedJtis.add(req.authJti);
    }
    const {token, expiresAt} = signToken(user);
    setSessionCookie(req, res, token);
    res.json({
      token,
      expiresAt,
      user: toPublicUser(user),
    } satisfies AuthSessionResponse);
  });

  router.post('/auth/forgot-password', async (req, res, next) => {
    try {
      if (!checkRateLimit(req, res, 'forgot', 15)) return;
      await ensureAuthStoreLoadedAsync(true);

    const body = req.body as {identifier?: unknown; mode?: unknown; note?: unknown};
    const identifier = typeof body.identifier === 'string' ? body.identifier.trim().toLowerCase() : '';
    const mode = body.mode === 'admin' ? 'admin' : 'email';
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 160) : '';

    if (!identifier) {
      res.status(400).json({
        ok: false,
        message: 'Enter your username or registered email address.',
      } satisfies AuthMessageResponse);
      return;
    }

    const user = findUserByIdentifier(identifier);
    let emailSent = false;

    if (user && !(getEnvAdminPassword() && user.username === getEnvAdminUsername())) {
      const now = new Date().toISOString();
      if (mode === 'email' && user.email) {
        const rawCode = crypto.randomBytes(4).toString('hex').toUpperCase();
        user.recoveryCodeHash = sha256Hex(rawCode);
        user.recoveryCodeExpiresAt = new Date(Date.now() + RECOVERY_TTL_MS).toISOString();
        emailSent = await sendRecoveryEmailIfConfigured(user.email, user.username, rawCode);
        if (!emailSent) {
          user.adminResetRequested = true;
          user.adminResetRequestedAt = now;
          user.resetRequestNote = note || 'Email recovery requested (awaiting admin code/reset)';
        }
      } else {
        user.adminResetRequested = true;
        user.adminResetRequestedAt = now;
        user.resetRequestNote = note || 'Requested password reset via admin';
      }
      user.updatedAt = now;
      await persistAuthStoreAsync();
    }

      res.json({
        ok: true,
        emailSent,
        adminResetRequested: !emailSent,
        message: emailSent
          ? 'If that account exists, a recovery code has been sent to its registered email.'
          : 'If that account exists, your reset request has been sent to the administrator (or enter a recovery code issued by your admin below).',
      } satisfies AuthMessageResponse);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/reset-password', async (req, res, next) => {
    try {
      if (!checkRateLimit(req, res, 'reset', 20)) return;
      await ensureAuthStoreLoadedAsync(true);

    const body = req.body as {
      identifier?: unknown;
      recoveryCode?: unknown;
      newPassword?: unknown;
    };
    const identifier = typeof body.identifier === 'string' ? body.identifier.trim().toLowerCase() : '';
    const recoveryCode =
      typeof body.recoveryCode === 'string' ? body.recoveryCode.trim().toUpperCase() : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    if (!identifier || !recoveryCode || newPassword.length < 8 || newPassword.length > 128) {
      res.status(400).json({
        ok: false,
        message: 'Enter your username/email, valid recovery code, and a password of 8–128 characters.',
      } satisfies AuthMessageResponse);
      return;
    }

    const user = findUserByIdentifier(identifier);
    if (getEnvAdminPassword() && user && user.username === getEnvAdminUsername()) {
      res.status(400).json({
        ok: false,
        message: 'This admin password is controlled by ADMIN_PASSWORD in environment secrets.',
      } satisfies AuthMessageResponse);
      return;
    }
    if (
      !user ||
      !user.recoveryCodeHash ||
      !user.recoveryCodeExpiresAt ||
      new Date(user.recoveryCodeExpiresAt).getTime() <= Date.now()
    ) {
      res.status(400).json({
        ok: false,
        message: 'Invalid or expired recovery code.',
      } satisfies AuthMessageResponse);
      return;
    }

    if (!safeEqualText(sha256Hex(recoveryCode), user.recoveryCodeHash)) {
      res.status(400).json({
        ok: false,
        message: 'Invalid or expired recovery code.',
      } satisfies AuthMessageResponse);
      return;
    }

    user.passwordHash = hashPassword(newPassword);
    user.recoveryCodeHash = undefined;
    user.recoveryCodeExpiresAt = undefined;
    user.adminResetRequested = false;
    user.resetRequestNote = undefined;
    user.tokenVersion += 1;
    user.updatedAt = new Date().toISOString();
    await persistAuthStoreAsync();

      res.json({
        ok: true,
        message:
          user.status === 'approved'
            ? 'Password reset complete. You can now sign in with your new password.'
            : 'Password updated. Your account still requires administrator approval to sign in.',
      } satisfies AuthMessageResponse);
    } catch (err) {
      next(err);
    }
  });

  // --- Admin User Management Routes ---
  router.get('/admin/users', requireApprovedUser, requireAdmin, async (_req, res, next) => {
    try {
      await ensureAuthStoreLoadedAsync(true);
      const sorted = [...usersList].sort((a, b) => {
        if (a.status === 'pending' && b.status !== 'pending') return -1;
        if (b.status === 'pending' && a.status !== 'pending') return 1;
        if (a.status === 'pending' && b.status === 'pending') {
          const aHasReminder = Boolean(a.lastReminderAt || (a.reminderCount ?? 0) > 0);
          const bHasReminder = Boolean(b.lastReminderAt || (b.reminderCount ?? 0) > 0);
          if (aHasReminder && !bHasReminder) return -1;
          if (bHasReminder && !aHasReminder) return 1;
          return (b.lastReminderAt || b.createdAt).localeCompare(a.lastReminderAt || a.createdAt);
        }
        if (a.adminResetRequested && !b.adminResetRequested) return -1;
        if (b.adminResetRequested && !a.adminResetRequested) return 1;
        return b.createdAt.localeCompare(a.createdAt);
      });
      const persistenceMode = getActivePersistenceMode(AUTH_STORE_OPTIONS.githubDefaultPath);
      res.json({
        users: sorted.map(toPublicUser),
        branches: knownBranches,
        persistenceMode,
        isEphemeralServerless: Boolean(process.env.VERCEL) && persistenceMode === 'file',
        appUsage: getAppUsageSummary(),
        connectedDevicesCount: getConnectedDevicesCount(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/admin/users', requireApprovedUser, requireAdmin, async (req, res, next) => {
    try {
      await ensureAuthStoreLoadedAsync(true);
      const body = req.body as {
        fullName?: unknown;
        username?: unknown;
        email?: unknown;
        storeBranch?: unknown;
        password?: unknown;
        role?: unknown;
        status?: unknown;
      };

      const fullName = typeof body.fullName === 'string' ? body.fullName.trim().slice(0, 80) : '';
      const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const rawBranch = normalizeBranchName(body.storeBranch);
      const password = typeof body.password === 'string' ? body.password : '';
      const role: UserRole = body.role === 'admin' ? 'admin' : 'user';
      const status: UserStatus =
        body.status === 'pending' || body.status === 'rejected' || body.status === 'suspended'
          ? body.status
          : 'approved';

      if (fullName.length < 2) {
        res.status(400).json({ok: false, message: 'Full name must be at least 2 characters.'});
        return;
      }
      if (rawBranch.length < 2) {
        res.status(400).json({ok: false, message: 'Enter the store / branch for this user.'});
        return;
      }
      if (!USERNAME_PATTERN.test(username)) {
        res.status(400).json({
          ok: false,
          message: 'Username must be 3–32 characters (letters, numbers, ., _, -).',
        });
        return;
      }
      if (email && !EMAIL_PATTERN.test(email)) {
        res.status(400).json({ok: false, message: 'Enter a valid email address or leave blank.'});
        return;
      }
      if (password.length < 8 || password.length > 128) {
        res.status(400).json({
          ok: false,
          message: 'Password must be between 8 and 128 characters.',
        });
        return;
      }
      if (username === getEnvAdminUsername() && getEnvAdminPassword()) {
        res.status(409).json({ok: false, message: 'That username is reserved.'});
        return;
      }
      if (usersList.some((u) => u.username === username || (email && u.email === email))) {
        res.status(409).json({
          ok: false,
          message: 'A user with that username or email already exists.',
        });
        return;
      }

      const storeBranch = registerKnownBranch(rawBranch, false);
      const now = new Date().toISOString();
      const created: StoredUserRecord = {
        id: crypto.randomUUID(),
        username,
        email,
        fullName,
        storeBranch,
        role,
        status,
        passwordHash: hashPassword(password),
        tokenVersion: 1,
        createdAt: now,
        updatedAt: now,
        signInCount: 0,
      };

      usersList.push(created);
      await persistAuthStoreAsync();

      res.status(201).json({user: toPublicUser(created)});
    } catch (err) {
      next(err);
    }
  });

  const findTargetUserByIdOrLocalParam = (paramId: string): StoredUserRecord | undefined => {
    const byId = usersList.find((u) => u.id === paramId);
    if (byId) return byId;
    if (paramId.startsWith('local-')) {
      const uname = paramId.slice(6).trim().toLowerCase();
      if (uname) {
        return usersList.find((u) => u.username === uname);
      }
    }
    return undefined;
  };

  router.patch('/admin/users/:id', requireApprovedUser, requireAdmin, async (req: AuthenticatedRequest, res, next) => {
    try {
      await ensureAuthStoreLoadedAsync(true);
      const target = findTargetUserByIdOrLocalParam(req.params.id);
      if (!target) {
        res.status(404).json({ok: false, message: 'User not found.'});
        return;
      }

      const body = req.body as {
        fullName?: unknown;
        username?: unknown;
        email?: unknown;
        storeBranch?: unknown;
        role?: unknown;
        status?: unknown;
      };

      const nextFullName =
        typeof body.fullName === 'string' ? body.fullName.trim().slice(0, 80) : target.fullName;
      const nextUsername =
        typeof body.username === 'string' ? body.username.trim().toLowerCase() : target.username;
      const nextEmail =
        typeof body.email === 'string' ? body.email.trim().toLowerCase() : target.email;
      const nextBranch =
        typeof body.storeBranch === 'string'
          ? registerKnownBranch(body.storeBranch, false) || undefined
          : target.storeBranch;
      const nextRole: UserRole =
        body.role === 'admin' || body.role === 'user' ? body.role : target.role;
      const nextStatus: UserStatus =
        body.status === 'pending' ||
        body.status === 'approved' ||
        body.status === 'rejected' ||
        body.status === 'suspended'
          ? body.status
          : target.status;

      if (nextFullName.length < 2) {
        res.status(400).json({ok: false, message: 'Full name must be at least 2 characters.'});
        return;
      }
      if (!USERNAME_PATTERN.test(nextUsername)) {
        res.status(400).json({
          ok: false,
          message: 'Username must be 3–32 characters (letters, numbers, ., _, -).',
        });
        return;
      }
      if (nextEmail && !EMAIL_PATTERN.test(nextEmail)) {
        res.status(400).json({ok: false, message: 'Invalid email address.'});
        return;
      }
      if (usersList.some((u) => u.id !== target.id && u.username === nextUsername)) {
        res.status(409).json({ok: false, message: 'Username already belongs to another user.'});
        return;
      }
      if (nextEmail && usersList.some((u) => u.id !== target.id && u.email === nextEmail)) {
        res.status(409).json({ok: false, message: 'Email already belongs to another user.'});
        return;
      }

      if (
        getEnvAdminPassword() &&
        target.username === getEnvAdminUsername() &&
        (nextUsername !== target.username || nextRole !== 'admin' || nextStatus !== 'approved')
      ) {
        res.status(400).json({
          ok: false,
          message:
            'The environment-managed admin account username, role, and active status cannot be changed here.',
        });
        return;
      }

      if (target.id === req.authUser?.id && (nextRole !== 'admin' || nextStatus !== 'approved')) {
        res.status(400).json({
          ok: false,
          message: 'You cannot suspend or demote your own active admin account.',
        });
        return;
      }

      const activeAdminCount = usersList.filter(
        (u) => u.role === 'admin' && u.status === 'approved',
      ).length;
      if (
        target.role === 'admin' &&
        target.status === 'approved' &&
        (nextRole !== 'admin' || nextStatus !== 'approved') &&
        activeAdminCount <= 1
      ) {
        res.status(400).json({
          ok: false,
          message: 'At least one approved administrator account must remain active.',
        });
        return;
      }

      const revokeExistingSession =
        nextStatus !== 'approved' || nextRole !== target.role || nextUsername !== target.username;

      target.fullName = nextFullName;
      target.username = nextUsername;
      target.email = nextEmail;
      target.storeBranch = nextBranch;
      target.role = nextRole;
      target.status = nextStatus;
      if (nextStatus !== 'pending') {
        target.reminderNote = undefined;
      }
      if (revokeExistingSession) {
        target.tokenVersion += 1;
      }
      target.updatedAt = new Date().toISOString();
      await persistAuthStoreAsync();

      res.json({user: toPublicUser(target)});
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/admin/users/:id/reset-password',
    requireApprovedUser,
    requireAdmin,
    async (req, res, next) => {
      try {
        await ensureAuthStoreLoadedAsync(true);
        const target = findTargetUserByIdOrLocalParam(req.params.id);
        if (!target) {
          res.status(404).json({ok: false, message: 'User not found.'});
          return;
        }

        if (getEnvAdminPassword() && target.username === getEnvAdminUsername()) {
          res.status(400).json({
            ok: false,
            message: 'This admin password is controlled by ADMIN_PASSWORD in environment secrets.',
          });
          return;
        }

        const body = req.body as {newPassword?: unknown; generateRecoveryCode?: unknown};
        const now = new Date().toISOString();

        if (body.generateRecoveryCode === true) {
          const recoveryCode = crypto.randomBytes(4).toString('hex').toUpperCase();
          target.recoveryCodeHash = sha256Hex(recoveryCode);
          target.recoveryCodeExpiresAt = new Date(Date.now() + RECOVERY_TTL_MS).toISOString();
          target.updatedAt = now;
          await persistAuthStoreAsync();
          res.json({
            ok: true,
            recoveryCode,
            expiresAt: target.recoveryCodeExpiresAt,
            user: toPublicUser(target),
          });
          return;
        }

        const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
        if (newPassword.length < 8 || newPassword.length > 128) {
          res.status(400).json({
            ok: false,
            message: 'Password must be between 8 and 128 characters.',
          });
          return;
        }

        target.passwordHash = hashPassword(newPassword);
        target.tokenVersion += 1;
        target.adminResetRequested = false;
        target.resetRequestNote = undefined;
        target.recoveryCodeHash = undefined;
        target.recoveryCodeExpiresAt = undefined;
        target.updatedAt = now;
        await persistAuthStoreAsync();

        res.json({
          ok: true,
          message: `Password reset for ${target.username}.`,
          user: toPublicUser(target),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete('/admin/users/:id', requireApprovedUser, requireAdmin, async (req: AuthenticatedRequest, res, next) => {
    try {
      await ensureAuthStoreLoadedAsync(true);
      const resolvedTarget = findTargetUserByIdOrLocalParam(req.params.id);
      const index = resolvedTarget ? usersList.indexOf(resolvedTarget) : -1;
      if (index === -1) {
        res.status(404).json({ok: false, message: 'User not found.'});
        return;
      }

      const target = usersList[index];
      if (getEnvAdminPassword() && target.username === getEnvAdminUsername()) {
        res.status(400).json({
          ok: false,
          message: 'Cannot delete the environment-managed administrator account.',
        });
        return;
      }
      if (target.id === req.authUser?.id) {
        res.status(400).json({ok: false, message: 'You cannot delete your own active admin account.'});
        return;
      }

      const activeAdminCount = usersList.filter(
        (u) => u.role === 'admin' && u.status === 'approved',
      ).length;
      if (target.role === 'admin' && target.status === 'approved' && activeAdminCount <= 1) {
        res.status(400).json({
          ok: false,
          message: 'Cannot delete the only active administrator account.',
        });
        return;
      }

      usersList.splice(index, 1);
      await persistAuthStoreAsync();

      res.json({ok: true, deletedId: target.id});
    } catch (err) {
      next(err);
    }
  });

  return router;
}
