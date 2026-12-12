import {type FormEvent, useEffect, useState} from 'react';
import {Barcode, Check, Plus, RotateCcw, Search, WifiOff, X} from 'lucide-react';
import {searchLocalItems} from '../db/catalogDb.ts';
import type {CatalogItem, LookupResponse} from '../types/catalog.ts';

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

function formatPriceDisplay(raw: string): string {
  const cleaned = raw.trim();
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

  useEffect(() => {
    if (result?.status !== 'not_found') {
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
  }, [assignQuery, result?.status]);

  let descriptionMeta = isOnline ? 'Live Server · Ready' : 'Offline DB · Ready';
  let descriptionTitle = 'READY FOR SCAN OR LOOKUP';

  if (isLoading) {
    descriptionMeta = isOnline ? 'Querying · Live' : 'Checking · Offline DB';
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
  } else if (result?.status === 'not_found') {
    descriptionMeta = isOnline ? 'Not Found · Live & DB' : 'Not Found · Offline DB';
    descriptionTitle = 'ITEM NOT FOUND IN CATALOG';
  } else if (result?.status === 'upstream_error') {
    descriptionMeta = result.upstreamStatus
      ? `Live Server · HTTP ${result.upstreamStatus}`
      : 'Live Server · Offline';
    descriptionTitle = 'LIVE SERVER UNAVAILABLE';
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
    result?.status === 'not_found'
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
          <span className="shrink-0 text-[10px] leading-tight font-extrabold tracking-wider text-[#0B63B8] uppercase sm:text-[11px]">
            Item Description
          </span>

          <span className="flex min-w-0 items-center justify-end gap-1 text-right text-[11px] font-bold text-[#0B63B8] sm:text-xs">
            {!isOnline && <WifiOff className="h-3 w-3 shrink-0 text-amber-700" aria-hidden="true" />}
            <span className="truncate">{descriptionMeta}</span>
          </span>
        </div>

        <div className="mt-0.5 flex items-end justify-between gap-2 sm:mt-1.5">
          <h2
            className={`line-clamp-2 min-w-0 flex-1 font-display font-extrabold tracking-tight uppercase ${
              isLoading ? 'text-slate-600' : 'text-[#0B1220]'
            }`}
            style={{
              fontSize: `clamp(0.88rem, calc(1rem * ${textScale}), 1.35rem)`,
              lineHeight: 1.15,
            }}
          >
            {descriptionTitle}
          </h2>

          {(result?.status === 'not_found' || result?.status === 'upstream_error') && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#8FCBFF] bg-white px-2.5 text-xs font-bold text-[#0B4A8A] transition-colors hover:bg-sky-50 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Retry</span>
            </button>
          )}
        </div>
      </section>

      {/* 2. ITEM CODE & BARCODE PRODUCT DETAIL CARD (Warm Cream) */}
      <section className="rounded-2xl border border-[#ECD07E] bg-[#FFF7DA] px-3 py-1.5 sm:px-4 sm:py-3">
        <div className="grid grid-cols-2 gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-extrabold tracking-wider text-[#8C4A0B] uppercase sm:text-[11px]">
              Item Code
            </p>
            <p
              className="mt-0.5 truncate font-mono font-bold tracking-wider text-[#7A3B08] sm:mt-1"
              style={{
                fontSize: `clamp(1rem, calc(1.18rem * ${textScale}), 1.6rem)`,
                lineHeight: 1.14,
              }}
            >
              {displayedCode}
            </p>
          </div>

          <div className="min-w-0 border-l border-[#ECD07E]/80 pl-3">
            <div className="flex items-center justify-between gap-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <p className="text-[10px] font-extrabold tracking-wider text-[#8C4A0B] uppercase sm:text-[11px]">
                  Barcode
                </p>
                {item && primaryBarcode && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-emerald-100 px-1 py-0.5 text-[9px] font-bold text-emerald-800 uppercase">
                    <Check className="h-2.5 w-2.5" />
                    <span>Stored</span>
                  </span>
                )}
              </div>
              {item && onLinkBarcode && (
                <button
                  type="button"
                  onClick={() => setShowLinkInput((prev) => !prev)}
                  title={primaryBarcode ? 'Add another barcode' : 'Link barcode to this item'}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-[#ECD07E] bg-white/80 px-1.5 py-0.5 text-[10px] font-bold text-[#8C4A0B] hover:bg-white"
                >
                  <Plus className="h-2.5 w-2.5" />
                  <span>{primaryBarcode ? 'Add' : 'Link'}</span>
                </button>
              )}
            </div>
            <p
              className={`mt-0.5 truncate font-mono font-bold tracking-wider sm:mt-1 ${
                primaryBarcode ? 'text-[#7A3B08]' : 'text-[#8C4A0B]/70'
              }`}
              style={{
                fontSize: `clamp(0.95rem, calc(1.12rem * ${textScale}), 1.5rem)`,
                lineHeight: 1.14,
              }}
              title={allBarcodes.join(', ') || displayedBarcode}
            >
              {displayedBarcode}
            </p>
          </div>
        </div>

        {/* All Stored Barcodes visible inside Product Detail */}
        {item && allBarcodes.length > 1 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-[#ECD07E]/60 pt-1.5">
            <span className="mr-1 text-[10px] font-extrabold tracking-wide text-[#8C4A0B] uppercase">
              Stored Barcodes ({allBarcodes.length}):
            </span>
            {allBarcodes.map((code) => (
              <span
                key={code}
                className="inline-flex items-center gap-1 rounded-md border border-[#ECD07E] bg-white/90 px-1.5 py-0.5 font-mono text-[11px] font-bold text-[#7A3B08]"
              >
                <Barcode className="h-2.5 w-2.5 text-[#8C4A0B]" />
                {code}
              </span>
            ))}
          </div>
        )}

        {recentSavedNotice && (
          <p className="mt-1.5 text-[11px] font-bold text-emerald-800">{recentSavedNotice}</p>
        )}

        {/* 1-tap attach prompt when user just scanned an unknown barcode and then pulled up the matching item */}
        {showPendingAttachPrompt && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-white/90 px-2.5 py-1.5">
            <p className="min-w-0 flex-1 text-[11px] font-semibold text-[#7A3B08]">
              Save last scanned barcode{' '}
              <span className="font-mono font-bold">{cleanPendingBarcode}</span> to this product?
            </p>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={linkBusy}
                onClick={() => void handleAttachPending()}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#8C4A0B] px-2.5 text-[11px] font-bold text-white hover:bg-[#7A3B08] disabled:opacity-60"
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
        {result?.status === 'not_found' && unmatchedScannedCode && onAssignBarcodeToItem && (
          <div className="mt-2 border-t border-[#ECD07E]/70 pt-2">
            <p className="text-[11px] font-bold text-[#7A3B08]">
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
                className="h-8 w-full rounded-lg border border-[#ECD07E] bg-white pr-2.5 pl-8 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#8C4A0B] focus:outline-none"
              />
            </div>

            {assignError && (
              <p className="mt-1 text-[11px] font-semibold text-red-700">{assignError}</p>
            )}

            {assignQuery.trim() && (
              <div className="mt-1.5 space-y-1">
                {assignSearching ? (
                  <p className="text-[11px] text-[#8C4A0B]">Searching catalog...</p>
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
                          <p className="font-mono text-[10px] text-slate-500">
                            Code: {match.itemCode}
                            {match.sellingPrice ? ` · GH₵ ${match.sellingPrice}` : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={assignBusyCode !== null}
                          onClick={() => void handleAssignToTarget(match.itemCode)}
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-[#8C4A0B] px-2 text-[11px] font-bold text-white hover:bg-[#7A3B08] disabled:opacity-60"
                        >
                          <Check className="h-3 w-3" />
                          <span>{assignBusyCode === match.itemCode ? 'Saving...' : 'Store'}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#ECD07E] bg-white px-2.5 py-1.5">
                    <span className="truncate text-[11px] text-slate-600">
                      Link directly to item code{' '}
                      <span className="font-mono font-bold text-slate-900">
                        {assignQuery.trim().toUpperCase()}
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={assignBusyCode !== null}
                      onClick={() => void handleAssignToTarget(assignQuery)}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-[#8C4A0B] px-2 text-[11px] font-bold text-white hover:bg-[#7A3B08] disabled:opacity-60"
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
              className="h-8 min-w-[140px] flex-1 rounded-lg border border-[#ECD07E] bg-white px-2.5 font-mono text-xs font-semibold text-slate-900 focus:border-[#8C4A0B] focus:outline-none"
            />
            <button
              type="submit"
              disabled={linkBusy}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#8C4A0B] px-2.5 text-[11px] font-bold text-white hover:bg-[#7A3B08] disabled:opacity-60"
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
              <p className="w-full text-[11px] font-semibold text-red-700">{linkError}</p>
            )}
          </form>
        )}
      </section>

      {/* 3. 2x2 METRICS GRID: Price, Promo Price, Shop Stock Qty, Warehouse Stock Qty */}
      <div className="grid grid-cols-2 gap-1.5 sm:gap-3">
        {/* Price */}
        <section className="flex min-h-[54px] flex-col justify-between rounded-2xl border border-[#CBD5FF] bg-[#F7F8FF] px-2.5 py-1.5 sm:min-h-[100px] sm:p-4">
          <p className="truncate text-[11px] font-bold text-[#2E5BFF] sm:text-xs">Price</p>
          <p
            className="truncate font-mono font-bold tracking-tight text-[#0B1220]"
            style={{
              fontSize: `clamp(1rem, calc(1.22rem * ${textScale}), 1.7rem)`,
              lineHeight: 1.12,
            }}
          >
            {displayedPrice}
          </p>
        </section>

        {/* Promo Price */}
        <section className="flex min-h-[54px] flex-col justify-between rounded-2xl border border-[#A2E3BB] bg-[#EEFAF2] px-2.5 py-1.5 sm:min-h-[100px] sm:p-4">
          <p className="truncate text-[11px] font-bold text-[#0F8A4B] sm:text-xs">Promo Price</p>
          <p
            className="truncate font-mono font-bold tracking-tight text-[#0A8748]"
            style={{
              fontSize: `clamp(1rem, calc(1.22rem * ${textScale}), 1.7rem)`,
              lineHeight: 1.12,
            }}
          >
            {displayedPromo}
          </p>
        </section>

        {/* Shop Stock Qty */}
        <section className="flex min-h-[54px] flex-col justify-between rounded-2xl border border-[#CBD5FF] bg-[#F7F8FF] px-2.5 py-1.5 sm:min-h-[100px] sm:p-4">
          <p className="truncate text-[11px] font-bold text-[#2E5BFF] sm:text-xs">
            Shop Stock Qty
          </p>

          <p
            className="truncate font-mono font-bold tracking-tight text-[#0B1220]"
            style={{
              fontSize: `clamp(1rem, calc(1.22rem * ${textScale}), 1.7rem)`,
              lineHeight: 1.12,
            }}
          >
            {displayedShopMetric}
          </p>
        </section>

        {/* Warehouse Stock Qty */}
        <section className="flex min-h-[54px] flex-col justify-between rounded-2xl border border-[#F0D68A] bg-[#FFFBEA] px-2.5 py-1.5 sm:min-h-[100px] sm:p-4">
          <p className="truncate text-[11px] font-bold text-[#9A530B] sm:text-xs">
            Warehouse Stock Qty
          </p>
          <p
            className="truncate font-mono font-bold tracking-tight text-[#0B1220]"
            style={{
              fontSize: `clamp(1rem, calc(1.22rem * ${textScale}), 1.7rem)`,
              lineHeight: 1.12,
            }}
          >
            {displayedWarehouse}
          </p>
        </section>
      </div>

      {/* 4. ADDITIONAL ITEM DETAILS (Dept, Type, Pack Size, GRN Date, Pending PO, Sales) */}
      <section className="rounded-2xl border border-slate-200 bg-white px-3 py-2 sm:px-4 sm:py-2.5">
        <div className="grid grid-cols-3 gap-x-3 gap-y-1.5 text-[11px] sm:grid-cols-5">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold text-slate-400 uppercase">Type</p>
            <p className="truncate font-mono font-bold text-slate-800">{item?.type || '—'}</p>
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold text-slate-400 uppercase">Pack Size</p>
            <p className="truncate font-mono font-bold text-slate-800">{item?.packSize || '—'}</p>
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold text-slate-400 uppercase">GRN Date</p>
            <p className="truncate font-mono font-bold text-slate-800">{item?.grnDate || '—'}</p>
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold text-slate-400 uppercase">Pending PO</p>
            <p className="truncate font-mono font-bold text-slate-800">
              {item ? item.penPo || '0' : '—'}
            </p>
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold text-slate-400 uppercase">Sales</p>
            <p className="truncate font-mono font-bold text-slate-800">
              {item ? item.sales || '0' : '—'}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
