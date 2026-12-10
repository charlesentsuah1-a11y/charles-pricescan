import {type FormEvent, useCallback, useEffect, useState} from 'react';
import {
  Bell,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  ScanBarcode,
  Share2,
  ShieldCheck,
  UserCheck,
  UserPlus,
  WifiOff,
} from 'lucide-react';
import {PWAInstallButton} from './PWAInstallButton.tsx';
import {usePWAInstall} from '../hooks/usePWAInstall.ts';
import {apiUrl} from '../utils/apiUrl.ts';
import {executeScanFeedback} from '../utils/scannerFeedback.ts';
import {
  getLatestLocalSignupRecord,
  getRememberedAuthSummary,
  saveLocalSignupRecord,
  updateLocalSignupStatus,
  updateRememberedUserStatus,
  verifyRememberedOfflineLogin,
} from '../db/catalogDb.ts';
import type {
  AuthHistoryCheckResponse,
  AuthMessageResponse,
  AuthSessionResponse,
  AuthStatusResponse,
  AuthUser,
  LocalSignupRecord,
  RememberedAuthSummary,
} from '../types/melcom.ts';

type AuthMode = 'login' | 'signup' | 'recovery';

interface AuthGateProps {
  authStatus: AuthStatusResponse | null;
  isOnline: boolean;
  externalNotice?: string | null;
  onAuthenticated: (
    token: string | null,
    user: AuthUser,
    passwordUsed?: string,
    offlineOnly?: boolean,
  ) => void;
  onBootstrapCompleted: () => void;
}

const SIGNUP_BRANCH_STORAGE_KEY = 'cake_stock_query_signup_branch_v1';
const CUSTOM_BRANCH_VALUE = '__custom__';

