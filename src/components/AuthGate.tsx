import {type CSSProperties, type FormEvent, useEffect, useState} from 'react';
import {
  ArrowLeft,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Minus,
  Plus,
  Share2,
  ShieldCheck,
  UserCheck,
  UserPlus,
  WifiOff,
} from 'lucide-react';
import {PWAInstallButton} from './PWAInstallButton.tsx';
import {apiUrl} from '../utils/apiUrl.ts';
import {TEXT_SCALE_STEPS, loadSavedScaleIndex, saveScaleIndex} from '../utils/textScale.ts';
import {getOrCreateClientDeviceId} from '../db/catalogDb.ts';
import {
  CUSTOM_SHOP_SENTINEL,
  ShopBranchSelect,
  resolveSelectedShopBranch,
} from './ShopBranchSelect.tsx';
import {
  createOrResumeOfflineStaffSession,
  getRememberedOfflineAccounts,
  queueOfflineSignupNotice,
  verifyOfflineLogin,
} from '../utils/offlineAuth.ts';
import type {
  AuthMessageResponse,
  AuthSessionResponse,
  AuthStatusResponse,
  AuthUser,
  RememberedAuthSummary,
} from '../types/catalog.ts';

type AuthMode = 'login' | 'signup' | 'recover';
type RecoverStep = 'request' | 'code';

export interface AuthSuccessOptions {
  isOfflineSession?: boolean;
  plainPassword?: string;
}

interface AuthGateProps {
  authStatus: AuthStatusResponse | null;
  isOnline: boolean;
  externalNotice?: string | null;
  onAuthenticated: (token: string | null, user: AuthUser, options?: AuthSuccessOptions) => void;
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
  if (mode === 'recover' || params.get('recover') === '1') {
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

async function parseJsonResponse<T>(
  res: Response,
): Promise<{data: T | null; nonJson: boolean}> {
  const raw = await res.text().catch(() => '');
  if (!raw.trim()) {
    return {data: null, nonJson: false};
  }
  try {
    return {data: JSON.parse(raw) as T, nonJson: false};
  } catch {
    return {data: null, nonJson: true};
  }
}

async function fetchAuthWithTimeout(
  path: string,
  init: RequestInit,
  timeoutMs = 8000,
): Promise<Response> {
  const target = apiUrl(path);
  const headers = new Headers(init.headers);
  headers.set('X-Device-Id', getOrCreateClientDeviceId());
  if (typeof AbortController === 'undefined') {
    return fetch(target, {credentials: 'include', ...init, headers});
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(target, {credentials: 'include', ...init, headers, signal: controller.signal});
  } finally {
    window.clearTimeout(timer);
  }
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
  const [linkShareNotice, setLinkShareNotice] = useState<string | null>(null);
  const [scaleIndex, setScaleIndex] = useState<number>(() => loadSavedScaleIndex());
  const textScale = TEXT_SCALE_STEPS[scaleIndex] ?? 1;

  const updateScaleIndex = (next: number) => {
    const safe = Math.max(0, Math.min(TEXT_SCALE_STEPS.length - 1, next));
    setScaleIndex(safe);
    saveScaleIndex(safe);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('demaadi:text-scale-changed'));
    }
  };

  // Login fields
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Offline login & remembered accounts state
  const [rememberedAccounts, setRememberedAccounts] = useState<RememberedAuthSummary[]>(() =>
    getRememberedOfflineAccounts(),
  );
  const [serverUnreachable, setServerUnreachable] = useState(!isOnline);
  const [offlinePanelOpen, setOfflinePanelOpen] = useState(false);
  const [offlineName, setOfflineName] = useState('');
  const [offlineIdentifier, setOfflineIdentifier] = useState('');
  const [offlineBranchSelection, setOfflineBranchSelection] = useState<string>(() =>
    getInitialBranchFromUrl(),
  );
  const [offlineCustomBranch, setOfflineCustomBranch] = useState('');

