import {resolveKnownOrCustomBranch} from '../constants/storeBranches.ts';
import type {AuthUser, SubscriptionStatus} from '../types/catalog.ts';

export const PAYSTACK_LIVE_LINK = 'https://paystack.shop/pay/kntap5539v';

export const MOMO_TRIAL_DAYS = 30;
export const MOMO_SUBSCRIPTION_DAYS = 30;
export const MOMO_AMOUNT_GHS = 10;

export const MOMO_USER_STORAGE_KEY = 'demaadi_momo_user_v1';
export const MOMO_USERS_MAP_STORAGE_KEY = 'demaadi_momo_users_v1';
export const MOMO_ACTIVE_PHONE_STORAGE_KEY = 'demaadi_momo_active_phone_v1';

export type MomoUserStatus = 'trial' | 'active' | 'expired';
export type GhanaMomoNetwork = 'MTN' | 'Telecel' | 'AT';

export interface MomoStoredUser {
  id: string;
  fullName: string;
  phoneNumber: string;
  password: string;
  passwordSalt?: string;
  passwordHash?: string;
  storeBranch?: string;
  signupDate: string;
  trialEndDate: string;
  status: MomoUserStatus;
  subscriptionStartDate: string | null;
  subscriptionEndDate: string | null;
  momoPaymentNumber?: string;
  momoNetwork?: GhanaMomoNetwork;
  paystackReference?: string;
  lastPaymentAt?: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  signInCount?: number;
}

export type MomoAccessMode = 'trial' | 'trial_expired' | 'active' | 'subscription_expired';

export interface MomoAccessEvaluation {
  mode: MomoAccessMode;
  locked: boolean;
  daysLeft: number;
  endDate: string;
  formattedEndDate: string;
  bannerText: string;
  lockHeadline: string;
}

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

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

const MOMO_SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Sync(bytes: Uint8Array): Uint8Array {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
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
      const temp1 = (h + S1 + ch + MOMO_SHA256_K[i] + w[i]) >>> 0;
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

function bytesToHexSync(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function createPasswordSalt(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytesToHexSync(bytes);
}

function hashMomoPasswordSync(password: string, salt: string): string {
  const enc = new TextEncoder();
  let digest = sha256Sync(enc.encode(`${salt}:${password}`));
  for (let i = 0; i < 200; i += 1) {
    digest = sha256Sync(digest);
  }
  return bytesToHexSync(digest);
}

function verifyMomoPasswordSync(user: MomoStoredUser, candidate: string): boolean {
  if (user.passwordSalt && user.passwordHash) {
    const computed = hashMomoPasswordSync(candidate, user.passwordSalt);
    if (computed.length !== user.passwordHash.length) return false;
    let diff = 0;
    for (let i = 0; i < computed.length; i += 1) {
      diff |= computed.charCodeAt(i) ^ user.passwordHash.charCodeAt(i);
    }
    return diff === 0;
  }
  if (user.password) {
    return user.password === candidate;
  }
  return false;
}

export function getLocalDateString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysToDateString(dateStr: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    const fallback = new Date();
    fallback.setDate(fallback.getDate() + days);
    return getLocalDateString(fallback);
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(y, m - 1, d + days);
  return getLocalDateString(dt);
}

export function diffCalendarDays(targetDateStr: string, fromDateStr: string): number {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(targetDateStr.trim());
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromDateStr.trim());
  if (!m1 || !m2) {
    return 0;
  }
  const utc1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const utc2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  return Math.round((utc1 - utc2) / 86_400_000);
}

export function formatReadableDate(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    return dateStr;
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const monthLabel = MONTH_SHORT[m - 1] || String(m).padStart(2, '0');
  return `${String(d).padStart(2, '0')} ${monthLabel} ${y}`;
}

export function normalizeGhanaPhone(raw: string | undefined | null): string {
  let digits = (raw ?? '').replace(/\D/g, '');
  if (digits.startsWith('233') && digits.length === 12) {
    digits = `0${digits.slice(3)}`;
  } else if (digits.startsWith('00233') && digits.length === 14) {
    digits = `0${digits.slice(5)}`;
  }
  return digits;
}

export function detectGhanaNetwork(raw: string | undefined | null): GhanaMomoNetwork | '' {
  const digits = normalizeGhanaPhone(raw);
  if (digits.length < 3) return '';
  const prefix = digits.slice(0, 3);
  if (['024', '025', '053', '054', '055', '059'].includes(prefix)) {
    return 'MTN';
  }
  if (['020', '050'].includes(prefix)) {
    return 'Telecel';
  }
  if (['026', '027', '056', '057'].includes(prefix)) {
    return 'AT';
  }
  return '';
}

export function validateGhanaPhone(raw: string | undefined | null): {
  valid: boolean;
  normalized: string;
  message?: string;
} {
  const normalized = normalizeGhanaPhone(raw);
  if (!normalized) {
    return {
      valid: false,
      normalized: '',
      message: 'Please enter a valid Ghana phone number.',
    };
  }
  if (!/^0[1-9]\d{8}$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      message:
        'Please enter a valid 10-digit Ghana phone number (MTN, Telecel, or AT, e.g. 0541234567 or 0201234567).',
    };
  }
  return {valid: true, normalized};
}

