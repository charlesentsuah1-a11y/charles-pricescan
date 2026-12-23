import {type ChangeEvent, type FormEvent, useCallback, useEffect, useRef, useState} from 'react';
import {
  Barcode,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Database,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  type ExpiryRegisterSummaryInfo,
  fetchExpiryRegisterSummary,
  searchLocalItems,
  syncExpiryRegisterSnapshot,
  uploadExpiryRegisterCsv,
} from '../db/catalogDb.ts';
import {PWAInstallButton} from './PWAInstallButton.tsx';
import type {
  CatalogItem,
  DailySyncStatusResponse,
  DatabaseStats,
  ScanHistoryEntry,
} from '../types/catalog.ts';

interface ScanHistoryListProps {
  entries: ScanHistoryEntry[];
  dbStats: DatabaseStats | null;
  dailySyncStatus?: DailySyncStatusResponse | null;
  isAdmin?: boolean;
  isSyncing: boolean;
  isOnline: boolean;
  networkOnline?: boolean;
  syncNotice?: {ok: boolean; text: string} | null;
  onRefreshDailySyncStatus?: () => void;
  onSyncNow: () => void;
  onSelectEntry: (barcode: string) => void;
  onClearHistory: () => void;
  onLinkBarcode: (itemCode: string, barcode: string) => Promise<CatalogItem | null>;
  onOpenExpiryRegister?: () => void;
}

type DbTab = 'overview' | 'catalog' | 'recent';

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
  } catch {
    return '';
  }
}

