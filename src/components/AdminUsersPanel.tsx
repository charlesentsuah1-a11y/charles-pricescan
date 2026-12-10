import {type FormEvent, useCallback, useEffect, useState} from 'react';
import {
  AlertTriangle,
  Ban,
  Bell,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  KeyRound,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  WifiOff,
  X,
} from 'lucide-react';
import {
  enqueuePendingAdminOp,
  getCachedAdminUsersSnapshot,
  getOrCreateClientDeviceId,
  getPendingAdminOps,
  getScopedShopReportsData,
  removeUserFromLocalAuthStore,
  saveCachedAdminUsersSnapshot,
  saveSignedUpUserCredentials,
  syncPendingAdminOps,
  syncUsersStatusesToLocalAuthStore,
  updateLocalSignupStatus,
  updateRememberedUserStatus,
} from '../db/catalogDb.ts';
import {
  CUSTOM_SHOP_SENTINEL,
  ShopBranchSelect,
  resolveSelectedShopBranch,
} from './ShopBranchSelect.tsx';
import type {
  AppUsageStats,
  AuthMessageResponse,
  AuthSessionResponse,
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
  onSessionUpgraded?: (token: string, user: AuthUser) => void;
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

type FilterTab = 'all' | 'pending' | 'approved' | 'rejected' | 'suspended' | 'resets';

export function AdminUsersPanel({
  authToken,
  currentUser,
  isOnline,
  onPendingCountChange,
  onSessionUpgraded,
}: AdminUsersPanelProps) {
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [knownBranches, setKnownBranches] = useState<string[]>([]);
  const [appUsage, setAppUsage] = useState<AppUsageStats | null>(null);
  const [connectedDevicesCount, setConnectedDevicesCount] = useState<number>(0);
  const [shopReports, setShopReports] = useState<ShopReportsResponse | null>(null);
  const [showAllEmptyBranches, setShowAllEmptyBranches] = useState(false);
  const [isEphemeralServerless, setIsEphemeralServerless] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [feedback, setFeedback] = useState<{type: 'ok' | 'err'; text: string} | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      return 'unsupported';
    }
    return Notification.permission;
  });

  // Optional live-sync reconnect when online without a token
  const [reconnectPassword, setReconnectPassword] = useState('');
  const [isReconnecting, setIsReconnecting] = useState(false);

  // Add Store User inline form
  const [showAddUser, setShowAddUser] = useState(false);
  const [addFullName, setAddFullName] = useState('');
  const [addStoreBranch, setAddStoreBranch] = useState('');
  const [addCustomBranch, setAddCustomBranch] = useState('');
  const [addUsername, setAddUsername] = useState('');
  const [addEmail, setAddEmail] = useState('');
  const [addPassword, setAddPassword] = useState('');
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

  // Password reset inline state
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [issuedCodeInfo, setIssuedCodeInfo] = useState<{
    username: string;
    code: string;
  } | null>(null);

  // Delete confirmation
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const hasLiveServerAuth = Boolean(isOnline && authToken);

  const persistOfflineSnapshot = useCallback(
    async (
      nextUsers: AuthUser[],
      nextBranches?: string[],
      nextUsage?: AppUsageStats | null,
      nextEphemeral?: boolean,
    ) => {
      const mergedBranches = Array.from(
        new Set([
          ...(nextBranches ?? knownBranches),
          ...nextUsers.map((u) => (u.storeBranch || '').trim()).filter(Boolean),
        ]),
      ).sort((a, b) => a.localeCompare(b));
      setKnownBranches(mergedBranches);
      onPendingCountChange?.(nextUsers.filter((u) => u.status === 'pending').length);
      await saveCachedAdminUsersSnapshot({
        users: nextUsers,
        branches: mergedBranches,
        appUsage: nextUsage !== undefined ? nextUsage : appUsage,
        isEphemeralServerless:
          nextEphemeral !== undefined ? nextEphemeral : isEphemeralServerless,
        cachedAt: new Date().toISOString(),
      });
    },
    [appUsage, isEphemeralServerless, knownBranches, onPendingCountChange],
  );

  const loadUsers = useCallback(async () => {
    setIsLoading(true);
    try {
      const [cached, pendingOps] = await Promise.all([
        getCachedAdminUsersSnapshot(currentUser),
        getPendingAdminOps(),
      ]);
      setUsers(cached.users);
      setKnownBranches(cached.branches);
      setAppUsage(cached.appUsage);
      setConnectedDevicesCount(cached.appUsage?.connectedDevicesCount ?? 0);
      setIsEphemeralServerless(cached.isEphemeralServerless);
      setPendingSyncCount(pendingOps.length);
      onPendingCountChange?.(cached.users.filter((u) => u.status === 'pending').length);

      if (!isOnline || !authToken) {
        return;
      }

      if (pendingOps.length > 0) {
        const syncOutcome = await syncPendingAdminOps();
        setPendingSyncCount(syncOutcome.remainingCount);
        if (syncOutcome.syncedCount > 0) {
          setFeedback({
            type: 'ok',
            text: `Synced ${syncOutcome.syncedCount} offline admin change${syncOutcome.syncedCount === 1 ? '' : 's'} with the server.`,
          });
        } else if (syncOutcome.lastError) {
          setFeedback({type: 'err', text: syncOutcome.lastError});
        }
      }

      const res = await fetch(apiUrl('/api/admin/users'), {
        headers: {
          Authorization: `Bearer ${authToken}`,
          'X-Device-Id': getOrCreateClientDeviceId(),
        },
      });
      const data = await parseJsonSafe<{
        users?: AuthUser[];
        branches?: string[];
        isEphemeralServerless?: boolean;
        appUsage?: AppUsageStats;
        connectedDevicesCount?: number;
        message?: string;
      }>(res);
      if (!data) {
        setFeedback({type: 'err', text: `Server returned HTTP ${res.status} loading users.`});
        return;
      }
      if (!res.ok || !Array.isArray(data.users)) {
        setFeedback({type: 'err', text: data.message || 'Could not load user accounts.'});
        return;
      }
      const nextBranches = Array.isArray(data.branches) ? data.branches : [];
      const nextConnected =
        data.connectedDevicesCount ?? data.appUsage?.connectedDevicesCount ?? 0;
      const nextUsage: AppUsageStats | null = data.appUsage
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
      const nextEphemeral = Boolean(data.isEphemeralServerless);
      setUsers(data.users);
      setKnownBranches(nextBranches);
      setAppUsage(nextUsage);
      setConnectedDevicesCount(nextConnected);
      setIsEphemeralServerless(nextEphemeral);
      onPendingCountChange?.(data.users.filter((u) => u.status === 'pending').length);
      await Promise.all([
        syncUsersStatusesToLocalAuthStore(data.users),
        saveCachedAdminUsersSnapshot({
          users: data.users,
          branches: nextBranches,
          appUsage: nextUsage,
          isEphemeralServerless: nextEphemeral,
          cachedAt: new Date().toISOString(),
        }),
      ]);
      const reports = await getScopedShopReportsData(currentUser, isOnline);
      if (reports) {
        setShopReports(reports);
      }
    } catch {
      const cachedReport = await getScopedShopReportsData(currentUser, false).catch(() => null);
      if (cachedReport) {
        setShopReports(cachedReport);
      }
      setFeedback({
        type: 'err',
        text: 'Server unreachable right now — showing cached offline store records.',
      });
    } finally {
      setIsLoading(false);
    }
  }, [authToken, currentUser, isOnline, onPendingCountChange]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleReconnectLiveSession = async (e: FormEvent) => {
    e.preventDefault();
    if (!isOnline || !reconnectPassword) return;
    setFeedback(null);
    setIsReconnecting(true);
    try {
      const res = await fetch(apiUrl('/api/auth/login'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Id': getOrCreateClientDeviceId(),
        },
        body: JSON.stringify({
          identifier: currentUser.username,
          password: reconnectPassword,
        }),
      });
      const data = await parseJsonSafe<Partial<AuthSessionResponse & AuthMessageResponse>>(res);
      if (!res.ok || !data?.token || !data?.user) {
        setFeedback({type: 'err', text: data?.message || 'Could not reconnect live session.'});
        return;
      }
      setReconnectPassword('');
      onSessionUpgraded?.(data.token, data.user);
      setFeedback({type: 'ok', text: 'Connected to live server sync.'});
    } catch {
      setFeedback({type: 'err', text: 'Server unreachable right now — continuing in offline mode.'});
    } finally {
      setIsReconnecting(false);
    }
  };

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
      // Fall through to legacy textarea copy fallback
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

    setFeedback({type: 'ok', text: `Share signup link: ${shareUrl}`});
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
              ? `Request Demaadi access for ${branchFilter}:`
              : 'Request access to Demaadi using this signup link:',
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

  const applyOfflineQuickStatus = async (user: AuthUser, nextStatus: UserStatus) => {
    const now = new Date().toISOString();
    const updatedUser: AuthUser = {...user, status: nextStatus, updatedAt: now};
    const nextUsers = users.map((u) => (u.id === user.id ? updatedUser : u));
    setUsers(nextUsers);
    await persistOfflineSnapshot(nextUsers);
    await updateRememberedUserStatus(user.username, nextStatus);
    await updateLocalSignupStatus(user.username, nextStatus);
    const queue = await enqueuePendingAdminOp({
      id: `op-${Date.now()}`,
      type: 'update',
      userId: user.id,
      payload: {status: nextStatus},
      createdAt: now,
    });
    setPendingSyncCount(queue.length);
    setFeedback({
      type: 'ok',
      text:
        nextStatus === 'rejected'
          ? `Cancelled and rejected signup for @${user.username} offline (queued to sync when connected).`
          : nextStatus === 'approved'
            ? `Approved and stored @${user.username} offline (queued to sync when connected).`
            : `${user.username} marked ${nextStatus} offline (queued to sync when connected).`,
    });
  };

  const handleQuickStatus = async (user: AuthUser, nextStatus: UserStatus) => {
    setFeedback(null);
    if (!hasLiveServerAuth) {
      await applyOfflineQuickStatus(user, nextStatus);
      return;
    }
    try {
      const res = await fetch(apiUrl(`/api/admin/users/${encodeURIComponent(user.id)}`), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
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
      await Promise.all([
        persistOfflineSnapshot(nextUsers),
        updateRememberedUserStatus(data.user.username, data.user.status),
        updateLocalSignupStatus(data.user.username, data.user.status),
      ]);
      setFeedback({
        type: 'ok',
        text:
          data.user.status === 'rejected'
            ? `Cancelled and rejected signup for @${data.user.username}.`
            : data.user.status === 'approved'
              ? `Approved and stored @${data.user.username} (${data.user.storeBranch || 'Store'}) in the database.`
              : `${data.user.username} is now ${data.user.status}.`,
      });
    } catch {
      await applyOfflineQuickStatus(user, nextStatus);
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

  const applyOfflineEdit = async (userId: string) => {
    const cleanFullName = editFullName.trim();
    const cleanUsername = editUsername.trim().toLowerCase();
    const cleanEmail = editEmail.trim().toLowerCase();
    const cleanBranch = resolveSelectedShopBranch(editStoreBranch, editCustomBranch);
    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(cleanUsername)) {
      setFeedback({type: 'err', text: 'Username must be 3–32 characters.'});
      return;
    }
    const now = new Date().toISOString();
    const nextUsers = users.map((u) =>
      u.id === userId
        ? {
            ...u,
            fullName: cleanFullName,
            username: cleanUsername,
            email: cleanEmail,
            storeBranch: cleanBranch,
            role: editRole,
            status: editStatus,
            updatedAt: now,
          }
        : u,
    );
    setUsers(nextUsers);
    await Promise.all([
      persistOfflineSnapshot(nextUsers),
      updateRememberedUserStatus(cleanUsername, editStatus),
      updateLocalSignupStatus(cleanUsername, editStatus),
    ]);
    const queue = await enqueuePendingAdminOp({
      id: `op-${Date.now()}`,
      type: 'update',
      userId,
      payload: {
        fullName: cleanFullName,
        username: cleanUsername,
        email: cleanEmail,
        storeBranch: cleanBranch,
        role: editRole,
        status: editStatus,
      },
      createdAt: now,
    });
    setPendingSyncCount(queue.length);
    setEditingId(null);
    setFeedback({
      type: 'ok',
      text: `Saved changes for ${cleanUsername} offline (queued to sync when connected).`,
    });
  };

  const handleSaveEdit = async (e: FormEvent, userId: string) => {
    e.preventDefault();
    setFeedback(null);
    const cleanBranch = resolveSelectedShopBranch(editStoreBranch, editCustomBranch);
    if (!hasLiveServerAuth) {
      await applyOfflineEdit(userId);
      return;
    }
    try {
      const res = await fetch(apiUrl(`/api/admin/users/${encodeURIComponent(userId)}`), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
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
      await Promise.all([
        persistOfflineSnapshot(nextUsers),
        updateRememberedUserStatus(data.user.username, data.user.status),
        updateLocalSignupStatus(data.user.username, data.user.status),
      ]);
      setEditingId(null);
      setFeedback({type: 'ok', text: `Saved changes for ${data.user.username}.`});
    } catch {
      await applyOfflineEdit(userId);
    }
  };

  const applyOfflinePasswordReset = async (user: AuthUser) => {
    const now = new Date().toISOString();
    const nextUsers = users.map((u) =>
      u.id === user.id ? {...u, adminResetRequested: false, updatedAt: now} : u,
    );
    setUsers(nextUsers);
    await Promise.all([
      persistOfflineSnapshot(nextUsers),
      saveSignedUpUserCredentials(
        {
          id: user.id,
          username: user.username,
          email: user.email,
          fullName: user.fullName,
          storeBranch: user.storeBranch,
          role: user.role,
          status: user.status,
          createdAt: user.createdAt,
        },
        resetPasswordValue,
      ),
    ]);
    const queue = await enqueuePendingAdminOp({
      id: `op-${Date.now()}`,
      type: 'reset_password',
      userId: user.id,
      payload: {newPassword: resetPasswordValue},
      createdAt: now,
    });
    setPendingSyncCount(queue.length);
    setResetUserId(null);
    setResetPasswordValue('');
    setFeedback({
      type: 'ok',
      text: `Password reset for ${user.username} saved offline (queued to sync when connected).`,
    });
  };

  const handleSetDirectPassword = async (e: FormEvent, user: AuthUser) => {
    e.preventDefault();
    setFeedback(null);
    if (resetPasswordValue.length < 8) {
      setFeedback({type: 'err', text: 'New password must be at least 8 characters.'});
      return;
    }
    if (!hasLiveServerAuth) {
      await applyOfflinePasswordReset(user);
      return;
    }
    try {
      const res = await fetch(apiUrl(`/api/admin/users/${encodeURIComponent(user.id)}/reset-password`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({newPassword: resetPasswordValue}),
      });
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
      await Promise.all([
        persistOfflineSnapshot(nextUsers),
        saveSignedUpUserCredentials(
          {
            id: data.user.id,
            username: data.user.username,
            email: data.user.email,
            fullName: data.user.fullName,
            storeBranch: data.user.storeBranch,
            role: data.user.role,
            status: data.user.status,
            createdAt: data.user.createdAt,
          },
          resetPasswordValue,
        ),
      ]);
      setResetUserId(null);
      setResetPasswordValue('');
      setFeedback({type: 'ok', text: `Password updated for ${user.username}.`});
    } catch {
      await applyOfflinePasswordReset(user);
    }
  };

  const handleIssueRecoveryCode = async (user: AuthUser) => {
    setFeedback(null);
    if (!hasLiveServerAuth) {
      setFeedback({
        type: 'err',
        text: 'Connect to live server sync to issue a one-time recovery code, or set a direct password offline.',
      });
      return;
    }
    try {
      const res = await fetch(apiUrl(`/api/admin/users/${encodeURIComponent(user.id)}/reset-password`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({generateRecoveryCode: true}),
      });
      const data = await parseJsonSafe<{
        recoveryCode?: string;
        user?: AuthUser;
        message?: string;
      }>(res);
      if (!data) {
        setFeedback({
          type: 'err',
          text: `Server returned HTTP ${res.status} generating recovery code.`,
        });
        return;
      }
      if (!res.ok || !data.recoveryCode) {
        setFeedback({type: 'err', text: data.message || 'Could not generate recovery code.'});
        return;
      }
      if (data.user) {
        const nextUsers = users.map((u) => (u.id === data.user!.id ? data.user! : u));
        setUsers(nextUsers);
        await persistOfflineSnapshot(nextUsers);
      }
      setIssuedCodeInfo({username: user.username, code: data.recoveryCode});
      setResetUserId(null);
    } catch {
      setFeedback({type: 'err', text: 'Failed to generate recovery code.'});
    }
  };

  const applyOfflineDeleteUser = async (user: AuthUser) => {
    const now = new Date().toISOString();
    const nextUsers = users.filter((u) => u.id !== user.id);
    setUsers(nextUsers);
    await Promise.all([
      persistOfflineSnapshot(nextUsers),
      removeUserFromLocalAuthStore(user.username),
    ]);
    const queue = await enqueuePendingAdminOp({
      id: `op-${Date.now()}`,
      type: 'delete',
      userId: user.id,
      createdAt: now,
    });
    setPendingSyncCount(queue.length);
    setConfirmDeleteId(null);
    setFeedback({
      type: 'ok',
      text: `Deleted ${user.username} offline (queued to sync when connected).`,
    });
  };

  const handleDeleteUser = async (user: AuthUser) => {
    setFeedback(null);
    if (!hasLiveServerAuth) {
      await applyOfflineDeleteUser(user);
      return;
    }
    try {
      const res = await fetch(apiUrl(`/api/admin/users/${encodeURIComponent(user.id)}`), {
        method: 'DELETE',
        headers: {Authorization: `Bearer ${authToken}`},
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
      await Promise.all([
        persistOfflineSnapshot(nextUsers),
        removeUserFromLocalAuthStore(user.username),
      ]);
      setConfirmDeleteId(null);
      setFeedback({type: 'ok', text: `Deleted account ${user.username}.`});
    } catch {
      await applyOfflineDeleteUser(user);
    }
  };

  const applyOfflineCreateUser = async () => {
    const cleanFullName = addFullName.trim();
    const cleanBranch = resolveSelectedShopBranch(addStoreBranch, addCustomBranch);
    const cleanUsername = addUsername.trim().toLowerCase();
    const cleanEmail = addEmail.trim().toLowerCase();
    if (cleanBranch.length < 2) {
      setFeedback({type: 'err', text: 'Please select a shop or add a store name.'});
      return;
    }
    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(cleanUsername)) {
      setFeedback({
        type: 'err',
        text: 'Username must be 3–32 characters (letters, numbers, ., _, -).',
      });
      return;
    }
    if (
      users.some(
        (u) =>
          u.username.toLowerCase() === cleanUsername ||
          (cleanEmail && u.email && u.email.toLowerCase() === cleanEmail),
      )
    ) {
      setFeedback({type: 'err', text: 'A user with that username or email already exists.'});
      return;
    }
    const now = new Date().toISOString();
    const tempId = `offline-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const newUser: AuthUser = {
      id: tempId,
      username: cleanUsername,
      email: cleanEmail,
      fullName: cleanFullName,
      storeBranch: cleanBranch,
      role: addRole,
      status: addStatus,
      createdAt: now,
      updatedAt: now,
      signInCount: 0,
      useCount: 0,
    };
    const nextUsers = [newUser, ...users];
    setUsers(nextUsers);
    await Promise.all([
      persistOfflineSnapshot(nextUsers),
      saveSignedUpUserCredentials(
        {
          id: newUser.id,
          username: newUser.username,
          email: newUser.email,
          fullName: newUser.fullName,
          storeBranch: newUser.storeBranch,
          role: newUser.role,
          status: newUser.status,
          createdAt: newUser.createdAt,
        },
        addPassword,
      ),
    ]);
    const queue = await enqueuePendingAdminOp({
      id: `op-${Date.now()}`,
      type: 'create',
      tempId,
      payload: {
        fullName: cleanFullName,
        storeBranch: cleanBranch,
        username: cleanUsername,
        email: cleanEmail,
        password: addPassword,
        role: addRole,
        status: addStatus,
      },
      createdAt: now,
    });
    setPendingSyncCount(queue.length);
    setFeedback({
      type: 'ok',
      text: `Added @${newUser.username} (${cleanBranch || 'Store'}) offline — queued to sync when connected.`,
    });
    setAddFullName('');
    setAddStoreBranch('');
    setAddCustomBranch('');
    setAddUsername('');
    setAddEmail('');
    setAddPassword('');
    setShowAddUser(false);
  };

  const handleCreateStoreUser = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const cleanBranch = resolveSelectedShopBranch(addStoreBranch, addCustomBranch);
    if (cleanBranch.length < 2) {
      setFeedback({type: 'err', text: 'Please select a shop or add a store name.'});
      return;
    }
    if (addPassword.length < 8) {
      setFeedback({type: 'err', text: 'Password must be at least 8 characters.'});
      return;
    }
    setIsCreatingUser(true);
    if (!hasLiveServerAuth) {
      try {
        await applyOfflineCreateUser();
      } finally {
        setIsCreatingUser(false);
      }
      return;
    }
    try {
      const res = await fetch(apiUrl('/api/admin/users'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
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
        return;
      }
      if (!res.ok || !data.user) {
        setFeedback({type: 'err', text: data.message || 'Could not create store user.'});
        return;
      }
      const nextUsers = [data.user, ...users];
      setUsers(nextUsers);
      await Promise.all([
        persistOfflineSnapshot(nextUsers),
        saveSignedUpUserCredentials(
          {
            id: data.user.id,
            username: data.user.username,
            email: data.user.email,
            fullName: data.user.fullName,
            storeBranch: data.user.storeBranch,
            role: data.user.role,
            status: data.user.status,
            createdAt: data.user.createdAt,
          },
          addPassword,
        ),
      ]);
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
    } catch {
      await applyOfflineCreateUser();
    } finally {
      setIsCreatingUser(false);
    }
  };

  const pendingCount = users.filter((u) => u.status === 'pending').length;
  const remindedPendingUsers = users
    .filter(
      (u) =>
        u.status === 'pending' &&
        ((u.reminderCount ?? 0) > 0 || Boolean(u.lastReminderAt)),
    )
    .sort((a, b) =>
      (b.lastReminderAt || b.updatedAt || b.createdAt).localeCompare(
        a.lastReminderAt || a.updatedAt || a.createdAt,
      ),
    );
  const approvedCount = users.filter((u) => u.status === 'approved').length;
  const rejectedCount = users.filter((u) => u.status === 'rejected').length;
  const suspendedCount = users.filter((u) => u.status === 'suspended').length;
  const activeDirectoryCount = users.filter((u) => u.status !== 'rejected').length;
  const resetCount = users.filter((u) => u.adminResetRequested).length;

  const handleEnableBrowserAlerts = async () => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
    try {
      const perm = await Notification.requestPermission();
      setNotificationPermission(perm);
    } catch {
      // Ignore browser notification permission restrictions
    }
  };

  // Build store branch summary counts (exclude rejected signups)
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
    if (filter === 'approved' && u.status !== 'approved') return false;
    if (filter === 'rejected' && u.status !== 'rejected') return false;
    if (filter === 'suspended' && u.status !== 'suspended') return false;
    if (filter === 'resets' && !u.adminResetRequested) return false;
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

  return (
    <div className="space-y-4 pb-6">
      {/* Header & Shared Signup Link */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-bold text-slate-900">
              <ShieldCheck className="h-5 w-5 text-[#C8161D]" />
              <span>Admin User Control</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Store user records, branch approvals, sign-in history, password resets, and access control
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAddUser((prev) => !prev)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#C8161D] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#a91218] whitespace-nowrap"
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span>{showAddUser ? 'Close Form' : 'Add Store User'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleShareSignupLink()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#8FCBFF] bg-[#EAF5FF] px-3 py-1.5 text-xs font-bold text-[#0B4A8A] hover:bg-sky-100 whitespace-nowrap"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span>Share Signup Link</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopySignupLink()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-100 whitespace-nowrap"
            >
              {copiedInvite ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  <span>Copied Link</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Link</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={isLoading}
              onClick={() => void loadUsers()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#040D1E] px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>{hasLiveServerAuth ? 'Refresh' : 'Reload Cache'}</span>
            </button>
          </div>
        </div>

        {/* Summary Counters */}
        <div className="mt-4 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 sm:grid-cols-6">
          <div>
            <p className="text-[11px] font-medium text-slate-500">No. of Users</p>
            <p
              title="Unique devices / MAC addresses connected"
              className="font-mono text-base font-bold text-[#0B1220]"
            >
              {appUsage || connectedDevicesCount > 0
                ? (appUsage?.connectedDevicesCount ?? connectedDevicesCount).toLocaleString()
                : '—'}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-medium text-slate-500">Pending</p>
            <p className="font-mono text-base font-bold text-amber-700">{pendingCount}</p>
          </div>
          <div>
            <p className="text-[11px] font-medium text-slate-500">Approved</p>
            <p className="font-mono text-base font-bold text-emerald-700">{approvedCount}</p>
          </div>
          <div>
            <p className="text-[11px] font-medium text-slate-500">Suspended</p>
            <p className="font-mono text-base font-bold text-red-700">{suspendedCount}</p>
          </div>
          <div>
            <p className="text-[11px] font-medium text-slate-500">Resets</p>
            <p className="font-mono text-base font-bold text-[#0B63B8]">{resetCount}</p>
          </div>
          <div>
            <p className="text-[11px] font-medium text-slate-500">App Uses</p>
            <p className="font-mono text-base font-bold text-[#C8161D]">
              {appUsage ? appUsage.totalUses.toLocaleString() : '—'}
            </p>
          </div>
        </div>
      </section>

      {remindedPendingUsers.length > 0 && (
        <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 shrink-0 text-[#C8161D]" />
              <h3 className="font-display text-sm font-bold text-amber-950">
                Pushed Approval Reminders ({remindedPendingUsers.length})
              </h3>
            </div>
            {notificationPermission === 'default' && (
              <button
                type="button"
                onClick={() => void handleEnableBrowserAlerts()}
                className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-950 hover:bg-amber-100"
              >
                Enable Browser Alerts
              </button>
            )}
          </div>
          <ul className="mt-2.5 space-y-2">
            {remindedPendingUsers.map((ru) => (
              <li
                key={`rem-${ru.id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-white px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-bold text-slate-900">
                      {ru.fullName || ru.username}
                    </span>
                    <span className="font-mono text-[11px] text-slate-600">
                      @{ru.username}
                    </span>
                    {ru.storeBranch && (
                      <span className="rounded bg-[#EAF5FF] px-1.5 py-0.5 text-[10px] font-bold text-[#0B4A8A]">
                        {ru.storeBranch}
                      </span>
                    )}
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-900 uppercase">
                      Reminder ×{Math.max(1, ru.reminderCount ?? 1)}
                    </span>
                    {ru.lastReminderAt && (
                      <span className="text-[11px] text-slate-500">
                        · {formatRecordTimestamp(ru.lastReminderAt)}
                      </span>
                    )}
                  </div>
                  {ru.reminderNote && (
                    <p className="mt-0.5 text-[11px] font-medium text-amber-900">
                      Note: &ldquo;{ru.reminderNote}&rdquo;
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleQuickStatus(ru, 'approved')}
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-[11px] font-bold text-white hover:bg-emerald-700"
                  >
                    <UserCheck className="h-3 w-3" />
                    <span>Approve</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleQuickStatus(ru, 'rejected')}
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-red-600 px-2.5 text-[11px] font-bold text-white hover:bg-red-700"
                  >
                    <X className="h-3 w-3" />
                    <span>Cancel</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!hasLiveServerAuth && (
        <div className="space-y-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          <div className="flex items-start gap-2.5">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <div>
              <p className="font-bold">
                {isOnline
                  ? 'Offline Admin Mode (Cached Store Records)'
                  : 'Offline Admin Mode Active'}
              </p>
              <p className="mt-0.5 leading-relaxed text-amber-900">
                You can view, add, approve, edit, reset passwords, or delete store user records
                offline.
                {pendingSyncCount > 0
                  ? ` ${pendingSyncCount} offline change${pendingSyncCount === 1 ? '' : 's'} queued to sync automatically.`
                  : ' Any changes made offline will sync automatically once connected.'}
              </p>
            </div>
          </div>

          {isOnline && !authToken && onSessionUpgraded && (
            <form
              onSubmit={(e) => void handleReconnectLiveSession(e)}
              className="flex flex-wrap items-center gap-2 border-t border-amber-200/80 pt-2.5"
            >
              <input
                type="password"
                value={reconnectPassword}
                onChange={(e) => setReconnectPassword(e.target.value)}
                placeholder={`Enter password for @${currentUser.username} to sync live`}
                className="h-9 min-w-[200px] flex-1 rounded-xl border border-amber-300 bg-white px-3 text-xs text-slate-900 focus:border-[#C8161D] focus:outline-none"
              />
              <button
                type="submit"
                disabled={isReconnecting || !reconnectPassword}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#040D1E] px-3 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isReconnecting ? 'animate-spin' : ''}`} />
                <span>{isReconnecting ? 'Syncing...' : 'Sync Live Now'}</span>
              </button>
            </form>
          )}
        </div>
      )}

      {isEphemeralServerless && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          <div>
            <p className="font-bold">Shared Cloud Database Sync Needed on Vercel</p>
            <p className="mt-0.5 leading-relaxed text-amber-900">
              Your deployment is currently saving users only in temporary container storage. To see
              store sign-ups across all devices and deployments, add{' '}
              <span className="font-mono font-semibold">GITHUB_TOKEN</span> +{' '}
              <span className="font-mono font-semibold">GITHUB_REPO</span> (or{' '}
              <span className="font-mono font-semibold">KV_REST_API_URL</span> +{' '}
              <span className="font-mono font-semibold">KV_REST_API_TOKEN</span>) in Vercel
              Environment Variables.
            </p>
          </div>
        </div>
      )}

      {showAddUser && (
        <form
          onSubmit={(e) => void handleCreateStoreUser(e)}
          className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5"
        >
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-bold text-slate-900">
              Add Store User Record
            </h3>
            <button
              type="button"
              onClick={() => setShowAddUser(false)}
              className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <input
              type="text"
              required
              value={addFullName}
              onChange={(e) => setAddFullName(e.target.value)}
              placeholder="Full Name (e.g. Kwame Mensah)"
              className="h-10 rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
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
              type="text"
              required
              value={addUsername}
              onChange={(e) => setAddUsername(e.target.value)}
              placeholder="Username (e.g. kwame.m)"
              className="h-10 rounded-xl border border-slate-300 bg-slate-50 px-3 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
            />
            <input
              type="email"
              value={addEmail}
              onChange={(e) => setAddEmail(e.target.value)}
              placeholder="Recovery Email (optional)"
              className="h-10 rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
            />
            <input
              type="password"
              required
              minLength={8}
              value={addPassword}
              onChange={(e) => setAddPassword(e.target.value)}
              placeholder="Initial password (min 8 chars)"
              className="h-10 rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={addRole}
                onChange={(e) => setAddRole(e.target.value as UserRole)}
                className="h-10 rounded-xl border border-slate-300 bg-slate-50 px-2.5 text-xs font-bold text-slate-900"
              >
                <option value="user">Store User</option>
                <option value="admin">Admin</option>
              </select>
              <select
                value={addStatus}
                onChange={(e) => setAddStatus(e.target.value as UserStatus)}
                className="h-10 rounded-xl border border-slate-300 bg-slate-50 px-2.5 text-xs font-bold text-slate-900"
              >
                <option value="approved">Approved</option>
                <option value="pending">Pending</option>
              </select>
            </div>
          </div>
          <button
            type="submit"
            disabled={isCreatingUser}
            className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#C8161D] px-4 text-xs font-bold text-white hover:bg-[#a91218] disabled:opacity-60"
          >
            <UserPlus className="h-4 w-4" />
            <span>{isCreatingUser ? 'Saving Store User...' : 'Save Store User Record'}</span>
          </button>
        </form>
      )}

      {feedback && (
        <div
          className={`rounded-2xl border px-4 py-3 text-xs font-semibold ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {issuedCodeInfo && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#8FCBFF] bg-[#EAF5FF] px-4 py-3 text-xs text-[#0B4A8A]">
          <div>
            <p className="font-bold">
              One-Time Recovery Code for {issuedCodeInfo.username} (valid 30 mins):
            </p>
            <p className="mt-1 font-mono text-base font-extrabold tracking-widest text-[#0B1220]">
              {issuedCodeInfo.code}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIssuedCodeInfo(null)}
            className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-sky-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Shop-Wise Reports & Company Breakdown */}
      {shopReports && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-2 font-display text-sm font-bold text-slate-900">
                <Building2 className="h-4 w-4 text-[#0B63B8]" />
                <span>Shop-Wise Reports &amp; Activity</span>
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                {shopReports.companyTotalBranchesActive} active shop
                {shopReports.companyTotalBranchesActive === 1 ? '' : 's'} ·{' '}
                {shopReports.companyTotalLookups.toLocaleString()} company lookups ·{' '}
                {shopReports.companyTotalBarcodesLinked.toLocaleString()} barcodes linked
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAllEmptyBranches((prev) => !prev)}
              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
            >
              {showAllEmptyBranches ? 'Active Shops Only' : 'Show All Branches'}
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

            const selectedShopSummary =
              branchFilter !== 'all'
                ? shopReports.shops.find(
                    (s) => s.storeBranch.toLowerCase() === branchFilter.toLowerCase(),
                  )
                : null;

            return (
              <div className="mt-3 space-y-3">
                {visibleShops.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No shop lookup or sign-in activity recorded yet.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {visibleShops.slice(0, showAllEmptyBranches ? 60 : 20).map((shop) => {
                      const isSelected =
                        branchFilter !== 'all' &&
                        shop.storeBranch.toLowerCase() === branchFilter.toLowerCase();
                      return (
                        <button
                          key={shop.storeBranch}
                          type="button"
                          onClick={() =>
                            setBranchFilter(isSelected ? 'all' : shop.storeBranch)
                          }
                          className={`rounded-xl border p-3 text-left transition-colors ${
                            isSelected
                              ? 'border-[#0B63B8] bg-[#EAF5FF]'
                              : 'border-slate-200 bg-slate-50/70 hover:bg-slate-100'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-extrabold text-slate-900">
                              {shop.storeBranch}
                            </span>
                            <span className="shrink-0 font-mono text-[11px] font-bold text-[#0B63B8]">
                              {shop.approvedUserCount}/{shop.userCount} staff
                            </span>
                          </div>
                          <div className="mt-1.5 grid grid-cols-4 gap-1 text-[11px] text-slate-600">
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

                {selectedShopSummary && (
                  <div className="rounded-xl border border-[#8FCBFF] bg-[#EAF5FF]/50 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-extrabold text-[#0B4A8A]">
                        Recent Lookups Entered at {selectedShopSummary.storeBranch}
                      </p>
                      <button
                        type="button"
                        onClick={() => setBranchFilter('all')}
                        className="text-[11px] font-bold text-[#0B63B8] hover:underline"
                      >
                        Clear Shop Filter
                      </button>
                    </div>
                    {selectedShopSummary.recentLookups.length === 0 ? (
                      <p className="mt-1.5 text-xs text-slate-600">
                        No recent item lookups recorded for this shop yet.
                      </p>
                    ) : (
                      <ul className="mt-2 divide-y divide-sky-200/70 rounded-lg border border-sky-200 bg-white">
                        {selectedShopSummary.recentLookups.slice(0, 10).map((entry) => (
                          <li
                            key={entry.id}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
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
                              </p>
                            </div>
                            <div className="shrink-0 text-right">
                              <p className="font-mono font-bold text-[#C8161D]">
                                {entry.sellingPrice || '—'}
                              </p>
                              <p className="text-[10px] text-slate-500">
                                Qty {entry.shopQty || '0'}
                              </p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
        </section>
      )}

      {/* Store Branches & Status Filters */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        {storeBranchEntries.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-2 border-b border-slate-100 pb-3">
            <label
              htmlFor="admin-shop-filter"
              className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 uppercase"
            >
              <Building2 className="h-3.5 w-3.5 text-[#0B63B8]" />
              <span>Filter Shop:</span>
            </label>
            <select
              id="admin-shop-filter"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="h-9 min-w-[200px] flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs font-bold text-slate-900 focus:border-[#0B63B8] focus:bg-white focus:outline-none"
            >
              <option value="all">All Shops ({activeDirectoryCount} accounts)</option>
              {storeBranchEntries.map(([branch, count]) => (
                <option key={branch} value={branch}>
                  {branch} ({count})
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['all', `All (${activeDirectoryCount})`],
              ['pending', `Pending (${pendingCount})`],
              ['approved', `Approved (${approvedCount})`],
              ...(rejectedCount > 0 || filter === 'rejected'
                ? ([['rejected', `Rejected (${rejectedCount})`]] as Array<[FilterTab, string]>)
                : []),
              ['suspended', `Suspended (${suspendedCount})`],
              ['resets', `Reset Requests (${resetCount})`],
            ] as Array<[FilterTab, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded-xl px-3 py-1.5 text-xs font-bold transition-colors whitespace-nowrap ${
                filter === key
                  ? 'bg-[#C8161D] text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Filter by name, store branch, username, or email..."
            className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pr-3 pl-9 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
          />
        </div>

        {isLoading ? (
          <p className="mt-4 text-xs text-slate-500">Loading store user records...</p>
        ) : filteredUsers.length === 0 ? (
          <p className="mt-4 text-xs text-slate-500">No store user records match this view.</p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-100 border-t border-slate-100">
            {filteredUsers.map((u) => {
              const isSelf = u.id === currentUser.id;
              const isEditing = editingId === u.id;
              const isResetting = resetUserId === u.id;
              const isConfirmDelete = confirmDeleteId === u.id;
              const signInCount = u.signInCount ?? (u.lastLoginAt ? 1 : 0);

              return (
                <li key={u.id} className="py-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="truncate text-sm font-bold text-slate-900">
                          {u.fullName || u.username}
                        </p>
                        {u.storeBranch && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-[#EAF5FF] px-2 py-0.5 text-[10px] font-extrabold text-[#0B4A8A] uppercase">
                            <Building2 className="h-3 w-3" />
                            <span>{u.storeBranch}</span>
                          </span>
                        )}
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold uppercase ${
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
                          <span className="rounded-md bg-slate-900 px-2 py-0.5 text-[10px] font-extrabold text-white uppercase">
                            Admin
                          </span>
                        )}
                        {u.adminResetRequested && (
                          <span className="rounded-md bg-sky-100 px-2 py-0.5 text-[10px] font-extrabold text-sky-800 uppercase">
                            Reset Requested
                          </span>
                        )}
                        {u.status === 'pending' &&
                          ((u.reminderCount ?? 0) > 0 || Boolean(u.lastReminderAt)) && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-950 uppercase">
                              <Bell className="h-3 w-3 text-[#C8161D]" />
                              <span>Reminder ×{Math.max(1, u.reminderCount ?? 1)}</span>
                            </span>
                          )}
                      </div>

                      <p className="mt-0.5 truncate text-xs text-slate-600">
                        <span className="font-mono font-semibold text-slate-800">@{u.username}</span>
                        {u.email ? ` · ${u.email}` : ''}
                      </p>

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3 text-slate-400" />
                          <span>Registered {formatRecordTimestamp(u.createdAt)}</span>
                        </span>
                        {u.status === 'pending' && u.lastReminderAt && (
                          <span className="font-semibold text-amber-900">
                            Reminded {formatRecordTimestamp(u.lastReminderAt)}
                          </span>
                        )}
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
                            {(u.useCount ?? signInCount).toLocaleString()}
                          </strong>{' '}
                          app use{(u.useCount ?? signInCount) === 1 ? '' : 's'}
                        </span>
                      </div>

                      {u.status === 'pending' && u.reminderNote && (
                        <p className="mt-1 text-xs font-medium text-amber-900">
                          Reminder note: {u.reminderNote}
                        </p>
                      )}

                      {u.adminResetRequested && u.resetRequestNote && (
                        <p className="mt-1 text-xs font-medium text-sky-800">
                          Note: {u.resetRequestNote}
                        </p>
                      )}
                    </div>

                    {/* Action Buttons */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {u.status !== 'approved' && (
                        <button
                          type="button"
                          title="Approve and store this account in the database"
                          onClick={() => void handleQuickStatus(u, 'approved')}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-bold text-white hover:bg-emerald-700"
                        >
                          <UserCheck className="h-3.5 w-3.5" />
                          <span>Approve</span>
                        </button>
                      )}

                      {u.status === 'pending' && (
                        <button
                          type="button"
                          title="Cancel and reject this signup"
                          onClick={() => void handleQuickStatus(u, 'rejected')}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-red-600 px-2.5 text-xs font-bold text-white hover:bg-red-700"
                        >
                          <X className="h-3.5 w-3.5" />
                          <span>Cancel</span>
                        </button>
                      )}

                      {u.status === 'approved' && !isSelf && (
                        <button
                          type="button"
                          onClick={() => void handleQuickStatus(u, 'suspended')}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-xs font-bold text-amber-900 hover:bg-amber-100"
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
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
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
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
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
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 text-xs font-semibold text-red-700 hover:bg-red-100"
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
                          className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-900"
                        />
                        <input
                          type="text"
                          required
                          value={editUsername}
                          onChange={(e) => setEditUsername(e.target.value)}
                          placeholder="Username"
                          className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs font-semibold text-slate-900"
                        />
                        <input
                          type="email"
                          value={editEmail}
                          onChange={(e) => setEditEmail(e.target.value)}
                          placeholder="Email"
                          className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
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
                        <div className="grid grid-cols-2 gap-2 sm:col-span-2">
                          <select
                            value={editRole}
                            onChange={(e) => setEditRole(e.target.value as UserRole)}
                            disabled={isSelf}
                            className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold text-slate-900 disabled:opacity-60"
                          >
                            <option value="user">User</option>
                            <option value="admin">Admin</option>
                          </select>
                          <select
                            value={editStatus}
                            onChange={(e) => setEditStatus(e.target.value as UserStatus)}
                            disabled={isSelf}
                            className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold text-slate-900 disabled:opacity-60"
                          >
                            <option value="approved">Approved</option>
                            <option value="pending">Pending</option>
                            <option value="rejected">Rejected</option>
                            <option value="suspended">Suspended</option>
                          </select>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="submit"
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#040D1E] px-3 text-xs font-bold text-white hover:bg-slate-800"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Save User</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="inline-flex h-8 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Inline Admin Password Reset Form */}
                  {isResetting && (
                    <div className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <form
                        onSubmit={(e) => void handleSetDirectPassword(e, u)}
                        className="flex flex-wrap items-center gap-2"
                      >
                        <input
                          type="password"
                          minLength={8}
                          required
                          value={resetPasswordValue}
                          onChange={(e) => setResetPasswordValue(e.target.value)}
                          placeholder="Set new password (min 8 chars)"
                          className="h-9 min-w-[180px] flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                        />
                        <button
                          type="submit"
                          className="inline-flex h-9 items-center gap-1 rounded-lg bg-[#C8161D] px-3 text-xs font-bold text-white hover:bg-[#a91218]"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          <span>Set Password</span>
                        </button>
                      </form>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2">
                        <span className="text-[11px] text-slate-500">
                          Or generate a 30-minute one-time recovery code:
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleIssueRecoveryCode(u)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#8FCBFF] bg-[#EAF5FF] px-3 text-xs font-bold text-[#0B63B8] hover:bg-sky-100"
                        >
                          <span>Generate Recovery Code</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Delete Confirmation */}
                  {isConfirmDelete && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-3">
                      <span className="text-xs font-bold text-red-800">
                        Permanently delete @{u.username}?
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleDeleteUser(u)}
                          className="inline-flex h-8 items-center rounded-lg bg-red-600 px-3 text-xs font-bold text-white hover:bg-red-700"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="inline-flex h-8 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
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
      </section>
    </div>
  );
}
