import {type CSSProperties, type FormEvent, Suspense, lazy, useCallback, useEffect, useRef, useState} from 'react';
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
import {AuthGate, type AuthSuccessOptions} from './components/AuthGate.tsx';
import {PWAInstallButton} from './components/PWAInstallButton.tsx';
import {SubscriptionLockScreen} from './components/SubscriptionLockScreen.tsx';
import {apiUrl} from './utils/apiUrl.ts';
import {
  type MomoAccessEvaluation,
  type MomoStoredUser,
  authUserToMomoStoredUser,
  clearActiveMomoSession,
  evaluateMomoAccess,
  getLocalDateString,
  momoUserToAuthUser,
  restoreActiveMomoSession,
  syncEvaluatedStatusInStorage,
} from './utils/momoSubscription.ts';
import {
  clearCachedActiveSession,
  restoreCachedOfflineSession,
  saveOfflineActiveSession,
  saveOnlineAuthSession,
} from './utils/offlineAuth.ts';
import {TEXT_SCALE_STEPS, loadSavedScaleIndex, saveScaleIndex} from './utils/textScale.ts';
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
const AppUserGuideModal = lazy(() =>
  import('./components/AppUserGuideModal.tsx').then((m) => ({default: m.AppUserGuideModal})),
);
const BarcodeScannerViewport = lazy(() =>
  import('./components/BarcodeScannerViewport.tsx').then((m) => ({
    default: m.BarcodeScannerViewport,
  })),
);
const LandingHome = lazy(() =>
  import('./components/LandingHome.tsx').then((m) => ({default: m.LandingHome})),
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
const StockReceivingPanel = lazy(() =>
  import('./components/StockReceivingPanel.tsx').then((m) => ({default: m.StockReceivingPanel})),
);
const StockReportsPanel = lazy(() =>
  import('./components/StockReportsPanel.tsx').then((m) => ({default: m.StockReportsPanel})),
);
import type {ExpiryPreset, ReportTab} from './components/StockReportsPanel.tsx';
import {
  clearScanHistoryInRedis,
  ensureCatalogSeeded,
  fetchExpiryRegisterSummary,
  fetchScanHistoryFromRedis,
  fetchStockReceipts,
  getDatabaseStats,
  getOrCreateClientDeviceId,
  getTodayDateString,
  linkBarcodeToItem,
  lookupItemSmart,
  recordLocalAppUse,
  runDailyDatabaseSync,
  saveScanHistoryToRedis,
  saveScanToD1,
  setCatalogAuthCallbacks,
  syncAppUsageWithServer,
  syncBarcodesSnapshot,
  syncExpiryRegisterSnapshot,
  syncPendingD1Scans,
  syncPendingStockReceipts,
} from './db/catalogDb.ts';
import {useOnlineStatus} from './hooks/useOnlineStatus.ts';
import type {
  AuthMessageResponse,
  AuthSessionResponse,
  AuthStatusResponse,
  AuthUser,
  DatabaseStats,
  LookupResponse,
  ScanHistoryEntry,
} from './types/catalog.ts';

type ActivePanel =
  | 'home'
  | 'scanner'
  | 'receiving'
  | 'reports'
  | 'database'
  | 'profile'
  | 'admin';

const MAX_HISTORY_ITEMS = 15;
const ONLINE_SESSION_FLAG_KEY = 'demaadi_has_online_session_v1';

function setOnlineSessionFlag(active: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (active) {
      window.localStorage.setItem(ONLINE_SESSION_FLAG_KEY, '1');
    } else {
      window.localStorage.removeItem(ONLINE_SESSION_FLAG_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function hasOnlineSessionFlag(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(ONLINE_SESSION_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = 5000,
): Promise<Response> {
  const target = apiUrl(input);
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

  // Authentication & role state backed by Upstash Redis session cookie
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authStatusLoaded, setAuthStatusLoaded] = useState(false);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [momoUser, setMomoUser] = useState<MomoStoredUser | null>(null);
  const [showSubscriptionPage, setShowSubscriptionPage] = useState(false);
  const [subscriptionNotice, setSubscriptionNotice] = useState<string | null>(null);
  const [todayDateStr, setTodayDateStr] = useState<string>(() => getLocalDateString());
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [pendingAdminCount, setPendingAdminCount] = useState(0);

  // Scanner & panel state
  const [activePanel, setActivePanel] = useState<ActivePanel>('home');
  const [reportInitialTab, setReportInitialTab] = useState<ReportTab>('register');
  const [reportPreset, setReportPreset] = useState<ExpiryPreset>('all');
  const [reportPresetNonce, setReportPresetNonce] = useState(0);
  const [expiryRegisterCount, setExpiryRegisterCount] = useState(0);
  const [receiptSummary, setReceiptSummary] = useState<{
    total: number;
    expiringSoon: number;
    expiring7Days: number;
    expiring14Days: number;
  }>({
    total: 0,
    expiringSoon: 0,
    expiring7Days: 0,
    expiring14Days: 0,
  });
  const [barcode, setBarcode] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncDoneBanner, setSyncDoneBanner] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<LookupResponse | null>(null);
  const [history, setHistory] = useState<ScanHistoryEntry[]>([]);
  const [dbStats, setDbStats] = useState<DatabaseStats | null>(null);
  const [scaleIndex, setScaleIndex] = useState<number>(() => loadSavedScaleIndex());
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [canFullscreen] = useState(() => isFullscreenSupported());
  const [feedbackMode, setFeedbackMode] = useState<ScanFeedbackMode>(() =>
    loadScanFeedbackMode(),
  );
  const [adminApprovalAlert, setAdminApprovalAlert] = useState<string | null>(null);
  const [appUpdateBanner, setAppUpdateBanner] = useState(false);
  const [pendingScannedBarcode, setPendingScannedBarcode] = useState<string | null>(null);
  const [showUserGuide, setShowUserGuide] = useState(false);

  const authTokenRef = useRef<string | null>(null);
  const lastAuthPasswordRef = useRef<string>('');
  const authEpochRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const activeRequestIdRef = useRef(0);
  const syncDoneTimerRef = useRef<number | null>(null);
  const hasRecordedSessionUseRef = useRef(false);
  const prevOnlineRef = useRef(isOnline);
  const lastPendingCountRef = useRef<number | null>(null);
  const feedbackModeRef = useRef<ScanFeedbackMode>(feedbackMode);
  feedbackModeRef.current = feedbackMode;

  const effectiveMomoUser: MomoStoredUser | null =
    momoUser ?? (currentUser ? authUserToMomoStoredUser(currentUser, todayDateStr) : null);

  const momoEvaluation: MomoAccessEvaluation | null = effectiveMomoUser
    ? evaluateMomoAccess(effectiveMomoUser, todayDateStr)
    : null;

  const isApprovedSession = Boolean(
    currentUser &&
      currentUser.status === 'approved' &&
      (Boolean(authToken) || isOfflineSession || Boolean(effectiveMomoUser)),
  );
  const effectiveOnline = isOnline && !isOfflineSession;
  const textScale = TEXT_SCALE_STEPS[scaleIndex] ?? 1;

  useEffect(() => {
    saveScaleIndex(scaleIndex);
  }, [scaleIndex]);

  useEffect(() => {
    const syncScale = () => {
      setScaleIndex(loadSavedScaleIndex());
    };
    window.addEventListener('demaadi:text-scale-changed', syncScale);
    window.addEventListener('storage', syncScale);
    return () => {
      window.removeEventListener('demaadi:text-scale-changed', syncScale);
      window.removeEventListener('storage', syncScale);
    };
  }, []);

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
      const res = await fetchWithTimeout('/api/auth/status', {}, 4000);
      if (res.ok) {
        const data = (await res.json()) as AuthStatusResponse;
        setAuthStatus(data);
      }
    } catch {
      // Offline or timed out
    }
  }, []);

  const handleUnauthorized = useCallback(
    (reason?: string) => {
      authEpochRef.current += 1;
      activeRequestIdRef.current += 1;
      authTokenRef.current = null;
      lastAuthPasswordRef.current = '';
      setOnlineSessionFlag(false);
      clearCachedActiveSession();
      setIsOfflineSession(false);
      setAuthToken(null);
      setCurrentUser(null);
      setIsScanning(false);
      setActivePanel('home');
      setPendingAdminCount(0);
      setAuthNotice(reason || 'Your session expired. Please sign in again.');
      void refreshAuthStatus();
    },
    [refreshAuthStatus],
  );

  useEffect(() => {
    setCatalogAuthCallbacks({
      getToken: () => authTokenRef.current,
      onUnauthorized: handleUnauthorized,
    });
  }, [handleUnauthorized]);

  // Re-check local calendar date every minute and whenever window regains focus or localStorage updates
  useEffect(() => {
    const checkCalendarAndStorage = () => {
      const nextToday = getLocalDateString();
      setTodayDateStr(nextToday);
      const restored = restoreActiveMomoSession(nextToday);
      if (restored) {
        setMomoUser(restored.user);
        setCurrentUser(momoUserToAuthUser(restored.user, nextToday));
      }
    };

    const intervalId = window.setInterval(checkCalendarAndStorage, 60_000);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        checkCalendarAndStorage();
      }
    };
    window.addEventListener('focus', checkCalendarAndStorage);
    window.addEventListener('storage', checkCalendarAndStorage);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', checkCalendarAndStorage);
      window.removeEventListener('storage', checkCalendarAndStorage);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, []);

  // On page load: check localStorage MoMo session, online session cookie, and cached offline session
  useEffect(() => {
    let active = true;
    const bootstrapEpoch = authEpochRef.current;

    async function checkSessionOnLoad() {
      const today = getLocalDateString();
      setTodayDateStr(today);

      const localMomo = restoreActiveMomoSession(today);
      if (localMomo && active && bootstrapEpoch === authEpochRef.current) {
        hasRecordedSessionUseRef.current = true;
        authTokenRef.current = null;
        setAuthToken(null);
        setIsOfflineSession(false);
        setMomoUser(localMomo.user);
        setCurrentUser(momoUserToAuthUser(localMomo.user, today));
        setAuthNotice(null);
        setAuthStatusLoaded(true);
        void recordLocalAppUse('session', !navigator.onLine);
        void refreshAuthStatus();
        return;
      }

      if (navigator.onLine && hasOnlineSessionFlag()) {
        try {
          const res = await fetchWithTimeout('/api/auth/session', {method: 'GET'}, 4000);
          if (res.ok && active && bootstrapEpoch === authEpochRef.current) {
            const data = (await res.json()) as Partial<AuthSessionResponse>;
            if (data.token && data.user && data.user.status === 'approved') {
              hasRecordedSessionUseRef.current = true;
              authTokenRef.current = data.token;
              setAuthToken(data.token);
              setIsOfflineSession(false);
              setMomoUser(null);
              setCurrentUser(data.user);
              setAuthNotice(null);
              setAuthStatusLoaded(true);
              void saveOnlineAuthSession(data.user);
              void recordLocalAppUse('session', false);
              void refreshAuthStatus();
              return;
            }
          }
          if (res.status === 403 && active && bootstrapEpoch === authEpochRef.current) {
            const errData = (await res.json().catch(() => ({}))) as Partial<AuthMessageResponse>;
            if (errData.code === 'TRIAL_EXPIRED' && errData.user) {
              authTokenRef.current = null;
              setAuthToken(null);
              setIsOfflineSession(false);
              setMomoUser(authUserToMomoStoredUser(errData.user, today));
              setCurrentUser(errData.user);
              setAuthStatusLoaded(true);
              void refreshAuthStatus();
              return;
            }
          }
          if (res.status === 401) {
            setOnlineSessionFlag(false);
          }
        } catch {
          // Server unreachable -> fall through to cached offline session
        }
      }

      const cached = restoreCachedOfflineSession({allowExpired: true});
      if (cached && active && bootstrapEpoch === authEpochRef.current) {
        hasRecordedSessionUseRef.current = true;
        authTokenRef.current = null;
        setAuthToken(null);
        setIsOfflineSession(true);
        setMomoUser(null);
        setCurrentUser(cached.user);
        setAuthNotice(null);
        setAuthStatusLoaded(true);
        void recordLocalAppUse('session', true);
        if (navigator.onLine) {
          void refreshAuthStatus();
        }
        return;
      }

      if (active && bootstrapEpoch === authEpochRef.current) {
        authTokenRef.current = null;
        setIsOfflineSession(false);
        setAuthToken(null);
        setMomoUser(null);
        setCurrentUser(null);
        setAuthStatusLoaded(true);
      }

      void refreshAuthStatus();
    }

    void checkSessionOnLoad();
    return () => {
      active = false;
    };
  }, [refreshAuthStatus]);

  // Pre-seed the bundled default catalog into IndexedDB for offline barcode search speed
  useEffect(() => {
    void ensureCatalogSeeded().catch(() => {});
  }, []);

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

  const refreshReceiptSummary = useCallback(async () => {
    if (!isApprovedSession || !currentUser) {
      return;
    }
    try {
      const [{receipts}, registerSummary] = await Promise.all([
        fetchStockReceipts(isOnline, {
          userStoreBranch: currentUser.storeBranch,
          isAdmin: currentUser.role === 'admin',
        }),
        fetchExpiryRegisterSummary(isOnline).catch(() => null),
      ]);
      const today = getTodayDateString();
      const todayMs = new Date(`${today}T00:00:00`).getTime();
      let expiringSoon = 0;
      let expiring7Days = 0;
      let expiring14Days = 0;
      for (const r of receipts) {
        const expMs = new Date(`${r.expiryDate}T00:00:00`).getTime();
        if (Number.isNaN(expMs)) continue;
        const diffDays = Math.round((expMs - todayMs) / (1000 * 60 * 60 * 24));
        if (diffDays <= 30) expiringSoon += 1;
        if (diffDays >= 0 && diffDays <= 7) expiring7Days += 1;
        if (diffDays >= 0 && diffDays <= 14) expiring14Days += 1;
      }
      setReceiptSummary({total: receipts.length, expiringSoon, expiring7Days, expiring14Days});
      if (registerSummary?.available) {
        setExpiryRegisterCount(registerSummary.summary.totalRecords);
      }
    } catch {
      // Ignore transient receipt summary error
    }
  }, [isApprovedSession, currentUser, isOnline]);

  useEffect(() => {
    const wentOnline = isOnline && !prevOnlineRef.current;
    prevOnlineRef.current = isOnline;
    if (wentOnline && !isApprovedSession) {
      void refreshAuthStatus();
    }
    if (wentOnline && isApprovedSession) {
      const runReconnectSync = async () => {
        if (isOfflineSession && !authTokenRef.current) {
          try {
            const sessionRes = await fetchWithTimeout(
              '/api/auth/session',
              {method: 'GET', credentials: 'include'},
              5000,
            );
            if (sessionRes.ok) {
              const data = (await sessionRes.json().catch(() => ({}))) as Partial<AuthSessionResponse>;
              if (data.token && data.user && data.user.status === 'approved') {
                authTokenRef.current = data.token;
                setAuthToken(data.token);
                setCurrentUser(data.user);
                setIsOfflineSession(false);
                void saveOnlineAuthSession(data.user);
              }
            }
          } catch {
            // Remain safely in offline session if server is still unreachable
          }
        }
        void syncPendingD1Scans();
        if (authTokenRef.current) {
          void triggerDailySyncIfDue(false);
          void syncBarcodesSnapshot();
          void syncPendingStockReceipts().then(() => {
            void refreshReceiptSummary();
          });
          void syncAppUsageWithServer(true).then(() =>
            getDatabaseStats().then(setDbStats).catch(() => {}),
          );
          void fetchExpiryRegisterSummary(true).then((summary) => {
            if (summary?.available && !summary.syncedOffline) {
              void syncExpiryRegisterSnapshot().then(() => refreshReceiptSummary());
            }
          });
        }
      };
      void runReconnectSync();
    }
  }, [
    isOnline,
    isApprovedSession,
    isOfflineSession,
    refreshAuthStatus,
    triggerDailySyncIfDue,
    refreshReceiptSummary,
  ]);

  const handleAuthenticated = useCallback(
    (token: string | null, user: AuthUser, options?: AuthSuccessOptions) => {
      authEpochRef.current += 1;
      hasRecordedSessionUseRef.current = true;
      const today = getLocalDateString();
      setTodayDateStr(today);
      if (options?.plainPassword) {
        lastAuthPasswordRef.current = options.plainPassword;
      }

      if (options?.momoUser) {
        const synced = syncEvaluatedStatusInStorage(options.momoUser, today);
        authTokenRef.current = token;
        setAuthToken(token);
        setOnlineSessionFlag(Boolean(token));
        setIsOfflineSession(Boolean(options?.isOfflineSession));
        setMomoUser(synced.user);
        setCurrentUser({
          ...user,
          ...momoUserToAuthUser(synced.user, today),
          id: user.id,
          username: user.username,
          email: user.email,
        });
        setShowSubscriptionPage(false);
        setSubscriptionNotice(null);
        setAuthNotice(null);
        setActivePanel('home');
        void saveOnlineAuthSession(user, options?.plainPassword);
        void recordLocalAppUse('session', !navigator.onLine);
        return;
      }

      const offline = Boolean(options?.isOfflineSession || !token);
      clearActiveMomoSession();
      authTokenRef.current = offline ? null : token;
      setAuthToken(offline ? null : token);
      setOnlineSessionFlag(!offline && Boolean(token));
      setIsOfflineSession(offline);
      setMomoUser(null);
      setCurrentUser(user);
      setShowSubscriptionPage(false);
      setSubscriptionNotice(null);
      setAuthNotice(null);
      setActivePanel('home');
      if (offline) {
        saveOfflineActiveSession(user);
      } else {
        void saveOnlineAuthSession(user, options?.plainPassword);
      }
      void recordLocalAppUse('session', offline);
    },
    [],
  );

  const handleUserUpdated = useCallback(
    (updatedUser: AuthUser, nextToken?: string, updatedPassword?: string) => {
      setCurrentUser(updatedUser);
      if (updatedPassword) {
        lastAuthPasswordRef.current = updatedPassword;
      }
      if (nextToken) {
        authTokenRef.current = nextToken;
        setAuthToken(nextToken);
        setOnlineSessionFlag(true);
        setIsOfflineSession(false);
        void saveOnlineAuthSession(updatedUser, updatedPassword);
      } else if (isOfflineSession) {
        saveOfflineActiveSession(updatedUser);
      } else if (!momoUser) {
        void saveOnlineAuthSession(updatedUser, updatedPassword);
      }
    },
    [isOfflineSession, momoUser],
  );

  const handleLogout = useCallback(async () => {
    const tokenToRevoke = authTokenRef.current;
    authEpochRef.current += 1;
    activeRequestIdRef.current += 1;
    hasRecordedSessionUseRef.current = false;
    authTokenRef.current = null;
    lastAuthPasswordRef.current = '';
    setOnlineSessionFlag(false);
    clearActiveMomoSession();
    clearCachedActiveSession();
    setIsOfflineSession(false);
    setAuthToken(null);
    setMomoUser(null);
    setShowSubscriptionPage(false);
    setSubscriptionNotice(null);
    setCurrentUser(null);
    setIsScanning(false);
    setBarcode('');
    setLookupResult(null);
    setHistory([]);
    setReceiptSummary({total: 0, expiringSoon: 0, expiring7Days: 0, expiring14Days: 0});
    setActivePanel('home');
    setPendingAdminCount(0);
    setAdminApprovalAlert(null);
    lastPendingCountRef.current = null;
    setSyncDoneBanner(null);
    setAuthNotice('You have been signed out.');

    try {
      const headers: Record<string, string> = {
        'X-Requested-With': 'XMLHttpRequest',
        'X-Device-Id': getOrCreateClientDeviceId(),
      };
      if (tokenToRevoke) {
        headers.Authorization = `Bearer ${tokenToRevoke}`;
      }
      await fetch(apiUrl('/api/auth/logout'), {
        method: 'POST',
        credentials: 'include',
        headers,
      });
    } catch {
      // Cookie & session cleanup best-effort
    }
  }, []);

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
    await handleLogout();
  }, [handleLogout]);

  // Keep admin user notification count synced directly from Redis
  useEffect(() => {
    if (!isApprovedSession || currentUser?.role !== 'admin' || !isOnline) {
      lastPendingCountRef.current = null;
      return;
    }
    let active = true;
    async function syncAdminPendingStatus() {
      try {
        const headers: Record<string, string> = {
          'X-Device-Id': getOrCreateClientDeviceId(),
        };
        if (authTokenRef.current) {
          headers.Authorization = `Bearer ${authTokenRef.current}`;
        }
        const res = await fetch(apiUrl('/api/admin/users'), {
          credentials: 'include',
          headers,
        });
        if (!res.ok) return;
        const data = (await res.json()) as {users?: AuthUser[]};
        if (active && Array.isArray(data.users)) {
          const pendingUsers = data.users.filter((u) => u.status === 'pending');
          const recoveryUsers = data.users.filter((u) => Boolean(u.adminResetRequested));
          const paymentUsers = data.users.filter((u) => Boolean(u.subscriptionPaymentRequested));
          const nextPending = data.users.filter(
            (u) =>
              u.status === 'pending' ||
              Boolean(u.adminResetRequested) ||
              Boolean(u.subscriptionPaymentRequested),
          ).length;
          const prevPending = lastPendingCountRef.current;
          setPendingAdminCount(nextPending);
          lastPendingCountRef.current = nextPending;

          if (nextPending > 0 && (prevPending === null || nextPending > prevPending)) {
            if (
              paymentUsers.length > 0 &&
              pendingUsers.length === 0 &&
              recoveryUsers.length === 0
            ) {
              const latestPay = paymentUsers[0];
              setAdminApprovalAlert(
                paymentUsers.length === 1 && latestPay
                  ? `Subscription payment confirmation submitted: ${latestPay.fullName || latestPay.username}`
                  : `${paymentUsers.length} subscription payment confirmations waiting in Admin Control.`,
              );
            } else if (recoveryUsers.length > 0 && pendingUsers.length === 0) {
              const latestRec = recoveryUsers[0];
              setAdminApprovalAlert(
                recoveryUsers.length === 1 && latestRec
                  ? `Account recovery requested: ${latestRec.fullName || latestRec.username}`
                  : `${recoveryUsers.length} account recovery requests waiting for admin.`,
              );
            } else {
              const latest = pendingUsers[0];
              setAdminApprovalAlert(
                pendingUsers.length === 1 &&
                  latest &&
                  recoveryUsers.length === 0 &&
                  paymentUsers.length === 0
                  ? `Account pending admin approval: ${latest.fullName || latest.username}`
                  : `${nextPending} user requests waiting in Admin Control.`,
              );
            }
          } else if (nextPending === 0) {
            setAdminApprovalAlert(null);
          }
        }
      } catch {
        // Ignore transient network error
      }
    }

    void syncAdminPendingStatus();
    const intervalId = window.setInterval(() => {
      void syncAdminPendingStatus();
    }, 30000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [isApprovedSession, currentUser?.role, isOnline]);

  // Load scan history from Upstash Redis when authenticated
  useEffect(() => {
    if (!isApprovedSession) {
      setHistory([]);
      return;
    }
    let active = true;
    void fetchScanHistoryFromRedis().then((entries) => {
      if (active) {
        setHistory(entries.slice(0, MAX_HISTORY_ITEMS));
      }
    });
    return () => {
      active = false;
    };
  }, [isApprovedSession, currentUser?.id]);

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
          await recordLocalAppUse('session', false);
        }
        if (navigator.onLine && authTokenRef.current) {
          await syncAppUsageWithServer(true);
          await syncBarcodesSnapshot();
          const expirySummary = await fetchExpiryRegisterSummary(true).catch(() => null);
          if (expirySummary?.available && !expirySummary.syncedOffline) {
            void syncExpiryRegisterSnapshot().then((res) => {
              if (res.ok && active) {
                setExpiryRegisterCount(res.count);
              }
            });
          }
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

  // Load receipt metrics for landing tiles when authenticated or returning home
  useEffect(() => {
    if (!isApprovedSession) {
      setReceiptSummary({total: 0, expiringSoon: 0, expiring7Days: 0, expiring14Days: 0});
      return;
    }
    if (activePanel === 'home') {
      void refreshReceiptSummary();
    }
  }, [isApprovedSession, currentUser?.id, activePanel, refreshReceiptSummary]);

  useEffect(() => {
    if (!isApprovedSession) {
      return;
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void syncPendingD1Scans();
        void syncBarcodesSnapshot();
        void syncPendingStockReceipts().then(() => {
          void refreshReceiptSummary();
        });
        void syncAppUsageWithServer(true);
        void triggerDailySyncIfDue(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [isApprovedSession, triggerDailySyncIfDue, refreshReceiptSummary]);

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
        if (data.status === 'not_found') {
          setPendingScannedBarcode(normalized);
        } else if (data.status === 'found' && data.item) {
          const itemBarcodes = [
            data.item.barcode,
            ...(data.item.barcodes ?? []),
          ]
            .filter(Boolean)
            .map((b) => String(b).trim().toUpperCase());
          if (
            pendingScannedBarcode &&
            (normalized === pendingScannedBarcode ||
              data.item.itemCode.trim().toUpperCase() === pendingScannedBarcode ||
              itemBarcodes.includes(pendingScannedBarcode))
          ) {
            setPendingScannedBarcode(null);
          }

          void saveScanToD1(
            {
              barcode: data.item.barcode || normalized,
              itemCode: data.item.itemCode,
              productName: data.item.itemName || data.item.itemCode,
              price: data.item.promoPrice || data.item.sellingPrice || '',
              store: 'Melcom',
              department: data.item.department,
              expiryDate: '',
              receiptDate: '',
              entryDate: getTodayDateString(),
              userId: currentUser?.id,
              username: currentUser?.username,
            },
            isOnline,
          );
        }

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
        void saveScanHistoryToRedis(entry).then((serverEntries) => {
          if (serverEntries) {
            setHistory(serverEntries.slice(0, MAX_HISTORY_ITEMS));
          }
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
    [
      isApprovedSession,
      isOnline,
      refreshStats,
      currentUser?.id,
      currentUser?.storeBranch,
      currentUser?.username,
      pendingScannedBarcode,
    ],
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
      const cleanNewBarcode = newBarcode.trim().toUpperCase();
      const {savedItem} = await linkBarcodeToItem(itemCode, cleanNewBarcode, isOnline);
      if (savedItem) {
        void refreshStats();
        setLookupResult((prev) =>
          prev && prev.item?.itemCode === savedItem.itemCode ? {...prev, item: savedItem} : prev,
        );
        setHistory((prev) =>
          prev.map((entry) =>
            entry.item?.itemCode === savedItem.itemCode ? {...entry, item: savedItem} : entry,
          ),
        );
        if (cleanNewBarcode && cleanNewBarcode === pendingScannedBarcode) {
          setPendingScannedBarcode(null);
        }
      }
      return savedItem;
    },
    [isApprovedSession, isOnline, refreshStats, pendingScannedBarcode],
  );

  const handleAssignBarcodeToItem = useCallback(
    async (targetItemCode: string, scannedBarcode: string) => {
      if (!isApprovedSession) {
        return null;
      }
      const cleanTarget = targetItemCode.trim().toUpperCase();
      const cleanScanned = scannedBarcode.trim().toUpperCase();
      if (!cleanTarget || !cleanScanned || cleanTarget === cleanScanned) {
        return null;
      }

      let {savedItem} = await linkBarcodeToItem(cleanTarget, cleanScanned, isOnline);
      if (!savedItem) {
        const fetched = await lookupItemSmart(cleanTarget, isOnline, {
          storeBranch: currentUser?.storeBranch,
          username: currentUser?.username,
        });
        if (fetched.status === 'found' && fetched.item) {
          const retried = await linkBarcodeToItem(fetched.item.itemCode, cleanScanned, isOnline);
          savedItem = retried.savedItem;
        }
      }

      if (!savedItem) {
        return null;
      }

      const checkedAt = new Date().toISOString();
      const updatedResponse: LookupResponse = {
        status: 'found',
        queryCode: cleanScanned,
        sourceUrl: 'Company Catalog',
        item: savedItem,
        checkedAt,
        dataSource: isOnline ? 'live' : 'database',
        syncChange: 'updated',
        message: 'Barcode stored on product detail for future lookups.',
      };

      setBarcode(cleanScanned);
      setLookupResult(updatedResponse);
      setPendingScannedBarcode(null);

      const entry: ScanHistoryEntry = {
        id: `${cleanScanned}-${Date.now()}`,
        barcode: cleanScanned,
        status: 'found',
        item: savedItem,
        message: updatedResponse.message,
        scannedAt: checkedAt,
        dataSource: updatedResponse.dataSource,
        syncChange: 'updated',
        storeBranch: currentUser?.storeBranch,
        username: currentUser?.username,
      };
      setHistory((prev) => {
        const filtered = prev.filter((item) => item.barcode !== cleanScanned);
        return [entry, ...filtered].slice(0, MAX_HISTORY_ITEMS);
      });
      void saveScanHistoryToRedis(entry).then((serverEntries) => {
        if (serverEntries) {
          setHistory(serverEntries.slice(0, MAX_HISTORY_ITEMS));
        }
      });
      void refreshStats();
      return savedItem;
    },
    [isApprovedSession, isOnline, refreshStats, currentUser?.storeBranch, currentUser?.username],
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
    setPendingScannedBarcode(null);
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
    if (activePanel !== 'home') {
      setIsScanning(false);
      setActivePanel('home');
    }
  }, [activePanel]);

  const handleExitButton = useCallback(() => {
    if (activePanel !== 'home') {
      setIsScanning(false);
      setActivePanel('home');
      return;
    }
    void handleExitApp();
  }, [activePanel, handleExitApp]);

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

  // Support phone built-in hardware barcode scanners & Bluetooth/USB wedges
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

  // Brief initial auth session check before rendering gate
  if (!authStatusLoaded && !isApprovedSession) {
    return (
      <div
        style={{'--app-text-scale': String(textScale)} as CSSProperties}
        className="app-scaled-surface min-h-screen-safe flex w-full flex-col items-center justify-center bg-[#F6F7F9] px-4 text-center"
      >
        <img
          src="/demaadi-logo.png"
          alt="Demaadi"
          className="h-14 w-14 animate-pulse rounded-2xl object-cover shadow-sm"
        />
        <p className="mt-3 font-display text-sm font-bold text-slate-800">Demaadi</p>
        <p className="mt-1 text-xs text-slate-500">Checking session...</p>
      </div>
    );
  }

  // Enforce full-screen access gate until signed in
  if (!isApprovedSession || !currentUser) {
    return (
      <AuthGate
        authStatus={authStatus}
        isOnline={isOnline}
        externalNotice={authNotice}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  // Enforce strict Dashboard lock when 30-day trial or 1-month subscription has ended,
  // or show the voluntary Subscription Renewal screen when requested from Dashboard
  if (effectiveMomoUser && momoEvaluation && (momoEvaluation.locked || showSubscriptionPage)) {
    return (
      <SubscriptionLockScreen
        user={effectiveMomoUser}
        evaluation={momoEvaluation}
        authToken={authToken}
        accountIdentifier={currentUser.username || currentUser.email || currentUser.phoneNumber}
        authPassword={lastAuthPasswordRef.current}
        isVoluntaryRenew={!momoEvaluation.locked && showSubscriptionPage}
        onBackToDashboard={
          !momoEvaluation.locked
            ? () => {
                setShowSubscriptionPage(false);
              }
            : undefined
        }
        onSubscriptionActivated={(updatedUser, successMessage) => {
          const today = getLocalDateString();
          setTodayDateStr(today);
          setMomoUser(updatedUser);
          const updatedAuth: AuthUser = {
            ...currentUser,
            subscriptionStatus: 'active',
            isTrialExpired: false,
            subscriptionStartDate: updatedUser.subscriptionStartDate,
            subscriptionEndDate: updatedUser.subscriptionEndDate,
            subscriptionActivatedAt: updatedUser.subscriptionStartDate || undefined,
            momoPaymentNumber: updatedUser.momoPaymentNumber,
            momoNetwork: updatedUser.momoNetwork,
            paystackReference: updatedUser.paystackReference,
            updatedAt: updatedUser.updatedAt,
          };
          setCurrentUser(updatedAuth);
          void saveOnlineAuthSession(updatedAuth, lastAuthPasswordRef.current || undefined);
          setShowSubscriptionPage(false);
          setSubscriptionNotice(successMessage);
          setActivePanel('home');
        }}
        onSignOut={() => void handleLogout()}
      />
    );
  }

  const syncProgress = dbStats?.syncProgress;
  const syncPct =
    syncProgress && syncProgress.total > 0
      ? Math.min(100, Math.round((syncProgress.processed / syncProgress.total) * 100))
      : 0;

  // Keep Sign In, Landing Page, and Stock Details fixed-screen without scrolling; allow scrolling on all other pages
  const isViewportLocked = activePanel === 'home' || activePanel === 'scanner';

  return (
    <div
      style={{'--app-text-scale': String(textScale)} as CSSProperties}
      className={
        isViewportLocked
          ? 'h-screen-safe flex w-full flex-col overflow-hidden bg-[#F6F7F9] text-[#0B1220]'
          : 'min-h-screen-safe flex w-full flex-col overflow-x-clip bg-[#F6F7F9] text-[#0B1220]'
      }
    >
      {/* Crimson Red Top App Bar */}
      <header className="sticky top-0 z-30 shrink-0 bg-[#C8161D] text-white shadow-sm">
        <div className="mx-auto flex h-11 max-w-6xl items-center justify-between gap-1.5 px-2 sm:h-14 sm:gap-3 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
            {activePanel !== 'home' && (
              <button
                type="button"
                onClick={handleHeaderBack}
                aria-label="Back to home operations"
                title="Back to Home"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-10 sm:w-10"
              >
                <ArrowLeft className="h-4 w-4 sm:h-5 sm:w-5" />
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setIsScanning(false);
                setActivePanel('home');
              }}
              className="flex min-w-0 items-center gap-1.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:gap-2"
              aria-label="Go to home screen"
            >
              <img
                src="/demaadi-logo.png"
                alt="Demaadi"
                className="h-7 w-7 shrink-0 rounded-lg object-cover shadow-xs sm:h-8 sm:w-8"
              />

              <h1 className="truncate font-display text-xs font-bold tracking-tight text-white sm:text-lg">
                Demaadi
              </h1>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            {/* Offline Mode Indicator (Available to ALL users) + Database Icon (Admin) */}
            {(() => {
              const isAdmin = currentUser.role === 'admin';
              if (!effectiveOnline) {
                return (
                  <button
                    type="button"
                    onClick={() => {
                      setIsScanning(false);
                      setActivePanel((prev) =>
                        isAdmin
                          ? prev === 'database'
                            ? 'home'
                            : 'database'
                          : prev === 'profile'
                            ? 'home'
                            : 'profile',
                      );
                    }}
                    aria-label="Offline mode active — view offline database status"
                    title="Offline mode active — local database & offline reports ready"
                    className="flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#040D1E]/45 px-2.5 text-[#FCD223] transition-colors hover:bg-[#040D1E]/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-10 sm:px-3"
                  >
                    <WifiOff className="h-4 w-4 shrink-0" />
                    <span className="text-xs font-bold whitespace-nowrap">Offline</span>
                  </button>
                );
              }
              return isAdmin ? (
                <button
                  type="button"
                  onClick={() => {
                    setIsScanning(false);
                    setActivePanel((prev) => (prev === 'database' ? 'home' : 'database'));
                  }}
                  aria-label={
                    isSyncing
                      ? 'Syncing catalog — view database'
                      : 'Open internal database and recent scans'
                  }
                  title={
                    isSyncing
                      ? 'Updating database from live catalog server'
                      : 'Database & recent scans'
                  }
                  className={`flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-10 sm:px-3 ${
                    isSyncing
                      ? 'bg-white/15 text-white'
                      : activePanel === 'database'
                        ? 'bg-white/25 text-white'
                        : 'text-white hover:bg-white/15'
                  }`}
                >
                  {isSyncing ? (
                    <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
                  ) : (
                    <Database className="h-4 w-4 shrink-0" />
                  )}
                </button>
              ) : isSyncing ? (
                <span
                  title="Syncing offline catalog in background"
                  className="flex h-8 shrink-0 items-center justify-center rounded-full bg-white/15 px-2 text-white sm:h-10 sm:px-3"
                >
                  <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
                </span>
              ) : null;
            })()}

            {/* Admin User Control Button (Admins only) */}
            {currentUser.role === 'admin' && (
              <button
                type="button"
                onClick={() => {
                  setIsScanning(false);
                  setActivePanel((prev) => (prev === 'admin' ? 'home' : 'admin'));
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
                setActivePanel((prev) => (prev === 'profile' ? 'home' : 'profile'));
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

            {/* Text Scale Adjuster (- T 1x..20x +) */}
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

              <label className="relative flex min-w-[40px] cursor-pointer items-center justify-center px-1 font-mono text-[10px] font-bold text-white sm:min-w-[52px] sm:text-xs">
                <span className="pointer-events-none select-none">
                  <span className="font-serif text-[11px] font-semibold sm:text-sm">T</span>{' '}
                  {`${textScale}x`}
                </span>
                <select
                  aria-label="Select text size multiplier from 0.5x to 20x"
                  value={scaleIndex}
                  onChange={(e) => setScaleIndex(Number(e.target.value))}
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
                onClick={() =>
                  setScaleIndex((prev) => Math.min(TEXT_SCALE_STEPS.length - 1, prev + 1))
                }
                disabled={scaleIndex === TEXT_SCALE_STEPS.length - 1}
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

            {/* Exit Button: sub-page -> tile landing, tile landing -> sign out */}
            <button
              type="button"
              onClick={handleExitButton}
              aria-label={activePanel === 'home' ? 'Sign out' : 'Exit to home tiles'}
              title={activePanel === 'home' ? 'Sign Out' : 'Exit to Home'}
              className="flex h-8 shrink-0 items-center justify-center gap-1 rounded-full bg-white/15 px-2 text-xs font-bold text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-10 sm:px-3"
            >
              <LogOut className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              <span className="hidden sm:inline">
                {activePanel === 'home' ? 'Sign Out' : 'Exit'}
              </span>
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

      {/* Admin Notification Banner */}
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
                aria-label="Dismiss notification"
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

      {/* Trial or Active Paid Subscription Top Banner */}
      {effectiveMomoUser && momoEvaluation && !momoEvaluation.locked && (
        momoEvaluation.mode === 'trial' ? (
          <div
            role="status"
            data-testid="trial-top-banner"
            className="shrink-0 border-b border-amber-300 bg-[#FFF9E6] px-3 py-2 text-[#78350F] sm:px-6"
          >
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 text-xs font-bold sm:text-sm">
              <span>{momoEvaluation.bannerText}</span>
              <button
                type="button"
                onClick={() => {
                  setIsScanning(false);
                  setShowSubscriptionPage(true);
                }}
                className="rounded-lg bg-[#0F8A4B] px-3 py-1 text-xs font-extrabold text-white shadow-2xs transition-colors hover:bg-[#0B6938] whitespace-nowrap"
              >
                Subscribe Now (10 GHS)
              </button>
            </div>
          </div>
        ) : (
          <div
            role="status"
            data-testid="subscription-top-banner"
            className="shrink-0 border-b border-emerald-200 bg-[#EEFAF2] px-3 py-1.5 text-[#065F46] sm:px-6"
          >
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 text-xs font-bold">
              <span>{momoEvaluation.bannerText}</span>
              <button
                type="button"
                onClick={() => {
                  setIsScanning(false);
                  setShowSubscriptionPage(true);
                }}
                className="rounded-lg bg-[#0F8A4B] px-3 py-1 text-xs font-extrabold text-white shadow-2xs transition-colors hover:bg-[#0B6938] whitespace-nowrap"
              >
                Renew Subscription
              </button>
            </div>
          </div>
        )
      )}

      {subscriptionNotice && (
        <div
          role="status"
          className="shrink-0 border-b border-emerald-300 bg-emerald-100 px-3 py-2 text-emerald-950 sm:px-6"
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 text-xs font-bold sm:text-sm">
            <div className="flex min-w-0 items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0F8A4B]" />
              <span>{subscriptionNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setSubscriptionNotice(null)}
              aria-label="Dismiss payment confirmation"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-emerald-900 hover:bg-emerald-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main
        className={`app-scaled-surface mx-auto flex w-full max-w-6xl flex-1 flex-col px-2.5 pt-1.5 sm:px-6 sm:py-4 ${
          isViewportLocked
            ? 'min-h-0 overflow-hidden pb-1.5'
            : 'overflow-visible pb-6'
        }`}
      >
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center py-10 text-xs font-semibold text-slate-500">
              Loading view...
            </div>
          }
        >
          {activePanel === 'home' ? (
            <div className="mx-auto h-full w-full max-w-6xl overflow-hidden">
              <LandingHome
                user={currentUser}
                isOnline={effectiveOnline}
                textScale={textScale}
                receiptsCount={receiptSummary.total}
                expiryRegisterCount={expiryRegisterCount}
                expiringSoonCount={receiptSummary.expiringSoon}
                expiring7DaysCount={receiptSummary.expiring7Days}
                expiring14DaysCount={receiptSummary.expiring14Days}
                onOpenStockDetails={() => {
                  setIsScanning(false);
                  setActivePanel('scanner');
                }}
                onOpenReceiving={() => {
                  setIsScanning(false);
                  setActivePanel('receiving');
                }}
                onOpenReports={() => {
                  setIsScanning(false);
                  setReportInitialTab('register');
                  setReportPreset('all');
                  setReportPresetNonce((n) => n + 1);
                  setActivePanel('reports');
                }}
                onOpenExpiryAlert={(preset) => {
                  setIsScanning(false);
                  setReportInitialTab('expiry');
                  setReportPreset(preset);
                  setReportPresetNonce((n) => n + 1);
                  setActivePanel('reports');
                }}
                onOpenUserGuide={() => setShowUserGuide(true)}
              />
            </div>
          ) : activePanel === 'receiving' ? (
            <div className="mx-auto w-full max-w-6xl overflow-visible">
              <StockReceivingPanel
                user={currentUser}
                isOnline={effectiveOnline}
                textScale={textScale}
                feedbackMode={feedbackMode}
                onFeedbackModeChange={(mode) => {
                  setFeedbackMode(mode);
                  saveScanFeedbackMode(mode);
                }}
                onOpenReports={(preset) => {
                  setReportInitialTab('expiry');
                  setReportPreset(preset ?? 'all');
                  setReportPresetNonce((n) => n + 1);
                  setActivePanel('reports');
                }}
                onReceiptsChanged={(totalCount, expiringSoonCount, expiring7Days, expiring14Days) => {
                  setReceiptSummary({
                    total: totalCount,
                    expiringSoon: expiringSoonCount,
                    expiring7Days,
                    expiring14Days,
                  });
                }}
              />
            </div>
          ) : activePanel === 'reports' ? (
            <div className="mx-auto w-full max-w-6xl overflow-visible">
              <StockReportsPanel
                user={currentUser}
                isOnline={effectiveOnline}
                initialTab={reportInitialTab}
                initialExpiryPreset={reportPreset}
                initialPresetNonce={reportPresetNonce}
              />
            </div>
          ) : activePanel === 'database' && currentUser.role === 'admin' ? (
            <div className="mx-auto w-full max-w-4xl overflow-visible">
              <ScanHistoryList
                entries={history}
                dbStats={dbStats}
                isSyncing={isSyncing}
                isOnline={effectiveOnline}
                onSyncNow={() => void handleManualSync()}
                onSelectEntry={(selectedBarcode) => {
                  setActivePanel('scanner');
                  setIsScanning(false);
                  void executeLookup(selectedBarcode);
                }}
                onClearHistory={() => {
                  setHistory([]);
                  void clearScanHistoryInRedis();
                }}
                onLinkBarcode={handleLinkBarcode}
                onOpenExpiryRegister={() => {
                  setReportInitialTab('register');
                  setReportPreset('all');
                  setReportPresetNonce((n) => n + 1);
                  setActivePanel('reports');
                }}
              />
            </div>
          ) : activePanel === 'profile' ? (
            <div className="mx-auto w-full max-w-4xl overflow-visible">
              <ProfileView
                user={currentUser}
                authToken={authToken}
                isOnline={effectiveOnline}
                isOfflineSession={isOfflineSession}
                envAdminOverride={Boolean(authStatus?.envAdminOverride)}
                defaultAdminUsername={authStatus?.defaultAdminUsername}
                dbStats={dbStats}
                scaleIndex={scaleIndex}
                onScaleIndexChange={setScaleIndex}
                onUserUpdated={handleUserUpdated}
                onSelectCode={(selectedCode) => {
                  setActivePanel('scanner');
                  setIsScanning(false);
                  void executeLookup(selectedCode);
                }}
                onOpenSubscription={
                  effectiveMomoUser
                    ? () => {
                        setIsScanning(false);
                        setShowSubscriptionPage(true);
                      }
                    : undefined
                }
                onLogout={() => void handleLogout()}
              />
            </div>
          ) : activePanel === 'admin' && currentUser.role === 'admin' ? (
            <div className="mx-auto w-full max-w-5xl overflow-visible">
              <AdminUsersPanel
                authToken={authToken}
                currentUser={currentUser}
                isOnline={effectiveOnline}
                onPendingCountChange={setPendingAdminCount}
              />
            </div>
          ) : (
            <div className="flex h-full min-h-0 flex-1 flex-col justify-between gap-1.5 overflow-hidden sm:gap-3 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6">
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
                  isOnline={effectiveOnline}
                  result={lookupResult}
                  textScale={textScale}
                  pendingScannedBarcode={pendingScannedBarcode}
                  onRetry={() => {
                    if (barcode) {
                      void executeLookup(barcode);
                    }
                  }}
                  onLinkBarcode={handleLinkBarcode}
                  onAssignBarcodeToItem={handleAssignBarcodeToItem}
                  onDismissPendingBarcode={() => setPendingScannedBarcode(null)}
                />

                {/* Mobile Action Bar (Clear & Scan) matching reference bottom placement */}
                <div className="grid shrink-0 grid-cols-2 gap-2.5 lg:hidden">
                  <button
                    type="button"
                    onClick={handleClear}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-[#FCD223] px-4 py-1.5 text-base font-bold text-[#0B1220] shadow-xs transition-colors hover:bg-[#F2C60D] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap shrink-0 sm:min-h-13"
                  >
                    <RotateCcw className="h-4 w-4 sm:h-5 sm:w-5" />
                    <span>Clear</span>
                  </button>

                  <button
                    type="button"
                    onClick={isScanning ? handleStopScan : handleStartScan}
                    className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl px-4 py-1.5 text-base font-bold text-white shadow-xs transition-colors active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 whitespace-nowrap shrink-0 sm:min-h-13 ${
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

      {showUserGuide && (
        <Suspense fallback={null}>
          <AppUserGuideModal onClose={() => setShowUserGuide(false)} />
        </Suspense>
      )}
    </div>
  );
}
