import {type CSSProperties, type FormEvent, useEffect, useState} from 'react';
import {
  Eye,
  EyeOff,
  Lock,
  Minus,
  Phone,
  Plus,
  Smartphone,
  UserCheck,
  UserPlus,
  WifiOff,
} from 'lucide-react';
import {PWAInstallButton} from './PWAInstallButton.tsx';
import {ShopBranchSelect, resolveSelectedShopBranch} from './ShopBranchSelect.tsx';
import {
  type MomoAccessEvaluation,
  type MomoStoredUser,
  momoUserToAuthUser,
  signInMomoAccount,
  signupMomoAccount,
  validateGhanaPhone,
} from '../utils/momoSubscription.ts';
import {TEXT_SCALE_STEPS, loadSavedScaleIndex, saveScaleIndex} from '../utils/textScale.ts';
import type {AuthStatusResponse, AuthUser} from '../types/catalog.ts';

type AuthMode = 'login' | 'signup';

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

function getInitialModeFromUrl(): AuthMode {
  if (typeof window === 'undefined') {
    return 'login';
  }
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode')?.toLowerCase();
  if (mode === 'signup' || params.get('signup') === '1' || params.get('invite') === '1') {
    return 'signup';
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notFoundPrompt, setNotFoundPrompt] = useState(false);
  const [infoMsg, setInfoMsg] = useState<string | null>(externalNotice ?? null);
  const [scaleIndex, setScaleIndex] = useState<number>(() => loadSavedScaleIndex());
  const textScale = TEXT_SCALE_STEPS[scaleIndex] ?? 1;

  // Sign In fields
  const [loginPhone, setLoginPhone] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Sign Up fields
  const [signupFullName, setSignupFullName] = useState('');
  const [signupPhone, setSignupPhone] = useState('');
  const [signupBranchSelection, setSignupBranchSelection] = useState<string>(() =>
    getInitialBranchFromUrl(),
  );
  const [signupCustomBranch, setSignupCustomBranch] = useState('');
  const [signupPassword, setSignupPassword] = useState('');

  useEffect(() => {
    if (externalNotice) {
      setInfoMsg(externalNotice);
    }
  }, [externalNotice]);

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
  };

  const handleLoginSubmit = (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setNotFoundPrompt(false);

    const result = signInMomoAccount({
      phoneNumber: loginPhone,
      password: loginPassword,
    });

    if (!result.ok) {
      setErrorMsg(result.message);
      if (result.reason === 'not_found') {
        setNotFoundPrompt(true);
      }
      return;
    }

    onAuthenticated(null, momoUserToAuthUser(result.user), {
      momoUser: result.user,
      momoEvaluation: result.evaluation,
    });
  };

  const resolvedSignupBranch = resolveSelectedShopBranch(
    signupBranchSelection,
    signupCustomBranch,
  );

  const handleSignupSubmit = (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setNotFoundPrompt(false);

    const result = signupMomoAccount({
      fullName: signupFullName,
      phoneNumber: signupPhone,
      password: signupPassword,
      storeBranch: resolvedSignupBranch || undefined,
    });

    if (!result.ok) {
      setErrorMsg(result.message);
      return;
    }

    onAuthenticated(null, momoUserToAuthUser(result.user), {
      momoUser: result.user,
      momoEvaluation: result.evaluation,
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
                <p>{errorMsg}</p>
                {notFoundPrompt && (
                  <button
                    type="button"
                    onClick={() => {
                      if (loginPhone.trim()) {
                        setSignupPhone(loginPhone.trim());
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
              <form onSubmit={handleLoginSubmit} className="space-y-3.5">
                <div>
                  <h2 className="font-display text-xl leading-tight font-extrabold text-slate-900">
                    Sign In
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Enter your Ghana phone number and password. Works online and offline.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="signin-phone"
                    className="mb-1 block text-xs font-bold text-slate-700"
                  >
                    Phone Number
                  </label>
                  <div className="relative">
                    <Phone className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="signin-phone"
                      type="tel"
                      inputMode="tel"
                      required
                      autoComplete="tel"
                      value={loginPhone}
                      onChange={(e) => setLoginPhone(e.target.value)}
                      placeholder="054 123 4567"
                      className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pr-3.5 pl-10 text-base text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                    />
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Ghana number (MTN, Telecel, or AT).
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="signin-password"
                    className="mb-1 block text-xs font-bold text-slate-700"
                  >
                    Password
                  </label>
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

                <button
                  type="submit"
                  className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#EA3829] px-4 py-2.5 text-base font-extrabold text-white shadow-xs transition-colors hover:bg-[#D52C1E] active:scale-[0.99]"
                >
                  <UserCheck className="h-5 w-5" />
                  <span>Sign In</span>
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
            ) : (
              <form onSubmit={handleSignupSubmit} className="space-y-3">
                <div>
                  <h2 className="font-display text-xl leading-tight font-extrabold text-slate-900">
                    Sign Up
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Create your account to start using Demaadi right away.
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
                    htmlFor="signup-phone"
                    className="mb-1 block text-xs font-bold text-slate-700"
                  >
                    Phone Number
                  </label>
                  <div className="relative">
                    <Phone className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      id="signup-phone"
                      type="tel"
                      inputMode="tel"
                      required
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
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={4}
                      autoComplete="new-password"
                      value={signupPassword}
                      onChange={(e) => setSignupPassword(e.target.value)}
                      placeholder="Create a password"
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

                <button
                  type="submit"
                  className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#C8161D] px-4 py-2.5 text-base font-extrabold text-white shadow-xs transition-colors hover:bg-[#a91218] active:scale-[0.99]"
                >
                  <UserPlus className="h-5 w-5" />
                  <span>Start 30-Day Free Trial</span>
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
          </div>
        </div>
      </main>
    </div>
  );
}
