import {type CSSProperties, type FormEvent, useEffect, useMemo, useState} from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  Minus,
  Phone,
  Plus,
  Smartphone,
  Trash2,
  User as UserIcon,
  UserCheck,
  UserPlus,
  WifiOff,
} from 'lucide-react';
import {PWAInstallButton} from './PWAInstallButton.tsx';
import {ShopBranchSelect, resolveSelectedShopBranch} from './ShopBranchSelect.tsx';
import {apiUrl} from '../utils/apiUrl.ts';
import {
  type MomoAccessEvaluation,
  type MomoStoredUser,
  authUserToMomoStoredUser,
  listMomoStoredUsers,
  momoUserToAuthUser,
  signInMomoAccountByIdentifier,
  signupMomoAccount,
  validateGhanaPhone,
} from '../utils/momoSubscription.ts';
import {
  type RememberedCredentialRecord,
  createOrResumeOfflineStaffSession,
  forgetRememberedAccount,
  getLastUsedAuthIdentifier,
  getRememberedCredentials,
  getRememberedOfflineAccounts,
  getSavedPasswordForIdentifier,
  normalizeAuthIdentifier,
  saveLastUsedAuthIdentifier,
  saveOnlineAuthSession,
  saveRememberedCredential,
  verifyOfflineLogin,
} from '../utils/offlineAuth.ts';
import {TEXT_SCALE_STEPS, loadSavedScaleIndex, saveScaleIndex} from '../utils/textScale.ts';
import type {AuthMessageResponse, AuthSessionResponse, AuthStatusResponse, AuthUser} from '../types/catalog.ts';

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

interface MergedRememberedAccount {
  key: string;
  identifier: string;
  username: string;
  email: string;
  fullName: string;
  storeBranch?: string;
  phoneNumber?: string;
  savedPassword?: string;
  lastSignedInAt: string;
  source: 'credential' | 'offline' | 'momo';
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
  if (mode === 'recover' || mode === 'reset') {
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

function buildMergedRememberedList(): MergedRememberedAccount[] {
  const byKey = new Map<string, MergedRememberedAccount>();

  const creds: RememberedCredentialRecord[] = getRememberedCredentials();
  for (const c of creds) {
    const k = normalizeAuthIdentifier(c.username || c.identifier || c.email);
    if (!k) continue;
    byKey.set(k, {
      key: k,
      identifier: c.identifier || c.username || c.email,
      username: c.username,
      email: c.email,
      fullName: c.fullName,
      storeBranch: c.storeBranch,
      phoneNumber: c.phoneNumber,
      savedPassword: c.password,
      lastSignedInAt: c.lastSignedInAt,
      source: 'credential',
    });
  }

  for (const off of getRememberedOfflineAccounts()) {
    const k = normalizeAuthIdentifier(off.username || off.email);
    if (!k) continue;
    const existing = byKey.get(k);
    if (!existing) {
      byKey.set(k, {
        key: k,
        identifier: off.username || off.email,
        username: off.username,
        email: off.email,
        fullName: off.fullName,
        storeBranch: off.storeBranch,
        savedPassword: getSavedPasswordForIdentifier(off.username) || getSavedPasswordForIdentifier(off.email) || undefined,
        lastSignedInAt: off.lastSignedInAt,
        source: 'offline',
      });
    }
  }

  for (const m of listMomoStoredUsers()) {
    const k = normalizeAuthIdentifier(m.phoneNumber);
    if (!k) continue;
    if (!byKey.has(k)) {
      byKey.set(k, {
        key: k,
        identifier: m.phoneNumber,
        username: m.phoneNumber,
        email: `${m.phoneNumber}@gh.demaadi.local`,
        fullName: m.fullName,
        storeBranch: m.storeBranch,
        phoneNumber: m.phoneNumber,
        savedPassword: m.password || undefined,
        lastSignedInAt: m.lastLoginAt || m.updatedAt,
        source: 'momo',
      });
    }
  }

  return Array.from(byKey.values()).sort(
    (a, b) => Date.parse(b.lastSignedInAt || '') - Date.parse(a.lastSignedInAt || ''),
  );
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
  const [notFoundPrompt, setNotFoundPrompt] = useState(false);
  const [infoMsg, setInfoMsg] = useState<string | null>(externalNotice ?? null);
  const [scaleIndex, setScaleIndex] = useState<number>(() => loadSavedScaleIndex());
  const textScale = TEXT_SCALE_STEPS[scaleIndex] ?? 1;

  // Remembered users state
  const [rememberedTick, setRememberedTick] = useState(0);
  const rememberedAccounts = useMemo(() => {
    void rememberedTick;
    return buildMergedRememberedList();
  }, [rememberedTick]);

  // Sign In fields (prefilled with last remembered user if available)
  const [loginIdentifier, setLoginIdentifier] = useState(() => getLastUsedAuthIdentifier());
  const [loginPassword, setLoginPassword] = useState(() =>
    getSavedPasswordForIdentifier(getLastUsedAuthIdentifier()),
  );
  const [rememberCredentials, setRememberCredentials] = useState(true);

  // Sign Up fields
  const [signupFullName, setSignupFullName] = useState('');
  const [signupUsername, setSignupUsername] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPhone, setSignupPhone] = useState('');
  const [signupBranchSelection, setSignupBranchSelection] = useState<string>(() =>
    getInitialBranchFromUrl(),
  );
  const [signupCustomBranch, setSignupCustomBranch] = useState('');
  const [signupPassword, setSignupPassword] = useState('');

  // Account Recovery / Reset fields
  const [recoverStep, setRecoverStep] = useState<'request' | 'complete'>('request');
  const [recoverIdentifier, setRecoverIdentifier] = useState(() => getLastUsedAuthIdentifier());
  const [recoverNote, setRecoverNote] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoverNewPassword, setRecoverNewPassword] = useState('');
  const [recoverConfirmPassword, setRecoverConfirmPassword] = useState('');