function formatGmtDateTime(iso: string | null): string {
  if (!iso) return 'Not synced yet';
  try {
    const formatted = new Date(iso).toLocaleString('en-GB', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return `${formatted} GMT`;
  } catch {
    return `${iso} GMT`;
  }
}

export function ScanHistoryList({
  entries,
  dbStats,
  dailySyncStatus = null,
  isAdmin = true,
  isSyncing,
  isOnline,
  networkOnline,
  syncNotice = null,
  onRefreshDailySyncStatus,
  onSyncNow,
  onSelectEntry,
  onClearHistory,
  onLinkBarcode,
  onOpenExpiryRegister,
}: ScanHistoryListProps) {
  const canTriggerSync = networkOnline ?? isOnline;
  const [activeTab, setActiveTab] = useState<DbTab>('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<CatalogItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [linkingCode, setLinkingCode] = useState<string | null>(null);
  const [newBarcodeInput, setNewBarcodeInput] = useState('');
  const [linkStatusMsg, setLinkStatusMsg] = useState<string | null>(null);
  const [catalogPage, setCatalogPage] = useState(0);
  const [recentPage, setRecentPage] = useState(0);

  const [expirySummary, setExpirySummary] = useState<ExpiryRegisterSummaryInfo | null>(null);
  const [isSyncingExpiry, setIsSyncingExpiry] = useState(false);
  const [isUploadingExpiry, setIsUploadingExpiry] = useState(false);
  const [expiryDbNotice, setExpiryDbNotice] = useState<{ok: boolean; text: string} | null>(null);
  const expiryUploadRef = useRef<HTMLInputElement | null>(null);

  const refreshExpirySummary = useCallback(async () => {
    const info = await fetchExpiryRegisterSummary(isOnline);
    setExpirySummary(info);
  }, [isOnline]);

  useEffect(() => {
    void refreshExpirySummary();
  }, [refreshExpirySummary]);

  const didRefreshSyncRef = useRef(false);
  useEffect(() => {
    if (didRefreshSyncRef.current) return;
    didRefreshSyncRef.current = true;
    onRefreshDailySyncStatus?.();
  }, [onRefreshDailySyncStatus]);

  const handleSyncExpiryOffline = async () => {
    if (!isOnline || isSyncingExpiry) return;
    setIsSyncingExpiry(true);
    setExpiryDbNotice(null);
    try {
      const res = await syncExpiryRegisterSnapshot();
      if (res.ok) {
        setExpiryDbNotice({
          ok: true,
          text: `Saved ${res.count.toLocaleString()} expiry register lots to local offline database.`,
        });
        await refreshExpirySummary();
      } else {
        setExpiryDbNotice({ok: false, text: 'Unable to sync expiry register snapshot.'});
      }
    } finally {
      setIsSyncingExpiry(false);
    }
  };

  const handleUploadExpiryFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIsUploadingExpiry(true);
    setExpiryDbNotice(null);
    try {
      const text = await file.text();
      const res = await uploadExpiryRegisterCsv(file.name, text);
      setExpiryDbNotice({
        ok: true,
        text: `${res.message} (${res.zonesCount} zones, ${res.departmentsCount} depts)`,
      });
      await refreshExpirySummary();
    } catch (err) {
      setExpiryDbNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to upload expiry CSV.',
      });
    } finally {
      setIsUploadingExpiry(false);
    }
  };

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      setCatalogPage(0);
      return;
    }

    let cancelled = false;
    setIsSearching(true);
    const timer = window.setTimeout(() => {
      void searchLocalItems(trimmed, 15)
        .then((items) => {
          if (!cancelled) {
            setSearchResults(items);
            setCatalogPage(0);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setIsSearching(false);
          }
        });
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  const handleSaveBarcodeLink = async (e: FormEvent, itemCode: string) => {
    e.preventDefault();
    const cleaned = newBarcodeInput.trim().toUpperCase();
    if (!cleaned) return;
    const saved = await onLinkBarcode(itemCode, cleaned);
    if (saved) {
      setSearchResults((prev) =>
        prev.map((row) => (row.itemCode === saved.itemCode ? saved : row)),
      );
      setNewBarcodeInput('');
      setLinkingCode(null);
      setLinkStatusMsg(
        isOnline
          ? `Linked barcode ${cleaned} to ${itemCode} and synced.`
          : `Saved barcode ${cleaned} to ${itemCode} offline (will sync online).`,
      );
    } else {
      setLinkStatusMsg('Enter a distinct barcode different from the item code.');
    }
  };

  const progress = dbStats?.syncProgress;
  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.processed / progress.total) * 100))
      : 0;

  const catalogPageSize = 4;
  const catalogPageCount = Math.max(1, Math.ceil(searchResults.length / catalogPageSize));
  const safeCatalogPage = Math.min(catalogPage, catalogPageCount - 1);
  const pagedSearchResults = searchResults.slice(
    safeCatalogPage * catalogPageSize,
    (safeCatalogPage + 1) * catalogPageSize,
  );

  const recentPageSize = 5;
  const recentPageCount = Math.max(1, Math.ceil(entries.length / recentPageSize));
  const safeRecentPage = Math.min(recentPage, recentPageCount - 1);
  const pagedEntries = entries.slice(
    safeRecentPage * recentPageSize,
    (safeRecentPage + 1) * recentPageSize,
  );

  return (
    <div className="flex flex-col gap-2.5 sm:gap-3">
      {/* Compact Tab Switcher */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-2 sm:px-4 sm:py-2.5">
        <div className="flex flex-1 flex-wrap gap-1 rounded-xl bg-slate-100 p-1 sm:flex-initial">
          {(
            [
              {id: 'overview', label: 'Database'},
              {id: 'catalog', label: 'Search Items'},
              {id: 'recent', label: `Recent (${entries.length})`},
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-8 flex-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors whitespace-nowrap sm:flex-initial ${
                activeTab === tab.id
                  ? 'bg-white text-[#0B1220] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {isAdmin && (
          <button
            type="button"
            disabled={isSyncing || !isOnline}
            onClick={onSyncNow}
            className="hidden min-h-8 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap sm:inline-flex"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? 'Syncing...' : 'Sync Now'}</span>
          </button>
        )}
      </div>

      {activeTab === 'overview' && (
        <section className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <div>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 font-display text-base font-bold text-slate-900">
                  {isOnline ? (
                    <Database className="h-4 w-4 text-[#C8161D]" />
                  ) : (
                    <WifiOff className="h-4 w-4 text-amber-600" />
                  )}
                  <span>Internal Price Database</span>
                </h2>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">
                  {isOnline ? (
                    <>
                      <Wifi className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Online · Daily catalog &amp; barcode sync</span>
                    </>
                  ) : (
                    <>
                      <WifiOff className="h-3.5 w-3.5 text-amber-600" />
                      <span>Offline · Serving stored internal database</span>
                    </>
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <PWAInstallButton />
                {isAdmin && (
                  <button
                    type="button"
                    disabled={isSyncing || !isOnline}
                    onClick={onSyncNow}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap sm:hidden"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                    <span>Sync</span>
                  </button>
                )}
              </div>
            </div>

            {(isSyncing || progress?.status === 'running' || progress?.status === 'paused') &&
              progress &&
              progress.total > 0 && (
                <div className="mt-3 rounded-xl bg-slate-50 p-3">
                  <div className="flex items-center justify-between text-xs font-medium text-slate-700">
                    <span>
                      {progress.status === 'paused'
                        ? 'Sync paused (offline)'
                        : 'Pulling live prices & barcodes'}
                    </span>
                    <span className="font-mono font-bold">
                      {progress.processed.toLocaleString()}/{progress.total.toLocaleString()} ({pct}%)
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className="h-full rounded-full bg-[#C8161D] transition-all duration-300"
                      style={{width: `${pct}%`}}
                    />
                  </div>
                </div>
              )}

            <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-5">
              <div>
                <p className="text-xs font-medium text-slate-500">App Uses</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-[#C8161D]">
                  {dbStats ? (dbStats.appUses ?? 0).toLocaleString() : '—'}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Stored Items</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-slate-900">
                  {dbStats ? (dbStats.totalItems ?? 0).toLocaleString() : '—'}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Barcodes</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-slate-900">
                  {dbStats ? (dbStats.barcodesCount ?? 0).toLocaleString() : '—'}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Live Synced</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-slate-900">
                  {Math.max(
                    dbStats?.liveUpdatedCount ?? 0,
                    dailySyncStatus?.updatedProductsCount ?? dailySyncStatus?.dbUpdated ?? dailySyncStatus?.sync?.dbUpdated ?? 0,
                  ).toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">New Added</p>
                <p className="mt-0.5 font-mono text-lg font-bold text-slate-900">
                  {dbStats ? (dbStats.customAddedCount ?? 0).toLocaleString() : '0'}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-1 border-t border-slate-100 pt-3 text-xs text-slate-500">
            <p>
              App usage:{' '}
              <span className="font-mono font-semibold text-slate-800">
                {(dbStats?.appUses ?? 0).toLocaleString()} total uses
              </span>
              {dbStats
                ? ` · ${(dbStats.totalLookups ?? 0).toLocaleString()} lookups · ${(dbStats.totalSignIns ?? 0).toLocaleString()} sign-ins`
                : ''}
            </p>
            <p className="truncate">
              Last daily sync:{' '}
              <span className="font-medium text-slate-700">
                {formatGmtDateTime(dailySyncStatus?.lastSyncAt || dbStats?.lastDailySyncAt || null)}
              </span>
              {dailySyncStatus?.lastSyncSummary || dbStats?.lastSyncSummary
                ? ` · ${dailySyncStatus?.lastSyncSummary || dbStats?.lastSyncSummary}`
                : ''}
            </p>
          </div>
          <div className="border-t border-slate-100 pt-3">
            {(() => {
              const live = dailySyncStatus?.running ? dailySyncStatus.progress : null;
              const isActive = Boolean(dailySyncStatus?.running || isSyncing);
              const totalCount = live?.totalCount ?? (dailySyncStatus?.scannedCount ?? dailySyncStatus?.checkedCount ?? 0);
              const processedCount = live?.processedCount ?? (dailySyncStatus?.checkedCount ?? 0);
              const pct = live
                ? Math.min(100, Math.max(0, live.percent))
                : dailySyncStatus?.lastSyncAt && processedCount > 0
                  ? 100
                  : 0;
              const syncedToday = Boolean(dailySyncStatus?.syncedToday);
              const triggerLabel =
                dailySyncStatus?.lastTriggerSource === 'manual'
                  ? `Manual${dailySyncStatus.lastTriggerBy ? ` (${dailySyncStatus.lastTriggerBy})` : ''}`
                  : dailySyncStatus?.lastTriggerSource === 'scheduled'
                    ? 'Auto 00:00 GMT'
                    : null;
              const phaseLabel = isActive
                ? live?.phase === 'loading'
                  ? 'Preparing catalog items…'
                  : live?.phase === 'saving'
                    ? 'Saving verified updates…'
                    : live?.phase === 'scanning' && live.totalCount > 0
                      ? `Scanning ${live.processedCount.toLocaleString()} / ${live.totalCount.toLocaleString()} (${pct}%)`
                      : 'Running now…'
                : syncedToday
                  ? 'Done today (GMT)'
                  : dailySyncStatus?.schedulerActive
                    ? 'Due after 00:00 GMT'
                    : 'Once daily after 00:00 GMT';
              const displayChecked =
                live?.processedCount ??
                dailySyncStatus?.sync?.scanned ??
                dailySyncStatus?.scanned ??
                dailySyncStatus?.scannedCount ??
                dailySyncStatus?.checkedCount ??
                0;
              const displayPrice =
                live?.priceChangeCount ??
                dailySyncStatus?.sync?.priceChanges ??
                dailySyncStatus?.priceChanges ??
                dailySyncStatus?.priceChangeCount ??
                0;
              const displayPromo =
                live?.promoChangeCount ??
                dailySyncStatus?.sync?.promoChanges ??
                dailySyncStatus?.promoChanges ??
                dailySyncStatus?.promoChangeCount ??
                0;
              const displayNewPromo =
                live?.newPromoCount ??
                dailySyncStatus?.sync?.newPromos ??
                dailySyncStatus?.newPromoCount ??
                0;
              const displayPromoUpd =
                live?.promoUpdatedCount ??
                dailySyncStatus?.sync?.promoUpdated ??
                dailySyncStatus?.promoUpdatedCount ??
                0;
              const displayEnded =
                live?.endedPromoCount ??
                dailySyncStatus?.sync?.ended ??
                dailySyncStatus?.endedPromoCount ??
                0;
              const displayUpdated =
                live?.updatedProductsCount ??
                dailySyncStatus?.sync?.dbUpdated ??
                dailySyncStatus?.dbUpdated ??
                dailySyncStatus?.updatedProductsCount ??
                0;
              const displayAttention =
                live?.attentionCount ??
                dailySyncStatus?.sync?.attention ??
                dailySyncStatus?.attention ??
                dailySyncStatus?.attentionCount ??
                0;
              const displayFailed =
                live?.failedCount ??
                dailySyncStatus?.sync?.failed ??
                dailySyncStatus?.failed ??
                dailySyncStatus?.failedCount ??
                0;
              const displayRef =
                dailySyncStatus?.sync?.ref ||
                dailySyncStatus?.syncRef ||
                dailySyncStatus?.ref ||
                'No sync yet';

              return (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-slate-800">
                      <Clock className={`h-3.5 w-3.5 ${isActive ? 'animate-pulse text-[#0B63B8]' : 'text-[#1A73E8]'}`} />
                      <span>Daily Sync (Once after 00:00 GMT)</span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span
                        className={`font-semibold ${
                          isActive
                            ? 'text-[#0B63B8]'
                            : syncedToday
                              ? 'text-emerald-700'
                              : dailySyncStatus?.schedulerActive
                                ? 'text-amber-700'
                                : 'text-slate-500'
                        }`}
                      >
                        {phaseLabel}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {isActive && live?.currentItemCode && (
                        <span className="font-mono text-[11px] font-semibold text-[#0B63B8] tabular-nums">
                          #{live.currentItemCode}
                        </span>
                      )}
                      {dailySyncStatus?.nextScheduledSyncAt && (
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                          Next: {formatGmtDateTime(dailySyncStatus.nextScheduledSyncAt)}
                        </span>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          disabled={isActive || !canTriggerSync}
                          onClick={onSyncNow}
                          data-testid="daily-sync-manual-trigger"
                          className="inline-flex min-h-8 items-center gap-1.5 rounded-xl bg-[#0B63B8] px-3 py-1 text-[11px] font-bold text-white transition-colors hover:bg-[#094e91] disabled:opacity-50 whitespace-nowrap"
                        >
                          <RefreshCw className={`h-3 w-3 ${isActive ? 'animate-spin' : ''}`} />
                          <span>{isActive ? 'Syncing…' : 'Run Manual Sync'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {triggerLabel && !isActive && (
                    <p className="mt-1 text-[11px] text-slate-500">
                      Last run: <span className="font-semibold text-slate-700">{formatGmtDateTime(dailySyncStatus?.lastSyncAt ?? null)}</span> · Source: <span className="font-semibold text-slate-700">{triggerLabel}</span>
                    </p>
                  )}
                  {syncNotice && (
                    <p
                      role="status"
                      className={`mt-2 rounded-xl border px-3 py-1.5 text-[11px] font-semibold ${
                        syncNotice.ok
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-red-200 bg-red-50 text-red-800'
                      }`}
                    >
                      {syncNotice.text}
                    </p>
                  )}

                  {/* Real-time progress bar */}
                  <div className="mt-2 space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-medium text-slate-600">
                      <span>
                        {isActive
                          ? live?.phase === 'scanning' && totalCount > 0
                            ? `Progress: ${processedCount.toLocaleString()} of ${totalCount.toLocaleString()} items`
                            : phaseLabel
                          : dailySyncStatus?.lastSyncAt
                            ? `Last completed: ${processedCount.toLocaleString()} items scanned`
                            : dbStats?.lastDailySyncAt
                              ? `Last recorded: ${formatGmtDateTime(dbStats.lastDailySyncAt)}`
                              : 'Waiting for first daily sync'}
                      </span>
                      <span className="font-mono font-bold text-slate-800 tabular-nums">
                        {isActive && (!live || live.phase === 'loading') && totalCount === 0 ? '…' : `${pct}%`}
                      </span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label="Daily sync progress"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={pct}
                      className="h-2 w-full overflow-hidden rounded-full bg-slate-100"
                    >
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          displayFailed > 0
                            ? 'bg-amber-500'
                            : isActive
                              ? 'bg-[#1A73E8] animate-pulse'
                              : dailySyncStatus?.lastSyncAt
                                ? 'bg-[#0F8A4B]'
                                : 'bg-slate-300'
                        }`}
                        style={{
                          width: `${isActive && (!live || live.phase === 'loading') && totalCount === 0 ? 15 : pct}%`,
                        }}
                      />
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-9 sm:gap-2.5">
                    {[
                      {label: 'Scanned', value: displayChecked, colorClass: 'text-slate-900'},
                      {label: 'Price Chg', value: displayPrice, colorClass: 'text-[#C8161D]'},
                      {label: 'Promo Price', value: displayPromo, colorClass: 'text-[#B45309]'},
                      {label: 'New Promos', value: displayNewPromo, colorClass: 'text-[#0F8A4B]'},
                      {label: 'Promo Upd', value: displayPromoUpd, colorClass: 'text-[#0B63B8]'},
                      {label: 'Ended', value: displayEnded, colorClass: 'text-slate-700'},
                      {label: 'DB Updated', value: displayUpdated, colorClass: 'text-[#1A73E8]'},
                      {
                        label: 'Attention',
                        value: displayAttention,
                        colorClass: displayAttention > 0 ? 'text-amber-600' : 'text-slate-700',
                      },
                      {
                        label: 'Failed',
                        value: displayFailed,
                        colorClass: displayFailed > 0 ? 'text-[#C8161D]' : 'text-slate-700',
                      },
                    ].map((metric) => (
                      <div
                        key={metric.label}
                        className="flex min-w-0 flex-col justify-between rounded-lg bg-slate-50/70 px-2 py-1.5 sm:bg-transparent sm:px-0 sm:py-0"
                      >
                        <p className="truncate text-[10px] leading-tight font-medium text-slate-500 whitespace-nowrap">
                          {metric.label}
                        </p>
                        <p className={`mt-0.5 font-mono text-sm leading-tight font-bold tabular-nums ${metric.colorClass}`}>
                          {(metric.value ?? 0).toLocaleString()}
                        </p>
                      </div>
                    ))}
                  </div>
                  <p className="mt-2 font-mono text-[10px] text-slate-500 break-all">
                    Ref: {displayRef}
                  </p>
                  {dailySyncStatus?.lastSyncSummary && !isActive && (
                    <p className="mt-1 text-[11px] text-slate-500">
                      {formatGmtDateTime(dailySyncStatus.lastSyncAt)} · {dailySyncStatus.lastSyncSummary}
                    </p>
                  )}
                </>
              );
            })()}
          </div>
        </section>
      )}

      {activeTab === 'overview' && (
        <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 font-display text-base font-bold text-slate-900">
                <FileSpreadsheet className="h-4 w-4 text-[#0F8A4B]" />
                <span>Item Expiry Register Database</span>
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                {expirySummary?.available
                  ? `${expirySummary.sourceFile} · Report Date ${expirySummary.reportDate} · ${expirySummary.syncedOffline ? 'Cached offline' : 'Server database'}`
                  : 'No Expiry Register CSV uploaded yet'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isAdmin && (
                <>
                  <input
                    ref={expiryUploadRef}
                    type="file"
                    accept=".csv,.txt"
                    onChange={(e) => void handleUploadExpiryFile(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={isUploadingExpiry || !isOnline}
                    onClick={() => expiryUploadRef.current?.click()}
                    className="inline-flex min-h-8 items-center gap-1.5 rounded-xl border border-[#C8161D]/30 bg-red-50 px-3 py-1.5 text-xs font-bold text-[#C8161D] hover:bg-red-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{isUploadingExpiry ? 'Uploading...' : 'Upload Expiry CSV'}</span>
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={isSyncingExpiry || !isOnline}
                onClick={() => void handleSyncExpiryOffline()}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncingExpiry ? 'animate-spin' : ''}`} />
                <span>{isSyncingExpiry ? 'Caching...' : 'Sync Offline Copy'}</span>
              </button>

              {onOpenExpiryRegister && (
                <button
                  type="button"
                  onClick={onOpenExpiryRegister}
                  className="inline-flex min-h-8 items-center gap-1.5 rounded-xl bg-[#0B1220] px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <span>Open Register</span>
                </button>
              )}
            </div>
          </div>

          {expiryDbNotice && (
            <p
              className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                expiryDbNotice.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              {expiryDbNotice.text}
            </p>
          )}

          <div className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-5">
            <div>
              <p className="text-xs font-medium text-slate-500">Indexed Lots</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-slate-900 tabular-nums">
                {expirySummary ? (expirySummary.summary?.totalRecords ?? 0).toLocaleString() : '—'}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Zones</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-slate-900 tabular-nums">
                {expirySummary ? (expirySummary.zonesCount ?? 0).toLocaleString() : '—'}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Depts / Sub Groups</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-slate-900 tabular-nums">
                {expirySummary
                  ? `${expirySummary.departmentsCount ?? 0} / ${expirySummary.subGroupsCount ?? 0}`
                  : '—'}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-[#C8161D]">Expired Lots</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-[#C8161D] tabular-nums">
                {expirySummary ? (expirySummary.summary?.expiredCount ?? 0).toLocaleString() : '—'}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-[#D97706]">Close ≤30 days</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-[#D97706] tabular-nums">
                {expirySummary ? (expirySummary.summary?.expiring30DaysCount ?? 0).toLocaleString() : '—'}
              </p>
            </div>
          </div>
        </section>
      )}

      {activeTab === 'catalog' && (
        <section className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="shrink-0">
            <h2 className="font-display text-base font-bold text-slate-900">
              Catalog Lookup &amp; Barcodes
            </h2>
            <p className="text-xs text-slate-500">
              Search local items by name, code, or barcode and attach missing barcodes
            </p>

            <div className="relative mt-2.5">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setLinkStatusMsg(null);
                }}
                placeholder="Search item name, code, or barcode..."
                className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#C8161D] focus:bg-white focus:outline-none"
              />
            </div>

            {linkStatusMsg && (
              <p className="mt-2 text-xs font-medium text-emerald-700">{linkStatusMsg}</p>
            )}
          </div>

          <div className="pt-2">
            {!searchQuery.trim() ? (
              <p className="py-8 text-center text-xs text-slate-500">
                Type an item name, code, or barcode above to inspect or attach barcodes.
              </p>
            ) : isSearching ? (
              <p className="py-6 text-center text-xs text-slate-500">Searching local catalog...</p>
            ) : searchResults.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                No matching items in local database.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 border-t border-slate-100">
                {pagedSearchResults.map((item) => {
                  const barcodes = item.barcodes ?? (item.barcode ? [item.barcode] : []);
                  const isEditingThis = linkingCode === item.itemCode;

                  return (
                    <li key={item.itemCode} className="py-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectEntry(barcodes[0] || item.itemCode)}
                          className="min-w-0 flex-1 text-left hover:opacity-80"
                        >
                          <p className="truncate text-xs font-semibold text-slate-900 sm:text-sm">
                            {item.itemName || 'Unnamed Item'}
                          </p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                            <span className="font-mono font-semibold text-slate-700">
                              Code: {item.itemCode}
                            </span>
                            {barcodes.length > 0 && (
                              <span className="inline-flex items-center gap-1 font-mono text-[#0B63B8]">
                                <Barcode className="h-3 w-3" />
                                {barcodes.join(', ')}
                              </span>
                            )}
                          </p>
                        </button>

                        <div className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-xs font-bold text-slate-900 sm:text-sm">
                            {item.sellingPrice ? `GH₵ ${item.sellingPrice}` : '—'}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setLinkingCode(isEditingThis ? null : item.itemCode);
                              setNewBarcodeInput('');
                              setLinkStatusMsg(null);
                            }}
                            className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                          >
                            <Plus className="h-3 w-3" />
                            <span>Barcode</span>
                          </button>
                        </div>
                      </div>

                      {isEditingThis && (
                        <form
                          onSubmit={(e) => void handleSaveBarcodeLink(e, item.itemCode)}
                          className="mt-1.5 flex flex-wrap items-center gap-2"
                        >
                          <input
                            type="text"
                            value={newBarcodeInput}
                            onChange={(e) => setNewBarcodeInput(e.target.value.toUpperCase())}
                            placeholder="Scan or type barcode..."
                            autoFocus
                            className="min-h-8 min-w-[140px] flex-1 rounded-lg border border-slate-300 px-2.5 py-1 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-[#C8161D] px-3 py-1 text-xs font-semibold text-white hover:bg-[#a81218] whitespace-nowrap shrink-0"
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>Save</span>
                          </button>
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {searchResults.length > catalogPageSize && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-xs text-slate-600">
              <span>
                Page {safeCatalogPage + 1} of {catalogPageCount}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safeCatalogPage === 0}
                  onClick={() => setCatalogPage((p) => Math.max(0, p - 1))}
                  className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  disabled={safeCatalogPage >= catalogPageCount - 1}
                  onClick={() => setCatalogPage((p) => Math.min(catalogPageCount - 1, p + 1))}
                  className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {activeTab === 'recent' && (
        <section
          id="history"
          className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-2.5">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">Recent Scans</h2>
              <p className="text-xs text-slate-500">Tap any item to look up price again</p>
            </div>

            {entries.length > 0 && (
              <button
                type="button"
                onClick={onClearHistory}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 whitespace-nowrap shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear</span>
              </button>
            )}
          </div>

          <div>
            {entries.length === 0 ? (
              <p className="py-10 text-center text-sm text-slate-500">
                Lookups are private and leave no history footprint.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {pagedEntries.map((entry) => {
                  const title =
                    entry.status === 'found' && entry.item?.itemName
                      ? entry.item.itemName
                      : entry.status === 'not_found'
                        ? 'Item not found'
                        : 'Not in local DB';

                  const priceText =
                    entry.status === 'found' && entry.item?.sellingPrice
                      ? `GH₵ ${entry.item.sellingPrice}`
                      : entry.status === 'not_found'
                        ? 'Not found'
                        : 'Local DB';

                  const itemCode = entry.item?.itemCode;

                  return (
                    <li key={entry.id}>
                      <button
                        type="button"
                        onClick={() => onSelectEntry(entry.barcode)}
                        className="flex w-full items-center justify-between gap-3 py-2.5 text-left transition-colors hover:bg-slate-50/80"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-slate-900 sm:text-sm">
                            {title}
                          </p>
                          <p className="mt-0.5 truncate text-xs text-slate-500">
                            <span className="font-mono">{entry.barcode}</span>
                            {itemCode && itemCode !== entry.barcode ? ` · Code ${itemCode}` : ''}
                            {' · '}
                            <span>{entry.dataSource === 'live' ? 'Live' : 'Local DB'}</span>
                            {' · '}
                            <span>{formatTime(entry.scannedAt)}</span>
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span
                            className={`font-mono text-xs font-bold sm:text-sm ${
                              entry.status === 'found' ? 'text-slate-900' : 'text-slate-500'
                            }`}
                          >
                            {priceText}
                          </span>
                          <ChevronRight className="h-4 w-4 text-slate-400" />
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {entries.length > recentPageSize && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-xs text-slate-600">
              <span>
                Page {safeRecentPage + 1} of {recentPageCount}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safeRecentPage === 0}
                  onClick={() => setRecentPage((p) => Math.max(0, p - 1))}
                  className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  disabled={safeRecentPage >= recentPageCount - 1}
                  onClick={() => setRecentPage((p) => Math.min(recentPageCount - 1, p + 1))}
                  className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
