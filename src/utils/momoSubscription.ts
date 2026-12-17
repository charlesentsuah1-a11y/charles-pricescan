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
      bannerText: `Trial: ${daysLabel}. Trial ends on ${formattedTrialEnd}`,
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

  const newUser: MomoStoredUser = {
    id: `momo_${phoneCheck.normalized}_${Date.now().toString(36)}`,
    fullName: cleanName,
    phoneNumber: phoneCheck.normalized,
    password: input.password,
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

  if (matched.password !== input.password) {
    return {
      ok: false,
      reason: 'wrong_password',
      message: 'Incorrect password. Please try again.',
    };
  }

  const today = input.todayStr || getLocalDateString();
  const nowIso = new Date().toISOString();
  const updatedBase: MomoStoredUser = {
    ...matched,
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

  if (matched.password !== input.password) {
    return {
      ok: false,
      reason: 'wrong_password',
      message: 'Incorrect password. Please try again.',
    };
  }

  const today = input.todayStr || getLocalDateString();
  const nowIso = new Date().toISOString();
  const updatedBase: MomoStoredUser = {
    ...matched,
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
  if (existing.password && existing.password !== currentPassword) {
    return {ok: false, message: 'Current password is incorrect.'};
  }
  if (newPassword.length < 4) {
    return {ok: false, message: 'New password must be at least 4 characters.'};
  }
  const updated: MomoStoredUser = {
    ...existing,
    password: newPassword,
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
