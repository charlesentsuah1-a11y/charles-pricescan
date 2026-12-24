import {type FormEvent, useCallback, useEffect, useState} from 'react';
import {
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  DatabaseZap,
  Eye,
  EyeOff,
  HardDriveDownload,
  KeyRound,
  LogOut,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  User as UserIcon,
  WifiOff,
} from 'lucide-react';
import {PWAInstallButton} from './PWAInstallButton.tsx';
import type {ConnectionIssue} from '../hooks/useOnlineStatus.ts';
import {CURRENT_APP_VERSION, compareSemver} from '../constants/appRelease.ts';
import {getScopedShopReportsData} from '../db/catalogDb.ts';
import {apiUrl} from '../utils/apiUrl.ts';
import {
  changeMomoPassword,
  formatReadableDate,
  momoUserToAuthUser,
  updateMomoProfile,
} from '../utils/momoSubscription.ts';
import {
  APP_FONT_OPTIONS,
  type AppFontId,
  DEFAULT_APP_FONT_ID,
  DEFAULT_TEXT_SCALE_INDEX,
  TEXT_SCALE_STEPS,
  getAppFontOption,
} from '../utils/textScale.ts';
import {APP_THEMES, type AppThemeId, DEFAULT_APP_THEME_ID} from '../utils/appTheme.ts';
import type {
  AppVersionManifest,
  AuthMessageResponse,
  AuthSessionResponse,
  AuthUser,
  DatabaseStats,
  ShopReportsResponse,
} from '../types/catalog.ts';

interface ProfileViewProps {
  user: AuthUser;
  authToken: string | null;
  isOnline: boolean;
  connectionIssue?: ConnectionIssue;
  isOfflineSession?: boolean;
  envAdminOverride: boolean;
  defaultAdminUsername?: string;
  dbStats: DatabaseStats | null;
  latestVersionManifest?: AppVersionManifest | null;
  scaleIndex: number;
  onScaleIndexChange: (nextIndex: number) => void;
  fontId?: AppFontId;
  onFontIdChange?: (nextFontId: AppFontId) => void;
  themeId?: AppThemeId;
  onThemeChange?: (next: AppThemeId) => void;
  onUserUpdated: (user: AuthUser, nextToken?: string, updatedPassword?: string) => void;
  onSelectCode?: (code: string) => void;
  onOpenSubscription?: () => void;
  onUpgradeApp?: () => void;
  onLogout: () => void;
}

type ProfileTab = 'account' | 'activity' | 'security';