function readAllUsersMap(): Record<string, MomoStoredUser> {
  const map: Record<string, MomoStoredUser> = {};

  const rawMap = safeReadStorage(MOMO_USERS_MAP_STORAGE_KEY);
  if (rawMap) {
    try {
      const parsed = JSON.parse(rawMap) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        for (const [key, val] of Object.entries(parsed)) {
          if (val && typeof val === 'object' && typeof (val as MomoStoredUser).phoneNumber === 'string') {
            const u = val as MomoStoredUser;
            const norm = normalizeGhanaPhone(u.phoneNumber) || key;
            map[norm] = u;
          }
        }
      }
    } catch {
      // Ignore malformed storage
    }
  }

  // Also check single primary user key in case only that key was edited externally / in tests
  const rawPrimary = safeReadStorage(MOMO_USER_STORAGE_KEY);
  if (rawPrimary) {
    try {
      const parsed = JSON.parse(rawPrimary) as Partial<MomoStoredUser>;
      if (parsed && typeof parsed === 'object' && typeof parsed.phoneNumber === 'string') {
        const norm = normalizeGhanaPhone(parsed.phoneNumber);
        if (norm) {
          const existing = map[norm];
          map[norm] = {
            ...(existing || {}),
            ...parsed,
            phoneNumber: norm,
          } as MomoStoredUser;
        }
      }
    } catch {
      // Ignore malformed storage
    }
  }

  return map;
}

function persistUserRecord(user: MomoStoredUser, setAsActive = true): void {
  const norm = normalizeGhanaPhone(user.phoneNumber);
  const map = readAllUsersMap();
  map[norm] = {...user, phoneNumber: norm};
  safeWriteStorage(MOMO_USERS_MAP_STORAGE_KEY, JSON.stringify(map));
  safeWriteStorage(MOMO_USER_STORAGE_KEY, JSON.stringify({...user, phoneNumber: norm}));
  if (setAsActive) {
    safeWriteStorage(MOMO_ACTIVE_PHONE_STORAGE_KEY, norm);
  }
}

export function evaluateMomoAccess(
  user: Pick<MomoStoredUser, 'signupDate' | 'trialEndDate' | 'subscriptionEndDate' | 'status'>,
  todayStr: string = getLocalDateString(),
): MomoAccessEvaluation {
  if (user.subscriptionEndDate) {
    const subDays = diffCalendarDays(user.subscriptionEndDate, todayStr);
    const formattedEnd = formatReadableDate(user.subscriptionEndDate);
    if (subDays >= 0) {
      const daysLabel = subDays === 1 ? '1 day left' : `${subDays} days left`;
      return {
        mode: 'active',
        locked: false,
        daysLeft: subDays,
        endDate: user.subscriptionEndDate,
        formattedEndDate: formattedEnd,
        bannerText: `Subscribed until ${formattedEnd} - ${daysLabel}`,
        lockHeadline: '',
      };
    }
    return {
      mode: 'subscription_expired',
      locked: true,
      daysLeft: 0,
      endDate: user.subscriptionEndDate,
      formattedEndDate: formattedEnd,
      bannerText: '',
      lockHeadline: `Your subscription expired on ${formattedEnd}. Pay 10 GHS to continue`,
    };
  }

  const trialEnd = user.trialEndDate || addDaysToDateString(user.signupDate || todayStr, MOMO_TRIAL_DAYS);
  const trialDays = diffCalendarDays(trialEnd, todayStr);
  const formattedTrialEnd = formatReadableDate(trialEnd);

  if (trialDays >= 0) {
    const daysLabel = trialDays === 1 ? '1 day left' : `${trialDays} days left`;
    return {
      mode: 'trial',
      locked: false,
      daysLeft: trialDays,
      endDate: trialEnd,
      formattedEndDate: formattedTrialEnd,
      bannerText: `Trial: ${daysLabel}`,
      lockHeadline: '',
    };
  }

  return {
    mode: 'trial_expired',
    locked: true,
    daysLeft: 0,
    endDate: trialEnd,
    formattedEndDate: formattedTrialEnd,
    bannerText: '',
    lockHeadline: 'Your 30 day trial has ended',
  };
}

