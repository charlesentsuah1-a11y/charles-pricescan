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
  X,
} from 'lucide-react';
import {AuthGate, type AuthSuccessOptions} from './components/AuthGate.tsx';
import {ConnectionLostBadge, ConnectionModePill} from './components/ConnectionLostBadge.tsx';
import {PWAInstallButton} from './components/PWAInstallButton.tsx';
import {SubscriptionLockScreen} from './components/SubscriptionLockScreen.tsx';
import {
  CURRENT_APP_BUILD_ID,
  CURRENT_APP_VERSION,
  DEFAULT_UPGRADE_RECOMMENDATION,
  DEFAULT_WHATS_NEW,
  compareSemver,
} from './constants/appRelease.ts';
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
import {
  type AppFontId,
  TEXT_SCALE_STEPS,
  applyGlobalFontFamily,
  applyGlobalTextScale,
  loadSavedFontId,
  loadSavedScaleIndex,
  saveFontId,
  saveScaleIndex,
} from './utils/textScale.ts';
import {
  type AppThemeId,
  applyAppTheme,
  loadSavedThemeId,
  saveThemeId,
} from './utils/appTheme.ts';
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
  ensureCatalogSeeded,
  fetchDailySyncStatus,
  fetchExpiryRegisterSummary,
  fetchPublicAppVersion,
  fetchStockReceipts,
  getDatabaseStats,
  getOrCreateClientDeviceId,
  getPendingOfflineSyncCount,
  getTodayDateString,
  linkBarcodeToItem,
  listPromoHistoryRecords,
  lookupItemSmart,
  recordLocalAppUse,
  runDailyDatabaseSync,
  setCatalogAuthCallbacks,
  syncAppUsageWithServer,
  syncBarcodesSnapshot,
  syncDailyHistoryFromServer,
  syncExpiryRegisterSnapshot,
  syncOfflineBundleFromServer,
  syncPendingD1Scans,
  syncPendingStockReceipts,
  triggerServerDailySync,
  triggerServerDailySyncWithResult,
} from './db/catalogDb.ts';
import {useConnectionStatus} from './hooks/useOnlineStatus.ts';
import {
  computeExactPercent,
  computePromoDateAlerts,
  formatExactPercent,
  getMonitorDateString,
  getReductionResumeInfo,
} from './utils/pricePromoMonitor.ts';
import type {
  AppVersionManifest,
  AuthMessageResponse,
  AuthSessionResponse,
  AuthStatusResponse,
  AuthUser,
  DailySyncStatusResponse,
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

const ONLINE_SESSION_FLAG_KEY = 'demaadi_has_online_session_v1';
const PERSISTED_AUTH_TOKEN_KEY = 'demaadi_auth_token_v1';

function loadPersistedAuthToken(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(PERSISTED_AUTH_TOKEN_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function savePersistedAuthToken(token: string | null): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (token && token.trim()) {
      window.localStorage.setItem(PERSISTED_AUTH_TOKEN_KEY, token.trim());
    } else {
      window.localStorage.removeItem(PERSISTED_AUTH_TOKEN_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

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

async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = 5000,
): Promise<Response> {
  const target = apiUrl(input);
  const headers = new Headers(init.headers);
  const isCatalogFootprintFree =
    input.includes('/api/catalog/lookup') ||
    input.includes('/api/catalog/daily-sync') ||
    input.includes('/api/catalog/sync-') ||
    input.includes('/api/catalog/data');
  if (!isCatalogFootprintFree) {
    headers.set('X-Device-Id', getOrCreateClientDeviceId());
  }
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
  const {isOnline, issue: connectionIssue, mode: connectionMode} = useConnectionStatus();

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

  // Scanner & panel state — restored from last session so user continues right where they ended
  const WORKSPACE_STATE_KEY = 'demaadi_last_workspace_state_v1';
  const loadSavedWorkspaceState = () => {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return null;
      const raw = window.localStorage.getItem(WORKSPACE_STATE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as {
        activePanel?: ActivePanel;
        reportInitialTab?: ReportTab;
        reportPreset?: ExpiryPreset;
        barcode?: string;
      };
    } catch {
      return null;
    }
  };
  const savedWorkspaceRef = useRef<ReturnType<typeof loadSavedWorkspaceState> | undefined>(undefined);
  if (savedWorkspaceRef.current === undefined) {
    savedWorkspaceRef.current = loadSavedWorkspaceState();
  }
  const initialPanel = savedWorkspaceRef.current?.activePanel;
  const validPanels: ActivePanel[] = ['home', 'scanner', 'receiving', 'reports', 'database', 'profile', 'admin'];
  const [activePanel, setActivePanel] = useState<ActivePanel>(
    initialPanel && validPanels.includes(initialPanel) ? initialPanel : 'home',
  );
  const [reportInitialTab, setReportInitialTab] = useState<ReportTab>(
    savedWorkspaceRef.current?.reportInitialTab || 'register',
  );
  const [reportPreset, setReportPreset] = useState<ExpiryPreset>(
    savedWorkspaceRef.current?.reportPreset || 'all',
  );
  const [reportPresetNonce, setReportPresetNonce] = useState(0);
  const [reportPromoAlertFilter, setReportPromoAlertFilter] = useState<
    'starting' | 'ending' | 'reduced_to_clear' | 'ended_7days' | null
  >(null);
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
  const [dailySyncStatus, setDailySyncStatus] = useState<DailySyncStatusResponse | null>(null);
  const [manualSyncNotice, setManualSyncNotice] = useState<{ok: boolean; text: string} | null>(null);
  const [reportSyncActive, setReportSyncActive] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [reconnectNotice, setReconnectNotice] = useState<string | null>(null);
  const [scaleIndex, setScaleIndex] = useState<number>(() => loadSavedScaleIndex());
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [canFullscreen] = useState(() => isFullscreenSupported());
  const [feedbackMode, setFeedbackMode] = useState<ScanFeedbackMode>(() =>
    loadScanFeedbackMode(),
  );
  const [adminApprovalAlert, setAdminApprovalAlert] = useState<string | null>(null);
  const [promoDateAlertSummary, setPromoDateAlertSummary] = useState<{
    startingCount: number;
    endingCount: number;
    endedPast7DaysCount: number;
    reducedToClearCount: number;
    reducedToClearMessage: string;
    startingSample: string[];
    endingSample: string[];
    dateStr: string;
  } | null>(null);
  const [promoAlertBannerDismissedDate, setPromoAlertBannerDismissedDate] = useState<string | null>(
    null,
  );
  const [latestVersionManifest, setLatestVersionManifest] = useState<AppVersionManifest | null>(null);
  const [swHasPendingUpdate, setSwHasPendingUpdate] = useState(false);
  const [updateBannerDismissedKey, setUpdateBannerDismissedKey] = useState<string | null>(null);
  const [autoUpgradeCountdown, setAutoUpgradeCountdown] = useState<number | null>(null);
  const [upgradedToastVersion, setUpgradedToastVersion] = useState<string | null>(null);
  const [pendingScannedBarcode, setPendingScannedBarcode] = useState<string | null>(null);
  const [showUserGuide, setShowUserGuide] = useState(false);
  const swApplyUpdateRef = useRef<(() => void) | null>(null);
  const upgradeInProgressRef = useRef(false);

  const authTokenRef = useRef<string | null>(null);
  const lastAuthPasswordRef = useRef<string>('');
  const authEpochRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const activeRequestIdRef = useRef(0);
  const syncDoneTimerRef = useRef<number | null>(null);
  const wasServerSyncRunningRef = useRef(false);
  const hasRecordedSessionUseRef = useRef(false);
  const prevOnlineRef = useRef(isOnline);
  const lastPendingCountRef = useRef<number | null>(null);
  const reconnectNoticeTimerRef = useRef<number | null>(null);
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

  const [fontId, setFontId] = useState<AppFontId>(() => loadSavedFontId());
  const [themeId, setThemeId] = useState<AppThemeId>(() => loadSavedThemeId());

  useEffect(() => {
    saveScaleIndex(scaleIndex);
    applyGlobalTextScale(textScale);
  }, [scaleIndex, textScale]);

  useEffect(() => {
    saveFontId(fontId);
    applyGlobalFontFamily(fontId);
  }, [fontId]);

  useEffect(() => {
    applyAppTheme(themeId);
    saveThemeId(themeId);
  }, [themeId]);

  useEffect(() => {
    const syncScale = () => {
      setScaleIndex(loadSavedScaleIndex());
    };
    const syncFont = () => {
      setFontId(loadSavedFontId());
    };
    window.addEventListener('demaadi:text-scale-changed', syncScale);
    window.addEventListener('demaadi:font-family-changed', syncFont);
    window.addEventListener('storage', syncScale);
    window.addEventListener('storage', syncFont);
    return () => {
      window.removeEventListener('demaadi:text-scale-changed', syncScale);
      window.removeEventListener('demaadi:font-family-changed', syncFont);
      window.removeEventListener('storage', syncScale);
      window.removeEventListener('storage', syncFont);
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

  // Non-interrupting application version check & Service Worker update listener
  useEffect(() => {
    let active = true;

    const checkAppVersion = async () => {
      const manifest = await fetchPublicAppVersion().catch(() => null);
      if (active && manifest) {
        setLatestVersionManifest(manifest);
      }
    };

    const handleSwUpdateAvailable = (event: Event) => {
      const custom = event as CustomEvent<{applyUpdate?: () => void}>;
      if (typeof custom.detail?.applyUpdate === 'function') {
        swApplyUpdateRef.current = custom.detail.applyUpdate;
      }
      setSwHasPendingUpdate(true);
      void checkAppVersion();
    };

    const handleAppUpdated = () => {
      if (upgradeInProgressRef.current) {
        return;
      }
      upgradeInProgressRef.current = true;
      try {
        window.sessionStorage.setItem('demaadi_upgraded_toast_version', CURRENT_APP_VERSION);
      } catch {
        // Ignore sessionStorage errors
      }
      window.location.reload();
    };

    const onOnlineOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkAppVersion();
      }
    };

    try {
      const upgradedVer = window.sessionStorage.getItem('demaadi_upgraded_toast_version');
      if (upgradedVer) {
        window.sessionStorage.removeItem('demaadi_upgraded_toast_version');
        setUpgradedToastVersion(upgradedVer);
        window.setTimeout(() => {
          setUpgradedToastVersion(null);
        }, 6000);
      }
    } catch {
      // Ignore sessionStorage errors
    }

    void checkAppVersion();
    const pollId = window.setInterval(() => {
      void checkAppVersion();
    }, 30_000);

    window.addEventListener('demaadi:sw-update-available', handleSwUpdateAvailable);
    window.addEventListener('demaadi:app-updated', handleAppUpdated);
    window.addEventListener('online', onOnlineOrVisible);
    window.addEventListener('focus', onOnlineOrVisible);
    document.addEventListener('visibilitychange', onOnlineOrVisible);

    return () => {
      active = false;
      window.clearInterval(pollId);
      window.removeEventListener('demaadi:sw-update-available', handleSwUpdateAvailable);
      window.removeEventListener('demaadi:app-updated', handleAppUpdated);
      window.removeEventListener('online', onOnlineOrVisible);
      window.removeEventListener('focus', onOnlineOrVisible);
      document.removeEventListener('visibilitychange', onOnlineOrVisible);
    };
  }, []);

  const handleUpgradeApp = useCallback((targetVersion?: string) => {
    if (upgradeInProgressRef.current) {
      return;
    }
    upgradeInProgressRef.current = true;
    setAutoUpgradeCountdown(null);
    const resolvedTarget = targetVersion || CURRENT_APP_VERSION;
    try {
      window.sessionStorage.setItem(
        'demaadi_auto_upgrade_attempt',
        JSON.stringify({version: resolvedTarget, at: Date.now()}),
      );
      const toastVersion =
        resolvedTarget === 'sw-pending' ? CURRENT_APP_VERSION : resolvedTarget;
      window.sessionStorage.setItem('demaadi_upgraded_toast_version', toastVersion);
    } catch {
      // Ignore sessionStorage errors
    }

    let reloaded = false;
    const reloadOnce = () => {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    };

    const performReload = async () => {
      try {
        if (swApplyUpdateRef.current) {
          swApplyUpdateRef.current();
          return;
        }
      } catch {
        // Fall through to clean unregister + cache reset
      }
      try {
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
        }
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(
            keys
              .filter((k) => k.includes('workbox') || k.includes('vite-pwa') || k.includes('precache'))
              .map((k) => caches.delete(k).catch(() => false)),
          );
        }
      } catch {
        // Ignore cache cleanup errors
      }
      reloadOnce();
    };

    void performReload();
    window.setTimeout(reloadOnce, 2500);
  }, []);

  const pendingNewerManifest = Boolean(
    latestVersionManifest?.version &&
      (compareSemver(latestVersionManifest.version, CURRENT_APP_VERSION) > 0 ||
        Boolean(
          CURRENT_APP_BUILD_ID &&
            latestVersionManifest.buildId &&
            latestVersionManifest.buildId !== CURRENT_APP_BUILD_ID,
        )),
  );
  const pendingUpdateKey =
    latestVersionManifest?.buildId ||
    latestVersionManifest?.version ||
    (swHasPendingUpdate ? 'sw-pending' : '');
  const isBusyForAutoUpgrade = isScanning || isLoading || isSyncing;

  // Automatically push updates to users after a brief 5-second countdown when idle (with loop guard)
  useEffect(() => {
    const shouldAutoUpgrade = Boolean(
      (pendingNewerManifest || swHasPendingUpdate) &&
        !isBusyForAutoUpgrade &&
        pendingUpdateKey &&
        updateBannerDismissedKey !== pendingUpdateKey &&
        !upgradeInProgressRef.current,
    );
    if (!shouldAutoUpgrade) {
      setAutoUpgradeCountdown(null);
      return;
    }

    try {
      const rawAttempt = window.sessionStorage.getItem('demaadi_auto_upgrade_attempt');
      if (rawAttempt) {
        const parsed = JSON.parse(rawAttempt) as {version?: string; at?: number};
        if (
          parsed?.version === pendingUpdateKey &&
          typeof parsed.at === 'number' &&
          Date.now() - parsed.at < 2 * 60_000
        ) {
          setAutoUpgradeCountdown(null);
          return;
        }
      }
    } catch {
      // Ignore malformed session storage
    }

    let remaining = 5;
    setAutoUpgradeCountdown(remaining);
    const timer = window.setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        window.clearInterval(timer);
        setAutoUpgradeCountdown(0);
        handleUpgradeApp(pendingUpdateKey);
      } else {
        setAutoUpgradeCountdown(remaining);
      }
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    pendingNewerManifest,
    swHasPendingUpdate,
    isBusyForAutoUpgrade,
    pendingUpdateKey,
    updateBannerDismissedKey,
    handleUpgradeApp,
  ]);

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

  // Persist active screen & filters so reopening or reloading resumes where the user ended
  useEffect(() => {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      window.localStorage.setItem(
        WORKSPACE_STATE_KEY,
        JSON.stringify({
          activePanel,
          reportInitialTab,
          reportPreset,
        }),
      );
    } catch {
      // Ignore storage errors
    }
  }, [activePanel, reportInitialTab, reportPreset]);

  const refreshPendingSyncCount = useCallback(async () => {
    try {
      const count = await getPendingOfflineSyncCount();
      setPendingSyncCount(count);
    } catch {
      // Ignore pending count read errors
    }
  }, []);

  const showReconnectNotice = useCallback((message: string) => {
    setReconnectNotice(message);
    if (reconnectNoticeTimerRef.current !== null) {
      window.clearTimeout(reconnectNoticeTimerRef.current);
    }
    reconnectNoticeTimerRef.current = window.setTimeout(() => {
      setReconnectNotice(null);
      reconnectNoticeTimerRef.current = null;
    }, 5000);
  }, []);

  useEffect(() => {
    return () => {
      if (reconnectNoticeTimerRef.current !== null) {
        window.clearTimeout(reconnectNoticeTimerRef.current);
      }
    };
  }, []);

  const handleUnauthorized = useCallback(
    (reason?: string) => {
      const normalized = (reason || '').toLowerCase();
      const isExplicitAccountBlock =
        normalized.includes('suspended') ||
        normalized.includes('rejected') ||
        normalized.includes('deactivated') ||
        normalized.includes('disabled') ||
        normalized.includes('trial_expired') ||
        normalized.includes('trial expired');
      if (isExplicitAccountBlock) {
        authTokenRef.current = null;
        setAuthToken(null);
        savePersistedAuthToken(null);
        clearActiveMomoSession();
        clearCachedActiveSession();
        setOnlineSessionFlag(false);
        setIsOfflineSession(false);
        setCurrentUser(null);
        setMomoUser(null);
        setAuthNotice(reason || 'Your account access has been updated by an administrator.');
        void refreshAuthStatus();
        return;
      }
      // Preserve local session on transient auth failures and re-verify online quietly
      setIsOfflineSession(true);
      void refreshAuthStatus();
    },
    [refreshAuthStatus],
  );

  useEffect(() => {
    setCatalogAuthCallbacks({
      getToken: () => authTokenRef.current || loadPersistedAuthToken(),
      onUnauthorized: handleUnauthorized,
      onTokenRefreshed: (token, user) => {
        authTokenRef.current = token;
        setAuthToken(token);
        savePersistedAuthToken(token);
        setIsOfflineSession(false);
        setOnlineSessionFlag(true);
        if (user) {
          setCurrentUser(user);
          void saveOnlineAuthSession(user);
        }
      },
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

  // On page load: strictly ONLINE-FIRST — verify with server before falling back to local/offline session
  useEffect(() => {
    let active = true;
    const bootstrapEpoch = authEpochRef.current;

    async function checkSessionOnLoad() {
      const today = getLocalDateString();
      setTodayDateStr(today);

      const savedToken = loadPersistedAuthToken();
      let serverReachable = false;

      if (navigator.onLine) {
        try {
          const sessionHeaders: Record<string, string> = {};
          if (savedToken) {
            sessionHeaders.Authorization = `Bearer ${savedToken}`;
          }
          const res = await fetchWithTimeout(
            '/api/auth/session',
            {method: 'GET', credentials: 'include', headers: sessionHeaders},
            5000,
          );
          serverReachable = true;

          if (res.ok && active && bootstrapEpoch === authEpochRef.current) {
            const data = (await res.json()) as Partial<AuthSessionResponse>;
            if (data.token && data.user) {
              if (data.user.status === 'approved') {
                hasRecordedSessionUseRef.current = true;
                authTokenRef.current = data.token;
                setAuthToken(data.token);
                savePersistedAuthToken(data.token);
                setIsOfflineSession(false);
                setOnlineSessionFlag(true);
                setMomoUser(null);
                setCurrentUser(data.user);
                setAuthNotice(null);
                setAuthStatusLoaded(true);
                void saveOnlineAuthSession(data.user);
                void recordLocalAppUse('session', false);
                void refreshAuthStatus();
                void refreshPendingSyncCount();
                return;
              }
              // Enforce authoritative non-approved status from online server immediately
              authTokenRef.current = null;
              setAuthToken(null);
              savePersistedAuthToken(null);
              clearActiveMomoSession();
              clearCachedActiveSession();
              setOnlineSessionFlag(false);
              setIsOfflineSession(false);
              setMomoUser(null);
              setCurrentUser(null);
              setAuthNotice(
                data.user.status === 'suspended'
                  ? 'Your account has been suspended by an administrator.'
                  : data.user.status === 'disabled'
                    ? 'Your account has been disabled by an administrator.'
                    : data.user.status === 'rejected'
                      ? 'Your account access has been rejected by an administrator.'
                      : 'Your account is pending administrator approval.',
              );
              setAuthStatusLoaded(true);
              void refreshAuthStatus();
              return;
            }
          }

          if (res.status === 403 && active && bootstrapEpoch === authEpochRef.current) {
            const errData = (await res.json().catch(() => ({}))) as Partial<AuthMessageResponse>;
            authTokenRef.current = null;
            setAuthToken(null);
            savePersistedAuthToken(null);
            setOnlineSessionFlag(false);
            setIsOfflineSession(false);
            if (errData.code === 'TRIAL_EXPIRED' && errData.user) {
              setMomoUser(authUserToMomoStoredUser(errData.user, today));
              setCurrentUser(errData.user);
            } else {
              clearActiveMomoSession();
              clearCachedActiveSession();
              setMomoUser(null);
              setCurrentUser(null);
              setAuthNotice(
                errData.message || 'Your account access is restricted by the server.',
              );
            }
            setAuthStatusLoaded(true);
            void refreshAuthStatus();
            return;
          }

          if (res.status === 401 && savedToken) {
            // Clear invalidated online token; never allow a stale token to masquerade as online
            savePersistedAuthToken(null);
            setOnlineSessionFlag(false);
          }
        } catch {
          // Server unreachable -> fall through to automatic offline mode seamlessly
          serverReachable = false;
        }
      }

      // Automatic Offline Mode fallback (only when server is unreachable or no conflicting server block)
      if (!serverReachable) {
        const localMomo = restoreActiveMomoSession(today);
        if (localMomo && active && bootstrapEpoch === authEpochRef.current) {
          hasRecordedSessionUseRef.current = true;
          authTokenRef.current = savedToken;
          setAuthToken(savedToken);
          setIsOfflineSession(true);
          setMomoUser(localMomo.user);
          setCurrentUser(momoUserToAuthUser(localMomo.user, today));
          setAuthNotice(null);
          setAuthStatusLoaded(true);
          void recordLocalAppUse('session', true);
          void refreshPendingSyncCount();
          return;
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
          void refreshPendingSyncCount();
          return;
        }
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
      void refreshPendingSyncCount();
    }

    void checkSessionOnLoad();
    return () => {
      active = false;
    };
  }, [refreshAuthStatus, refreshPendingSyncCount]);

  // Pre-seed the bundled default catalog into IndexedDB for offline barcode search speed
  useEffect(() => {
    void ensureCatalogSeeded().catch(() => {});
  }, []);

  const triggerDailySyncIfDue = useCallback(
    async (force = false) => {
      if (!isApprovedSession || !authTokenRef.current || !navigator.onLine) {
        return;
      }

      const today = getMonitorDateString();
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
        setExpiryRegisterCount(registerSummary?.summary?.totalRecords ?? 0);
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
    const needsOfflineUpgrade = isOnline && isApprovedSession && isOfflineSession;
    if ((wentOnline || needsOfflineUpgrade) && isApprovedSession) {
      const runReconnectSync = async () => {
        let verifiedOnline = Boolean(authTokenRef.current && !isOfflineSession);
        const savedToken = authTokenRef.current || loadPersistedAuthToken();

        if (isOfflineSession || !authTokenRef.current || wentOnline) {
          let upgradedOnline = false;
          try {
            const headers: Record<string, string> = {};
            if (savedToken) {
              headers.Authorization = `Bearer ${savedToken}`;
            }
            const sessionRes = await fetchWithTimeout(
              '/api/auth/session',
              {method: 'GET', credentials: 'include', headers},
              5000,
            );
            if (sessionRes.ok) {
              const data = (await sessionRes.json().catch(() => ({}))) as Partial<AuthSessionResponse>;
              if (data.token && data.user) {
                if (data.user.status !== 'approved') {
                  handleUnauthorized(
                    data.user.status === 'suspended'
                      ? 'Your account has been suspended by an administrator.'
                      : 'Your account access has been revoked by an administrator.',
                  );
                  return;
                }
                authTokenRef.current = data.token;
                setAuthToken(data.token);
                savePersistedAuthToken(data.token);
                setCurrentUser(data.user);
                setIsOfflineSession(false);
                setOnlineSessionFlag(true);
                void saveOnlineAuthSession(data.user);
                upgradedOnline = true;
                verifiedOnline = true;
              }
            } else if (sessionRes.status === 403) {
              const errData = (await sessionRes.json().catch(() => ({}))) as Partial<AuthMessageResponse>;
              if (errData.code === 'TRIAL_EXPIRED' && errData.user) {
                authTokenRef.current = null;
                setAuthToken(null);
                savePersistedAuthToken(null);
                setIsOfflineSession(false);
                setMomoUser(authUserToMomoStoredUser(errData.user, getLocalDateString()));
                setCurrentUser(errData.user);
                return;
              }
              handleUnauthorized(
                errData.message || 'Your account has been suspended or revoked.',
              );
              return;
            }
          } catch {
            // Fall through to cached credential login attempt
          }

          if (
            !upgradedOnline &&
            currentUser &&
            lastAuthPasswordRef.current &&
            (currentUser.username || currentUser.email)
          ) {
            try {
              const loginRes = await fetchWithTimeout(
                '/api/auth/login',
                {
                  method: 'POST',
                  headers: {'Content-Type': 'application/json'},
                  credentials: 'include',
                  body: JSON.stringify({
                    identifier: currentUser.username || currentUser.email,
                    password: lastAuthPasswordRef.current,
                  }),
                },
                6000,
              );
              if (loginRes.ok) {
                const data = (await loginRes.json().catch(() => ({}))) as Partial<AuthSessionResponse>;
                if (data.token && data.user && data.user.status === 'approved') {
                  authTokenRef.current = data.token;
                  setAuthToken(data.token);
                  savePersistedAuthToken(data.token);
                  setCurrentUser(data.user);
                  setIsOfflineSession(false);
                  setOnlineSessionFlag(true);
                  void saveOnlineAuthSession(data.user, lastAuthPasswordRef.current);
                  verifiedOnline = true;
                }
              } else if (loginRes.status === 403) {
                const errData = (await loginRes.json().catch(() => ({}))) as Partial<AuthMessageResponse>;
                handleUnauthorized(
                  errData.message || 'Your account access has been revoked.',
                );
                return;
              }
            } catch {
              // Remain safely in offline session if server is still unreachable
            }
          }
        }

        if (authTokenRef.current) {
          await Promise.allSettled([
            syncPendingD1Scans(),
            syncBarcodesSnapshot(),
            syncPendingStockReceipts().then(() => refreshReceiptSummary()),
            syncAppUsageWithServer(true).then(() =>
              getDatabaseStats().then(setDbStats).catch(() => {}),
            ),
            fetchDailySyncStatus().then((status) => {
              if (status) setDailySyncStatus(status);
            }),
          ]);
          void triggerDailySyncIfDue(false);
          void fetchExpiryRegisterSummary(true).then((summary) => {
            if (summary?.available && !summary.syncedOffline) {
              void syncExpiryRegisterSnapshot().then(() => refreshReceiptSummary());
            }
          });
        }

        await refreshPendingSyncCount();
        if (wentOnline && verifiedOnline) {
          showReconnectNotice('Back online — session verified and offline changes synced.');
        }
      };
      void runReconnectSync();
    }
  }, [
    isOnline,
    isApprovedSession,
    isOfflineSession,
    currentUser,
    refreshAuthStatus,
    handleUnauthorized,
    triggerDailySyncIfDue,
    refreshReceiptSummary,
    refreshPendingSyncCount,
    showReconnectNotice,
  ]);

  useEffect(() => {
    if (!currentUser || !isApprovedSession) {
      setPromoDateAlertSummary(null);
      return;
    }
    let cancelled = false;
    void listPromoHistoryRecords(undefined, {syncFromServer: effectiveOnline})
      .then((records) => {
        if (cancelled) return;
        const alerts = computePromoDateAlerts(records ?? [], todayDateStr);
        if (
          alerts.totalCount > 0 ||
          alerts.endedPast7DaysCount > 0 ||
          alerts.reducedToClearCount > 0
        ) {
          const firstRtc = alerts.reducedToClear[0];
          const rtcMessage = firstRtc
            ? `${firstRtc.itemName}: ${
                getReductionResumeInfo({
                  promoEndDate: firstRtc.promoEndDate,
                  normalPrice: firstRtc.normalPrice,
                  todayStr: todayDateStr,
                }).message
              }`
            : '';
          setPromoDateAlertSummary({
            startingCount: alerts.startingCount,
            endingCount: alerts.endingCount,
            endedPast7DaysCount: alerts.endedPast7DaysCount,
            reducedToClearCount: alerts.reducedToClearCount,
            reducedToClearMessage: rtcMessage,
            startingSample: alerts.startingToday.slice(0, 2).map((r) => r.itemName),
            endingSample: alerts.endingToday.slice(0, 2).map((r) => r.itemName),
            dateStr: alerts.todayStr,
          });
        } else {
          setPromoDateAlertSummary(null);
        }
      })
      .catch(() => {
        if (!cancelled) setPromoDateAlertSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser, isApprovedSession, effectiveOnline, todayDateStr]);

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
        savePersistedAuthToken(token);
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
      savePersistedAuthToken(offline ? null : token);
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
        savePersistedAuthToken(nextToken);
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

  const handleAdminReauthenticated = useCallback((token: string, user: AuthUser) => {
    authTokenRef.current = token;
    setAuthToken(token);
    savePersistedAuthToken(token);
    setOnlineSessionFlag(true);
    setIsOfflineSession(false);
    setCurrentUser(user);
    void saveOnlineAuthSession(user);
  }, []);

  const handleLogout = useCallback(async () => {
    const tokenToRevoke = authTokenRef.current || loadPersistedAuthToken();
    authEpochRef.current += 1;
    activeRequestIdRef.current += 1;
    hasRecordedSessionUseRef.current = false;
    authTokenRef.current = null;
    lastAuthPasswordRef.current = '';
    setOnlineSessionFlag(false);
    savePersistedAuthToken(null);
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
    try {
      window.localStorage.removeItem(WORKSPACE_STATE_KEY);
      window.localStorage.removeItem('demaadi_admin_dashboard_cache_v1');
    } catch {
      // Ignore storage errors
    }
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
        const effectiveToken = authTokenRef.current || loadPersistedAuthToken();
        if (effectiveToken) {
          headers.Authorization = `Bearer ${effectiveToken}`;
        }
        const res = await fetch(apiUrl('/api/admin/users'), {
          credentials: 'include',
          headers,
        });
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as {users?: AuthUser[]} | null;
        const safeUsers = Array.isArray(data?.users) ? data.users : [];
        if (active && Array.isArray(data?.users)) {
          const pendingUsers = safeUsers.filter((u) => u?.status === 'pending');
          const recoveryUsers = safeUsers.filter((u) => Boolean(u?.adminResetRequested));
          const paymentUsers = safeUsers.filter((u) => Boolean(u?.subscriptionPaymentRequested));
          const nextPending = safeUsers.filter(
            (u) =>
              u?.status === 'pending' ||
              Boolean(u?.adminResetRequested) ||
              Boolean(u?.subscriptionPaymentRequested),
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
      if (document.visibilityState === 'visible') {
        void syncAdminPendingStatus();
      }
    }, 120_000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [isApprovedSession, currentUser?.role, isOnline]);

  // Lookups leave no history footprint — keep recent history empty
  useEffect(() => {
    setHistory([]);
  }, [isApprovedSession, currentUser?.id]);

  // Seed embedded catalog, record session usage, sync usage totals, and run daily sync once when approved
  useEffect(() => {
    if (!isApprovedSession) {
      return;
    }
    let active = true;

    let deferredTimer: number | null = null;

    async function initDatabase() {
      try {
        await ensureCatalogSeeded();
        if (!hasRecordedSessionUseRef.current) {
          hasRecordedSessionUseRef.current = true;
          await recordLocalAppUse('session', false);
        }
        const initialStats = await getDatabaseStats();
        if (active) {
          setDbStats(initialStats);
        }
        if (navigator.onLine && authTokenRef.current) {
          deferredTimer = window.setTimeout(() => {
            if (!active || !navigator.onLine || !authTokenRef.current) return;
            void (async () => {
              await syncAppUsageWithServer(true).catch(() => {});
              await syncBarcodesSnapshot().catch(() => {});
              await syncOfflineBundleFromServer().catch(() => {});
              const expirySummary = await fetchExpiryRegisterSummary(true).catch(() => null);
              if (active && expirySummary?.available && !expirySummary.syncedOffline) {
                void syncExpiryRegisterSnapshot().then((res) => {
                  if (res.ok && active) {
                    setExpiryRegisterCount(res.count);
                  }
                });
              }
              const updatedStats = await getDatabaseStats().catch(() => null);
              if (active && updatedStats) {
                setDbStats(updatedStats);
              }
              if (
                active &&
                navigator.onLine &&
                authTokenRef.current &&
                (updatedStats?.lastDailySyncDate ?? initialStats.lastDailySyncDate) !==
                  getMonitorDateString()
              ) {
                await triggerDailySyncIfDue(false);
              }
            })();
          }, 400);
        }
      } catch {
        // Ignore seed error on restricted storage contexts
      }
    }

    void initDatabase();

    return () => {
      active = false;
      if (deferredTimer !== null) {
        window.clearTimeout(deferredTimer);
      }
    };
  }, [isApprovedSession, authToken, triggerDailySyncIfDue]);

  const tryUpgradeOnlineSession = useCallback(async (): Promise<boolean> => {
    const existingToken = authTokenRef.current || loadPersistedAuthToken();
    if (existingToken && !isOfflineSession) {
      if (!authTokenRef.current) {
        authTokenRef.current = existingToken;
        setAuthToken(existingToken);
      }
      return true;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return false;
    }
    try {
      const headers: Record<string, string> = {};
      if (existingToken) {
        headers.Authorization = `Bearer ${existingToken}`;
      }
      const sessionRes = await fetchWithTimeout(
        '/api/auth/session',
        {method: 'GET', credentials: 'include', headers},
        5000,
      );
      if (sessionRes.ok) {
        const data = (await sessionRes.json().catch(() => ({}))) as Partial<AuthSessionResponse>;
        if (data.token && data.user && data.user.status === 'approved') {
          authTokenRef.current = data.token;
          setAuthToken(data.token);
          savePersistedAuthToken(data.token);
          setCurrentUser(data.user);
          setIsOfflineSession(false);
          setOnlineSessionFlag(true);
          void saveOnlineAuthSession(data.user);
          return true;
        }
      }
    } catch {
      // Server unreachable or no active cookie
    }
    return false;
  }, [isOfflineSession]);

  const refreshDailySyncStatus = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return;
    }
    const status = await fetchDailySyncStatus();
    if (status) {
      setDailySyncStatus(status);
    }
  }, []);

  // Refresh app usage & daily 00:00 sync status whenever opening the Database view
  useEffect(() => {
    if (!isApprovedSession || activePanel !== 'database') {
      return;
    }
    let active = true;
    async function refreshDbAndUsage() {
      if (isOnline) {
        await Promise.all([
          fetchDailySyncStatus().then((status) => {
            if (active && status) setDailySyncStatus(status);
          }),
          (async () => {
            if (!authTokenRef.current || isOfflineSession) {
              await tryUpgradeOnlineSession();
            }
            if (authTokenRef.current) {
              await syncAppUsageWithServer(true);
            }
          })(),
        ]);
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
  }, [isApprovedSession, activePanel, isOnline, isOfflineSession, tryUpgradeOnlineSession]);

  // Client-side daily 00:00:05 GMT auto-sync scheduler (strictly once per GMT day, never forces duplicates)
  useEffect(() => {
    if (!isApprovedSession) {
      return;
    }
    let cancelled = false;
    let timerId: number | null = null;

    const getNextMidnightUtcTarget = (): {targetMs: number; delayMs: number} => {
      const now = new Date();
      const targetMs = Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() + 1,
        0,
        0,
        5,
        0,
      );
      return {targetMs, delayMs: Math.max(5000, targetMs - now.getTime())};
    };

    const runScheduledTick = (targetMs: number) => {
      if (cancelled) return;
      const remainingMs = targetMs - Date.now();
      // Guard against browser timer firing slightly before 00:00:00 GMT
      if (remainingMs > 1000) {
        timerId = window.setTimeout(() => runScheduledTick(targetMs), remainingMs + 1000);
        return;
      }
      setTodayDateStr(getLocalDateString());
      if (navigator.onLine && authTokenRef.current) {
        void triggerServerDailySync({force: false}).then((status) => {
          if (!cancelled && status) setDailySyncStatus(status);
        });
        void triggerDailySyncIfDue(false);
      }
      schedule();
    };

    const schedule = () => {
      if (cancelled) return;
      const {targetMs, delayMs} = getNextMidnightUtcTarget();
      timerId = window.setTimeout(() => runScheduledTick(targetMs), delayMs);
    };

    if (isOnline) {
      void fetchDailySyncStatus().then((status) => {
        if (!cancelled && status) setDailySyncStatus(status);
      });
    }
    schedule();

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [isApprovedSession, isOnline, triggerDailySyncIfDue]);

  // Listen for sync events dispatched from Reports Refresh button
  useEffect(() => {
    const handleSyncStarted = () => {
      setReportSyncActive(true);
      if (navigator.onLine) {
        void fetchDailySyncStatus().then((status) => {
          if (status) setDailySyncStatus(status);
        });
      }
    };
    const handleSyncUpdated = (ev: Event) => {
      setReportSyncActive(false);
      const customEv = ev as CustomEvent<DailySyncStatusResponse | undefined>;
      if (customEv.detail) {
        setDailySyncStatus(customEv.detail);
      } else if (navigator.onLine) {
        void fetchDailySyncStatus().then((status) => {
          if (status) setDailySyncStatus(status);
        });
      }
    };
    window.addEventListener('demaadi:daily-sync-started', handleSyncStarted);
    window.addEventListener('demaadi:daily-sync-updated', handleSyncUpdated);
    return () => {
      window.removeEventListener('demaadi:daily-sync-started', handleSyncStarted);
      window.removeEventListener('demaadi:daily-sync-updated', handleSyncUpdated);
    };
  }, []);

  // Poll live server daily sync progress every 1.5s while any sync is actively running
  useEffect(() => {
    if (!isApprovedSession || !isOnline) return;
    const shouldPoll = Boolean(dailySyncStatus?.running || isSyncing || reportSyncActive);
    if (!shouldPoll) return;
    let active = true;
    const poll = () => {
      if (!active) return;
      void fetchDailySyncStatus().then((status) => {
        if (!active || !status) return;
        setDailySyncStatus(status);
        if (status.running) {
          wasServerSyncRunningRef.current = true;
          return;
        }
        if (wasServerSyncRunningRef.current) {
          wasServerSyncRunningRef.current = false;
          setIsSyncing(false);
          setReportSyncActive(false);
          const actualCount = Math.max(status.checkedCount || 0, status.scannedCount || 0, dbStats?.totalItems || 0);
          const summaryMsg =
            status.lastSyncSummary ||
            `Daily sync complete — ${actualCount.toLocaleString()} database items${(status.newPromoCount || status.updatedProductsCount || 0) > 0 ? ` (+${Math.max(status.newPromoCount, status.updatedProductsCount)} new item(s) introduced)` : ''}.`;
          setManualSyncNotice({
            ok: (status.failedCount ?? 0) === 0,
            text: summaryMsg,
          });
          showSyncCompletionNotice(summaryMsg);
          void Promise.all([
            syncOfflineBundleFromServer(),
            syncDailyHistoryFromServer(),
          ]).then(() =>
            getDatabaseStats().then((s) => {
              if (active) setDbStats(s);
            }).catch(() => {}),
          );
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('demaadi:daily-sync-updated', {detail: status}));
          }
        } else if (reportSyncActive) {
          setReportSyncActive(false);
        }
      });
    };
    poll();
    const intervalId = window.setInterval(poll, 1500);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [
    isApprovedSession,
    isOnline,
    dailySyncStatus?.running,
    isSyncing,
    reportSyncActive,
    dbStats?.totalItems,
    showSyncCompletionNotice,
  ]);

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
        void fetchDailySyncStatus().then((status) => {
          if (status) setDailySyncStatus(status);
        });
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
        }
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
      currentUser?.storeBranch,
      currentUser?.username,
      pendingScannedBarcode,
    ],
  );

  const handleManualSync = useCallback(async () => {
    if (!isApprovedSession || currentUser?.role !== 'admin' || isSyncing) {
      return;
    }
    const onlineNow =
      isOnline || (typeof navigator !== 'undefined' && navigator.onLine);
    if (!onlineNow) {
      setManualSyncNotice({
        ok: false,
        text: 'No internet connection detected. Reconnect to run a manual sync.',
      });
      return;
    }
    setManualSyncNotice(null);
    setIsSyncing(true);
    try {
      const savedToken = authTokenRef.current || loadPersistedAuthToken();
      if (savedToken && !authTokenRef.current) {
        authTokenRef.current = savedToken;
        setAuthToken(savedToken);
      }
      if (!authTokenRef.current || isOfflineSession) {
        await tryUpgradeOnlineSession();
      }
      const result = await triggerServerDailySyncWithResult({
        force: true,
        async: true,
        onProgress: (status) => {
          setDailySyncStatus(status);
        },
      });
      if (!result.ok || !result.status) {
        setIsSyncing(false);
        setManualSyncNotice({
          ok: false,
          text:
            result.error ||
            'Unable to start manual sync. Check your connection and sign-in status.',
        });
        return;
      }
      setDailySyncStatus(result.status);
      if (result.status.running) {
        wasServerSyncRunningRef.current = true;
        setManualSyncNotice({
          ok: true,
          text: 'Manual sync started — live progress will update automatically.',
        });
        return;
      }
      setIsSyncing(false);
      const actualCount = Math.max(
        result.status.checkedCount || 0,
        result.status.scannedCount || 0,
        dbStats?.totalItems || 0,
      );
      setManualSyncNotice({
        ok: (result.status.failedCount ?? 0) === 0,
        text:
          result.status.lastSyncSummary ||
          `Manual sync complete — ${actualCount.toLocaleString()} database items${(result.status.newPromoCount || result.status.updatedProductsCount || 0) > 0 ? ` (+${Math.max(result.status.newPromoCount, result.status.updatedProductsCount)} new item(s) introduced)` : ''}.`,
      });
      void getDatabaseStats().then(setDbStats).catch(() => {});
      void refreshPendingSyncCount();
      void triggerDailySyncIfDue(true);
    } catch (err) {
      setIsSyncing(false);
      setManualSyncNotice({
        ok: false,
        text:
          err instanceof Error && err.message
            ? err.message
            : 'Manual sync failed unexpectedly.',
      });
    }
  }, [
    isApprovedSession,
    currentUser?.role,
    isOnline,
    isOfflineSession,
    isSyncing,
    dbStats?.totalItems,
    tryUpgradeOnlineSession,
    refreshPendingSyncCount,
    triggerDailySyncIfDue,
  ]);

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

  const updateBannerVisible = Boolean(
    (pendingNewerManifest || swHasPendingUpdate) &&
      !isBusyForAutoUpgrade &&
      pendingUpdateKey &&
      updateBannerDismissedKey !== pendingUpdateKey,
  );

  const renderAppUpdateBanner = () =>
    updateBannerVisible ? (
      <div
        role="status"
        aria-live="polite"
        data-testid="app-update-banner"
        className="shrink-0 border-b border-[#8FCBFF] bg-[#EAF5FF] px-3 py-2 text-[#0B1220] sm:px-6"
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-start justify-between gap-2 text-xs">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded bg-[#0B63B8] px-1.5 py-0.5 text-[10px] font-extrabold tracking-wide text-white uppercase">
                {autoUpgradeCountdown !== null
                  ? `AUTO-UPGRADING IN ${autoUpgradeCountdown}S`
                  : 'NEW UPDATE AVAILABLE'}
              </span>
              <span className="font-mono font-bold text-[#0B4A8A]">
                Installed: v{CURRENT_APP_VERSION}
              </span>
              <span className="font-mono font-extrabold text-[#0B1220]">
                {latestVersionManifest?.version &&
                compareSemver(latestVersionManifest.version, CURRENT_APP_VERSION) > 0
                  ? `Latest: v${latestVersionManifest.version}`
                  : 'New build ready'}
              </span>
            </div>
            <div className="text-[11px] leading-snug text-slate-700">
              <span className="font-bold text-slate-900">What&apos;s New: </span>
              {(latestVersionManifest?.whatsNew && latestVersionManifest.whatsNew.length > 0
                ? latestVersionManifest.whatsNew
                : DEFAULT_WHATS_NEW
              ).join(' · ')}{' '}
              <span className="font-semibold text-[#0B4A8A]">
                {latestVersionManifest?.recommendedAction || DEFAULT_UPGRADE_RECOMMENDATION}
              </span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleUpgradeApp(pendingUpdateKey)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#0B63B8] px-3 text-xs font-extrabold text-white transition-colors hover:bg-[#09529a] whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Upgrade Now</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAutoUpgradeCountdown(null);
                setUpdateBannerDismissedKey(pendingUpdateKey);
              }}
              aria-label="Remind me later about app update"
              className="inline-flex h-8 items-center rounded-lg border border-sky-300 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-sky-100 whitespace-nowrap"
            >
              Later
            </button>
          </div>
        </div>
      </div>
    ) : upgradedToastVersion ? (
      <div
        role="status"
        aria-live="polite"
        data-testid="app-upgraded-toast"
        className="shrink-0 border-b border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 sm:px-6"
      >
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#0F8A4B]" />
            <span>Upgraded automatically to v{upgradedToastVersion}.</span>
          </div>
          <button
            type="button"
            onClick={() => setUpgradedToastVersion(null)}
            className="text-[11px] font-bold text-emerald-700 hover:underline"
          >
            Dismiss
          </button>
        </div>
      </div>
    ) : null;

  // Enforce full-screen access gate until signed in
  if (!isApprovedSession || !currentUser) {
    return (
      <div className="flex min-h-screen-safe flex-col bg-white">
        {renderAppUpdateBanner()}
        <div className="flex-1">
          <AuthGate
            authStatus={authStatus}
            isOnline={isOnline}
            connectionIssue={connectionIssue}
            externalNotice={authNotice}
            onAuthenticated={handleAuthenticated}
          />
        </div>
        <footer
          aria-label="Application creator"
          className="shrink-0 w-full overflow-hidden border-t border-slate-200/90 bg-white px-2 py-1.5 text-center pb-safe"
        >
          <p className="whitespace-nowrap font-sans text-[clamp(11px,3.55vw,22px)] font-bold leading-tight tracking-normal text-slate-700">
            Created By Mr. CAKE
          </p>
        </footer>
      </div>
    );
  }

  // Enforce strict Dashboard lock when 30-day trial or 1-month subscription has ended,
  // or show the voluntary Subscription Renewal screen when requested from Dashboard
  if (effectiveMomoUser && momoEvaluation && (momoEvaluation.locked || showSubscriptionPage)) {
    return (
      <div className="flex min-h-screen-safe flex-col bg-white">
        {renderAppUpdateBanner()}
        <div className="flex-1">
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
        </div>
        <footer
          aria-label="Application creator"
          className="shrink-0 w-full overflow-hidden border-t border-slate-200/90 bg-white px-2 py-1.5 text-center pb-safe"
        >
          <p className="whitespace-nowrap font-sans text-[clamp(11px,3.55vw,22px)] font-bold leading-tight tracking-normal text-slate-700">
            Created By Mr. CAKE
          </p>
        </footer>
      </div>
    );
  }

  const syncProgress = dbStats?.syncProgress;
  const syncPct =
    syncProgress && syncProgress.total > 0
      ? computeExactPercent(syncProgress.processed, syncProgress.total)
      : 0;

  // Keep Home landing screen fixed without vertical overflow; allow responsive scroll on scanner & sub-pages so enlarged scanner + buttons + 6 cards remain reachable on all screens
  const isViewportLocked = (activePanel === 'home' || activePanel === 'scanner') && textScale <= 1.25;

  return (
    <div
      style={{'--app-text-scale': String(textScale)} as CSSProperties}
      className={
        isViewportLocked
          ? 'fixed inset-0 flex h-full w-full flex-col overflow-hidden bg-[var(--theme-surface)] text-[var(--theme-ink)]'
          : 'min-h-screen-safe flex w-full flex-col overflow-x-clip bg-[var(--theme-workspace)] text-[var(--theme-ink)]'
      }
    >
      {/* Themed Top App Bar */}
      <header className="theme-header-surface sticky top-0 z-30 shrink-0 text-[var(--theme-header-ink)] shadow-sm">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2 py-1.5 sm:px-4 lg:min-h-14 lg:flex-nowrap lg:gap-2 lg:px-6 lg:py-1.5">
          {/* Brand & Back Navigation */}
          <div className="order-1 flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2 lg:flex-none">
            {activePanel !== 'home' && (
              <button
                type="button"
                onClick={handleHeaderBack}
                aria-label="Back to home operations"
                title="Back to Home"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 sm:w-9"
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

          {/* Connection Status Pill (Row 1 right on mobile/tablet, inline on lg+) */}
          <div className="order-2 flex shrink-0 items-center lg:ml-auto">
            <ConnectionModePill
              mode={connectionMode}
              pendingCount={pendingSyncCount}
              lastSyncAt={dailySyncStatus?.lastSyncAt || dbStats?.lastDailySyncAt || null}
            />
          </div>

          {/* Exit / Sign Out (always visible on Row 1 far right) */}
          <div className="order-3 flex shrink-0 items-center lg:order-4">
            <button
              type="button"
              onClick={handleExitButton}
              aria-label={activePanel === 'home' ? 'Sign out' : 'Exit to home tiles'}
              title={activePanel === 'home' ? 'Sign Out' : 'Exit to Home'}
              className="flex h-8 shrink-0 items-center justify-center gap-1 rounded-full bg-white/15 px-2 text-xs font-bold text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 sm:px-3"
            >
              <LogOut className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              <span className="hidden sm:inline">
                {activePanel === 'home' ? 'Sign Out' : 'Exit'}
              </span>
            </button>
          </div>

          {/* Utility & App Navigation Controls (single horizontal row on mobile/tablet, inline before Exit on lg+) */}
          <div className="order-4 flex w-full flex-nowrap items-center justify-between gap-1 overflow-x-auto border-t border-white/15 pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:order-3 lg:w-auto lg:justify-end lg:gap-2 lg:overflow-visible lg:border-t-0 lg:pt-0">
            <div className="flex shrink-0 flex-nowrap items-center gap-1 sm:gap-1.5">
              {/* Database Icon (Admin) / Background Sync Spinner */}
              {(() => {
                const isAdmin = currentUser.role === 'admin';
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
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 sm:w-9 ${
                      isSyncing
                        ? 'bg-white/15 text-white'
                        : activePanel === 'database'
                          ? 'bg-white/25 text-white'
                          : 'bg-white/10 text-white hover:bg-white/20 lg:bg-transparent lg:hover:bg-white/15'
                    }`}
                  >
                    {isSyncing ? (
                      <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin sm:h-4 sm:w-4" />
                    ) : (
                      <Database className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
                    )}
                  </button>
                ) : isSyncing ? (
                  <span
                    title="Syncing catalog in background"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/15 text-white sm:h-9 sm:w-9"
                  >
                    <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin sm:h-4 sm:w-4" />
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
                  className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 sm:w-9 ${
                    activePanel === 'admin'
                      ? 'bg-white/25 text-white'
                      : 'bg-white/10 text-white hover:bg-white/20 lg:bg-transparent lg:hover:bg-white/15'
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5 sm:h-5 sm:w-5" />
                  {pendingAdminCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-[#FCD223] px-0.5 text-[9px] font-extrabold text-[#0B1220] sm:h-4 sm:min-w-[16px] sm:px-1 sm:text-[10px]">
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
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 sm:w-9 ${
                  activePanel === 'profile'
                    ? 'bg-white/25 text-white'
                    : 'bg-white/10 text-white hover:bg-white/20 lg:bg-transparent lg:hover:bg-white/15'
                }`}
              >
                <UserIcon className="h-3.5 w-3.5 sm:h-5 sm:w-5" />
              </button>

              <PWAInstallButton compact />

              {/* Fullscreen Toggle (shown where supported) */}
              {canFullscreen && (
                <button
                  type="button"
                  onClick={handleToggleFullscreen}
                  aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                  title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 sm:w-9 lg:bg-transparent lg:hover:bg-white/15"
                >
                  {isFullscreen ? (
                    <Minimize2 className="h-3.5 w-3.5 sm:h-5 sm:w-5" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5 sm:h-5 sm:w-5" />
                  )}
                </button>
              )}
            </div>

            {/* Text Scale Adjuster (- T 0.5x..2.0x +) */}
            <div
              role="group"
              aria-label="Adjust display text size"
              className="flex shrink-0 items-center rounded-full bg-white/15 px-0.5 py-0.5 sm:px-1.5 sm:py-1"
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

              <label className="relative flex min-w-[34px] cursor-pointer items-center justify-center px-0.5 font-mono text-[10px] leading-none font-bold whitespace-nowrap text-white sm:min-w-[52px] sm:px-1 sm:text-xs">
                <span className="pointer-events-none select-none">
                  <span className="font-serif text-[10px] font-semibold sm:text-sm">T</span>{' '}
                  {`${textScale.toFixed(1)}x`}
                </span>
                <select
                  aria-label="Select text size multiplier starting from 0.5x"
                  value={scaleIndex}
                  onChange={(e) => setScaleIndex(Number(e.target.value))}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0 text-slate-900"
                >
                  {TEXT_SCALE_STEPS.map((step, idx) => (
                    <option key={step} value={idx}>
                      {`${step.toFixed(1)}x`}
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
          </div>
        </div>
      </header>

      {/* Compact icon-first connection-lost notice (Net vs DB) */}
      <ConnectionLostBadge
        issue={connectionIssue}
        variant="banner"
        testId="connection-lost-banner"
      />

      {reconnectNotice && (
        <div
          role="status"
          aria-live="polite"
          data-testid="reconnect-notice-banner"
          className="shrink-0 border-b border-emerald-300 bg-emerald-50 px-3 py-1.5 text-emerald-900 sm:px-6"
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 text-xs font-semibold">
            <div className="flex min-w-0 items-center gap-2">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
              <span className="truncate">{reconnectNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setReconnectNotice(null)}
              aria-label="Dismiss reconnection notice"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-emerald-700 hover:bg-emerald-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Automatic Application Update Push Banner */}
      {renderAppUpdateBanner()}

      {/* Admin Notification Banner */}
      {currentUser.role === 'admin' &&
        adminApprovalAlert &&
        activePanel !== 'admin' &&
        activePanel !== 'scanner' &&
        activePanel !== 'receiving' && (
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

      {/* Promo Start / End (3-Day Alert) / Past 7 Days / Reduced to Clear Banner */}
      {promoDateAlertSummary &&
        promoAlertBannerDismissedDate !== promoDateAlertSummary.dateStr &&
        activePanel !== 'reports' &&
        activePanel !== 'scanner' &&
        activePanel !== 'receiving' && (
          <div
            role="alert"
            aria-live="polite"
            data-testid="promo-date-alert-banner"
            className="demaadi-alert-slot shrink-0 border-b border-amber-300 bg-amber-50 px-3 py-1 text-amber-950 sm:px-6"
          >
            <div className="mx-auto flex h-full w-full min-w-0 max-w-6xl flex-col justify-center gap-1">
              <div className="flex min-w-0 items-center gap-2">
                <Bell className="h-3.5 w-3.5 shrink-0 text-[var(--theme-accent)]" />
                <div
                  tabIndex={0}
                  aria-label="Promo alerts — scroll horizontally to view all"
                  className="demaadi-alert-scroll flex min-w-0 flex-1 items-center gap-2 whitespace-nowrap text-xs font-semibold leading-tight"
                >
                  {promoDateAlertSummary.startingCount > 0 && (
                    <span className="shrink-0 font-extrabold text-[#0F8A4B]">
                      {promoDateAlertSummary.startingCount}{' '}
                      {promoDateAlertSummary.startingCount === 1
                        ? 'promo starts'
                        : 'promos start'}{' '}
                      today
                    </span>
                  )}
                  {promoDateAlertSummary.startingCount > 0 &&
                    promoDateAlertSummary.endingCount > 0 && (
                      <span className="shrink-0 text-amber-700">·</span>
                    )}
                  {promoDateAlertSummary.endingCount > 0 && (
                    <span className="shrink-0 font-extrabold text-[#C8161D]">
                      {promoDateAlertSummary.endingCount} ending / ended (3-day alert)
                    </span>
                  )}
                  {promoDateAlertSummary.endedPast7DaysCount > 0 && (
                    <>
                      {(promoDateAlertSummary.startingCount > 0 ||
                        promoDateAlertSummary.endingCount > 0) && (
                        <span className="shrink-0 text-amber-700">·</span>
                      )}
                      <span className="shrink-0 font-extrabold text-rose-700">
                        {promoDateAlertSummary.endedPast7DaysCount} ended past 7d
                      </span>
                    </>
                  )}
                  {promoDateAlertSummary.reducedToClearCount > 0 && (
                    <>
                      {(promoDateAlertSummary.startingCount > 0 ||
                        promoDateAlertSummary.endingCount > 0 ||
                        promoDateAlertSummary.endedPast7DaysCount > 0) && (
                        <span className="shrink-0 text-amber-700">·</span>
                      )}
                      <span className="shrink-0 font-bold text-amber-900">
                        Reduced to Clear ({promoDateAlertSummary.reducedToClearCount}):{' '}
                        {promoDateAlertSummary.reducedToClearMessage}
                      </span>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPromoAlertBannerDismissedDate(promoDateAlertSummary.dateStr)}
                  aria-label="Dismiss promo date alert"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-amber-800 hover:bg-amber-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="demaadi-alert-scroll flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                {promoDateAlertSummary.startingCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsScanning(false);
                      setReportInitialTab('promo');
                      setReportPromoAlertFilter('starting');
                      setReportPresetNonce((n) => n + 1);
                      setActivePanel('reports');
                    }}
                    className="shrink-0 rounded-lg bg-[#0F8A4B] px-2.5 py-0.5 text-[11px] font-bold text-white hover:bg-[#0b703c] whitespace-nowrap"
                  >
                    Starting
                  </button>
                )}
                {promoDateAlertSummary.endingCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsScanning(false);
                      setReportInitialTab('promo');
                      setReportPromoAlertFilter('ending');
                      setReportPresetNonce((n) => n + 1);
                      setActivePanel('reports');
                    }}
                    className="shrink-0 rounded-lg bg-[#C8161D] px-2.5 py-0.5 text-[11px] font-bold text-white hover:bg-[#a91218] whitespace-nowrap"
                  >
                    Ended (3d)
                  </button>
                )}
                {promoDateAlertSummary.endedPast7DaysCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsScanning(false);
                      setReportInitialTab('promo');
                      setReportPromoAlertFilter('ended_7days');
                      setReportPresetNonce((n) => n + 1);
                      setActivePanel('reports');
                    }}
                    className="shrink-0 rounded-lg bg-rose-700 px-2.5 py-0.5 text-[11px] font-bold text-white hover:bg-rose-800 whitespace-nowrap"
                  >
                    Past 7d
                  </button>
                )}
                {promoDateAlertSummary.reducedToClearCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsScanning(false);
                      setReportInitialTab('promo');
                      setReportPromoAlertFilter('reduced_to_clear');
                      setReportPresetNonce((n) => n + 1);
                      setActivePanel('reports');
                    }}
                    className="shrink-0 rounded-lg bg-amber-600 px-2.5 py-0.5 text-[11px] font-bold text-white hover:bg-amber-700 whitespace-nowrap"
                  >
                    Reduced
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

      {/* Live Daily Sync Progress Bar (shown across every screen whenever local or server daily sync is running) */}
      {(isSyncing || dailySyncStatus?.running || reportSyncActive) && (() => {
        const live = dailySyncStatus?.progress;
        const usingServerLive = Boolean(live && (dailySyncStatus?.running || reportSyncActive));
        const processed = usingServerLive
          ? live!.processedCount
          : syncProgress?.processed ?? 0;
        const total = usingServerLive
          ? live!.totalCount
          : syncProgress?.total ?? 0;
        const showIndeterminate = total === 0;
        const pct = usingServerLive
          ? computeExactPercent(processed, total)
          : syncPct;
        const pctLabel = showIndeterminate ? '…' : formatExactPercent(processed, total);
        const phaseText = usingServerLive
          ? live!.phase === 'loading'
            ? 'Preparing daily sync items…'
            : live!.phase === 'saving'
              ? 'Saving verified price & promo updates…'
              : total > 0
                ? `Daily sync: ${processed.toLocaleString()}/${total.toLocaleString()} items`
                : 'Daily sync running…'
          : total > 0
            ? `Daily sync: ${processed.toLocaleString()}/${total.toLocaleString()} items`
            : 'Daily database sync running…';
        return (
          <div
            role="status"
            aria-live="polite"
            data-testid="daily-sync-progress-banner"
            className="shrink-0 border-b border-[var(--theme-accent-border)] bg-[var(--theme-accent-soft)] px-3 py-1.5 text-[var(--theme-accent-ink)] sm:px-6"
          >
            <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 text-xs font-semibold">
              <div className="flex min-w-0 items-center gap-2">
                <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--theme-accent)]" />
                <span className="truncate">{phaseText}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {usingServerLive && (
                  <span className="hidden font-mono text-[10px] font-bold text-slate-600 md:inline">
                    P:{live!.priceChangeCount} · Pr:{live!.promoChangeCount} · N:{live!.newPromoCount} · E:{live!.endedPromoCount} · DB:{live!.updatedProductsCount}
                    {live!.failedCount > 0 ? ` · F:${live!.failedCount}` : ''}
                  </span>
                )}
                <span className="font-mono text-[11px] font-bold tabular-nums">
                  {pctLabel}
                </span>
              </div>
            </div>
            <div
              role="progressbar"
              aria-label="Daily sync progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={showIndeterminate ? 25 : pct}
              className="mx-auto mt-1 h-1.5 max-w-6xl overflow-hidden rounded-full bg-sky-200"
            >
              <div
                className={`h-full rounded-full bg-[#0B63B8] transition-all duration-300 ${
                  showIndeterminate ? 'w-1/3 animate-pulse' : ''
                }`}
                style={showIndeterminate ? undefined : {width: `${pct}%`}}
              />
            </div>
          </div>
        );
      })()}

      {/* Compact Daily Sync Progress & Status Strip on Home when idle */}
      {!isSyncing && !dailySyncStatus?.running && !reportSyncActive && !syncDoneBanner && activePanel === 'home' && dailySyncStatus && (
        <button
          type="button"
          onClick={() => {
            setIsScanning(false);
            setActivePanel('database');
          }}
          data-testid="daily-sync-summary-strip"
          className="shrink-0 border-b border-slate-200 bg-white px-3 py-1.5 text-left transition-colors hover:bg-slate-50 sm:px-6"
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 text-[11px]">
            <div className="flex min-w-0 items-center gap-2">
              <CheckCircle2
                className={`h-3.5 w-3.5 shrink-0 ${
                  (dailySyncStatus.failedCount ?? 0) > 0
                    ? 'text-amber-600'
                    : dailySyncStatus.lastSyncAt
                      ? 'text-[#0F8A4B]'
                      : 'text-slate-400'
                }`}
              />
              <span className="truncate font-semibold text-slate-800">
                {dailySyncStatus.lastSyncAt
                  ? `${dailySyncStatus.syncedToday ? 'Synced today (GMT)' : 'Daily sync'}: ${Math.max(dailySyncStatus.checkedCount || 0, dailySyncStatus.scannedCount || 0, dbStats?.totalItems || 0).toLocaleString()} database items${(dailySyncStatus.newPromoCount || dailySyncStatus.updatedProductsCount || 0) > 0 ? ` (+${Math.max(dailySyncStatus.newPromoCount, dailySyncStatus.updatedProductsCount)} new item(s) introduced)` : ''}`
                  : `Daily 00:00 GMT sync scheduled`}
              </span>
              {dailySyncStatus.lastSyncAt && (
                <span className="hidden truncate font-mono text-[10px] text-slate-500 sm:inline">
                  Price {dailySyncStatus.priceChangeCount} · Promo {dailySyncStatus.promoChangeCount} · New {dailySyncStatus.newPromoCount} · Ended {dailySyncStatus.endedPromoCount} · DB {dailySyncStatus.updatedProductsCount}
                </span>
              )}
            </div>
            {(() => {
              const done = dailySyncStatus.checkedCount || dailySyncStatus.scannedCount || 0;
              const total = Math.max(done, dbStats?.totalItems || 0);
              const failed = dailySyncStatus.failedCount || 0;
              const effectiveDone = failed > 0 && done >= total && total > 0 ? total - failed : done;
              const stripPct = total > 0 ? computeExactPercent(Math.max(0, effectiveDone), total) : 0;
              const stripLabel = total > 0 ? formatExactPercent(Math.max(0, effectiveDone), total) : '0%';
              return (
                <div className="flex shrink-0 items-center gap-2">
                  <div className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-slate-100 sm:block">
                    <div
                      className={`h-full rounded-full ${
                        failed > 0
                          ? 'bg-amber-500'
                          : stripPct >= 100
                            ? 'bg-[#0F8A4B]'
                            : dailySyncStatus.lastSyncAt
                              ? 'bg-[var(--theme-accent)]'
                              : 'bg-slate-300'
                      }`}
                      style={{width: `${stripPct}%`}}
                    />
                  </div>
                  <span className="font-mono text-[10px] font-bold text-slate-700 tabular-nums">
                    {stripLabel}
                  </span>
                </div>
              );
            })()}
          </div>
        </button>
      )}

      {!isSyncing && !dailySyncStatus?.running && !reportSyncActive && syncDoneBanner && (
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
            className="shrink-0 border-b border-amber-300 bg-[#FFF9E6] px-3 py-1 text-[#78350F] sm:px-6"
          >
            <div className="mx-auto flex h-8 max-w-6xl flex-nowrap items-center justify-between gap-2 text-xs font-bold sm:text-sm">
              <span className="inline-flex h-7 min-w-0 items-center truncate leading-none">
                {momoEvaluation.bannerText}
              </span>
              <button
                type="button"
                onClick={() => {
                  setIsScanning(false);
                  setShowSubscriptionPage(true);
                }}
                className="inline-flex h-7 shrink-0 items-center justify-center rounded-lg bg-[#0F8A4B] px-3 text-xs font-extrabold text-white shadow-2xs transition-colors hover:bg-[#0B6938] whitespace-nowrap"
              >
                Subscribe Now (10 GHS)
              </button>
            </div>
          </div>
        ) : (
          <div
            role="status"
            data-testid="subscription-top-banner"
            className="shrink-0 border-b border-emerald-200 bg-[#EEFAF2] px-3 py-1 text-[#065F46] sm:px-6"
          >
            <div className="mx-auto flex h-8 max-w-6xl flex-nowrap items-center justify-between gap-2 text-xs font-bold">
              <span className="inline-flex h-7 min-w-0 items-center truncate leading-none">
                {momoEvaluation.bannerText}
              </span>
              <button
                type="button"
                onClick={() => {
                  setIsScanning(false);
                  setShowSubscriptionPage(true);
                }}
                className="inline-flex h-7 shrink-0 items-center justify-center rounded-lg bg-[#0F8A4B] px-3 text-xs font-extrabold text-white shadow-2xs transition-colors hover:bg-[#0B6938] whitespace-nowrap"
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
        className={`app-scaled-surface mx-auto flex w-full flex-1 flex-col ${
          isViewportLocked
            ? activePanel === 'scanner'
              ? 'scanner-fit-main min-h-0 max-w-6xl overflow-hidden px-1.5 py-1 sm:px-4 sm:py-2 lg:px-6 lg:py-4'
              : 'min-h-0 max-w-none overflow-hidden p-0'
            : 'max-w-6xl overflow-visible px-2.5 pt-2 pb-6 sm:px-6 sm:py-4'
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
            <div className="flex h-full min-h-0 w-full max-w-none flex-1 flex-col">
              <LandingHome
                user={currentUser}
                isOnline={effectiveOnline}
                connectionIssue={connectionIssue}
                textScale={textScale}
                themeId={themeId}
                onThemeChange={setThemeId}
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
                  setReportPromoAlertFilter(null);
                  setReportPresetNonce((n) => n + 1);
                  setActivePanel('reports');
                }}
                onOpenExpiryAlert={(preset) => {
                  setIsScanning(false);
                  setReportInitialTab('expiry');
                  setReportPreset(preset);
                  setReportPromoAlertFilter(null);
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
                initialPromoAlertFilter={reportPromoAlertFilter}
              />
            </div>
          ) : activePanel === 'database' ? (
            <div className="mx-auto w-full max-w-4xl overflow-visible">
              <ScanHistoryList
                entries={history}
                dbStats={dbStats}
                dailySyncStatus={dailySyncStatus}
                isAdmin={currentUser.role === 'admin'}
                isSyncing={isSyncing}
                isOnline={effectiveOnline}
                networkOnline={isOnline}
                syncNotice={manualSyncNotice}
                onRefreshDailySyncStatus={refreshDailySyncStatus}
                onSyncNow={() => void handleManualSync()}
                onSelectEntry={(selectedBarcode) => {
                  setActivePanel('scanner');
                  setIsScanning(false);
                  void executeLookup(selectedBarcode);
                }}
                onClearHistory={() => {
                  setHistory([]);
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
                connectionIssue={connectionIssue}
                isOfflineSession={isOfflineSession}
                envAdminOverride={Boolean(authStatus?.envAdminOverride)}
                defaultAdminUsername={authStatus?.defaultAdminUsername}
                dbStats={dbStats}
                latestVersionManifest={latestVersionManifest}
                scaleIndex={scaleIndex}
                onScaleIndexChange={setScaleIndex}
                fontId={fontId}
                onFontIdChange={setFontId}
                themeId={themeId}
                onThemeChange={setThemeId}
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
                onUpgradeApp={handleUpgradeApp}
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
                onReauthenticated={handleAdminReauthenticated}
              />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-1 sm:gap-2 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6">
              {/* Scanner + Compact Manual Query + Clear & Scan Buttons immediately below scanner */}
              <div className="flex min-h-0 flex-1 flex-col gap-1 sm:gap-2 lg:col-span-5 lg:flex-none lg:gap-3">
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

                {/* Clear (LEFT) & Scan (RIGHT) immediately below the barcode scanner */}
                <div className="grid shrink-0 grid-cols-2 gap-2 sm:gap-3">
                  <button
                    type="button"
                    onClick={handleClear}
                    className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-xl bg-[#FCD223] px-3 py-1 text-base font-bold text-[#0B1220] shadow-xs transition-colors hover:bg-[#F2C60D] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap shrink-0 sm:min-h-[52px] sm:gap-2 sm:rounded-2xl sm:px-5 sm:py-2"
                  >
                    <RotateCcw className="h-4 w-4 sm:h-5 sm:w-5" />
                    <span>Clear</span>
                  </button>

                  <button
                    type="button"
                    onClick={isScanning ? handleStopScan : handleStartScan}
                    className={`inline-flex min-h-9 items-center justify-center gap-1.5 rounded-xl px-3 py-1 text-base font-bold text-white shadow-xs transition-colors active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 whitespace-nowrap shrink-0 sm:min-h-[52px] sm:gap-2 sm:rounded-2xl sm:px-5 sm:py-2 ${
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

              {/* Color-Coded Item Information Cards below Clear and Scan */}
              <div className="flex shrink-0 flex-col gap-1 sm:gap-2 lg:col-span-7">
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
              </div>
            </div>
          )}
        </Suspense>
      </main>

      {/* Static single-line creator signature visible across all views */}
      <footer
        aria-label="Application creator"
        className="shrink-0 w-full overflow-hidden border-t border-slate-200/90 bg-white px-2 py-1 text-center pb-safe"
      >
        <p className="whitespace-nowrap font-sans text-[clamp(11px,3.55vw,22px)] font-bold leading-tight tracking-normal text-slate-700">
          Created By Mr. CAKE
        </p>
      </footer>

      {showUserGuide && (
        <Suspense fallback={null}>
          <AppUserGuideModal onClose={() => setShowUserGuide(false)} />
        </Suspense>
      )}
    </div>
  );
}
