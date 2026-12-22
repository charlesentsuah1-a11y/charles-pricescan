import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express, {type NextFunction, type Request, type Response} from 'express';
import {
  type RedisUserRecord,
  SESSION_TTL_SECONDS,
  checkRedisRateLimit,
  clearRedisRateLimit,
  createSession,
  deleteSession,
  deleteUserRecord,
  evaluateUserTrialAccess,
  getAppUsageSummary,
  getRedis,
  getRedisBackendStatus,
  getScopedShopReports,
  getSessionEmail,
  getUserByEmail,
  getUserById,
  getUserByIdentifier,
  getUserByUsername,
  hashPassword,
  listAllUsers,
  listKnownBranches,
  normalizeEmail,
  normalizeUsername,
  recordAppUsageEvent,
  recordConnectedDeviceInRedis,
  refreshSession,
  registerKnownBranch,
  reindexSessionEmail,
  revokeAllUserSessionsRedis,
  saveNewUser,
  toPublicUser,
  updateExistingUser,
  userExistsByEmail,
  verifyPassword,
} from '../lib/redis.ts';
import type {
  AuthMessageResponse,
  AuthSessionResponse,
  AuthStatusResponse,
  AuthUser,
  SubscriptionStatus,
  UserRole,
  UserStatus,
} from '../src/types/catalog.ts';

const SESSION_COOKIE_NAME = 'demaadi_session';
const TOKEN_TTL_MS = SESSION_TTL_SECONDS * 1000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,32}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAC_ADDRESS_PATTERN = /^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/;
const DEVICE_ID_PATTERN = /^[a-zA-Z0-9._:-]{6,80}$/;

export interface AuthenticatedRequest extends Request {
  authUser?: RedisUserRecord;
  authToken?: string;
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

function extractRequestToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (bearer) return bearer;
  }
  return parseCookieToken(req);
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
  const encoded = encodeURIComponent(token);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encoded}`,
    'Path=/',
    `Max-Age=${SESSION_TTL_SECONDS}`,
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
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'Max-Age=0', 'HttpOnly'];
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
    if (
      extraAllowed.includes(parsedOrigin.origin.toLowerCase()) ||
      extraAllowed.includes(originHost)
    ) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

export function verifyCookieMutationOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (origin) {
    return isTrustedOriginUrl(origin, req);
  }
  return true;
}

function extractClientDeviceInfo(req: Request): {
  id: string;
  macAddress?: string;
  deviceType: 'mac' | 'device_id';
} | null {
  const rawMac =
    typeof req.headers['x-client-mac'] === 'string' ? req.headers['x-client-mac'].trim() : '';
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
    req.body &&
    typeof req.body === 'object' &&
    typeof (req.body as {deviceId?: unknown}).deviceId === 'string'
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

async function checkRateLimit(
  req: Request,
  res: Response,
  scope: string,
  maxRequests = 30,
  windowSeconds = 300,
): Promise<boolean> {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const allowed = await checkRedisRateLimit(scope, ip, maxRequests, windowSeconds);
  if (!allowed) {
    res.status(429).json({
      ok: false,
      message: 'Too many attempts. Please wait a few minutes and try again.',
    } satisfies AuthMessageResponse);
    return false;
  }
  return true;
}

function getBlockedStatusMessage(status: UserStatus): string {
  if (status === 'suspended') {
    return 'Your account has been suspended. Please contact the administrator.';
  }
  if (status === 'disabled') {
    return 'Your account has been disabled. Please contact the administrator.';
  }
  if (status === 'pending') {
    return 'Your account is pending administrator approval.';
  }
  return 'Your account access was cancelled by the administrator.';
}

async function verifyPaystackReferenceExpress(
  reference: string,
): Promise<{verified: boolean; reason?: 'unconfigured' | 'invalid'; message?: string}> {
  const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim() || '';
  if (!secretKey) {
    return {
      verified: false,
      reason: 'unconfigured',
      message: 'Payment verification is not configured on the server yet. Please contact the administrator.',
    };
  }
  try {
    const resp = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${secretKey}`,
          Accept: 'application/json',
        },
      },
    );
    const data = (await resp.json().catch(() => ({}))) as {
      status?: boolean;
      data?: {status?: string};
      message?: string;
    };
    if (resp.ok && data.status === true && data.data?.status === 'success') {
      return {verified: true};
    }
    return {
      verified: false,
      reason: 'invalid',
      message: data.message || 'Paystack reference could not be verified as paid.',
    };
  } catch {
    return {
      verified: false,
      reason: 'invalid',
      message: 'Unable to reach Paystack to verify payment right now.',
    };
  }
}

async function resolveUniqueUsername(email: string, requestedUsername?: string): Promise<string> {
  const cleanedRequested = requestedUsername ? normalizeUsername(requestedUsername) : '';
  if (cleanedRequested && USERNAME_PATTERN.test(cleanedRequested)) {
    const existing = await getUserByUsername(cleanedRequested);
    if (!existing) return cleanedRequested;
  }
  const baseRaw = email
    .split('@')[0]
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '');
  const base = (baseRaw.length >= 3 ? baseRaw : `user_${baseRaw || 'staff'}`).slice(0, 24);
  if (!(await getUserByUsername(base))) {
    return base;
  }
  for (let i = 0; i < 5; i += 1) {
    const candidate = `${base.slice(0, 20)}_${crypto.randomBytes(2).toString('hex')}`;
    if (!(await getUserByUsername(candidate))) {
      return candidate;
    }
  }
  return `u_${crypto.randomBytes(6).toString('hex')}`;
}

function getConfiguredAdminSpec(): {
  username: string;
  email: string;
  displayName: string;
  password: string;
} | null {
  const password = process.env.ADMIN_PASSWORD ?? '';
  if (!password) {
    return null;
  }
  const rawIdentifier = process.env.ADMIN_USERNAME?.trim() || 'Admin';
  if (rawIdentifier.includes('@')) {
    const email = normalizeEmail(rawIdentifier);
    const localPart = email.split('@')[0] || 'admin';
    const cleanUsername = localPart.replace(/[^a-z0-9._-]/g, '').slice(0, 32) || 'admin';
    return {
      username: normalizeUsername(cleanUsername),
      email,
      displayName: 'Administrator',
      password,
    };
  }
  const cleanUsername =
    normalizeUsername(rawIdentifier).replace(/[^a-z0-9._-]/g, '').slice(0, 32) || 'admin';
  return {
    username: cleanUsername,
    email: `${cleanUsername}@demaadi.local`,
    displayName: rawIdentifier,
    password,
  };
}

let adminEnsuredCache: {key: string; spec: ReturnType<typeof getConfiguredAdminSpec>; expiresAt: number} | null = null;

async function ensureConfiguredAdminInRedis(): Promise<ReturnType<typeof getConfiguredAdminSpec>> {
  const spec = getConfiguredAdminSpec();
  if (!spec) {
    return null;
  }
  const cacheKey = `${getRedisBackendStatus()}|${spec.email}|${spec.username}`;
  if (adminEnsuredCache && adminEnsuredCache.key === cacheKey && Date.now() < adminEnsuredCache.expiresAt) {
    return adminEnsuredCache.spec;
  }

  const [existingByEmail, existingByUsername] = await Promise.all([
    getUserByEmail(spec.email),
    getUserByUsername(spec.username),
  ]);
  const existing = existingByEmail ?? existingByUsername;
  const now = new Date().toISOString();

  if (!existing) {
    await saveNewUser({
      id: crypto.randomUUID(),
      name: spec.displayName,
      fullName: spec.displayName,
      email: spec.email,
      username: spec.username,
      passwordHash: hashPassword(spec.password),
      role: 'admin',
      status: 'approved',
      createdAt: now,
      updatedAt: now,
      signInCount: 0,
      useCount: 0,
    });
    return spec;
  }

  const canClaimUsername = !existingByUsername || existingByUsername.id === existing.id;
  const nextUsername = canClaimUsername ? spec.username : existing.username;
  const needsPasswordSync =
    !existing.passwordHash || !verifyPassword(spec.password, existing.passwordHash);
  const needsRoleOrStatusSync = existing.role !== 'admin' || existing.status !== 'approved';
  const needsUsernameSync = existing.username !== nextUsername;

  if (needsPasswordSync || needsRoleOrStatusSync || needsUsernameSync) {
    await updateExistingUser(existing, {
      ...existing,
      username: nextUsername,
      passwordHash: needsPasswordSync ? hashPassword(spec.password) : existing.passwordHash,
      role: 'admin',
      status: 'approved',
      updatedAt: now,
    });
  }

  adminEnsuredCache = {
    key: `${getRedisBackendStatus()}|${spec.email}|${spec.username}`,
    spec,
    expiresAt: Date.now() + 5 * 60_000,
  };
  return spec;
}

