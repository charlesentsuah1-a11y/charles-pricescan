import {type CSSProperties, type FormEvent, useEffect, useMemo, useState} from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  HelpCircle,
  KeyRound,
  Lock,
  Minus,
  Plus,
  ShieldCheck,
  User as UserIcon,
  UserCheck,
  UserPlus,
  WifiOff,
  X,
} from 'lucide-react';
import {PWAInstallButton} from './PWAInstallButton.tsx';
import {ShopBranchSelect, resolveSelectedShopBranch} from './ShopBranchSelect.tsx';
import {apiUrl} from '../utils/apiUrl.ts';
import {
  type MomoAccessEvaluation,
  type MomoStoredUser,
  listMomoStoredUsers,
  momoUserToAuthUser,
  signInMomoAccountByIdentifier,
} from '../utils/momoSubscription.ts';
import {
  createOrResumeOfflineStaffSession,
  forgetRememberedAccount,
  getLastUsedAuthIdentifier,
  getRememberedCredentials,
  getRememberedOfflineAccounts,
  getSavedPasswordForIdentifier,
  normalizeAuthIdentifier,
  saveOnlineAuthSession,
  saveRememberedCredential,
  verifyOfflineLogin,
} from '../utils/offlineAuth.ts';
import {TEXT_SCALE_STEPS, loadSavedScaleIndex, saveScaleIndex} from '../utils/textScale.ts';
import type {
  AuthMessageResponse,
  AuthSessionResponse,
  AuthStatusResponse,
  AuthUser,
  UserRole,
} from '../types/catalog.ts';

type AuthMode = 'login' | 'signup' | 'recover';

export interface AuthSuccessOptions {
  isOfflineSession?: boolean;
  plainPassword?: string;
  momoUser?: MomoStoredUser;
  momoEvaluation?: MomoAccessEvaluation;
}

interface AuthGateProps {
  authStatus: AuthStatusResponse | null;
  isOnline: boolean;
  externalNotice?: string | null;
  onAuthenticated: (token: string | null, user: AuthUser, options?: AuthSuccessOptions) => void;
}

interface RememberedDisplayUser {
  key: string;
  identifier: string;
  username: string;
  email: string;
  fullName: string;
  storeBranch?: string;
  role: UserRole;
  hasSavedPassword: boolean;
  hasOfflineVerifier: boolean;
  lastSignedInAt: string;
  savedPassword?: string;
}

function getInitialModeFromUrl(): AuthMode {
  if (typeof window === 'undefined') {
    return 'login';
  }
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode')?.toLowerCase();
  if (mode === 'signup' || params.get('signup') === '1' || params.get('invite') === '1') {
    return 'signup';
  }
  if (mode === 'recover') {
    return 'recover';
  }
  return 'login';
}

