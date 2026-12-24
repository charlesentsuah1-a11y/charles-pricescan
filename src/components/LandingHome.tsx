import {useEffect, useRef, useState} from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  FileSpreadsheet,
  PackagePlus,
  Palette,
  ScanBarcode,
} from 'lucide-react';
import type {AuthUser} from '../types/catalog.ts';
import {APP_THEMES, type AppThemeId, getAppTheme} from '../utils/appTheme.ts';
import {scaledClampStyle} from '../utils/textScale.ts';
import {ConnectionLostBadge} from './ConnectionLostBadge.tsx';
import type {ConnectionIssue} from '../hooks/useOnlineStatus.ts';

interface LandingHomeProps {
  user: AuthUser;
  isOnline: boolean;
  connectionIssue?: ConnectionIssue;
  textScale?: number;
  themeId?: AppThemeId;
  onThemeChange?: (next: AppThemeId) => void;
  receiptsCount: number;
  expiryRegisterCount?: number;
  expiringSoonCount: number;
  expiring7DaysCount: number;
  expiring14DaysCount: number;
  onOpenStockDetails: () => void;
  onOpenReceiving: () => void;
  onOpenReports: () => void;
  onOpenExpiryAlert: (preset: '7days' | '14days') => void;
  onOpenUserGuide: () => void;
}