function isEnvManagedAdminRecord(user: RedisUserRecord): boolean {
  const spec = getConfiguredAdminSpec();
  if (!spec) return false;
  return (
    user.role === 'admin' &&
    (user.email === spec.email || user.username === spec.username)
  );
}

const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateOneTimeRecoveryCode(length = 8): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += RECOVERY_CODE_ALPHABET[bytes[i]! % RECOVERY_CODE_ALPHABET.length];
  }
  return out;
}

export async function requireApprovedUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractRequestToken(req);
    if (!token) {
      res.status(401).json({ok: false, message: 'Authentication required.'});
      return;
    }

    const sessionEmail = await getSessionEmail(token);
    if (!sessionEmail) {
      res.status(401).json({ok: false, message: 'Session expired or invalid. Please sign in.'});
      return;
    }

    const user = await getUserByEmail(sessionEmail);
    if (!user) {
      res.status(401).json({ok: false, message: 'Account not found. Please sign in again.'});
      return;
    }

    const activeUser = user;
    if (activeUser.status !== 'approved') {
      res.status(403).json({
        ok: false,
        status: activeUser.status,
        message: getBlockedStatusMessage(activeUser.status),
      });
      return;
    }

    const trialAccess = evaluateUserTrialAccess(activeUser);
    if (!trialAccess.hasAccess) {
      res.status(403).json({
        ok: false,
        code: 'TRIAL_EXPIRED',
        trialExpired: true,
        trialExpiresAt: activeUser.trialExpiresAt,
        message:
          'Your Trial Version has expired. A subscription payment is required to restore full access.',
      } satisfies AuthMessageResponse);
      return;
    }

    await recordConnectedDeviceInRedis(extractClientDeviceInfo(req), activeUser);
    req.authUser = activeUser;
    req.authToken = token;
    next();
  } catch (err) {
    next(err);
  }
}