export function ProfileView({
  user,
  authToken,
  isOnline,
  connectionIssue,
  isOfflineSession = false,
  envAdminOverride,
  defaultAdminUsername,
  dbStats,
  latestVersionManifest,
  scaleIndex,
  onScaleIndexChange,
  fontId = DEFAULT_APP_FONT_ID,
  onFontIdChange,
  themeId = DEFAULT_APP_THEME_ID,
  onThemeChange,
  onUserUpdated,
  onSelectCode,
  onOpenSubscription,
  onUpgradeApp,
  onLogout,
}: ProfileViewProps) {
  const [activeTab, setActiveTab] = useState<ProfileTab>('account');

  const [fullName, setFullName] = useState(user.fullName);
  const [email, setEmail] = useState(user.email || '');
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordMsg, setPasswordMsg] = useState<string | null>(null);
  const [passwordErr, setPasswordErr] = useState<string | null>(null);

  const [shopReport, setShopReport] = useState<ShopReportsResponse | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [activityPage, setActivityPage] = useState(0);

  const loadShopReport = useCallback(async () => {
    setReportLoading(true);
    try {
      const report = await getScopedShopReportsData(user, isOnline);
      setShopReport(report);
    } finally {
      setReportLoading(false);
    }
  }, [user, isOnline]);

  useEffect(() => {
    void loadShopReport();
  }, [loadShopReport]);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    setProfileErr(null);

    if (!authToken || !isOnline) {
      const updatedLocal = user.phoneNumber
        ? updateMomoProfile(user.phoneNumber, {fullName: fullName.trim()})
        : null;
      const nextAuthUser: AuthUser = updatedLocal
        ? momoUserToAuthUser(updatedLocal)
        : {
            ...user,
            fullName: fullName.trim() || user.fullName,
            email: email.trim() || user.email,
            updatedAt: new Date().toISOString(),
          };
      onUserUpdated(nextAuthUser);
      setProfileMsg('Profile details saved on this device.');
      return;
    }

    setProfileSaving(true);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      };
      const res = await fetch(apiUrl('/api/auth/profile'), {
        method: 'PATCH',
        credentials: 'include',
        headers,
        body: JSON.stringify({fullName: fullName.trim(), email: email.trim()}),
      });
      const raw = await res.text().catch(() => '');
      let data: {user?: AuthUser; message?: string} = {};
      try {
        if (raw.trim()) data = JSON.parse(raw) as {user?: AuthUser; message?: string};
      } catch {
        setProfileErr(`Server returned HTTP ${res.status} updating profile.`);
        return;
      }
      if (!res.ok || !data.user) {
        setProfileErr(data.message || 'Could not update profile.');
        return;
      }
      onUserUpdated(data.user);
      setProfileMsg('Profile details saved.');
    } catch {
      setProfileErr('Unable to reach server while offline.');
    } finally {
      setProfileSaving(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPasswordMsg(null);
    setPasswordErr(null);

    const minLen = authToken ? 8 : 4;
    if (newPassword.length < minLen) {
      setPasswordErr(`New password must be at least ${minLen} characters.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordErr('New passwords do not match.');
      return;
    }

    if (!authToken) {
      if (user.phoneNumber) {
        const res = changeMomoPassword(user.phoneNumber, currentPassword, newPassword);
        if (!res.ok) {
          setPasswordErr(res.message);
          return;
        }
        onUserUpdated(momoUserToAuthUser(res.user), undefined, newPassword);
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setPasswordMsg('Password updated cleanly on this device.');
        return;
      }
      onUserUpdated(user, undefined, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordMsg('Offline device password updated.');
      return;
    }

    setPasswordSaving(true);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      };
      const res = await fetch(apiUrl('/api/auth/change-password'), {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({currentPassword, newPassword}),
      });
      const raw = await res.text().catch(() => '');
      let data: Partial<AuthSessionResponse & AuthMessageResponse> = {};
      try {
        if (raw.trim()) data = JSON.parse(raw) as Partial<AuthSessionResponse & AuthMessageResponse>;
      } catch {
        setPasswordErr(`Server returned HTTP ${res.status} updating password.`);
        return;
      }
      if (!res.ok || !data.token || !data.user) {
        setPasswordErr(data.message || 'Could not change password.');
        return;
      }
      onUserUpdated(data.user, data.token, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordMsg('Password updated cleanly.');
    } catch {
      setPasswordErr('Unable to reach server while offline.');
    } finally {
      setPasswordSaving(false);
    }
  };

  const envAdminSlug = (defaultAdminUsername || 'Admin').trim().toLowerCase();
  const isEnvManagedAdmin =
    envAdminOverride &&
    user.role === 'admin' &&
    (user.username === envAdminSlug || user.email === envAdminSlug);

  const ownBranch = shopReport?.userBranch || user.storeBranch || 'Head Office / Unassigned';
  const myShop =
    shopReport?.shops.find((s) => s.storeBranch.toLowerCase() === ownBranch.toLowerCase()) ||
    shopReport?.shops[0];

  const recentLookups = myShop?.recentLookups ?? [];
  const activityPageSize = 5;
  const activityPageCount = Math.max(1, Math.ceil(recentLookups.length / activityPageSize));
  const safeActivityPage = Math.min(activityPage, activityPageCount - 1);
  const pagedLookups = recentLookups.slice(
    safeActivityPage * activityPageSize,
    (safeActivityPage + 1) * activityPageSize,
  );

  return (
    <div className="flex flex-col gap-2.5 sm:gap-3">
      {/* Compact Header & Segmented Tabs */}
      <section className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 sm:px-5 sm:py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EAF5FF] text-[#0B63B8]">
            {user.role === 'admin' ? (
              <ShieldCheck className="h-5 w-5" />
            ) : (
              <UserIcon className="h-5 w-5" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="truncate font-display text-sm font-bold text-slate-900 sm:text-base">
              {user.fullName || user.username}
            </h2>
            <p className="truncate text-xs text-slate-500">
              <span className="font-mono font-semibold text-slate-700">
                {user.username ? `@${user.username}` : user.phoneNumber}
              </span>
              {' · '}
              <span>
                {user.role === 'admin'
                  ? 'Administrator'
                  : user.subscriptionStatus === 'active'
                    ? `Subscribed${user.momoNetwork ? ` · ${user.momoNetwork}` : ''}`
                    : user.subscriptionStatus === 'trial'
                      ? '30-Day Free Trial'
                      : 'Approved Staff'}
              </span>
              {user.storeBranch ? ` · ${user.storeBranch}` : ''}
              {isOfflineSession || !isOnline ? ' · Offline Mode' : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
            {(
              [
                {id: 'account', label: 'Summary'},
                {id: 'activity', label: 'Lookups'},
                {id: 'security', label: 'Edit / Pass'},
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors ${
                  activeTab === tab.id
                    ? 'bg-white text-[#0B1220] shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="hidden min-h-9 items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100 whitespace-nowrap sm:inline-flex"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </section>

      {(isOfflineSession || !isOnline || (connectionIssue && connectionIssue !== 'none')) && (() => {
        const resolvedIssue: ConnectionIssue =
          connectionIssue && connectionIssue !== 'none'
            ? connectionIssue
            : !isOnline
              ? 'internet'
              : 'none';
        const isDbLoss = resolvedIssue === 'database';
        const StatusIcon = isDbLoss ? DatabaseZap : WifiOff;
        return (
          <section
            role="status"
            aria-label={isDbLoss ? 'Source database connection lost' : 'Internet connection lost'}
            className={`flex items-center gap-2 rounded-2xl border px-3.5 py-2 text-xs font-bold sm:px-5 ${
              isDbLoss
                ? 'border-rose-300 bg-rose-50 text-rose-800'
                : 'border-amber-300 bg-amber-50 text-amber-950'
            }`}
          >
            <StatusIcon
              className={`h-4 w-4 shrink-0 ${isDbLoss ? 'text-rose-700' : 'text-[#B45309]'}`}
              aria-hidden="true"
            />
            <span>{isDbLoss ? 'DB' : 'Net'}</span>
          </section>
        );
      })()}

      {activeTab === 'account' && (
        <section className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-5">
          {/* Shop Metrics */}
          <div className="rounded-xl border border-[#8FCBFF] bg-[#EAF5FF]/60 p-3 sm:p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-extrabold text-[#0B4A8A] uppercase">
                <Building2 className="h-3.5 w-3.5" />
                <span>{myShop?.storeBranch || ownBranch}</span>
              </span>
              <button
                type="button"
                disabled={reportLoading}
                onClick={() => void loadShopReport()}
                className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-sky-200 bg-white px-2.5 py-1 text-xs font-bold text-[#0B63B8] hover:bg-sky-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${reportLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <p className="text-xs font-medium text-slate-600">Lookups</p>
                <p className="font-mono text-base font-bold text-slate-900">
                  {(myShop?.totalLookups ?? 0).toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-600">App Uses</p>
                <p className="font-mono text-base font-bold text-slate-900">
                  {(myShop?.totalUses ?? user.useCount ?? 0).toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-600">Barcodes</p>
                <p className="font-mono text-base font-bold text-slate-900">
                  {(myShop?.totalBarcodesLinked ?? 0).toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-600">Sign-Ins</p>
                <p className="font-mono text-base font-bold text-slate-900">
                  {(myShop?.totalSignIns ?? user.signInCount ?? 0).toLocaleString()}
                </p>
              </div>
            </div>
          </div>

          {/* Company Totals */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-3.5">
            <p className="text-xs font-extrabold text-slate-500 uppercase">
              Company-Wide Summary
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <p className="text-xs font-medium text-slate-500">Uses</p>
                <p className="font-mono text-sm font-bold text-[#C8161D]">
                  {(shopReport?.companyUsage.totalUses ?? dbStats?.appUses ?? 0).toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Lookups</p>
                <p className="font-mono text-sm font-bold text-slate-900">
                  {(
                    shopReport?.companyTotalLookups ??
                    shopReport?.companyUsage.totalLookups ??
                    dbStats?.totalLookups ??
                    0
                  ).toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Shops</p>
                <p className="font-mono text-sm font-bold text-slate-900">
                  {(shopReport?.companyTotalBranchesActive ?? 1).toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Items</p>
                <p className="font-mono text-sm font-bold text-slate-900">
                  {(dbStats?.totalItems ?? 0).toLocaleString()}
                </p>
              </div>
            </div>
          </div>

          {/* Display Font Type & Size Settings */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-extrabold text-slate-500 uppercase">Display Settings</p>
                <p className="mt-0.5 text-xs font-bold text-slate-900">
                  Font Size ({(TEXT_SCALE_STEPS[scaleIndex] ?? 1).toFixed(1)}x)
                </p>
                <p className="text-xs text-slate-500">
                  Adapts automatically to your device font size
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onScaleIndexChange(Math.max(0, scaleIndex - 1))}
                  disabled={scaleIndex === 0}
                  aria-label="Decrease display text size"
                  className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <select
                  aria-label="Display text size multiplier starting from 0.5x"
                  value={scaleIndex}
                  onChange={(e) => onScaleIndexChange(Number(e.target.value))}
                  className="min-h-9 rounded-xl border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                >
                  {TEXT_SCALE_STEPS.map((step, idx) => (
                    <option key={step} value={idx}>
                      {`${step.toFixed(1)}x`}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    onScaleIndexChange(Math.min(TEXT_SCALE_STEPS.length - 1, scaleIndex + 1))
                  }
                  disabled={scaleIndex === TEXT_SCALE_STEPS.length - 1}
                  aria-label="Increase display text size"
                  className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <Plus className="h-4 w-4" />
                </button>
                {scaleIndex !== DEFAULT_TEXT_SCALE_INDEX && (
                  <button
                    type="button"
                    onClick={() => onScaleIndexChange(DEFAULT_TEXT_SCALE_INDEX)}
                    className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Default</span>
                  </button>
                )}
              </div>
            </div>

            {onFontIdChange && (
              <div className="border-t border-slate-200 pt-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-slate-900">Font Type</p>
                    <p className="text-xs text-slate-500">
                      Applies uniformly across the entire app
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      aria-label="Select application font type"
                      value={fontId}
                      onChange={(e) => onFontIdChange(e.target.value as AppFontId)}
                      style={{fontFamily: getAppFontOption(fontId).family}}
                      className="min-h-9 rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                    >
                      {APP_FONT_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id} style={{fontFamily: opt.family}}>
                          {`${opt.label} (${opt.category})`}
                        </option>
                      ))}
                    </select>
                    {fontId !== DEFAULT_APP_FONT_ID && (
                      <button
                        type="button"
                        onClick={() => onFontIdChange(DEFAULT_APP_FONT_ID)}
                        className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Default</span>
                      </button>
                    )}
                  </div>
                </div>
                <p
                  style={{fontFamily: getAppFontOption(fontId).family}}
                  className="mt-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700"
                >
                  Preview: Melcom PriceScan — GHS 45.00 · SKU 104521
                </p>
              </div>
            )}
          </div>

          {/* App Color Theme Settings */}
          {onThemeChange && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-extrabold text-slate-500 uppercase">Color Theme (9 Palettes)</p>
                  <p className="mt-0.5 text-xs font-medium text-slate-600">
                    Colors every area of Demaadi — header, cards, scanner, reports, and guide
                  </p>
                </div>
                {themeId !== DEFAULT_APP_THEME_ID && (
                  <button
                    type="button"
                    onClick={() => onThemeChange(DEFAULT_APP_THEME_ID)}
                    className="inline-flex min-h-8 items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Default</span>
                  </button>
                )}
              </div>
              <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {APP_THEMES.map((theme) => {
                  const isSelected = theme.id === themeId;
                  return (
                    <button
                      key={theme.id}
                      type="button"
                      onClick={() => onThemeChange(theme.id)}
                      aria-pressed={isSelected}
                      className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors ${
                        isSelected
                          ? 'border-[var(--theme-ink)] bg-[var(--theme-surface)] ring-1 ring-[var(--theme-ink)]/25'
                          : 'border-[var(--theme-border)] bg-[var(--theme-surface)] hover:border-[var(--theme-accent)]'
                      }`}
                    >
                      <span className="flex shrink-0 overflow-hidden rounded-lg border border-black/15">
                        {theme.swatches.map((hex) => (
                          <span key={hex} className="h-7 w-2.5" style={{backgroundColor: hex}} />
                        ))}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-extrabold text-[var(--theme-ink)]">
                          {theme.name}
                        </span>
                        <span className="block truncate text-[11px] font-medium text-[var(--theme-ink-muted)]">
                          {theme.tagline}
                        </span>
                      </span>
                      {isSelected && (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--theme-ink)]" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Subscription / Trial Access Plan */}
          {user.subscriptionStatus === 'trial' ? (
            <div className="flex flex-nowrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-[#FFF9E6] px-3 py-2 text-[#78350F]">
              <span className="inline-flex h-8 min-w-0 items-center truncate text-xs font-extrabold sm:text-sm">
                {typeof user.trialDaysRemaining === 'number'
                  ? `Trial: ${user.trialDaysRemaining} ${
                      user.trialDaysRemaining === 1 ? 'day' : 'days'
                    } left`
                  : 'Trial active'}
              </span>
              {onOpenSubscription && (
                <button
                  type="button"
                  onClick={onOpenSubscription}
                  className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg bg-[#0F8A4B] px-3 text-xs font-extrabold text-white transition-colors hover:bg-[#0B6938] whitespace-nowrap"
                >
                  Subscribe Now (10 GHS)
                </button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
              <div>
                <p className="text-xs font-extrabold text-slate-500 uppercase">
                  Subscription Plan
                </p>
                <p className="mt-0.5 text-xs font-bold text-slate-900">
                  {user.subscriptionStatus === 'active' && user.subscriptionEndDate
                    ? `Subscribed until ${formatReadableDate(user.subscriptionEndDate)}`
                    : user.subscriptionStatus === 'expired'
                      ? 'Subscription Payment Required'
                      : 'Active Account'}
                </p>
              </div>
              {onOpenSubscription && (
                <button
                  type="button"
                  onClick={onOpenSubscription}
                  className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg bg-[#0F8A4B] px-3 text-xs font-bold text-white hover:bg-[#0B6938] whitespace-nowrap"
                >
                  {user.subscriptionStatus === 'active'
                    ? 'Renew Subscription'
                    : 'Subscribe Now (10 GHS)'}
                </button>
              )}
            </div>
          )}

          {/* Application Installed & Latest Version */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-extrabold text-slate-500 uppercase">
                Application Version
              </p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-700">
                <span>
                  Installed:{' '}
                  <strong className="font-mono font-bold text-slate-900">
                    v{CURRENT_APP_VERSION}
                  </strong>
                </span>
                <span>
                  Latest:{' '}
                  <strong className="font-mono font-bold text-slate-900">
                    v{latestVersionManifest?.version || CURRENT_APP_VERSION}
                  </strong>
                </span>
              </div>
            </div>
            {latestVersionManifest?.version &&
              compareSemver(latestVersionManifest.version, CURRENT_APP_VERSION) > 0 &&
              onUpgradeApp && (
                <button
                  type="button"
                  onClick={onUpgradeApp}
                  className="inline-flex min-h-8 items-center rounded-lg bg-[#0B63B8] px-3 py-1 text-xs font-bold text-white hover:bg-[#09529a]"
                >
                  Upgrade to v{latestVersionManifest.version}
                </button>
              )}
          </div>

          {/* Local App Storage + Mobile Sign Out */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <HardDriveDownload className="h-4 w-4 shrink-0 text-[#0B63B8]" />
              <p className="truncate text-xs text-slate-600">
                {dbStats
                  ? `${(dbStats.totalItems ?? 0).toLocaleString()} items · ${(dbStats.barcodesCount ?? 0).toLocaleString()} barcodes offline`
                  : 'Offline storage ready'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <PWAInstallButton compact />
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100 whitespace-nowrap sm:hidden"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {activeTab === 'activity' && (
        <section className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-5">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 pb-2">
            <div>
              <h3 className="font-display text-sm font-bold text-slate-900 sm:text-base">
                Recent Lookups in {myShop?.storeBranch || ownBranch}
              </h3>
              <p className="text-xs text-slate-500">
                {recentLookups.length} recent shop price checks
              </p>
            </div>
            <button
              type="button"
              disabled={reportLoading}
              onClick={() => void loadShopReport()}
              className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${reportLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          <div>
            {recentLookups.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-500">
                No recent shop lookups recorded yet.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {pagedLookups.map((entry) => {
                  const lookupCode = entry.barcode || entry.itemCode;
                  return (
                    <li
                      key={entry.id}
                      className="flex items-center justify-between gap-2 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-slate-900">{entry.itemName}</p>
                        <p className="truncate text-xs text-slate-500">
                          <span className="font-mono font-semibold text-slate-700">
                            {entry.itemCode}
                          </span>
                          {entry.barcode && entry.barcode !== entry.itemCode
                            ? ` · ${entry.barcode}`
                            : ''}
                          {` · @${entry.username}`}
                          {entry.shopQty ? ` · Qty ${entry.shopQty}` : ''}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {entry.sellingPrice && (
                          <span className="font-mono text-xs font-bold text-[#C8161D]">
                            {entry.sellingPrice}
                          </span>
                        )}
                        {onSelectCode && lookupCode && (
                          <button
                            type="button"
                            onClick={() => onSelectCode(lookupCode)}
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                          >
                            View
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {recentLookups.length > activityPageSize && (
            <div className="flex shrink-0 items-center justify-between border-t border-slate-100 pt-2 text-xs text-slate-600">
              <span>
                Page {safeActivityPage + 1} of {activityPageCount}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safeActivityPage === 0}
                  onClick={() => setActivityPage((p) => Math.max(0, p - 1))}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  disabled={safeActivityPage >= activityPageCount - 1}
                  onClick={() => setActivityPage((p) => Math.min(activityPageCount - 1, p + 1))}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {activeTab === 'security' && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-4">
          {/* Edit Profile Info */}
          <section className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-5">
            <div>
              <h3 className="font-display text-sm font-bold text-slate-900 sm:text-base">
                Profile Details
              </h3>
              <p className="text-xs text-slate-500">
                Update name &amp; recovery email
              </p>

              {profileErr && (
                <p className="mt-2 rounded-xl border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700">
                  {profileErr}
                </p>
              )}
              {profileMsg && (
                <p className="mt-2 flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{profileMsg}</span>
                </p>
              )}
            </div>

            <form onSubmit={handleSaveProfile} className="mt-2 space-y-2 sm:space-y-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-1">
                <div>
                  <label className="mb-0.5 block text-xs font-bold text-slate-700">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="min-h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                  />
                </div>

                <div>
                  <label className="mb-0.5 block text-xs font-bold text-slate-700">
                    Recovery Email
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@company.com"
                    className="min-h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={profileSaving}
                className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#040D1E] px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 sm:w-auto"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{profileSaving ? 'Saving...' : 'Save Profile'}</span>
              </button>
            </form>
          </section>

          {/* Change Password */}
          <section className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-5">
            <div>
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-[#C8161D]" />
                <h3 className="font-display text-sm font-bold text-slate-900 sm:text-base">
                  Change Password
                </h3>
              </div>
              <p className="text-xs text-slate-500">
                Update sign-in password while online
              </p>

              {passwordErr && (
                <p className="mt-2 rounded-xl border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700">
                  {passwordErr}
                </p>
              )}
              {passwordMsg && (
                <p className="mt-2 flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{passwordMsg}</span>
                </p>
              )}
            </div>

            {isEnvManagedAdmin ? (
              <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                This administrator password is managed via server configuration.
              </p>
            ) : (
              <form onSubmit={handleChangePassword} className="mt-2 space-y-2">
                <div>
                  <label className="mb-0.5 block text-xs font-bold text-slate-700">
                    Current Password
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type={showPasswords ? 'text' : 'password'}
                      required
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Current password"
                      className="min-h-10 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPasswords((prev) => !prev)}
                      aria-label={showPasswords ? 'Hide passwords' : 'Show passwords'}
                      title={showPasswords ? 'Hide passwords' : 'Show passwords'}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-200/70"
                    >
                      {showPasswords ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label className="mb-0.5 block text-xs font-bold text-slate-700">
                      New ({authToken ? 'min 8' : 'min 4'})
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type={showPasswords ? 'text' : 'password'}
                        required
                        minLength={authToken ? 8 : 4}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="New password"
                        className="min-h-10 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPasswords((prev) => !prev)}
                        aria-label={showPasswords ? 'Hide new password' : 'Show new password'}
                        title={showPasswords ? 'Hide passwords' : 'Show passwords'}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-200/70"
                      >
                        {showPasswords ? (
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
                        type={showPasswords ? 'text' : 'password'}
                        required
                        minLength={authToken ? 8 : 4}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Confirm"
                        className="min-h-10 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none sm:text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPasswords((prev) => !prev)}
                        aria-label={showPasswords ? 'Hide confirm password' : 'Show confirm password'}
                        title={showPasswords ? 'Hide passwords' : 'Show passwords'}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-200/70"
                      >
                        {showPasswords ? (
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
                  disabled={passwordSaving}
                  className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#C8161D] px-4 py-2 text-xs font-bold text-white hover:bg-[#a91218] disabled:opacity-50 sm:w-auto"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{passwordSaving ? 'Updating...' : 'Update Password'}</span>
                </button>
              </form>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