export function syncEvaluatedStatusInStorage(
  user: MomoStoredUser,
  todayStr: string = getLocalDateString(),
): {user: MomoStoredUser; evaluation: MomoAccessEvaluation} {
  const evaluation = evaluateMomoAccess(user, todayStr);
  const nextStatus: MomoUserStatus =
    evaluation.mode === 'active'
      ? 'active'
      : evaluation.mode === 'trial'
        ? 'trial'
        : 'expired';

  if (user.status !== nextStatus) {
    const updated: MomoStoredUser = {
      ...user,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    };
    persistUserRecord(updated, false);
    return {user: updated, evaluation};
  }
  return {user, evaluation};
}

export function listMomoStoredUsers(): MomoStoredUser[] {
  const map = readAllUsersMap();
  return Object.values(map).sort(
    (a, b) => Date.parse(b.lastLoginAt || b.updatedAt || '') - Date.parse(a.lastLoginAt || a.updatedAt || ''),
  );
}

export function authUserToMomoStoredUser(
  user: AuthUser,
  todayStr: string = getLocalDateString(),
): MomoStoredUser | null {
  if (user.role === 'admin' || user.subscriptionStatus === 'exempt') {
    return null;
  }
  const signupDate = (user.signupDate || user.trialStartedAt || user.createdAt || todayStr).slice(0, 10);
  const trialEndDate = (
    user.trialEndDate ||
    user.trialExpiresAt ||
    addDaysToDateString(signupDate, MOMO_TRIAL_DAYS)
  ).slice(0, 10);
  const subscriptionStartDate = user.subscriptionStartDate
    ? user.subscriptionStartDate.slice(0, 10)
    : user.subscriptionActivatedAt
      ? user.subscriptionActivatedAt.slice(0, 10)
      : null;
  const subscriptionEndDate = user.subscriptionEndDate
    ? user.subscriptionEndDate.slice(0, 10)
    : null;

  const evalRes = evaluateMomoAccess(
    {
      signupDate,
      trialEndDate,
      subscriptionEndDate,
      status:
        user.subscriptionStatus === 'active'
          ? 'active'
          : user.subscriptionStatus === 'expired'
            ? 'expired'
            : 'trial',
    },
    todayStr,
  );

  return {
    id: user.id,
    fullName: user.fullName || user.username,
    phoneNumber: user.phoneNumber || user.username,
    password: '',
    storeBranch: user.storeBranch,
    signupDate,
    trialEndDate,
    status:
      evalRes.mode === 'active'
        ? 'active'
        : evalRes.mode === 'trial'
          ? 'trial'
          : 'expired',
    subscriptionStartDate,
    subscriptionEndDate,
    momoPaymentNumber: user.momoPaymentNumber,
    momoNetwork: user.momoNetwork,
    paystackReference: user.paystackReference,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastLoginAt: user.lastLoginAt,
    signInCount: user.signInCount,
  };
}

