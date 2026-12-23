import {type FormEvent, useCallback, useEffect, useState} from 'react';
import {
  Ban,
  Building2,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Clock,
  Copy,
  CreditCard,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Megaphone,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  buildSandboxedAdDoc,
  parseAdSenseUnit,
  sanitizeHttpUrl,
} from './AdBannerBar.tsx';
import {
  deleteAdminAd,
  fetchAdminAds,
  getOrCreateClientDeviceId,
  getScopedShopReportsData,
  saveAdminAd,
  updateAdminAdsSettings,
} from '../db/catalogDb.ts';
import {
  CUSTOM_SHOP_SENTINEL,
  ShopBranchSelect,
  resolveSelectedShopBranch,
} from './ShopBranchSelect.tsx';
import type {
  AdRecord,
  AdStatus,
  AppUsageStats,
  AuthUser,
  ShopReportsResponse,
  UserRole,
  UserStatus,
} from '../types/catalog.ts';
import {apiUrl} from '../utils/apiUrl.ts';

interface AdminUsersPanelProps {
  authToken: string | null;
  currentUser: AuthUser;
  isOnline: boolean;
  onPendingCountChange?: (count: number) => void;
  onReauthenticated?: (token: string, user: AuthUser) => void;
}

async function parseJsonSafe<T>(res: Response): Promise<T | null> {
  const raw = await res.text().catch(() => '');
  if (!raw.trim()) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function formatRecordTimestamp(iso?: string): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

type FilterTab = 'all' | 'pending' | 'recovery' | 'payment' | 'approved' | 'rejected' | 'suspended';
type AdminPanelTab = 'directory' | 'shops' | 'add' | 'ads';

function getAdminActionNeededCount(list: AuthUser[]): number {
  return list.filter(
    (u) =>
      u.status === 'pending' ||
      Boolean(u.adminResetRequested) ||
      Boolean(u.subscriptionPaymentRequested),
  ).length;
}

const ADMIN_CACHE_KEY = 'demaadi_admin_dashboard_cache_v1';
const PERSISTED_AUTH_TOKEN_KEY = 'demaadi_auth_token_v1';

interface AdminDashboardCache {
  users: AuthUser[];
  branches: string[];
  appUsage: AppUsageStats | null;
  connectedDevicesCount: number;
  shopReports: ShopReportsResponse | null;
  savedAt: string;
}

function readPersistedAuthToken(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(PERSISTED_AUTH_TOKEN_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function readAdminDashboardCache(): AdminDashboardCache | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(ADMIN_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AdminDashboardCache>;
    if (!Array.isArray(parsed.users)) return null;
    return {
      users: parsed.users,
      branches: Array.isArray(parsed.branches) ? parsed.branches : [],
      appUsage: parsed.appUsage ?? null,
      connectedDevicesCount: Number(parsed.connectedDevicesCount ?? 0) || 0,
      shopReports: parsed.shopReports ?? null,
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function writeAdminDashboardCache(payload: AdminDashboardCache): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(ADMIN_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota errors
  }
}

export function AdminUsersPanel({
  authToken,
  currentUser,
  isOnline,
  onPendingCountChange,
  onReauthenticated,
}: AdminUsersPanelProps) {
  const initialCache = readAdminDashboardCache();
  const [activeToken, setActiveToken] = useState<string | null>(
    () => authToken || readPersistedAuthToken(),
  );

  useEffect(() => {
    const candidate = authToken || readPersistedAuthToken();
    if (candidate) {
      setActiveToken(candidate);
    }
  }, [authToken]);

  const [adminTab, setAdminTab] = useState<AdminPanelTab>('directory');
  const [userPage, setUserPage] = useState(0);
  const [shopPage, setShopPage] = useState(0);
  const [users, setUsers] = useState<AuthUser[]>(() => initialCache?.users ?? []);
  const [knownBranches, setKnownBranches] = useState<string[]>(() => initialCache?.branches ?? []);
  const [appUsage, setAppUsage] = useState<AppUsageStats | null>(
    () => initialCache?.appUsage ?? null,
  );
  const [connectedDevicesCount, setConnectedDevicesCount] = useState<number>(
    () => initialCache?.connectedDevicesCount ?? 0,
  );
  const [shopReports, setShopReports] = useState<ShopReportsResponse | null>(
    () => initialCache?.shopReports ?? null,
  );
  const [showAllEmptyBranches, setShowAllEmptyBranches] = useState(false);
  const [isLoading, setIsLoading] = useState(() => !initialCache);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [feedback, setFeedback] = useState<{type: 'ok' | 'err'; text: string} | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Legacy account migration audit state (read-only counts; never exposes credentials or hashes)
  const [migrationReport, setMigrationReport] = useState<{
    generatedAt: string;
    activeBackend: string;
    remoteSourcesReachable: boolean;
    sources: Array<{name: string; available: boolean; count: number}>;
    totalDiscovered: number;
    alreadyExisting: number;
    missingCount: number;
    duplicateCount: number;
    failedCount: number;
    needsReviewCount: number;
    lastMigrationLog: {
      reconciledAt: string;
      triggeredBy: string;
      importedCount: number;
      skippedExistingCount: number;
      skippedDuplicateCount: number;
      failedCount: number;
    } | null;
  } | null>(null);
  const [isReconcilingLegacy, setIsReconcilingLegacy] = useState(false);

  // Add Store User inline form
  const [, setShowAddUser] = useState(false);
  const [addFullName, setAddFullName] = useState('');
  const [addStoreBranch, setAddStoreBranch] = useState('');
  const [addCustomBranch, setAddCustomBranch] = useState('');
  const [addUsername, setAddUsername] = useState('');
  const [addEmail, setAddEmail] = useState('');
  const [addPassword, setAddPassword] = useState('');
  const [showAddPassword, setShowAddPassword] = useState(false);
  const [addRole, setAddRole] = useState<UserRole>('user');
  const [addStatus, setAddStatus] = useState<UserStatus>('approved');
  const [isCreatingUser, setIsCreatingUser] = useState(false);

  // Edit user modal/inline state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editStoreBranch, setEditStoreBranch] = useState('');
  const [editCustomBranch, setEditCustomBranch] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('user');
  const [editStatus, setEditStatus] = useState<UserStatus>('approved');

  // Password reset & one-time recovery code inline state
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [generatedRecovery, setGeneratedRecovery] = useState<{
    userId: string;
    code: string;
    expiresAt: string;
  } | null>(null);
  const [isGeneratingRecovery, setIsGeneratingRecovery] = useState(false);

  // Delete confirmation
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Admin Advertising Management State
  const [adsEnabled, setAdsEnabled] = useState(true);
  const [adsList, setAdsList] = useState<AdRecord[]>([]);
  const [isLoadingAds, setIsLoadingAds] = useState(false);
  const [isSavingAd, setIsSavingAd] = useState(false);
  const [editingAdId, setEditingAdId] = useState<string | null>(null);
  const [adName, setAdName] = useState('');
  const [adCode, setAdCode] = useState('');
  const [adLinkUrl, setAdLinkUrl] = useState('');
  const [adStatus, setAdStatus] = useState<AdStatus>('Active');
  const [adStartDate, setAdStartDate] = useState('');
  const [adEndDate, setAdEndDate] = useState('');
  const [copiedAdsTxt, setCopiedAdsTxt] = useState(false);
  const [isRestoringAll, setIsRestoringAll] = useState(false);

  const loadAds = useCallback(async () => {
    if (currentUser.role !== 'admin') return;
    setIsLoadingAds(true);
    try {
      const res = await fetchAdminAds();
      setAdsEnabled(res.adsEnabled !== false);
      setAdsList(res.ads);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load advertisements.',
      });
    } finally {
      setIsLoadingAds(false);
    }
  }, [currentUser.role]);

  useEffect(() => {
    if (adminTab === 'ads') {
      void loadAds();
    }
  }, [adminTab, loadAds]);

  const notifyAdsChanged = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('demaadi:ads-updated'));
    }
  };

  const resetAdForm = () => {
    setEditingAdId(null);
    setAdName('');
    setAdCode('');
    setAdLinkUrl('');
    setAdStatus('Active');
    setAdStartDate('');
    setAdEndDate('');
  };

  const handlePasteClipboard = async (target: 'link' | 'code') => {
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
        setFeedback({
          type: 'err',
          text: 'Clipboard access is unavailable here. Tap the field and paste manually.',
        });
        return;
      }
      const pasted = (await navigator.clipboard.readText()).trim();
      if (!pasted) {
        setFeedback({type: 'err', text: 'Clipboard is empty.'});
        return;
      }
      if (target === 'link') {
        setAdLinkUrl(pasted);
        setFeedback({type: 'ok', text: 'Pasted link into Advertising URL / Link.'});
      } else {
        setAdCode(pasted.slice(0, 24000));
        setFeedback({
          type: 'ok',
          text:
            pasted.length > 24000
              ? 'Pasted ad code (trimmed to 24,000 characters).'
              : 'Pasted ad code into Advertising Code / Script.',
        });
      }
    } catch {
      setFeedback({
        type: 'err',
        text: 'Browser blocked clipboard read. Long-press or press Ctrl+V inside the box to paste.',
      });
    }
  };

  const saveAd = async (forceActive: boolean) => {
    const trimmedCode = adCode.trim();
    const trimmedLink = adLinkUrl.trim();
    if (!trimmedCode && !trimmedLink) {
      setFeedback({
        type: 'err',
        text: 'Paste an advertising code/script or an advertising URL/link first.',
      });
      return;
    }
    if (trimmedLink && !sanitizeHttpUrl(trimmedLink)) {
      setFeedback({
        type: 'err',
        text: 'Advertising URL / Link must start with http:// or https://.',
      });
      return;
    }
    const todayIso = new Date().toISOString().slice(0, 10);
    const resolvedName = adName.trim() || (forceActive ? `Live Ad ${todayIso}` : '');
    if (!resolvedName) {
      setFeedback({type: 'err', text: 'Advertisement Name/Identification is required.'});
      return;
    }
    const targetStatus: AdStatus = forceActive ? 'Active' : adStatus;
    setIsSavingAd(true);
    setFeedback(null);
    try {
      const saved = await saveAdminAd({
        id: editingAdId ?? undefined,
        name: resolvedName,
        code: adCode,
        linkUrl: trimmedLink,
        status: targetStatus,
        startDate: adStartDate,
        endDate: adEndDate,
      });
      setAdsList((prev) =>
        editingAdId ? prev.map((a) => (a.id === saved.id ? saved : a)) : [saved, ...prev],
      );
      setFeedback({
        type: 'ok',
        text: forceActive
          ? `Saved & running "${saved.name}" live (${adsEnabled ? 'visible now' : 'enable Global Ads toggle to show'}).`
          : editingAdId
            ? `Updated advertisement "${saved.name}".`
            : `Added advertisement "${saved.name}".`,
      });
      resetAdForm();
      notifyAdsChanged();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not save advertisement.',
      });
    } finally {
      setIsSavingAd(false);
    }
  };

  const handleSaveAdSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await saveAd(false);
  };

  const handleToggleAdStatus = async (ad: AdRecord) => {
    const nextStatus: AdStatus = ad.status === 'Active' ? 'Inactive' : 'Active';
    try {
      const saved = await saveAdminAd({...ad, status: nextStatus});
      setAdsList((prev) => prev.map((a) => (a.id === saved.id ? saved : a)));
      setFeedback({
        type: 'ok',
        text: `"${saved.name}" is now ${saved.status}.`,
      });
      notifyAdsChanged();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not update advertisement status.',
      });
    }
  };

  const handleDeleteAd = async (ad: AdRecord) => {
    try {
      await deleteAdminAd(ad.id);
      setAdsList((prev) => prev.filter((a) => a.id !== ad.id));
      if (editingAdId === ad.id) {
        resetAdForm();
      }
      setFeedback({type: 'ok', text: `Deleted advertisement "${ad.name}".`});
      notifyAdsChanged();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not delete advertisement.',
      });
    }
  };

  const handleToggleGlobalAds = async () => {
    try {
      const next = await updateAdminAdsSettings(!adsEnabled);
      setAdsEnabled(next);
      setFeedback({
        type: 'ok',
        text: next ? 'Advertising is now enabled across all pages.' : 'Advertising has been disabled globally.',
      });
      notifyAdsChanged();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not update global advertising setting.',
      });
    }
  };

  const buildAuthHeaders = useCallback(
    (includeJsonContentType = false, tokenOverride?: string | null): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Device-Id': getOrCreateClientDeviceId(),
      };
      const effectiveToken =
        tokenOverride !== undefined ? tokenOverride : activeToken || readPersistedAuthToken();
      if (effectiveToken) {
        headers.Authorization = `Bearer ${effectiveToken}`;
      }
      if (includeJsonContentType) {
        headers['Content-Type'] = 'application/json';
      }
      return headers;
    },
    [activeToken],
  );

  const tryRefreshServerSession = useCallback(async (): Promise<string | null> => {
    try {
      const savedToken = readPersistedAuthToken();
      const headers: Record<string, string> = {
        'X-Device-Id': getOrCreateClientDeviceId(),
      };
      if (savedToken) {
        headers.Authorization = `Bearer ${savedToken}`;
      }
      const sessionRes = await fetch(apiUrl('/api/auth/session'), {
        method: 'GET',
        credentials: 'include',
        headers,
      });
      if (!sessionRes.ok) return null;
      const sessionData = await parseJsonSafe<{token?: string; user?: AuthUser}>(sessionRes);
      if (sessionData?.token && sessionData.user && sessionData.user.role === 'admin') {
        setActiveToken(sessionData.token);
        onReauthenticated?.(sessionData.token, sessionData.user);
        return sessionData.token;
      }
    } catch {
      // Network unreachable
    }
    return null;
  }, [onReauthenticated]);

  const loadUsers = useCallback(async (tokenOverride?: string | null) => {
    setIsLoading((prev) => prev && !readAdminDashboardCache());
    try {
      let res = await fetch(apiUrl('/api/admin/users'), {
        credentials: 'include',
        headers: buildAuthHeaders(false, tokenOverride),
      });
      if (res.status === 401 && tokenOverride === undefined) {
        const refreshedToken = await tryRefreshServerSession();
        if (refreshedToken) {
          res = await fetch(apiUrl('/api/admin/users'), {
            credentials: 'include',
            headers: buildAuthHeaders(false, refreshedToken),
          });
        }
      }
      if (res.status === 401) {
        // Keep displaying the latest cached dashboard snapshot without alarming "Session expired" warning banners
        const cached = readAdminDashboardCache();
        if (cached) {
          setUsers(cached.users);
          setKnownBranches(cached.branches);
          setAppUsage(cached.appUsage);
          setConnectedDevicesCount(cached.connectedDevicesCount);
          if (cached.shopReports) {
            setShopReports(cached.shopReports);
          }
          onPendingCountChange?.(getAdminActionNeededCount(cached.users));
        } else {
          setUsers((prev) => (prev.length > 0 ? prev : [currentUser]));
        }
        setFeedback((prev) => (prev?.type === 'ok' ? prev : null));
        return;
      }
      const data = await parseJsonSafe<{
        users?: AuthUser[];
        branches?: string[];
        appUsage?: AppUsageStats;
        connectedDevicesCount?: number;
        message?: string;
      }>(res);

      if (!data) {
        setFeedback({type: 'err', text: `Server returned HTTP ${res.status} loading users.`});
        return;
      }
      if (!res.ok || !Array.isArray(data?.users)) {
        setFeedback({type: 'err', text: data?.message || 'Could not load user accounts.'});
        return;
      }

      const safeUsers = data?.users ?? [];
      const nextBranches = Array.isArray(data?.branches) ? data.branches : [];
      const nextConnected =
        data?.connectedDevicesCount ?? data?.appUsage?.connectedDevicesCount ?? 0;
      const nextUsage: AppUsageStats | null = data?.appUsage
        ? {...data.appUsage, connectedDevicesCount: nextConnected}
        : nextConnected > 0
          ? {
              totalUses: 0,
              totalLookups: 0,
              totalSignIns: 0,
              connectedDevicesCount: nextConnected,
              updatedAt: new Date().toISOString(),
            }
          : null;
      setUsers(safeUsers);
      setKnownBranches(nextBranches);
      setAppUsage(nextUsage);
      setConnectedDevicesCount(nextConnected);
      setFeedback((prev) => (prev?.type === 'err' ? null : prev));
      onPendingCountChange?.(getAdminActionNeededCount(safeUsers));

      const reports = await getScopedShopReportsData(currentUser, isOnline);
      if (reports) {
        setShopReports(reports);
      }
      writeAdminDashboardCache({
        users: safeUsers,
        branches: nextBranches,
        appUsage: nextUsage,
        connectedDevicesCount: nextConnected,
        shopReports: reports ?? readAdminDashboardCache()?.shopReports ?? null,
        savedAt: new Date().toISOString(),
      });
    } catch {
      const cached = readAdminDashboardCache();
      if (cached) {
        setUsers(cached.users);
        setKnownBranches(cached.branches);
        setAppUsage(cached.appUsage);
        setConnectedDevicesCount(cached.connectedDevicesCount);
        if (cached.shopReports) {
          setShopReports(cached.shopReports);
        }
      }
    } finally {
      setIsLoading(false);
    }
  }, [buildAuthHeaders, tryRefreshServerSession, currentUser, isOnline, onPendingCountChange]);



  const loadMigrationReport = useCallback(async (tokenOverride?: string | null) => {
    if (!isOnline) return;
    try {
      let res = await fetch(apiUrl('/api/admin/users/migration-report'), {
        credentials: 'include',
        headers: buildAuthHeaders(false, tokenOverride),
      });
      if (res.status === 401 && tokenOverride === undefined) {
        const refreshedToken = await tryRefreshServerSession();
        if (refreshedToken) {
          res = await fetch(apiUrl('/api/admin/users/migration-report'), {
            credentials: 'include',
            headers: buildAuthHeaders(false, refreshedToken),
          });
        }
      }
      if (!res.ok) return;
      const data = await parseJsonSafe<NonNullable<typeof migrationReport>>(res);
      if (data && Array.isArray(data.sources)) {
        setMigrationReport(data);
      }
    } catch {
      // Ignore transient network errors
    }
  }, [isOnline, buildAuthHeaders, tryRefreshServerSession]);

  const handleReconcileLegacy = useCallback(async () => {
    if (isReconcilingLegacy || !isOnline) return;
    setIsReconcilingLegacy(true);
    try {
      let res = await fetch(apiUrl('/api/admin/users/reconcile-legacy'), {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(true),
      });
      if (res.status === 401) {
        const refreshedToken = await tryRefreshServerSession();
        if (refreshedToken) {
          res = await fetch(apiUrl('/api/admin/users/reconcile-legacy'), {
            method: 'POST',
            credentials: 'include',
            headers: buildAuthHeaders(true, refreshedToken),
          });
        }
      }
      const data = await parseJsonSafe<
        NonNullable<typeof migrationReport> & {
          reconciliationResult?: {
            importedCount: number;
            skippedExistingCount: number;
            skippedDuplicateCount: number;
            failedCount: number;
          };
          message?: string;
        }
      >(res);
      if (!res.ok || !data) {
        setFeedback({
          type: 'err',
          text: data?.message || 'Could not reconcile legacy account archives.',
        });
        return;
      }
      setMigrationReport(data);
      const result = data.reconciliationResult;
      setFeedback({
        type: 'ok',
        text: result
          ? `Legacy account check complete — ${result.importedCount} imported, ${result.skippedExistingCount} already active, ${result.skippedDuplicateCount} duplicate(s) skipped.`
          : 'Legacy account verification complete.',
      });
      if (result && result.importedCount > 0) {
        void loadUsers();
      }
    } catch {
      setFeedback({type: 'err', text: 'Network error during legacy account verification.'});
    } finally {
      setIsReconcilingLegacy(false);
    }
  }, [isReconcilingLegacy, isOnline, buildAuthHeaders, tryRefreshServerSession, loadUsers]);

  useEffect(() => {
    void loadUsers();
    void loadMigrationReport();
  }, [loadUsers, loadMigrationReport]);

  const getSignupShareUrl = () => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams({mode: 'signup'});
    if (branchFilter !== 'all' && branchFilter.trim()) {
      params.set('branch', branchFilter.trim());
    }
    return `${window.location.origin}/?${params.toString()}`;
  };

  const handleCopySignupLink = async () => {
    if (typeof window === 'undefined') return;
    const shareUrl = getSignupShareUrl();
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(shareUrl);
        setCopiedInvite(true);
        window.setTimeout(() => setCopiedInvite(false), 2000);
        return;
      }
    } catch {
      // Fall through to legacy copy fallback
    }

    try {
      const textarea = document.createElement('textarea');
      textarea.value = shareUrl;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (copied) {
        setCopiedInvite(true);
        window.setTimeout(() => setCopiedInvite(false), 2000);
        return;
      }
    } catch {
      // Ignore execCommand errors
    }

    setFeedback({type: 'ok', text: 'Signup invite ready to share.'});
  };

  const handleShareSignupLink = async () => {
    if (typeof window === 'undefined') return;
    const shareUrl = getSignupShareUrl();
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Demaadi — Staff Signup',
          text:
            branchFilter !== 'all'
              ? `Create Demaadi account for ${branchFilter}:`
              : 'Create an account on Demaadi using this link:',
          url: shareUrl,
        });
        setFeedback({type: 'ok', text: 'Signup link shared.'});
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }
    await handleCopySignupLink();
  };

  const handleQuickStatus = async (user: AuthUser, nextStatus: UserStatus) => {
    setFeedback(null);
    try {
      const res = await fetch(apiUrl(`/api/admin/users/${encodeURIComponent(user.id)}`), {
        method: 'PATCH',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({status: nextStatus}),
      });
      const data = await parseJsonSafe<{user?: AuthUser; message?: string}>(res);
      if (!data) {
        setFeedback({type: 'err', text: `Server returned HTTP ${res.status} updating status.`});
        return;
      }
      if (!res.ok || !data.user) {
        setFeedback({type: 'err', text: data.message || 'Could not update user status.'});
        return;
      }
      const nextUsers = users.map((u) => (u.id === data.user!.id ? data.user! : u));
      setUsers(nextUsers);
      onPendingCountChange?.(getAdminActionNeededCount(nextUsers));
      setFeedback({
        type: 'ok',
        text:
          data.user.status === 'rejected'
            ? `Revoked access for @${data.user.username}.`
            : data.user.status === 'approved'
              ? `Approved @${data.user.username} (${data.user.storeBranch || 'Store'}).`
              : `${data.user.username} is now ${data.user.status}.`,
      });
    } catch {
      setFeedback({type: 'err', text: 'Unable to update user status right now.'});
    }
  };

  const handleSubscriptionAction = async (
    user: AuthUser,
    subscriptionAction: 'activate_paid' | 'start_trial' | 'continue_trial',
  ) => {
    setFeedback(null);
    try {
      const res = await fetch(apiUrl(`/api/admin/users/${encodeURIComponent(user.id)}`), {
        method: 'PATCH',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({subscriptionAction}),
      });
      const data = await parseJsonSafe<{user?: AuthUser; message?: string}>(res);
      if (!data) {
        setFeedback({
          type: 'err',
          text: `Server returned HTTP ${res.status} updating subscription.`,
        });
        return;
      }
      if (!res.ok || !data.user) {
        setFeedback({type: 'err', text: data.message || 'Could not update subscription.'});
        return;
      }
      const nextUsers = users.map((u) => (u.id === data.user!.id ? data.user! : u));
      setUsers(nextUsers);
      onPendingCountChange?.(getAdminActionNeededCount(nextUsers));
      setFeedback({
        type: 'ok',
        text:
          subscriptionAction === 'activate_paid'
            ? `Restored paid full access for @${data.user.username}.`
            : subscriptionAction === 'continue_trial'
              ? `Continued Trial Version by +30 days for @${data.user.username}.`
              : `Started fresh Trial Version for @${data.user.username}.`,
      });
    } catch {
      setFeedback({type: 'err', text: 'Unable to update subscription right now.'});
    }
  };

  const handleRestoreAllAccess = async () => {
    setIsRestoringAll(true);
    setFeedback(null);
    try {
      let tokenToUse: string | null | undefined = undefined;
      let res = await fetch(apiUrl('/api/admin/users/restore-access'), {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(true),
      });
      if (res.status === 401) {
        const refreshed = await tryRefreshServerSession();
        if (refreshed) {
          tokenToUse = refreshed;
          res = await fetch(apiUrl('/api/admin/users/restore-access'), {
            method: 'POST',
            credentials: 'include',
            headers: buildAuthHeaders(true, refreshed),
          });
        }
      }
      if (res.status === 401) {
        setFeedback({type: 'ok', text: 'Synced local view. Online updates apply automatically when connected.'});
        return;
      }
      const data = await parseJsonSafe<{
        ok?: boolean;
        users?: AuthUser[];
        message?: string;
      }>(res);
      const restoredUsers = Array.isArray(data?.users) ? data.users : [];
      if (!res.ok || !Array.isArray(data?.users)) {
        setFeedback({
          type: 'err',
          text: data?.message || 'Could not restore approved accounts right now.',
        });
        return;
      }

      setUsers(restoredUsers);
      onPendingCountChange?.(getAdminActionNeededCount(restoredUsers));
      setFeedback({
        type: 'ok',
        text: data.message || 'Restored approved credentials and continued trial access.',
      });
      if (tokenToUse) {
        void loadUsers(tokenToUse);
      }
    } catch {
      setFeedback({type: 'err', text: 'Unable to reach server to restore access.'});
    } finally {
      setIsRestoringAll(false);
    }
  };

  const startEdit = (user: AuthUser) => {
    setEditingId(user.id);
    setEditFullName(user.fullName);
    setEditUsername(user.username);
    setEditEmail(user.email || '');
    setEditStoreBranch(user.storeBranch || '');
    setEditCustomBranch('');
    setEditRole(user.role);
    setEditStatus(user.status);
    setResetUserId(null);
    setConfirmDeleteId(null);
  };

  const handleSaveEdit = async (e: FormEvent, userId: string) => {
    e.preventDefault();
    setFeedback(null);
    const cleanBranch = resolveSelectedShopBranch(editStoreBranch, editCustomBranch);
    try {
      const res = await fetch(apiUrl(`/api/admin/users/${encodeURIComponent(userId)}`), {
        method: 'PATCH',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({
          fullName: editFullName.trim(),
          username: editUsername.trim(),
          email: editEmail.trim(),
          storeBranch: cleanBranch,
          role: editRole,
          status: editStatus,
        }),
      });
      const data = await parseJsonSafe<{user?: AuthUser; message?: string}>(res);
      if (!data) {
        setFeedback({type: 'err', text: `Server returned HTTP ${res.status} saving changes.`});
        return;
      }
      if (!res.ok || !data.user) {
        setFeedback({type: 'err', text: data.message || 'Could not save user changes.'});
        return;
      }
      const nextUsers = users.map((u) => (u.id === data.user!.id ? data.user! : u));
      setUsers(nextUsers);
      onPendingCountChange?.(getAdminActionNeededCount(nextUsers));
      setEditingId(null);
      setFeedback({type: 'ok', text: `Saved changes for ${data.user.username}.`});
    } catch {
      setFeedback({type: 'err', text: 'Unable to save user changes right now.'});
    }
  };

  const handleSetDirectPassword = async (e: FormEvent, user: AuthUser) => {
    e.preventDefault();
    setFeedback(null);
    if (resetPasswordValue.length < 8) {
      setFeedback({type: 'err', text: 'New password must be at least 8 characters.'});
      return;
    }
    try {
      const res = await fetch(
        apiUrl(`/api/admin/users/${encodeURIComponent(user.id)}/reset-password`),
        {
          method: 'POST',
          credentials: 'include',
          headers: buildAuthHeaders(true),
          body: JSON.stringify({newPassword: resetPasswordValue}),
        },
      );
      const data = await parseJsonSafe<{user?: AuthUser; message?: string}>(res);
      if (!data) {
        setFeedback({type: 'err', text: `Server returned HTTP ${res.status} resetting password.`});
        return;
      }
      if (!res.ok || !data.user) {
        setFeedback({type: 'err', text: data.message || 'Could not reset password.'});
        return;
      }
      const nextUsers = users.map((u) => (u.id === data.user!.id ? data.user! : u));
      setUsers(nextUsers);
      onPendingCountChange?.(getAdminActionNeededCount(nextUsers));
      setResetUserId(null);
      setResetPasswordValue('');
      setGeneratedRecovery((prev) => (prev?.userId === user.id ? null : prev));
      setFeedback({type: 'ok', text: `Password updated for ${user.username}.`});
    } catch {
      setFeedback({type: 'err', text: 'Unable to reset password right now.'});
    }
  };

  const handleGenerateRecoveryCode = async (user: AuthUser) => {
    setFeedback(null);
    setIsGeneratingRecovery(true);
    try {
      const res = await fetch(
        apiUrl(`/api/admin/users/${encodeURIComponent(user.id)}/recovery-code`),
        {
          method: 'POST',
          credentials: 'include',
          headers: buildAuthHeaders(false),
        },
      );
      const data = await parseJsonSafe<{
        ok?: boolean;
        recoveryCode?: string;
        expiresAt?: string;
        user?: AuthUser;
        message?: string;
      }>(res);
      if (!data) {
        setFeedback({type: 'err', text: `Server returned HTTP ${res.status} creating recovery code.`});
        return;
      }
      if (!res.ok || !data.recoveryCode) {
        setFeedback({type: 'err', text: data.message || 'Could not generate recovery code.'});
        return;
      }
      if (data.user) {
        const nextUsers = users.map((u) => (u.id === data.user!.id ? data.user! : u));
        setUsers(nextUsers);
      }
      setGeneratedRecovery({
        userId: user.id,
        code: data.recoveryCode,
        expiresAt: data.expiresAt || '',
      });
      setFeedback({
        type: 'ok',
        text: `One-time recovery code created for @${user.username}. Share it securely with them.`,
      });
    } catch {
      setFeedback({type: 'err', text: 'Unable to generate recovery code right now.'});
    } finally {
      setIsGeneratingRecovery(false);
    }
  };

  const handleCopyRecoveryCode = async (code: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        setFeedback({type: 'ok', text: `Recovery code ${code} copied to clipboard.`});
        return;
      }
    } catch {
      // Fallback
    }
    setFeedback({type: 'ok', text: `Recovery code: ${code}`});
  };

  const handleDeleteUser = async (user: AuthUser) => {
    setFeedback(null);
    try {
      const res = await fetch(apiUrl(`/api/admin/users/${encodeURIComponent(user.id)}`), {
        method: 'DELETE',
        credentials: 'include',
        headers: buildAuthHeaders(false),
      });
      const data = await parseJsonSafe<{ok?: boolean; message?: string}>(res);
      if (!data) {
        setFeedback({type: 'err', text: `Server returned HTTP ${res.status} deleting user.`});
        return;
      }
      if (!res.ok) {
        setFeedback({type: 'err', text: data.message || 'Could not delete user.'});
        return;
      }
      const nextUsers = users.filter((u) => u.id !== user.id);
      setUsers(nextUsers);
      onPendingCountChange?.(getAdminActionNeededCount(nextUsers));
      setConfirmDeleteId(null);
      setFeedback({type: 'ok', text: `Deleted account ${user.username}.`});
    } catch {
      setFeedback({type: 'err', text: 'Unable to delete user right now.'});
    }
  };

  const handleCreateStoreUser = async (e: FormEvent): Promise<boolean> => {
    e.preventDefault();
    setFeedback(null);
    const cleanBranch = resolveSelectedShopBranch(addStoreBranch, addCustomBranch);
    if (cleanBranch.length < 2) {
      setFeedback({type: 'err', text: 'Please select a shop or add a store name.'});
      return false;
    }
    if (!addEmail.trim()) {
      setFeedback({type: 'err', text: 'Please enter a valid email address.'});
      return false;
    }
    if (addPassword.length < 8) {
      setFeedback({type: 'err', text: 'Password must be at least 8 characters.'});
      return false;
    }
    setIsCreatingUser(true);
    try {
      const res = await fetch(apiUrl('/api/admin/users'), {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({
          fullName: addFullName.trim(),
          storeBranch: cleanBranch,
          username: addUsername.trim(),
          email: addEmail.trim(),
          password: addPassword,
          role: addRole,
          status: addStatus,
        }),
      });
      const data = await parseJsonSafe<{user?: AuthUser; message?: string}>(res);
      if (!data) {
        setFeedback({type: 'err', text: `Server returned HTTP ${res.status} creating user.`});
        return false;
      }
      if (!res.ok || !data.user) {
        setFeedback({type: 'err', text: data.message || 'Could not create store user.'});
        return false;
      }
      const nextUsers = [data.user, ...users];
      setUsers(nextUsers);
      onPendingCountChange?.(getAdminActionNeededCount(nextUsers));
      setFeedback({
        type: 'ok',
        text: `Added @${data.user.username} (${data.user.storeBranch || 'Store'}) as ${data.user.status}.`,
      });
      setAddFullName('');
      setAddStoreBranch('');
      setAddCustomBranch('');
      setAddUsername('');
      setAddEmail('');
      setAddPassword('');
      setShowAddUser(false);
      return true;
    } catch {
      setFeedback({type: 'err', text: 'Unable to create store user right now.'});
      return false;
    } finally {
      setIsCreatingUser(false);
    }
  };

  const pendingCount = users.filter((u) => u.status === 'pending').length;
  const recoveryCount = users.filter((u) => Boolean(u.adminResetRequested)).length;
  const paymentCount = users.filter((u) => Boolean(u.subscriptionPaymentRequested)).length;
  const approvedCount = users.filter((u) => u.status === 'approved').length;
  const rejectedCount = users.filter((u) => u.status === 'rejected').length;
  const suspendedCount = users.filter((u) => u.status === 'suspended').length;
  const activeDirectoryCount = users.filter((u) => u.status !== 'rejected').length;

  // Build store branch summary counts (exclude rejected)
  const storeCounts = new Map<string, number>();
  for (const b of knownBranches) {
    if (b.trim()) storeCounts.set(b.trim(), 0);
  }
  for (const u of users) {
    if (u.status === 'rejected') continue;
    const branch = (u.storeBranch || '').trim();
    if (branch) {
      storeCounts.set(branch, (storeCounts.get(branch) ?? 0) + 1);
    }
  }
  const storeBranchEntries = Array.from(storeCounts.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  );

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const filteredUsers = users.filter((u) => {
    if (filter === 'all' && u.status === 'rejected') return false;
    if (filter === 'pending' && u.status !== 'pending') return false;
    if (filter === 'recovery' && !u.adminResetRequested) return false;
    if (filter === 'payment' && !u.subscriptionPaymentRequested) return false;
    if (filter === 'approved' && u.status !== 'approved') return false;
    if (filter === 'rejected' && u.status !== 'rejected') return false;
    if (filter === 'suspended' && u.status !== 'suspended') return false;
    if (
      branchFilter !== 'all' &&
      (u.storeBranch || '').trim().toLowerCase() !== branchFilter.toLowerCase()
    ) {
      return false;
    }
    if (!normalizedSearch) return true;
    return (
      u.username.toLowerCase().includes(normalizedSearch) ||
      u.fullName.toLowerCase().includes(normalizedSearch) ||
      (u.email || '').toLowerCase().includes(normalizedSearch) ||
      (u.storeBranch || '').toLowerCase().includes(normalizedSearch)
    );
  });

  const userPageSize = 3;
  const userPageCount = Math.max(1, Math.ceil(filteredUsers.length / userPageSize));
  const safeUserPage = Math.min(userPage, userPageCount - 1);
  const pagedUsers = filteredUsers.slice(
    safeUserPage * userPageSize,
    (safeUserPage + 1) * userPageSize,
  );

  return (
    <div className="flex flex-col gap-2.5 sm:gap-3">
      {/* Compact Header & Tab Switcher */}
      <section className="shrink-0 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 sm:px-5 sm:py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#C8161D] sm:h-5 sm:w-5" />
            <h2 className="font-display text-sm font-bold text-slate-900 sm:text-base">
              Admin User Control
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
              {(
                [
                  {id: 'directory', label: `Users (${activeDirectoryCount})`},
                  {id: 'shops', label: 'Shops'},
                  {id: 'add', label: '+ Add User'},
                  ...(currentUser.role === 'admin' ? [{id: 'ads' as const, label: 'Ads & Codes'}] : []),
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setAdminTab(t.id)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-bold transition-colors whitespace-nowrap ${
                    adminTab === t.id
                      ? 'bg-white text-[#0B1220] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void handleShareSignupLink()}
              title="Share signup link"
              className="inline-flex min-h-8 items-center gap-1 rounded-xl border border-[#8FCBFF] bg-[#EAF5FF] px-2.5 py-1 text-xs font-bold text-[#0B4A8A] hover:bg-sky-100 whitespace-nowrap"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Share</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopySignupLink()}
              title="Copy signup link"
              className="inline-flex min-h-8 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-800 hover:bg-slate-100 whitespace-nowrap"
            >
              {copiedInvite ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">{copiedInvite ? 'Copied' : 'Copy'}</span>
            </button>

            <button
              type="button"
              disabled={isLoading}
              onClick={() => void loadUsers()}
              title="Refresh"
              className="inline-flex min-h-8 items-center gap-1 rounded-xl bg-[#040D1E] px-2.5 py-1 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Summary Counters */}
        <div className="mt-2 grid grid-cols-2 gap-2 border-t border-slate-100 pt-2 sm:grid-cols-5">
          <div>
            <p className="text-xs font-medium text-slate-500">Devices</p>
            <p className="font-mono text-sm font-bold text-[#0B1220] sm:text-base">
              {appUsage || connectedDevicesCount > 0
                ? (appUsage?.connectedDevicesCount ?? connectedDevicesCount).toLocaleString()
                : '—'}
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">Accounts</p>
            <p className="font-mono text-sm font-bold text-slate-900 sm:text-base">
              {activeDirectoryCount}
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">Approved</p>
            <p className="font-mono text-sm font-bold text-emerald-700 sm:text-base">
              {approvedCount}
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">Suspended</p>
            <p className="font-mono text-sm font-bold text-red-700 sm:text-base">
              {suspendedCount}
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">Uses</p>
            <p className="font-mono text-sm font-bold text-[#C8161D] sm:text-base">
              {appUsage ? (appUsage.totalUses ?? 0).toLocaleString() : '—'}
            </p>
          </div>
        </div>
      </section>

      {feedback && (
        <div
          className={`shrink-0 rounded-xl border px-3 py-1.5 text-xs font-semibold ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {adminTab === 'add' && (
        <form
          onSubmit={(e) => {
            void handleCreateStoreUser(e).then((created) => {
              if (created) {
                setAdminTab('directory');
              }
            });
          }}
          className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-slate-900 sm:text-base">
                Add Store User Record
              </h3>
              <button
                type="button"
                onClick={() => setAdminTab('directory')}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="text"
                required
                value={addFullName}
                onChange={(e) => setAddFullName(e.target.value)}
                placeholder="Full Name (e.g. Kwame Mensah)"
                className="min-h-10 rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              />
              <input
                type="text"
                value={addUsername}
                onChange={(e) => setAddUsername(e.target.value)}
                placeholder="Username (optional, e.g. kwame.m)"
                className="min-h-10 rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              />
              <div className="sm:col-span-2">
                <ShopBranchSelect
                  compact
                  selection={addStoreBranch}
                  customValue={addCustomBranch}
                  extraBranches={knownBranches}
                  required
                  onSelectionChange={(val) => setAddStoreBranch(val)}
                  onCustomValueChange={(val) => {
                    if (addStoreBranch !== CUSTOM_SHOP_SENTINEL) {
                      setAddStoreBranch(CUSTOM_SHOP_SENTINEL);
                    }
                    setAddCustomBranch(val);
                  }}
                  placeholder="Enter custom store / branch name"
                />
              </div>
              <input
                type="email"
                required
                value={addEmail}
                onChange={(e) => setAddEmail(e.target.value)}
                placeholder="Email (required)"
                className="min-h-10 rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              />
              <div className="flex items-center gap-1.5">
                <input
                  type={showAddPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={addPassword}
                  onChange={(e) => setAddPassword(e.target.value)}
                  placeholder="Initial password (min 8 chars)"
                  className="min-h-10 min-w-0 flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowAddPassword((prev) => !prev)}
                  aria-label={showAddPassword ? 'Hide initial password' : 'Show initial password'}
                  title={showAddPassword ? 'Hide password' : 'Show password'}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-slate-700 transition-colors hover:bg-slate-200/70"
                >
                  {showAddPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <select
                value={addRole}
                onChange={(e) => setAddRole(e.target.value as UserRole)}
                className="min-h-10 rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-900"
              >
                <option value="user">Store User</option>
                <option value="admin">Admin</option>
              </select>
              <select
                value={addStatus}
                onChange={(e) => setAddStatus(e.target.value as UserStatus)}
                className="min-h-10 rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-900"
              >
                <option value="approved">Approved</option>
                <option value="pending">Pending</option>
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={isCreatingUser}
            className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#C8161D] px-4 py-2 text-xs font-bold text-white hover:bg-[#a91218] disabled:opacity-60"
          >
            <UserPlus className="h-4 w-4" />
            <span>{isCreatingUser ? 'Saving Store User...' : 'Save Store User Record'}</span>
          </button>
        </form>
      )}

      {adminTab === 'shops' && shopReports && (
        <section className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-5">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
            <div>
              <h3 className="flex items-center gap-2 font-display text-sm font-bold text-slate-900">
                <Building2 className="h-4 w-4 text-[#0B63B8]" />
                <span>Shop-Wise Reports &amp; Activity</span>
              </h3>
              <p className="text-xs text-slate-500">
                {shopReports.companyTotalBranchesActive ?? 0} active shop
                {(shopReports.companyTotalBranchesActive ?? 0) === 1 ? '' : 's'} ·{' '}
                {(shopReports.companyTotalLookups ?? 0).toLocaleString()} lookups ·{' '}
                {(shopReports.companyTotalBarcodesLinked ?? 0).toLocaleString()} barcodes
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowAllEmptyBranches((prev) => !prev);
                setShopPage(0);
              }}
              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              {showAllEmptyBranches ? 'Active Shops' : 'All Branches'}
            </button>
          </div>

          {(() => {
            const visibleShops = shopReports.shops.filter(
              (s) =>
                showAllEmptyBranches ||
                s.userCount > 0 ||
                s.totalUses > 0 ||
                s.totalLookups > 0 ||
                s.totalBarcodesLinked > 0 ||
                (branchFilter !== 'all' &&
                  s.storeBranch.toLowerCase() === branchFilter.toLowerCase()),
            );
            const shopPageSize = 4;
            const shopPageCount = Math.max(1, Math.ceil(visibleShops.length / shopPageSize));
            const safeShopPage = Math.min(shopPage, shopPageCount - 1);
            const pagedShops = visibleShops.slice(
              safeShopPage * shopPageSize,
              (safeShopPage + 1) * shopPageSize,
            );

            return (
              <>
                <div className="pt-2.5">
                  {visibleShops.length === 0 ? (
                    <p className="py-8 text-center text-xs text-slate-500">
                      No shop lookup or sign-in activity recorded yet.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {pagedShops.map((shop) => {
                        const isSelected =
                          branchFilter !== 'all' &&
                          shop.storeBranch.toLowerCase() === branchFilter.toLowerCase();
                        return (
                          <button
                            key={shop.storeBranch}
                            type="button"
                            onClick={() => {
                              setBranchFilter(isSelected ? 'all' : shop.storeBranch);
                              setUserPage(0);
                              setAdminTab('directory');
                            }}
                            className={`rounded-xl border p-3 text-left transition-colors ${
                              isSelected
                                ? 'border-[#0B63B8] bg-[#EAF5FF]'
                                : 'border-slate-200 bg-slate-50/70 hover:bg-slate-100'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="truncate text-xs font-extrabold text-slate-900">
                                {shop.storeBranch}
                              </span>
                              <span className="shrink-0 font-mono text-xs font-bold text-[#0B63B8]">
                                {shop.approvedUserCount}/{shop.userCount} staff
                              </span>
                            </div>
                            <div className="mt-1.5 grid grid-cols-2 gap-1 text-xs text-slate-600 sm:grid-cols-4">
                              <span>
                                Uses:{' '}
                                <strong className="font-mono text-slate-900">
                                  {shop.totalUses}
                                </strong>
                              </span>
                              <span>
                                Lookups:{' '}
                                <strong className="font-mono text-slate-900">
                                  {shop.totalLookups}
                                </strong>
                              </span>
                              <span>
                                Links:{' '}
                                <strong className="font-mono text-slate-900">
                                  {shop.totalBarcodesLinked}
                                </strong>
                              </span>
                              <span>
                                Sign-Ins:{' '}
                                <strong className="font-mono text-slate-900">
                                  {shop.totalSignIns}
                                </strong>
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {visibleShops.length > shopPageSize && (
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-xs text-slate-600">
                    <span>
                      Page {safeShopPage + 1} of {shopPageCount}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={safeShopPage === 0}
                        onClick={() => setShopPage((p) => Math.max(0, p - 1))}
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        <span>Prev</span>
                      </button>
                      <button
                        type="button"
                        disabled={safeShopPage >= shopPageCount - 1}
                        onClick={() => setShopPage((p) => Math.min(shopPageCount - 1, p + 1))}
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
                      >
                        <span>Next</span>
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </section>
      )}

      {/* Users Directory Tab */}
      {adminTab === 'directory' && (
        <section className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4">
          <div className="shrink-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {storeBranchEntries.length > 0 && (
                <select
                  aria-label="Filter by shop"
                  value={branchFilter}
                  onChange={(e) => {
                    setBranchFilter(e.target.value);
                    setUserPage(0);
                  }}
                  className="min-h-9 rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:border-[#0B63B8] focus:bg-white focus:outline-none"
                >
                  <option value="all">All Shops ({activeDirectoryCount})</option>
                  {storeBranchEntries.map(([branch, count]) => (
                    <option key={branch} value={branch}>
                      {branch} ({count})
                    </option>
                  ))}
                </select>
              )}

              <div className="relative min-w-[160px] flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => {
                    setSearchTerm(e.target.value);
                    setUserPage(0);
                  }}
                  placeholder="Filter name, branch, email..."
                  className="min-h-9 w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['all', `All (${activeDirectoryCount})`],
                    ...(pendingCount > 0 || filter === 'pending'
                      ? ([['pending', `Pending (${pendingCount})`]] as Array<[FilterTab, string]>)
                      : []),
                    ...(recoveryCount > 0 || filter === 'recovery'
                      ? ([['recovery', `Recovery (${recoveryCount})`]] as Array<[FilterTab, string]>)
                      : []),
                    ...(paymentCount > 0 || filter === 'payment'
                      ? ([['payment', `Payment (${paymentCount})`]] as Array<[FilterTab, string]>)
                      : []),
                    ['approved', `Approved (${approvedCount})`],
                    ...(rejectedCount > 0 || filter === 'rejected'
                      ? ([['rejected', `Rejected (${rejectedCount})`]] as Array<[FilterTab, string]>)
                      : []),
                    ['suspended', `Suspended (${suspendedCount})`],
                  ] as Array<[FilterTab, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setFilter(key);
                      setUserPage(0);
                    }}
                    className={`rounded-lg px-2.5 py-1 text-xs font-bold transition-colors whitespace-nowrap ${
                      filter === key
                        ? 'bg-[#C8161D] text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={isRestoringAll}
                onClick={() => void handleRestoreAllAccess()}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-extrabold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60 whitespace-nowrap"
              >
                <UserCheck className="h-3.5 w-3.5" />
                <span>{isRestoringAll ? 'Restoring...' : 'Restore Access & Continue Trials'}</span>
              </button>
            </div>
          </div>

          <div className="pt-2">
            {isLoading ? (
              <p className="py-8 text-center text-xs text-slate-500">
                Loading store user records...
              </p>
            
            ) : filteredUsers.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-8 text-center">
                <p className="text-xs text-slate-500">
                  No store user records match this view.
                </p>
                {(filter !== 'all' || branchFilter !== 'all' || searchTerm.trim() !== '') && (
                  <button
                    type="button"
                    onClick={() => {
                      setFilter('all');
                      setBranchFilter('all');
                      setSearchTerm('');
                      setUserPage(0);
                    }}
                    className="inline-flex min-h-8 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    Reset filters
                  </button>
                )}
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 border-t border-slate-100">
                {(editingId || resetUserId || confirmDeleteId
                  ? pagedUsers.filter(
                      (item) =>
                        item.id === editingId ||
                        item.id === resetUserId ||
                        item.id === confirmDeleteId,
                    )
                  : pagedUsers
                ).map((u) => {
              const isSelf = u.id === currentUser.id;
              const isEditing = editingId === u.id;
              const isResetting = resetUserId === u.id;
              const isConfirmDelete = confirmDeleteId === u.id;
              const signInCount = u.signInCount ?? (u.lastLoginAt ? 1 : 0);

              return (
                <li key={u.id} className="py-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="truncate text-sm font-bold text-slate-900">
                          {u.fullName || u.username}
                        </p>
                        {u.storeBranch && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-[#EAF5FF] px-2 py-0.5 text-xs font-extrabold text-[#0B4A8A] uppercase">
                            <Building2 className="h-3 w-3" />
                            <span>{u.storeBranch}</span>
                          </span>
                        )}
                        <span
                          className={`rounded-md px-2 py-0.5 text-xs font-extrabold uppercase ${
                            u.status === 'approved'
                              ? 'bg-emerald-50 text-emerald-700'
                              : u.status === 'pending'
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-red-50 text-red-700'
                          }`}
                        >
                          {u.status}
                        </span>
                        {u.role === 'admin' && (
                          <span className="rounded-md bg-slate-900 px-2 py-0.5 text-xs font-extrabold text-white uppercase">
                            Admin
                          </span>
                        )}
                        {u.adminResetRequested && (
                          <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-extrabold text-amber-900 uppercase">
                            Reset Requested
                          </span>
                        )}
                        {u.subscriptionStatus === 'trial' && !u.isTrialExpired && (
                          <span className="rounded-md bg-[#FFF7DA] px-2 py-0.5 text-xs font-extrabold text-[#8C4A0B] uppercase">
                            {typeof u.trialDaysRemaining === 'number'
                              ? `Trial Version · ${u.trialDaysRemaining} ${
                                  u.trialDaysRemaining === 1 ? 'day' : 'days'
                                }`
                              : 'Trial Version'}
                          </span>
                        )}
                        {(u.subscriptionStatus === 'expired' || u.isTrialExpired) && (
                          <span className="rounded-md bg-red-100 px-2 py-0.5 text-xs font-extrabold text-red-800 uppercase">
                            Trial Expired
                          </span>
                        )}
                        {u.subscriptionStatus === 'active' && (
                          <span className="rounded-md bg-[#EEFAF2] px-2 py-0.5 text-xs font-extrabold text-[#0F8A4B] uppercase">
                            Paid Active
                          </span>
                        )}
                        {u.subscriptionPaymentRequested && (
                          <span className="rounded-md bg-sky-100 px-2 py-0.5 text-xs font-extrabold text-sky-900 uppercase">
                            Payment Submitted
                          </span>
                        )}
                      </div>

                      <p className="mt-0.5 truncate text-xs text-slate-600">
                        <span className="font-mono font-semibold text-slate-800">
                          @{u.username}
                        </span>
                        {u.email ? ` · ${u.email}` : ''}
                      </p>

                      {u.adminResetRequested && (
                        <p className="mt-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900">
                          Recovery requested {formatRecordTimestamp(u.adminResetRequestedAt)}
                          {u.resetRequestNote ? ` · Note: "${u.resetRequestNote}"` : ''}
                        </p>
                      )}

                      {u.subscriptionPaymentRequested && (
                        <p className="mt-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-900">
                          Subscription payment submitted{' '}
                          {formatRecordTimestamp(u.subscriptionPaymentRequestedAt)}
                          {u.subscriptionPaymentRef ? ` · Ref: ${u.subscriptionPaymentRef}` : ''}
                        </p>
                      )}

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3 text-slate-400" />
                          <span>Registered {formatRecordTimestamp(u.createdAt)}</span>
                        </span>
                        <span>
                          Last sign-in:{' '}
                          <strong className="font-semibold text-slate-700">
                            {formatRecordTimestamp(u.lastLoginAt)}
                          </strong>
                        </span>
                        <span>
                          {signInCount > 0
                            ? `${signInCount} sign-in${signInCount === 1 ? '' : 's'}`
                            : 'Not signed in yet'}
                        </span>
                        <span>
                          <strong className="font-semibold text-slate-700">
                            {(u.useCount ?? signInCount ?? 0).toLocaleString()}
                          </strong>{' '}
                          app use{(u.useCount ?? signInCount ?? 0) === 1 ? '' : 's'}
                        </span>
                      </div>
                    </div>

                    {/* Action Buttons */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {u.status !== 'approved' && (
                        <button
                          type="button"
                          onClick={() => void handleQuickStatus(u, 'approved')}
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-emerald-700"
                        >
                          <UserCheck className="h-3.5 w-3.5" />
                          <span>Approve</span>
                        </button>
                      )}

                      {u.status === 'pending' && (
                        <button
                          type="button"
                          onClick={() => void handleQuickStatus(u, 'rejected')}
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-red-700"
                        >
                          <X className="h-3.5 w-3.5" />
                          <span>Cancel</span>
                        </button>
                      )}

                      {u.role !== 'admin' &&
                        (u.subscriptionStatus === 'trial' ||
                          u.subscriptionStatus === 'expired' ||
                          u.isTrialExpired ||
                          u.subscriptionPaymentRequested) && (
                          <button
                            type="button"
                            onClick={() => void handleSubscriptionAction(u, 'activate_paid')}
                            className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-[#0B63B8] px-2.5 py-1 text-xs font-bold text-white hover:bg-[#09529a]"
                          >
                            <CreditCard className="h-3.5 w-3.5" />
                            <span>Restore Paid</span>
                          </button>
                        )}

                      {u.role !== 'admin' &&
                        (u.subscriptionStatus === 'trial' ||
                          u.subscriptionStatus === 'expired' ||
                          u.isTrialExpired) && (
                          <button
                            type="button"
                            onClick={() => void handleSubscriptionAction(u, 'continue_trial')}
                            className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-100"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>Continue Trial (+30d)</span>
                          </button>
                        )}

                      {u.status === 'approved' && !isSelf && (
                        <button
                          type="button"
                          onClick={() => void handleQuickStatus(u, 'suspended')}
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-100"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          <span>Suspend</span>
                        </button>
                      )}

                      {u.status !== 'rejected' && (
                        <>
                          <button
                            type="button"
                            onClick={() => (isEditing ? setEditingId(null) : startEdit(u))}
                            className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            <span>Edit</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setResetUserId(isResetting ? null : u.id);
                              setResetPasswordValue('');
                              setEditingId(null);
                              setConfirmDeleteId(null);
                            }}
                            className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                            <span>Reset</span>
                          </button>
                        </>
                      )}

                      {!isSelf && (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteId(isConfirmDelete ? null : u.id);
                            setEditingId(null);
                            setResetUserId(null);
                          }}
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Delete</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Inline Edit Form */}
                  {isEditing && (
                    <form
                      onSubmit={(e) => void handleSaveEdit(e, u.id)}
                      className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3"
                    >
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <input
                          type="text"
                          required
                          value={editFullName}
                          onChange={(e) => setEditFullName(e.target.value)}
                          placeholder="Full name"
                          className="min-h-9 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900"
                        />
                        <input
                          type="text"
                          required
                          value={editUsername}
                          onChange={(e) => setEditUsername(e.target.value)}
                          placeholder="Username"
                          className="min-h-9 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900"
                        />
                        <input
                          type="email"
                          required
                          value={editEmail}
                          onChange={(e) => setEditEmail(e.target.value)}
                          placeholder="Email"
                          className="min-h-9 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                        />
                        <div className="sm:col-span-2">
                          <ShopBranchSelect
                            compact
                            required={false}
                            selection={editStoreBranch}
                            customValue={editCustomBranch}
                            extraBranches={knownBranches}
                            onSelectionChange={(val) => setEditStoreBranch(val)}
                            onCustomValueChange={(val) => {
                              if (editStoreBranch !== CUSTOM_SHOP_SENTINEL) {
                                setEditStoreBranch(CUSTOM_SHOP_SENTINEL);
                              }
                              setEditCustomBranch(val);
                            }}
                            placeholder="Enter custom store / branch name"
                          />
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:col-span-2 sm:grid-cols-2">
                          <select
                            value={editRole}
                            onChange={(e) => setEditRole(e.target.value as UserRole)}
                            disabled={isSelf}
                            className="min-h-9 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold text-slate-900 disabled:opacity-60"
                          >
                            <option value="user">User</option>
                            <option value="admin">Admin</option>
                          </select>
                          <select
                            value={editStatus}
                            onChange={(e) => setEditStatus(e.target.value as UserStatus)}
                            disabled={isSelf}
                            className="min-h-9 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold text-slate-900 disabled:opacity-60"
                          >
                            <option value="approved">Approved</option>
                            <option value="pending">Pending</option>
                            <option value="rejected">Rejected</option>
                            <option value="suspended">Suspended</option>
                          </select>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="submit"
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-[#040D1E] px-3 py-1 text-xs font-bold text-white hover:bg-slate-800"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Save User</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="inline-flex min-h-8 items-center rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Inline Admin Password Reset & One-Time Recovery Code */}
                  {isResetting && (
                    <div className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <form
                        onSubmit={(e) => void handleSetDirectPassword(e, u)}
                        className="flex flex-wrap items-center gap-2"
                      >
                        <div className="flex min-w-[200px] flex-1 items-center gap-1.5">
                          <input
                            type={showResetPassword ? 'text' : 'password'}
                            minLength={8}
                            required
                            value={resetPasswordValue}
                            onChange={(e) => setResetPasswordValue(e.target.value)}
                            placeholder="Set new temporary password (min 8 chars)"
                            className="min-h-9 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                          />
                          <button
                            type="button"
                            onClick={() => setShowResetPassword((prev) => !prev)}
                            aria-label={showResetPassword ? 'Hide temporary password' : 'Show temporary password'}
                            title={showResetPassword ? 'Hide password' : 'Show password'}
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 transition-colors hover:bg-slate-100"
                          >
                            {showResetPassword ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                        <button
                          type="submit"
                          className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-[#C8161D] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#a91218]"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          <span>Set Password</span>
                        </button>
                      </form>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2">
                        <span className="text-xs font-medium text-slate-600">
                          Or issue a 24-hour one-time recovery code for the login page:
                        </span>
                        <button
                          type="button"
                          disabled={isGeneratingRecovery}
                          onClick={() => void handleGenerateRecoveryCode(u)}
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                        >
                          <ShieldCheck className="h-3.5 w-3.5 text-[#0B63B8]" />
                          <span>
                            {isGeneratingRecovery ? 'Generating...' : 'Generate Recovery Code'}
                          </span>
                        </button>
                      </div>

                      {generatedRecovery && generatedRecovery.userId === u.id && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2">
                          <div className="text-xs text-emerald-900">
                            <span className="font-semibold">One-time code: </span>
                            <span className="font-mono text-sm font-extrabold tracking-wider">
                              {generatedRecovery.code}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleCopyRecoveryCode(generatedRecovery.code)}
                            className="inline-flex min-h-7 items-center gap-1 rounded-md border border-emerald-300 bg-white px-2 py-1 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                          >
                            <Copy className="h-3 w-3" />
                            <span>Copy</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Delete Confirmation */}
                  {isConfirmDelete && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-3">
                      <span className="text-xs font-bold text-red-800">
                        Permanently delete @{u.username}?
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleDeleteUser(u)}
                          className="inline-flex min-h-8 items-center rounded-lg bg-red-600 px-3 py-1 text-xs font-bold text-white hover:bg-red-700"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="inline-flex min-h-8 items-center rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
            )}
          </div>

          {filteredUsers.length > userPageSize && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-xs text-slate-600">
              <span>
                Page {safeUserPage + 1} of {userPageCount} ({filteredUsers.length})
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safeUserPage === 0}
                  onClick={() => setUserPage((p) => Math.max(0, p - 1))}
                  className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  disabled={safeUserPage >= userPageCount - 1}
                  onClick={() => setUserPage((p) => Math.min(userPageCount - 1, p + 1))}
                  className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Compact Legacy Account Recovery & Migration Audit */}
          <div
            data-testid="legacy-account-audit-card"
            className="mt-2 rounded-xl border border-slate-200 bg-slate-50 p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h4 className="font-display font-bold text-slate-900">
                  Legacy Account Recovery &amp; Sync
                </h4>
                <p className="text-slate-600">
                  {migrationReport
                    ? `${migrationReport.totalDiscovered} discovered · ${migrationReport.alreadyExisting} active · ${migrationReport.missingCount} missing · ${migrationReport.duplicateCount} duplicate`
                    : isOnline
                      ? 'Checking local archive sources…'
                      : 'Reconnect online to verify archive accounts.'}
                </p>
              </div>
              <button
                type="button"
                disabled={isReconcilingLegacy || !isOnline}
                onClick={() => void handleReconcileLegacy()}
                className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[#040D1E] px-3 py-1.5 font-bold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isReconcilingLegacy ? 'animate-spin' : ''}`}
                />
                <span>{isReconcilingLegacy ? 'Verifying…' : 'Verify & Reconcile'}</span>
              </button>
            </div>
            {migrationReport && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-slate-600">
                {migrationReport.sources.map((src) => (
                  <span
                    key={src.name}
                    className={`rounded-lg border px-2 py-0.5 font-mono font-semibold ${
                      src.available
                        ? 'border-slate-200 bg-white text-slate-800'
                        : 'border-amber-200 bg-amber-50 text-amber-800'
                    }`}
                  >
                    {src.name}: {src.available ? src.count : 'N/A'}
                  </span>
                ))}
                {!migrationReport.remoteSourcesReachable && (
                  <span className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                    Active DB: local fallback (remote cloud DB not connected)
                  </span>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Authenticated Administrator-Only Advertising Management */}
      {adminTab === 'ads' && currentUser.role === 'admin' && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <Megaphone className="h-4 w-4 text-[#C8161D]" />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-sm font-bold text-slate-900 sm:text-base">
                    Ads &amp; Codes Manager
                  </h3>
                  <span className="inline-flex items-center gap-1 rounded-md border border-[#C8161D]/25 bg-[#FDECEC] px-2 py-0.5 text-[11px] font-bold text-[#C8161D]">
                    <Lock className="h-3 w-3" />
                    <span>Admin Only</span>
                  </span>
                </div>
                <p className="text-xs text-slate-500">
                  Paste ad network scripts, HTML banners, or sponsor links below and run them live in the 1.5cm bar.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleToggleGlobalAds()}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-extrabold transition-colors ${
                  adsEnabled
                    ? 'bg-[#0F8A4B] text-white hover:bg-[#0B6938]'
                    : 'border border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <span>{adsEnabled ? 'Advertising: Enabled' : 'Advertising: Disabled'}</span>
              </button>
              <button
                type="button"
                disabled={isLoadingAds}
                onClick={() => void loadAds()}
                className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isLoadingAds ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {/* Add / Edit Ad Form */}
          <form
            onSubmit={(e) => void handleSaveAdSubmit(e)}
            className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-extrabold tracking-wide text-slate-700 uppercase">
                {editingAdId ? 'Edit Advertisement' : 'Add New Advertisement'}
              </h4>
              {editingAdId && (
                <button
                  type="button"
                  onClick={resetAdForm}
                  className="text-xs font-bold text-[#C8161D] hover:underline"
                >
                  Cancel Edit
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Advertisement Name / Identification
                </label>
                <input
                  type="text"
                  value={adName}
                  onChange={(e) => setAdName(e.target.value)}
                  placeholder="e.g. AdSense Top Banner (auto-named on Run Live)"
                  className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-700">
                    Advertising URL / Link
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handlePasteClipboard('link')}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                    >
                      <ClipboardPaste className="h-3 w-3" />
                      <span>Paste</span>
                    </button>
                    {adLinkUrl && (
                      <button
                        type="button"
                        onClick={() => setAdLinkUrl('')}
                        className="rounded-md px-1.5 py-0.5 text-[11px] font-bold text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="url"
                  value={adLinkUrl}
                  onChange={(e) => setAdLinkUrl(e.target.value)}
                  placeholder="https://example.com/offer"
                  className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-[#C8161D] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Advertisement Status
                </label>
                <select
                  value={adStatus}
                  onChange={(e) => setAdStatus(e.target.value as AdStatus)}
                  className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                >
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Start Date
                  </label>
                  <input
                    type="date"
                    value={adStartDate}
                    onChange={(e) => setAdStartDate(e.target.value)}
                    className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-[#C8161D] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    End Date
                  </label>
                  <input
                    type="date"
                    value={adEndDate}
                    onChange={(e) => setAdEndDate(e.target.value)}
                    className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-[#C8161D] focus:outline-none"
                  />
                </div>
              </div>

              <div className="sm:col-span-2">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-700">
                    Advertising Code / Script (AdSense, Media.net, Adsterra, Monetag, HTML Banner)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      {adCode.length.toLocaleString()} / 24,000
                    </span>
                    <button
                      type="button"
                      onClick={() => void handlePasteClipboard('code')}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                    >
                      <ClipboardPaste className="h-3 w-3" />
                      <span>Paste Code</span>
                    </button>
                    {adCode && (
                      <button
                        type="button"
                        onClick={() => setAdCode('')}
                        className="rounded-md px-1.5 py-0.5 text-[11px] font-bold text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <textarea
                  rows={6}
                  maxLength={24000}
                  value={adCode}
                  onChange={(e) => setAdCode(e.target.value)}
                  placeholder={'Paste Google AdSense <ins class="adsbygoogle" ...> unit or third-party HTML/script banner code (recommended slim heights: 320x50, 468x60, or responsive horizontal).'}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#C8161D] focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Google AdSense <code className="rounded bg-slate-200/70 px-1">data-ad-client</code> +{' '}
                  <code className="rounded bg-slate-200/70 px-1">data-ad-slot</code> tags run natively in the main page for full revenue fill; other ad network HTML/scripts run safely in a sandboxed frame.
                </p>

                {/* Live 1.5cm Preview */}
                {(() => {
                  const trimmedCode = adCode.trim();
                  const parsedAdSense = trimmedCode ? parseAdSenseUnit(trimmedCode) : null;
                  const safeLink = sanitizeHttpUrl(adLinkUrl);
                  if (!trimmedCode && !safeLink) return null;
                  return (
                    <div className="mt-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold tracking-wide text-slate-600 uppercase">
                          Preview (1.5cm Height)
                        </span>
                        <span className="text-[11px] font-semibold text-slate-500">
                          {parsedAdSense
                            ? 'Native AdSense Detected'
                            : trimmedCode
                              ? 'Sandboxed Frame'
                              : 'Sponsor Link Banner'}
                        </span>
                      </div>
                      {parsedAdSense ? (
                        <div className="flex h-[1.5cm] max-h-[1.5cm] items-center justify-between overflow-hidden rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs text-emerald-900">
                          <span className="truncate font-bold">
                            AdSense Ready: {parsedAdSense.client} / Slot {parsedAdSense.slot}
                          </span>
                          <span className="shrink-0 font-mono text-[11px] text-emerald-700">
                            {parsedAdSense.format}
                          </span>
                        </div>
                      ) : trimmedCode ? (
                        <div className="h-[1.5cm] max-h-[1.5cm] w-full overflow-hidden rounded-xl border border-slate-300 bg-white">
                          <iframe
                            title="Advertisement code preview"
                            srcDoc={buildSandboxedAdDoc(trimmedCode)}
                            sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
                            referrerPolicy="no-referrer"
                            className="h-full w-full border-0"
                          />
                        </div>
                      ) : (
                        <a
                          href={safeLink}
                          target="_blank"
                          rel="noopener noreferrer nofollow sponsored"
                          className="flex h-[1.5cm] max-h-[1.5cm] w-full items-center justify-between gap-2 overflow-hidden rounded-xl border border-sky-200 bg-sky-50 px-3 text-xs font-bold text-[#0B4A8A] hover:bg-sky-100"
                        >
                          <span className="truncate">{adName.trim() || safeLink}</span>
                          <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                        </a>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isSavingAd}
                onClick={() => void saveAd(true)}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#0F8A4B] px-4 py-2 text-xs font-extrabold text-white hover:bg-[#0B6938] disabled:opacity-60"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>{isSavingAd ? 'Saving...' : 'Save & Run Live'}</span>
              </button>
              <button
                type="submit"
                disabled={isSavingAd}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#C8161D] px-4 py-2 text-xs font-extrabold text-white hover:bg-[#a91218] disabled:opacity-60"
              >
                <Plus className="h-4 w-4" />
                <span>{isSavingAd ? 'Saving...' : editingAdId ? 'Update Advertisement' : 'Save Draft / Status'}</span>
              </button>
              {(editingAdId || adCode || adLinkUrl || adName) && (
                <button
                  type="button"
                  onClick={resetAdForm}
                  className="inline-flex min-h-10 items-center rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  {editingAdId ? 'Cancel' : 'Reset'}
                </button>
              )}
            </div>
          </form>

          {/* Monetization & Ad Network Resources */}
          <div className="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 md:grid-cols-2">
            <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-extrabold tracking-wide text-slate-800 uppercase">
                  ads.txt Verification &amp; Placement
                </h4>
                <a
                  href="/ads.txt"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0B63B8] hover:underline"
                >
                  <span>Open /ads.txt</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
              <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
                <code className="truncate font-mono text-[11px] text-slate-700">
                  google.com, pub-5247538242500655, DIRECT, f08c47fec0942fa0
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText('google.com, pub-5247538242500655, DIRECT, f08c47fec0942fa0')
                      .then(() => {
                        setCopiedAdsTxt(true);
                        window.setTimeout(() => setCopiedAdsTxt(false), 2000);
                      })
                      .catch(() => {});
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                >
                  {copiedAdsTxt ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedAdsTxt ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <ul className="space-y-1 text-[11px] text-slate-600">
                <li>
                  <strong className="text-slate-800">Ad space height:</strong> 1.5cm strip below the top toolbar on all screens.
                </li>
                <li>
                  <strong className="text-slate-800">Best banner formats:</strong> 320×50 mobile leaderboard, 468×60 banner, or responsive horizontal AdSense units.
                </li>
                <li>
                  <strong className="text-slate-800">Rotation:</strong> Multiple active ads rotate automatically every 8–10 seconds.
                </li>
              </ul>
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
              <h4 className="text-xs font-extrabold tracking-wide text-slate-800 uppercase">
                Supported Ad Networks (Get Ad Codes)
              </h4>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {[
                  {name: 'Google AdSense', note: 'Auto/horizontal display', url: 'https://www.google.com/adsense/'},
                  {name: 'Media.net', note: 'Contextual display tags', url: 'https://www.media.net/'},
                  {name: 'Ezoic', note: 'Programmatic banners', url: 'https://www.ezoic.com/'},
                  {name: 'Adsterra', note: '320×50 / 468×60 banners', url: 'https://adsterra.com/'},
                  {name: 'Monetag', note: 'Lightweight mobile strips', url: 'https://monetag.com/'},
                ].map((net) => (
                  <a
                    key={net.name}
                    href={net.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-left hover:border-[#0B63B8] hover:bg-[#EEF6FF]"
                  >
                    <div className="min-w-0">
                      <span className="block truncate text-xs font-bold text-slate-900">{net.name}</span>
                      <span className="block truncate text-[10px] text-slate-500">{net.note}</span>
                    </div>
                    <ExternalLink className="h-3 w-3 shrink-0 text-[#0B63B8]" />
                  </a>
                ))}
              </div>
            </div>
          </div>

          {/* Existing Advertisements */}
          {isLoadingAds && adsList.length === 0 ? (
            <p className="py-6 text-center text-xs font-medium text-slate-500">
              Loading advertisements...
            </p>
          ) : adsList.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 py-6 text-center text-xs font-medium text-slate-500">
              No advertisements configured yet. Add one above to display in the header ad strip.
            </p>
          ) : (
            <ul className="space-y-2">
              {adsList.map((ad) => (
                <li
                  key={ad.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-bold text-slate-900">{ad.name}</span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-extrabold uppercase ${
                          ad.status === 'Active'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {ad.status}
                      </span>
                      {ad.code.trim() && (
                        <span className="rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-bold text-sky-800">
                          HTML/Script
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                      <span>
                        Dates:{' '}
                        <strong className="font-mono text-slate-700">
                          {ad.startDate || 'Immediate'} → {ad.endDate || 'Ongoing'}
                        </strong>
                      </span>
                      {ad.linkUrl && (
                        <a
                          href={ad.linkUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-[#0B63B8] hover:underline"
                        >
                          <span className="max-w-[220px] truncate">{ad.linkUrl}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleToggleAdStatus(ad)}
                      className={`inline-flex min-h-8 items-center rounded-lg px-2.5 py-1 text-xs font-bold ${
                        ad.status === 'Active'
                          ? 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                          : 'bg-emerald-600 text-white hover:bg-emerald-700'
                      }`}
                    >
                      {ad.status === 'Active' ? 'Disable' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAdId(ad.id);
                        setAdName(ad.name);
                        setAdCode(ad.code);
                        setAdLinkUrl(ad.linkUrl);
                        setAdStatus(ad.status);
                        setAdStartDate(ad.startDate);
                        setAdEndDate(ad.endDate);
                      }}
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteAd(ad)}
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
