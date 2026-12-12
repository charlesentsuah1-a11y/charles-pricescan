import {type FormEvent, useEffect, useState} from 'react';
import {
  ArrowLeft,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Share2,
  ShieldCheck,
  UserCheck,
  UserPlus,
  WifiOff,
} from 'lucide-react';
import {PWAInstallButton} from './PWAInstallButton.tsx';
import {apiUrl} from '../utils/apiUrl.ts';
import {getOrCreateClientDeviceId} from '../db/catalogDb.ts';
import {
  CUSTOM_SHOP_SENTINEL,
  ShopBranchSelect,
  resolveSelectedShopBranch,
} from './ShopBranchSelect.tsx';
import type {
  AuthMessageResponse,
  AuthSessionResponse,
  AuthStatusResponse,
  AuthUser,
} from '../types/catalog.ts';

type AuthMode = 'login' | 'signup' | 'recover';
type RecoverStep = 'request' | 'code';

interface AuthGateProps {
  authStatus: AuthStatusResponse | null;
  isOnline: boolean;
  externalNotice?: string | null;
  onAuthenticated: (token: string | null, user: AuthUser) => void;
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

  // Login fields
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Signup fields
  const [signupName, setSignupName] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupBranchSelection, setSignupBranchSelection] = useState<string>(() =>
    getInitialBranchFromUrl(),
  );
  const [signupCustomBranch, setSignupCustomBranch] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [signupConfirmPassword, setSignupConfirmPassword] = useState('');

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

  const switchMode = (nextMode: AuthMode) => {
    if (nextMode === 'recover' && loginEmail.trim() && !recoverIdentifier.trim()) {
      setRecoverIdentifier(loginEmail.trim());
    }
    setMode(nextMode);
    setErrorMsg(null);
    setInfoMsg(null);
    setLinkShareNotice(null);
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
      const res = await fetchAuthWithTimeout('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          email: identifier,
          password: loginPassword,
        }),
      });
      const {data, nonJson} = await parseJsonResponse<
        Partial<AuthSessionResponse & AuthMessageResponse>
      >(res);
      if (nonJson || !data) {
        setErrorMsg(`Server authentication endpoint returned HTTP ${res.status}.`);
        return;
      }
      if (!res.ok || !data.token || !data.user) {
        if (data.status === 'pending') {
          setInfoMsg(
            data.message ||
              'Your account is pending system administrator approval. You will be able to sign in once approved.',
          );
        } else {
          setErrorMsg(data.message || 'Invalid email or password');
        }
        return;
      }
      onAuthenticated(data.token, data.user);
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

    setIsSubmitting(true);
    try {
      const res = await fetchAuthWithTimeout('/api/auth/signup', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          name: signupName.trim(),
          email: signupEmail.trim(),
          storeBranch: resolvedSignupBranch || undefined,
          password: signupPassword,
        }),
      });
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
        if (submittedEmail) {
          setLoginEmail(submittedEmail);
        }
        switchMode('login');
        setInfoMsg(
          data.message ||
            'Signup submitted for system administrator approval. You will be able to sign in once an administrator approves your account.',
        );
        return;
      }
      onAuthenticated(data.token, data.user);
    } catch {
      setErrorMsg('Unable to reach the server. Check your internet connection and try again.');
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
      onAuthenticated(data.token, data.user);
    } catch {
      setErrorMsg('Unable to reach the server. Check your internet connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="h-screen-safe flex w-full flex-col overflow-hidden bg-[#F6F7F9] text-[#0B1220]">
      {/* Brand Header */}
      <header className="shrink-0 bg-[#C8161D] px-4 py-2.5 text-white shadow-sm sm:px-6 sm:py-3">
        <div className="mx-auto flex max-w-md items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <img
              src="/demaadi-logo.png"
              alt="Demaadi"
              className="h-9 w-9 rounded-xl object-cover shadow-xs"
            />
            <div>
              <h1 className="font-display text-base font-bold tracking-tight sm:text-lg">
                Demaadi
              </h1>
              <p className="text-[11px] leading-tight text-white/85">Authorized Access Gate</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {!isOnline && (
              <span className="inline-flex items-center gap-1 rounded-lg bg-[#040D1E]/40 px-2 py-1 text-xs font-semibold text-[#FCD223]">
                <WifiOff className="h-3.5 w-3.5" />
                <span>Offline</span>
              </span>
            )}
            <PWAInstallButton compact />
          </div>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain touch-pan-y px-4 pt-4 pb-14 sm:pt-6">
        <div className="mx-auto flex min-h-full w-full max-w-md flex-col">
          <div className="my-auto w-full rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
            <div className="mb-4 flex flex-col items-center text-center sm:mb-5">
              <img
                src="/demaadi-logo.png"
                alt="Demaadi logo"
                className="h-32 w-32 rounded-3xl object-cover shadow-md ring-1 ring-slate-200/80 sm:h-40 sm:w-40"
              />
            </div>

            {/* Mode Switcher Tabs */}
            <div className="mb-5 grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`flex h-9 items-center justify-center gap-1.5 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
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
                className={`flex h-9 items-center justify-center gap-1.5 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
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
              <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-700">
                {errorMsg}
              </div>
            )}

            {infoMsg && (
              <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
                {infoMsg}
              </div>
            )}

            {mode === 'login' && (
              <form onSubmit={handleLoginSubmit} className="space-y-3">
                <div>
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    Sign In to Demaadi
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Sign in with your registered email or username and password.
                  </p>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Email or Username
                  </label>
                  <input
                    type="text"
                    required
                    autoComplete="username"
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder="name@company.com or username"
                    className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      placeholder="Enter password"
                      className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 pr-11 pl-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70"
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
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#EA3829] px-4 text-sm font-bold text-white transition-colors hover:bg-[#D52C1E] disabled:opacity-60"
                >
                  <UserCheck className="h-4 w-4" />
                  <span>{isSubmitting ? 'Signing In...' : 'Sign In'}</span>
                </button>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setRecoverStep('request');
                      switchMode('recover');
                    }}
                    className="font-semibold text-slate-600 hover:text-[#C8161D] hover:underline"
                  >
                    Forgot password / Recover account?
                  </button>
                  <button
                    type="button"
                    onClick={() => switchMode('signup')}
                    className="font-semibold text-[#C8161D] hover:underline"
                  >
                    Need an account? Sign up
                  </button>
                </div>
              </form>
            )}

            {mode === 'recover' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-lg font-bold text-slate-900">
                      Recover Account
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Request an administrator reset or enter a one-time recovery code.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Sign In</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setRecoverStep('request');
                      setErrorMsg(null);
                    }}
                    className={`h-8 rounded-lg text-[11px] font-bold transition-colors ${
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
                    className={`h-8 rounded-lg text-[11px] font-bold transition-colors ${
                      recoverStep === 'code'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Have Recovery Code
                  </button>
                </div>

                {recoverStep === 'request' ? (
                  <form onSubmit={handleRecoverRequestSubmit} className="space-y-3">
                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-700">
                        Email or Username
                      </label>
                      <input
                        type="text"
                        required
                        autoComplete="username"
                        value={recoverIdentifier}
                        onChange={(e) => setRecoverIdentifier(e.target.value)}
                        placeholder="name@company.com or username"
                        className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-700">
                        Branch or Contact Note (Optional)
                      </label>
                      <input
                        type="text"
                        maxLength={240}
                        value={recoverNote}
                        onChange={(e) => setRecoverNote(e.target.value)}
                        placeholder="e.g. Accra Central branch · phone or shift"
                        className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#040D1E] px-4 text-sm font-bold text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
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
                  <form onSubmit={handleRecoverCompleteSubmit} className="space-y-3">
                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-700">
                        Email or Username
                      </label>
                      <input
                        type="text"
                        required
                        autoComplete="username"
                        value={recoverIdentifier}
                        onChange={(e) => setRecoverIdentifier(e.target.value)}
                        placeholder="name@company.com or username"
                        className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-700">
                        One-Time Recovery Code
                      </label>
                      <input
                        type="text"
                        required
                        autoComplete="one-time-code"
                        value={recoveryCode}
                        onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                        placeholder="e.g. K9P4M7QX"
                        className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 font-mono text-sm font-bold tracking-wider text-slate-900 uppercase focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-700">
                        New Password (min 8 chars)
                      </label>
                      <div className="relative">
                        <input
                          type={showPassword ? 'text' : 'password'}
                          required
                          minLength={8}
                          autoComplete="new-password"
                          value={recoverNewPassword}
                          onChange={(e) => setRecoverNewPassword(e.target.value)}
                          placeholder="Create new password"
                          className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 pr-11 pl-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70"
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
                      <label className="mb-1 block text-xs font-bold text-slate-700">
                        Confirm New Password
                      </label>
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={recoverConfirmPassword}
                        onChange={(e) => setRecoverConfirmPassword(e.target.value)}
                        placeholder="Re-enter new password"
                        className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#C8161D] px-4 text-sm font-bold text-white transition-colors hover:bg-[#a91218] disabled:opacity-60"
                    >
                      <KeyRound className="h-4 w-4" />
                      <span>{isSubmitting ? 'Resetting Password...' : 'Reset Password & Sign In'}</span>
                    </button>
                  </form>
                )}

                <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                  Administrators using a server-configured password can update{' '}
                  <span className="font-mono font-semibold text-slate-800">ADMIN_PASSWORD</span>{' '}
                  in environment settings.
                </p>
              </div>
            )}

            {mode === 'signup' && (
              <form onSubmit={handleSignupSubmit} className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="font-display text-lg font-bold text-slate-900">
                      Create Account
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Create your Demaadi account. Access requires system administrator approval.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleShareSignupUrl()}
                    title="Share signup link"
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    <span>Share</span>
                  </button>
                </div>

                {linkShareNotice && (
                  <p className="text-[11px] font-semibold text-emerald-700">{linkShareNotice}</p>
                )}

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={signupName}
                    onChange={(e) => setSignupName(e.target.value)}
                    placeholder="Kwame Mensah"
                    className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Shop / Branch (Optional)
                  </label>
                  <ShopBranchSelect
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

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Email
                  </label>
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={signupEmail}
                    onChange={(e) => setSignupEmail(e.target.value)}
                    placeholder="name@company.com"
                    className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Password (min 8 chars)
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={signupPassword}
                      onChange={(e) => setSignupPassword(e.target.value)}
                      placeholder="Create a strong password"
                      className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 pr-11 pl-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70"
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
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Confirm Password
                  </label>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={signupConfirmPassword}
                    onChange={(e) => setSignupConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#C8161D] px-4 text-sm font-bold text-white transition-colors hover:bg-[#a91218] disabled:opacity-60"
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
