import {type FormEvent, useEffect, useState} from 'react';
import {AlertTriangle, Barcode, Check, Plus, RotateCcw, Search, WifiOff, X} from 'lucide-react';
import {
  getDemaadiItemAreaInfo,
  loadDemaadiItemAreaIndex,
} from '../constants/csvDepartments.ts';
import {searchLocalItems} from '../db/catalogDb.ts';
import type {CatalogItem, LookupResponse} from '../types/catalog.ts';
import {
  getReductionResumeInfo,
  isReducedToClearItem,
} from '../utils/pricePromoMonitor.ts';
import {scaledClampStyle} from '../utils/textScale.ts';

interface PriceDisplayCardProps {
  barcode: string;
  isLoading: boolean;
  isOnline: boolean;
  result: LookupResponse | null;
  textScale: number;
  pendingScannedBarcode?: string | null;
  onRetry: () => void;
  onLinkBarcode?: (itemCode: string, newBarcode: string) => Promise<CatalogItem | null>;
  onAssignBarcodeToItem?: (
    itemCode: string,
    scannedBarcode: string,
  ) => Promise<CatalogItem | null>;
  onDismissPendingBarcode?: () => void;
}

function formatPriceDisplay(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) {
    return '—';
  }
  const cleaned = String(raw).trim();
  if (!cleaned) {
    return '—';
  }
  const numeric = Number(cleaned.replace(/,/g, ''));
  if (!Number.isNaN(numeric) && Number.isFinite(numeric)) {
    return `GH₵ ${numeric.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  return cleaned;
}

function hasValidPromo(promo: string, selling: string): boolean {
  const p = promo.trim();
  if (!p || p === '0' || p === '0.0' || p === '0.00' || p === '-') {
    return false;
  }
  return p !== selling.trim();
}

export function PriceDisplayCard({
  barcode,
  isLoading,
  isOnline,
  result,
  textScale,
  pendingScannedBarcode,
  onRetry,
  onLinkBarcode,
  onAssignBarcodeToItem,
  onDismissPendingBarcode,
}: PriceDisplayCardProps) {
  const item = result?.status === 'found' ? result.item : undefined;
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [linkCodeInput, setLinkCodeInput] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [recentSavedNotice, setRecentSavedNotice] = useState<string | null>(null);

  const [assignQuery, setAssignQuery] = useState('');
  const [assignMatches, setAssignMatches] = useState<CatalogItem[]>([]);
  const [assignSearching, setAssignSearching] = useState(false);
  const [assignBusyCode, setAssignBusyCode] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [areaIndexVersion, setAreaIndexVersion] = useState(0);

  useEffect(() => {
    let active = true;
    void loadDemaadiItemAreaIndex().then((loaded) => {
      if (loaded && active) {
        setAreaIndexVersion((v) => v + 1);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const itemAreaInfo = item
    ? (() => {
        void areaIndexVersion;
        return getDemaadiItemAreaInfo(item.itemCode, item.department);
      })()
    : null;
  const displayedDepartment = itemAreaInfo?.department || item?.department || '—';
  const displayedDepartmentArea =
    itemAreaInfo?.departmentArea ||
    (item?.department && item.department.trim().toLowerCase() !== displayedDepartment.toLowerCase()
      ? item.department.trim()
      : '—');

  useEffect(() => {
    setShowLinkInput(false);
    setLinkCodeInput('');
    setLinkError(null);
    setRecentSavedNotice(null);
    setAssignQuery('');
    setAssignMatches([]);
    setAssignError(null);
    setAssignBusyCode(null);
  }, [item?.itemCode, result?.queryCode, result?.status]);

  const isSessionVerifyError =
    result?.status === 'upstream_error' &&
    (result.upstreamStatus === 401 || result.upstreamStatus === 403);
  const canAssignBarcode =
    (result?.status === 'not_found' ||
      (result?.status === 'upstream_error' && !isSessionVerifyError)) &&
    Boolean(onAssignBarcodeToItem);

  useEffect(() => {
    if (!canAssignBarcode) {
      return;
    }
    const clean = assignQuery.trim();
    if (!clean) {
      setAssignMatches([]);
      setAssignSearching(false);
      return;
    }
    let active = true;
    setAssignSearching(true);
    const timer = window.setTimeout(() => {
      void searchLocalItems(clean, 6)
        .then((matches) => {
          if (active) {
            setAssignMatches(matches);
          }
        })
        .catch(() => {
          if (active) {
            setAssignMatches([]);
          }
        })
        .finally(() => {
          if (active) {
            setAssignSearching(false);
          }
        });
    }, 150);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [assignQuery, canAssignBarcode]);

  let descriptionMeta = isOnline ? 'Live Server · Ready' : 'Local DB · Ready';
  let descriptionTitle = 'READY FOR SCAN OR LOOKUP';
  let statusHelperNote = '';

  if (isLoading) {
    descriptionMeta = isOnline ? 'Querying · Live / Local DB' : 'Checking · Local DB';
    descriptionTitle = `LOOKING UP ${barcode || 'ITEM'}...`;
  } else if (result?.status === 'found' && item) {
    const liveSuffix =
      result.syncChange === 'added'
        ? 'Live · Added'
        : result.syncChange === 'updated'
          ? 'Live · Updated'
          : 'Live';
    const sourceLabel =
      result.dataSource === 'live' ? liveSuffix : isOnline ? 'Local DB' : 'Offline DB';
    const metaParts = [item.department, item.packSize, sourceLabel].filter(Boolean);
    descriptionMeta = metaParts.join(' · ');
    descriptionTitle = item.itemName || 'UNNAMED CATALOG ITEM';
    if (
      result.dataSource !== 'live' &&
      result.message &&
      /unavailable|unreachable|timed out/i.test(result.message)
    ) {
      statusHelperNote = result.message;
    }
  } else if (result?.status === 'not_found') {
    descriptionMeta = isOnline ? 'Not Found · Live & Local DB' : 'Not Found · Local DB';
    descriptionTitle = 'ITEM NOT FOUND IN CATALOG';
  } else if (result?.status === 'upstream_error') {
    if (isSessionVerifyError) {
      descriptionMeta = `Session · HTTP ${result.upstreamStatus}`;
      descriptionTitle = 'SESSION VERIFICATION REQUIRED';
      statusHelperNote = result.message || 'Please refresh or sign in again to check live prices.';
    } else {
      descriptionMeta = isOnline
        ? result.upstreamStatus
          ? `Local DB Checked · HTTP ${result.upstreamStatus}`
          : 'Live Unavailable · Local DB'
        : 'Offline DB · Checked';
      descriptionTitle = 'NOT FOUND IN LOCAL DB';
      statusHelperNote =
        result.message ||
        'Live catalog is temporarily unavailable. Local database was checked — search below to link this barcode or retry.';
    }
  }

  const displayedCode = item?.itemCode || result?.queryCode || barcode || '—';
  const displayedPrice = item ? formatPriceDisplay(item.sellingPrice) : '—';
  const displayedPromo = item
    ? hasValidPromo(item.promoPrice, item.sellingPrice)
      ? formatPriceDisplay(item.promoPrice)
      : 'None'
    : '—';

  const displayedShopMetric = item ? item.shop || '0' : '—';
  const displayedWarehouse = item ? item.wh || '0' : '—';
  const showReducedToClearAlert = Boolean(
    item &&
      isReducedToClearItem({
        itemName: item.itemName,
        department: item.department,
        type: item.type,
        category: item.category,
        sellingPrice: item.sellingPrice,
        promoPrice: item.promoPrice,
      }),
  );
  const reductionResumeInfo = showReducedToClearAlert && item
    ? getReductionResumeInfo({
        promoEndDate: item.promoEndDate,
        normalPrice: item.sellingPrice,
      })
    : null;

  const allBarcodes: string[] = [];
  if (item) {
    const pushBc = (raw?: string) => {
      const clean = (raw || '').trim().toUpperCase();
      if (clean && clean !== item.itemCode.trim().toUpperCase() && !allBarcodes.includes(clean)) {
        allBarcodes.push(clean);
      }
    };
    pushBc(item.barcode);
    if (Array.isArray(item.barcodes)) {
      for (const b of item.barcodes) pushBc(b);
    }
    if (result?.queryCode) {
      pushBc(result.queryCode);
    }
  }

  const primaryBarcode = allBarcodes[0] || '';
  const displayedBarcode = primaryBarcode || (item ? 'Not linked' : '—');

  const cleanPendingBarcode = pendingScannedBarcode?.trim().toUpperCase() || '';
  const showPendingAttachPrompt =
    Boolean(item && onLinkBarcode && cleanPendingBarcode) &&
    cleanPendingBarcode !== item?.itemCode.trim().toUpperCase() &&
    !allBarcodes.includes(cleanPendingBarcode);

  const unmatchedScannedCode =
    result?.status === 'not_found' ||
    (result?.status === 'upstream_error' && !isSessionVerifyError)
      ? (result.queryCode || barcode || '').trim().toUpperCase()
      : '';

  const handleLinkSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!item || !onLinkBarcode) return;
    const cleaned = linkCodeInput.trim().toUpperCase();
    if (!cleaned) return;
    setLinkError(null);
    setLinkBusy(true);
    try {
      const updated = await onLinkBarcode(item.itemCode, cleaned);
      if (updated) {
        setShowLinkInput(false);
        setLinkCodeInput('');
        setRecentSavedNotice(`Saved ${cleaned} to ${item.itemCode}`);
      } else {
        setLinkError('Enter a barcode different from the item code.');
      }
    } finally {
      setLinkBusy(false);
    }
  };

  const handleAttachPending = async () => {
    if (!item || !onLinkBarcode || !cleanPendingBarcode) return;
    setLinkError(null);
    setLinkBusy(true);
    try {
      const updated = await onLinkBarcode(item.itemCode, cleanPendingBarcode);
      if (updated) {
        setRecentSavedNotice(`Saved scanned barcode ${cleanPendingBarcode}`);
      } else {
        setLinkError('Could not attach this barcode to the item.');
      }
    } finally {
      setLinkBusy(false);
    }
  };

  const handleAssignToTarget = async (targetItemCode: string) => {
    if (!onAssignBarcodeToItem || !unmatchedScannedCode) return;
    const cleanTarget = targetItemCode.trim().toUpperCase();
    if (!cleanTarget) return;
    setAssignError(null);
    setAssignBusyCode(cleanTarget);
    try {
      const saved = await onAssignBarcodeToItem(cleanTarget, unmatchedScannedCode);
      if (!saved) {
        setAssignError(
          `Could not find item ${cleanTarget} or barcode matches the item code.`,
        );
      }
    } finally {
      setAssignBusyCode(null);
    }
  };

  return (
    <div aria-live="polite" className="flex shrink-0 flex-col gap-1.5 sm:gap-3">
      {/* 1. ITEM DESCRIPTION CARD (Sky Blue) */}
      <section className="rounded-2xl border border-[#8FCBFF] bg-[#EAF5FF] px-3 py-1.5 sm:px-4 sm:py-3.5">
        <div className="flex items-start justify-between gap-2">
          <span
            style={scaledClampStyle(0.78 * 0.75, 2.4 * 0.75, 1.2 * 0.75, textScale, 1.2)}
            className="shrink-0 font-extrabold tracking-wider text-[#0B63B8] uppercase"
          >
            Item Description
          </span>

          <span
            style={scaledClampStyle(0.82, 2.5, 1.25, textScale, 1.2)}
            className="flex min-w-0 items-center justify-end gap-1 text-right font-bold text-[#0B63B8]"
          >
            {!isOnline && <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />}
            <span className="truncate">{descriptionMeta}</span>
          </span>
        </div>

        <div className="mt-0.5 flex items-end justify-between gap-2 sm:mt-1.5">
          <div className="min-w-0 flex-1">
            <h2
              className={`font-display font-extrabold tracking-tight uppercase ${
                textScale > 1.25 ? 'break-words' : 'line-clamp-2'
              } ${isLoading ? 'text-slate-600' : 'text-[#0B1220]'}`}
              style={scaledClampStyle(1.3 * 1.25, 4.3 * 1.25, 2 * 1.25, textScale, 1.15)}
            >
              {descriptionTitle}
            </h2>
            {statusHelperNote && (
              <p className="mt-0.5 text-xs font-medium text-[#0B4A8A]/90">
                {statusHelperNote}
              </p>
            )}
          </div>

          {(result?.status === 'not_found' || result?.status === 'upstream_error') && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-[#8FCBFF] bg-white px-2.5 py-1 text-xs font-bold text-[#0B4A8A] transition-colors hover:bg-sky-50 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Retry</span>
            </button>
          )}
        </div>
      </section>

      {/* 2. ITEM CODE & BARCODE PRODUCT DETAIL CARD (Warm Cream) */}
      <section className="rounded-2xl border border-[#ECD07E] bg-[#FFF7DA] px-3 py-1.5 sm:px-4 sm:py-3">
        <div className="grid grid-cols-2 gap-3">
          <div className="flex min-w-0 flex-col">
            <p
              style={scaledClampStyle(0.78 * 0.75, 2.4 * 0.75, 1.2 * 0.75, textScale, 1.2)}
              className="font-extrabold tracking-wider text-[#8C4A0B] uppercase"
            >
              Item Code
            </p>
            <div className="flex flex-1 items-center justify-center py-0.5 sm:py-1">
              <p
                className={`price-card-emphasis-value w-full text-center font-mono font-extrabold tracking-tight text-[#7A3B08] tabular-nums ${
                  textScale > 1.25 ? 'break-all' : 'truncate'
                }`}
              >
                {displayedCode}
              </p>
            </div>
          </div>

          <div className="min-w-0 border-l border-[#ECD07E]/80 pl-3">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                <p
                  style={scaledClampStyle(0.78 * 0.75, 2.4 * 0.75, 1.2 * 0.75, textScale, 1.2)}
                  className="font-extrabold tracking-wider text-[#8C4A0B] uppercase"
                >
                  Barcode
                </p>
                {item && primaryBarcode && (
                  <span
                    style={scaledClampStyle(0.68, 2, 1.05, textScale, 1.1)}
                    className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-100 px-1 py-0.5 font-bold whitespace-nowrap text-emerald-800 uppercase"
                  >
                    <Check className="h-3 w-3 shrink-0" />
                    <span>Stored</span>
                  </span>
                )}
              </div>
              {item && onLinkBarcode && (
                <button
                  type="button"
                  onClick={() => setShowLinkInput((prev) => !prev)}
                  title={primaryBarcode ? 'Add another barcode' : 'Link barcode to this item'}
                  style={scaledClampStyle(0.72, 2.2, 1.1, textScale, 1.1)}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-[#ECD07E] bg-white/80 px-1.5 py-0.5 font-bold text-[#8C4A0B] hover:bg-white"
                >
                  <Plus className="h-3 w-3" />
                  <span>{primaryBarcode ? 'Add' : 'Link'}</span>
                </button>
              )}
            </div>
            <p
              className={`mt-0.5 font-mono font-bold tracking-wider sm:mt-1 ${
                textScale > 1.25 ? 'break-all' : 'truncate'
              } ${primaryBarcode ? 'text-[#7A3B08]' : 'text-[#8C4A0B]/70'}`}
              style={scaledClampStyle(1.22 * 1.25, 3.9 * 1.25, 2.12 * 1.25, textScale, 1.14)}
              title={allBarcodes.join(', ') || displayedBarcode}
            >
              {displayedBarcode}
            </p>
          </div>
        </div>

        {/* All Stored Barcodes visible inside Product Detail */}
        {item && allBarcodes.length > 1 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-[#ECD07E]/60 pt-1.5">
            <span
              style={scaledClampStyle(0.76, 2.3, 1.15, textScale, 1.2)}
              className="mr-1 font-extrabold tracking-wide text-[#8C4A0B] uppercase"
            >
              Stored Barcodes ({allBarcodes.length}):
            </span>
            {allBarcodes.map((code) => (
              <span
                key={code}
                style={scaledClampStyle(0.84, 2.5, 1.25, textScale, 1.2)}
                className="inline-flex items-center gap-1 rounded-md border border-[#ECD07E] bg-white/90 px-1.5 py-0.5 font-mono font-bold text-[#7A3B08]"
              >
                <Barcode className="h-3 w-3 text-[#8C4A0B]" />
                {code}
              </span>
            ))}
          </div>
        )}

        {recentSavedNotice && (
          <p className="mt-1.5 text-xs font-bold text-emerald-800">{recentSavedNotice}</p>
        )}

        {/* 1-tap attach prompt when user just scanned an unknown barcode and then pulled up the matching item */}
        {showPendingAttachPrompt && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-white/90 px-2.5 py-1.5">
            <p className="min-w-0 flex-1 text-xs font-semibold text-[#7A3B08]">
              Save last scanned barcode{' '}
              <span className="font-mono font-bold">{cleanPendingBarcode}</span> to this product?
            </p>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={linkBusy}
                onClick={() => void handleAttachPending()}
                className="inline-flex min-h-7 items-center gap-1 rounded-lg bg-[#8C4A0B] px-2.5 py-1 text-xs font-bold text-white hover:bg-[#7A3B08] disabled:opacity-60"
              >
                <Check className="h-3 w-3" />
                <span>Store</span>
              </button>
              {onDismissPendingBarcode && (
                <button
                  type="button"
                  onClick={onDismissPendingBarcode}
                  aria-label="Dismiss scanned barcode"
                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#ECD07E] bg-white text-[#8C4A0B] hover:bg-amber-50"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Inline assign flow when scanned barcode is not yet linked to any item */}
        {canAssignBarcode && unmatchedScannedCode && (
          <div className="mt-2 border-t border-[#ECD07E]/70 pt-2">
            <p className="text-xs font-bold text-[#7A3B08]">
              Link &amp; store barcode <span className="font-mono">{unmatchedScannedCode}</span>{' '}
              under its product for future scans:
            </p>
            <div className="relative mt-1.5">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#8C4A0B]/70" />
              <input
                type="search"
                value={assignQuery}
                onChange={(e) => {
                  setAssignQuery(e.target.value);
                  setAssignError(null);
                }}
                placeholder="Search item name or type item code..."
                className="min-h-8 w-full rounded-lg border border-[#ECD07E] bg-white py-1 pr-2.5 pl-8 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#8C4A0B] focus:outline-none"
              />
            </div>

            {assignError && (
              <p className="mt-1 text-xs font-semibold text-red-700">{assignError}</p>
            )}

            {assignQuery.trim() && (
              <div className="mt-1.5 space-y-1">
                {assignSearching ? (
                  <p className="text-xs text-[#8C4A0B]">Searching catalog...</p>
                ) : assignMatches.length > 0 ? (
                  <ul className="max-h-36 divide-y divide-[#ECD07E]/50 overflow-y-auto rounded-lg border border-[#ECD07E] bg-white">
                    {assignMatches.map((match) => (
                      <li
                        key={match.itemCode}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-bold text-slate-900">
                            {match.itemName || match.itemCode}
                          </p>
                          <p className="font-mono text-xs text-slate-500">
                            Code: {match.itemCode}
                            {match.sellingPrice ? ` · GH₵ ${match.sellingPrice}` : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={assignBusyCode !== null}
                          onClick={() => void handleAssignToTarget(match.itemCode)}
                          className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-md bg-[#8C4A0B] px-2 py-1 text-xs font-bold text-white hover:bg-[#7A3B08] disabled:opacity-60"
                        >
                          <Check className="h-3 w-3" />
                          <span>{assignBusyCode === match.itemCode ? 'Saving...' : 'Store'}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#ECD07E] bg-white px-2.5 py-1.5">
                    <span className="truncate text-xs text-slate-600">
                      Link directly to item code{' '}
                      <span className="font-mono font-bold text-slate-900">
                        {assignQuery.trim().toUpperCase()}
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={assignBusyCode !== null}
                      onClick={() => void handleAssignToTarget(assignQuery)}
                      className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-md bg-[#8C4A0B] px-2 py-1 text-xs font-bold text-white hover:bg-[#7A3B08] disabled:opacity-60"
                    >
                      <Check className="h-3 w-3" />
                      <span>
                        {assignBusyCode === assignQuery.trim().toUpperCase() ? 'Saving...' : 'Store'}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {item && showLinkInput && onLinkBarcode && (
          <form
            onSubmit={handleLinkSubmit}
            className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#ECD07E]/70 pt-2"
          >
            <Barcode className="h-3.5 w-3.5 shrink-0 text-[#8C4A0B]" />
            <input
              type="text"
              value={linkCodeInput}
              onChange={(e) => setLinkCodeInput(e.target.value)}
              placeholder={`Scan or enter barcode for ${item.itemCode}`}
              autoFocus
              className="min-h-8 min-w-[140px] flex-1 rounded-lg border border-[#ECD07E] bg-white px-2.5 py-1 font-mono text-xs font-semibold text-slate-900 focus:border-[#8C4A0B] focus:outline-none"
            />
            <button
              type="submit"
              disabled={linkBusy}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-[#8C4A0B] px-2.5 py-1 text-xs font-bold text-white hover:bg-[#7A3B08] disabled:opacity-60"
            >
              <Check className="h-3 w-3" />
              <span>Save</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowLinkInput(false);
                setLinkError(null);
              }}
              aria-label="Cancel barcode link"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#ECD07E] bg-white text-[#8C4A0B] hover:bg-amber-50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
            {linkError && (
              <p className="w-full text-xs font-semibold text-red-700">{linkError}</p>
            )}
          </form>
        )}
      </section>

      {showReducedToClearAlert && reductionResumeInfo && (
        <section
          role="alert"
          className={`flex items-start gap-2 rounded-2xl border px-3 py-2 text-xs font-bold sm:px-4 ${
            reductionResumeInfo.isEndingSoon
              ? 'border-[#C8161D]/40 bg-[#FFF1F2] text-[#9F1239]'
              : 'border-amber-300 bg-amber-50 text-amber-950'
          }`}
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0">
            <p className="font-extrabold">Reduced to Clear</p>
            <p className="font-semibold opacity-95">{reductionResumeInfo.message}</p>
          </div>
        </section>
      )}

      {/* 3. 2x2 METRICS GRID: Price, Promo Price, Shop Stock Qty, Warehouse Stock Qty */}
      <div className="grid grid-cols-2 gap-1.5 sm:gap-3">
        {/* Price */}
        <section className="flex min-h-[60px] flex-col justify-between rounded-2xl border border-[#CBD5FF] bg-[#F7F8FF] px-2 py-1.5 sm:min-h-[110px] sm:p-4">
          <p
            style={scaledClampStyle(0.84 * 0.75, 2.6 * 0.75, 1.3 * 0.75, textScale, 1.2)}
            className="truncate font-bold text-[#2E5BFF]"
          >
            Price
          </p>
          <div className="flex flex-1 items-center justify-center py-0.5">
            <p
              className={`price-card-emphasis-value w-full text-center font-mono font-extrabold tracking-tight text-[#0B1220] tabular-nums ${
                textScale > 1.25 ? 'break-all' : 'truncate'
              }`}
            >
              {displayedPrice}
            </p>
          </div>
        </section>

        {/* Promo Price */}
        <section className="flex min-h-[60px] flex-col justify-between rounded-2xl border border-[#A2E3BB] bg-[#EEFAF2] px-2 py-1.5 sm:min-h-[110px] sm:p-4">
          <p
            style={scaledClampStyle(0.84 * 0.75, 2.6 * 0.75, 1.3 * 0.75, textScale, 1.2)}
            className="truncate font-bold text-[#0F8A4B]"
          >
            Promo Price
          </p>
          <div className="flex flex-1 items-center justify-center py-0.5">
            <p
              className={`price-card-emphasis-value w-full text-center font-mono font-extrabold tracking-tight text-[#0A8748] tabular-nums ${
                textScale > 1.25 ? 'break-all' : 'truncate'
              }`}
            >
              {displayedPromo}
            </p>
          </div>
        </section>

        {/* Shop Stock Qty */}
        <section className="flex min-h-[56px] flex-col justify-between rounded-2xl border border-[#CBD5FF] bg-[#F7F8FF] px-2.5 py-1.5 sm:min-h-[110px] sm:p-4">
          <p
            style={scaledClampStyle(0.84 * 0.75, 2.6 * 0.75, 1.3 * 0.75, textScale, 1.2)}
            className="truncate font-bold text-[#2E5BFF]"
          >
            Shop Stock Qty
          </p>

          <p
            className={`font-mono font-bold tracking-tight text-[#0B1220] ${
              textScale > 1.25 ? 'break-all' : 'truncate'
            }`}
            style={scaledClampStyle(1.4 * 1.25, 4.7 * 1.25, 2.36 * 1.25, textScale, 1.12)}
          >
            {displayedShopMetric}
          </p>
        </section>

        {/* Warehouse Stock Qty */}
        <section className="flex min-h-[56px] flex-col justify-between rounded-2xl border border-[#F0D68A] bg-[#FFFBEA] px-2.5 py-1.5 sm:min-h-[110px] sm:p-4">
          <p
            style={scaledClampStyle(0.84 * 0.75, 2.6 * 0.75, 1.3 * 0.75, textScale, 1.2)}
            className="truncate font-bold text-[#9A530B]"
          >
            Warehouse Stock Qty
          </p>
          <p
            className={`font-mono font-bold tracking-tight text-[#0B1220] ${
              textScale > 1.25 ? 'break-all' : 'truncate'
            }`}
            style={scaledClampStyle(1.4 * 1.25, 4.7 * 1.25, 2.36 * 1.25, textScale, 1.12)}
          >
            {displayedWarehouse}
          </p>
        </section>
      </div>

      {/* 5 & 6. ADDITIONAL ITEM DETAILS: (5) Type, Pack Size & GRN Date, (6) Pending PO & Sales */}
      <section className="rounded-2xl border border-slate-200 bg-white px-3 py-2 sm:px-4 sm:py-3">
        <div className="grid grid-cols-3 gap-x-3 gap-y-1">
          <div className="min-w-0">
            <p
              style={scaledClampStyle(0.75, 2.3, 1.15, textScale, 1.15)}
              className="font-semibold text-slate-400 uppercase"
            >
              Type
            </p>
            <p
              style={scaledClampStyle(0.95, 2.9, 1.35, textScale, 1.2)}
              className="truncate font-mono font-bold text-slate-800"
            >
              {item?.type || '—'}
            </p>
          </div>
          <div className="min-w-0">
            <p
              style={scaledClampStyle(0.75, 2.3, 1.15, textScale, 1.15)}
              className="font-semibold text-slate-400 uppercase"
            >
              Pack Size
            </p>
            <p
              style={scaledClampStyle(0.95, 2.9, 1.35, textScale, 1.2)}
              className="truncate font-mono font-bold text-slate-800"
            >
              {item?.packSize || '—'}
            </p>
          </div>
          <div className="min-w-0">
            <p
              style={scaledClampStyle(0.75, 2.3, 1.15, textScale, 1.15)}
              className="font-semibold text-slate-400 uppercase"
            >
              GRN Date
            </p>
            <p
              style={scaledClampStyle(0.95, 2.9, 1.35, textScale, 1.2)}
              className="truncate font-mono font-bold text-slate-800"
            >
              {item?.grnDate || '—'}
            </p>
          </div>
        </div>

        <div className="mt-1.5 grid grid-cols-2 gap-x-3 border-t border-slate-100 pt-1.5 sm:mt-2 sm:pt-2">
          <div className="min-w-0">
            <p
              style={scaledClampStyle(0.75, 2.3, 1.15, textScale, 1.15)}
              className="font-semibold text-slate-400 uppercase"
            >
              Pending PO
            </p>
            <p
              style={scaledClampStyle(0.95, 2.9, 1.35, textScale, 1.2)}
              className="truncate font-mono font-bold text-slate-800"
            >
              {item ? item.penPo || '0' : '—'}
            </p>
          </div>
          <div className="min-w-0">
            <p
              style={scaledClampStyle(0.75, 2.3, 1.15, textScale, 1.15)}
              className="font-semibold text-slate-400 uppercase"
            >
              Sales
            </p>
            <p
              style={scaledClampStyle(0.95, 2.9, 1.35, textScale, 1.2)}
              className="truncate font-mono font-bold text-slate-800"
            >
              {item ? item.sales || '0' : '—'}
            </p>
          </div>
        </div>

        <div className="mt-1.5 grid grid-cols-1 gap-x-3 gap-y-1 border-t border-slate-100 pt-1.5 sm:mt-2 sm:grid-cols-2 sm:pt-2">
          <div className="min-w-0">
            <p
              style={scaledClampStyle(0.75, 2.3, 1.15, textScale, 1.15)}
              className="font-semibold text-slate-400 uppercase"
            >
              Department
            </p>
            <p
              style={scaledClampStyle(0.9, 2.7, 1.25, textScale, 1.2)}
              className="truncate font-bold text-slate-800"
              title={displayedDepartment}
            >
              {item ? displayedDepartment : '—'}
            </p>
          </div>
          <div className="min-w-0">
            <p
              style={scaledClampStyle(0.75, 2.3, 1.15, textScale, 1.15)}
              className="font-semibold text-slate-400 uppercase"
            >
              Department Area
            </p>
            <p
              style={scaledClampStyle(0.9, 2.7, 1.25, textScale, 1.2)}
              className="truncate font-bold text-slate-800"
              title={displayedDepartmentArea}
            >
              {item ? displayedDepartmentArea : '—'}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
