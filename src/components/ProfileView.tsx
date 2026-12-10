import {type FormEvent, useCallback, useEffect, useState} from 'react';
import {
  Building2,
  CheckCircle2,
  HardDriveDownload,
  KeyRound,
  LogOut,
  RefreshCw,
  Save,
  ShieldCheck,
  User as UserIcon,
} from 'lucide-react';
import {PWAInstallButton} from './PWAInstallButton.tsx';
import {getScopedShopReportsData} from '../db/catalogDb.ts';
import {apiUrl} from '../utils/apiUrl.ts';
import type {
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
  isOfflineSession?: boolean;
  envAdminOverride: boolean;
  defaultAdminUsername?: string;
  dbStats: DatabaseStats | null;
  onUserUpdated: (user: AuthUser, nextToken?: string, updatedPassword?: string) => void;
  onSelectCode?: (code: string) => void;
  onLogout: () => void;
}

export function ProfileView({
  user,
  authToken,
  isOnline,
  isOfflineSession = false,
  envAdminOverride,
  defaultAdminUsername,
  dbStats,
  onUserUpdated,
  onSelectCode,
  onLogout,
}: ProfileViewProps) {
  const [fullName, setFullName] = useState(user.fullName);
  const [email, setEmail] = useState(user.email || '');
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordMsg, setPasswordMsg] = useState<string | null>(null);
  const [passwordErr, setPasswordErr] = useState<string | null>(null);

  const [shopReport, setShopReport] = useState<ShopReportsResponse | null>(null);
  const [reportLoading, setReportLoading] = useState(false);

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
    if (!authToken) {
      setProfileErr('Connect online to save profile changes.');
      return;
    }

    setProfileSaving(true);

    try {
      const res = await fetch(apiUrl('/api/auth/profile'), {
        method: 'PATCH',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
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

    if (!authToken) {
      setPasswordErr('Connect online to change your password.');
      return;
    }

    if (newPassword.length < 8) {
      setPasswordErr('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordErr('New passwords do not match.');
      return;
    }

    setPasswordSaving(true);
    try {
      const res = await fetch(apiUrl('/api/auth/change-password'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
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
      setPasswordMsg('Password updated cleanly for both online & offline sign-in.');
    } catch {
      setPasswordErr('Unable to reach server while offline.');
    } finally {
      setPasswordSaving(false);
    }
  };

  const envAdminSlug = (defaultAdminUsername || 'Admin').trim().toLowerCase();
  const isEnvManagedAdmin =
    envAdminOverride && user.role === 'admin' && user.username === envAdminSlug;

  return (
    <div className="space-y-4 pb-6">
      {/* Account Overview */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#EAF5FF] text-[#0B63B8]">
              {user.role === 'admin' ? (
                <ShieldCheck className="h-6 w-6" />
              ) : (
                <UserIcon className="h-6 w-6" />
              )}
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">
                {user.fullName || user.username}
              </h2>
              <p className="text-xs text-slate-500">
                <span className="font-mono font-semibold text-slate-700">@{user.username}</span>
                {' · '}
                <span>{user.role === 'admin' ? 'Administrator' : 'Approved User'}</span>
                {user.storeBranch ? ` · ${user.storeBranch}` : ''}
                {isOfflineSession ? ' · Offline Remembered Session' : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-1.5 text-xs font-bold text-red-700 transition-colors hover:bg-red-100 whitespace-nowrap shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign Out</span>
          </button>
        </div>

        {/* Local App Storage + Shared Sync Card */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <HardDriveDownload className="mt-0.5 h-4 w-4 shrink-0 text-[#0B63B8]" />
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900">
                Local App Storage &amp; Shared Database Sync
              </p>
              <p className="mt-0.5 text-xs text-slate-600">
                {dbStats
                  ? `${dbStats.totalItems.toLocaleString()} items & ${dbStats.barcodesCount.toLocaleString()} barcodes stored locally for offline scanning; syncs with the shared database when online.`
                  : 'Install locally for offline scanning with automatic shared catalog sync.'}
              </p>
            </div>
          </div>
          <PWAInstallButton />
        </div>
      </section>

      {/* Shop & Company Report (Isolated to User's Shop + Company Totals) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 font-display text-base font-bold text-slate-900">
              <Building2 className="h-4 w-4 text-[#0B63B8]" />
              <span>Shop &amp; Company Report</span>
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Scoped strictly to{' '}
              <span className="font-semibold text-slate-700">
                {shopReport?.userBranch || user.storeBranch || 'Your Assigned Shop'}
              </span>{' '}
              and company-wide totals
            </p>
          </div>
          <button
            type="button"
            disabled={reportLoading}
            onClick={() => void loadShopReport()}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${reportLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {(() => {
          const ownBranch = shopReport?.userBranch || user.storeBranch || 'Head Office / Unassigned';
          const myShop =
            shopReport?.shops.find(
              (s) => s.storeBranch.toLowerCase() === ownBranch.toLowerCase(),
            ) || shopReport?.shops[0];

          return (
            <div className="mt-4 space-y-3">
              {/* Own Shop Metrics */}
              <div className="rounded-xl border border-[#8FCBFF] bg-[#EAF5FF]/60 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-[#0B4A8A] uppercase">
                    Your Shop: {myShop?.storeBranch || ownBranch}
                  </span>
                  {myShop && (
                    <span className="text-[11px] font-semibold text-[#0B63B8]">
                      {myShop.approvedUserCount} active staff
                    </span>
                  )}
                </div>
                <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div>
                    <p className="text-[11px] font-medium text-slate-600">Shop Lookups</p>
                    <p className="font-mono text-base font-bold text-slate-900">
                      {(myShop?.totalLookups ?? 0).toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-slate-600">App Uses</p>
                    <p className="font-mono text-base font-bold text-slate-900">
                      {(myShop?.totalUses ?? user.useCount ?? 0).toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-slate-600">Barcodes Linked</p>
                    <p className="font-mono text-base font-bold text-slate-900">
                      {(myShop?.totalBarcodesLinked ?? 0).toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-slate-600">Sign-Ins</p>
                    <p className="font-mono text-base font-bold text-slate-900">
                      {(myShop?.totalSignIns ?? user.signInCount ?? 0).toLocaleString()}
                    </p>
                  </div>
                </div>
              </div>

              {/* Company-Wide Totals */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <p className="text-[11px] font-extrabold text-slate-500 uppercase">
                  Company-Wide Summary
                </p>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div>
                    <p className="text-[11px] font-medium text-slate-500">Company Uses</p>
                    <p className="font-mono text-sm font-bold text-[#C8161D]">
                      {(shopReport?.companyUsage.totalUses ?? dbStats?.appUses ?? 0).toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-slate-500">Company Lookups</p>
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
                    <p className="text-[11px] font-medium text-slate-500">Active Shops</p>
                    <p className="font-mono text-sm font-bold text-slate-900">
                      {(shopReport?.companyTotalBranchesActive ?? 1).toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-slate-500">Catalog Items</p>
                    <p className="font-mono text-sm font-bold text-slate-900">
                      {(dbStats?.totalItems ?? 0).toLocaleString()}
                    </p>
                  </div>
                </div>
              </div>

              {/* Recent Lookups Entered at User's Shop */}
              {myShop && myShop.recentLookups.length > 0 && (
                <div>
                  <p className="mb-1.5 text-xs font-bold text-slate-700">
                    Recent Lookups in {myShop.storeBranch} ({myShop.recentLookups.length})
                  </p>
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                    {myShop.recentLookups.slice(0, 12).map((entry) => {
                      const lookupCode = entry.barcode || entry.itemCode;
                      return (
                        <li
                          key={entry.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-semibold text-slate-900">
                              {entry.itemName}
                            </p>
                            <p className="truncate text-[11px] text-slate-500">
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
                                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                              >
                                View
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          );
        })()}
      </section>

      {/* Edit Profile Info */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h3 className="font-display text-base font-bold text-slate-900">Profile Details</h3>
        <p className="text-xs text-slate-500">Keep your name and recovery email up to date</p>

        {profileErr && (
          <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
            {profileErr}
          </p>
        )}
        {profileMsg && (
          <p className="mt-3 flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{profileMsg}</span>
          </p>
        )}

        <form onSubmit={handleSaveProfile} className="mt-3.5 space-y-3">
          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">Full Name</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">Recovery Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={profileSaving || !isOnline || !authToken}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#040D1E] px-4 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{profileSaving ? 'Saving...' : 'Save Profile'}</span>
          </button>
        </form>
      </section>

      {/* Change Password */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-[#C8161D]" />
          <h3 className="font-display text-base font-bold text-slate-900">Change Password</h3>
        </div>
        <p className="mt-0.5 text-xs text-slate-500">
          Update your sign-in password at any time while online
        </p>

        {isEnvManagedAdmin ? (
          <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs font-semibold text-amber-900">
            This administrator password is managed via server configuration.
          </p>
        ) : (
          <form onSubmit={handleChangePassword} className="mt-3.5 space-y-3">
            {passwordErr && (
              <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                {passwordErr}
              </p>
            )}
            {passwordMsg && (
              <p className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{passwordMsg}</span>
              </p>
            )}

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Current Password
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter current password"
                className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                New Password (min 8 chars)
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Enter new password"
                className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Confirm New Password
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm new password"
                className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={passwordSaving || !isOnline || !authToken}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#C8161D] px-4 text-xs font-bold text-white hover:bg-[#a91218] disabled:opacity-50"
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>{passwordSaving ? 'Updating...' : 'Update Password'}</span>
            </button>
          </form>
        )}
      </section>
    </div>
  );
}
