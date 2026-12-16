import {resolveKnownOrCustomBranch} from '../constants/storeBranches.ts';
import type {AuthUser, RememberedAuthSummary, UserRole, UserStatus} from '../types/catalog.ts';

const OFFLINE_ACCOUNTS_STORAGE_KEY = 'demaadi_offline_accounts_v1';
const ACTIVE_SESSION_STORAGE_KEY = 'demaadi_active_offline_session_v1';
const OFFLINE_PENDING_SIGNUPS_KEY = 'demaadi_offline_pending_signups_v1';
const REMEMBERED_CREDENTIALS_KEY = 'demaadi_remembered_credentials_v1';
const LAST_AUTH_IDENTIFIER_KEY = 'demaadi_last_auth_identifier_v1';

const PBKDF2_ITERATIONS = 100_000;
const FALLBACK_SHA256_ITERATIONS = 1_500;
const MAX_REMEMBERED_ACCOUNTS = 25;

type HashMethod = 'pbkdf2' | 'sha256-iter';

interface OfflineAccountRecord {
  id: string;
  username: string;
  email: string;
  fullName: string;
  storeBranch?: string;
  role: UserRole;
  status: UserStatus;
  userSnapshot: AuthUser;
  salt?: string;
  passwordHash?: string;
  hashMethod?: HashMethod;
  hasOfflineVerifier: boolean;
  hasSignedInBefore: boolean;
  lastSignedInAt: string;
  isLocalOfflineAccount?: boolean;
}

export interface CachedSessionRecord {
  user: AuthUser;
  cachedAt: string;
  mode: 'online' | 'offline';
}

export interface PendingOfflineSignup {
  id: string;
  fullName: string;
  email: string;
  username: string;
  storeBranch: string;
  createdAt: string;
}

export type OfflineVerifyResult =
  | {
      ok: true;
      user: AuthUser;
      remembered: true;
    }
  | {
      ok: false;
      reason: 'not_found' | 'no_verifier' | 'wrong_password' | 'not_approved' | 'trial_expired';
      message: string;
      matchedAccount?: RememberedAuthSummary;
    };

function safeReadStorage(key: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private mode failures
  }
}

function safeRemoveStorage(key: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage failures
  }
}

export function normalizeAuthIdentifier(raw: string | undefined | null): string {
  return (raw ?? '').trim().toLowerCase();
}

