import {type FormEvent, useEffect, useState} from 'react';
import {
  Barcode,
  Check,
  ChevronRight,
  Database,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {searchLocalItems} from '../db/catalogDb.ts';
import {PWAInstallButton} from './PWAInstallButton.tsx';
import type {CatalogItem, DatabaseStats, ScanHistoryEntry} from '../types/catalog.ts';

interface ScanHistoryListProps {
  entries: ScanHistoryEntry[];
  dbStats: DatabaseStats | null;
  isSyncing: boolean;
  isOnline: boolean;
  onSyncNow: () => void;
  onSelectEntry: (barcode: string) => void;
  onClearHistory: () => void;
  onLinkBarcode: (itemCode: string, barcode: string) => Promise<CatalogItem | null>;
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
  } catch {
    return '';
  }
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Not synced yet';
  try {
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function ScanHistoryList({
  entries,
  dbStats,
  isSyncing,
  isOnline,
  onSyncNow,
  onSelectEntry,
  onClearHistory,
  onLinkBarcode,
}: ScanHistoryListProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<CatalogItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [linkingCode, setLinkingCode] = useState<string | null>(null);
  const [newBarcodeInput, setNewBarcodeInput] = useState('');
  const [linkStatusMsg, setLinkStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      return;
    }

    let cancelled = false;
    setIsSearching(true);
    const timer = window.setTimeout(() => {
      void searchLocalItems(trimmed, 15)
        .then((items) => {
          if (!cancelled) {
            setSearchResults(items);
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

  return (
    <div className="space-y-4 pb-4">
      {/* Offline Database & Daily Sync Panel */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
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
                  <span>Online · Syncs items &amp; barcodes once daily after 00:00</span>
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5 text-amber-600" />
                  <span>Offline Mode · Serving stored internal database</span>
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <PWAInstallButton />
            <button
              type="button"
              disabled={isSyncing || !isOnline}
              onClick={onSyncNow}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'Syncing...' : 'Sync Now'}</span>
            </button>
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
                    : 'Pulling live prices & barcodes from Live Server'}
                </span>
                <span className="font-mono font-bold">
                  {progress.processed.toLocaleString()} / {progress.total.toLocaleString()} ({pct}%)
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
            <p className="text-[11px] font-medium text-slate-500">App Uses</p>
            <p className="mt-0.5 font-mono text-base font-bold text-[#C8161D]">
              {dbStats ? dbStats.appUses.toLocaleString() : '—'}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-medium text-slate-500">Stored Items</p>
            <p className="mt-0.5 font-mono text-base font-bold text-slate-900">
              {dbStats ? dbStats.totalItems.toLocaleString() : '—'}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-medium text-slate-500">Barcodes</p>
            <p className="mt-0.5 font-mono text-base font-bold text-slate-900">
              {dbStats ? dbStats.barcodesCount.toLocaleString() : '—'}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-medium text-slate-500">Live Synced</p>
            <p className="mt-0.5 font-mono text-base font-bold text-slate-900">
              {dbStats ? dbStats.liveUpdatedCount.toLocaleString() : '—'}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-medium text-slate-500">New Added</p>
            <p className="mt-0.5 font-mono text-base font-bold text-slate-900">
              {dbStats ? dbStats.customAddedCount.toLocaleString() : '—'}
            </p>
          </div>
        </div>

        <div className="mt-3 space-y-1 border-t border-slate-100 pt-2.5 text-xs text-slate-500">
          <p>
            App usage:{' '}
            <span className="font-mono font-semibold text-slate-800">
              {dbStats ? dbStats.appUses.toLocaleString() : '0'} total uses
            </span>
            {dbStats
              ? ` · ${dbStats.totalLookups.toLocaleString()} lookups · ${dbStats.totalSignIns.toLocaleString()} sign-ins · ${dbStats.localAppUses.toLocaleString()} on this device`
              : ''}
          </p>
          <p>
            Last daily sync:{' '}
            <span className="font-medium text-slate-700">
              {formatDateTime(dbStats?.lastDailySyncAt || null)}
            </span>
            {dbStats?.lastSyncSummary ? ` · ${dbStats.lastSyncSummary}` : ''}
          </p>
        </div>
      </section>

      {/* Database Search & Barcode Linking for Recollection */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900">
            Catalog Lookup &amp; Barcodes
          </h2>
          <p className="text-xs text-slate-500">
            Search offline items by name, item code, or barcode and attach missing barcodes
          </p>
        </div>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setLinkStatusMsg(null);
            }}
            placeholder="Search item name, code, or barcode..."
            className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#C8161D] focus:bg-white focus:outline-none"
          />
        </div>

        {linkStatusMsg && (
          <p className="mt-2 text-xs font-medium text-emerald-700">{linkStatusMsg}</p>
        )}

        {searchQuery.trim() && (
          <div className="mt-3 border-t border-slate-100 pt-2">
            {isSearching ? (
              <p className="py-2 text-xs text-slate-500">Searching local catalog...</p>
            ) : searchResults.length === 0 ? (
              <p className="py-2 text-xs text-slate-500">No matching items in local database.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {searchResults.map((item) => {
                  const barcodes = item.barcodes ?? (item.barcode ? [item.barcode] : []);
                  const isEditingThis = linkingCode === item.itemCode;

                  return (
                    <li key={item.itemCode} className="py-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectEntry(barcodes[0] || item.itemCode)}
                          className="min-w-0 flex-1 text-left hover:opacity-80"
                        >
                          <p className="truncate text-sm font-semibold text-slate-900">
                            {item.itemName || 'Unnamed Item'}
                          </p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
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
                          <span className="font-mono text-sm font-bold text-slate-900">
                            {item.sellingPrice ? `GH₵ ${item.sellingPrice}` : '—'}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setLinkingCode(isEditingThis ? null : item.itemCode);
                              setNewBarcodeInput('');
                              setLinkStatusMsg(null);
                            }}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                          >
                            <Plus className="h-3 w-3" />
                            <span>Barcode</span>
                          </button>
                        </div>
                      </div>

                      {isEditingThis && (
                        <form
                          onSubmit={(e) => void handleSaveBarcodeLink(e, item.itemCode)}
                          className="mt-2 flex items-center gap-2"
                        >
                          <input
                            type="text"
                            value={newBarcodeInput}
                            onChange={(e) => setNewBarcodeInput(e.target.value.toUpperCase())}
                            placeholder="Scan or type barcode..."
                            autoFocus
                            className="h-9 min-w-0 flex-1 rounded-lg border border-slate-300 px-2.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#C8161D] focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="inline-flex h-9 items-center gap-1 rounded-lg bg-[#C8161D] px-3 text-xs font-semibold text-white hover:bg-[#a81218] whitespace-nowrap shrink-0"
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
        )}
      </section>

      {/* Recent Scans */}
      <section id="history" className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">Recent Scans</h2>
            <p className="text-xs text-slate-500">Tap any item to look up price again</p>
          </div>

          {entries.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 whitespace-nowrap shrink-0"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear History</span>
            </button>
          )}
        </div>

        {entries.length === 0 ? (
          <p className="mt-4 border-t border-slate-100 pt-4 text-sm text-slate-500">
            Your scanned barcodes and price checks will appear here for quick reference.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-100 border-t border-slate-100">
            {entries.map((entry) => {
              const title =
                entry.status === 'found' && entry.item?.itemName
                  ? entry.item.itemName
                  : entry.status === 'not_found'
                    ? 'Item not found'
                    : 'Lookup unavailable';

              const priceText =
                entry.status === 'found' && entry.item?.sellingPrice
                  ? `GH₵ ${entry.item.sellingPrice}`
                  : entry.status === 'not_found'
                    ? 'Not found'
                    : 'Unavailable';

              const storedBarcode = entry.item?.barcode;
              const itemCode = entry.item?.itemCode;

              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => onSelectEntry(entry.barcode)}
                    className="flex min-h-[56px] w-full items-center justify-between gap-3 py-3 text-left transition-colors hover:bg-slate-50/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-900">{title}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500">
                        <span className="font-mono">{entry.barcode}</span>
                        {itemCode && itemCode !== entry.barcode && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">Code {itemCode}</span>
                          </>
                        )}
                        {storedBarcode && storedBarcode !== entry.barcode && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[#0B63B8]">BC {storedBarcode}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>
                          {entry.dataSource === 'live'
                            ? entry.syncChange === 'updated'
                              ? 'Live (Updated)'
                              : entry.syncChange === 'added'
                                ? 'Live (Added)'
                                : 'Live'
                            : 'Offline DB'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatTime(entry.scannedAt)}</span>
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <span
                        className={`font-mono text-sm font-bold ${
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
      </section>
    </div>
  );
}