  // Offline mode staff access toggle
  const [showOfflineMode, setShowOfflineMode] = useState(!isOnline);
  const [offlineIdentifier, setOfflineIdentifier] = useState(() => getLastUsedAuthIdentifier());
  const [offlineFullName, setOfflineFullName] = useState('');
  const [offlineBranchSelection, setOfflineBranchSelection] = useState('');
  const [offlineCustomBranch, setOfflineCustomBranch] = useState('');
  const [offlinePassword, setOfflinePassword] = useState('');

  useEffect(() => {
    if (externalNotice) {
      setInfoMsg(externalNotice);
    }
  }, [externalNotice]);

  useEffect(() => {
    if (!isOnline) {
      setShowOfflineMode(true);
    }
  }, [isOnline]);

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
    setNotFoundPrompt(false);
    if (nextMode === 'recover' && loginIdentifier.trim() && !recoverIdentifier.trim()) {
      setRecoverIdentifier(loginIdentifier.trim());
    }
  };

  const persistRememberIfEnabled = (
    user: AuthUser,
    identifierUsed: string,
    passwordUsed?: string,
  ) => {
    saveLastUsedAuthIdentifier(identifierUsed || user.username || user.email);
    if (rememberCredentials) {
      saveRememberedCredential({
        identifier: identifierUsed || user.username,
        username: user.username,
        email: user.email,
        fullName: user.fullName || user.username,
        storeBranch: user.storeBranch,
        phoneNumber: user.phoneNumber,
        password: passwordUsed,
      });
      setRememberedTick((t) => t + 1);
    }
  };

  const handleSelectRemembered = (acc: MergedRememberedAccount) => {
    setErrorMsg(null);
    setInfoMsg(null);
    setNotFoundPrompt(false);
    const chosenId = acc.username || acc.identifier || acc.email;
    setLoginIdentifier(chosenId);
    setLoginPassword(acc.savedPassword || '');
    if (!acc.savedPassword) {
      setInfoMsg(`Selected ${acc.fullName || chosenId}. Enter your password to sign in.`);
    }
  };

  const handleForgetRemembered = (acc: MergedRememberedAccount) => {
    forgetRememberedAccount(acc.identifier || acc.username || acc.email);
    setRememberedTick((t) => t + 1);
  };

  const tryLocalLoginFallback = async (
    identifier: string,
    password: string,
  ): Promise<{handled: boolean; error?: string; notFound?: boolean}> => {
    const offlineResult = await verifyOfflineLogin(identifier, password);
    if (offlineResult.ok) {
      const momoCandidate = authUserToMomoStoredUser(offlineResult.user) ?? undefined;
      persistRememberIfEnabled(offlineResult.user, identifier, password);
      onAuthenticated(null, offlineResult.user, {
        isOfflineSession: true,
        plainPassword: password,
        momoUser: momoCandidate,
      });
      return {handled: true};
    }

    if (offlineResult.reason === 'trial_expired') {
      return {handled: false, error: offlineResult.message};
    }

    const momoRes = signInMomoAccountByIdentifier({
      identifier,
      password,
    });
    if (momoRes.ok) {
      const authU = momoUserToAuthUser(momoRes.user);
      persistRememberIfEnabled(authU, identifier, password);
      onAuthenticated(null, authU, {
        momoUser: momoRes.user,
        momoEvaluation: momoRes.evaluation,
        plainPassword: password,
      });
      return {handled: true};
    }

    if (offlineResult.reason === 'wrong_password' || momoRes.reason === 'wrong_password') {
      return {handled: false, error: 'Incorrect password. Please try again.'};
    }

    return {
      handled: false,
      notFound: true,
      error: offlineResult.reason === 'not_approved' ? offlineResult.message : undefined,
    };
  };

  const executeLogin = async (identifierRaw: string, passwordRaw: string) => {
    const cleanId = identifierRaw.trim();
    const pwd = passwordRaw;
    setErrorMsg(null);
    setInfoMsg(null);
    setNotFoundPrompt(false);

    if (!cleanId || !pwd) {
      setErrorMsg('Enter your username or email and password.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (isOnline) {
        try {
          const res = await fetch(apiUrl('/api/auth/login'), {
            method: 'POST',
            credentials: 'include',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({identifier: cleanId, password: pwd}),
          });
          const data = (await res.json().catch(() => ({}))) as Partial<
            AuthSessionResponse & AuthMessageResponse
          >;

          if (res.ok && data.token && data.user) {
            persistRememberIfEnabled(data.user, cleanId, pwd);
            onAuthenticated(data.token, data.user, {
              plainPassword: pwd,
            });
            return;
          }

          if (res.status === 403 && data.code === 'TRIAL_EXPIRED' && data.user) {
            persistRememberIfEnabled(data.user, cleanId, pwd);
            const bridgedMomo = authUserToMomoStoredUser(data.user) ?? undefined;
            onAuthenticated(null, data.user, {
              plainPassword: pwd,
              momoUser: bridgedMomo,
            });
            return;
          }

          // Check local/remembered device store for legacy or local accounts before failing
          const fallback = await tryLocalLoginFallback(cleanId, pwd);
          if (fallback.handled) {
            return;
          }

          if (fallback.error && !data.message) {
            setErrorMsg(fallback.error);
            return;
          }

          setErrorMsg(data.message || 'Invalid username/email or password.');
          if (res.status === 401 || fallback.notFound) {
            setNotFoundPrompt(true);
          }
          return;
        } catch {
          // Server unreachable -> fall through to offline/local authentication
        }
      }

      const offlineFallback = await tryLocalLoginFallback(cleanId, pwd);
      if (offlineFallback.handled) {
        return;
      }
      if (offlineFallback.error) {
        setErrorMsg(offlineFallback.error);
      } else {
        setErrorMsg('No account found, please Sign Up');
        setNotFoundPrompt(true);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLoginSubmit = (e: FormEvent) => {
    e.preventDefault();
    void executeLogin(loginIdentifier, loginPassword);
  };

  const resolvedSignupBranch =
    resolveSelectedShopBranch(signupBranchSelection, signupCustomBranch) || 'Main Store';

  const handleSignupSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setNotFoundPrompt(false);

    const cleanName = signupFullName.trim();
    const cleanUsername = signupUsername.trim().toLowerCase().replace(/\s+/g, '.');
    const cleanEmail = signupEmail.trim().toLowerCase();
    const phoneDigits = signupPhone.replace(/\D/g, '');
    const phoneCheck = phoneDigits ? validateGhanaPhone(signupPhone) : null;

    if (cleanName.length < 2) {
      setErrorMsg('Please enter your Full Name.');
      return;
    }
    if (!cleanUsername || cleanUsername.length < 2) {
      setErrorMsg('Please enter a Username.');
      return;
    }
    if (phoneCheck && !phoneCheck.valid) {
      setErrorMsg(phoneCheck.message || 'Please enter a valid 10-digit Ghana phone number.');
      return;
    }
    if (!signupPassword || signupPassword.length < 4) {
      setErrorMsg('Password must be at least 4 characters.');
      return;
    }

    const derivedEmail =
      cleanEmail ||
      (phoneCheck?.valid
        ? `${phoneCheck.normalized}@gh.demaadi.local`
        : `${cleanUsername.replace(/[^a-z0-9._-]/g, '')}@demaadi.local`);

    setIsSubmitting(true);
    try {
      if (isOnline) {
        try {
          const res = await fetch(apiUrl('/api/auth/signup'), {
            method: 'POST',
            credentials: 'include',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              fullName: cleanName,
              username: cleanUsername,
              email: derivedEmail,
              phoneNumber: phoneCheck?.valid ? phoneCheck.normalized : undefined,
              storeBranch: resolvedSignupBranch,
              password: signupPassword,
              acceptedTrialTerms: true,
            }),
          });
          const data = (await res.json().catch(() => ({}))) as Partial<
            AuthSessionResponse & AuthMessageResponse
          >;

          if (res.ok && data.token && data.user) {
            const enrichedUser: AuthUser = {
              ...data.user,
              phoneNumber: phoneCheck?.valid ? phoneCheck.normalized : data.user.phoneNumber,
            };
            persistRememberIfEnabled(enrichedUser, cleanUsername, signupPassword);
            onAuthenticated(data.token, enrichedUser, {
              plainPassword: signupPassword,
            });
            return;
          }

          if (res.status === 409) {
            setErrorMsg(data.message || 'Account already exists. Please Sign In.');
            return;
          }
          if (res.status >= 400 && res.status < 500 && data.message) {
            setErrorMsg(data.message);
            return;
          }
        } catch {
          // Offline / server unavailable -> fall back cleanly to local signup
        }
      }

      // Offline / local fallback: create immediate 30-day free trial user locally
      if (phoneCheck?.valid) {
        const momoResult = signupMomoAccount({
          fullName: cleanName,
          phoneNumber: phoneCheck.normalized,
          password: signupPassword,
          storeBranch: resolvedSignupBranch,
        });
        if (!momoResult.ok) {
          setErrorMsg(momoResult.message);
          return;
        }
        const authUser: AuthUser = {
          ...momoUserToAuthUser(momoResult.user),
          username: cleanUsername,
          email: derivedEmail,
        };
        await saveOnlineAuthSession(authUser, signupPassword);
        persistRememberIfEnabled(authUser, cleanUsername, signupPassword);
        onAuthenticated(null, authUser, {
          isOfflineSession: true,
          plainPassword: signupPassword,
          momoUser: momoResult.user,
          momoEvaluation: momoResult.evaluation,
        });
        return;
      }

      const now = new Date().toISOString();
      const today = now.slice(0, 10);
      const trialEndDate = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
      const localUser: AuthUser = {
        id: `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        username: cleanUsername,
        email: derivedEmail,
        fullName: cleanName,
        storeBranch: resolvedSignupBranch,
        role: 'user',
        status: 'approved',
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
        signInCount: 1,
        hasSignedInBefore: true,
        subscriptionStatus: 'trial',
        signupDate: today,
        trialEndDate,
        trialStartedAt: now,
        trialExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        trialDaysRemaining: 30,
        isTrialExpired: false,
      };
      await saveOnlineAuthSession(localUser, signupPassword);
      persistRememberIfEnabled(localUser, cleanUsername, signupPassword);
      onAuthenticated(null, localUser, {
        isOfflineSession: true,
        plainPassword: signupPassword,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRecoverRequestSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const cleanId = recoverIdentifier.trim();
    if (!cleanId) {
      setErrorMsg('Enter your registered username or email.');
      return;
    }

    if (!isOnline) {
      setErrorMsg('Connect to the internet to submit a password recovery request to your administrator.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/auth/recover-request'), {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          identifier: cleanId,
          note: recoverNote.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<AuthMessageResponse>;
      if (!res.ok) {
        setErrorMsg(data.message || 'Unable to submit recovery request.');
        return;
      }
      setInfoMsg(
        data.message ||
          'Recovery request recorded. Ask your administrator for your one-time recovery code, then enter it below.',
      );
      setRecoverStep('complete');
    } catch {
      setErrorMsg('Unable to reach server for password recovery.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRecoverCompleteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const cleanId = recoverIdentifier.trim();
    const cleanCode = recoveryCode.trim().toUpperCase();
    if (!cleanId || cleanCode.length < 6) {
      setErrorMsg('Enter your username/email and the recovery code from your administrator.');
      return;
    }
    if (recoverNewPassword.length < 4) {
      setErrorMsg('New password must be at least 4 characters.');
      return;
    }
    if (recoverNewPassword !== recoverConfirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/auth/recover-complete'), {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          identifier: cleanId,
          recoveryCode: cleanCode,
          newPassword: recoverNewPassword,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<
        AuthSessionResponse & AuthMessageResponse
      >;
      if (!res.ok || !data.token || !data.user) {
        setErrorMsg(data.message || 'Invalid or expired recovery code.');
        return;
      }
      persistRememberIfEnabled(data.user, cleanId, recoverNewPassword);
      onAuthenticated(data.token, data.user, {
        plainPassword: recoverNewPassword,
      });
    } catch {
      setErrorMsg('Unable to reach server to complete recovery.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOfflineModeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    const branch =
      resolveSelectedShopBranch(offlineBranchSelection, offlineCustomBranch) || 'Main Store';
    const result = await createOrResumeOfflineStaffSession({
      identifier: offlineIdentifier,
      fullName: offlineFullName,
      storeBranch: branch,
      password: offlinePassword,
    });
    if (!result.ok) {
      setErrorMsg(result.message);
      return;
    }
    persistRememberIfEnabled(result.user, offlineIdentifier, offlinePassword || undefined);
    onAuthenticated(null, result.user, {
      isOfflineSession: true,
      plainPassword: offlinePassword || undefined,
    });
  };

  const signupPhoneDigits = signupPhone.replace(/\D/g, '');
  const signupPhoneCheck = validateGhanaPhone(signupPhone);
  const showPhoneHintError = signupPhoneDigits.length >= 10 && !signupPhoneCheck.valid;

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
                className="h-20 w-20 rounded-2xl object-cover shadow-sm ring-1 ring-slate-200/80 sm:h-24 sm:w-24"
              />
            </div>

            {/* Sign In / Sign Up Switcher Tabs */}
            {mode !== 'recover' && (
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
            )}

            {errorMsg && (
              <div
                role="alert"
                className="mb-3.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-semibold text-[#C8161D]"
              >
                <p>{errorMsg}</p>
                {notFoundPrompt && mode === 'login' && (
                  <button
                    type="button"
                    onClick={() => {
                      const trimmed = loginIdentifier.trim();
                      if (trimmed) {
                        if (trimmed.includes('@')) {
                          setSignupEmail(trimmed);
                        } else if (/^\d{9,12}$/.test(trimmed.replace(/\D/g, ''))) {
                          setSignupPhone(trimmed);
                        } else {
                          setSignupUsername(trimmed);
                        }
                      }
                      switchMode('signup');
                    }}
                    className="mt-2 inline-flex items-center gap-1 rounded-lg bg-[#C8161D] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#a91218]"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    <span>Go to Sign Up</span>
                  </button>
                )}
              </div>
            )}

            {infoMsg && (
              <div className="mb-3.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm font-semibold text-amber-900">
                {infoMsg}
              </div>
            )}

            {mode === 'login' ? (
              <div className="space-y-4">
                {/* Remembered Users Quick Access */}
                {rememberedAccounts.length > 0 && (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
                    <p className="mb-2 text-[11px] font-extrabold tracking-wide text-slate-600 uppercase">
                      Remembered Users
                    </p>
                    <div className="space-y-1.5">
                      {rememberedAccounts.slice(0, 5).map((acc) => (
                        <div
                          key={acc.key}
                          className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2"
                        >
                          <button
                            type="button"
                            onClick={() => handleSelectRemembered(acc)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EAF5FF] text-[#0B63B8]">
                              <UserIcon className="h-4 w-4" />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-bold text-slate-900">
                                {acc.fullName || acc.username}
                              </span>
                              <span className="block truncate font-mono text-[11px] text-slate-500">
                                {acc.username || acc.identifier}
                                {acc.storeBranch ? ` · ${acc.storeBranch}` : ''}
                              </span>
                            </span>
                          </button>
                          <div className="flex shrink-0 items-center gap-1">
                            {acc.savedPassword && (
                              <button
                                type="button"
                                disabled={isSubmitting}
                                onClick={() => {
                                  const id = acc.username || acc.identifier || acc.email;
                                  setLoginIdentifier(id);
                                  setLoginPassword(acc.savedPassword || '');
                                  void executeLogin(id, acc.savedPassword || '');
                                }}
                                className="rounded-lg bg-[#0F8A4B] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#0B6938] disabled:opacity-50"
                              >
                                Log In
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleForgetRemembered(acc)}
                              aria-label={`Remove ${acc.username} from remembered users`}
                              title="Forget saved account"
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-[#C8161D]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <form onSubmit={handleLoginSubmit} className="space-y-3.5">
                  <div>
                    <h2 className="font-display text-xl leading-tight font-extrabold text-slate-900">
                      Sign In
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-600">
                      Enter your username or email and password. Works online and offline.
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
                        type="text"
                        required
                        autoComplete="username"
                        value={loginIdentifier}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          setLoginIdentifier(nextVal);
                          const savedPwd = getSavedPasswordForIdentifier(nextVal);
                          if (savedPwd) {
                            setLoginPassword(savedPwd);
                          }
                        }}
                        placeholder="username or name@company.com"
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
                        onClick={() => switchMode('recover')}
                        className="text-xs font-bold text-[#C8161D] hover:underline"
                      >
                        Forgot password / Recover?
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="signin-password"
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

                  <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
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

                  <p className="pt-1 text-center text-xs text-slate-600">
                    New to Demaadi?{' '}
                    <button
                      type="button"
                      onClick={() => switchMode('signup')}
                      className="font-bold text-[#C8161D] hover:underline"
                    >
                      Sign Up for 30-day free trial
                    </button>
                  </p>
                </form>

                {/* Offline Mode Quick Access (Available to All Users) */}
                <div className="border-t border-slate-200 pt-3">
                  <button
                    type="button"
                    onClick={() => setShowOfflineMode((prev) => !prev)}
                    className="flex w-full items-center justify-between rounded-xl border border-amber-300 bg-amber-50/70 px-3 py-2 text-xs font-bold text-amber-950 hover:bg-amber-100/70"
                  >
                    <span className="flex items-center gap-1.5">
                      <WifiOff className="h-3.5 w-3.5 text-[#B45309]" />
                      <span>Offline Mode Access</span>
                    </span>
                    <span className="text-[11px] font-semibold text-[#B45309]">
                      {showOfflineMode ? 'Hide' : 'Log in Offline'}
                    </span>
                  </button>

                  {showOfflineMode && (
                    <form
                      onSubmit={(e) => void handleOfflineModeSubmit(e)}
                      className="mt-2.5 space-y-2 rounded-2xl border border-slate-200 bg-slate-50 p-3"
                    >
                      <p className="text-[11px] text-slate-600">
                        Use Demaadi without internet using your local catalog &amp; expiry database.
                      </p>
                      <input
                        type="text"
                        required
                        value={offlineIdentifier}
                        onChange={(e) => setOfflineIdentifier(e.target.value)}
                        placeholder="Username, name, or email"
                        className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-[#C8161D] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={offlineFullName}
                        onChange={(e) => setOfflineFullName(e.target.value)}
                        placeholder="Full name (optional)"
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
                        placeholder="Shop / Branch (defaults to Main Store)"
                      />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={offlinePassword}
                        onChange={(e) => setOfflinePassword(e.target.value)}
                        placeholder="Password (required if saved account uses password)"
                        className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-[#C8161D] focus:outline-none"
                      />
                      <button
                        type="submit"
                        className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#040D1E] px-3 py-2 text-xs font-bold text-white hover:bg-slate-800"
                      >
                        <WifiOff className="h-3.5 w-3.5" />
                        <span>Enter Offline Mode</span>
                      </button>
                    </form>
                  )}
                </div>
              </div>
            ) : mode === 'signup' ? (
              <form onSubmit={(e) => void handleSignupSubmit(e)} className="space-y-3">
                <div>
                  <h2 className="font-display text-xl leading-tight font-extrabold text-slate-900">
                    Sign Up
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Create your account to start using Demaadi right away — no admin wait.
                  </p>
                </div>

                {/* Simple 30-Day Trial Info Box */}
                <div className="flex items-start gap-2.5 rounded-2xl border border-emerald-200 bg-[#EEFAF2] p-3 text-xs text-[#064E3B]">
                  <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-[#0F8A4B]" />
                  <div>
                    <p className="font-extrabold">30-Day Free Trial Included</p>
                    <p className="mt-0.5 leading-snug">
                      Use all features free for 30 days. After your trial, continue for 10 GHS per
                      month with Mobile Money (MTN MoMo, Telecel Cash, or AT Money).
                    </p>
                  </div>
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
                  <div className="relative">
                    <UserIcon className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="signup-username"
                      type="text"
                      required
                      autoComplete="username"
                      value={signupUsername}
                      onChange={(e) => setSignupUsername(e.target.value)}
                      placeholder="kwame.mensah"
                      className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pr-3.5 pl-10 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="signup-email"
                    className="mb-1 block text-xs font-bold text-slate-700"
                  >
                    Email Address (Used for Recovery)
                  </label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="signup-email"
                      type="email"
                      autoComplete="email"
                      value={signupEmail}
                      onChange={(e) => setSignupEmail(e.target.value)}
                      placeholder="kwame@company.com"
                      className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pr-3.5 pl-10 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="signup-phone"
                    className="mb-1 block text-xs font-bold text-slate-700"
                  >
                    Mobile Money / Phone Number (Optional)
                  </label>
                  <div className="relative">
                    <Phone className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="signup-phone"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      value={signupPhone}
                      onChange={(e) => setSignupPhone(e.target.value)}
                      placeholder="054 123 4567 or 020 123 4567"
                      className={`min-h-11 w-full rounded-xl border bg-slate-50 py-2 pr-3.5 pl-10 text-base text-slate-900 focus:bg-white focus:outline-none ${
                        showPhoneHintError
                          ? 'border-red-400 focus:border-[#C8161D]'
                          : 'border-slate-300 focus:border-[#C8161D]'
                      }`}
                    />
                  </div>
                  <p
                    className={`mt-1 text-[11px] font-medium ${
                      showPhoneHintError ? 'text-[#C8161D]' : 'text-slate-500'
                    }`}
                  >
                    Any 10-digit Ghana number (MTN, Telecel, or AT).
                  </p>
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
                    placeholder="Defaults to Main Store"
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
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={4}
                      autoComplete="new-password"
                      value={signupPassword}
                      onChange={(e) => setSignupPassword(e.target.value)}
                      placeholder="Create a password (min 4 chars)"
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

                <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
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
                  <span>{isSubmitting ? 'Creating Account...' : 'Create Account & Start 30-Day Trial'}</span>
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
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-xl leading-tight font-extrabold text-slate-900">
                      Account Recovery
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-600">
                      Request a one-time recovery code from your admin or enter an issued code.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Sign In</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setRecoverStep('request')}
                    className={`rounded-lg py-1.5 text-xs font-bold ${
                      recoverStep === 'request'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    1. Request Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecoverStep('complete')}
                    className={`rounded-lg py-1.5 text-xs font-bold ${
                      recoverStep === 'complete'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    2. Enter Recovery Code
                  </button>
                </div>

                {recoverStep === 'request' ? (
                  <form onSubmit={(e) => void handleRecoverRequestSubmit(e)} className="space-y-3">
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
                        placeholder="username or name@company.com"
                        className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="recover-note"
                        className="mb-1 block text-xs font-bold text-slate-700"
                      >
                        Optional Note for Administrator
                      </label>
                      <input
                        id="recover-note"
                        type="text"
                        value={recoverNote}
                        onChange={(e) => setRecoverNote(e.target.value)}
                        placeholder="e.g. Changed phone, need reset code"
                        className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#040D1E] px-4 py-2 text-sm font-extrabold text-white hover:bg-slate-800 disabled:opacity-60"
                    >
                      <KeyRound className="h-4 w-4" />
                      <span>{isSubmitting ? 'Submitting...' : 'Request Recovery Code'}</span>
                    </button>
                  </form>
                ) : (
                  <form onSubmit={(e) => void handleRecoverCompleteSubmit(e)} className="space-y-3">
                    <div>
                      <label
                        htmlFor="recover-complete-id"
                        className="mb-1 block text-xs font-bold text-slate-700"
                      >
                        Username or Email
                      </label>
                      <input
                        id="recover-complete-id"
                        type="text"
                        required
                        value={recoverIdentifier}
                        onChange={(e) => setRecoverIdentifier(e.target.value)}
                        placeholder="username or name@company.com"
                        className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="recover-code"
                        className="mb-1 block text-xs font-bold text-slate-700"
                      >
                        Admin Recovery Code
                      </label>
                      <input
                        id="recover-code"
                        type="text"
                        required
                        value={recoveryCode}
                        onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                        placeholder="e.g. X7K9P2QM"
                        className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 font-mono text-base font-bold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="recover-new-pass"
                        className="mb-1 block text-xs font-bold text-slate-700"
                      >
                        New Password
                      </label>
                      <input
                        id="recover-new-pass"
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={4}
                        value={recoverNewPassword}
                        onChange={(e) => setRecoverNewPassword(e.target.value)}
                        placeholder="New password"
                        className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="recover-confirm-pass"
                        className="mb-1 block text-xs font-bold text-slate-700"
                      >
                        Confirm New Password
                      </label>
                      <input
                        id="recover-confirm-pass"
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={4}
                        value={recoverConfirmPassword}
                        onChange={(e) => setRecoverConfirmPassword(e.target.value)}
                        placeholder="Confirm new password"
                        className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#0F8A4B] px-4 py-2 text-sm font-extrabold text-white hover:bg-[#0B6938] disabled:opacity-60"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>{isSubmitting ? 'Resetting...' : 'Reset Password & Sign In'}</span>
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