export function momoUserToAuthUser(
  momoUser: MomoStoredUser,
  todayStr: string = getLocalDateString(),
): AuthUser {
  const evaluation = evaluateMomoAccess(momoUser, todayStr);
  const mappedSubStatus: SubscriptionStatus =
    evaluation.mode === 'active'
      ? 'active'
      : evaluation.mode === 'trial'
        ? 'trial'
        : 'expired';

  const looksLikePhone = /^0[1-9]\d{8}$/.test(normalizeGhanaPhone(momoUser.phoneNumber));
  const cleanUsername = momoUser.phoneNumber.trim();

  return {
    id: momoUser.id,
    username: cleanUsername,
    email: cleanUsername.includes('@')
      ? cleanUsername
      : looksLikePhone
        ? `${normalizeGhanaPhone(cleanUsername)}@gh.demaadi.local`
        : `${cleanUsername.toLowerCase()}@demaadi.local`,
    fullName: momoUser.fullName,
    storeBranch: momoUser.storeBranch || 'Main Store',
    role: 'user',
    status: 'approved',
    createdAt: momoUser.createdAt,
    updatedAt: momoUser.updatedAt,
    lastLoginAt: momoUser.lastLoginAt,
    signInCount: momoUser.signInCount,
    hasSignedInBefore: true,
    subscriptionStatus: mappedSubStatus,
    trialStartedAt: momoUser.signupDate,
    trialExpiresAt: momoUser.trialEndDate,
    trialDaysRemaining: evaluation.mode === 'trial' ? evaluation.daysLeft : undefined,
    isTrialExpired: evaluation.locked,
    subscriptionActivatedAt: momoUser.subscriptionStartDate || undefined,
    phoneNumber: looksLikePhone ? normalizeGhanaPhone(momoUser.phoneNumber) : undefined,
    signupDate: momoUser.signupDate,
    trialEndDate: momoUser.trialEndDate,
    subscriptionStartDate: momoUser.subscriptionStartDate,
    subscriptionEndDate: momoUser.subscriptionEndDate,
    momoPaymentNumber: momoUser.momoPaymentNumber,
    momoNetwork: momoUser.momoNetwork,
    paystackReference: momoUser.paystackReference,
  };
}

export function signupMomoAccount(input: {
  fullName: string;
  phoneNumber: string;
  password: string;
  storeBranch?: string;
  todayStr?: string;
}): {ok: true; user: MomoStoredUser; evaluation: MomoAccessEvaluation} | {ok: false; message: string} {
  const cleanName = input.fullName.trim();
  if (cleanName.length < 2) {
    return {ok: false, message: 'Please enter your Full Name.'};
  }

  const phoneCheck = validateGhanaPhone(input.phoneNumber);
  if (!phoneCheck.valid) {
    return {ok: false, message: phoneCheck.message || 'Enter a valid Ghana phone number.'};
  }

  if (!input.password || input.password.length < 4) {
    return {ok: false, message: 'Password must be at least 4 characters.'};
  }

  const existingMap = readAllUsersMap();
  if (existingMap[phoneCheck.normalized]) {
    return {
      ok: false,
      message: 'An account with this phone number already exists. Please Sign In instead.',
    };
  }

  const today = input.todayStr || getLocalDateString();
  const trialEndDate = addDaysToDateString(today, MOMO_TRIAL_DAYS);
  const nowIso = new Date().toISOString();
  const cleanBranch = input.storeBranch ? resolveKnownOrCustomBranch(input.storeBranch) : 'Main Store';
  const passwordSalt = createPasswordSalt();
  const passwordHash = hashMomoPasswordSync(input.password, passwordSalt);

  const newUser: MomoStoredUser = {
    id: `momo_${phoneCheck.normalized}_${Date.now().toString(36)}`,
    fullName: cleanName,
    phoneNumber: phoneCheck.normalized,
    password: '',
    passwordSalt,
    passwordHash,
    storeBranch: cleanBranch || 'Main Store',
    signupDate: today,
    trialEndDate,
    status: 'trial',
    subscriptionStartDate: null,
    subscriptionEndDate: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastLoginAt: nowIso,
    signInCount: 1,
  };

  persistUserRecord(newUser, true);
  const evaluation = evaluateMomoAccess(newUser, today);
  return {ok: true, user: newUser, evaluation};
}