  // Signup fields
  const [signupName, setSignupName] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupBranchSelection, setSignupBranchSelection] = useState<string>(() =>
    getInitialBranchFromUrl(),
  );
  const [signupCustomBranch, setSignupCustomBranch] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [signupConfirmPassword, setSignupConfirmPassword] = useState('');
  const [acceptedTrialTerms, setAcceptedTrialTerms] = useState(false);

  // Expired trial payment submission state
  const [trialExpiredPrompt, setTrialExpiredPrompt] = useState(false);
  const [paymentRefInput, setPaymentRefInput] = useState('');

  // Account recovery fields
  const [recoverStep, setRecoverStep] = useState<RecoverStep>('request');
  const [recoverIdentifier, setRecoverIdentifier] = useState('');
  const [recoverNote, setRecoverNote] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoverNewPassword, setRecoverNewPassword] = useState('');
  const [recoverConfirmPassword, setRecoverConfirmPassword] = useState('');

  useEffect(() => {
    if (externalNotice) {
      setInfoMsg(externalNotice);
    }
  }, [externalNotice]);

  useEffect(() => {
    setRememberedAccounts(getRememberedOfflineAccounts());
  }, []);

  useEffect(() => {
    if (!isOnline) {
      setServerUnreachable(true);
    } else {
      setServerUnreachable(false);
    }
  }, [isOnline]);

  const switchMode = (nextMode: AuthMode) => {
    if (nextMode === 'recover' && loginEmail.trim() && !recoverIdentifier.trim()) {
      setRecoverIdentifier(loginEmail.trim());
    }
    setMode(nextMode);
    setErrorMsg(null);
    setInfoMsg(null);
    setLinkShareNotice(null);
    setTrialExpiredPrompt(false);
    setOfflinePanelOpen(false);
  };

  const handleShareSignupUrl = async () => {
    if (typeof window === 'undefined') return;
    const shareUrl = `${window.location.origin}/?mode=signup`;
    setLinkShareNotice(null);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Demaadi — Staff Signup',
          text: 'Create an account on Demaadi:',
          url: shareUrl,
        });
        setLinkShareNotice('Signup link shared.');
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        setLinkShareNotice('Signup link copied to clipboard.');
        return;
      }
    } catch {
      // Fallback below
    }
    setLinkShareNotice(`Share link: ${shareUrl}`);
  };

  const attemptOfflineLogin = async (identifier: string, password: string) => {
    const verified = await verifyOfflineLogin(identifier, password);
    if (verified.ok) {
      setTrialExpiredPrompt(false);
      setOfflinePanelOpen(false);
      onAuthenticated(null, verified.user, {isOfflineSession: true});
      return;
    }

    if (verified.reason === 'wrong_password') {
      setErrorMsg(verified.message);
      return;
    }

    if (verified.reason === 'not_approved' || verified.reason === 'trial_expired') {
      setErrorMsg(verified.message);
      return;
    }

    // Not cached on this device yet or missing offline verifier -> allow immediate Offline Mode access
    setOfflineIdentifier(identifier);
    if (verified.matchedAccount?.fullName && !offlineName) {
      setOfflineName(verified.matchedAccount.fullName);
    }
    if (verified.matchedAccount?.storeBranch && !offlineBranchSelection) {
      setOfflineBranchSelection(verified.matchedAccount.storeBranch);
    }
    setOfflinePanelOpen(true);
    setInfoMsg(
      verified.reason === 'no_verifier'
        ? 'Your account does not have an offline password saved on this device yet. Confirm your shop / branch below to sign in offline.'
        : 'Server unreachable. Enter Offline Mode below by confirming your shop / branch.',
    );
  };

  const handleOfflinePanelSubmit = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    const identifier = (offlineIdentifier || loginEmail).trim();
    const resolvedBranch = resolveSelectedShopBranch(
      offlineBranchSelection,
      offlineCustomBranch,
    );

    if (!identifier) {
      setErrorMsg('Enter your name, email, or username to sign in offline.');
      return;
    }
    if (!resolvedBranch) {
      setErrorMsg('Select your shop / branch to continue in offline mode.');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await createOrResumeOfflineStaffSession({
        identifier,
        fullName: offlineName.trim() || undefined,
        storeBranch: resolvedBranch,
        password: loginPassword || undefined,
      });
      if (!result.ok) {
        setErrorMsg(result.message);
        return;
      }
      setRememberedAccounts(getRememberedOfflineAccounts());
      setOfflinePanelOpen(false);
      onAuthenticated(null, result.user, {isOfflineSession: true});
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const identifier = loginEmail.trim();
    if (!identifier || !loginPassword) {
      setErrorMsg('Enter your email or username and password.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (!isOnline) {
        setServerUnreachable(true);
        await attemptOfflineLogin(identifier, loginPassword);
        return;
      }

      const res = await fetchAuthWithTimeout('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          email: identifier,
          password: loginPassword,
        }),
      });
      if (res.status >= 502) {
        setServerUnreachable(true);
        await attemptOfflineLogin(identifier, loginPassword);
        return;
      }
      const {data, nonJson} = await parseJsonResponse<
        Partial<AuthSessionResponse & AuthMessageResponse>
      >(res);
      if (nonJson || !data) {
        setErrorMsg(`Server authentication endpoint returned HTTP ${res.status}.`);
        return;
      }
      if (!res.ok || !data.token || !data.user) {
        if (data.code === 'TRIAL_EXPIRED' || data.trialExpired) {
          setTrialExpiredPrompt(true);
          setErrorMsg(
            data.message ||
              'Your Trial Version has expired. A subscription payment is required to restore full access.',
          );
        } else if (data.status === 'pending') {
          setTrialExpiredPrompt(false);
          setInfoMsg(
            data.message ||
              'Your account is pending system administrator approval. You will be able to sign in once approved.',
          );
        } else {
          setTrialExpiredPrompt(false);
          setErrorMsg(data.message || 'Invalid email or password');
        }
        return;
      }
      setTrialExpiredPrompt(false);
      setServerUnreachable(false);
      onAuthenticated(data.token, data.user, {
        isOfflineSession: false,
        plainPassword: loginPassword,
      });
    } catch {
      setServerUnreachable(true);
      await attemptOfflineLogin(identifier, loginPassword);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmitPaymentRef = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    const cleanRef = paymentRefInput.trim();
    if (!loginEmail.trim() || !loginPassword) {
      setErrorMsg('Keep your email/username and password entered above to confirm payment.');
      return;
    }
    if (cleanRef.length < 2) {
      setErrorMsg('Enter your subscription payment reference or receipt number.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetchAuthWithTimeout('/api/auth/subscription-request', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          identifier: loginEmail.trim(),
          password: loginPassword,
          paymentRef: cleanRef,
        }),
      });
      const {data, nonJson} = await parseJsonResponse<AuthMessageResponse>(res);
      if (nonJson || !data) {
        setErrorMsg(`Server returned HTTP ${res.status} submitting payment confirmation.`);
        return;
      }
      if (!res.ok) {
        setErrorMsg(data.message || 'Could not submit payment confirmation.');
        return;
      }
      setPaymentRefInput('');
      setTrialExpiredPrompt(false);
      setInfoMsg(
        data.message ||
          'Payment confirmation submitted. Full access will be restored once verified.',
      );
    } catch {
      setErrorMsg('Unable to reach the server. Check your internet connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const resolvedSignupBranch = resolveSelectedShopBranch(
    signupBranchSelection,
    signupCustomBranch,
  );

  const handleSignupSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (!acceptedTrialTerms) {
      setErrorMsg(
        'Please check "I understand and agree to the Trial Version terms and conditions." before completing registration.',
      );
      return;
    }
    if (signupName.trim().length < 2) {
      setErrorMsg('Please enter your full name.');
      return;
    }
    if (!signupEmail.trim()) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }
    if (signupPassword.length < 8) {
      setErrorMsg('Password must be at least 8 characters.');
      return;
    }
    if (signupPassword !== signupConfirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    const completeOfflineSignup = async () => {
      const branch = resolvedSignupBranch || 'Head Office';
      const offlineRes = await createOrResumeOfflineStaffSession({
        identifier: signupEmail.trim(),
        fullName: signupName.trim(),
        storeBranch: branch,
        password: signupPassword,
      });
      if (!offlineRes.ok) {
        setErrorMsg(offlineRes.message);
        return;
      }
      queueOfflineSignupNotice({
        fullName: offlineRes.user.fullName,
        email: offlineRes.user.email,
        username: offlineRes.user.username,
        storeBranch: branch,
      });
      onAuthenticated(null, offlineRes.user, {isOfflineSession: true});
    };

    setIsSubmitting(true);
    try {
      if (!isOnline) {
        setServerUnreachable(true);
        await completeOfflineSignup();
        return;
      }
      const res = await fetchAuthWithTimeout('/api/auth/signup', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          name: signupName.trim(),
          email: signupEmail.trim(),
          storeBranch: resolvedSignupBranch || undefined,
          password: signupPassword,
          acceptedTrialTerms: true,
        }),
      });
      if (res.status >= 502) {
        setServerUnreachable(true);
        await completeOfflineSignup();
        return;
      }
      const {data, nonJson} = await parseJsonResponse<
        Partial<AuthSessionResponse & AuthMessageResponse>
      >(res);
      if (nonJson || !data) {
        setErrorMsg(`Server signup endpoint returned HTTP ${res.status}.`);
        return;
      }
      if (!res.ok) {
        setErrorMsg(data.message || 'Could not complete registration.');
        return;
      }
      if (data.status === 'pending' || !data.token || !data.user) {
        const submittedEmail = signupEmail.trim();
        setSignupName('');
        setSignupEmail('');
        setSignupBranchSelection('');
        setSignupCustomBranch('');
        setSignupPassword('');
        setSignupConfirmPassword('');
        setAcceptedTrialTerms(false);
        if (submittedEmail) {
          setLoginEmail(submittedEmail);
        }
        switchMode('login');
        setInfoMsg(
          data.message ||
            'Trial Version registration submitted for system administrator approval. You will receive full access once approved.',
        );
        return;
      }
      onAuthenticated(data.token, data.user, {
        isOfflineSession: false,
        plainPassword: signupPassword,
      });
    } catch {
      setServerUnreachable(true);
      await completeOfflineSignup();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRecoverRequestSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const identifier = recoverIdentifier.trim();
    if (!identifier) {
      setErrorMsg('Enter your registered email address or username.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetchAuthWithTimeout('/api/auth/recover-request', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          identifier,
          note: recoverNote.trim() || undefined,
        }),
      });
      const {data, nonJson} = await parseJsonResponse<AuthMessageResponse>(res);
      if (nonJson || !data) {
        setErrorMsg(`Server recovery endpoint returned HTTP ${res.status}.`);
        return;
      }
      if (!res.ok) {
        setErrorMsg(data.message || 'Could not submit recovery request.');
        return;
      }
      setInfoMsg(
        data.message ||
          'Recovery request logged. Contact your administrator for a temporary password or one-time recovery code.',
      );
      setRecoverNote('');
    } catch {
      setErrorMsg('Unable to reach the server. Check your internet connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRecoverCompleteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const identifier = recoverIdentifier.trim();
    const cleanCode = recoveryCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!identifier || cleanCode.length < 6) {
      setErrorMsg('Enter your email or username and the one-time recovery code.');
      return;
    }
    if (recoverNewPassword.length < 8) {
      setErrorMsg('New password must be at least 8 characters.');
      return;
    }
    if (recoverNewPassword !== recoverConfirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetchAuthWithTimeout('/api/auth/recover-complete', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          identifier,
          recoveryCode: cleanCode,
          newPassword: recoverNewPassword,
        }),
      });
      const {data, nonJson} = await parseJsonResponse<
        Partial<AuthSessionResponse & AuthMessageResponse>
      >(res);
      if (nonJson || !data) {
        setErrorMsg(`Server recovery endpoint returned HTTP ${res.status}.`);
        return;
      }
      if (!res.ok || !data.token || !data.user) {
        setErrorMsg(data.message || 'Invalid or expired recovery code.');
        return;
      }
      onAuthenticated(data.token, data.user, {
        isOfflineSession: false,
        plainPassword: recoverNewPassword,
      });
    } catch {
      setErrorMsg('Unable to reach the server. Check your internet connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const lockAuthViewport =
    mode === 'login' && !trialExpiredPrompt && !offlinePanelOpen && isOnline && !serverUnreachable;

  return (
    <div
      style={{'--app-text-scale': String(textScale)} as CSSProperties}
      className={
        lockAuthViewport
          ? 'h-screen-safe flex w-full flex-col overflow-hidden bg-[#F6F7F9] text-[#0B1220]'
          : 'min-h-screen-safe flex w-full flex-col overflow-x-clip bg-[#F6F7F9] text-[#0B1220]'
      }
    >
      {/* Brand Header */}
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
                Authorized Access Gate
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

      <main
        className={`app-scaled-surface flex flex-1 justify-center px-3 sm:px-4 ${
          lockAuthViewport
            ? 'min-h-0 items-center overflow-hidden py-1.5 sm:py-4'
            : 'items-start overflow-y-auto py-3 sm:items-center sm:py-5'
        }`}
      >
        <div className="mx-auto flex w-full max-w-md flex-col">
          <div className="w-full rounded-3xl border border-slate-200 bg-white p-3.5 shadow-sm sm:p-6">
            <div className="mb-2 flex flex-col items-center text-center sm:mb-3">
              <img
                src="/demaadi-logo.png"
                alt="Demaadi logo"
                className="h-20 w-20 rounded-2xl object-cover shadow-sm ring-1 ring-slate-200/80 sm:h-28 sm:w-28"
              />
            </div>

            {/* Mode Switcher Tabs */}
            <div className="mb-2.5 grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1 sm:mb-3.5">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`flex min-h-9 items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-bold transition-colors whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Lock className="h-3.5 w-3.5" />
                <span>Sign In</span>
              </button>
              <button
                type="button"
                onClick={() => switchMode('signup')}
                className={`flex min-h-9 items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-bold transition-colors whitespace-nowrap ${
                  mode === 'signup'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <UserPlus className="h-3.5 w-3.5" />
                <span>Sign Up</span>
              </button>
            </div>

            {errorMsg && (
              <div className="mb-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                {errorMsg}
              </div>
            )}

            {infoMsg && (
              <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                {infoMsg}
              </div>
            )}

            {mode === 'login' && (
              <div className="space-y-2.5">
                <form onSubmit={handleLoginSubmit} className="space-y-2">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="font-display text-lg leading-tight font-bold text-slate-900">
                        Sign In to Demaadi
                      </h2>
                      {(!isOnline || serverUnreachable) && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900 whitespace-nowrap">
                          <WifiOff className="h-3 w-3" />
                          <span>Offline Ready</span>
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs leading-snug text-slate-500">
                      {!isOnline || serverUnreachable
                        ? 'Sign in with your saved password or continue in Offline Mode.'
                        : 'Sign in with your registered email or username and password.'}
                    </p>
                  </div>

                  {rememberedAccounts.length > 0 && (!isOnline || serverUnreachable) && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-2">
                      <p className="text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                        Saved Accounts on This Device
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {rememberedAccounts.slice(0, 4).map((acc) => (
                          <button
                            key={`${acc.username}-${acc.email}`}
                            type="button"
                            onClick={() => {
                              setLoginEmail(acc.email && !acc.email.endsWith('@offline.demaadi.local') ? acc.email : acc.username);
                              setOfflineIdentifier(acc.username || acc.email);
                              setOfflineName(acc.fullName || '');
                              if (acc.storeBranch) {
                                setOfflineBranchSelection(acc.storeBranch);
                              }
                              setErrorMsg(null);
                            }}
                            className="inline-flex max-w-full items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-800 hover:border-[#C8161D] hover:text-[#C8161D]"
                          >
                            <span className="truncate">{acc.fullName || acc.username}</span>
                            <span className="font-mono text-[11px] font-normal text-slate-500">
                              @{acc.username}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="mb-0.5 block text-xs font-bold text-slate-700">
                      Email or Username
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="username"
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      placeholder="name@company.com or username"
                      className="min-h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-1.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-0.5 block text-xs font-bold text-slate-700">
                      Password
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="current-password"
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        placeholder="Enter password"
                        className="min-h-10 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-1.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        title={showPassword ? 'Hide password' : 'Show password'}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-200/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C8161D]"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#EA3829] px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-[#D52C1E] disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    <UserCheck className="h-4 w-4" />
                    <span>
                      {isSubmitting
                        ? 'Signing In...'
                        : !isOnline || serverUnreachable
                          ? 'Sign In Offline'
                          : 'Sign In'}
                    </span>
                  </button>

                  {(!isOnline || serverUnreachable) && !offlinePanelOpen && (
                    <button
                      type="button"
                      onClick={() => {
                        setErrorMsg(null);
                        setOfflineIdentifier((prev) => prev || loginEmail.trim());
                        setOfflinePanelOpen(true);
                      }}
                      className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#0B63B8]/30 bg-[#EAF5FF] px-4 py-2 text-xs font-extrabold text-[#0B4A8A] transition-colors hover:bg-[#DCEEFF] whitespace-nowrap shrink-0"
                    >
                      <WifiOff className="h-3.5 w-3.5" />
                      <span>Continue in Offline Mode (Any User)</span>
                    </button>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs leading-snug">
                    <button
                      type="button"
                      onClick={() => {
                        setRecoverStep('request');
                        switchMode('recover');
                      }}
                      className="font-semibold text-slate-600 hover:text-[#C8161D] hover:underline"
                    >
                      Forgot password?
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setErrorMsg(null);
                        setOfflineIdentifier((prev) => prev || loginEmail.trim());
                        setOfflinePanelOpen((prev) => !prev);
                      }}
                      className="font-semibold text-[#0B63B8] hover:underline"
                    >
                      {offlinePanelOpen ? 'Hide Offline Access' : 'Offline Mode Sign-In'}
                    </button>
                    <button
                      type="button"
                      onClick={() => switchMode('signup')}
                      className="font-semibold text-[#C8161D] hover:underline"
                    >
                      Sign up
                    </button>
                  </div>
                </form>

                {offlinePanelOpen && (
                  <div className="rounded-2xl border border-[#8FCBFF] bg-[#EAF5FF]/70 p-3 text-xs space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-display text-sm font-bold text-[#082544]">
                          Offline Mode Access
                        </p>
                        <p className="mt-0.5 text-xs leading-snug text-slate-700">
                          Available to all users. Enter your name or username and shop / branch to
                          check prices, receive stock, and view reports offline.
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label className="mb-0.5 block text-xs font-bold text-slate-700">
                          Username or Email
                        </label>
                        <input
                          type="text"
                          value={offlineIdentifier}
                          onChange={(e) => setOfflineIdentifier(e.target.value)}
                          placeholder="e.g. kwame or name@company.com"
                          className="min-h-9 w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 focus:border-[#0B63B8] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-0.5 block text-xs font-bold text-slate-700">
                          Full Name (Optional)
                        </label>
                        <input
                          type="text"
                          value={offlineName}
                          onChange={(e) => setOfflineName(e.target.value)}
                          placeholder="Staff full name"
                          className="min-h-9 w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 focus:border-[#0B63B8] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-0.5 block text-xs font-bold text-slate-700">
                        Shop / Branch
                      </label>
                      <ShopBranchSelect
                        compact
                        required
                        selection={offlineBranchSelection}
                        customValue={offlineCustomBranch}
                        extraBranches={authStatus?.availableBranches}
                        onSelectionChange={(val) => setOfflineBranchSelection(val)}
                        onCustomValueChange={(val) => {
                          if (offlineBranchSelection !== CUSTOM_SHOP_SENTINEL) {
                            setOfflineBranchSelection(CUSTOM_SHOP_SENTINEL);
                          }
                          setOfflineCustomBranch(val);
                        }}
                        placeholder="Enter your store / branch name"
                      />
                    </div>

                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void handleOfflinePanelSubmit()}
                      className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#0B63B8] px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-[#09539B] disabled:opacity-60 whitespace-nowrap shrink-0"
                    >
                      <WifiOff className="h-3.5 w-3.5" />
                      <span>{isSubmitting ? 'Opening Offline Mode...' : 'Enter Offline Mode'}</span>
                    </button>
                  </div>
                )}

                {trialExpiredPrompt && (
                  <div className="mt-2 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-xs">
                    <p className="font-bold text-amber-950">
                      Subscription Payment Required
                    </p>
                    <p className="mt-0.5 text-xs leading-snug text-amber-900">
                      Submit your payment reference below so an administrator can confirm payment
                      and restore your full access.
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        value={paymentRefInput}
                        onChange={(e) => setPaymentRefInput(e.target.value)}
                        placeholder="Payment ref / receipt no."
                        className="min-h-9 min-w-[140px] flex-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs text-slate-900 focus:border-[#C8161D] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => void handleSubmitPaymentRef()}
                        className="min-h-9 shrink-0 rounded-lg bg-[#C8161D] px-3 py-1 text-xs font-bold text-white hover:bg-[#a91218] disabled:opacity-60"
                      >
                        Submit Ref
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {mode === 'recover' && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900 sm:text-lg">
                      Recover Account
                    </h2>
                    <p className="text-xs text-slate-500">
                      Request an admin reset or enter a recovery code.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Sign In</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-1 rounded-xl bg-slate-100 p-1 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => {
                      setRecoverStep('request');
                      setErrorMsg(null);
                    }}
                    className={`min-h-8 rounded-lg px-2 py-1 text-xs font-bold transition-colors ${
                      recoverStep === 'request'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Request Admin Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRecoverStep('code');
                      setErrorMsg(null);
                    }}
                    className={`min-h-8 rounded-lg px-2 py-1 text-xs font-bold transition-colors ${
                      recoverStep === 'code'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Have Recovery Code
                  </button>
                </div>

                {recoverStep === 'request' ? (
                  <form onSubmit={handleRecoverRequestSubmit} className="space-y-2.5">
                    <div>
                      <label className="mb-0.5 block text-xs font-bold text-slate-700">
                        Email or Username
                      </label>
                      <input
                        type="text"
                        required
                        autoComplete="username"
                        value={recoverIdentifier}
                        onChange={(e) => setRecoverIdentifier(e.target.value)}
                        placeholder="name@company.com or username"
                        className="min-h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-0.5 block text-xs font-bold text-slate-700">
                        Branch or Contact Note (Optional)
                      </label>
                      <input
                        type="text"
                        maxLength={240}
                        value={recoverNote}
                        onChange={(e) => setRecoverNote(e.target.value)}
                        placeholder="e.g. Accra Central branch · phone or shift"
                        className="min-h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#040D1E] px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
                    >
                      <ShieldCheck className="h-4 w-4" />
                      <span>{isSubmitting ? 'Sending Request...' : 'Request Account Recovery'}</span>
                    </button>

                    <div className="text-center text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setRecoverStep('code');
                          setErrorMsg(null);
                        }}
                        className="font-semibold text-[#C8161D] hover:underline"
                      >
                        Already got a recovery code? Reset password now
                      </button>
                    </div>
                  </form>
                ) : (
                  <form onSubmit={handleRecoverCompleteSubmit} className="space-y-2">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label className="mb-0.5 block text-xs font-bold text-slate-700">
                          Email or Username
                        </label>
                        <input
                          type="text"
                          required
                          autoComplete="username"
                          value={recoverIdentifier}
                          onChange={(e) => setRecoverIdentifier(e.target.value)}
                          placeholder="username"
                          className="min-h-9 w-full rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                        />
                      </div>

                      <div>
                        <label className="mb-0.5 block text-xs font-bold text-slate-700">
                          Recovery Code
                        </label>
                        <input
                          type="text"
                          required
                          autoComplete="one-time-code"
                          value={recoveryCode}
                          onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                          placeholder="K9P4M7QX"
                          className="min-h-9 w-full rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-mono text-xs font-bold tracking-wider text-slate-900 uppercase focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label className="mb-0.5 block text-xs font-bold text-slate-700">
                          New Password (8+)
                        </label>
                        <div className="flex items-center gap-1.5">
                          <input
                            type={showPassword ? 'text' : 'password'}
                            required
                            minLength={8}
                            autoComplete="new-password"
                            value={recoverNewPassword}
                            onChange={(e) => setRecoverNewPassword(e.target.value)}
                            placeholder="New password"
                            className="min-h-9 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword((prev) => !prev)}
                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                            title={showPassword ? 'Hide password' : 'Show password'}
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-200/70"
                          >
                            {showPassword ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="mb-0.5 block text-xs font-bold text-slate-700">
                          Confirm Password
                        </label>
                        <div className="flex items-center gap-1.5">
                          <input
                            type={showPassword ? 'text' : 'password'}
                            required
                            minLength={8}
                            autoComplete="new-password"
                            value={recoverConfirmPassword}
                            onChange={(e) => setRecoverConfirmPassword(e.target.value)}
                            placeholder="Confirm"
                            className="min-h-9 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword((prev) => !prev)}
                            aria-label={showPassword ? 'Hide confirm password' : 'Show confirm password'}
                            title={showPassword ? 'Hide password' : 'Show password'}
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-200/70"
                          >
                            {showPassword ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#C8161D] px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-[#a91218] disabled:opacity-60"
                    >
                      <KeyRound className="h-4 w-4" />
                      <span>{isSubmitting ? 'Resetting...' : 'Reset Password & Sign In'}</span>
                    </button>
                  </form>
                )}
              </div>
            )}

            {mode === 'signup' && (
              <form onSubmit={handleSignupSubmit} className="space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900 sm:text-lg">
                      Create Account
                    </h2>
                    <p className="text-xs text-slate-500">
                      Requires system administrator approval.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleShareSignupUrl()}
                    title="Share signup link"
                    className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    <span>Share</span>
                  </button>
                </div>

                {linkShareNotice && (
                  <p className="text-xs font-semibold text-emerald-700">{linkShareNotice}</p>
                )}

                {/* Prominent Trial Version Notification & Terms */}
                <section
                  aria-label="Trial Version details"
                  className="rounded-2xl border border-[#8FCBFF] bg-[#EAF5FF] p-3 text-[#0B1220]"
                >
                  <p className="font-display text-xs font-extrabold tracking-wide text-[#0B4A8A] uppercase sm:text-sm">
                    WELCOME! YOU ARE ABOUT TO ENTER THE TRIAL VERSION.
                  </p>
                  <ol className="mt-1.5 space-y-1 text-xs leading-snug font-medium text-slate-800">
                    <li>1. Every eligible new user receives Trial Version access.</li>
                    <li>2. All application features will be available during the trial.</li>
                    <li>3. A subscription payment will be required after the trial expires.</li>
                    <li>4. Full access will be restored after successful payment.</li>
                  </ol>
                </section>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label className="mb-0.5 block text-xs font-bold text-slate-700">
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      value={signupName}
                      onChange={(e) => setSignupName(e.target.value)}
                      placeholder="Kwame Mensah"
                      className="min-h-9 w-full rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                    />
                  </div>

                  <div>
                    <label className="mb-0.5 block text-xs font-bold text-slate-700">
                      Email
                    </label>
                    <input
                      type="email"
                      required
                      autoComplete="email"
                      value={signupEmail}
                      onChange={(e) => setSignupEmail(e.target.value)}
                      placeholder="name@company.com"
                      className="min-h-9 w-full rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-0.5 block text-xs font-bold text-slate-700">
                    Shop / Branch (Optional)
                  </label>
                  <ShopBranchSelect
                    compact
                    selection={signupBranchSelection}
                    customValue={signupCustomBranch}
                    extraBranches={authStatus?.availableBranches}
                    required={false}
                    onSelectionChange={(val) => setSignupBranchSelection(val)}
                    onCustomValueChange={(val) => {
                      if (signupBranchSelection !== CUSTOM_SHOP_SENTINEL) {
                        setSignupBranchSelection(CUSTOM_SHOP_SENTINEL);
                      }
                      setSignupCustomBranch(val);
                    }}
                    placeholder="Enter your store / branch name"
                  />
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label className="mb-0.5 block text-xs font-bold text-slate-700">
                      Password (8+)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={signupPassword}
                        onChange={(e) => setSignupPassword(e.target.value)}
                        placeholder="Password"
                        className="min-h-9 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        title={showPassword ? 'Hide password' : 'Show password'}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-200/70"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="mb-0.5 block text-xs font-bold text-slate-700">
                      Confirm
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={signupConfirmPassword}
                        onChange={(e) => setSignupConfirmPassword(e.target.value)}
                        placeholder="Re-enter"
                        className="min-h-9 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide confirm password' : 'Show confirm password'}
                        title={showPassword ? 'Hide password' : 'Show password'}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-200/70"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Mandatory Trial Version Acceptance Checkbox */}
                <label
                  htmlFor="trial-terms-checkbox"
                  className="flex cursor-pointer items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs leading-snug font-semibold text-slate-800 hover:bg-slate-100"
                >
                  <input
                    id="trial-terms-checkbox"
                    type="checkbox"
                    required
                    checked={acceptedTrialTerms}
                    onChange={(e) => setAcceptedTrialTerms(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-[#C8161D] accent-[#C8161D] focus:ring-[#C8161D]"
                  />
                  <span>
                    I understand and agree to the Trial Version terms and conditions.
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={isSubmitting || !acceptedTrialTerms}
                  className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#C8161D] px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-[#a91218] disabled:cursor-not-allowed disabled:opacity-55"
                >
                  <UserPlus className="h-4 w-4" />
                  <span>{isSubmitting ? 'Creating Account...' : 'Sign Up'}</span>
                </button>
              </form>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