function getInitialModeFromUrl(): AuthMode {
  if (typeof window === 'undefined') {
    return 'login';
  }
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode')?.toLowerCase();
  if (mode === 'signup' || params.get('signup') === '1' || params.get('invite') === '1') {
    return 'signup';
  }
  if (mode === 'recovery' || mode === 'reset') {
    return 'recovery';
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

function loadSavedSignupBranch(): string {
  try {
    return (window.localStorage.getItem(SIGNUP_BRANCH_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

function saveSignupBranch(branch: string): void {
  try {
    if (branch) {
      window.localStorage.setItem(SIGNUP_BRANCH_STORAGE_KEY, branch);
    }
  } catch {
    // Ignore storage quota errors
  }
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
  if (typeof AbortController === 'undefined') {
    return fetch(target, init);
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(target, {...init, signal: controller.signal});
  } finally {
    window.clearTimeout(timer);
  }
}

export function AuthGate({
  authStatus,
  isOnline,
  externalNotice,
  onAuthenticated,
  onBootstrapCompleted,
}: AuthGateProps) {
  const [mode, setMode] = useState<AuthMode>(() => getInitialModeFromUrl());
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(externalNotice ?? null);

  // First-run admin setup fields
  const [adminUsername, setAdminUsername] = useState(authStatus?.defaultAdminUsername || 'Admin');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');

  // Login fields
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [rememberedSummary, setRememberedSummary] = useState<RememberedAuthSummary | null>(null);
  const [localSignupRecord, setLocalSignupRecord] = useState<LocalSignupRecord | null>(null);
  const [checkingSignupStatus, setCheckingSignupStatus] = useState(false);

  const {isInstallable, isInstalled, isIOS, isWindows, install} = usePWAInstall();
  const [installPromptMessage, setInstallPromptMessage] = useState<string | null>(null);
  const [approvalBanner, setApprovalBanner] = useState<string | null>(null);
  const [linkShareNotice, setLinkShareNotice] = useState<string | null>(null);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | 'unsupported'>(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      return 'unsupported';
    }
    return Notification.permission;
  });

  // Signup fields (Store Branch applies strictly to signup)
  const [signupFullName, setSignupFullName] = useState('');
  const [signupUsername, setSignupUsername] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupBranchSelection, setSignupBranchSelection] = useState<string>(() => {
    const urlBranch = getInitialBranchFromUrl();
    const localBranch = loadSavedSignupBranch();
    return urlBranch || localBranch || authStatus?.defaultBranch || CUSTOM_BRANCH_VALUE;
  });
  const [signupCustomBranch, setSignupCustomBranch] = useState<string>(() => getInitialBranchFromUrl());
  const [hasEditedBranch, setHasEditedBranch] = useState(false);
  const [signupPassword, setSignupPassword] = useState('');
  const [signupConfirmPassword, setSignupConfirmPassword] = useState('');
  const [signupPendingDone, setSignupPendingDone] = useState(false);

  // Recovery fields
  const [recoveryMethod, setRecoveryMethod] = useState<'email' | 'admin'>('email');
  const [recoveryIdentifier, setRecoveryIdentifier] = useState('');
  const [recoveryNote, setRecoveryNote] = useState('');
  const [recoveryStage, setRecoveryStage] = useState<'request' | 'verify'>('request');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');

  const availableBranches: string[] = [];
  const pushUniqueBranch = (candidate: string | undefined) => {
    const clean = (candidate || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!clean) return;
    if (!availableBranches.some((b) => b.toLowerCase() === clean.toLowerCase())) {
      availableBranches.push(clean);
    }
  };
  const initialUrlBranch = getInitialBranchFromUrl();
  const savedLocalBranch = loadSavedSignupBranch();
  pushUniqueBranch(initialUrlBranch);
  pushUniqueBranch(savedLocalBranch);
  for (const b of authStatus?.availableBranches ?? []) {
    pushUniqueBranch(b);
  }

  useEffect(() => {
    if (authStatus?.defaultAdminUsername) {
      setAdminUsername(authStatus.defaultAdminUsername);
    }
  }, [authStatus?.defaultAdminUsername]);

  // Apply default branch automatically when server branch list arrives (unless user already chose manually)
  useEffect(() => {
    if (hasEditedBranch) return;
    const preferred =
      getInitialBranchFromUrl() ||
      loadSavedSignupBranch() ||
      authStatus?.defaultBranch ||
      authStatus?.availableBranches?.[0] ||
      '';
    if (preferred) {
      setSignupBranchSelection(preferred);
    } else {
      setSignupBranchSelection(CUSTOM_BRANCH_VALUE);
    }
  }, [authStatus?.defaultBranch, authStatus?.availableBranches, hasEditedBranch]);

  useEffect(() => {
    if (externalNotice) {
      setInfoMsg(externalNotice);
    }
  }, [externalNotice]);

  const notifySignupApproved = useCallback((username: string, message?: string) => {
    const cleanText =
      message ||
      `Approved! Your account @${username} has been approved by the administrator. Sign in below.`;
    setApprovalBanner(cleanText);
    setInfoMsg(null);
    setErrorMsg(null);
    setSignupPendingDone(false);
    setLoginIdentifier((prev) => prev || username);
    setMode('login');
    executeScanFeedback();

    if (
      typeof window !== 'undefined' &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted'
    ) {
      try {
        new Notification("CAKE's Stock Query — Account Approved", {
          body: `@${username} has been approved! Open the app to sign in.`,
        });
      } catch {
        // Ignore notification errors in restricted contexts
      }
    }
  }, []);

  // Load remembered previous login & signup history from IndexedDB and auto-check pending approvals online
  useEffect(() => {
    let active = true;
    async function loadLocalAuthHistory() {
      const [remembered, signupRec] = await Promise.all([
        getRememberedAuthSummary(),
        getLatestLocalSignupRecord(),
      ]);
      if (!active) return;
      if (remembered) {
        setRememberedSummary(remembered);
        setLoginIdentifier((prev) => prev || remembered.username);
      }
      if (signupRec) {
        setLocalSignupRecord(signupRec);
        if (signupRec.status === 'pending' && isOnline) {
          try {
            const res = await fetchAuthWithTimeout(
              '/api/auth/signup-status',
              {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({identifier: signupRec.username}),
              },
              4500,
            );
            const {data} = await parseJsonResponse<AuthHistoryCheckResponse>(res);
            if (active && data?.found && data.status && data.status !== signupRec.status) {
              await updateLocalSignupStatus(signupRec.username, data.status);
              setLocalSignupRecord({
                ...signupRec,
                status: data.status,
                updatedAt: new Date().toISOString(),
              });
              if (data.status === 'approved') {
                notifySignupApproved(signupRec.username, data.message);
              }
            }
          } catch {
            // Keep local record if background check fails
          }
        }
      }
    }
    void loadLocalAuthHistory();
    return () => {
      active = false;
    };
  }, [isOnline, notifySignupApproved]);

  // Poll for administrator approval while a signup is pending so the user gets notified automatically
  useEffect(() => {
    if (!isOnline || !localSignupRecord || localSignupRecord.status !== 'pending') {
      return;
    }
    let active = true;
    const pendingUsername = localSignupRecord.username;

    const checkPendingApproval = async () => {
      if (!active || !navigator.onLine) return;
      try {
        const res = await fetchAuthWithTimeout(
          '/api/auth/signup-status',
          {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({identifier: pendingUsername}),
          },
          4500,
        );
        const {data} = await parseJsonResponse<AuthHistoryCheckResponse>(res);
        if (!active || !data?.found || !data.status) return;
        if (data.status !== 'pending') {
          await updateLocalSignupStatus(pendingUsername, data.status);
          setLocalSignupRecord((prev) =>
            prev ? {...prev, status: data.status!, updatedAt: new Date().toISOString()} : prev,
          );
          if (data.status === 'approved') {
            notifySignupApproved(pendingUsername, data.message);
          } else if (data.status === 'suspended') {
            setErrorMsg(data.message || 'Your account is currently suspended.');
            setSignupPendingDone(false);
          }
        }
      } catch {
        // Retry on next interval
      }
    };

    const intervalId = window.setInterval(() => {
      void checkPendingApproval();
    }, 12000);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkPendingApproval();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [isOnline, localSignupRecord, notifySignupApproved]);

  const handleEnableApprovalAlerts = async () => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
    try {
      const perm = await Notification.requestPermission();
      setNotificationPermission(perm);
    } catch {
      // Ignore browser notification permission restrictions
    }
  };

  const handleShareSignupUrl = async () => {
    if (typeof window === 'undefined') return;
    const shareUrl = `${window.location.origin}/?mode=signup`;
    setLinkShareNotice(null);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: "CAKE's Stock Query — Staff Signup",
          text: "Request access to CAKE's Stock Query:",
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
      // Fallback notice below
    }
    setLinkShareNotice(`Share link: ${shareUrl}`);
  };

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setErrorMsg(null);
    setInfoMsg(null);
    setSignupPendingDone(false);
  };

  const handleBootstrapSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (adminPassword.length < 8) {
      setErrorMsg('Admin password must be at least 8 characters.');
      return;
    }
    if (adminPassword !== adminConfirmPassword) {
      setErrorMsg('Admin passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetchAuthWithTimeout(
        '/api/auth/bootstrap-admin',
        {
          method: 'POST',
          credentials: 'include',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            username: adminUsername.trim(),
            email: adminEmail.trim(),
            fullName: 'Administrator',
            password: adminPassword,
          }),
        },
        8000,
      );
      const {data, nonJson} = await parseJsonResponse<
        Partial<AuthSessionResponse & AuthMessageResponse>
      >(res);
      if (nonJson || !data) {
        setErrorMsg(
          `Server API error (HTTP ${res.status}). Ensure /api/auth routes are running on the server.`,
        );
        return;
      }
      if (!res.ok || !data.token || !data.user) {
        setErrorMsg(data.message || 'Could not initialize admin account.');
        return;
      }
      onBootstrapCompleted();
      onAuthenticated(data.token, data.user, adminPassword, false);
    } catch {
      setErrorMsg('Network error while reaching the server to set up the admin account.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (!loginIdentifier.trim() || !loginPassword) {
      setErrorMsg('Enter your username or email and password.');
      return;
    }

    setIsSubmitting(true);
    if (!isOnline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      try {
        const offlineCheck = await verifyRememberedOfflineLogin(
          loginIdentifier.trim(),
          loginPassword,
        );
        if (offlineCheck.ok) {
          onAuthenticated(null, offlineCheck.user, undefined, true);
          return;
        }
        setErrorMsg(offlineCheck.reason);
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    try {
      const res = await fetchAuthWithTimeout(
        '/api/auth/login',
        {
          method: 'POST',
          credentials: 'include',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            identifier: loginIdentifier.trim(),
            password: loginPassword,
          }),
        },
        5500,
      );
      const {data, nonJson} = await parseJsonResponse<
        Partial<AuthSessionResponse & AuthMessageResponse>
      >(res);
      if (nonJson || !data) {
        setErrorMsg(
          `Server authentication endpoint returned HTTP ${res.status}. Please check server API deployment.`,
        );
        return;
      }
      if (!res.ok || !data.token || !data.user) {
        if (data.status === 'pending' || data.status === 'suspended') {
          void updateRememberedUserStatus(loginIdentifier.trim(), data.status);
          void updateLocalSignupStatus(loginIdentifier.trim(), data.status);
        }
        if (data.status === 'pending') {
          setInfoMsg(data.message || 'Your account is awaiting admin approval.');
        } else {
          setErrorMsg(data.message || 'Sign in failed.');
        }
        return;
      }
      onAuthenticated(data.token, data.user, loginPassword, false);
    } catch {
      // Server unreachable / timed out — verify against remembered approved credentials in IndexedDB
      const offlineCheck = await verifyRememberedOfflineLogin(
        loginIdentifier.trim(),
        loginPassword,
      );
      if (offlineCheck.ok) {
        onAuthenticated(null, offlineCheck.user, undefined, true);
        return;
      }
      setErrorMsg(offlineCheck.reason);
    } finally {
      setIsSubmitting(false);
    }
  };

  const resolvedSignupBranch = (
    signupBranchSelection === CUSTOM_BRANCH_VALUE ? signupCustomBranch : signupBranchSelection
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

  const handleSignupSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (resolvedSignupBranch.length < 2) {
      setErrorMsg('Please indicate which store branch you are signing up in.');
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
      const res = await fetchAuthWithTimeout(
        '/api/auth/signup',
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            fullName: signupFullName.trim(),
            username: signupUsername.trim(),
            email: signupEmail.trim(),
            storeBranch: resolvedSignupBranch,
            password: signupPassword,
          }),
        },
        8000,
      );
      const {data, nonJson} = await parseJsonResponse<AuthMessageResponse>(res);
      if (nonJson || !data) {
        setErrorMsg(
          `Server signup endpoint returned HTTP ${res.status}. Please check server API deployment.`,
        );
        return;
      }
      if (!res.ok) {
        if (data.existingAccount && data.status) {
          const cleanUser = signupUsername.trim().toLowerCase() || signupEmail.trim().toLowerCase();
          await saveLocalSignupRecord({
            username: signupUsername.trim() || cleanUser,
            email: signupEmail.trim(),
            fullName: signupFullName.trim(),
            storeBranch: resolvedSignupBranch,
            status: data.status,
          });
          setLocalSignupRecord({
            username: (signupUsername.trim() || cleanUser).toLowerCase(),
            email: signupEmail.trim().toLowerCase(),
            fullName: signupFullName.trim(),
            storeBranch: resolvedSignupBranch,
            status: data.status,
            submittedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
          if (data.status === 'approved') {
            setLoginIdentifier(signupUsername.trim() || signupEmail.trim());
            setMode('login');
            setInfoMsg(data.message);
            return;
          }
          if (data.status === 'pending') {
            setSignupPendingDone(true);
            setInfoMsg(data.message);
            return;
          }
        }
        setErrorMsg(data.message || 'Could not complete registration.');
        return;
      }
      saveSignupBranch(resolvedSignupBranch);
      const nextSignup: LocalSignupRecord = {
        username: signupUsername.trim().toLowerCase(),
        email: signupEmail.trim().toLowerCase(),
        fullName: signupFullName.trim(),
        storeBranch: resolvedSignupBranch,
        status: 'pending',
        submittedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await saveLocalSignupRecord(nextSignup);
      setLocalSignupRecord(nextSignup);
      setSignupBranchSelection(resolvedSignupBranch);
      setSignupCustomBranch('');
      setHasEditedBranch(false);
      onBootstrapCompleted();
      setSignupPendingDone(true);
      setInfoMsg(
        data.message ||
          'Account registered for admin approval. You can sign in once approved.',
      );
      setSignupPassword('');
      setSignupConfirmPassword('');
    } catch {
      setErrorMsg('Unable to reach server to submit signup.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCheckSignupStatus = async (identifier: string) => {
    const clean = identifier.trim();
    if (!clean) return;
    setErrorMsg(null);
    setInfoMsg(null);
    setCheckingSignupStatus(true);
    try {
      const res = await fetchAuthWithTimeout(
        '/api/auth/signup-status',
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({identifier: clean}),
        },
        6000,
      );
      const {data, nonJson} = await parseJsonResponse<AuthHistoryCheckResponse>(res);
      if (nonJson || !data) {
        setErrorMsg(`Server status check returned HTTP ${res.status}.`);
        return;
      }
      if (data.found && data.status) {
        await updateLocalSignupStatus(clean, data.status);
        setLocalSignupRecord((prev) =>
          prev ? {...prev, status: data.status!, updatedAt: new Date().toISOString()} : prev,
        );
        if (data.status === 'approved') {
          notifySignupApproved(clean, data.message);
          return;
        }
        if (data.status === 'suspended') {
          setErrorMsg(data.message);
          return;
        }
        setInfoMsg(data.message);
      } else {
        setInfoMsg(data.message);
      }
    } catch {
      setErrorMsg('Cannot check signup status while offline.');
    } finally {
      setCheckingSignupStatus(false);
    }
  };

  const handleRequestRecovery = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (!recoveryIdentifier.trim()) {
      setErrorMsg('Enter your username or registered email address.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetchAuthWithTimeout(
        '/api/auth/forgot-password',
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            identifier: recoveryIdentifier.trim(),
            mode: recoveryMethod,
            note: recoveryNote.trim(),
          }),
        },
        8000,
      );
      const {data, nonJson} = await parseJsonResponse<AuthMessageResponse>(res);
      if (nonJson || !data) {
        setErrorMsg(`Server recovery endpoint returned HTTP ${res.status}.`);
        return;
      }
      if (!res.ok) {
        setErrorMsg(data.message || 'Could not submit recovery request.');
        return;
      }
      setInfoMsg(data.message);
      setRecoveryStage('verify');
    } catch {
      setErrorMsg('Unable to reach server for recovery request.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCompleteRecovery = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (resetNewPassword.length < 8) {
      setErrorMsg('New password must be at least 8 characters.');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setErrorMsg('New passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetchAuthWithTimeout(
        '/api/auth/reset-password',
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            identifier: recoveryIdentifier.trim(),
            recoveryCode: recoveryCode.trim().toUpperCase(),
            newPassword: resetNewPassword,
          }),
        },
        8000,
      );
      const {data, nonJson} = await parseJsonResponse<AuthMessageResponse>(res);
      if (nonJson || !data) {
        setErrorMsg(`Server password reset endpoint returned HTTP ${res.status}.`);
        return;
      }
      if (!res.ok) {
        setErrorMsg(data.message || 'Invalid or expired recovery code.');
        return;
      }
      setInfoMsg(data.message);
      setRecoveryCode('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setRecoveryStage('request');
      setMode('login');
    } catch {
      setErrorMsg('Unable to reach server to reset password.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const bootstrapRequired = Boolean(authStatus?.bootstrapRequired);

  return (
    <div className="min-h-screen-safe flex w-full flex-col bg-[#F6F7F9] text-[#0B1220]">
      {/* Brand Header */}
      <header className="bg-[#C8161D] px-4 py-3 text-white shadow-sm sm:px-6">
        <div className="mx-auto flex max-w-md items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/15">
              <ScanBarcode className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-base font-bold tracking-tight sm:text-lg">
                CAKE&apos;s Stock Query
              </h1>
              <p className="text-[11px] text-white/85">Authorized Access Gate</p>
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

      {/* Main Centered Auth Card */}
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-6">
        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
          {bootstrapRequired ? (
            <>
              <div className="mb-5">
                <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-[#FFF7DA] text-[#8C4A0B]">
                  <ShieldCheck className="h-6 w-6" />
                </div>
                <h2 className="font-display text-xl font-bold text-slate-900">
                  Initialize Admin Account
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Set the initial administrator credentials (e.g.{' '}
                  <span className="font-semibold text-slate-800">Admin</span>) to lock access and
                  approve staff signups, or configure{' '}
                  <span className="font-mono font-semibold text-slate-800">ADMIN_PASSWORD</span> in
                  server secrets to override any saved admin password.
                </p>
              </div>

              {errorMsg && (
                <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-700">
                  {errorMsg}
                </div>
              )}

              <form onSubmit={handleBootstrapSubmit} className="space-y-3.5">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Admin Username
                  </label>
                  <input
                    type="text"
                    required
                    value={adminUsername}
                    onChange={(e) => setAdminUsername(e.target.value)}
                    placeholder="Admin"
                    className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Admin Recovery Email (Optional)
                  </label>
                  <input
                    type="email"
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                    placeholder="admin@company.com"
                    className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Admin Password
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      placeholder="Enter admin password (min 8 chars)"
                      className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 pr-11 pl-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Confirm Admin Password
                  </label>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={adminConfirmPassword}
                    onChange={(e) => setAdminConfirmPassword(e.target.value)}
                    placeholder="Re-enter admin password"
                    className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#C8161D] px-4 text-sm font-bold text-white transition-colors hover:bg-[#a91218] disabled:opacity-60"
                >
                  <ShieldCheck className="h-4 w-4" />
                  <span>{isSubmitting ? 'Creating Admin...' : 'Claim Admin & Continue'}</span>
                </button>
              </form>
            </>
          ) : (
            <>
              {/* Mode Switcher Tabs */}
              <div className="mb-5 grid grid-cols-3 gap-1 rounded-2xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`flex h-9 items-center justify-center gap-1 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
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
                  className={`flex h-9 items-center justify-center gap-1 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
                    mode === 'signup'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>Sign Up</span>
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('recovery')}
                  className={`flex h-9 items-center justify-center gap-1 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
                    mode === 'recovery'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>Recover</span>
                </button>
              </div>

              {approvalBanner && (
                <div className="mb-4 flex items-start gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-900">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  <span>{approvalBanner}</span>
                </div>
              )}

              {errorMsg && (
                <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-700">
                  {errorMsg}
                </div>
              )}

              {infoMsg && (
                <div className="mb-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
                  <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <span>{infoMsg}</span>
                </div>
              )}

              {mode === 'login' && (
                <form onSubmit={handleLoginSubmit} className="space-y-3.5">
                  <div>
                    <h2 className="font-display text-lg font-bold text-slate-900">
                      Sign In to CAKE&apos;s Stock Query
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Only administrator-approved accounts can access scanner &amp; database tools.
                    </p>
                    {rememberedSummary && (
                      <p className="mt-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-900">
                        Remembered login:{' '}
                        <span className="font-mono font-bold">@{rememberedSummary.username}</span>
                        {rememberedSummary.hasOfflineVerifier
                          ? ' — offline sign-in ready on this device.'
                          : ' — previously signed in here.'}
                      </p>
                    )}
                    {!rememberedSummary && localSignupRecord?.status === 'pending' && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                        <span>
                          Pending signup:{' '}
                          <span className="font-mono font-bold">@{localSignupRecord.username}</span>
                        </span>
                        <button
                          type="button"
                          disabled={checkingSignupStatus || !isOnline}
                          onClick={() =>
                            void handleCheckSignupStatus(localSignupRecord.username)
                          }
                          className="shrink-0 rounded-md border border-amber-300 bg-white px-2 py-0.5 font-bold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                        >
                          {checkingSignupStatus ? 'Checking...' : 'Check Status'}
                        </button>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-700">
                      Username or Email
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="username"
                      value={loginIdentifier}
                      onChange={(e) => setLoginIdentifier(e.target.value)}
                      placeholder="Username (e.g. Admin) or email"
                      className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-700">Password</label>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="current-password"
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        placeholder="Enter password"
                        className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 pr-11 pl-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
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

                  <div className="flex items-center justify-between pt-1 text-xs">
                    <button
                      type="button"
                      onClick={() => switchMode('recovery')}
                      className="font-semibold text-[#C8161D] hover:underline"
                    >
                      Forgot password?
                    </button>
                    <button
                      type="button"
                      onClick={() => switchMode('signup')}
                      className="font-semibold text-slate-600 hover:text-slate-900"
                    >
                      Request access
                    </button>
                  </div>
                </form>
              )}

              {mode === 'signup' && (
                <>
                  {signupPendingDone ? (
                    <div className="space-y-4 py-2 text-center">
                      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
                        <CheckCircle2 className="h-7 w-7" />
                      </div>
                      <div>
                        <h2 className="font-display text-lg font-bold text-slate-900">
                          Signup Submitted for Approval
                        </h2>
                        <p className="mt-1 text-xs leading-relaxed text-slate-600">
                          Your registration is saved as <strong>Pending</strong>. You will be
                          notified automatically here as soon as the administrator approves your
                          account.
                        </p>
                      </div>

                      {/* Install App Prompt Immediately After Signup (Android, iOS & Windows) */}
                      <div className="rounded-2xl border border-[#8FCBFF] bg-[#EAF5FF] p-4 text-left">
                        <p className="text-xs font-bold text-[#0B4A8A]">
                          Install CAKE&apos;s Stock Query on This Device
                        </p>
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-700">
                          {isInstalled
                            ? 'The app and pre-loaded product database are ready on this device for offline & online scanning.'
                            : isIOS
                              ? 'On iPhone or iPad: open in Safari, tap Share, then choose "Add to Home Screen" — includes the pre-loaded offline database.'
                              : isWindows
                                ? 'Install on Windows (Edge or Chrome) to run from your Desktop or Start Menu with the pre-loaded offline database.'
                                : isInstallable
                                  ? 'Install now so the app and pre-loaded product database are ready on your home screen as soon as your signup is approved.'
                                  : 'Install on Android, iOS, or Windows — includes the default pre-loaded offline product database.'}
                        </p>
                        {!isInstalled && (
                          <div className="mt-3">
                            {isInstallable ? (
                              <button
                                type="button"
                                onClick={async () => {
                                  const accepted = await install();
                                  setInstallPromptMessage(
                                    accepted
                                      ? 'App installed! Launch it directly from your home screen or Start Menu.'
                                      : 'Installation dismissed — tap Install anytime from the top bar.',
                                  );
                                }}
                                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#C8161D] px-4 text-xs font-bold text-white hover:bg-[#a91218]"
                              >
                                <Download className="h-4 w-4" />
                                <span>
                                  {isWindows ? 'Install App on Windows' : 'Install App Now'}
                                </span>
                              </button>
                            ) : (
                              <PWAInstallButton
                                label={
                                  isIOS
                                    ? 'How to Install on iPhone / iPad'
                                    : isWindows
                                      ? 'How to Install on Windows'
                                      : 'Install on Android / iOS / Windows'
                                }
                              />
                            )}
                          </div>
                        )}
                        {installPromptMessage && (
                          <p className="mt-2 text-[11px] font-semibold text-emerald-800">
                            {installPromptMessage}
                          </p>
                        )}
                      </div>

                      {notificationPermission === 'default' && (
                        <button
                          type="button"
                          onClick={() => void handleEnableApprovalAlerts()}
                          className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 text-xs font-bold text-amber-900 hover:bg-amber-100"
                        >
                          <Bell className="h-4 w-4" />
                          <span>Notify Me When Approved</span>
                        </button>
                      )}

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <button
                          type="button"
                          onClick={() => void handleShareSignupUrl()}
                          className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-800 hover:bg-slate-50"
                        >
                          <Share2 className="h-4 w-4" />
                          <span>Share Signup Link</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => switchMode('login')}
                          className="inline-flex h-11 items-center justify-center rounded-xl bg-[#040D1E] px-4 text-xs font-bold text-white hover:bg-slate-800"
                        >
                          Back to Sign In
                        </button>
                      </div>
                      {linkShareNotice && (
                        <p className="text-[11px] font-semibold text-emerald-700">{linkShareNotice}</p>
                      )}
                    </div>
                  ) : (
                    <form onSubmit={handleSignupSubmit} className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h2 className="font-display text-lg font-bold text-slate-900">
                            Request App Access
                          </h2>
                          <p className="mt-0.5 text-xs text-slate-500">
                            Every shared-link registration requires admin approval before access is
                            granted.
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

                      {localSignupRecord && (
                        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-slate-800">
                              Previous signup:{' '}
                              <span className="font-mono">@{localSignupRecord.username}</span>
                              {localSignupRecord.storeBranch
                                ? ` (${localSignupRecord.storeBranch})`
                                : ''}
                            </span>
                            <span
                              className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                                localSignupRecord.status === 'approved'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : localSignupRecord.status === 'suspended'
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {localSignupRecord.status}
                            </span>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-2">
                            {localSignupRecord.status === 'approved' ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setLoginIdentifier(localSignupRecord.username);
                                  switchMode('login');
                                }}
                                className="rounded-lg bg-[#040D1E] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-slate-800"
                              >
                                Go to Sign In
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={checkingSignupStatus || !isOnline}
                                onClick={() =>
                                  void handleCheckSignupStatus(localSignupRecord.username)
                                }
                                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                              >
                                {checkingSignupStatus ? 'Checking...' : 'Check Approval Status'}
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      <div>
                        <label className="mb-1 block text-xs font-bold text-slate-700">
                          Full Name
                        </label>
                        <input
                          type="text"
                          required
                          value={signupFullName}
                          onChange={(e) => setSignupFullName(e.target.value)}
                          placeholder="Kwame Mensah"
                          className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-xs font-bold text-slate-700">
                          Store / Branch
                        </label>
                        {availableBranches.length > 0 ? (
                          <div className="space-y-2">
                            <select
                              value={
                                availableBranches.some(
                                  (b) => b.toLowerCase() === signupBranchSelection.toLowerCase(),
                                )
                                  ? availableBranches.find(
                                      (b) => b.toLowerCase() === signupBranchSelection.toLowerCase(),
                                    )
                                  : CUSTOM_BRANCH_VALUE
                              }
                              onChange={(e) => {
                                setHasEditedBranch(true);
                                setSignupBranchSelection(e.target.value);
                              }}
                              className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                            >
                              {availableBranches.map((branch) => (
                                <option key={branch} value={branch}>
                                  {branch}
                                </option>
                              ))}
                              <option value={CUSTOM_BRANCH_VALUE}>
                                + Enter a different store branch...
                              </option>
                            </select>

                            {signupBranchSelection === CUSTOM_BRANCH_VALUE ? (
                              <input
                                type="text"
                                required
                                value={signupCustomBranch}
                                onChange={(e) => {
                                  setHasEditedBranch(true);
                                  setSignupCustomBranch(e.target.value);
                                }}
                                placeholder="Enter store or branch name (e.g. Spintex)"
                                className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                              />
                            ) : (
                              <p className="text-[11px] text-slate-500">
                                Default branch pre-selected for this store — choose another option
                                if signing up elsewhere.
                              </p>
                            )}
                          </div>
                        ) : (
                          <input
                            type="text"
                            required
                            value={signupCustomBranch}
                            onChange={(e) => {
                              setHasEditedBranch(true);
                              setSignupBranchSelection(CUSTOM_BRANCH_VALUE);
                              setSignupCustomBranch(e.target.value);
                            }}
                            placeholder="Enter store or branch name (e.g. Spintex)"
                            className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                          />
                        )}
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-xs font-bold text-slate-700">
                            Username
                          </label>
                          <input
                            type="text"
                            required
                            value={signupUsername}
                            onChange={(e) => setSignupUsername(e.target.value)}
                            placeholder="kwame.m"
                            className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-xs font-bold text-slate-700">
                            Email
                          </label>
                          <input
                            type="email"
                            required
                            value={signupEmail}
                            onChange={(e) => setSignupEmail(e.target.value)}
                            placeholder="name@company.com"
                            className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="mb-1 block text-xs font-bold text-slate-700">
                          Password (min 8 chars)
                        </label>
                        <input
                          type={showPassword ? 'text' : 'password'}
                          required
                          minLength={8}
                          value={signupPassword}
                          onChange={(e) => setSignupPassword(e.target.value)}
                          placeholder="Create a strong password"
                          className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-xs font-bold text-slate-700">
                          Confirm Password
                        </label>
                        <input
                          type={showPassword ? 'text' : 'password'}
                          required
                          minLength={8}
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
                        <span>{isSubmitting ? 'Submitting...' : 'Sign Up for Approval'}</span>
                      </button>
                    </form>
                  )}
                </>
              )}

              {mode === 'recovery' && (
                <div className="space-y-4">
                  <div>
                    <h2 className="font-display text-lg font-bold text-slate-900">
                      Account Recovery
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Recover via email code or request an administrator password reset.
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setRecoveryMethod('email')}
                      className={`flex h-9 items-center justify-center gap-1.5 rounded-xl border text-xs font-bold transition-colors ${
                        recoveryMethod === 'email'
                          ? 'border-[#C8161D] bg-red-50 text-[#C8161D]'
                          : 'border-slate-200 bg-slate-50 text-slate-600'
                      }`}
                    >
                      <Mail className="h-3.5 w-3.5" />
                      <span>Email Recovery</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRecoveryMethod('admin')}
                      className={`flex h-9 items-center justify-center gap-1.5 rounded-xl border text-xs font-bold transition-colors ${
                        recoveryMethod === 'admin'
                          ? 'border-[#C8161D] bg-red-50 text-[#C8161D]'
                          : 'border-slate-200 bg-slate-50 text-slate-600'
                      }`}
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>Admin Reset</span>
                    </button>
                  </div>

                  {recoveryStage === 'request' ? (
                    <form onSubmit={handleRequestRecovery} className="space-y-3">
                      <div>
                        <label className="mb-1 block text-xs font-bold text-slate-700">
                          Username or Registered Email
                        </label>
                        <input
                          type="text"
                          required
                          value={recoveryIdentifier}
                          onChange={(e) => setRecoveryIdentifier(e.target.value)}
                          placeholder="username or email"
                          className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                        />
                      </div>

                      {recoveryMethod === 'admin' && (
                        <div>
                          <label className="mb-1 block text-xs font-bold text-slate-700">
                            Note for Administrator (Optional)
                          </label>
                          <input
                            type="text"
                            value={recoveryNote}
                            onChange={(e) => setRecoveryNote(e.target.value)}
                            placeholder="e.g., Locked out on new phone"
                            className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                          />
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#040D1E] px-4 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-60"
                      >
                        <KeyRound className="h-4 w-4" />
                        <span>
                          {isSubmitting
                            ? 'Sending...'
                            : recoveryMethod === 'email'
                              ? 'Send Email Recovery Code'
                              : 'Send Admin Reset Request'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setRecoveryStage('verify')}
                        className="w-full text-center text-xs font-semibold text-[#C8161D] hover:underline"
                      >
                        Already have a recovery code? Enter it here
                      </button>
                    </form>
                  ) : (
                    <form onSubmit={handleCompleteRecovery} className="space-y-3">
                      <div>
                        <label className="mb-1 block text-xs font-bold text-slate-700">
                          Username or Email
                        </label>
                        <input
                          type="text"
                          required
                          value={recoveryIdentifier}
                          onChange={(e) => setRecoveryIdentifier(e.target.value)}
                          placeholder="username or email"
                          className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-xs font-bold text-slate-700">
                          Recovery Code (from Email or Admin)
                        </label>
                        <input
                          type="text"
                          required
                          value={recoveryCode}
                          onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                          placeholder="8-character recovery code"
                          className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 font-mono text-sm font-bold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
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
                          value={resetNewPassword}
                          onChange={(e) => setResetNewPassword(e.target.value)}
                          placeholder="New password"
                          className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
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
                          value={resetConfirmPassword}
                          onChange={(e) => setResetConfirmPassword(e.target.value)}
                          placeholder="Confirm new password"
                          className="h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#C8161D] px-4 text-sm font-bold text-white hover:bg-[#a91218] disabled:opacity-60"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        <span>{isSubmitting ? 'Updating...' : 'Reset Password'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setRecoveryStage('request')}
                        className="w-full text-center text-xs font-semibold text-slate-600 hover:text-slate-900"
                      >
                        Back to request recovery
                      </button>
                    </form>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