export function signInMomoAccount(input: {
  phoneNumber: string;
  password: string;
  todayStr?: string;
}):
  | {ok: true; user: MomoStoredUser; evaluation: MomoAccessEvaluation}
  | {ok: false; reason: 'not_found' | 'wrong_password' | 'invalid_input'; message: string} {
  const phoneCheck = validateGhanaPhone(input.phoneNumber);
  if (!phoneCheck.valid) {
    return {
      ok: false,
      reason: 'invalid_input',
      message: phoneCheck.message || 'Enter a valid Ghana phone number.',
    };
  }

  const allUsers = readAllUsersMap();
  const matched = allUsers[phoneCheck.normalized];
  if (!matched) {
    return {
      ok: false,
      reason: 'not_found',
      message: 'No account found, please Sign Up',
    };
  }

  if (!input.password) {
    return {
      ok: false,
      reason: 'invalid_input',
      message: 'Please enter your Password.',
    };
  }

  if (!verifyMomoPasswordSync(matched, input.password)) {
    return {
      ok: false,
      reason: 'wrong_password',
      message: 'Incorrect password. Please try again.',
    };
  }

  const needsHashUpgrade = !matched.passwordSalt || !matched.passwordHash || Boolean(matched.password);
  const nextSalt = needsHashUpgrade ? createPasswordSalt() : matched.passwordSalt;
  const nextHash =
    needsHashUpgrade && nextSalt ? hashMomoPasswordSync(input.password, nextSalt) : matched.passwordHash;

  const today = input.todayStr || getLocalDateString();
  const nowIso = new Date().toISOString();
  const updatedBase: MomoStoredUser = {
    ...matched,
    password: '',
    passwordSalt: nextSalt,
    passwordHash: nextHash,
    lastLoginAt: nowIso,
    signInCount: (matched.signInCount ?? 0) + 1,
    updatedAt: nowIso,
  };

  const {user, evaluation} = syncEvaluatedStatusInStorage(updatedBase, today);
  persistUserRecord(user, true);

  return {ok: true, user, evaluation};
}

export function signInMomoAccountByIdentifier(input: {
  identifier: string;
  password: string;
  todayStr?: string;
}):
  | {ok: true; user: MomoStoredUser; evaluation: MomoAccessEvaluation}
  | {ok: false; reason: 'not_found' | 'wrong_password' | 'invalid_input'; message: string} {
  const cleanId = input.identifier.trim();
  if (!cleanId || !input.password) {
    return {
      ok: false,
      reason: 'invalid_input',
      message: 'Enter your username, phone number, or email and password.',
    };
  }

  const phoneCheck = validateGhanaPhone(cleanId);
  if (phoneCheck.valid) {
    return signInMomoAccount({
      phoneNumber: phoneCheck.normalized,
      password: input.password,
      todayStr: input.todayStr,
    });
  }

  const normId = cleanId.toLowerCase();
  const allUsers = Object.values(readAllUsersMap());
  const matched = allUsers.find(
    (u) =>
      u.phoneNumber.toLowerCase() === normId ||
      u.fullName.trim().toLowerCase() === normId,
  );
  if (!matched) {
    return {
      ok: false,
      reason: 'not_found',
      message: 'No account found, please Sign Up',
    };
  }

  if (!verifyMomoPasswordSync(matched, input.password)) {
    return {
      ok: false,
      reason: 'wrong_password',
      message: 'Incorrect password. Please try again.',
    };
  }

  const needsHashUpgrade = !matched.passwordSalt || !matched.passwordHash || Boolean(matched.password);
  const nextSalt = needsHashUpgrade ? createPasswordSalt() : matched.passwordSalt;
  const nextHash =
    needsHashUpgrade && nextSalt ? hashMomoPasswordSync(input.password, nextSalt) : matched.passwordHash;

  const today = input.todayStr || getLocalDateString();
  const nowIso = new Date().toISOString();
  const updatedBase: MomoStoredUser = {
    ...matched,
    password: '',
    passwordSalt: nextSalt,
    passwordHash: nextHash,
    lastLoginAt: nowIso,
    signInCount: (matched.signInCount ?? 0) + 1,
    updatedAt: nowIso,
  };
  const {user, evaluation} = syncEvaluatedStatusInStorage(updatedBase, today);
  persistUserRecord(user, true);
  return {ok: true, user, evaluation};
}

export function restoreActiveMomoSession(
  todayStr: string = getLocalDateString(),
): {user: MomoStoredUser; evaluation: MomoAccessEvaluation} | null {
  const activePhone = safeReadStorage(MOMO_ACTIVE_PHONE_STORAGE_KEY);
  if (!activePhone) {
    return null;
  }
  const allUsers = readAllUsersMap();
  const user = allUsers[normalizeGhanaPhone(activePhone)] || allUsers[activePhone.trim()];
  if (!user) {
    safeRemoveStorage(MOMO_ACTIVE_PHONE_STORAGE_KEY);
    return null;
  }
  return syncEvaluatedStatusInStorage(user, todayStr);
}

