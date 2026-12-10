import {type FormEvent, Suspense, lazy, useCallback, useEffect, useRef, useState} from 'react';
import {
  ArrowLeft,
  Bell,
  CheckCircle2,
  Database,
  LogOut,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  ShieldCheck,
  Square,
  User as UserIcon,
  WifiOff,
  X,
} from 'lucide-react';
import {AuthGate} from './components/AuthGate.tsx';
import {PWAInstallButton} from './components/PWAInstallButton.tsx';
import {apiUrl} from './utils/apiUrl.ts';
import {
  type ScanFeedbackMode,
  executeScanFeedback,
  loadScanFeedbackMode,
  saveScanFeedbackMode,
  triggerNativeHardwareScanner,
  unlockScanAudio,
} from './utils/scannerFeedback.ts';

const AdminUsersPanel = lazy(() =>
  import('./components/AdminUsersPanel.tsx').then((m) => ({default: m.AdminUsersPanel})),
);
const BarcodeScannerViewport = lazy(() =>
  import('./components/BarcodeScannerViewport.tsx').then((m) => ({
    default: m.BarcodeScannerViewport,
  })),
);
const PriceDisplayCard = lazy(() =>
  import('./components/PriceDisplayCard.tsx').then((m) => ({default: m.PriceDisplayCard})),
);
const ProfileView = lazy(() =>
  import('./components/ProfileView.tsx').then((m) => ({default: m.ProfileView})),
);
const ScanHistoryList = lazy(() =>
  import('./components/ScanHistoryList.tsx').then((m) => ({default: m.ScanHistoryList})),
);
import {
  ensureCatalogSeeded,
  getCachedAdminUsersSnapshot,
  getDatabaseStats,
  getOrCreateClientDeviceId,
  getRememberedActiveSession,
  getTodayDateString,
  linkBarcodeToItem,
  lookupItemSmart,
  markRememberedSignedOut,
  recordLocalAppUse,
  runDailyDatabaseSync,
  saveCachedAdminUsersSnapshot,
  saveRememberedLogin,
  setCatalogAuthCallbacks,
  syncAppUsageWithServer,
  syncBarcodesSnapshot,
  syncPendingAdminOps,
  syncUsersStatusesToLocalAuthStore,
  updateLocalSignupStatus,
  updateRememberedUserStatus,
} from './db/catalogDb.ts';
import {useOnlineStatus} from './hooks/useOnlineStatus.ts';
import type {
  AppUsageStats,
  AuthMessageResponse,
  AuthSessionResponse,
  AuthStatusResponse,
  AuthUser,
  DatabaseStats,
  LookupResponse,
  ScanHistoryEntry,
} from './types/catalog.ts';

type ActivePanel = 'scanner' | 'database' | 'profile' | 'admin';

const HISTORY_STORAGE_KEY_PREFIX = 'stock_query_history_v1';
const AUTH_STATUS_CACHE_KEY = 'demaadi_auth_status_cache_v1';
const MAX_HISTORY_ITEMS = 15;
const SCALE_STEPS = [0.85, 1, 1.15, 1.3];

