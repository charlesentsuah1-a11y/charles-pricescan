import {type CSSProperties, type FormEvent, useState} from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Lock,
  LogOut,
  Minus,
  Plus,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import {apiUrl} from '../utils/apiUrl.ts';
import {
  type GhanaMomoNetwork,
  type MomoAccessEvaluation,
  type MomoStoredUser,
  PAYSTACK_LIVE_LINK,
  activateMomoSubscription,
  formatReadableDate,
  normalizeGhanaPhone,
} from '../utils/momoSubscription.ts';
import {
  TEXT_SCALE_STEPS,
  applyGlobalFontFamily,
  applyGlobalTextScale,
  loadSavedFontId,
  loadSavedScaleIndex,
  saveScaleIndex,
} from '../utils/textScale.ts';

interface SubscriptionLockScreenProps {
  user: MomoStoredUser;
  evaluation: MomoAccessEvaluation;
  authToken?: string | null;
  accountIdentifier?: string;
  authPassword?: string;
  isVoluntaryRenew?: boolean;
  onBackToDashboard?: () => void;
  onSubscriptionActivated: (updatedUser: MomoStoredUser, successMessage: string) => void;
  onSignOut: () => void;
}

export function SubscriptionLockScreen({
  user,
  evaluation,
  authToken,
  accountIdentifier,
  authPassword,
  isVoluntaryRenew = false,
  onBackToDashboard,
  onSubscriptionActivated,
  onSignOut,
}: SubscriptionLockScreenProps) {
  const paymentStartedKey = `demaadi_payment_started_${String(user?.phoneNumber || accountIdentifier || 'default').replace(/\W+/g, '_')}`;
  const [paymentStarted, setPaymentStarted] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage?.getItem(paymentStartedKey) === 'true';
    } catch {
      return false;
    }
  });
  const [momoNumber, setMomoNumber] = useState('');
  const [network, setNetwork] = useState<GhanaMomoNetwork>('MTN');
  const [paystackRef, setPaystackRef] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successInfo, setSuccessInfo] = useState<{
    message: string;
    updatedUser: MomoStoredUser;
  } | null>(null);
  const [scaleIndex, setScaleIndex] = useState<number>(() => loadSavedScaleIndex());
  const textScale = TEXT_SCALE_STEPS[scaleIndex] ?? 1;

  const markPaymentStarted = () => {
    setPaymentStarted(true);
    setErrorMsg(null);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage?.setItem(paymentStartedKey, 'true');
      }
    } catch {
      // Ignore storage quota/access errors
    }
  };

  const clearPaymentStarted = () => {
    setPaymentStarted(false);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage?.removeItem(paymentStartedKey);
      }
    } catch {
      // Ignore storage quota/access errors
    }
  };

  const normalizedMomoNumber = normalizeGhanaPhone(momoNumber);
  const isMomoValid = /^0(?:2|3|5)\d{8}$/.test(normalizedMomoNumber);
  const isNetworkValid = network === 'MTN' || network === 'Telecel' || network === 'AT';
  const trimmedRef = paystackRef.trim();
  const isRefValid = trimmedRef.length > 0;
  const isFormValid = isMomoValid && isNetworkValid && isRefValid;

  const updateScaleIndex = (next: number) => {
    const safe = Math.max(0, Math.min(TEXT_SCALE_STEPS.length - 1, next));
    setScaleIndex(safe);
    saveScaleIndex(safe);
    applyGlobalTextScale(TEXT_SCALE_STEPS[safe] ?? 1);
    applyGlobalFontFamily(loadSavedFontId());
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('demaadi:text-scale-changed'));
    }
  };

  const isLocked = evaluation.locked;
  const isSubscriptionExpired = evaluation.mode === 'subscription_expired';

  const handleUnlockSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!isMomoValid) {
      setErrorMsg('Enter a valid 10-digit Ghana MoMo number starting with 02, 03, or 05.');
      return;
    }
    if (!isNetworkValid) {
      setErrorMsg('Select your network: MTN, Telecel, or AT.');
      return;
    }
    if (!isRefValid) {
      setErrorMsg('Please enter your Paystack Reference from SMS or receipt.');
      return;
    }

    setIsSubmitting(true);
    try {
      const headers: Record<string, string> = {'Content-Type': 'application/json'};
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      const res = await fetch(apiUrl('/api/auth/subscription-activate'), {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          identifier: accountIdentifier || user?.phoneNumber || '',
          password: authPassword,
          momoPaidNumber: normalizedMomoNumber,
          momoNetwork: network,
          paystackReference: trimmedRef,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        user?: Partial<MomoStoredUser>;
      } | null;

      if (!res.ok || !data?.ok) {
        const rawMsg = data?.message || '';
        const isRefFailure =
          res.status === 400 ||
          res.status === 402 ||
          res.status === 404 ||
          /reference|verify|paid|found|paystack/i.test(rawMsg);
        setErrorMsg(
          isRefFailure
            ? 'Reference not found, check SMS/receipt'
            : rawMsg || 'Reference not found, check SMS/receipt',
        );
        return;
      }

      const localResult = activateMomoSubscription({
        accountPhoneNumber: user?.phoneNumber || accountIdentifier || normalizedMomoNumber,
        momoPaidNumber: normalizedMomoNumber,
        momoNetwork: network,
        paystackReference: trimmedRef,
        seedUser: {
          ...user,
          ...(data.user || {}),
        },
      });

      const updatedUser: MomoStoredUser = localResult.ok
        ? localResult.user
        : {
            ...user,
            ...(data.user || {}),
            status: 'active',
            momoPaymentNumber: normalizedMomoNumber,
            momoNetwork: network,
            paystackReference: trimmedRef,
          };
      const successMsg =
        data.message ||
        (localResult.ok ? localResult.message : 'Payment received. Your subscription is active.');

      clearPaymentStarted();
      setSuccessInfo({
        message: successMsg,
        updatedUser,
      });
      setPaystackRef('');
    } catch {
      setErrorMsg('Reference not found, check SMS/receipt');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      style={{'--app-text-scale': String(textScale)} as CSSProperties}
      className="min-h-screen-safe flex w-full flex-col overflow-x-clip bg-[#F6F7F9] text-[#0B1220]"
    >
      {/* Demaadi Crimson Header */}
      <header className="sticky top-0 z-20 shrink-0 bg-[#C8161D] px-3 py-2.5 text-white shadow-sm sm:px-6">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {!isLocked && isVoluntaryRenew && onBackToDashboard && !successInfo && (
              <button
                type="button"
                onClick={onBackToDashboard}
                aria-label="Back to Dashboard"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 sm:h-9 sm:w-9"
              >
                <ArrowLeft className="h-4 w-4 sm:h-5 sm:w-5" />
              </button>
            )}
            <img
              src="/demaadi-logo.png"
              alt="Demaadi"
              className="h-8 w-8 shrink-0 rounded-xl object-cover shadow-xs sm:h-9 sm:w-9"
            />
            <div className="min-w-0">
              <h1 className="truncate font-display text-sm font-bold tracking-tight sm:text-lg">
                Demaadi Subscription
              </h1>
              <p className="truncate text-[11px] leading-tight text-white/85">
                {user.fullName} · {user.phoneNumber}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* Text Size Adjuster */}
            <div
              role="group"
              aria-label="Adjust display text size"
              className="flex items-center rounded-full bg-white/15 px-1 py-0.5 sm:px-1.5 sm:py-1"
            >
              <button
                type="button"
                onClick={() => updateScaleIndex(scaleIndex - 1)}
                disabled={scaleIndex === 0}
                aria-label="Decrease text size"
                className="flex h-6 w-6 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:opacity-40"
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="min-w-[36px] text-center font-mono text-[11px] font-bold">
                T {textScale.toFixed(1)}x
              </span>
              <button
                type="button"
                onClick={() => updateScaleIndex(scaleIndex + 1)}
                disabled={scaleIndex === TEXT_SCALE_STEPS.length - 1}
                aria-label="Increase text size"
                className="flex h-6 w-6 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:opacity-40"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>

            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-white/15 px-3 text-xs font-bold text-white transition-colors hover:bg-white/25 sm:h-9"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="app-scaled-surface mx-auto flex w-full max-w-lg flex-1 flex-col justify-center px-3.5 py-5 sm:px-5">
        <div className="w-full rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
          {successInfo ? (
            <div className="space-y-5 text-center">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#EEFAF2] text-[#0F8A4B]">
                <CheckCircle2 className="h-9 w-9" />
              </div>

              <div className="space-y-2">
                <p className="inline-flex items-center gap-1.5 rounded-full bg-[#EEFAF2] px-3 py-1 text-xs font-extrabold tracking-wide text-[#0F8A4B] uppercase">
                  Subscription Active
                </p>
                <h2 className="font-display text-2xl font-extrabold text-[#0B1220]">
                  {successInfo.message}
                </h2>
                <p className="text-sm text-slate-600">
                  Network: <strong className="text-slate-900">{successInfo.updatedUser.momoNetwork}</strong>
                  {' · '}
                  MoMo Number: <strong className="text-slate-900">{successInfo.updatedUser.momoPaymentNumber}</strong>
                  {' · '}
                  Ref: <strong className="font-mono text-slate-900">{successInfo.updatedUser.paystackReference}</strong>
                </p>
              </div>

              <button
                type="button"
                onClick={() =>
                  onSubscriptionActivated(successInfo.updatedUser, successInfo.message)
                }
                className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[#0F8A4B] px-5 py-3 text-base font-extrabold text-white shadow-sm transition-colors hover:bg-[#0B6938]"
              >
                <ShieldCheck className="h-5 w-5" />
                <span>Continue to Dashboard</span>
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Top Status Notice */}
              <div className="text-center">
                <div
                  className={`mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl ${
                    isLocked
                      ? 'bg-[#FFF5F5] text-[#C8161D]'
                      : 'bg-[#EEFAF2] text-[#0F8A4B]'
                  }`}
                >
                  {isLocked ? (
                    <Lock className="h-7 w-7" />
                  ) : (
                    <Smartphone className="h-7 w-7" />
                  )}
                </div>

                {isSubscriptionExpired ? (
                  <h2 className="font-display text-xl leading-snug font-extrabold text-[#C8161D] sm:text-2xl">
                    Your subscription expired on {evaluation.formattedEndDate}. Pay 10 GHS to continue
                  </h2>
                ) : isLocked ? (
                  <h2 className="font-display text-xl leading-snug font-extrabold text-[#C8161D] sm:text-2xl">
                    Your 30 day trial has ended
                  </h2>
                ) : (
                  <h2 className="font-display text-xl leading-snug font-extrabold text-[#0B1220] sm:text-2xl">
                    {user.subscriptionEndDate
                      ? 'Renew Your Demaadi Subscription'
                      : 'Activate Your Demaadi Subscription'}
                  </h2>
                )}

                <p className="mt-2 text-base font-semibold text-slate-700">
                  To continue using Demaadi, pay 10 GHS for 1 month
                </p>

                {!isLocked && user.subscriptionEndDate && (
                  <p className="mt-1 text-xs font-medium text-slate-500">
                    Current subscription ends on{' '}
                    <span className="font-bold text-slate-800">
                      {formatReadableDate(user.subscriptionEndDate)}
                    </span>
                    . Renewing adds 30 days from today.
                  </p>
                )}
              </div>

              {/* Payment Method Pill — Mobile Money Only (MTN, Telecel, AT) */}
              <div className="flex items-center justify-center gap-2 rounded-2xl border border-amber-300 bg-[#FFF9E6] px-4 py-2.5 text-center text-xs font-extrabold text-[#78350F] sm:text-sm">
                <Smartphone className="h-4 w-4 shrink-0 text-[#B45309]" />
                <span>Mobile Money · MTN MoMo, Telecel Cash &amp; AT Money · 10 GHS / Month</span>
              </div>

              {/* Step 1: Big Green Paystack MoMo Link */}
              <div className="space-y-2 rounded-2xl border border-emerald-200 bg-[#ECFDF5]/60 p-4 text-center">
                <a
                  href={PAYSTACK_LIVE_LINK}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={markPaymentStarted}
                  className="inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-[#0F8A4B] px-4 py-3.5 text-sm font-extrabold text-white shadow-sm transition-colors hover:bg-[#0B6938] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F8A4B] sm:text-base"
                >
                  <span>Pay 10 GHS with MoMo - MTN, Telecel, AT</span>
                  <ExternalLink className="h-5 w-5 shrink-0" />
                </a>
                <p className="text-sm font-bold text-[#065F46]">
                  After paying, come back here. On Paystack, choose your network: MTN, Telecel, or AT
                </p>
              </div>

              {/* Step 2 / Step 3: Show verification form ONLY after paymentStarted or link tap */}
              {!paymentStarted ? (
                <div className="text-center">
                  <button
                    type="button"
                    onClick={markPaymentStarted}
                    className="text-sm font-bold text-[#0F8A4B] underline underline-offset-4 transition-colors hover:text-[#0B6938]"
                  >
                    I have already paid - Enter Paystack token
                  </button>
                </div>
              ) : (
                <form
                  onSubmit={(e) => void handleUnlockSubmit(e)}
                  className="space-y-3.5 border-t border-slate-200 pt-4"
                >
                  {errorMsg && (
                    <div
                      role="alert"
                      className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-semibold text-[#C8161D]"
                    >
                      {errorMsg}
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="momo-paid-number"
                      className="mb-1 block text-sm font-bold text-slate-800"
                    >
                      MoMo Number used to pay
                    </label>
                    <input
                      id="momo-paid-number"
                      type="tel"
                      inputMode="tel"
                      required
                      value={momoNumber}
                      onChange={(e) => setMomoNumber(e.target.value)}
                      placeholder="0541234567 or 0201234567"
                      className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base font-medium text-slate-900 focus:border-[#0F8A4B] focus:bg-white focus:outline-none"
                    />
                    <p
                      className={`mt-1 text-xs ${
                        momoNumber.length > 0 && !isMomoValid
                          ? 'font-semibold text-[#C8161D]'
                          : 'text-slate-500'
                      }`}
                    >
                      Enter a 10-digit Ghana MoMo number starting with 02, 03, or 05.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="momo-network"
                      className="mb-1 block text-sm font-bold text-slate-800"
                    >
                      Network used - MTN, Telecel, or AT
                    </label>
                    <select
                      id="momo-network"
                      required
                      value={network}
                      onChange={(e) => setNetwork(e.target.value as GhanaMomoNetwork)}
                      className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-base font-semibold text-slate-900 focus:border-[#0F8A4B] focus:bg-white focus:outline-none"
                    >
                      <option value="MTN">MTN</option>
                      <option value="Telecel">Telecel</option>
                      <option value="AT">AT</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="paystack-reference"
                      className="mb-1 block text-sm font-bold text-slate-800"
                    >
                      Paystack Reference
                    </label>
                    <input
                      id="paystack-reference"
                      type="text"
                      required
                      value={paystackRef}
                      onChange={(e) => setPaystackRef(e.target.value)}
                      placeholder="e.g. T849201948 or PSK_REF"
                      className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 font-mono text-base font-semibold text-slate-900 focus:border-[#0F8A4B] focus:bg-white focus:outline-none"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isSubmitting || !isFormValid}
                    className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[#C8161D] px-5 py-3 text-base font-extrabold text-white shadow-xs transition-colors hover:bg-[#a91218] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C8161D] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ShieldCheck className="h-5 w-5" />
                    <span>{isSubmitting ? 'Unlocking...' : 'I Have Paid, Unlock My Account'}</span>
                  </button>
                </form>
              )}

              {!isLocked && isVoluntaryRenew && onBackToDashboard && (
                <button
                  type="button"
                  onClick={onBackToDashboard}
                  className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-slate-50 px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-100"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>Return to Dashboard</span>
                </button>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
