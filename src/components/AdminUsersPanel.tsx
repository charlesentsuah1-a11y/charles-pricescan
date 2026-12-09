import {type FormEvent, useCallback, useEffect, useState} from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  KeyRound,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import type {AuthUser, UserRole, UserStatus} from '../types/melcom.ts';
import {apiUrl} from '../utils/apiUrl.ts';

interface AdminUsersPanelProps {
  authToken: string;
  currentUser: AuthUser;
  isOnline: boolean;
  onPendingCountChange?: (count: number) => void;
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

type FilterTab = 'all' | 'pending' | 'approved' | 'suspended' | 'resets';

export function AdminUsersPanel({
  authToken,
  currentUser,
  isOnline,
  onPendingCountChange,
}: AdminUsersPanelProps) {
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [feedback, setFeedback] = useState<{type: 'ok' | 'err'; text: string} | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Edit user modal/inline state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editStoreBranch, setEditStoreBranch] = useState('');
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

  const loadUsers = useCallback(async () => {
    if (!isOnline) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const res = await fetch(apiUrl('/api/admin/users'), {
        headers: {Authorization: `Bearer ${authToken}`},
      });
      const data = await parseJsonSafe<{users?: AuthUser[]; message?: string}>(res);
      if (!data) {
        setFeedback({type: 'err', text: `Server returned HTTP ${res.status} loading users.`});
        return;
      }
      if (!res.ok || !Array.isArray(data.users)) {
        setFeedback({type: 'err', text: data.message || 'Could not load user accounts.'});
        return;
      }
      setUsers(data.users);
      onPendingCountChange?.(data.users.filter((u) => u.status === 'pending').length);
    } catch {
      setFeedback({type: 'err', text: 'Network error loading user accounts.'});
    } finally {
      setIsLoading(false);
    }
  }, [authToken, isOnline, onPendingCountChange]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleCopySignupLink = async () => {
    if (typeof window === 'undefined') return;
    const shareUrl = `${window.location.origin}/?mode=signup`;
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

  const handleQuickStatus = async (user: AuthUser, nextStatus: UserStatus) => {
    setFeedback(null);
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
      setUsers((prev) => {
        const updated = prev.map((u) => (u.id === data.user!.id ? data.user! : u));
        onPendingCountChange?.(updated.filter((u) => u.status === 'pending').length);
        return updated;
      });
      setFeedback({
        type: 'ok',
        text: `${data.user.username} is now ${data.user.status}.`,
      });
    } catch {
      setFeedback({type: 'err', text: 'Failed to update user status.'});
    }
  };

  const startEdit = (user: AuthUser) => {
    setEditingId(user.id);
    setEditFullName(user.fullName);
    setEditUsername(user.username);
    setEditEmail(user.email || '');
    setEditStoreBranch(user.storeBranch || '');
    setEditRole(user.role);
    setEditStatus(user.status);
    setResetUserId(null);
    setConfirmDeleteId(null);
  };

  const handleSaveEdit = async (e: FormEvent, userId: string) => {
    e.preventDefault();
    setFeedback(null);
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
          storeBranch: editStoreBranch.trim(),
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
      setUsers((prev) => {
        const updated = prev.map((u) => (u.id === data.user!.id ? data.user! : u));
        onPendingCountChange?.(updated.filter((u) => u.status === 'pending').length);
        return updated;
      });
      setEditingId(null);
      setFeedback({type: 'ok', text: `Saved changes for ${data.user.username}.`});
    } catch {
      setFeedback({type: 'err', text: 'Network error saving user changes.'});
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
      setUsers((prev) => prev.map((u) => (u.id === data.user!.id ? data.user! : u)));
      setResetUserId(null);
      setResetPasswordValue('');
      setFeedback({type: 'ok', text: `Password updated for ${user.username}.`});
    } catch {
      setFeedback({type: 'err', text: 'Failed to reset user password.'});
    }
  };

  const handleIssueRecoveryCode = async (user: AuthUser) => {
    setFeedback(null);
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
        setUsers((prev) => prev.map((u) => (u.id === data.user!.id ? data.user! : u)));
      }
      setIssuedCodeInfo({username: user.username, code: data.recoveryCode});
      setResetUserId(null);
    } catch {
      setFeedback({type: 'err', text: 'Failed to generate recovery code.'});
    }
  };

  const handleDeleteUser = async (user: AuthUser) => {
    setFeedback(null);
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
      setUsers((prev) => {
        const next = prev.filter((u) => u.id !== user.id);
        onPendingCountChange?.(next.filter((u) => u.status === 'pending').length);
        return next;
      });
      setConfirmDeleteId(null);
      setFeedback({type: 'ok', text: `Deleted account ${user.username}.`});
    } catch {
      setFeedback({type: 'err', text: 'Failed to delete user account.'});
    }
  };

  const pendingCount = users.filter((u) => u.status === 'pending').length;
  const approvedCount = users.filter((u) => u.status === 'approved').length;
  const suspendedCount = users.filter((u) => u.status === 'suspended').length;
  const resetCount = users.filter((u) => u.adminResetRequested).length;

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const filteredUsers = users.filter((u) => {
    if (filter === 'pending' && u.status !== 'pending') return false;
    if (filter === 'approved' && u.status !== 'approved') return false;
    if (filter === 'suspended' && u.status !== 'suspended') return false;
    if (filter === 'resets' && !u.adminResetRequested) return false;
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
              Approve shared-link signups, edit details, reset passwords, suspend, or delete users
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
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
                  <span>Copy Signup Link</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={!isOnline || isLoading}
              onClick={() => void loadUsers()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#040D1E] px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Summary Counters */}
        <div className="mt-4 grid grid-cols-4 gap-2 border-t border-slate-100 pt-3">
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
        </div>
      </section>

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

      {/* Filters & Search */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['all', `All (${users.length})`],
              ['pending', `Pending (${pendingCount})`],
              ['approved', `Approved (${approvedCount})`],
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
            placeholder="Filter users by name, username, or email..."
            className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pr-3 pl-9 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
          />
        </div>

        {!isOnline ? (
          <p className="mt-4 text-xs text-amber-700">
            Connect to the internet to manage user accounts and approvals.
          </p>
        ) : isLoading ? (
          <p className="mt-4 text-xs text-slate-500">Loading user accounts...</p>
        ) : filteredUsers.length === 0 ? (
          <p className="mt-4 text-xs text-slate-500">No user accounts match this view.</p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-100 border-t border-slate-100">
            {filteredUsers.map((u) => {
              const isSelf = u.id === currentUser.id;
              const isEditing = editingId === u.id;
              const isResetting = resetUserId === u.id;
              const isConfirmDelete = confirmDeleteId === u.id;

              return (
                <li key={u.id} className="py-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-bold text-slate-900">
                          {u.fullName || u.username}
                        </p>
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
                      </div>

                      <p className="mt-0.5 truncate text-xs text-slate-500">
                        <span className="font-mono font-semibold text-slate-700">@{u.username}</span>
                        {u.storeBranch ? ` · ${u.storeBranch}` : ''}
                        {u.email ? ` · ${u.email}` : ''}
                      </p>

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
                          onClick={() => void handleQuickStatus(u, 'approved')}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-bold text-white hover:bg-emerald-700"
                        >
                          <UserCheck className="h-3.5 w-3.5" />
                          <span>Approve</span>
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
                        <input
                          type="text"
                          value={editStoreBranch}
                          onChange={(e) => setEditStoreBranch(e.target.value)}
                          placeholder="Store / Branch"
                          className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-900"
                        />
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