function getInitialBranchFromUrl(): string {
  if (typeof window === 'undefined') {
    return '';
  }
  const params = new URLSearchParams(window.location.search);
  return (params.get('branch') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function AuthGate({
  authStatus,
  isOnline,
  externalNotice,
  onAuthenticated,
}: AuthGateProps) {
  const [mode, setMode] = useState<AuthMode>(() => getInitialModeFromUrl());
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(externalNotice ?? null);
  const [scaleIndex, setScaleIndex] = useState<number>(() => loadSavedScaleIndex());
  const textScale = TEXT_SCALE_STEPS[scaleIndex] ?? 1;

  // Trigger re-read of remembered accounts after forgetting one
  const [rememberedNonce, setRememberedNonce] = useState(0);

  // Sign In fields (pre-filled with last used username/email & remembered password if saved)
  const [loginIdentifier, setLoginIdentifier] = useState<string>(() => getLastUsedAuthIdentifier());
  const [loginPassword, setLoginPassword] = useState<string>(() => {
    const lastId = getLastUsedAuthIdentifier();
    return lastId ? getSavedPasswordForIdentifier(lastId) || '' : '';
  });
  const [rememberCredentials, setRememberCredentials] = useState(true);

  // Offline Staff quick-entry drawer (expanded automatically when offline)
  const [showOfflineStaffForm, setShowOfflineStaffForm] = useState(false);
  const [offlineIdentifier, setOfflineIdentifier] = useState('');
  const [offlineFullName, setOfflineFullName] = useState('');
  const [offlineBranchSelection, setOfflineBranchSelection] = useState<string>(() =>
    getInitialBranchFromUrl(),
  );
  const [offlineCustomBranch, setOfflineCustomBranch] = useState('');
  const [offlinePassword, setOfflinePassword] = useState('');

  // Sign Up fields
  const [signupFullName, setSignupFullName] = useState('');
  const [signupUsername, setSignupUsername] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupBranchSelection, setSignupBranchSelection] = useState<string>(() =>
    getInitialBranchFromUrl(),
  );
  const [signupCustomBranch, setSignupCustomBranch] = useState('');
  const [signupPassword, setSignupPassword] = useState('');

  // Account recovery fields
  const [recoverIdentifier, setRecoverIdentifier] = useState('');
  const [recoverNote, setRecoverNote] = useState('');
  const [recoverCode, setRecoverCode] = useState('');
  const [recoverNewPassword, setRecoverNewPassword] = useState('');
  const [recoverStep, setRecoverStep] = useState<'request' | 'complete'>('request');

  useEffect(() => {
    if (externalNotice) {
      setInfoMsg(externalNotice);
    }
  }, [externalNotice]);

  const rememberedUsers = useMemo<RememberedDisplayUser[]>(() => {
    // Depend on rememberedNonce so UI refreshes cleanly after forgetting a user
    void rememberedNonce;
    const byKey = new Map<string, RememberedDisplayUser>();

    const offlineAccounts = getRememberedOfflineAccounts();
    for (const acc of offlineAccounts) {
      const key = normalizeAuthIdentifier(acc.username || acc.email);
      if (!key) continue;
      const savedPw = getSavedPasswordForIdentifier(acc.username) || getSavedPasswordForIdentifier(acc.email);
      byKey.set(key, {
        key,
        identifier: acc.username || acc.email,
        username: acc.username,
        email: acc.email,
        fullName: acc.fullName || acc.username,
        storeBranch: acc.storeBranch,
        role: acc.role,
        hasSavedPassword: Boolean(savedPw),
        hasOfflineVerifier: acc.hasOfflineVerifier,
        lastSignedInAt: acc.lastSignedInAt,
        savedPassword: savedPw || undefined,
      });
    }

    const savedCreds = getRememberedCredentials();
    for (const cred of savedCreds) {
      const key = normalizeAuthIdentifier(cred.username || cred.email || cred.identifier);
      if (!key) continue;
      const existing = byKey.get(key);
      const savedPw = getSavedPasswordForIdentifier(cred.identifier || cred.username);
      byKey.set(key, {
        key,
        identifier: cred.identifier || cred.username || cred.email,
        username: cred.username || existing?.username || cred.identifier,
        email: cred.email || existing?.email || '',
        fullName: cred.fullName || existing?.fullName || cred.username,
        storeBranch: cred.storeBranch || existing?.storeBranch,
        role: cred.role || existing?.role || 'user',
        hasSavedPassword: Boolean(savedPw || existing?.hasSavedPassword),
        hasOfflineVerifier: Boolean(existing?.hasOfflineVerifier),
        lastSignedInAt: cred.lastSignedInAt || existing?.lastSignedInAt || '',
        savedPassword: savedPw || existing?.savedPassword,
      });
    }

    const momoAccounts = listMomoStoredUsers();
    for (const mu of momoAccounts) {
      const key = normalizeAuthIdentifier(mu.phoneNumber);
      if (!key || byKey.has(key)) continue;
      byKey.set(key, {
        key,
        identifier: mu.phoneNumber,
        username: mu.phoneNumber,
        email: `${mu.phoneNumber}@gh.demaadi.local`,
        fullName: mu.fullName,
        storeBranch: mu.storeBranch,
        role: 'user',
        hasSavedPassword: Boolean(mu.password),
        hasOfflineVerifier: Boolean(mu.password),
        lastSignedInAt: mu.lastLoginAt || mu.updatedAt,
        savedPassword: mu.password,
      });
    }

    return Array.from(byKey.values()).sort(
      (a, b) => Date.parse(b.lastSignedInAt || '') - Date.parse(a.lastSignedInAt || ''),
    );
  }, [rememberedNonce]);

  const updateScaleIndex = (next: number) => {
    const safe = Math.max(0, Math.min(TEXT_SCALE_STEPS.length - 1, next));
    setScaleIndex(safe);
    saveScaleIndex(safe);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('demaadi:text-scale-changed'));
    }
  };

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const authenticateWithCredentials = async (identifierInput: string, passwordInput: string) => {
    const identifier = identifierInput.trim();
    const password = passwordInput;
    if (!identifier || !password) {
      setErrorMsg('Enter your username or email and password.');
      return;
    }

    setErrorMsg(null);
    setInfoMsg(null);
    setIsSubmitting(true);

    try {
      let serverErrorMessage: string | null = null;

      if (isOnline) {
        try {
          const res = await fetch(apiUrl('/api/auth/login'), {
            method: 'POST',
            credentials: 'include',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              identifier,
              email: identifier,
              username: identifier,
              password,
            }),
          });
          const raw = await res.text().catch(() => '');
          let data: Partial<AuthSessionResponse & AuthMessageResponse> = {};
          try {
            if (raw.trim()) {
              data = JSON.parse(raw) as Partial<AuthSessionResponse & AuthMessageResponse>;
            }
          } catch {
            // Non-JSON response, fall back cleanly
          }

          if (res.ok && data.token && data.user) {
            await saveOnlineAuthSession(data.user, rememberCredentials ? password : undefined);
            saveRememberedCredential({
              user: data.user,
              identifier,
              password,
              rememberPassword: rememberCredentials,
            });
            onAuthenticated(data.token, data.user, {
              plainPassword: rememberCredentials ? password : password,
            });
            return;
          }

          if (res.status === 403 && data.status) {
            setErrorMsg(data.message || 'Your account does not currently have access.');
            return;
          }

          if (res.status === 403 && data.trialExpired) {
            // Also check if user unlocked locally via MoMo subscription
            const momoMatch = signInMomoAccountByIdentifier({identifier, password});
            if (momoMatch.ok && !momoMatch.evaluation.locked) {
              saveRememberedCredential({
                user: momoUserToAuthUser(momoMatch.user),
                identifier,
                password,
                rememberPassword: rememberCredentials,
              });
              onAuthenticated(null, momoUserToAuthUser(momoMatch.user), {
                momoUser: momoMatch.user,
                momoEvaluation: momoMatch.evaluation,
              });
              return;
            }
            setErrorMsg(
              data.message ||
                'Your Trial Version has expired. Please renew your subscription to continue.',
            );
            return;
          }

          serverErrorMessage = data.message || null;
        } catch {
          // Network unreachable — fall back seamlessly to remembered offline / local accounts
        }
      }

      // Check remembered offline accounts first
      const offlineResult = await verifyOfflineLogin(identifier, password);
      if (offlineResult.ok) {
        saveRememberedCredential({
          user: offlineResult.user,
          identifier,
          password,
          rememberPassword: rememberCredentials,
        });
        onAuthenticated(null, offlineResult.user, {
          isOfflineSession: !isOnline || Boolean(serverErrorMessage),
        });
        return;
      }

      // Check local MoMo accounts (for users registered with a Ghana phone number)
      const momoResult = signInMomoAccountByIdentifier({identifier, password});
      if (momoResult.ok) {
        const authUser = momoUserToAuthUser(momoResult.user);
        saveRememberedCredential({
          user: authUser,
          identifier,
          password,
          rememberPassword: rememberCredentials,
        });
        onAuthenticated(null, authUser, {
          momoUser: momoResult.user,
          momoEvaluation: momoResult.evaluation,
        });
        return;
      }

      if (!isOnline && offlineResult.reason === 'no_verifier') {
        setErrorMsg(offlineResult.message);
        setShowOfflineStaffForm(true);
        setOfflineIdentifier(identifier);
        return;
      }

      setErrorMsg(
        serverErrorMessage ||
          (!isOnline ? offlineResult.message : null) ||
          'Invalid username/email or password.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLoginSubmit = (e: FormEvent) => {
    e.preventDefault();
    void authenticateWithCredentials(loginIdentifier, loginPassword);
  };

  const handleSelectRememberedUser = (acc: RememberedDisplayUser, autoSubmit = false) => {
    setErrorMsg(null);
    setInfoMsg(null);
    const chosenId = acc.username || acc.identifier || acc.email;
    setLoginIdentifier(chosenId);
    const savedPw =
      acc.savedPassword ||
      getSavedPasswordForIdentifier(acc.identifier) ||
      getSavedPasswordForIdentifier(acc.username) ||
      getSavedPasswordForIdentifier(acc.email);

    if (savedPw) {
      setLoginPassword(savedPw);
      if (autoSubmit) {
        void authenticateWithCredentials(chosenId, savedPw);
      } else {
        setInfoMsg(`Credentials loaded for ${acc.fullName} (@${acc.username}).`);
      }
    } else {
      setLoginPassword('');
      setInfoMsg(`Selected ${acc.fullName} (@${acc.username}). Enter password to sign in.`);
      const pwInput = document.getElementById('signin-password') as HTMLInputElement | null;
      pwInput?.focus();
    }
  };

  const handleForgetUser = (acc: RememberedDisplayUser) => {
    forgetRememberedAccount(acc.username || acc.identifier);
    if (
      normalizeAuthIdentifier(loginIdentifier) === normalizeAuthIdentifier(acc.username) ||
      normalizeAuthIdentifier(loginIdentifier) === normalizeAuthIdentifier(acc.email)
    ) {
      setLoginIdentifier('');
      setLoginPassword('');
    }
    setRememberedNonce((n) => n + 1);
    setInfoMsg(`Removed remembered credentials for ${acc.fullName}.`);
  };

  const resolvedSignupBranch = resolveSelectedShopBranch(
    signupBranchSelection,
    signupCustomBranch,
  );

  const handleSignupSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const cleanName = signupFullName.trim();
    const cleanEmail = signupEmail.trim().toLowerCase();
    const cleanUsername = signupUsername.trim();
    if (cleanName.length < 2) {
      setErrorMsg('Please enter your full name.');
      return;
    }
    if (!signupPassword || signupPassword.length < 4) {
      setErrorMsg('Password must be at least 4 characters.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (isOnline && cleanEmail.includes('@')) {
        try {
          const res = await fetch(apiUrl('/api/auth/signup'), {
            method: 'POST',
            credentials: 'include',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              fullName: cleanName,
              username: cleanUsername || undefined,
              email: cleanEmail,
              storeBranch: resolvedSignupBranch || undefined,
              password: signupPassword,
              acceptedTrialTerms: true,
            }),
          });
          const raw = await res.text().catch(() => '');
          let data: Partial<AuthSessionResponse & AuthMessageResponse> = {};
          try {
            if (raw.trim()) {
              data = JSON.parse(raw) as Partial<AuthSessionResponse & AuthMessageResponse>;
            }
          } catch {
            // Non-JSON response
          }

          if (res.ok && data.token && data.user) {
            await saveOnlineAuthSession(
              data.user,
              rememberCredentials ? signupPassword : undefined,
            );
            saveRememberedCredential({
              user: data.user,
              identifier: data.user.username || cleanEmail,
              password: signupPassword,
              rememberPassword: rememberCredentials,
            });
            onAuthenticated(data.token, data.user, {
              plainPassword: signupPassword,
            });
            return;
          }

          if (res.status < 500) {
            setErrorMsg(data.message || 'Could not complete sign up.');
            return;
          }
        } catch {
          // Server unreachable — fall back to offline/local account creation
        }
      }

      // Offline / local immediate account creation (no admin approval needed)
      const localIdentifier = cleanUsername || cleanEmail || cleanName;
      const offlineCreate = await createOrResumeOfflineStaffSession({
        identifier: localIdentifier,
        fullName: cleanName,
        storeBranch: resolvedSignupBranch || 'Main Store',
        password: signupPassword,
      });
      if (!offlineCreate.ok) {
        setErrorMsg(offlineCreate.message);
        return;
      }

      saveRememberedCredential({
        user: offlineCreate.user,
        identifier: offlineCreate.user.username || localIdentifier,
        password: signupPassword,
        rememberPassword: rememberCredentials,
      });
      onAuthenticated(null, offlineCreate.user, {
        isOfflineSession: true,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const resolvedOfflineBranch = resolveSelectedShopBranch(
    offlineBranchSelection,
    offlineCustomBranch,
  );

  const handleOfflineStaffSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setIsSubmitting(true);
    try {
      const res = await createOrResumeOfflineStaffSession({
        identifier: offlineIdentifier || loginIdentifier,
        fullName: offlineFullName || undefined,
        storeBranch: resolvedOfflineBranch || 'Main Store',
        password: offlinePassword || undefined,
      });
      if (!res.ok) {
        setErrorMsg(res.message);
        return;
      }
      if (offlinePassword) {
        saveRememberedCredential({
          user: res.user,
          identifier: res.user.username || offlineIdentifier,
          password: offlinePassword,
          rememberPassword: rememberCredentials,
        });
      }
      onAuthenticated(null, res.user, {isOfflineSession: true});
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRecoverSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setIsSubmitting(true);

    try {
      if (recoverStep === 'request') {
        const res = await fetch(apiUrl('/api/auth/recover-request'), {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            identifier: recoverIdentifier.trim(),
            note: recoverNote.trim(),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as Partial<AuthMessageResponse>;
        if (!res.ok) {
          setErrorMsg(data.message || 'Could not submit recovery request.');
          return;
        }
        setInfoMsg(
          data.message ||
            'Recovery request recorded. Once the administrator gives you a one-time code, enter it below.',
        );
        setRecoverStep('complete');
        return;
      }

      const res = await fetch(apiUrl('/api/auth/recover-complete'), {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          identifier: recoverIdentifier.trim(),
          recoveryCode: recoverCode.trim(),
          newPassword: recoverNewPassword,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<
        AuthSessionResponse & AuthMessageResponse
      >;
      if (!res.ok || !data.token || !data.user) {
        setErrorMsg(data.message || 'Could not verify recovery code.');
        return;
      }
      await saveOnlineAuthSession(data.user, recoverNewPassword);
      saveRememberedCredential({
        user: data.user,
        identifier: data.user.username,
        password: recoverNewPassword,
        rememberPassword: rememberCredentials,
      });
      onAuthenticated(data.token, data.user, {plainPassword: recoverNewPassword});
    } catch {
      setErrorMsg('Cannot reach the server right now. Check your connection.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      style={{'--app-text-scale': String(textScale)} as CSSProperties}
      className="min-h-screen-safe flex w-full flex-col overflow-x-clip bg-[#F6F7F9] text-[#0B1220]"
    >
      {/* Demaadi Brand Header */}
      <header className="sticky top-0 z-20 shrink-0 bg-[#C8161D] px-3 py-2 text-white shadow-sm sm:px-6 sm:py-3">
        <div className="mx-auto flex max-w-md items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <img
              src="/demaadi-logo.png"
              alt="Demaadi"
              className="h-8 w-8 shrink-0 rounded-xl object-cover shadow-xs sm:h-9 sm:w-9"
            />
            <div className="min-w-0">
              <h1 className="truncate font-display text-sm font-bold tracking-tight sm:text-lg">
                Demaadi
              </h1>
              <p className="truncate text-[10px] leading-tight text-white/85 sm:text-[11px]">
                Retail &amp; Inventory App
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {!isOnline && (
              <span className="inline-flex items-center gap-1 rounded-lg bg-[#040D1E]/40 px-2 py-1 text-xs font-semibold text-[#FCD223]">
                <WifiOff className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Offline</span>
              </span>
            )}

            {/* Text Scale Adjuster (- T 0.5x..20x +) */}
            <div
              role="group"
              aria-label="Adjust display text size"
              className="flex items-center rounded-full bg-white/15 px-0.5 py-0.5 sm:px-1.5 sm:py-1"
            >
              <button
                type="button"
                onClick={() => updateScaleIndex(scaleIndex - 1)}
                disabled={scaleIndex === 0}
                aria-label="Decrease text size"
                className="flex h-6 w-6 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:opacity-40 sm:h-7 sm:w-7"
              >
                <Minus className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
              </button>

              <label className="relative flex min-w-[40px] cursor-pointer items-center justify-center px-1 font-mono text-[10px] font-bold text-white sm:min-w-[50px] sm:text-xs">
                <span className="pointer-events-none select-none">
                  <span className="font-serif text-[11px] font-semibold sm:text-sm">T</span>{' '}
                  {`${textScale}x`}
                </span>
                <select
                  aria-label="Select text size multiplier from 0.5x to 20x"
                  value={scaleIndex}
                  onChange={(e) => updateScaleIndex(Number(e.target.value))}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0 text-slate-900"
                >
                  {TEXT_SCALE_STEPS.map((step, idx) => (
                    <option key={step} value={idx}>
                      {`${step}x`}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                onClick={() => updateScaleIndex(scaleIndex + 1)}
                disabled={scaleIndex === TEXT_SCALE_STEPS.length - 1}
                aria-label="Increase text size"
                className="flex h-6 w-6 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:opacity-40 sm:h-7 sm:w-7"
              >
                <Plus className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
              </button>
            </div>

            <PWAInstallButton compact />
          </div>
        </div>
      </header>

      <main className="app-scaled-surface flex flex-1 items-start justify-center overflow-y-auto px-3 py-4 sm:items-center sm:px-4 sm:py-6">
        <div className="mx-auto flex w-full max-w-md flex-col">
          <div className="w-full rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
            <div className="mb-3 flex flex-col items-center text-center">
              <img
                src="/demaadi-logo.png"
                alt="Demaadi logo"
                className="h-18 w-18 rounded-2xl object-cover shadow-sm ring-1 ring-slate-200/80 sm:h-20 sm:w-20"
              />
            </div>

            {/* Sign In / Sign Up Switcher Tabs */}
            <div className="mb-4 grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`flex min-h-10 items-center justify-center gap-1.5 rounded-xl py-1.5 text-sm font-bold transition-colors whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Lock className="h-4 w-4" />
                <span>Sign In</span>
              </button>
              <button
                type="button"
                onClick={() => switchMode('signup')}
                className={`flex min-h-10 items-center justify-center gap-1.5 rounded-xl py-1.5 text-sm font-bold transition-colors whitespace-nowrap ${
                  mode === 'signup'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <UserPlus className="h-4 w-4" />
                <span>Sign Up</span>
              </button>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="mb-3.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-semibold text-[#C8161D]"
              >
                {errorMsg}
              </div>
            )}

            {infoMsg && (
              <div className="mb-3.5 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm font-semibold text-emerald-900">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                <span>{infoMsg}</span>
              </div>
            )}

            {mode === 'login' && (
              <div className="space-y-4">
                {/* Remembered Previous Users on This Device */}
                {rememberedUsers.length > 0 && (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <p className="text-xs font-extrabold tracking-wide text-slate-600 uppercase">
                        Remembered Users ({rememberedUsers.length})
                      </p>
                      <span className="text-[11px] font-medium text-slate-500">
                        Tap to fill or sign in
                      </span>
                    </div>
                    <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto">
                      {rememberedUsers.map((acc) => {
                        const isSelected =
                          normalizeAuthIdentifier(loginIdentifier) ===
                            normalizeAuthIdentifier(acc.username) ||
                          normalizeAuthIdentifier(loginIdentifier) ===
                            normalizeAuthIdentifier(acc.email);
                        return (
                          <div
                            key={acc.key}
                            className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 transition-colors ${
                              isSelected
                                ? 'border-[#C8161D] bg-red-50/50'
                                : 'border-slate-200 bg-white hover:border-slate-300'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => handleSelectRememberedUser(acc, false)}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
                                {acc.role === 'admin' ? (
                                  <ShieldCheck className="h-4 w-4 text-[#C8161D]" />
                                ) : (
                                  <UserIcon className="h-4 w-4" />
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-xs font-bold text-slate-900">
                                  {acc.fullName}
                                </p>
                                <p className="truncate text-[11px] text-slate-500">
                                  <span className="font-mono font-semibold text-slate-700">
                                    @{acc.username}
                                  </span>
                                  {acc.storeBranch ? ` · ${acc.storeBranch}` : ''}
                                </p>
                              </div>
                            </button>

                            <div className="flex shrink-0 items-center gap-1">
                              {acc.hasSavedPassword && (
                                <button
                                  type="button"
                                  onClick={() => handleSelectRememberedUser(acc, true)}
                                  disabled={isSubmitting}
                                  className="rounded-lg bg-[#0B63B8] px-2 py-1 text-[11px] font-bold text-white hover:bg-[#094e92] disabled:opacity-50"
                                >
                                  Sign In
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleForgetUser(acc)}
                                aria-label={`Forget ${acc.fullName}`}
                                title="Forget remembered credentials"
                                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <form onSubmit={handleLoginSubmit} autoComplete="on" className="space-y-3.5">
                  <div>
                    <h2 className="font-display text-xl leading-tight font-extrabold text-slate-900">
                      Sign In
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-600">
                      Sign in with your username or email and password. Works online &amp; offline.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="signin-identifier"
                      className="mb-1 block text-xs font-bold text-slate-700"
                    >
                      Username or Email
                    </label>
                    <div className="relative">
                      <UserIcon className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="signin-identifier"
                        name="username"
                        type="text"
                        required
                        autoComplete="username"
                        value={loginIdentifier}
                        onChange={(e) => setLoginIdentifier(e.target.value)}
                        placeholder="Enter username or email"
                        className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pr-3.5 pl-10 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <label
                        htmlFor="signin-password"
                        className="block text-xs font-bold text-slate-700"
                      >
                        Password
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setRecoverIdentifier(loginIdentifier);
                          switchMode('recover');
                        }}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#0B63B8] hover:underline"
                      >
                        <HelpCircle className="h-3.5 w-3.5" />
                        <span>Forgot password?</span>
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="signin-password"
                        name="password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="current-password"
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        placeholder="Enter your password"
                        className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        title={showPassword ? 'Hide password' : 'Show password'}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-200/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C8161D]"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>

                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 select-none">
                    <input
                      type="checkbox"
                      checked={rememberCredentials}
                      onChange={(e) => setRememberCredentials(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 accent-[#C8161D]"
                    />
                    <span>Remember my credentials on this device</span>
                  </label>

                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#EA3829] px-4 py-2.5 text-base font-extrabold text-white shadow-xs transition-colors hover:bg-[#D52C1E] active:scale-[0.99] disabled:opacity-60"
                  >
                    <UserCheck className="h-5 w-5" />
                    <span>{isSubmitting ? 'Signing In...' : 'Sign In'}</span>
                  </button>
                </form>

                {/* Offline Staff Access Section (Available to all users) */}
                <div className="border-t border-slate-200 pt-3">
                  <button
                    type="button"
                    onClick={() => setShowOfflineStaffForm((prev) => !prev)}
                    className="flex w-full items-center justify-between rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-left text-xs font-bold text-amber-950 hover:bg-amber-50"
                  >
                    <span className="flex items-center gap-2">
                      <WifiOff className="h-4 w-4 text-amber-700" />
                      <span>Offline Mode Access</span>
                    </span>
                    <span className="text-[11px] font-semibold text-amber-800">
                      {showOfflineStaffForm || !isOnline ? 'Hide' : 'Open'}
                    </span>
                  </button>

                  {(showOfflineStaffForm || !isOnline) && (
                    <form
                      onSubmit={handleOfflineStaffSubmit}
                      className="mt-2.5 space-y-2.5 rounded-2xl border border-amber-200 bg-amber-50/40 p-3"
                    >
                      <p className="text-xs text-amber-950">
                        Enter Offline Mode using your username and shop branch when working without
                        internet.
                      </p>
                      <input
                        type="text"
                        required
                        value={offlineIdentifier}
                        onChange={(e) => setOfflineIdentifier(e.target.value)}
                        placeholder="Username or Staff Name"
                        className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-[#C8161D] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={offlineFullName}
                        onChange={(e) => setOfflineFullName(e.target.value)}
                        placeholder="Full Name (optional)"
                        className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-[#C8161D] focus:outline-none"
                      />
                      <ShopBranchSelect
                        compact
                        selection={offlineBranchSelection}
                        customValue={offlineCustomBranch}
                        extraBranches={authStatus?.availableBranches}
                        required={false}
                        onSelectionChange={(val) => setOfflineBranchSelection(val)}
                        onCustomValueChange={(val) => setOfflineCustomBranch(val)}
                        placeholder="Shop / Branch"
                      />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={offlinePassword}
                        onChange={(e) => setOfflinePassword(e.target.value)}
                        placeholder="Password (required if already saved)"
                        className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-[#C8161D] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#040D1E] px-3 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-60"
                      >
                        <WifiOff className="h-3.5 w-3.5 text-[#FCD223]" />
                        <span>Enter Offline Mode</span>
                      </button>
                    </form>
                  )}
                </div>

                <p className="text-center text-xs text-slate-600">
                  New to Demaadi?{' '}
                  <button
                    type="button"
                    onClick={() => switchMode('signup')}
                    className="font-bold text-[#C8161D] hover:underline"
                  >
                    Create an account
                  </button>
                </p>
              </div>
            )}

            {mode === 'signup' && (
              <form onSubmit={handleSignupSubmit} autoComplete="on" className="space-y-3">
                <div>
                  <h2 className="font-display text-xl leading-tight font-extrabold text-slate-900">
                    Sign Up
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Create your account and start using Demaadi immediately — no approval wait.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="signup-fullname"
                    className="mb-1 block text-xs font-bold text-slate-700"
                  >
                    Full Name
                  </label>
                  <input
                    id="signup-fullname"
                    type="text"
                    required
                    autoComplete="name"
                    value={signupFullName}
                    onChange={(e) => setSignupFullName(e.target.value)}
                    placeholder="Kwame Mensah"
                    className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="signup-username"
                    className="mb-1 block text-xs font-bold text-slate-700"
                  >
                    Username
                  </label>
                  <input
                    id="signup-username"
                    name="username"
                    type="text"
                    autoComplete="username"
                    value={signupUsername}
                    onChange={(e) => setSignupUsername(e.target.value)}
                    placeholder="kwame.mensah"
                    className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="signup-email"
                    className="mb-1 block text-xs font-bold text-slate-700"
                  >
                    Email Address
                  </label>
                  <input
                    id="signup-email"
                    name="email"
                    type="email"
                    required={isOnline}
                    autoComplete="email"
                    value={signupEmail}
                    onChange={(e) => setSignupEmail(e.target.value)}
                    placeholder="name@company.com"
                    className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Shop / Branch (Optional)
                  </label>
                  <ShopBranchSelect
                    compact
                    selection={signupBranchSelection}
                    customValue={signupCustomBranch}
                    extraBranches={authStatus?.availableBranches}
                    required={false}
                    onSelectionChange={(val) => setSignupBranchSelection(val)}
                    onCustomValueChange={(val) => setSignupCustomBranch(val)}
                    placeholder="Enter your shop name"
                  />
                </div>

                <div>
                  <label
                    htmlFor="signup-password"
                    className="mb-1 block text-xs font-bold text-slate-700"
                  >
                    Password
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      id="signup-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={4}
                      autoComplete="new-password"
                      value={signupPassword}
                      onChange={(e) => setSignupPassword(e.target.value)}
                      placeholder="Create a password (min 4 characters)"
                      className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      title={showPassword ? 'Hide password' : 'Show password'}
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-200/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C8161D]"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 select-none">
                  <input
                    type="checkbox"
                    checked={rememberCredentials}
                    onChange={(e) => setRememberCredentials(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 accent-[#C8161D]"
                  />
                  <span>Remember my credentials on this device</span>
                </label>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#C8161D] px-4 py-2.5 text-base font-extrabold text-white shadow-xs transition-colors hover:bg-[#a91218] active:scale-[0.99] disabled:opacity-60"
                >
                  <UserPlus className="h-5 w-5" />
                  <span>{isSubmitting ? 'Creating Account...' : 'Create Account & Sign In'}</span>
                </button>

                <p className="pt-1 text-center text-xs text-slate-600">
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="font-bold text-[#C8161D] hover:underline"
                  >
                    Sign In
                  </button>
                </p>
              </form>
            )}

            {mode === 'recover' && (
              <form onSubmit={handleRecoverSubmit} className="space-y-3.5">
                <div>
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-5 w-5 text-[#C8161D]" />
                    <h2 className="font-display text-xl leading-tight font-extrabold text-slate-900">
                      Recover Account
                    </h2>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Request a one-time recovery code from the administrator or enter the code you
                    received.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="recover-identifier"
                    className="mb-1 block text-xs font-bold text-slate-700"
                  >
                    Username or Email
                  </label>
                  <input
                    id="recover-identifier"
                    type="text"
                    required
                    value={recoverIdentifier}
                    onChange={(e) => setRecoverIdentifier(e.target.value)}
                    placeholder="Enter username or email"
                    className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>

                {recoverStep === 'request' ? (
                  <div>
                    <label
                      htmlFor="recover-note"
                      className="mb-1 block text-xs font-bold text-slate-700"
                    >
                      Note for Administrator (Optional)
                    </label>
                    <input
                      id="recover-note"
                      type="text"
                      value={recoverNote}
                      onChange={(e) => setRecoverNote(e.target.value)}
                      placeholder="e.g. Forgot password at store"
                      className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                    />
                  </div>
                ) : (
                  <>
                    <div>
                      <label
                        htmlFor="recover-code"
                        className="mb-1 block text-xs font-bold text-slate-700"
                      >
                        One-Time Recovery Code
                      </label>
                      <input
                        id="recover-code"
                        type="text"
                        required
                        value={recoverCode}
                        onChange={(e) => setRecoverCode(e.target.value)}
                        placeholder="Enter 8-character code"
                        className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 font-mono text-base text-slate-900 uppercase focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="recover-new-password"
                        className="mb-1 block text-xs font-bold text-slate-700"
                      >
                        New Password (min 8 characters)
                      </label>
                      <input
                        id="recover-new-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={recoverNewPassword}
                        onChange={(e) => setRecoverNewPassword(e.target.value)}
                        placeholder="Enter new password"
                        className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>
                  </>
                )}

                <div className="flex flex-col gap-2">
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#040D1E] px-4 py-2 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-60"
                  >
                    <KeyRound className="h-4 w-4" />
                    <span>
                      {isSubmitting
                        ? 'Submitting...'
                        : recoverStep === 'request'
                          ? 'Request Recovery Code'
                          : 'Reset Password & Sign In'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setRecoverStep((s) => (s === 'request' ? 'complete' : 'request'))
                    }
                    className="text-xs font-semibold text-[#0B63B8] hover:underline"
                  >
                    {recoverStep === 'request'
                      ? 'Already have a recovery code?'
                      : 'Need to request a recovery code first?'}
                  </button>
                </div>

                <p className="pt-1 text-center text-xs text-slate-600">
                  Remembered your password?{' '}
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="font-bold text-[#C8161D] hover:underline"
                  >
                    Back to Sign In
                  </button>
                </p>
              </form>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