export function LandingHome({
  user,
  isOnline,
  connectionIssue,
  textScale = 1,
  themeId = 'blue',
  onThemeChange,
  receiptsCount,
  expiryRegisterCount = 0,
  expiringSoonCount,
  expiring7DaysCount,
  expiring14DaysCount,
  onOpenStockDetails,
  onOpenReceiving,
  onOpenReports,
  onOpenExpiryAlert,
  onOpenUserGuide,
}: LandingHomeProps) {
  const [showThemePicker, setShowThemePicker] = useState(false);
  const pickerWrapRef = useRef<HTMLDivElement | null>(null);
  const firstName = (user.fullName || user.username || 'Staff').trim().split(/\s+/)[0];
  const hasUrgent7 = expiring7DaysCount > 0;
  const hasUrgent14 = expiring14DaysCount > 0;
  const isEnlarged = textScale > 1.15;
  const activeTheme = getAppTheme(themeId);

  useEffect(() => {
    if (!showThemePicker) return;
    const onPointerDown = (e: MouseEvent) => {
      if (pickerWrapRef.current && !pickerWrapRef.current.contains(e.target as Node)) {
        setShowThemePicker(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowThemePicker(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showThemePicker]);

  return (
    <div
      className={`flex w-full flex-1 flex-col bg-[var(--theme-workspace)] ${
        isEnlarged ? 'min-h-full overflow-y-auto' : 'h-full min-h-0 overflow-hidden'
      }`}
    >
      {/* Compact Header Strip — Greeting & Quick Utility Buttons */}
      <section className="relative z-20 shrink-0 border-b border-[var(--theme-border)] bg-[var(--theme-surface)] px-3 py-2 sm:px-5 sm:py-2.5 lg:px-6">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-2">
          <div className="min-w-0">
            <div
              className="flex flex-wrap items-center gap-x-1.5 font-medium text-[var(--theme-ink-muted)]"
              style={scaledClampStyle(0.6875, 1.8, 0.78, textScale, 1.2)}
            >
              <span className="truncate">Welcome, {firstName}</span>
              {user.storeBranch && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="truncate">{user.storeBranch}</span>
                </>
              )}
              {(connectionIssue ? connectionIssue !== 'none' : !isOnline) && (
                <>
                  <span aria-hidden="true">·</span>
                  <ConnectionLostBadge
                    issue={connectionIssue ?? (isOnline ? 'none' : 'internet')}
                    variant="inline"
                  />
                </>
              )}
            </div>
            <h2
              className="truncate font-display font-extrabold tracking-tight text-[var(--theme-ink)]"
              style={scaledClampStyle(1.02, 2.8, 1.38, textScale, 1.15)}
            >
              Store Operations
            </h2>
          </div>

          <div ref={pickerWrapRef} className="relative flex shrink-0 items-center gap-1.5 sm:gap-2">
            {onThemeChange && (
              <button
                type="button"
                onClick={() => setShowThemePicker((prev) => !prev)}
                aria-expanded={showThemePicker}
                aria-label={`Change color theme (current: ${activeTheme.name})`}
                title={`Theme: ${activeTheme.name}`}
                className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-surface-alt)] px-2.5 py-1.5 text-xs font-bold text-[var(--theme-ink)] transition-colors hover:border-[var(--theme-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-accent)] whitespace-nowrap"
              >
                <span className="flex shrink-0 overflow-hidden rounded border border-black/15">
                  {activeTheme.swatches.slice(0, 2).map((hex) => (
                    <span key={hex} className="h-3 w-1.5" style={{backgroundColor: hex}} />
                  ))}
                </span>
                <Palette className="h-3.5 w-3.5 shrink-0 text-[var(--theme-accent)] sm:hidden" />
                <span>Theme</span>
              </button>
            )}

            <button
              type="button"
              onClick={onOpenUserGuide}
              aria-label="Open visual app user guide"
              title="Open the 4-page visual app guide"
              className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-surface-alt)] px-2.5 py-1.5 text-xs font-bold text-[var(--theme-ink)] transition-colors hover:border-[var(--theme-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-accent)] whitespace-nowrap sm:px-3"
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--theme-accent)]" />
              <span>Guide</span>
            </button>

            {/* Overlay Theme Picker — never pushes layout down or creates scroll */}
            {showThemePicker && onThemeChange && (
              <div
                role="dialog"
                aria-label="Choose app color theme"
                className="absolute top-full right-0 z-40 mt-2 w-[min(92vw,420px)] rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-surface)] p-2.5 shadow-xl"
              >
                <p className="mb-2 px-1 text-[11px] font-bold text-[var(--theme-ink-muted)]">
                  Select a Theme (9 Palettes)
                </p>
                <div className="grid grid-cols-3 gap-1.5">
                  {APP_THEMES.map((theme) => {
                    const isSelected = theme.id === themeId;
                    return (
                      <button
                        key={theme.id}
                        type="button"
                        onClick={() => {
                          onThemeChange(theme.id);
                          setShowThemePicker(false);
                        }}
                        aria-pressed={isSelected}
                        className={`flex flex-col gap-1 rounded-xl border p-1.5 text-left transition-colors ${
                          isSelected
                            ? 'border-[var(--theme-ink)] bg-[var(--theme-surface-alt)] ring-1 ring-[var(--theme-ink)]/25'
                            : 'border-[var(--theme-border)] bg-[var(--theme-surface)] hover:border-[var(--theme-accent)]'
                        }`}
                      >
                        <span className="flex h-3.5 w-full overflow-hidden rounded border border-black/15">
                          {theme.swatches.map((hex) => (
                            <span key={hex} className="flex-1" style={{backgroundColor: hex}} />
                          ))}
                        </span>
                        <span className="flex w-full items-center justify-between gap-1">
                          <span className="truncate text-[10px] font-bold text-[var(--theme-ink)]">
                            {theme.name}
                          </span>
                          {isSelected && (
                            <Check className="h-3 w-3 shrink-0 text-[var(--theme-ink)]" />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Main Single-View Workspace: 3 Balanced Cards with Explicit Action Buttons */}
      <section
        aria-label="Primary store operations"
        className={`mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 gap-2 p-2.5 sm:gap-3 sm:p-4 md:grid-cols-3 lg:gap-5 lg:p-6 ${
          isEnlarged ? 'min-h-fit auto-rows-fr md:grid-rows-1' : 'min-h-0 grid-rows-3 md:grid-rows-1'
        }`}
      >
        {/* 01. Stock Details */}
        <article
          onClick={onOpenStockDetails}
          style={{
            backgroundColor: 'var(--theme-tile-1-bg)',
            borderColor: 'var(--theme-tile-1-border)',
            color: 'var(--theme-tile-1-ink)',
          }}
          className="group flex h-full min-h-0 w-full cursor-pointer flex-col justify-between gap-2 overflow-hidden rounded-2xl border p-3 shadow-sm transition-all duration-150 hover:shadow-md hover:brightness-[1.03] active:scale-[0.985] focus-within:ring-2 focus-within:ring-white/80 sm:p-4 lg:p-6"
        >
          <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white md:h-12 md:w-12">
              <ScanBarcode className="h-5 w-5 md:h-6 md:w-6" />
            </div>
            <div className="min-w-0">
              <p
                className="font-semibold"
                style={{
                  ...scaledClampStyle(0.66, 1.8, 0.78, textScale, 1.2),
                  color: 'var(--theme-tile-1-muted)',
                }}
              >
                01 · Barcode &amp; Price Lookup
              </p>
              <h3
                className="truncate font-display font-extrabold tracking-tight text-white md:mt-0.5"
                style={scaledClampStyle(1.06, 2.8, 1.48, textScale, 1.15)}
              >
                Stock Details
              </h3>
              <p
                className="mt-0.5 hidden text-xs leading-snug md:mt-2 md:block md:text-sm"
                style={{color: 'var(--theme-tile-1-muted)'}}
              >
                Scan a barcode or enter an item code to check selling prices, promos, clearance alerts, and live stock.
              </p>
            </div>
          </div>

          <p
            className="truncate text-[11px] font-medium md:hidden"
            style={{color: 'var(--theme-tile-1-muted)'}}
          >
            Prices, promos, clearance &amp; live stock quantities
          </p>

          <div className="flex w-full items-center justify-between gap-2 border-t border-white/20 pt-2 md:pt-3.5">
            <span
              className="hidden text-[11px] font-semibold lg:inline"
              style={{color: 'var(--theme-tile-1-muted)'}}
            >
              Online &amp; offline ready
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenStockDetails();
              }}
              style={{color: 'var(--theme-tile-1-btn-ink)'}}
              className="inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-white px-3.5 py-1.5 text-xs font-extrabold shadow-xs transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap md:w-auto md:min-h-10 md:px-4"
            >
              <span>Open Stock Details</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5" />
            </button>
          </div>
        </article>

        {/* 02. Stock Receipt & Expiry */}
        <article
          onClick={onOpenReceiving}
          style={{
            backgroundColor: 'var(--theme-tile-2-bg)',
            borderColor: 'var(--theme-tile-2-border)',
            color: 'var(--theme-tile-2-ink)',
          }}
          className="group flex h-full min-h-0 w-full cursor-pointer flex-col justify-between gap-2 overflow-hidden rounded-2xl border p-3 shadow-sm transition-all duration-150 hover:shadow-md hover:brightness-[1.02] active:scale-[0.985] focus-within:ring-2 focus-within:ring-black/30 sm:p-4 lg:p-6"
        >
          <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-4">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white md:h-12 md:w-12"
              style={{backgroundColor: 'var(--theme-tile-2-badge-bg)'}}
            >
              <PackagePlus className="h-5 w-5 md:h-6 md:w-6" />
            </div>
            <div className="min-w-0">
              <p
                className="font-bold"
                style={{
                  ...scaledClampStyle(0.66, 1.8, 0.78, textScale, 1.2),
                  color: 'var(--theme-tile-2-muted)',
                }}
              >
                02 · Incoming Deliveries
              </p>
              <h3
                className="truncate font-display font-extrabold tracking-tight md:mt-0.5"
                style={{
                  ...scaledClampStyle(1.02, 2.8, 1.48, textScale, 1.15),
                  color: 'var(--theme-tile-2-ink)',
                }}
              >
                Stock Receipt &amp; Expiry
              </h3>
              <p
                className="mt-0.5 hidden text-xs font-medium leading-snug md:mt-2 md:block md:text-sm"
                style={{color: 'var(--theme-tile-2-ink)'}}
              >
                Log arriving cartons by code or name and track expiry dates before items go out of date.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-1.5 border-t border-black/15 pt-2 md:gap-2.5 md:pt-3.5">
            <div className="flex items-center justify-between gap-2">
              <span
                className="inline-flex items-center gap-1 text-[11px] font-bold"
                style={{color: 'var(--theme-tile-2-ink)'}}
              >
                <AlertTriangle
                  className={`h-3.5 w-3.5 shrink-0 ${
                    hasUrgent7
                      ? 'text-[#C8161D]'
                      : hasUrgent14
                        ? 'text-[#9A3412]'
                        : 'text-[#5C3A00]'
                  }`}
                />
                <span>Quick Alerts</span>
              </span>
              <span
                className="text-[11px] font-semibold tabular-nums"
                style={{color: 'var(--theme-tile-2-muted)'}}
              >
                {receiptsCount.toLocaleString()} logged
              </span>
            </div>

            <div className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,0.85fr)_minmax(0,1.3fr)] gap-1.5 md:grid-cols-2 md:gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenExpiryAlert('7days');
                }}
                title="View items expiring in next 7 days"
                className={`flex min-h-9 items-center justify-center gap-1 rounded-xl border px-2 py-1.5 text-[11px] font-extrabold transition-colors whitespace-nowrap md:justify-between md:px-3 ${
                  hasUrgent7
                    ? 'border-[#C8161D] bg-[#C8161D] text-white hover:bg-[#A91218]'
                    : 'border-black/15 bg-white text-[#1E1400] hover:bg-white/90'
                }`}
              >
                <span>7 Days</span>
                <span className="font-mono tabular-nums">{expiring7DaysCount}</span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenExpiryAlert('14days');
                }}
                title="View items expiring in next 14 days"
                className={`flex min-h-9 items-center justify-center gap-1 rounded-xl border px-2 py-1.5 text-[11px] font-extrabold transition-colors whitespace-nowrap md:justify-between md:px-3 ${
                  hasUrgent14
                    ? 'border-[#B45309] bg-[#B45309] text-white hover:bg-[#92400E]'
                    : 'border-black/15 bg-white text-[#1E1400] hover:bg-white/90'
                }`}
              >
                <span>14 Days</span>
                <span className="font-mono tabular-nums">{expiring14DaysCount}</span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenReceiving();
                }}
                style={{backgroundColor: 'var(--theme-tile-2-badge-bg)'}}
                className="inline-flex min-h-9 items-center justify-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-extrabold text-white shadow-xs transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1400] whitespace-nowrap md:col-span-2 md:min-h-10 md:text-xs"
              >
                <span>Receive Stock</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" />
              </button>
            </div>
          </div>
        </article>

        {/* 03. Generate Report */}
        <article
          onClick={onOpenReports}
          style={{
            backgroundColor: 'var(--theme-tile-3-bg)',
            borderColor: 'var(--theme-tile-1-border)',
            color: 'var(--theme-tile-3-ink)',
          }}
          className="group flex h-full min-h-0 w-full cursor-pointer flex-col justify-between gap-2 overflow-hidden rounded-2xl border p-3 shadow-sm transition-all duration-150 hover:shadow-md hover:brightness-[1.03] active:scale-[0.985] focus-within:ring-2 focus-within:ring-white/80 sm:p-4 lg:p-6"
        >
          <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white md:h-12 md:w-12">
              <FileSpreadsheet className="h-5 w-5 md:h-6 md:w-6" />
            </div>
            <div className="min-w-0">
              <p
                className="font-semibold"
                style={{
                  ...scaledClampStyle(0.66, 1.8, 0.78, textScale, 1.2),
                  color: 'var(--theme-tile-3-muted)',
                }}
              >
                03 · Reports &amp; Exports
              </p>
              <h3
                className="truncate font-display font-extrabold tracking-tight text-white md:mt-0.5"
                style={scaledClampStyle(1.06, 2.8, 1.48, textScale, 1.15)}
              >
                Generate Report
              </h3>
              <p
                className="mt-0.5 hidden text-xs leading-snug md:mt-2 md:block md:text-sm"
                style={{color: 'var(--theme-tile-3-muted)'}}
              >
                Filter by main department with guided suggestions and export PDF, Excel, or CSV.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2 border-t border-white/20 pt-2 md:gap-3 md:pt-3.5">
            <div className="grid grid-cols-3 gap-2">
              <div className="min-w-0">
                <p className="font-mono text-sm font-extrabold text-white tabular-nums sm:text-base md:text-lg">
                  {expiryRegisterCount > 0 ? expiryRegisterCount.toLocaleString() : '0'}
                </p>
                <p
                  className="truncate text-[10px] font-medium sm:text-[11px]"
                  style={{color: 'var(--theme-tile-3-muted)'}}
                >
                  Register lots
                </p>
              </div>
              <div className="min-w-0 border-l border-white/25 pl-2">
                <p className="font-mono text-sm font-extrabold text-white tabular-nums sm:text-base md:text-lg">
                  {receiptsCount.toLocaleString()}
                </p>
                <p
                  className="truncate text-[10px] font-medium sm:text-[11px]"
                  style={{color: 'var(--theme-tile-3-muted)'}}
                >
                  {receiptsCount === 1 ? 'Receipt' : 'Receipts'}
                </p>
              </div>
              <div className="min-w-0 border-l border-white/25 pl-2">
                <p
                  className="font-mono text-sm font-extrabold tabular-nums sm:text-base md:text-lg"
                  style={{
                    color: expiringSoonCount > 0 ? 'var(--theme-tile-3-accent)' : '#FFFFFF',
                  }}
                >
                  {expiringSoonCount.toLocaleString()}
                </p>
                <p
                  className="truncate text-[10px] font-medium sm:text-[11px]"
                  style={{color: 'var(--theme-tile-3-muted)'}}
                >
                  Expiring
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenReports();
              }}
              style={{color: 'var(--theme-tile-1-btn-ink)'}}
              className="inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-white px-3.5 py-1.5 text-xs font-extrabold shadow-xs transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap md:min-h-10 md:px-4"
            >
              <span>Open Reports</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5" />
            </button>
          </div>
        </article>
      </section>
    </div>
  );
}