export async function optionalApprovedUser(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractRequestToken(req);
    if (!token) {
      next();
      return;
    }
    const sessionEmail = await getSessionEmail(token);
    if (!sessionEmail) {
      next();
      return;
    }
    const user = await getUserByEmail(sessionEmail);
    if (user && user.status === 'approved') {
      req.authUser = user;
      req.authToken = token;
    }
  } catch {
    // Gracefully allow catalog lookup/comparison even if Redis is unavailable or rate-limited
  }
  next();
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

  router.get('/auth/status', async (req, res, next) => {
    try {
      await recordConnectedDeviceInRedis(extractClientDeviceInfo(req));
      const [availableBranches, adminSpec] = await Promise.all([
        listKnownBranches(),
        ensureConfiguredAdminInRedis(),
      ]);
      res.json({
        bootstrapRequired: false,
        defaultAdminUsername: adminSpec?.username || 'Admin',
        emailDeliveryConfigured: false,
        envAdminOverride: Boolean(adminSpec),
        availableBranches,
        defaultBranch: '',
      } satisfies AuthStatusResponse);
    } catch (err) {
      next(err);
    }
  });

  // Rewrite Signup: if user:{email} exists, show "Account already exists".
  // Else hash password, save user, create session, log them in.
  router.post('/auth/signup', async (req, res, next) => {
    try {
      if (!(await checkRateLimit(req, res, 'signup', 30))) return;
      await ensureConfiguredAdminInRedis();

      const body = req.body as {
        name?: unknown;
        fullName?: unknown;
        username?: unknown;
        email?: unknown;
        phoneNumber?: unknown;
        storeBranch?: unknown;
        password?: unknown;
        acceptedTrialTerms?: unknown;
      };

      const rawName =
        typeof body.name === 'string' && body.name.trim()
          ? body.name
          : typeof body.fullName === 'string'
            ? body.fullName
            : '';
      const name = rawName.trim().slice(0, 80);
      const rawEmail = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
      const phoneNumber = typeof body.phoneNumber === 'string' ? body.phoneNumber.trim().slice(0, 24) : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
      const rawBranch = typeof body.storeBranch === 'string' ? body.storeBranch.trim() : '';

      const cleanUsernameSlug = rawUsername
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '.')
        .replace(/^\.+|\.+$/g, '')
        .slice(0, 32);
      const email =
        rawEmail ||
        (cleanUsernameSlug ? `${cleanUsernameSlug}@demaadi.local` : '');

      if (!email || !EMAIL_PATTERN.test(email)) {
        res.status(400).json({
          ok: false,
          message: 'Please enter a valid username or email address.',
        } satisfies AuthMessageResponse);
        return;
      }

      if (name.length < 2) {
        res.status(400).json({
          ok: false,
          message: 'Please enter your full name.',
        } satisfies AuthMessageResponse);
        return;
      }

      if (password.length < 4 || password.length > 128) {
        res.status(400).json({
          ok: false,
          message: 'Password must be between 4 and 128 characters.',
        } satisfies AuthMessageResponse);
        return;
      }

      if ((await userExistsByEmail(email)) || (cleanUsernameSlug && (await getUserByUsername(cleanUsernameSlug)))) {
        res.status(409).json({
          ok: false,
          existingAccount: true,
          message: 'Account already exists',
        } satisfies AuthMessageResponse);
        return;
      }

      const allUsers = await listAllUsers();
      const hasApprovedAdmin = allUsers.some(
        (u) => u.role === 'admin' && u.status === 'approved',
      );
      const isBootstrapAdmin = allUsers.length === 0 && !hasApprovedAdmin;
      const role: UserRole = isBootstrapAdmin ? 'admin' : 'user';
      const status: UserStatus = 'approved';
      const username = await resolveUniqueUsername(email, rawUsername);
      const storeBranch = (rawBranch ? await registerKnownBranch(rawBranch) : '') || 'Main Store';
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      const trialExpiresAt = new Date(nowMs + THIRTY_DAYS_MS).toISOString();

      const newUser: RedisUserRecord = {
        id: crypto.randomUUID(),
        name,
        fullName: name,
        email,
        username,
        phoneNumber: phoneNumber || undefined,
        storeBranch,
        passwordHash: hashPassword(password),
        role,
        status,
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
        lastUsedAt: now,
        signInCount: 1,
        useCount: 1,
        trialTermsAcceptedAt: now,
        subscriptionStatus: isBootstrapAdmin ? 'exempt' : 'trial',
        trialStartedAt: isBootstrapAdmin ? undefined : now,
        trialExpiresAt: isBootstrapAdmin ? undefined : trialExpiresAt,
      };

      const savedUser = await saveNewUser(newUser);
      await recordConnectedDeviceInRedis(extractClientDeviceInfo(req), savedUser);

      const {token, expiresAt} = await createSession(savedUser.email);
      await recordAppUsageEvent(savedUser.email, 'signin', 1, 0);

      setSessionCookie(req, res, token);
      res.status(201).json({
        token,
        expiresAt,
        user: toPublicUser(savedUser),
      } satisfies AuthSessionResponse);
    } catch (err) {
      next(err);
    }
  });

  // Rewrite Login: get user from Redis, check password hash.
  // If correct, create session. If wrong, show "Invalid email or password".
  router.post('/auth/login', async (req, res, next) => {
    try {
      if (!(await checkRateLimit(req, res, 'login', 35))) return;
      await ensureConfiguredAdminInRedis();

      const body = req.body as {email?: unknown; identifier?: unknown; username?: unknown; password?: unknown};
      const rawIdentifier =
        typeof body.email === 'string'
          ? body.email
          : typeof body.identifier === 'string'
            ? body.identifier
            : typeof body.username === 'string'
              ? body.username
              : '';
      const identifier = normalizeEmail(rawIdentifier);
      const password = typeof body.password === 'string' ? body.password : '';

      if (!identifier || !password) {
        res.status(400).json({
          ok: false,
          message: 'Enter your email and password.',
        } satisfies AuthMessageResponse);
        return;
      }

      const idAllowed = await checkRedisRateLimit('login-id', identifier, 8, 900);
      if (!idAllowed) {
        res.setHeader('Retry-After', '900');
        res.status(429).json({
          ok: false,
          message: 'Too many failed login attempts for this account. Please wait 15 minutes and try again.',
        } satisfies AuthMessageResponse);
        return;
      }

      const user = await getUserByIdentifier(identifier);
      if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
        res.status(401).json({
          ok: false,
          message: 'Invalid email or password',
        } satisfies AuthMessageResponse);
        return;
      }

      if (user.status !== 'approved') {
        await clearRedisRateLimit('login-id', identifier);
        res.status(403).json({
          ok: false,
          status: user.status,
          message: getBlockedStatusMessage(user.status),
        } satisfies AuthMessageResponse);
        return;
      }

      const approvedUser = user;

      const trialAccess = evaluateUserTrialAccess(approvedUser);
      if (!trialAccess.hasAccess) {
        await clearRedisRateLimit('login-id', identifier);
        res.status(403).json({
          ok: false,
          code: 'TRIAL_EXPIRED',
          trialExpired: true,
          trialExpiresAt: approvedUser.trialExpiresAt,
          user: toPublicUser(approvedUser),
          message:
            'Your Trial Version has expired. Subscription payment is required, and full access will be restored after successful payment.',
        } satisfies AuthMessageResponse);
        return;
      }

      await clearRedisRateLimit('login-id', identifier);
      const now = new Date().toISOString();
      const updatedUser = await updateExistingUser(approvedUser, {
        ...approvedUser,
        adminResetRequested: false,
        adminResetRequestedAt: undefined,
        resetRequestNote: undefined,
        recoveryCodeHash: undefined,
        recoveryCodeExpiresAt: undefined,
        lastLoginAt: now,
        lastUsedAt: now,
        signInCount: (approvedUser.signInCount ?? 0) + 1,
        useCount: (approvedUser.useCount ?? approvedUser.signInCount ?? 0) + 1,
        updatedAt: now,
      });

      const {token, expiresAt} = await createSession(updatedUser.email);
      await Promise.all([
        recordConnectedDeviceInRedis(extractClientDeviceInfo(req), updatedUser),
        recordAppUsageEvent(updatedUser.email, 'signin', 1, 0),
      ]);

      setSessionCookie(req, res, token);
      res.json({
        token,
        expiresAt,
        user: toPublicUser(updatedUser),
      } satisfies AuthSessionResponse);
    } catch (err) {
      next(err);
    }
  });

  // Submit subscription payment confirmation reference after trial expiration
  router.post('/auth/subscription-request', async (req, res, next) => {
    try {
      if (!(await checkRateLimit(req, res, 'sub-request', 15))) return;
      const body = req.body as {
        identifier?: unknown;
        email?: unknown;
        password?: unknown;
        paymentRef?: unknown;
      };
      const rawIdentifier =
        typeof body.identifier === 'string'
          ? body.identifier
          : typeof body.email === 'string'
            ? body.email
            : '';
      const identifier = normalizeEmail(rawIdentifier.slice(0, 120));
      const password = typeof body.password === 'string' ? body.password : '';
      const paymentRef =
        typeof body.paymentRef === 'string'
          ? body.paymentRef.replace(/\s+/g, ' ').trim().slice(0, 120)
          : '';

      if (!identifier || !password) {
        res.status(400).json({
          ok: false,
          message: 'Enter your registered email/username and password to submit payment confirmation.',
        } satisfies AuthMessageResponse);
        return;
      }
      if (paymentRef.length < 2) {
        res.status(400).json({
          ok: false,
          message: 'Enter your payment reference or transaction receipt details.',
        } satisfies AuthMessageResponse);
        return;
      }

      const user = await getUserByIdentifier(identifier);
      if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
        res.status(401).json({
          ok: false,
          message: 'Invalid email or password.',
        } satisfies AuthMessageResponse);
        return;
      }

      const now = new Date().toISOString();
      await updateExistingUser(user, {
        ...user,
        subscriptionPaymentRequested: true,
        subscriptionPaymentRef: paymentRef,
        subscriptionPaymentRequestedAt: now,
        updatedAt: now,
      });

      res.json({
        ok: true,
        message:
          'Payment confirmation submitted. Full access will be restored once your subscription payment is verified.',
      } satisfies AuthMessageResponse);
    } catch (err) {
      next(err);
    }
  });

  // Immediate Paystack Mobile Money subscription activation
  router.post('/auth/subscription-activate', async (req, res, next) => {
    try {
      const token = extractRequestToken(req);
      let user: RedisUserRecord | null = null;
      if (token) {
        const sessionEmail = await getSessionEmail(token);
        if (sessionEmail) {
          user = await getUserByEmail(sessionEmail);
        }
      }

      const body = req.body as {
        identifier?: unknown;
        password?: unknown;
        momoPaidNumber?: unknown;
        momoNetwork?: unknown;
        paystackReference?: unknown;
      };

      if (!user && typeof body.identifier === 'string') {
        const cleanId = normalizeEmail(body.identifier);
        const idAllowed = await checkRedisRateLimit('sub-act-id', cleanId, 8, 900);
        if (!idAllowed) {
          res.setHeader('Retry-After', '900');
          res.status(429).json({ok: false, message: 'Too many attempts. Please wait and try again.'});
          return;
        }
        const candidate = await getUserByIdentifier(cleanId);
        if (
          candidate &&
          typeof body.password === 'string' &&
          verifyPassword(body.password, candidate.passwordHash)
        ) {
          await clearRedisRateLimit('sub-act-id', cleanId);
          user = candidate;
        }
      }

      if (!user) {
        res.status(401).json({ok: false, message: 'Authentication required.'});
        return;
      }

      if (user.status !== 'approved') {
        res.status(403).json({ok: false, status: user.status, message: getBlockedStatusMessage(user.status)});
        return;
      }

      const paystackRef =
        typeof body.paystackReference === 'string' ? body.paystackReference.trim().slice(0, 120) : '';
      if (paystackRef.length < 3) {
        res.status(400).json({ok: false, message: 'Please enter a valid Paystack reference.'});
        return;
      }

      const payCheck = await verifyPaystackReferenceExpress(paystackRef);
      if (!payCheck.verified) {
        res.status(payCheck.reason === 'unconfigured' ? 503 : 402).json({
          ok: false,
          message: payCheck.message || 'Payment verification failed.',
        });
        return;
      }

      const momoPaidNumber =
        typeof body.momoPaidNumber === 'string' ? body.momoPaidNumber.trim().slice(0, 24) : '';
      const rawNet = typeof body.momoNetwork === 'string' ? body.momoNetwork.trim() : '';
      const momoNetwork =
        rawNet === 'MTN' || rawNet === 'Telecel' || rawNet === 'AT' ? rawNet : undefined;

      const today = new Date().toISOString().slice(0, 10);
      const endDt = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
      const nowIso = new Date().toISOString();

      const updated = await updateExistingUser(user, {
        ...user,
        subscriptionStatus: 'active',
        subscriptionActivatedAt: nowIso,
        subscriptionStartDate: today,
        subscriptionEndDate: endDt,
        momoPaymentNumber: momoPaidNumber || user.momoPaymentNumber,
        momoNetwork: momoNetwork || user.momoNetwork,
        paystackReference: paystackRef,
        subscriptionPaymentRequested: false,
        subscriptionPaymentRef: paystackRef,
        updatedAt: nowIso,
      });

      res.json({
        ok: true,
        user: toPublicUser(updated),
        message: `Payment received. Your subscription is active until ${endDt}`,
      });
    } catch (err) {
      next(err);
    }
  });

  // Account recovery step 1: request administrator reset or recovery code (no account enumeration)
  router.post('/auth/recover-request', async (req, res, next) => {
    try {
      if (!(await checkRateLimit(req, res, 'recover-request', 15))) return;
      await ensureConfiguredAdminInRedis();

      const body = req.body as {
        identifier?: unknown;
        email?: unknown;
        username?: unknown;
        note?: unknown;
      };
      const rawIdentifier =
        typeof body.identifier === 'string'
          ? body.identifier
          : typeof body.email === 'string'
            ? body.email
            : typeof body.username === 'string'
              ? body.username
              : '';
      const identifier = normalizeEmail(rawIdentifier.slice(0, 120));
      const cleanNote =
        typeof body.note === 'string'
          ? body.note.replace(/\s+/g, ' ').trim().slice(0, 240)
          : '';

      if (!identifier) {
        res.status(400).json({
          ok: false,
          message: 'Enter your registered email address or username.',
        } satisfies AuthMessageResponse);
        return;
      }

      const user = await getUserByIdentifier(identifier);
      if (
        user &&
        !isEnvManagedAdminRecord(user) &&
        (user.status === 'approved' || user.status === 'pending')
      ) {
        const now = new Date().toISOString();
        await updateExistingUser(user, {
          ...user,
          adminResetRequested: true,
          adminResetRequestedAt: now,
          resetRequestNote: cleanNote || user.resetRequestNote,
          updatedAt: now,
        });
      }

      res.json({
        ok: true,
        adminResetRequested: true,
        message:
          'If an active account matches that email or username, your recovery request has been logged for your administrator. Ask your administrator for a temporary password or one-time recovery code.',
      } satisfies AuthMessageResponse);
    } catch (err) {
      next(err);
    }
  });

  // Account recovery step 2: complete password reset with an admin-issued one-time recovery code
  router.post('/auth/recover-complete', async (req, res, next) => {
    try {
      if (!(await checkRateLimit(req, res, 'recover-complete', 15))) return;
      await ensureConfiguredAdminInRedis();

      const body = req.body as {
        identifier?: unknown;
        email?: unknown;
        recoveryCode?: unknown;
        newPassword?: unknown;
      };
      const rawIdentifier =
        typeof body.identifier === 'string'
          ? body.identifier
          : typeof body.email === 'string'
            ? body.email
            : '';
      const identifier = normalizeEmail(rawIdentifier.slice(0, 120));
      const recoveryCode =
        typeof body.recoveryCode === 'string'
          ? body.recoveryCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
          : '';
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

      if (!identifier || recoveryCode.length < 6 || recoveryCode.length > 32) {
        res.status(400).json({
          ok: false,
          message: 'Enter your email or username and a valid recovery code.',
        } satisfies AuthMessageResponse);
        return;
      }

      if (newPassword.length < 4 || newPassword.length > 128) {
        res.status(400).json({
          ok: false,
          message: 'New password must be between 4 and 128 characters.',
        } satisfies AuthMessageResponse);
        return;
      }

      const user = await getUserByIdentifier(identifier);
      const expiresMs = user?.recoveryCodeExpiresAt ? Date.parse(user.recoveryCodeExpiresAt) : 0;
      const isCodeValid = Boolean(
        user &&
          !isEnvManagedAdminRecord(user) &&
          user.status === 'approved' &&
          user.recoveryCodeHash &&
          Number.isFinite(expiresMs) &&
          expiresMs > Date.now() &&
          verifyPassword(recoveryCode, user.recoveryCodeHash),
      );

      if (!user || !isCodeValid) {
        res.status(401).json({
          ok: false,
          message: 'Invalid or expired recovery code.',
        } satisfies AuthMessageResponse);
        return;
      }

      const now = new Date().toISOString();
      const updatedUser = await updateExistingUser(user, {
        ...user,
        passwordHash: hashPassword(newPassword),
        adminResetRequested: false,
        adminResetRequestedAt: undefined,
        resetRequestNote: undefined,
        recoveryCodeHash: undefined,
        recoveryCodeExpiresAt: undefined,
        lastLoginAt: now,
        lastUsedAt: now,
        signInCount: (user.signInCount ?? 0) + 1,
        useCount: (user.useCount ?? user.signInCount ?? 0) + 1,
        updatedAt: now,
      });

      await revokeAllUserSessionsRedis(updatedUser.email);
      const {token, expiresAt} = await createSession(updatedUser.email);
      await Promise.all([
        recordConnectedDeviceInRedis(extractClientDeviceInfo(req), updatedUser),
        recordAppUsageEvent(updatedUser.email, 'signin', 1, 0),
      ]);

      setSessionCookie(req, res, token);
      res.json({
        token,
        expiresAt,
        user: toPublicUser(updatedUser),
      } satisfies AuthSessionResponse);
    } catch (err) {
      next(err);
    }
  });

  // Check session token in cookie against Redis on page load. If found, keep user logged in.
  const handleCheckSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (req.method === 'POST' && !verifyCookieMutationOrigin(req)) {
        res.status(403).json({ok: false, message: 'Cross-origin session check rejected.'});
        return;
      }

      const token = extractRequestToken(req);
      if (!token) {
        res.status(401).json({ok: false, message: 'No active session.'});
        return;
      }

      const email = await getSessionEmail(token);
      if (!email) {
        clearSessionCookie(req, res);
        res.status(401).json({ok: false, message: 'Session expired. Please sign in.'});
        return;
      }

      const user = await getUserByEmail(email);
      if (!user) {
        await deleteSession(token);
        clearSessionCookie(req, res);
        res.status(401).json({ok: false, message: 'Session is no longer valid. Please sign in.'});
        return;
      }

      const sessionUser = user;
      if (sessionUser.status !== 'approved') {
        await revokeAllUserSessionsRedis(sessionUser.email);
        clearSessionCookie(req, res);
        res.status(403).json({
          ok: false,
          status: sessionUser.status,
          message: getBlockedStatusMessage(sessionUser.status),
        });
        return;
      }

      const trialAccess = evaluateUserTrialAccess(sessionUser);
      if (!trialAccess.hasAccess) {
        await deleteSession(token);
        clearSessionCookie(req, res);
        res.status(403).json({
          ok: false,
          code: 'TRIAL_EXPIRED',
          trialExpired: true,
          trialExpiresAt: sessionUser.trialExpiresAt,
          user: toPublicUser(sessionUser),
          message:
            'Your Trial Version has expired. A subscription payment is required to restore full access.',
        } satisfies AuthMessageResponse);
        return;
      }

      const now = new Date().toISOString();
      const updatedUser = await updateExistingUser(sessionUser, {
        ...sessionUser,
        lastUsedAt: now,
        useCount: (sessionUser.useCount ?? sessionUser.signInCount ?? 0) + 1,
        updatedAt: now,
      });

      await Promise.all([
        refreshSession(token),
        recordConnectedDeviceInRedis(extractClientDeviceInfo(req), updatedUser),
      ]);
      setSessionCookie(req, res, token);
      res.json({
        token,
        expiresAt: new Date(Date.now() + TOKEN_TTL_MS).toISOString(),
        user: toPublicUser(updatedUser),
      } satisfies AuthSessionResponse);
    } catch (err) {
      next(err);
    }
  };

  router.get('/auth/session', handleCheckSession);
  router.post('/auth/session', handleCheckSession);

  router.get('/auth/me', requireApprovedUser, (req: AuthenticatedRequest, res) => {
    res.json({user: toPublicUser(req.authUser!)});
  });

  // Rewrite Logout: delete session from Redis and clear cookie.
  router.post('/auth/logout', async (req, res, next) => {
    try {
      const token = extractRequestToken(req);
      if (token) {
        await deleteSession(token);
      }
      clearSessionCookie(req, res);
      res.json({ok: true, message: 'Signed out.'} satisfies AuthMessageResponse);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/auth/profile', requireApprovedUser, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = req.authUser!;
      const body = req.body as {fullName?: unknown; name?: unknown; email?: unknown};

      const rawName =
        typeof body.fullName === 'string'
          ? body.fullName
          : typeof body.name === 'string'
            ? body.name
            : user.fullName;
      const nextFullName = rawName.trim().slice(0, 80);
      const nextEmail =
        typeof body.email === 'string' && body.email.trim()
          ? normalizeEmail(body.email)
          : user.email;

      if (nextFullName.length < 2) {
        res.status(400).json({ok: false, message: 'Full name must be at least 2 characters.'});
        return;
      }
      if (!EMAIL_PATTERN.test(nextEmail)) {
        res.status(400).json({ok: false, message: 'Enter a valid email address.'});
        return;
      }
      if (nextEmail !== user.email && (await userExistsByEmail(nextEmail))) {
        res.status(409).json({ok: false, message: 'That email is already used by another account.'});
        return;
      }

      const updated = await updateExistingUser(user, {
        ...user,
        name: nextFullName,
        fullName: nextFullName,
        email: nextEmail,
        updatedAt: new Date().toISOString(),
      });

      if (nextEmail !== user.email && req.authToken) {
        await reindexSessionEmail(req.authToken, user.email, nextEmail);
      }

      res.json({user: toPublicUser(updated)});
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/auth/change-password',
    requireApprovedUser,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.authUser!;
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

        const updatedUser = await updateExistingUser(user, {
          ...user,
          passwordHash: hashPassword(newPassword),
          updatedAt: new Date().toISOString(),
        });

        await revokeAllUserSessionsRedis(updatedUser.email);
        const {token, expiresAt} = await createSession(updatedUser.email);
        setSessionCookie(req, res, token);

        res.json({
          token,
          expiresAt,
          user: toPublicUser(updatedUser),
        } satisfies AuthSessionResponse);
      } catch (err) {
        next(err);
      }
    },
  );

  // --- Admin User Management Routes (backed by Upstash Redis) ---

  router.get('/admin/users', requireApprovedUser, requireAdmin, async (_req, res, next) => {
    try {
      const [allUsers, branches, appUsage] = await Promise.all([
        listAllUsers(),
        listKnownBranches(),
        getAppUsageSummary(),
      ]);

      const sorted = [...allUsers].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json({
        users: sorted.map(toPublicUser),
        branches,
        persistenceMode: 'redis',
        isEphemeralServerless: false,
        appUsage,
        connectedDevicesCount: appUsage.connectedDevicesCount ?? 0,
      });
    } catch (err) {
      next(err);
    }
  });

  // --- Legacy Account Recovery & Migration Audit (Admin-only, never exposes credentials/hashes) ---

  interface ParsedLegacyUserRow {
    sourceFile: string;
    id: string;
    username: string;
    email: string;
    fullName: string;
    phoneNumber?: string;
    storeBranch?: string;
    role: UserRole;
    status: UserStatus;
    passwordHash: string;
    subscriptionStatus?: SubscriptionStatus;
    trialStartedAt?: string;
    trialExpiresAt?: string;
    subscriptionStartDate?: string;
    subscriptionEndDate?: string;
    momoPaymentNumber?: string;
    momoNetwork?: 'MTN' | 'Telecel' | 'AT';
    paystackReference?: string;
    createdAt: string;
    updatedAt: string;
    lastLoginAt?: string;
    signInCount?: number;
  }

  interface LegacyMigrationAccountEntry {
    id: string;
    username: string;
    email: string;
    fullName: string;
    storeBranch?: string;
    role: UserRole;
    status: UserStatus;
    createdAt: string;
    lastLoginAt?: string;
    sources: string[];
    migrationStatus: 'exists' | 'missing' | 'duplicate' | 'needs_review';
    note: string;
  }

  interface LegacyMigrationLogEntry {
    reconciledAt: string;
    triggeredBy: string;
    backupKey: string | null;
    importedCount: number;
    skippedExistingCount: number;
    skippedDuplicateCount: number;
    failedCount: number;
    importedEmails: string[];
  }

  function parseSqlTuple(raw: string): Array<string | null> {
    const values: Array<string | null> = [];
    let i = 0;
    const len = raw.length;
    while (i < len) {
      while (i < len && /\s/.test(raw[i]!)) i += 1;
      if (i >= len) break;
      if (raw[i] === "'") {
        i += 1;
        let out = '';
        while (i < len) {
          if (raw[i] === "'" && raw[i + 1] === "'") {
            out += "'";
            i += 2;
          } else if (raw[i] === "'") {
            i += 1;
            break;
          } else {
            out += raw[i]!;
            i += 1;
          }
        }
        values.push(out);
      } else {
        let token = '';
        while (i < len && raw[i] !== ',') {
          token += raw[i]!;
          i += 1;
        }
        const trimmed = token.trim();
        values.push(trimmed.toUpperCase() === 'NULL' ? null : trimmed);
      }
      while (i < len && /\s/.test(raw[i]!)) i += 1;
      if (raw[i] === ',') i += 1;
    }
    return values;
  }

  function extractClosingParen(text: string, openIndex: number): number {
    let depth = 0;
    let inString = false;
    for (let i = openIndex; i < text.length; i += 1) {
      const ch = text[i]!;
      if (inString) {
        if (ch === "'" && text[i + 1] === "'") {
          i += 1;
        } else if (ch === "'") {
          inString = false;
        }
      } else if (ch === "'") {
        inString = true;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function parseLegacySqlUsers(fileName: 'd1-users.sql' | 'd1-seed.sql'): {
    available: boolean;
    rows: ParsedLegacyUserRow[];
  } {
    const dataDir = path.resolve(process.cwd(), 'data');
    const resolved = path.resolve(dataDir, fileName);
    if (!resolved.startsWith(dataDir + path.sep) || !fs.existsSync(resolved)) {
      return {available: false, rows: []};
    }

    const sql = fs.readFileSync(resolved, 'utf8');
    const rows: ParsedLegacyUserRow[] = [];
    const marker = 'INSERT INTO users (';
    let cursor = 0;

    while (cursor < sql.length) {
      const startIdx = sql.indexOf(marker, cursor);
      if (startIdx === -1) break;
      const colsOpen = startIdx + 'INSERT INTO users '.length;
      const colsClose = extractClosingParen(sql, colsOpen);
      if (colsClose === -1) break;
      const valuesMarkerIdx = sql.indexOf('VALUES', colsClose);
      if (valuesMarkerIdx === -1) break;
      const valsOpen = sql.indexOf('(', valuesMarkerIdx);
      if (valsOpen === -1) break;
      const valsClose = extractClosingParen(sql, valsOpen);
      if (valsClose === -1) break;
      cursor = valsClose + 1;

      const cols = sql
        .slice(colsOpen + 1, colsClose)
        .split(',')
        .map((c) => c.trim().replace(/^["'`]|["'`]$/g, '').toLowerCase());
      const vals = parseSqlTuple(sql.slice(valsOpen + 1, valsClose));
      if (cols.length !== vals.length) continue;

      const record: Record<string, string | null> = {};
      for (let idx = 0; idx < cols.length; idx += 1) {
        record[cols[idx]!] = vals[idx] ?? null;
      }

      const id = (record.id || '').trim();
      const email = normalizeEmail(record.email || '');
      const username = normalizeUsername(record.username || '');
      const passwordHash = (record.password_hash || '').trim();
      if (!id || !email || !username) continue;

      const rawRole = (record.role || '').toLowerCase();
      const role: UserRole = rawRole === 'admin' ? 'admin' : 'user';
      const rawStatus = (record.status || '').toLowerCase();
      const status: UserStatus =
        rawStatus === 'pending' || rawStatus === 'rejected' || rawStatus === 'suspended'
          ? rawStatus
          : 'approved';
      const rawSub = (record.subscription_status || '').toLowerCase();
      const subscriptionStatus: SubscriptionStatus | undefined =
        rawSub === 'trial' || rawSub === 'active' || rawSub === 'expired' || rawSub === 'exempt'
          ? rawSub
          : undefined;
      const rawNetwork = (record.momo_network || '').trim();
      const momoNetwork =
        rawNetwork === 'MTN' || rawNetwork === 'Telecel' || rawNetwork === 'AT'
          ? rawNetwork
          : undefined;
      const parsedSignIns = Number.parseInt(record.sign_in_count || '0', 10);

      rows.push({
        sourceFile: fileName,
        id,
        username,
        email,
        fullName: (record.full_name || username).trim().slice(0, 80),
        phoneNumber: record.phone_number?.trim() || undefined,
        storeBranch: record.store_branch?.trim() || undefined,
        role,
        status,
        passwordHash,
        subscriptionStatus,
        trialStartedAt: record.signup_date?.trim() || undefined,
        trialExpiresAt: record.trial_end_date?.trim() || undefined,
        subscriptionStartDate: record.subscription_start_date?.trim() || undefined,
        subscriptionEndDate: record.subscription_end_date?.trim() || undefined,
        momoPaymentNumber: record.momo_payment_number?.trim() || undefined,
        momoNetwork,
        paystackReference: record.paystack_reference?.trim() || undefined,
        createdAt: record.created_at?.trim() || new Date().toISOString(),
        updatedAt: record.updated_at?.trim() || new Date().toISOString(),
        lastLoginAt: record.last_login_at?.trim() || undefined,
        signInCount: Number.isFinite(parsedSignIns) && parsedSignIns >= 0 ? parsedSignIns : 0,
      });
    }

    return {available: true, rows};
  }

  async function buildLegacyMigrationAudit() {
    const liveUsers = await listAllUsers();
    const d1UsersParsed = parseLegacySqlUsers('d1-users.sql');
    const d1SeedParsed = parseLegacySqlUsers('d1-seed.sql');

    const liveByEmail = new Map<string, RedisUserRecord>();
    const liveById = new Map<string, RedisUserRecord>();
    const liveByUsername = new Map<string, RedisUserRecord>();
    for (const u of liveUsers) {
      liveByEmail.set(normalizeEmail(u.email), u);
      liveById.set(u.id, u);
      liveByUsername.set(normalizeUsername(u.username), u);
    }

    const discovered = new Map<
      string,
      {row: ParsedLegacyUserRow; sources: Set<string>; conflict: boolean}
    >();

    for (const source of [d1UsersParsed, d1SeedParsed]) {
      for (const row of source.rows) {
        const key = row.email;
        const existing = discovered.get(key);
        if (existing) {
          existing.sources.add(row.sourceFile);
          if (existing.row.id !== row.id || existing.row.username !== row.username) {
            existing.conflict = true;
          }
        } else {
          discovered.set(key, {
            row,
            sources: new Set([row.sourceFile]),
            conflict: false,
          });
        }
      }
    }

    const accounts: LegacyMigrationAccountEntry[] = [];
    const missingRows: ParsedLegacyUserRow[] = [];
    let alreadyExisting = 0;
    let duplicateCount = 0;
    let needsReviewCount = 0;

    // Include live users in report (read-only, zero credential exposure)
    const seenEmails = new Set<string>();
    for (const [email, entry] of discovered.entries()) {
      seenEmails.add(email);
      const liveMatchByEmail = liveByEmail.get(email);
      const liveMatchById = liveById.get(entry.row.id);
      const liveMatchByUsername = liveByUsername.get(entry.row.username);

      const hasValidHash = Boolean(
        entry.row.passwordHash && entry.row.passwordHash.includes(':'),
      );

      let migrationStatus: LegacyMigrationAccountEntry['migrationStatus'] = 'missing';
      let note = 'Present in legacy SQL archive and ready to import.';

      if (liveMatchByEmail) {
        alreadyExisting += 1;
        migrationStatus = 'exists';
        note = 'Verified in active database.';
      } else if (liveMatchById || liveMatchByUsername) {
        duplicateCount += 1;
        migrationStatus = 'duplicate';
        note = 'Matches an existing account ID or username — skipped to prevent duplicates.';
      } else if (entry.conflict || !hasValidHash) {
        needsReviewCount += 1;
        migrationStatus = 'needs_review';
        note = entry.conflict
          ? 'Conflicting ID/username across archive files.'
          : 'Missing compatible password hash format.';
      } else {
        missingRows.push(entry.row);
      }

      accounts.push({
        id: entry.row.id,
        username: entry.row.username,
        email: entry.row.email,
        fullName: entry.row.fullName,
        storeBranch: entry.row.storeBranch,
        role: entry.row.role,
        status: entry.row.status,
        createdAt: entry.row.createdAt,
        lastLoginAt: entry.row.lastLoginAt,
        sources: Array.from(entry.sources),
        migrationStatus,
        note,
      });
    }

    for (const live of liveUsers) {
      const email = normalizeEmail(live.email);
      if (seenEmails.has(email)) continue;
      alreadyExisting += 1;
      accounts.push({
        id: live.id,
        username: live.username,
        email: live.email,
        fullName: live.fullName,
        storeBranch: live.storeBranch,
        role: live.role,
        status: live.status,
        createdAt: live.createdAt,
        lastLoginAt: live.lastLoginAt,
        sources: ['active-db'],
        migrationStatus: 'exists',
        note: 'Active database record.',
      });
    }

    let lastMigrationLog: LegacyMigrationLogEntry | null = null;
    try {
      const redis = getRedis();
      const rawLog = await redis.get<string | LegacyMigrationLogEntry>('users:migration_log');
      if (rawLog) {
        lastMigrationLog =
          typeof rawLog === 'string'
            ? (JSON.parse(rawLog) as LegacyMigrationLogEntry)
            : rawLog;
      }
    } catch {
      lastMigrationLog = null;
    }

    const backendStatus = getRedisBackendStatus();
    return {
      report: {
        generatedAt: new Date().toISOString(),
        activeBackend: backendStatus,
        remoteSourcesReachable: backendStatus === 'upstash-redis',
        sources: [
          {
            name: 'active-db',
            available: true,
            count: liveUsers.length,
          },
          {
            name: 'd1-users.sql',
            available: d1UsersParsed.available,
            count: d1UsersParsed.rows.length,
          },
          {
            name: 'd1-seed.sql',
            available: d1SeedParsed.available,
            count: d1SeedParsed.rows.length,
          },
        ],
        totalDiscovered: accounts.length,
        alreadyExisting,
        missingCount: missingRows.length,
        duplicateCount,
        failedCount: 0,
        needsReviewCount,
        accounts: accounts.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        lastMigrationLog,
      },
      missingRows,
      liveUsers,
    };
  }

  router.get(
    '/admin/users/migration-report',
    requireApprovedUser,
    requireAdmin,
    async (_req, res, next) => {
      try {
        const {report} = await buildLegacyMigrationAudit();
        res.json(report);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/users/reconcile-legacy',
    requireApprovedUser,
    requireAdmin,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const {report, missingRows, liveUsers} = await buildLegacyMigrationAudit();
        const redis = getRedis();
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupKey = `users:backup:${timestamp}`;
        let backupSaved: string | null = null;

        if (missingRows.length > 0) {
          await redis.set(
            backupKey,
            JSON.stringify(liveUsers.map(toPublicUser)),
          );
          backupSaved = backupKey;
        }

        let importedCount = 0;
        let failedCount = 0;
        const importedEmails: string[] = [];

        for (const row of missingRows) {
          try {
            if (
              (await userExistsByEmail(row.email)) ||
              (await getUserById(row.id)) ||
              (await getUserByUsername(row.username))
            ) {
              continue;
            }
            const record: RedisUserRecord = {
              id: row.id,
              name: row.fullName,
              fullName: row.fullName,
              email: row.email,
              username: row.username,
              storeBranch: row.storeBranch,
              passwordHash: row.passwordHash,
              role: row.role === 'admin' ? 'admin' : 'user',
              status: row.status,
              createdAt: row.createdAt,
              updatedAt: new Date().toISOString(),
              lastLoginAt: row.lastLoginAt,
              signInCount: row.signInCount ?? 0,
              subscriptionStatus: row.subscriptionStatus,
              trialStartedAt: row.trialStartedAt,
              trialExpiresAt: row.trialExpiresAt,
              subscriptionStartDate: row.subscriptionStartDate,
              subscriptionEndDate: row.subscriptionEndDate,
              momoPaymentNumber: row.momoPaymentNumber,
              momoNetwork: row.momoNetwork,
              paystackReference: row.paystackReference,
            };
            await saveNewUser(record);
            importedCount += 1;
            importedEmails.push(row.email);
          } catch {
            failedCount += 1;
          }
        }

        const logEntry: LegacyMigrationLogEntry = {
          reconciledAt: new Date().toISOString(),
          triggeredBy: req.authUser?.username || 'admin',
          backupKey: backupSaved,
          importedCount,
          skippedExistingCount: report.alreadyExisting,
          skippedDuplicateCount: report.duplicateCount,
          failedCount,
          importedEmails,
        };
        await redis.set('users:migration_log', JSON.stringify(logEntry));

        const updated = await buildLegacyMigrationAudit();
        res.json({
          ...updated.report,
          reconciliationResult: logEntry,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/admin/users', requireApprovedUser, requireAdmin, async (req, res, next) => {
    try {
      const body = req.body as {
        fullName?: unknown;
        name?: unknown;
        username?: unknown;
        email?: unknown;
        storeBranch?: unknown;
        password?: unknown;
        role?: unknown;
        status?: unknown;
      };

      const rawName =
        typeof body.fullName === 'string'
          ? body.fullName
          : typeof body.name === 'string'
            ? body.name
            : '';
      const fullName = rawName.trim().slice(0, 80);
      const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
      const rawUsername = typeof body.username === 'string' ? normalizeUsername(body.username) : '';
      const rawBranch = typeof body.storeBranch === 'string' ? body.storeBranch.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const role: UserRole = body.role === 'admin' ? 'admin' : 'user';
      const status: UserStatus =
        body.status === 'pending' ||
        body.status === 'rejected' ||
        body.status === 'suspended' ||
        body.status === 'disabled'
          ? body.status
          : 'approved';

      if (fullName.length < 2) {
        res.status(400).json({ok: false, message: 'Full name must be at least 2 characters.'});
        return;
      }
      if (!email || !EMAIL_PATTERN.test(email)) {
        res.status(400).json({ok: false, message: 'Enter a valid email address.'});
        return;
      }
      if (password.length < 8 || password.length > 128) {
        res.status(400).json({
          ok: false,
          message: 'Password must be between 8 and 128 characters.',
        });
        return;
      }
      if (await userExistsByEmail(email)) {
        res.status(409).json({
          ok: false,
          message: 'Account already exists',
        });
        return;
      }

      const username = await resolveUniqueUsername(email, rawUsername);
      const storeBranch = rawBranch ? await registerKnownBranch(rawBranch) : undefined;
      const now = new Date().toISOString();

      const created = await saveNewUser({
        id: crypto.randomUUID(),
        name: fullName,
        fullName,
        email,
        username,
        storeBranch: storeBranch || undefined,
        role,
        status,
        passwordHash: hashPassword(password),
        createdAt: now,
        updatedAt: now,
        signInCount: 0,
        useCount: 0,
      });

      res.status(201).json({user: toPublicUser(created)});
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/admin/users/restore-access',
    requireApprovedUser,
    requireAdmin,
    async (req, res, next) => {
      try {
        if (!verifyCookieMutationOrigin(req)) {
          res.status(403).json({ok: false, message: 'Cross-origin request rejected.'});
          return;
        }
        const allUsers = await listAllUsers();
        const nowMs = Date.now();
        const now = new Date(nowMs).toISOString();
        let restoredStatusCount = 0;
        let extendedTrialCount = 0;
        const updatedUsers: AuthUser[] = [];

        for (const u of allUsers) {
          let changed = false;
          let nextStatus: UserStatus = u.status;
          let nextSubStatus: SubscriptionStatus | undefined = u.subscriptionStatus;
          let nextTrialStartedAt = u.trialStartedAt;
          let nextTrialExpiresAt = u.trialExpiresAt;
          let nextPaymentRequested = u.subscriptionPaymentRequested;

          if (
            u.status === 'pending' ||
            u.status === 'suspended' ||
            u.status === 'rejected' ||
            u.status === 'disabled'
          ) {
            nextStatus = 'approved';
            restoredStatusCount += 1;
            changed = true;
          }

          if (u.role !== 'admin' && u.subscriptionStatus !== 'exempt') {
            const evalRes = evaluateUserTrialAccess(u, nowMs);
            if (!evalRes.hasAccess) {
              nextSubStatus = 'trial';
              nextTrialStartedAt = u.trialStartedAt || now;
              nextTrialExpiresAt = new Date(nowMs + THIRTY_DAYS_MS).toISOString();
              nextPaymentRequested = false;
              extendedTrialCount += 1;
              changed = true;
            }
          }

          if (changed) {
            const updated = await updateExistingUser(u, {
              ...u,
              status: nextStatus,
              subscriptionStatus: nextSubStatus,
              trialStartedAt: nextTrialStartedAt,
              trialExpiresAt: nextTrialExpiresAt,
              subscriptionPaymentRequested: nextPaymentRequested,
              updatedAt: now,
            });
            updatedUsers.push(toPublicUser(updated));
          } else {
            updatedUsers.push(toPublicUser(u));
          }
        }

        const sorted = [...updatedUsers].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        res.json({
          ok: true,
          restoredStatusCount,
          extendedTrialCount,
          users: sorted,
          message:
            restoredStatusCount === 0 && extendedTrialCount === 0
              ? 'All accounts are already approved with active access.'
              : `Restored ${restoredStatusCount} account(s) and continued ${extendedTrialCount} trial period(s) by 30 days.`,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/admin/users/:id',
    requireApprovedUser,
    requireAdmin,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const target = await getUserById(req.params.id);
        if (!target) {
          res.status(404).json({ok: false, message: 'User not found.'});
          return;
        }

        const body = req.body as {
          fullName?: unknown;
          name?: unknown;
          username?: unknown;
          email?: unknown;
          storeBranch?: unknown;
          role?: unknown;
          status?: unknown;
          subscriptionStatus?: unknown;
          subscriptionAction?: unknown;
        };

        const rawName =
          typeof body.fullName === 'string'
            ? body.fullName
            : typeof body.name === 'string'
              ? body.name
              : target.fullName;
        const nextFullName = rawName.trim().slice(0, 80);
        const nextUsername =
          typeof body.username === 'string' && body.username.trim()
            ? normalizeUsername(body.username)
            : target.username;
        const nextEmail =
          typeof body.email === 'string' && body.email.trim()
            ? normalizeEmail(body.email)
            : target.email;
        const nextBranch =
          typeof body.storeBranch === 'string'
            ? (await registerKnownBranch(body.storeBranch)) || undefined
            : target.storeBranch;
        const nextRole: UserRole =
          body.role === 'admin' || body.role === 'user' ? body.role : target.role;
        const nextStatus: UserStatus =
          body.status === 'pending' ||
          body.status === 'approved' ||
          body.status === 'rejected' ||
          body.status === 'suspended' ||
          body.status === 'disabled'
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
        if (!EMAIL_PATTERN.test(nextEmail)) {
          res.status(400).json({ok: false, message: 'Invalid email address.'});
          return;
        }

        if (nextEmail !== target.email && (await userExistsByEmail(nextEmail))) {
          res.status(409).json({ok: false, message: 'Email already belongs to another user.'});
          return;
        }
        if (nextUsername !== target.username) {
          const usernameOwner = await getUserByUsername(nextUsername);
          if (usernameOwner && usernameOwner.id !== target.id) {
            res.status(409).json({ok: false, message: 'Username already belongs to another user.'});
            return;
          }
        }

        if (target.id === req.authUser?.id && (nextRole !== 'admin' || nextStatus !== 'approved')) {
          res.status(400).json({
            ok: false,
            message: 'You cannot suspend or demote your own active admin account.',
          });
          return;
        }

        const allUsers = await listAllUsers();
        const activeAdminCount = allUsers.filter(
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

        const nowMs = Date.now();
        const now = new Date(nowMs).toISOString();
        let nextSubscriptionStatus: SubscriptionStatus | undefined = target.subscriptionStatus;
        let nextTrialStartedAt = target.trialStartedAt;
        let nextTrialExpiresAt = target.trialExpiresAt;
        let nextSubscriptionActivatedAt = target.subscriptionActivatedAt;
        let nextPaymentRequested = target.subscriptionPaymentRequested;
        let nextPaymentRef = target.subscriptionPaymentRef;
        let nextPaymentRequestedAt = target.subscriptionPaymentRequestedAt;

        const requestedSubAction =
          typeof body.subscriptionAction === 'string' ? body.subscriptionAction : '';
        const requestedSubStatus =
          body.subscriptionStatus === 'trial' ||
          body.subscriptionStatus === 'active' ||
          body.subscriptionStatus === 'expired' ||
          body.subscriptionStatus === 'exempt'
            ? body.subscriptionStatus
            : undefined;

        if (requestedSubAction === 'activate_paid' || requestedSubStatus === 'active') {
          nextSubscriptionStatus = 'active';
          nextSubscriptionActivatedAt = now;
          nextPaymentRequested = false;
          nextPaymentRef = undefined;
          nextPaymentRequestedAt = undefined;
        } else if (requestedSubAction === 'continue_trial') {
          const existingExpMs = target.trialExpiresAt ? Date.parse(target.trialExpiresAt) : Number.NaN;
          const baseMs = Number.isFinite(existingExpMs) && existingExpMs > nowMs ? existingExpMs : nowMs;
          nextSubscriptionStatus = 'trial';
          nextTrialStartedAt = target.trialStartedAt || now;
          nextTrialExpiresAt = new Date(baseMs + THIRTY_DAYS_MS).toISOString();
          nextPaymentRequested = false;
        } else if (requestedSubAction === 'start_trial' || requestedSubStatus === 'trial') {
          nextSubscriptionStatus = 'trial';
          nextTrialStartedAt = now;
          nextTrialExpiresAt = new Date(nowMs + THIRTY_DAYS_MS).toISOString();
          nextPaymentRequested = false;
        } else if (requestedSubAction === 'expire_trial' || requestedSubStatus === 'expired') {
          nextSubscriptionStatus = 'expired';
        } else if (requestedSubStatus === 'exempt') {
          nextSubscriptionStatus = 'exempt';
        } else if (
          target.status === 'pending' &&
          nextStatus === 'approved' &&
          target.subscriptionStatus === 'trial'
        ) {
          // Ensure newly approved trial accounts receive a full 30-day window from approval
          nextTrialStartedAt = now;
          nextTrialExpiresAt = new Date(nowMs + THIRTY_DAYS_MS).toISOString();
        }

        const updated = await updateExistingUser(target, {
          ...target,
          name: nextFullName,
          fullName: nextFullName,
          username: nextUsername,
          email: nextEmail,
          storeBranch: nextBranch,
          role: nextRole,
          status: nextStatus,
          subscriptionStatus: nextSubscriptionStatus,
          trialStartedAt: nextTrialStartedAt,
          trialExpiresAt: nextTrialExpiresAt,
          subscriptionActivatedAt: nextSubscriptionActivatedAt,
          subscriptionPaymentRequested: nextPaymentRequested,
          subscriptionPaymentRef: nextPaymentRef,
          subscriptionPaymentRequestedAt: nextPaymentRequestedAt,
          updatedAt: now,
        });

        if (nextStatus !== 'approved' || nextEmail !== target.email) {
          await revokeAllUserSessionsRedis(target.email);
        }

        res.json({user: toPublicUser(updated)});
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/users/:id/reset-password',
    requireApprovedUser,
    requireAdmin,
    async (req, res, next) => {
      try {
        const target = await getUserById(req.params.id);
        if (!target) {
          res.status(404).json({ok: false, message: 'User not found.'});
          return;
        }

        const body = req.body as {newPassword?: unknown};
        const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
        if (newPassword.length < 8 || newPassword.length > 128) {
          res.status(400).json({
            ok: false,
            message: 'Password must be between 8 and 128 characters.',
          });
          return;
        }

        const updated = await updateExistingUser(target, {
          ...target,
          passwordHash: hashPassword(newPassword),
          adminResetRequested: false,
          adminResetRequestedAt: undefined,
          resetRequestNote: undefined,
          recoveryCodeHash: undefined,
          recoveryCodeExpiresAt: undefined,
          updatedAt: new Date().toISOString(),
        });

        await revokeAllUserSessionsRedis(updated.email);
        res.json({
          ok: true,
          message: `Password reset for ${updated.email}.`,
          user: toPublicUser(updated),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/admin/users/:id/recovery-code',
    requireApprovedUser,
    requireAdmin,
    async (req, res, next) => {
      try {
        const target = await getUserById(req.params.id);
        if (!target) {
          res.status(404).json({ok: false, message: 'User not found.'});
          return;
        }
        if (isEnvManagedAdminRecord(target)) {
          res.status(400).json({
            ok: false,
            message:
              'This administrator password is managed via ADMIN_PASSWORD environment settings.',
          });
          return;
        }

        const recoveryCode = generateOneTimeRecoveryCode(8);
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        const updated = await updateExistingUser(target, {
          ...target,
          recoveryCodeHash: hashPassword(recoveryCode),
          recoveryCodeExpiresAt: expiresAt,
          updatedAt: new Date().toISOString(),
        });

        res.json({
          ok: true,
          recoveryCode,
          expiresAt,
          message: `One-time recovery code generated for ${updated.email}.`,
          user: toPublicUser(updated),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/admin/users/:id',
    requireApprovedUser,
    requireAdmin,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const target = await getUserById(req.params.id);
        if (!target) {
          res.status(404).json({ok: false, message: 'User not found.'});
          return;
        }
        if (target.id === req.authUser?.id) {
          res.status(400).json({
            ok: false,
            message: 'You cannot delete your own active admin account.',
          });
          return;
        }

        const allUsers = await listAllUsers();
        const activeAdminCount = allUsers.filter(
          (u) => u.role === 'admin' && u.status === 'approved',
        ).length;
        if (target.role === 'admin' && target.status === 'approved' && activeAdminCount <= 1) {
          res.status(400).json({
            ok: false,
            message: 'Cannot delete the only active administrator account.',
          });
          return;
        }

        await deleteUserRecord(target);
        res.json({ok: true, deletedId: target.id});
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

export {getAppUsageSummary, getScopedShopReports};