function deriveUsernameFromIdentifier(identifier: string, fullName?: string): string {
  const cleanId = identifier.trim();
  const baseSource = cleanId.includes('@')
    ? cleanId.split('@')[0] || fullName || 'staff'
    : cleanId || fullName || 'staff';
  const cleaned = baseSource
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 32);
  return cleaned || `staff.${Date.now().toString(36).slice(-4)}`;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function generateSaltHex(length = 16): string {
  const bytes = new Uint8Array(length);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytesToHex(bytes);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

// Pure-JS SHA-256 fallback for plain HTTP LAN environments where crypto.subtle is unavailable
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Bytes(data: Uint8Array): Uint8Array {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

async function computePasswordHash(
  password: string,
  salt: string,
  preferredMethod?: HashMethod,
): Promise<{hash: string; method: HashMethod}> {
  const encoder = new TextEncoder();
  const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;

  if (subtle && preferredMethod !== 'sha256-iter') {
    try {
      const keyMaterial = await subtle.importKey(
        'raw',
        encoder.encode(password),
        'PBKDF2',
        false,
        ['deriveBits'],
      );
      const derived = await subtle.deriveBits(
        {
          name: 'PBKDF2',
          salt: encoder.encode(salt),
          iterations: PBKDF2_ITERATIONS,
          hash: 'SHA-256',
        },
        keyMaterial,
        256,
      );
      return {
        hash: bytesToHex(new Uint8Array(derived)),
        method: 'pbkdf2',
      };
    } catch {
      // Fall through to deterministic iterated SHA-256 if Web Crypto fails
    }
  }

  let digest = sha256Bytes(encoder.encode(`${salt}:${password}`));
  const saltBytes = encoder.encode(salt);
  for (let i = 0; i < FALLBACK_SHA256_ITERATIONS; i += 1) {
    const combined = new Uint8Array(digest.length + saltBytes.length);
    combined.set(digest, 0);
    combined.set(saltBytes, digest.length);
    digest = sha256Bytes(combined);
  }
  return {
    hash: bytesToHex(digest),
    method: 'sha256-iter',
  };
}

function readOfflineAccounts(): OfflineAccountRecord[] {
  const raw = safeReadStorage(OFFLINE_ACCOUNTS_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (rec): rec is OfflineAccountRecord =>
        Boolean(
          rec &&
            typeof rec === 'object' &&
            typeof (rec as OfflineAccountRecord).id === 'string' &&
            typeof (rec as OfflineAccountRecord).username === 'string' &&
            (rec as OfflineAccountRecord).userSnapshot,
        ),
    );
  } catch {
    return [];
  }
}

function writeOfflineAccounts(accounts: OfflineAccountRecord[]): void {
  const trimmed = [...accounts]
    .sort((a, b) => Date.parse(b.lastSignedInAt || '') - Date.parse(a.lastSignedInAt || ''))
    .slice(0, MAX_REMEMBERED_ACCOUNTS);
  safeWriteStorage(OFFLINE_ACCOUNTS_STORAGE_KEY, JSON.stringify(trimmed));
}

function toSummary(rec: OfflineAccountRecord): RememberedAuthSummary {
  return {
    username: rec.username,
    email: rec.email,
    fullName: rec.fullName,
    storeBranch: rec.storeBranch,
    role: rec.role,
    status: rec.status,
    hasSignedInBefore: rec.hasSignedInBefore,
    hasOfflineVerifier: rec.hasOfflineVerifier,
    lastSignedInAt: rec.lastSignedInAt,
  };
}

export function isCachedTrialExpired(user: AuthUser): boolean {
  if (user.role === 'admin' || user.subscriptionStatus === 'exempt' || user.subscriptionStatus === 'active') {
    return false;
  }
  if (user.isTrialExpired || user.subscriptionStatus === 'expired') {
    return true;
  }
  if (user.subscriptionStatus === 'trial' && user.trialExpiresAt) {
    const expMs = Date.parse(user.trialExpiresAt);
    if (Number.isFinite(expMs) && expMs < Date.now()) {
      return true;
    }
  }
  return false;
}

export function getRememberedOfflineAccounts(): RememberedAuthSummary[] {
  return readOfflineAccounts()
    .filter((rec) => rec.status === 'approved')
    .sort((a, b) => Date.parse(b.lastSignedInAt || '') - Date.parse(a.lastSignedInAt || ''))
    .map(toSummary);
}

function matchAccountIndex(accounts: OfflineAccountRecord[], identifier: string): number {
  const norm = normalizeAuthIdentifier(identifier);
  if (!norm) return -1;
  return accounts.findIndex(
    (rec) =>
      normalizeAuthIdentifier(rec.email) === norm ||
      normalizeAuthIdentifier(rec.username) === norm ||
      normalizeAuthIdentifier(rec.userSnapshot.email) === norm ||
      normalizeAuthIdentifier(rec.userSnapshot.username) === norm ||
      normalizeAuthIdentifier(rec.userSnapshot.phoneNumber) === norm,
  );
}

export async function saveOnlineAuthSession(
  user: AuthUser,
  plainPassword?: string,
): Promise<void> {
  const now = new Date().toISOString();
  const cachedSession: CachedSessionRecord = {
    user,
    cachedAt: now,
    mode: 'online',
  };
  safeWriteStorage(ACTIVE_SESSION_STORAGE_KEY, JSON.stringify(cachedSession));

  const accounts = readOfflineAccounts();
  const idx = accounts.findIndex(
    (rec) =>
      rec.id === user.id ||
      normalizeAuthIdentifier(rec.email) === normalizeAuthIdentifier(user.email) ||
      normalizeAuthIdentifier(rec.username) === normalizeAuthIdentifier(user.username),
  );
  const existing = idx >= 0 ? accounts[idx] : undefined;

  let salt = existing?.salt;
  let passwordHash = existing?.passwordHash;
  let hashMethod = existing?.hashMethod;
  let hasOfflineVerifier = Boolean(existing?.hasOfflineVerifier && salt && passwordHash);

  if (typeof plainPassword === 'string' && plainPassword.length > 0) {
    salt = generateSaltHex(16);
    const derived = await computePasswordHash(plainPassword, salt);
    passwordHash = derived.hash;
    hashMethod = derived.method;
    hasOfflineVerifier = true;
  }

  const nextRecord: OfflineAccountRecord = {
    id: user.id,
    username: user.username,
    email: user.email,
    fullName: user.fullName || user.username,
    storeBranch: user.storeBranch,
    role: user.role,
    status: user.status,
    userSnapshot: user,
    salt,
    passwordHash,
    hashMethod,
    hasOfflineVerifier,
    hasSignedInBefore: true,
    lastSignedInAt: now,
    isLocalOfflineAccount: false,
  };

  if (idx >= 0) {
    accounts[idx] = nextRecord;
  } else {
    accounts.unshift(nextRecord);
  }
  writeOfflineAccounts(accounts);
}

export function saveOfflineActiveSession(user: AuthUser): void {
  const now = new Date().toISOString();
  const cachedSession: CachedSessionRecord = {
    user,
    cachedAt: now,
    mode: 'offline',
  };
  safeWriteStorage(ACTIVE_SESSION_STORAGE_KEY, JSON.stringify(cachedSession));

  const accounts = readOfflineAccounts();
  const idx = accounts.findIndex(
    (rec) =>
      rec.id === user.id ||
      normalizeAuthIdentifier(rec.email) === normalizeAuthIdentifier(user.email) ||
      normalizeAuthIdentifier(rec.username) === normalizeAuthIdentifier(user.username),
  );
  if (idx >= 0) {
    accounts[idx] = {
      ...accounts[idx],
      userSnapshot: user,
      lastSignedInAt: now,
    };
    writeOfflineAccounts(accounts);
  }
}

export function restoreCachedOfflineSession(): CachedSessionRecord | null {
  const raw = safeReadStorage(ACTIVE_SESSION_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CachedSessionRecord>;
    if (!parsed.user || typeof parsed.user !== 'object') {
      return null;
    }
    if (parsed.user.status !== 'approved' || isCachedTrialExpired(parsed.user)) {
      return null;
    }
    return {
      user: parsed.user,
      cachedAt: parsed.cachedAt || new Date().toISOString(),
      mode: parsed.mode === 'online' ? 'online' : 'offline',
    };
  } catch {
    return null;
  }
}

export function clearCachedActiveSession(): void {
  safeRemoveStorage(ACTIVE_SESSION_STORAGE_KEY);
}

export async function verifyOfflineLogin(
  identifier: string,
  password: string,
): Promise<OfflineVerifyResult> {
  const cleanIdentifier = identifier.trim();
  if (!cleanIdentifier || !password) {
    return {
      ok: false,
      reason: 'not_found',
      message: 'Enter your email or username and password.',
    };
  }

  const accounts = readOfflineAccounts();
  const idx = matchAccountIndex(accounts, cleanIdentifier);
  if (idx < 0) {
    return {
      ok: false,
      reason: 'not_found',
      message: 'This account has not signed in on this device yet.',
    };
  }

  const record = accounts[idx];
  const matchedSummary = toSummary(record);

  if (record.status !== 'approved' || record.userSnapshot.status !== 'approved') {
    return {
      ok: false,
      reason: 'not_approved',
      message:
        record.status === 'pending'
          ? 'Your account is pending system administrator approval.'
          : record.status === 'suspended'
            ? 'This account was suspended by the administrator.'
            : 'This account is not approved for access.',
      matchedAccount: matchedSummary,
    };
  }

  if (isCachedTrialExpired(record.userSnapshot)) {
    return {
      ok: false,
      reason: 'trial_expired',
      message:
        'Your cached Trial Version has expired. Connect to the internet to renew or verify subscription payment.',
      matchedAccount: matchedSummary,
    };
  }

  if (!record.hasOfflineVerifier || !record.passwordHash || !record.salt) {
    return {
      ok: false,
      reason: 'no_verifier',
      message:
        'This cached session does not have an offline password saved yet. Enter Offline Mode below to continue working offline.',
      matchedAccount: matchedSummary,
    };
  }

  const derived = await computePasswordHash(password, record.salt, record.hashMethod);
  if (!constantTimeEqual(derived.hash, record.passwordHash)) {
    return {
      ok: false,
      reason: 'wrong_password',
      message: 'Incorrect password for cached offline account.',
      matchedAccount: matchedSummary,
    };
  }

  const now = new Date().toISOString();
  const updatedUser: AuthUser = {
    ...record.userSnapshot,
    lastLoginAt: now,
    lastUsedAt: now,
    signInCount: (record.userSnapshot.signInCount ?? 0) + 1,
    useCount: (record.userSnapshot.useCount ?? 0) + 1,
    hasSignedInBefore: true,
    updatedAt: now,
  };

  accounts[idx] = {
    ...record,
    userSnapshot: updatedUser,
    lastSignedInAt: now,
    hasSignedInBefore: true,
  };
  writeOfflineAccounts(accounts);
  saveOfflineActiveSession(updatedUser);

  return {
    ok: true,
    user: updatedUser,
    remembered: true,
  };
}

export async function createOrResumeOfflineStaffSession(input: {
  identifier: string;
  fullName?: string;
  storeBranch: string;
  password?: string;
}): Promise<{ok: true; user: AuthUser} | {ok: false; message: string}> {
  const cleanIdentifier = input.identifier.trim();
  const cleanBranch = resolveKnownOrCustomBranch(input.storeBranch);
  if (!cleanIdentifier) {
    return {ok: false, message: 'Enter your name, email, or username to sign in offline.'};
  }
  if (!cleanBranch) {
    return {ok: false, message: 'Select your shop / branch before entering offline mode.'};
  }

  const accounts = readOfflineAccounts();
  const existingIdx = matchAccountIndex(accounts, cleanIdentifier);
  if (existingIdx >= 0) {
    const existing = accounts[existingIdx];
    // Never bypass an existing password-protected or admin account without password verification
    if (existing.hasOfflineVerifier) {
      if (!input.password) {
        return {
          ok: false,
          message:
            'This account is saved on this device with a password. Sign in with your password above to unlock it offline.',
        };
      }
      const verified = await verifyOfflineLogin(cleanIdentifier, input.password);
      if (!verified.ok) {
        return {ok: false, message: verified.message};
      }
      return {ok: true, user: verified.user};
    }
    if (existing.role === 'admin') {
      return {
        ok: false,
        message:
          'Administrator accounts must verify their password online first before signing in offline.',
      };
    }

    const now = new Date().toISOString();
    let salt = existing.salt;
    let passwordHash = existing.passwordHash;
    let hashMethod = existing.hashMethod;
    let hasOfflineVerifier: boolean = existing.hasOfflineVerifier;
    if (input.password && input.password.length >= 4) {
      salt = generateSaltHex(16);
      const derived = await computePasswordHash(input.password, salt);
      passwordHash = derived.hash;
      hashMethod = derived.method;
      hasOfflineVerifier = true;
    }

    const updatedUser: AuthUser = {
      ...existing.userSnapshot,
      fullName: input.fullName?.trim() || existing.userSnapshot.fullName,
      storeBranch: cleanBranch || existing.userSnapshot.storeBranch,
      lastLoginAt: now,
      lastUsedAt: now,
      signInCount: (existing.userSnapshot.signInCount ?? 0) + 1,
      useCount: (existing.userSnapshot.useCount ?? 0) + 1,
      updatedAt: now,
    };
    accounts[existingIdx] = {
      ...existing,
      fullName: updatedUser.fullName,
      storeBranch: updatedUser.storeBranch,
      userSnapshot: updatedUser,
      salt,
      passwordHash,
      hashMethod,
      hasOfflineVerifier,
      lastSignedInAt: now,
    };
    writeOfflineAccounts(accounts);
    saveOfflineActiveSession(updatedUser);
    return {ok: true, user: updatedUser};
  }

  const now = new Date().toISOString();
  const isEmail = cleanIdentifier.includes('@');
  const username = deriveUsernameFromIdentifier(cleanIdentifier, input.fullName);
  const email = isEmail ? normalizeAuthIdentifier(cleanIdentifier) : `${username}@offline.demaadi.local`;
  const displayName =
    input.fullName?.trim() ||
    (isEmail
      ? username
          .split(/[._-]+/)
          .filter(Boolean)
          .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
          .join(' ')
      : cleanIdentifier);

  let salt: string | undefined;
  let passwordHash: string | undefined;
  let hashMethod: HashMethod | undefined;
  let hasOfflineVerifier = false;
  if (input.password && input.password.length >= 4) {
    salt = generateSaltHex(16);
    const derived = await computePasswordHash(input.password, salt);
    passwordHash = derived.hash;
    hashMethod = derived.method;
    hasOfflineVerifier = true;
  }

  // Newly created offline sessions are always standard staff ('user') and local-only until online login
  const offlineUser: AuthUser = {
    id: `offline_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    username,
    email,
    fullName: displayName,
    storeBranch: cleanBranch,
    role: 'user',
    status: 'approved',
    createdAt: now,
    updatedAt: now,
    lastLoginAt: now,
    lastUsedAt: now,
    signInCount: 1,
    useCount: 1,
    hasSignedInBefore: true,
    subscriptionStatus: 'exempt',
  };

  const newRecord: OfflineAccountRecord = {
    id: offlineUser.id,
    username: offlineUser.username,
    email: offlineUser.email,
    fullName: offlineUser.fullName,
    storeBranch: offlineUser.storeBranch,
    role: 'user',
    status: 'approved',
    userSnapshot: offlineUser,
    salt,
    passwordHash,
    hashMethod,
    hasOfflineVerifier,
    hasSignedInBefore: true,
    lastSignedInAt: now,
    isLocalOfflineAccount: true,
  };

  accounts.unshift(newRecord);
  writeOfflineAccounts(accounts);
  saveOfflineActiveSession(offlineUser);

  return {ok: true, user: offlineUser};
}

export function queueOfflineSignupNotice(record: Omit<PendingOfflineSignup, 'id' | 'createdAt'>): void {
  const existing = getPendingOfflineSignups();
  const next: PendingOfflineSignup = {
    id: `offsignup_${Date.now().toString(36)}`,
    ...record,
    createdAt: new Date().toISOString(),
  };
  const filtered = existing.filter(
    (item) => normalizeAuthIdentifier(item.email) !== normalizeAuthIdentifier(record.email),
  );
  safeWriteStorage(OFFLINE_PENDING_SIGNUPS_KEY, JSON.stringify([next, ...filtered].slice(0, 10)));
}

export function getPendingOfflineSignups(): PendingOfflineSignup[] {
  const raw = safeReadStorage(OFFLINE_PENDING_SIGNUPS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as PendingOfflineSignup[]) : [];
  } catch {
    return [];
  }
}

export interface RememberedCredentialRecord {
  identifier: string;
  username: string;
  email: string;
  fullName: string;
  storeBranch?: string;
  role: UserRole;
  savedCredential?: string;
  hasSavedPassword: boolean;
  lastSignedInAt: string;
}

function encodeCredentialValue(raw: string): string {
  try {
    const bytes = new TextEncoder().encode(raw);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  } catch {
    return raw;
  }
}

function decodeCredentialValue(encoded: string): string {
  try {
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return encoded;
  }
}

function readRememberedCredentialRecords(): RememberedCredentialRecord[] {
  const raw = safeReadStorage(REMEMBERED_CREDENTIALS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (rec): rec is RememberedCredentialRecord =>
        Boolean(
          rec &&
            typeof rec === 'object' &&
            typeof (rec as RememberedCredentialRecord).username === 'string',
        ),
    );
  } catch {
    return [];
  }
}

function writeRememberedCredentialRecords(records: RememberedCredentialRecord[]): void {
  const sorted = [...records]
    .sort((a, b) => Date.parse(b.lastSignedInAt || '') - Date.parse(a.lastSignedInAt || ''))
    .slice(0, MAX_REMEMBERED_ACCOUNTS);
  safeWriteStorage(REMEMBERED_CREDENTIALS_KEY, JSON.stringify(sorted));
}

export function saveLastUsedAuthIdentifier(identifier: string): void {
  const clean = identifier.trim();
  if (clean) {
    safeWriteStorage(LAST_AUTH_IDENTIFIER_KEY, clean);
  }
}

export function getLastUsedAuthIdentifier(): string {
  return safeReadStorage(LAST_AUTH_IDENTIFIER_KEY) || '';
}

export function saveRememberedCredential(input: {
  user: Pick<AuthUser, 'username' | 'email' | 'fullName' | 'storeBranch' | 'role'>;
  identifier?: string;
  password?: string;
  rememberPassword: boolean;
}): void {
  const preferredId = (input.identifier || input.user.username || input.user.email).trim();
  saveLastUsedAuthIdentifier(preferredId);

  const records = readRememberedCredentialRecords();
  const normUsername = normalizeAuthIdentifier(input.user.username);
  const normEmail = normalizeAuthIdentifier(input.user.email);
  const idx = records.findIndex(
    (rec) =>
      normalizeAuthIdentifier(rec.username) === normUsername ||
      normalizeAuthIdentifier(rec.email) === normEmail,
  );
  const existing = idx >= 0 ? records[idx] : undefined;
  const now = new Date().toISOString();

  const nextSavedCredential = input.rememberPassword
    ? input.password
      ? encodeCredentialValue(input.password)
      : existing?.savedCredential
    : undefined;

  const entry: RememberedCredentialRecord = {
    identifier: preferredId,
    username: input.user.username,
    email: input.user.email,
    fullName: input.user.fullName || input.user.username,
    storeBranch: input.user.storeBranch,
    role: input.user.role,
    savedCredential: nextSavedCredential,
    hasSavedPassword: Boolean(nextSavedCredential),
    lastSignedInAt: now,
  };

  if (idx >= 0) {
    records[idx] = entry;
  } else {
    records.unshift(entry);
  }
  writeRememberedCredentialRecords(records);
}

export function getRememberedCredentials(): RememberedCredentialRecord[] {
  return readRememberedCredentialRecords().sort(
    (a, b) => Date.parse(b.lastSignedInAt || '') - Date.parse(a.lastSignedInAt || ''),
  );
}

export function getSavedPasswordForIdentifier(identifier: string): string | null {
  const norm = normalizeAuthIdentifier(identifier);
  if (!norm) return null;
  const records = readRememberedCredentialRecords();
  const found = records.find(
    (rec) =>
      normalizeAuthIdentifier(rec.identifier) === norm ||
      normalizeAuthIdentifier(rec.username) === norm ||
      normalizeAuthIdentifier(rec.email) === norm,
  );
  if (!found?.savedCredential) {
    return null;
  }
  return decodeCredentialValue(found.savedCredential);
}

export function forgetRememberedAccount(identifier: string): void {
  const norm = normalizeAuthIdentifier(identifier);
  if (!norm) return;

  const creds = readRememberedCredentialRecords().filter(
    (rec) =>
      normalizeAuthIdentifier(rec.identifier) !== norm &&
      normalizeAuthIdentifier(rec.username) !== norm &&
      normalizeAuthIdentifier(rec.email) !== norm,
  );
  writeRememberedCredentialRecords(creds);

  const accounts = readOfflineAccounts().filter(
    (rec) =>
      normalizeAuthIdentifier(rec.username) !== norm &&
      normalizeAuthIdentifier(rec.email) !== norm &&
      normalizeAuthIdentifier(rec.userSnapshot.phoneNumber) !== norm,
  );
  writeOfflineAccounts(accounts);

  if (normalizeAuthIdentifier(getLastUsedAuthIdentifier()) === norm) {
    safeRemoveStorage(LAST_AUTH_IDENTIFIER_KEY);
  }
}