export function updateMomoProfile(
  phoneNumber: string,
  updates: {fullName?: string; storeBranch?: string},
): MomoStoredUser | null {
  const norm = normalizeGhanaPhone(phoneNumber) || phoneNumber.trim();
  const allUsers = readAllUsersMap();
  const existing = allUsers[norm];
  if (!existing) return null;

  const updated: MomoStoredUser = {
    ...existing,
    fullName: updates.fullName?.trim() || existing.fullName,
    storeBranch: updates.storeBranch ? resolveKnownOrCustomBranch(updates.storeBranch) : existing.storeBranch,
    updatedAt: new Date().toISOString(),
  };
  persistUserRecord(updated, true);
  return updated;
}

export function changeMomoPassword(
  phoneNumber: string,
  currentPassword: string,
  newPassword: string,
): {ok: true; user: MomoStoredUser} | {ok: false; message: string} {
  const norm = normalizeGhanaPhone(phoneNumber) || phoneNumber.trim();
  const allUsers = readAllUsersMap();
  const existing = allUsers[norm];
  if (!existing) {
    return {ok: false, message: 'Account not found.'};
  }
  if ((existing.passwordHash || existing.password) && !verifyMomoPasswordSync(existing, currentPassword)) {
    return {ok: false, message: 'Current password is incorrect.'};
  }
  if (newPassword.length < 4) {
    return {ok: false, message: 'New password must be at least 4 characters.'};
  }
  const passwordSalt = createPasswordSalt();
  const passwordHash = hashMomoPasswordSync(newPassword, passwordSalt);
  const updated: MomoStoredUser = {
    ...existing,
    password: '',
    passwordSalt,
    passwordHash,
    updatedAt: new Date().toISOString(),
  };
  persistUserRecord(updated, true);
  return {ok: true, user: updated};
}

export function activateMomoSubscription(input: {
  accountPhoneNumber: string;
  momoPaidNumber: string;
  momoNetwork: string;
  paystackReference: string;
  seedUser?: MomoStoredUser;
  todayStr?: string;
}):
  | {ok: true; user: MomoStoredUser; evaluation: MomoAccessEvaluation; message: string}
  | {ok: false; message: string} {
  const paidPhoneCheck = validateGhanaPhone(input.momoPaidNumber);
  if (!paidPhoneCheck.valid) {
    return {
      ok: false,
      message:
        'Please enter a valid 10-digit Ghana MoMo number (MTN, Telecel, or AT).',
    };
  }

  const normalizedNetwork = input.momoNetwork.trim();
  if (normalizedNetwork !== 'MTN' && normalizedNetwork !== 'Telecel' && normalizedNetwork !== 'AT') {
    return {
      ok: false,
      message: 'Please choose the network used: MTN, Telecel, or AT.',
    };
  }

  const cleanRef = input.paystackReference.trim();
  if (cleanRef.length < 3) {
    return {
      ok: false,
      message: 'Please enter the Paystack Reference from your SMS or receipt.',
    };
  }

  const normAccountPhone = normalizeGhanaPhone(input.accountPhoneNumber);
  const rawKey = input.accountPhoneNumber.trim();
  const allUsers = readAllUsersMap();
  const targetUser =
    (normAccountPhone ? allUsers[normAccountPhone] : undefined) ||
    allUsers[rawKey] ||
    input.seedUser;

  if (!targetUser) {
    return {
      ok: false,
      message: 'No account found, please Sign Up',
    };
  }

  const today = input.todayStr || getLocalDateString();
  const subscriptionEndDate = addDaysToDateString(today, MOMO_SUBSCRIPTION_DAYS);
  const nowIso = new Date().toISOString();

  const updatedUser: MomoStoredUser = {
    ...targetUser,
    status: 'active',
    subscriptionStartDate: today,
    subscriptionEndDate,
    momoPaymentNumber: paidPhoneCheck.normalized,
    momoNetwork: normalizedNetwork,
    paystackReference: cleanRef,
    lastPaymentAt: nowIso,
    updatedAt: nowIso,
  };

  if (normAccountPhone && /^0[1-9]\d{8}$/.test(normAccountPhone)) {
    persistUserRecord(updatedUser, true);
  }
  const evaluation = evaluateMomoAccess(updatedUser, today);
  const readableEnd = formatReadableDate(subscriptionEndDate);

  return {
    ok: true,
    user: updatedUser,
    evaluation,
    message: `Payment received. Your subscription is active until ${readableEnd}`,
  };
}

export function clearActiveMomoSession(): void {
  safeRemoveStorage(MOMO_ACTIVE_PHONE_STORAGE_KEY);
}