function getHistoryStorageKey(user: AuthUser | null): string | null {
  if (!user) return null;
  const branchSlug = (user.storeBranch || 'unassigned')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${HISTORY_STORAGE_KEY_PREFIX}:${branchSlug || 'unassigned'}`;
}

function loadCachedAuthStatus(): AuthStatusResponse | null {
  try {
    const raw = window.localStorage.getItem(AUTH_STATUS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthStatusResponse>;
    if (typeof parsed.bootstrapRequired === 'boolean') {
      return parsed as AuthStatusResponse;
    }
    return null;
  } catch {
    return null;
  }
}

function saveCachedAuthStatus(status: AuthStatusResponse): void {
  try {
    window.localStorage.setItem(AUTH_STATUS_CACHE_KEY, JSON.stringify(status));
  } catch {
    // Ignore storage errors
  }
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = 2200,
): Promise<Response> {
  const target = apiUrl(input);
  const headers = new Headers(init.headers);
  headers.set('X-Device-Id', getOrCreateClientDeviceId());
  if (typeof AbortController === 'undefined') {
    return fetch(target, {...init, headers});
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(target, {...init, headers, signal: controller.signal});
  } finally {
    window.clearTimeout(timer);
  }
}

function loadStoredHistory(storageKey: string | null): ScanHistoryEntry[] {
  if (!storageKey) return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ScanHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

interface VendorDocument extends Document {
  webkitFullscreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  msExitFullscreen?: () => Promise<void> | void;
}

interface VendorElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
}

function getActiveFullscreenElement(): Element | null {
  if (typeof document === 'undefined') return null;
  const doc = document as VendorDocument;
  return (
    doc.fullscreenElement || doc.webkitFullscreenElement || doc.msFullscreenElement || null
  );
}

function isFullscreenSupported(): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.documentElement as VendorElement;
  const hasRequest = Boolean(
    el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen,
  );
  if (!hasRequest) return false;
  if (typeof document.fullscreenEnabled === 'boolean' && !document.fullscreenEnabled) {
    return false;
  }
  return true;
}

function lockPortraitOrientation(): void {
  if (typeof window === 'undefined' || typeof window.screen === 'undefined') return;
  const orientation = window.screen.orientation as
    | (ScreenOrientation & {lock?: (type: string) => Promise<void>})
    | undefined;
  if (orientation && typeof orientation.lock === 'function') {
    void orientation.lock('portrait').catch(() => {
      // Orientation lock is only permitted in standalone/installed PWA or fullscreen contexts
    });
  }
}

export default function App() {
  const isOnline = useOnlineStatus();

  // Authentication & role state (token kept strictly in JS/React memory)
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(() => loadCachedAuthStatus());
  const [authStatusLoaded, setAuthStatusLoaded] = useState(false);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [pendingAdminCount, setPendingAdminCount] = useState(0);

  // Scanner & panel state
  const [activePanel, setActivePanel] = useState<ActivePanel>('scanner');
  const [barcode, setBarcode] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncDoneBanner, setSyncDoneBanner] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<LookupResponse | null>(null);
  const [history, setHistory] = useState<ScanHistoryEntry[]>([]);
  const [dbStats, setDbStats] = useState<DatabaseStats | null>(null);
  const [scaleIndex, setScaleIndex] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [canFullscreen] = useState(() => isFullscreenSupported());
  const [feedbackMode, setFeedbackMode] = useState<ScanFeedbackMode>(() =>
    loadScanFeedbackMode(),
  );
  const [adminApprovalAlert, setAdminApprovalAlert] = useState<string | null>(null);
  const [appUpdateBanner, setAppUpdateBanner] = useState(false);

  const authTokenRef = useRef<string | null>(null);
  const authEpochRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const activeRequestIdRef = useRef(0);
  const syncDoneTimerRef = useRef<number | null>(null);
  const hasRecordedSessionUseRef = useRef(false);
  const prevOnlineRef = useRef(isOnline);
  const lastPendingCountRef = useRef<number | null>(null);
  const lastReminderStampRef = useRef<string | null>(null);
  const feedbackModeRef = useRef<ScanFeedbackMode>(feedbackMode);
  feedbackModeRef.current = feedbackMode;

  const isApprovedSession = Boolean(
    currentUser && currentUser.status === 'approved' && (authToken || isOfflineSession),
  );
  const textScale = SCALE_STEPS[scaleIndex] ?? 1;

  const showSyncCompletionNotice = useCallback((message: string) => {
    setSyncDoneBanner(message);
    if (syncDoneTimerRef.current !== null) {
      window.clearTimeout(syncDoneTimerRef.current);
    }
    syncDoneTimerRef.current = window.setTimeout(() => {
      setSyncDoneBanner(null);
      syncDoneTimerRef.current = null;
    }, 6000);
  }, []);

  useEffect(() => {
    return () => {
      if (syncDoneTimerRef.current !== null) {
        window.clearTimeout(syncDoneTimerRef.current);
      }
    };
  }, []);

  // Automatically enforce portrait lock when launched as an installed standalone app or rotated
  useEffect(() => {
    const isStandalone =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(display-mode: standalone)').matches ||
        (window.navigator as Navigator & {standalone?: boolean}).standalone === true);
    if (isStandalone) {
      lockPortraitOrientation();
    }
    const handleOrientationCheck = () => {
      if (isStandalone || getActiveFullscreenElement()) {
        lockPortraitOrientation();
      }
    };
    window.addEventListener('orientationchange', handleOrientationCheck);
    return () => {
      window.removeEventListener('orientationchange', handleOrientationCheck);
    };
  }, []);

  // Automatically reload links and installed PWAs smoothly when a pushed update activates
  useEffect(() => {
    let reloadTimer: number | null = null;
    const handleAppUpdated = () => {
      setAppUpdateBanner(true);
      if (reloadTimer !== null) {
        window.clearTimeout(reloadTimer);
      }
      reloadTimer = window.setTimeout(() => {
        window.location.reload();
      }, 1500);
    };
    window.addEventListener('demaadi:app-updated', handleAppUpdated);
    return () => {
      if (reloadTimer !== null) {
        window.clearTimeout(reloadTimer);
      }
      window.removeEventListener('demaadi:app-updated', handleAppUpdated);
    };
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const res = await fetchWithTimeout('/api/auth/status', {}, 2200);
      if (res.ok) {
        const data = (await res.json()) as AuthStatusResponse;
        setAuthStatus(data);
        saveCachedAuthStatus(data);
      }
    } catch {
      // Offline or timed out before auth status loaded
    } finally {
      setAuthStatusLoaded(true);
    }
  }, []);

  const handleUnauthorized = useCallback(() => {
    authEpochRef.current += 1;
    activeRequestIdRef.current += 1;
    authTokenRef.current = null;
    setAuthToken(null);
    setCurrentUser(null);
    setIsOfflineSession(false);
    setIsScanning(false);
    setActivePanel('scanner');
    setPendingAdminCount(0);
    setAuthNotice('Your session expired or account access changed. Please sign in again.');
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  useEffect(() => {
    setCatalogAuthCallbacks({
      getToken: () => authTokenRef.current,
      onUnauthorized: handleUnauthorized,
    });
  }, [handleUnauthorized]);

  // On startup, bootstrap auth status & remembered session in parallel without blocking on slow networks
  useEffect(() => {
    let active = true;
    const bootstrapEpoch = authEpochRef.current;

    const online = typeof navigator === 'undefined' ? true : navigator.onLine;
    const statusPromise = refreshAuthStatus();
    const rememberedPromise = getRememberedActiveSession();
    const sessionPromise: Promise<Response | null> = online
      ? fetchWithTimeout(
          '/api/auth/session',
          {
            method: 'POST',
            credentials: 'include',
            headers: {'X-Requested-With': 'XMLHttpRequest'},
          },
          2200,
        ).catch(() => null)
      : Promise.resolve(null);

    // Never keep the initial loading splash up longer than 500ms (0ms when offline or cached)
    const revealTimer = window.setTimeout(
      () => {
        if (active) {
          setAuthStatusLoaded(true);
        }
      },
      online ? 500 : 0,
    );

    async function bootstrapSessionAndStatus() {
      const rememberedUser = await rememberedPromise;
      if (!active) return;

      const applySessionResponse = async (res: Response | null): Promise<boolean> => {
        if (!res || !active || bootstrapEpoch !== authEpochRef.current) return false;
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as Partial<AuthSessionResponse>;
          if (
            active &&
            bootstrapEpoch === authEpochRef.current &&
            data.token &&
            data.user &&
            data.user.status === 'approved'
          ) {
            hasRecordedSessionUseRef.current = true;
            authTokenRef.current = data.token;
            setAuthToken(data.token);
            setCurrentUser(data.user);
            setIsOfflineSession(false);
            setAuthNotice(null);
            setAuthStatusLoaded(true);
            void recordLocalAppUse('session', false);
            void saveRememberedLogin(data.user);
            return true;
          }
        } else if (res.status === 403) {
          const errData = (await res.json().catch(() => ({}))) as Partial<AuthMessageResponse>;
          if (
            rememberedUser &&
            (errData.status === 'suspended' ||
              errData.status === 'pending' ||
              errData.status === 'rejected')
          ) {
            await updateRememberedUserStatus(rememberedUser.username, errData.status);
            await updateLocalSignupStatus(rememberedUser.username, errData.status);
          }
          if (active && bootstrapEpoch === authEpochRef.current) {
            authTokenRef.current = null;
            setAuthToken(null);
            setCurrentUser(null);
            setIsOfflineSession(false);
            if (errData.message) {
              setAuthNotice(errData.message);
            }
            setAuthStatusLoaded(true);
          }
          return true;
        } else if (res.status === 401 && rememberedUser && rememberedUser.hasSignedInBefore) {
          const errData = (await res.json().catch(() => ({}))) as Partial<AuthMessageResponse>;
          const msg = (errData.message || '').toLowerCase();
          if (msg.includes('no longer valid')) {
            if (active && bootstrapEpoch === authEpochRef.current) {
              authTokenRef.current = null;
              setAuthToken(null);
              setCurrentUser(null);
              setIsOfflineSession(false);
              setAuthStatusLoaded(true);
            }
            return true;
          }
          // Cookie absent (e.g. PWA or cleared cookies): keep approved remembered session unless server revoked it
          return false;
        }
        return false;
      };

      if (online) {
        const fastWaitMs = rememberedUser ? 600 : 500;
        const firstOutcome = await Promise.race([
          sessionPromise.then((res) => ({settled: true as const, res})),
          new Promise<{settled: false}>((resolve) =>
            window.setTimeout(() => resolve({settled: false}), fastWaitMs),
          ),
        ]);
        if (!active) return;

        if (firstOutcome.settled) {
          const handled = await applySessionResponse(firstOutcome.res);
          if (handled) {
            await statusPromise;
            return;
          }
        } else {
          // Slow/cold network: reveal remembered offline session or AuthGate right away,
          // and apply the server response when it finishes.
          void sessionPromise.then((res) => applySessionResponse(res));
        }
      }

      if (
        active &&
        bootstrapEpoch === authEpochRef.current &&
        rememberedUser &&
        rememberedUser.status === 'approved'
      ) {
        authTokenRef.current = null;
        setAuthToken(null);
        setCurrentUser(rememberedUser);
        setIsOfflineSession(true);
        setAuthNotice(null);
        setAuthStatusLoaded(true);
      } else if (active && bootstrapEpoch === authEpochRef.current) {
        setAuthStatusLoaded(true);
      }

      await statusPromise;
    }

    void bootstrapSessionAndStatus();
    return () => {
      active = false;
      window.clearTimeout(revealTimer);
    };
  }, [refreshAuthStatus]);

  // Pre-seed the bundled default catalog into IndexedDB immediately on install/open
  useEffect(() => {
    void ensureCatalogSeeded().catch(() => {});
  }, []);

  // Upgrade an offline remembered session to a live server token once connectivity returns
  useEffect(() => {
    if (!isOnline || !isOfflineSession || authToken || !currentUser) {
      return;
    }
    const rememberedUsername = currentUser.username;
    const upgradeEpoch = authEpochRef.current;
    let active = true;
    async function upgradeOfflineSession() {
      try {
        const res = await fetch(apiUrl('/api/auth/session'), {
          method: 'POST',
          credentials: 'include',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            'X-Device-Id': getOrCreateClientDeviceId(),
          },
        });
        if (!active || upgradeEpoch !== authEpochRef.current) return;
        if (res.ok) {
          const data = (await res.json()) as Partial<AuthSessionResponse>;
          if (
            active &&
            upgradeEpoch === authEpochRef.current &&
            data.token &&
            data.user &&
            data.user.status === 'approved'
          ) {
            authTokenRef.current = data.token;
            setAuthToken(data.token);
            setCurrentUser(data.user);
            setIsOfflineSession(false);
            void saveRememberedLogin(data.user);
          }
        } else if (res.status === 401) {
          const errData = (await res.json().catch(() => ({}))) as Partial<AuthMessageResponse>;
          const msg = (errData.message || '').toLowerCase();
          if (msg.includes('no longer valid')) {
            if (active && upgradeEpoch === authEpochRef.current) {
              handleUnauthorized();
            }
          } else {
            // Cookie missing or expired: verify account is still approved before keeping offline access
            try {
              const statusRes = await fetch(apiUrl('/api/auth/signup-status'), {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'X-Device-Id': getOrCreateClientDeviceId(),
                },
                body: JSON.stringify({identifier: rememberedUsername}),
              });
              if (statusRes.ok && active && upgradeEpoch === authEpochRef.current) {
                const statusData = (await statusRes.json()) as {found?: boolean; status?: string};
                if (!statusData.found || statusData.status !== 'approved') {
                  if (
                    statusData.status === 'suspended' ||
                    statusData.status === 'pending' ||
                    statusData.status === 'rejected'
                  ) {
                    await updateRememberedUserStatus(rememberedUsername, statusData.status);
                    await updateLocalSignupStatus(rememberedUsername, statusData.status);
                  }
                  if (active && upgradeEpoch === authEpochRef.current) {
                    handleUnauthorized();
                  }
                }
              }
            } catch {
              // Keep offline session if status check fails transiently
            }
          }
        } else if (res.status === 403) {
          const errData = (await res.json().catch(() => ({}))) as Partial<AuthMessageResponse>;
          if (
            errData.status === 'suspended' ||
            errData.status === 'pending' ||
            errData.status === 'rejected'
          ) {
            await updateRememberedUserStatus(rememberedUsername, errData.status);
            await updateLocalSignupStatus(rememberedUsername, errData.status);
          }
          if (active && upgradeEpoch === authEpochRef.current) {
            handleUnauthorized();
            if (errData.message) {
              setAuthNotice(errData.message);
            }
          }
        }
      } catch {
        // Remain in offline mode until server becomes reachable
      }
    }
    void upgradeOfflineSession();
    return () => {
      active = false;
    };
  }, [isOnline, isOfflineSession, authToken, currentUser, handleUnauthorized]);

  const triggerDailySyncIfDue = useCallback(
    async (force = false) => {
      if (!isApprovedSession || !authTokenRef.current || !navigator.onLine) {
        return;
      }

      const today = getTodayDateString();
      try {
        const currentStats = await getDatabaseStats();
        if (!force && currentStats.lastDailySyncDate === today) {
          setDbStats(currentStats);
          return;
        }
      } catch {
        return;
      }

      setSyncDoneBanner(null);
      setIsSyncing(true);
      try {
        const syncedStats = await runDailyDatabaseSync(force, (progressStats) => {
          setDbStats(progressStats);
        });
        setDbStats(syncedStats);
        if (syncedStats.lastDailySyncDate === today) {
          showSyncCompletionNotice(
            syncedStats.lastSyncSummary ||
              'Daily database sync complete — catalog & barcodes updated.',
          );
        }
      } catch {
        // Ignore transient background sync error
      } finally {
        setIsSyncing(false);
      }
    },
    [isApprovedSession, showSyncCompletionNotice],
  );

  useEffect(() => {
    const wentOnline = isOnline && !prevOnlineRef.current;
    prevOnlineRef.current = isOnline;
    if (wentOnline && !isApprovedSession) {
      void refreshAuthStatus();
    }
    if (wentOnline && isApprovedSession) {
      void triggerDailySyncIfDue(false);
      void syncBarcodesSnapshot();
      void syncAppUsageWithServer(true).then(() => getDatabaseStats().then(setDbStats).catch(() => {}));
    }
  }, [isOnline, isApprovedSession, refreshAuthStatus, triggerDailySyncIfDue]);

  const handleAuthenticated = useCallback(
    (token: string | null, user: AuthUser, passwordUsed?: string, offlineOnly = false) => {
      authEpochRef.current += 1;
      const isOfflineAuth = offlineOnly || !token;
      hasRecordedSessionUseRef.current = true;
      authTokenRef.current = token;
      setAuthToken(token);
      setCurrentUser(user);
      setIsOfflineSession(isOfflineAuth);
      setAuthNotice(null);
      setActivePanel('scanner');
      void recordLocalAppUse('session', isOfflineAuth);
      if (token && !offlineOnly) {
        void saveRememberedLogin(user, passwordUsed);
      }
    },
    [],
  );

  const handleUserUpdated = useCallback(
    (updatedUser: AuthUser, nextToken?: string, updatedPassword?: string) => {
      setCurrentUser(updatedUser);
      if (nextToken) {
        authTokenRef.current = nextToken;
        setAuthToken(nextToken);
      }
      void saveRememberedLogin(updatedUser, updatedPassword);
    },
    [],
  );

  const handleLogout = useCallback(() => {
    const tokenToRevoke = authTokenRef.current;
    const prevUsername = currentUser?.username;
    authEpochRef.current += 1;
    activeRequestIdRef.current += 1;
    hasRecordedSessionUseRef.current = false;
    authTokenRef.current = null;
    setAuthToken(null);
    setCurrentUser(null);
    setIsOfflineSession(false);
    setIsScanning(false);
    setBarcode('');
    setLookupResult(null);
    setActivePanel('scanner');
    setPendingAdminCount(0);
    setAdminApprovalAlert(null);
    lastPendingCountRef.current = null;
    setSyncDoneBanner(null);
    setAuthNotice('You have been signed out.');

    void markRememberedSignedOut(prevUsername);

    if (navigator.onLine) {
      const headers: Record<string, string> = {
        'X-Requested-With': 'XMLHttpRequest',
        'X-Device-Id': getOrCreateClientDeviceId(),
      };
      if (tokenToRevoke) {
        headers.Authorization = `Bearer ${tokenToRevoke}`;
      }
      void fetch(apiUrl('/api/auth/logout'), {
        method: 'POST',
        credentials: 'include',
        headers,
      }).catch(() => {});
    }
  }, [currentUser?.username]);

  const handleExitApp = useCallback(async () => {
    setIsScanning(false);
    try {
      const doc = document as VendorDocument;
      if (getActiveFullscreenElement()) {
        if (doc.exitFullscreen) {
          await doc.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        } else if (doc.msExitFullscreen) {
          await doc.msExitFullscreen();
        }
      }
    } catch {
      // Ignore fullscreen exit error
    }
    handleLogout();
  }, [handleLogout]);

  // Keep pending admin approvals badge, reminders, notifications & offline admin cache synced whenever admin is online or offline
  useEffect(() => {
    if (!isApprovedSession || currentUser?.role !== 'admin') {
      lastPendingCountRef.current = null;
      lastReminderStampRef.current = null;
      return;
    }
    let active = true;
    async function syncAndCacheAdminUsers() {
      if (!isOnline || !authToken) {
        const cached = await getCachedAdminUsersSnapshot(currentUser);
        if (active) {
          const nextPending = cached.users.filter((u) => u.status === 'pending').length;
          setPendingAdminCount(nextPending);
          lastPendingCountRef.current = nextPending;
        }
        return;
      }
      try {
        await syncPendingAdminOps();
        const res = await fetch(apiUrl('/api/admin/users'), {
          headers: {
            Authorization: `Bearer ${authToken}`,
            'X-Device-Id': getOrCreateClientDeviceId(),
          },
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          users?: AuthUser[];
          branches?: string[];
          appUsage?: AppUsageStats;
          isEphemeralServerless?: boolean;
        };
        if (active && Array.isArray(data.users)) {
          const pendingUsers = data.users.filter((u) => u.status === 'pending');
          const nextPending = pendingUsers.length;
          const prevPending = lastPendingCountRef.current;
          setPendingAdminCount(nextPending);
          lastPendingCountRef.current = nextPending;

          const remindedPending = pendingUsers
            .filter((u) => (u.reminderCount ?? 0) > 0 || Boolean(u.lastReminderAt))
            .sort((a, b) =>
              (b.lastReminderAt || b.updatedAt || b.createdAt).localeCompare(
                a.lastReminderAt || a.updatedAt || a.createdAt,
              ),
            );
          const totalPendingReminders = remindedPending.reduce(
            (sum, u) => sum + Math.max(1, u.reminderCount ?? 0),
            0,
          );
          const latestReminderAt = remindedPending[0]?.lastReminderAt || '';
          const nextReminderStamp = `${totalPendingReminders}|${latestReminderAt}`;
          const prevReminderStamp = lastReminderStampRef.current;
          const hasNewReminder =
            prevReminderStamp !== null &&
            totalPendingReminders > 0 &&
            nextReminderStamp !== prevReminderStamp;
          lastReminderStampRef.current = nextReminderStamp;

          if (
            nextPending > 0 &&
            (prevPending === null || nextPending > prevPending || hasNewReminder)
          ) {
            let alertText: string;
            if (remindedPending.length > 0 && (hasNewReminder || prevPending === null)) {
              const latestReminded = remindedPending[0];
              const who = latestReminded.fullName || `@${latestReminded.username}`;
              const branch = latestReminded.storeBranch ? ` (${latestReminded.storeBranch})` : '';
              const countTag =
                (latestReminded.reminderCount ?? 0) > 1
                  ? ` ×${latestReminded.reminderCount}`
                  : '';
              const noteText = latestReminded.reminderNote
                ? ` — "${latestReminded.reminderNote}"`
                : '';
              alertText = `Approval reminder${countTag} from ${who}${branch}${noteText}`;
            } else {
              const latest = pendingUsers[0];
              alertText =
                nextPending === 1 && latest
                  ? `New signup awaiting approval: ${latest.fullName || latest.username}${latest.storeBranch ? ` (${latest.storeBranch})` : ''}`
                  : `${nextPending} staff signups awaiting admin approval.`;
            }

            setAdminApprovalAlert(alertText);
            if (hasNewReminder || (prevPending !== null && nextPending > prevPending)) {
              executeScanFeedback(feedbackModeRef.current);
              if (
                typeof window !== 'undefined' &&
                typeof Notification !== 'undefined' &&
                Notification.permission === 'granted'
              ) {
                try {
                  new Notification(
                    hasNewReminder
                      ? 'Demaadi — Approval Reminder'
                      : 'Demaadi — Signup Approval Needed',
                    {
                      body: alertText,
                    },
                  );
                } catch {
                  // Ignore notification errors
                }
              }
            }
          } else if (nextPending === 0) {
            setAdminApprovalAlert(null);
          }

          await Promise.all([
            syncUsersStatusesToLocalAuthStore(data.users),
            saveCachedAdminUsersSnapshot({
              users: data.users,
              branches: Array.isArray(data.branches) ? data.branches : [],
              appUsage: data.appUsage ?? null,
              isEphemeralServerless: Boolean(data.isEphemeralServerless),
              cachedAt: new Date().toISOString(),
            }),
          ]);
        }
      } catch {
        // Ignore transient network error; cached snapshot remains available offline
      }
    }
    void syncAndCacheAdminUsers();

    const intervalId =
      isOnline && authToken
        ? window.setInterval(() => {
            void syncAndCacheAdminUsers();
          }, 12000)
        : null;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void syncAndCacheAdminUsers();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      active = false;
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isApprovedSession, currentUser, isOnline, authToken]);


  // Seed embedded catalog, record session usage, sync usage totals, and run daily sync once when approved
  useEffect(() => {
    if (!isApprovedSession) {
      return;
    }
    let active = true;

    async function initDatabase() {
      try {
        await ensureCatalogSeeded();
        if (!hasRecordedSessionUseRef.current) {
          hasRecordedSessionUseRef.current = true;
          await recordLocalAppUse('session', !navigator.onLine && !authTokenRef.current);
        }
        if (navigator.onLine && authTokenRef.current) {
          await syncAppUsageWithServer(true);
          await syncBarcodesSnapshot();
        }
        const initialStats = await getDatabaseStats();
        if (active) {
          setDbStats(initialStats);
        }
        if (
          navigator.onLine &&
          authTokenRef.current &&
          initialStats.lastDailySyncDate !== getTodayDateString()
        ) {
          await triggerDailySyncIfDue(false);
        }
      } catch {
        // Ignore seed error on restricted storage contexts
      }
    }

    void initDatabase();

    return () => {
      active = false;
    };
  }, [isApprovedSession, authToken, triggerDailySyncIfDue]);

  // Refresh app usage stats whenever opening the Database view
  useEffect(() => {
    if (!isApprovedSession || activePanel !== 'database') {
      return;
    }
    let active = true;
    async function refreshDbAndUsage() {
      if (isOnline && authTokenRef.current) {
        await syncAppUsageWithServer(true);
      }
      const stats = await getDatabaseStats().catch(() => null);
      if (active && stats) {
        setDbStats(stats);
      }
    }
    void refreshDbAndUsage();
    return () => {
      active = false;
    };
  }, [isApprovedSession, activePanel, isOnline]);

  useEffect(() => {
    if (!isApprovedSession) {
      return;
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void syncBarcodesSnapshot();
        void syncAppUsageWithServer(true);
        void triggerDailySyncIfDue(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [isApprovedSession, triggerDailySyncIfDue]);

  // Load shop-isolated history on user/branch change
  useEffect(() => {
    const key = getHistoryStorageKey(currentUser);
    setHistory(loadStoredHistory(key));
  }, [currentUser]);

  useEffect(() => {
    const key = getHistoryStorageKey(currentUser);
    if (!key) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(history));
    } catch {
      // Ignore storage quota errors
    }
  }, [history, currentUser]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(getActiveFullscreenElement()));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    document.addEventListener('MSFullscreenChange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      document.removeEventListener('MSFullscreenChange', onFullscreenChange);
    };
  }, []);

  const refreshStats = useCallback(async () => {
    if (!isApprovedSession) {
      return;
    }
    try {
      const stats = await getDatabaseStats();
      setDbStats(stats);
    } catch {
      // Ignore stats error
    }
  }, [isApprovedSession]);

  const executeLookup = useCallback(
    async (rawCode: string) => {
      if (!isApprovedSession) {
        return;
      }
      const normalized = rawCode.trim().toUpperCase();
      setBarcode(normalized);

      if (!normalized) {
        inputRef.current?.focus();
        return;
      }

      setActivePanel('scanner');
      setIsLoading(true);
      const requestId = ++activeRequestIdRef.current;

      try {
        const data = await lookupItemSmart(normalized, isOnline, {
          storeBranch: currentUser?.storeBranch,
          username: currentUser?.username,
        });

        if (requestId !== activeRequestIdRef.current) {
          return;
        }

        setLookupResult(data);

        const entry: ScanHistoryEntry = {
          id: `${normalized}-${Date.now()}`,
          barcode: normalized,
          status: data.status,
          item: data.item,
          message: data.message,
          scannedAt: data.checkedAt || new Date().toISOString(),
          dataSource: data.dataSource,
          syncChange: data.syncChange,
          storeBranch: currentUser?.storeBranch,
          username: currentUser?.username,
        };

        setHistory((prev) => {
          const filtered = prev.filter((item) => item.barcode !== normalized);
          return [entry, ...filtered].slice(0, MAX_HISTORY_ITEMS);
        });

        void refreshStats();
      } catch {
        if (requestId !== activeRequestIdRef.current) {
          return;
        }
        setLookupResult({
          status: 'upstream_error',
          queryCode: normalized,
          sourceUrl: 'Company Catalog',
          message: 'Could not complete price lookup.',
          checkedAt: new Date().toISOString(),
        });
      } finally {
        if (requestId === activeRequestIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [isApprovedSession, isOnline, refreshStats, currentUser?.storeBranch, currentUser?.username],
  );

  const handleManualSync = useCallback(async () => {
    if (!isApprovedSession || currentUser?.role !== 'admin' || isSyncing || !isOnline) {
      return;
    }
    await triggerDailySyncIfDue(true);
  }, [isApprovedSession, currentUser?.role, isOnline, isSyncing, triggerDailySyncIfDue]);

  const handleLinkBarcode = useCallback(
    async (itemCode: string, newBarcode: string) => {
      if (!isApprovedSession) {
        return null;
      }
      const {savedItem} = await linkBarcodeToItem(itemCode, newBarcode, isOnline);
      if (savedItem) {
        void refreshStats();
        setLookupResult((prev) =>
          prev && prev.item?.itemCode === savedItem.itemCode ? {...prev, item: savedItem} : prev,
        );
      }
      return savedItem;
    },
    [isApprovedSession, isOnline, refreshStats],
  );

  const handleBarcodeDetected = useCallback(
    (scannedCode: string) => {
      setIsScanning(false);
      void executeLookup(scannedCode);
    },
    [executeLookup],
  );

  const handleStartScan = useCallback(() => {
    unlockScanAudio();
    setActivePanel('scanner');
    setBarcode('');
    setIsScanning(true);
    triggerNativeHardwareScanner();
  }, []);

  const handleStopScan = useCallback(() => {
    setIsScanning(false);
  }, []);

  const handleClear = useCallback(() => {
    activeRequestIdRef.current += 1;
    setIsScanning(false);
    setBarcode('');
    setLookupResult(null);
    setIsLoading(false);
    try {
      if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches) {
        inputRef.current?.focus();
      }
    } catch {
      // Ignore focus errors on older browsers
    }
  }, []);

  const handleHeaderBack = useCallback(() => {
    if (activePanel !== 'scanner') {
      setActivePanel('scanner');
      return;
    }
    if (isScanning || lookupResult || barcode) {
      handleClear();
    }
  }, [activePanel, isScanning, lookupResult, barcode, handleClear]);

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void executeLookup(barcode);
  };

  const handleToggleFullscreen = async () => {
    try {
      const doc = document as VendorDocument;
      const el = document.documentElement as VendorElement;
      if (!getActiveFullscreenElement()) {
        if (el.requestFullscreen) {
          await el.requestFullscreen();
        } else if (el.webkitRequestFullscreen) {
          await el.webkitRequestFullscreen();
        } else if (el.msRequestFullscreen) {
          await el.msRequestFullscreen();
        }
        lockPortraitOrientation();
      } else if (doc.exitFullscreen) {
        await doc.exitFullscreen();
      } else if (doc.webkitExitFullscreen) {
        await doc.webkitExitFullscreen();
      } else if (doc.msExitFullscreen) {
        await doc.msExitFullscreen();
      }
    } catch {
      // Fullscreen may be blocked inside embedded frames or iOS
    }
  };

  // Support phone built-in hardware barcode scanners & Bluetooth/USB wedges when approved & on scanner
  useEffect(() => {
    if (!isApprovedSession || activePanel !== 'scanner') {
      return;
    }
    let buffer = '';
    let lastKeyTime = 0;
    let burstTimer: number | null = null;

    const flushCapturedBarcode = () => {
      if (burstTimer !== null) {
        window.clearTimeout(burstTimer);
        burstTimer = null;
      }
      if (buffer.length >= 3) {
        const scanned = buffer.trim().toUpperCase();
        buffer = '';
        executeScanFeedback(feedbackModeRef.current);
        setIsScanning(false);
        void executeLookup(scanned);
      } else {
        buffer = '';
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isInputFocused =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (isInputFocused) {
        return;
      }

      const now = Date.now();
      if (now - lastKeyTime > 120) {
        buffer = '';
      }
      lastKeyTime = now;

      if (event.key === 'Enter' || event.key === 'Tab') {
        if (buffer.length >= 3) {
          event.preventDefault();
          flushCapturedBarcode();
        } else {
          buffer = '';
        }
        return;
      }

      if (event.key.length === 1 && /^[a-zA-Z0-9\-_./]$/.test(event.key)) {
        buffer += event.key;
        if (burstTimer !== null) {
          window.clearTimeout(burstTimer);
        }
        if (buffer.length >= 4) {
          burstTimer = window.setTimeout(() => {
            flushCapturedBarcode();
          }, 130);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      if (burstTimer !== null) {
        window.clearTimeout(burstTimer);
      }
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isApprovedSession, activePanel, executeLookup]);

  // Brief initial auth status check before rendering gate
  if (!authStatusLoaded && !isApprovedSession) {
    return (
      <div className="min-h-screen-safe flex w-full flex-col items-center justify-center bg-[#F6F7F9] px-4 text-center">
        <img
          src="/demaadi-logo.png"
          alt="Demaadi"
          className="h-14 w-14 animate-pulse rounded-2xl object-cover shadow-sm"
        />
        <p className="mt-3 font-display text-sm font-bold text-slate-800">Demaadi</p>
        <p className="mt-1 text-xs text-slate-500">Checking authorization...</p>
      </div>
    );
  }

  // Enforce full-screen access gate over the entire app until an approved user (online or remembered offline) signs in
  if (!isApprovedSession || !currentUser) {
    return (
      <AuthGate
        authStatus={authStatus}
        isOnline={isOnline}
        externalNotice={authNotice}
        onAuthenticated={handleAuthenticated}
        onBootstrapCompleted={() => {
          void refreshAuthStatus();
        }}
      />
    );
  }

  const syncProgress = dbStats?.syncProgress;
  const syncPct =
    syncProgress && syncProgress.total > 0
      ? Math.min(100, Math.round((syncProgress.processed / syncProgress.total) * 100))
      : 0;

  return (
    <div className="h-screen-safe lg:h-screen-safe-auto flex w-full flex-col overflow-hidden bg-[#F6F7F9] text-[#0B1220] lg:overflow-visible">
      {/* Crimson Red Top App Bar */}
      <header className="z-30 shrink-0 bg-[#C8161D] text-white shadow-sm lg:sticky lg:top-0">
        <div className="mx-auto flex h-11 max-w-6xl items-center justify-between gap-1.5 px-2 sm:h-14 sm:gap-3 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={handleHeaderBack}
              aria-label={
                activePanel !== 'scanner' ? 'Back to price scanner' : 'Reset scanner to standby'
              }
              title={activePanel !== 'scanner' ? 'Back to scanner' : 'Reset to standby'}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-10 sm:w-10"
            >
              <ArrowLeft className="h-4 w-4 sm:h-5 sm:w-5" />
            </button>

            <img
              src="/demaadi-logo.png"
              alt="Demaadi"
              className="h-7 w-7 shrink-0 rounded-lg object-cover shadow-xs sm:h-8 sm:w-8"
            />

            <h1 className="truncate font-display text-xs font-bold tracking-tight text-white sm:text-lg">
              Demaadi
            </h1>
          </div>

          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            {/* Offline Mode Indicator + Database Icon (Active ONLY for Admin) */}
            {(() => {
              const isAdmin = currentUser.role === 'admin';
              return (
                <button
                  type="button"
                  disabled={!isAdmin}
                  aria-disabled={!isAdmin}
                  onClick={() => {
                    if (!isAdmin) return;
                    setIsScanning(false);
                    setActivePanel((prev) => (prev === 'database' ? 'scanner' : 'database'));
                  }}
                  aria-label={
                    !isAdmin
                      ? !isOnline
                        ? 'Offline mode active — database icon restricted to admin'
                        : isSyncing
                          ? 'Daily sync running — database icon restricted to admin'
                          : 'Database icon active only for admin'
                      : !isOnline
                        ? 'Offline mode active — open internal database'
                        : isSyncing
                          ? 'Syncing catalog — view database'
                          : 'Open internal database and recent scans'
                  }
                  title={
                    !isAdmin
                      ? !isOnline
                        ? 'Offline mode active (database access for admin only)'
                        : isSyncing
                          ? 'Daily sync in progress (database access for admin only)'
                          : 'Database access active only for admin'
                      : !isOnline
                        ? 'Offline mode — using stored database'
                        : isSyncing
                          ? 'Updating database from live catalog server'
                          : 'Database & recent scans'
                  }
                  className={`flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-10 sm:px-3 ${
                    !isAdmin
                      ? `cursor-not-allowed ${
                          !isOnline
                            ? 'bg-[#040D1E]/45 text-[#FCD223]'
                            : isSyncing
                              ? 'bg-white/15 text-white/90'
                              : 'text-white/40 opacity-60'
                        }`
                      : !isOnline
                        ? 'bg-[#040D1E]/35 text-[#FCD223] hover:bg-[#040D1E]/50'
                        : activePanel === 'database'
                          ? 'bg-white/25 text-white'
                          : 'text-white hover:bg-white/15'
                  }`}
                >
                  {!isOnline ? (
                    <>
                      <WifiOff className="h-4 w-4 shrink-0" />
                      <span className="hidden text-xs font-bold sm:inline">Offline</span>
                    </>
                  ) : isSyncing ? (
                    <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
                  ) : (
                    <Database className="h-4 w-4 shrink-0" />
                  )}
                </button>
              );
            })()}

            {/* Admin User Control Button (Admins only) */}
            {currentUser.role === 'admin' && (
              <button
                type="button"
                onClick={() => {
                  setIsScanning(false);
                  setActivePanel((prev) => (prev === 'admin' ? 'scanner' : 'admin'));
                }}
                aria-label="Manage user approvals and accounts"
                title="Admin User Control"
                className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-10 sm:w-10 ${
                  activePanel === 'admin' ? 'bg-white/25 text-white' : 'text-white hover:bg-white/15'
                }`}
              >
                <ShieldCheck className="h-4 w-4 sm:h-5 sm:w-5" />
                {pendingAdminCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#FCD223] px-1 text-[10px] font-extrabold text-[#0B1220]">
                    {pendingAdminCount}
                  </span>
                )}
              </button>
            )}

            {/* User Profile & Password Change Button */}
            <button
              type="button"
              onClick={() => {
                setIsScanning(false);
                setActivePanel((prev) => (prev === 'profile' ? 'scanner' : 'profile'));
              }}
              aria-label="Open profile and password settings"
              title={`Profile (@${currentUser.username})`}
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-10 sm:w-10 ${
                activePanel === 'profile' ? 'bg-white/25 text-white' : 'text-white hover:bg-white/15'
              }`}
            >
              <UserIcon className="h-4 w-4 sm:h-5 sm:w-5" />
            </button>

            <PWAInstallButton compact />

            {/* Text Scale Adjuster (- T 1x +) */}
            <div
              role="group"
              aria-label="Adjust display text size"
              className="flex items-center rounded-full bg-white/15 px-0.5 py-0.5 sm:px-1.5 sm:py-1"
            >
              <button
                type="button"
                onClick={() => setScaleIndex((prev) => Math.max(0, prev - 1))}
                disabled={scaleIndex === 0}
                aria-label="Decrease text size"
                className="flex h-6 w-6 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:opacity-40 sm:h-7 sm:w-7"
              >
                <Minus className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
              </button>

              <span className="min-w-[34px] px-0.5 text-center font-mono text-[10px] font-bold text-white sm:min-w-[46px] sm:px-1 sm:text-xs">
                <span className="font-serif text-[11px] font-semibold sm:text-sm">T</span>{' '}
                {`${textScale}x`}
              </span>

              <button
                type="button"
                onClick={() => setScaleIndex((prev) => Math.min(SCALE_STEPS.length - 1, prev + 1))}
                disabled={scaleIndex === SCALE_STEPS.length - 1}
                aria-label="Increase text size"
                className="flex h-6 w-6 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:opacity-40 sm:h-7 sm:w-7"
              >
                <Plus className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
              </button>
            </div>

            {/* Fullscreen Toggle (shown where supported) */}
            {canFullscreen && (
              <button
                type="button"
                onClick={handleToggleFullscreen}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-10 sm:w-10"
              >
                {isFullscreen ? (
                  <Minimize2 className="h-4 w-4 sm:h-5 sm:w-5" />
                ) : (
                  <Maximize2 className="h-4 w-4 sm:h-5 sm:w-5" />
                )}
              </button>
            )}

            {/* Exit Button */}
            <button
              type="button"
              onClick={() => void handleExitApp()}
              aria-label="Exit session"
              title="Exit"
              className="flex h-8 shrink-0 items-center justify-center gap-1 rounded-full bg-white/15 px-2 text-xs font-bold text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-10 sm:px-3"
            >
              <LogOut className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              <span className="hidden sm:inline">Exit</span>
            </button>
          </div>
        </div>
      </header>

      {/* Automatic App Update Banner */}
      {appUpdateBanner && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 border-b border-emerald-300 bg-emerald-50 px-3 py-1.5 text-emerald-950 sm:px-6"
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 text-xs font-semibold">
            <div className="flex min-w-0 items-center gap-2">
              <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-700" />
              <span className="truncate">
                New app update pushed — applying automatically...
              </span>
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="shrink-0 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-800 whitespace-nowrap"
            >
              Reload Now
            </button>
          </div>
        </div>
      )}

      {/* Admin Signup Approval Notification Banner */}
      {currentUser.role === 'admin' && adminApprovalAlert && activePanel !== 'admin' && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 border-b border-amber-300 bg-amber-50 px-3 py-1.5 text-amber-950 sm:px-6"
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 text-xs font-semibold">
            <div className="flex min-w-0 items-center gap-2">
              <Bell className="h-3.5 w-3.5 shrink-0 text-[#C8161D]" />
              <span className="truncate">{adminApprovalAlert}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setIsScanning(false);
                  setActivePanel('admin');
                }}
                className="rounded-lg bg-[#C8161D] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#a91218] whitespace-nowrap"
              >
                Review
              </button>
              <button
                type="button"
                onClick={() => setAdminApprovalAlert(null)}
                aria-label="Dismiss approval notification"
                className="flex h-6 w-6 items-center justify-center rounded text-amber-800 hover:bg-amber-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Daily Sync Alert Banner */}
      {isSyncing && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 border-b border-[#8FCBFF] bg-[#EAF5FF] px-3 py-1.5 text-[#0B4A8A] sm:px-6"
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 text-xs font-semibold">
            <div className="flex min-w-0 items-center gap-2">
              <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[#0B63B8]" />
              <span className="truncate">
                Daily database sync running — updating prices &amp; barcodes from live catalog server
              </span>
            </div>
            {syncProgress && syncProgress.total > 0 && (
              <span className="shrink-0 font-mono text-[11px] font-bold">
                {syncProgress.processed.toLocaleString()}/{syncProgress.total.toLocaleString()} (
                {syncPct}%)
              </span>
            )}
          </div>
          {syncProgress && syncProgress.total > 0 && (
            <div className="mx-auto mt-1 h-1 max-w-6xl overflow-hidden rounded-full bg-sky-200">
              <div
                className="h-full rounded-full bg-[#0B63B8] transition-all duration-300"
                style={{width: `${syncPct}%`}}
              />
            </div>
          )}
        </div>
      )}

      {!isSyncing && syncDoneBanner && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 border-b border-emerald-200 bg-emerald-50 px-3 py-1.5 text-emerald-800 sm:px-6"
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 text-xs font-semibold">
            <div className="flex min-w-0 items-center gap-2">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
              <span className="truncate">{syncDoneBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setSyncDoneBanner(null)}
              aria-label="Dismiss sync notification"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-emerald-700 hover:bg-emerald-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col overflow-hidden px-2.5 pt-1.5 pb-1.5 sm:px-6 sm:py-5 lg:block lg:flex-initial lg:overflow-visible">
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center py-10 text-xs font-semibold text-slate-500">
              Loading view...
            </div>
          }
        >
          {activePanel === 'database' && currentUser.role === 'admin' ? (
            <div className="mx-auto h-full w-full max-w-2xl overflow-y-auto pr-0.5 lg:h-auto lg:overflow-visible">
              <ScanHistoryList
                entries={history}
                dbStats={dbStats}
                isSyncing={isSyncing}
                isOnline={isOnline}
                onSyncNow={() => void handleManualSync()}
                onSelectEntry={(selectedBarcode) => {
                  setActivePanel('scanner');
                  setIsScanning(false);
                  void executeLookup(selectedBarcode);
                }}
                onClearHistory={() => setHistory([])}
                onLinkBarcode={handleLinkBarcode}
              />
            </div>
          ) : activePanel === 'profile' ? (
            <div className="mx-auto h-full w-full max-w-2xl overflow-y-auto pr-0.5 lg:h-auto lg:overflow-visible">
              <ProfileView
                user={currentUser}
                authToken={authToken}
                isOnline={isOnline}
                isOfflineSession={isOfflineSession}
                envAdminOverride={Boolean(authStatus?.envAdminOverride)}
                defaultAdminUsername={authStatus?.defaultAdminUsername}
                dbStats={dbStats}
                onUserUpdated={handleUserUpdated}
                onSelectCode={(selectedCode) => {
                  setActivePanel('scanner');
                  setIsScanning(false);
                  void executeLookup(selectedCode);
                }}
                onLogout={handleLogout}
              />
            </div>
          ) : activePanel === 'admin' && currentUser.role === 'admin' ? (
            <div className="mx-auto h-full w-full max-w-3xl overflow-y-auto pr-0.5 lg:h-auto lg:overflow-visible">
              <AdminUsersPanel
                authToken={authToken}
                currentUser={currentUser}
                isOnline={isOnline}
                onPendingCountChange={setPendingAdminCount}
                onSessionUpgraded={(token, user) => {
                  authTokenRef.current = token;
                  setAuthToken(token);
                  setCurrentUser(user);
                  setIsOfflineSession(false);
                  void saveRememberedLogin(user);
                }}
              />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col justify-between gap-1.5 overflow-y-auto sm:gap-3 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6 lg:overflow-visible">
              {/* Scanner + Query Box + Desktop Action Buttons */}
              <div className="flex shrink-0 flex-col lg:col-span-5 lg:space-y-3">
                <BarcodeScannerViewport
                  barcode={barcode}
                  isScanning={isScanning}
                  isLoading={isLoading}
                  inputRef={inputRef}
                  feedbackMode={feedbackMode}
                  onFeedbackModeChange={(mode) => {
                    setFeedbackMode(mode);
                    saveScanFeedbackMode(mode);
                  }}
                  onBarcodeChange={(value) => setBarcode(value)}
                  onSubmitLookup={handleFormSubmit}
                  onBarcodeDetected={handleBarcodeDetected}
                />

                {/* Desktop Action Bar (Clear & Scan) */}
                <div className="hidden grid-cols-2 gap-3 lg:grid">
                  <button
                    type="button"
                    onClick={handleClear}
                    className="inline-flex min-h-[54px] items-center justify-center gap-2 rounded-2xl bg-[#FCD223] px-5 py-3 text-base font-bold text-[#0B1220] shadow-xs transition-colors hover:bg-[#F2C60D] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="h-5 w-5" />
                    <span>Clear</span>
                  </button>

                  <button
                    type="button"
                    onClick={isScanning ? handleStopScan : handleStartScan}
                    className={`inline-flex min-h-[54px] items-center justify-center gap-2 rounded-2xl px-5 py-3 text-base font-bold text-white shadow-xs transition-colors active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 whitespace-nowrap shrink-0 ${
                      isScanning
                        ? 'bg-slate-800 hover:bg-slate-900 focus-visible:outline-slate-900'
                        : 'bg-[#EA3829] hover:bg-[#D52C1E] focus-visible:outline-[#EA3829]'
                    }`}
                  >
                    {isScanning ? (
                      <Square className="h-5 w-5" />
                    ) : (
                      <ScanBarcode className="h-5 w-5" />
                    )}
                    <span>{isScanning ? 'Stop Scan' : 'Scan'}</span>
                  </button>
                </div>
              </div>

              {/* Color-Coded Item Price Display Cards + Mobile Action Buttons */}
              <div className="flex shrink-0 flex-col gap-1.5 sm:gap-3 lg:col-span-7">
                <PriceDisplayCard
                  barcode={barcode}
                  isLoading={isLoading}
                  isOnline={isOnline}
                  result={lookupResult}
                  textScale={textScale}
                  onRetry={() => {
                    if (barcode) {
                      void executeLookup(barcode);
                    }
                  }}
                  onLinkBarcode={handleLinkBarcode}
                />

                {/* Mobile Action Bar (Clear & Scan) matching reference bottom placement */}
                <div className="grid shrink-0 grid-cols-2 gap-2.5 lg:hidden">
                  <button
                    type="button"
                    onClick={handleClear}
                    className="inline-flex h-11 items-center justify-center gap-2 rounded-2xl bg-[#FCD223] px-4 text-sm font-bold text-[#0B1220] shadow-xs transition-colors hover:bg-[#F2C60D] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap shrink-0 sm:h-13 sm:text-base"
                  >
                    <RotateCcw className="h-4 w-4 sm:h-5 sm:w-5" />
                    <span>Clear</span>
                  </button>

                  <button
                    type="button"
                    onClick={isScanning ? handleStopScan : handleStartScan}
                    className={`inline-flex h-11 items-center justify-center gap-2 rounded-2xl px-4 text-sm font-bold text-white shadow-xs transition-colors active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 whitespace-nowrap shrink-0 sm:h-13 sm:text-base ${
                      isScanning
                        ? 'bg-slate-800 hover:bg-slate-900 focus-visible:outline-slate-900'
                        : 'bg-[#EA3829] hover:bg-[#D52C1E] focus-visible:outline-[#EA3829]'
                    }`}
                  >
                    {isScanning ? (
                      <Square className="h-4 w-4 sm:h-5 sm:w-5" />
                    ) : (
                      <ScanBarcode className="h-4 w-4 sm:h-5 sm:w-5" />
                    )}
                    <span>{isScanning ? 'Stop Scan' : 'Scan'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </Suspense>
      </main>
    </div>
  );
}
