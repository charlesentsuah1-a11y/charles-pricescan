import {useState} from 'react';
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
  const firstName = (user.fullName || user.username || 'Staff').trim().split(/\s+/)[0];
  const hasUrgent7 = expiring7DaysCount > 0;
  const hasUrgent14 = expiring14DaysCount > 0;
  const isEnlarged = textScale > 1.1;
  const activeTheme = getAppTheme(themeId);

  return (
    <div
      className={`flex w-full flex-1 flex-col bg-[var(--theme-surface)] ${
        isEnlarged ? 'min-h-full overflow-y-auto' : 'h-full min-h-0 overflow-hidden'
      }`}
    >
      {/* Full-Width Flush Workspace Header */}
      <section className="relative w-full shrink-0 border-b border-slate-200 bg-[var(--theme-surface)] px-3 py-2 sm:px-5 sm:py-2.5">
        <div
          className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-medium text-slate-500"
          style={scaledClampStyle(0.6875, 2.2, 0.75, textScale, 1.25)}
        >
          <span>Welcome, {firstName}</span>
          {user.storeBranch && (
            <>
              <span aria-hidden="true">·</span>
              <span className={isEnlarged ? 'break-words' : 'truncate'}>{user.storeBranch}</span>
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

        <div className="mt-0.5 flex flex-wrap items-center justify-between gap-2">
          <h2
            className={`min-w-0 font-display font-extrabold tracking-tight text-[var(--theme-ink)] ${
              isEnlarged ? 'break-words' : 'truncate'
            }`}
            style={scaledClampStyle(1.0625, 4.2, 1.5, textScale, 1.18)}
          >
            Choose an operation
          </h2>

          <div className="flex shrink-0 items-center gap-1.5">
            {onThemeChange && (
              <button
                type="button"
                onClick={() => setShowThemePicker((prev) => !prev)}
                aria-expanded={showThemePicker}
                aria-label={`Change app color theme (current: ${activeTheme.name})`}
                title={`Theme: ${activeTheme.name}`}
                className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-2.5 font-bold text-[var(--theme-ink)] transition-colors hover:border-[var(--theme-accent)]/50 hover:bg-slate-50 sm:min-h-9"
                style={scaledClampStyle(0.6875, 2.1, 0.75, textScale, 1.15)}
              >
                <Palette className="h-3.5 w-3.5 shrink-0 text-[var(--theme-accent)] sm:h-4 sm:w-4" />
                <span className="hidden whitespace-nowrap sm:inline">Theme</span>
              </button>
            )}

            <button
              type="button"
              onClick={onOpenUserGuide}
              aria-label="Open pictorial PDF user guide"
              title="View or download the pictorial PDF user guide"
              className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-2.5 font-bold text-[var(--theme-ink)] transition-colors hover:border-[var(--theme-accent)]/50 hover:bg-slate-50 sm:min-h-9 sm:px-3.5"
              style={scaledClampStyle(0.6875, 2.1, 0.75, textScale, 1.15)}
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--theme-accent)] sm:h-4 sm:w-4" />
              <span className="whitespace-nowrap sm:hidden">PDF Guide</span>
              <span className="hidden whitespace-nowrap sm:inline">User Guide (PDF)</span>
            </button>
          </div>
        </div>

        {/* Inline System-Generated Theme Picker (9 Themes) */}
        {showThemePicker && onThemeChange && (
          <div className="mt-2.5 grid grid-cols-2 gap-1.5 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-surface-alt)] p-2 sm:grid-cols-3 lg:grid-cols-5">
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
                  className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left transition-colors ${
                    isSelected
                      ? 'border-[var(--theme-ink)] bg-[var(--theme-surface)] ring-1 ring-[var(--theme-ink)]/25'
                      : 'border-[var(--theme-border)] bg-[var(--theme-surface)] hover:border-[var(--theme-accent)]'
                  }`}
                >
                  <span className="flex shrink-0 overflow-hidden rounded-md border border-black/15">
                    {theme.swatches.map((hex) => (
                      <span key={hex} className="h-5 w-2" style={{backgroundColor: hex}} />
                    ))}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[11px] font-bold text-[var(--theme-ink)]">
                    {theme.name}
                  </span>
                  {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--theme-ink)]" />}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Full-Bleed Three Operation Panels — covers 100% of remaining screen */}
      <section
        aria-label="Store operations"
        className={`grid w-full flex-1 grid-cols-1 gap-0 md:grid-cols-3 ${
          isEnlarged ? 'min-h-fit auto-rows-fr md:grid-rows-1' : 'min-h-0 grid-rows-3 md:grid-rows-1'
        }`}
      >
        {/* 01. Stock Details */}
        <button
          type="button"
          onClick={onOpenStockDetails}
          style={{
            backgroundColor: 'var(--theme-tile-1-bg)',
            borderColor: 'var(--theme-tile-1-border)',
            color: 'var(--theme-tile-1-ink)',
          }}
          className={`group flex h-full w-full flex-col justify-between gap-1.5 border-b px-4 py-3 text-left transition-opacity duration-150 hover:opacity-95 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white active:opacity-90 md:border-r md:border-b-0 md:px-7 md:py-8 ${
            isEnlarged ? 'overflow-visible' : 'min-h-0 overflow-hidden'
          }`}
        >
          <div className="flex w-full items-center justify-between gap-2 md:items-start">
            <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white md:h-14 md:w-14">
                <ScanBarcode className="h-5 w-5 md:h-7 md:w-7" />
              </div>
              <div className="min-w-0">
                <p
                  className="font-semibold tracking-wide"
                  style={{
                    ...scaledClampStyle(0.66, 2.2, 0.78, textScale, 1.2),
                    color: 'var(--theme-tile-1-muted)',
                  }}
                >
                  01 · Barcode &amp; Price Lookup
                </p>
                <h3
                  className="font-display font-extrabold tracking-tight text-white md:mt-1"
                  style={scaledClampStyle(1.06, 4.1, 1.5, textScale, 1.15)}
                >
                  Stock Details
                </h3>
              </div>
            </div>

            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-transform duration-150 group-hover:translate-x-0.5 md:hidden">
              <ArrowRight className="h-4 w-4" />
            </span>
          </div>

          <p
            className={isEnlarged ? 'break-words' : 'line-clamp-2 md:line-clamp-none'}
            style={{
              ...scaledClampStyle(0.75, 2.5, 1, textScale, 1.32),
              color: 'var(--theme-tile-1-muted)',
            }}
          >
            Scan barcodes or enter item codes to check selling price, promo price, and live stock.
          </p>

          <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-white/25 pt-2 font-semibold md:pt-4">
            <span
              className={isEnlarged ? 'break-words' : 'truncate'}
              style={{
                ...scaledClampStyle(0.69, 2.2, 0.875, textScale, 1.2),
                color: 'var(--theme-tile-1-muted)',
              }}
            >
              Scan online · Enter code offline
            </span>
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 font-bold whitespace-nowrap transition-colors group-hover:bg-slate-50 md:px-3.5 md:py-1.5"
              style={{
                ...scaledClampStyle(0.69, 2.1, 0.78, textScale, 1.1),
                color: 'var(--theme-tile-1-btn-ink)',
              }}
            >
              <span>Open</span>
              <ArrowRight className="h-3 w-3 transition-transform duration-150 group-hover:translate-x-0.5 md:h-3.5 md:w-3.5" />
            </span>
          </div>
        </button>

        {/* 02. Stock Receipt & Expiry */}
        <div
          role="button"
          tabIndex={0}
          onClick={onOpenReceiving}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onOpenReceiving();
            }
          }}
          style={{
            backgroundColor: 'var(--theme-tile-2-bg)',
            borderColor: 'var(--theme-tile-2-border)',
          }}
          className={`group flex h-full w-full cursor-pointer flex-col justify-between border-b text-left transition-opacity duration-150 hover:opacity-95 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#422006] md:border-r md:border-b-0 ${
            isEnlarged ? 'overflow-visible' : 'min-h-0 overflow-hidden'
          }`}
        >
          <div className="flex min-h-0 flex-1 flex-col justify-center gap-1 px-4 py-1.5 md:justify-between md:px-7 md:pt-8 md:pb-6">
            <div className="flex w-full items-center justify-between gap-2 md:items-start">
              <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-4">
                <div
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white md:h-14 md:w-14"
                  style={{backgroundColor: 'var(--theme-tile-2-badge-bg)'}}
                >
                  <PackagePlus className="h-5 w-5 md:h-7 md:w-7" />
                </div>
                <div className="min-w-0">
                  <p
                    className="font-bold tracking-wide"
                    style={{
                      ...scaledClampStyle(0.66, 2.2, 0.78, textScale, 1.2),
                      color: 'var(--theme-tile-2-muted)',
                    }}
                  >
                    02 · Incoming Deliveries
                  </p>
                  <h3
                    className={`font-display font-extrabold tracking-tight md:mt-1 ${
                      isEnlarged ? 'break-words' : 'truncate'
                    }`}
                    style={{
                      ...scaledClampStyle(1, 3.9, 1.5, textScale, 1.15),
                      color: 'var(--theme-tile-2-ink)',
                    }}
                  >
                    Stock Receipt &amp; Expiry
                  </h3>
                </div>
              </div>

              <span
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/10 transition-transform duration-150 group-hover:translate-x-0.5 md:hidden"
                style={{color: 'var(--theme-tile-2-ink)'}}
              >
                <ArrowRight className="h-4 w-4" />
              </span>
            </div>

            <p
              className={`font-medium ${isEnlarged ? 'break-words' : 'line-clamp-2 md:line-clamp-none'}`}
              style={{
                ...scaledClampStyle(0.72, 2.5, 1, textScale, 1.3),
                color: 'var(--theme-tile-2-ink)',
              }}
            >
              Record received cartons, quantities, and expiry dates by department.
            </p>
          </div>

          <div
            role={hasUrgent7 || hasUrgent14 ? 'status' : undefined}
            aria-label={`Expiry alert: ${expiring7DaysCount} expiring in next 7 days, ${expiring14DaysCount} expiring in next 14 days`}
            style={{
              backgroundColor: 'var(--theme-tile-2-footer)',
              borderColor: 'var(--theme-tile-2-border)',
            }}
            className="flex shrink-0 flex-col gap-1 border-t px-4 py-1.5 md:gap-3 md:px-7 md:py-5"
          >
            <div
              className="flex flex-wrap items-center justify-between gap-1 font-bold"
              style={{
                ...scaledClampStyle(0.69, 2.2, 0.78, textScale, 1.2),
                color: 'var(--theme-tile-2-ink)',
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle
                  className={`h-3.5 w-3.5 shrink-0 ${
                    hasUrgent7 ? 'text-[#C8161D]' : hasUrgent14 ? 'text-[#B45309]' : 'text-[#78350F]'
                  }`}
                />
                <span>Expiry Alerts</span>
              </span>
              <span
                className="hidden font-semibold md:inline"
                style={{color: 'var(--theme-tile-2-muted)'}}
              >
                Receive stock →
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 md:gap-3">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenExpiryAlert('7days');
                }}
                title="View items expiring in the next 7 days"
                className={`flex min-h-7 items-center justify-between gap-1 rounded-xl border px-3 py-1 font-bold transition-colors md:min-h-11 md:px-4 ${
                  hasUrgent7
                    ? 'border-[#C8161D] bg-[#C8161D] text-white hover:bg-[#A91218]'
                    : 'border-black/15 bg-white text-[#2E1600] hover:bg-amber-50'
                }`}
              >
                <span
                  className="whitespace-nowrap"
                  style={scaledClampStyle(0.72, 2.2, 0.875, textScale, 1.15)}
                >
                  7 days
                </span>
                <span
                  className="font-mono font-extrabold tabular-nums"
                  style={scaledClampStyle(0.82, 2.6, 1, textScale, 1.1)}
                >
                  {expiring7DaysCount}
                </span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenExpiryAlert('14days');
                }}
                title="View items expiring in the next 14 days"
                className={`flex min-h-7 items-center justify-between gap-1 rounded-xl border px-3 py-1 font-bold transition-colors md:min-h-11 md:px-4 ${
                  hasUrgent14
                    ? 'border-[#B45309] bg-[#B45309] text-white hover:bg-[#92400E]'
                    : 'border-black/15 bg-white text-[#2E1600] hover:bg-amber-50'
                }`}
              >
                <span
                  className="whitespace-nowrap"
                  style={scaledClampStyle(0.72, 2.2, 0.875, textScale, 1.15)}
                >
                  14 days
                </span>
                <span
                  className="font-mono font-extrabold tabular-nums"
                  style={scaledClampStyle(0.82, 2.6, 1, textScale, 1.1)}
                >
                  {expiring14DaysCount}
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* 03. Generate Report */}
        <button
          type="button"
          onClick={onOpenReports}
          style={{
            backgroundColor: 'var(--theme-tile-3-bg)',
            color: 'var(--theme-tile-3-ink)',
          }}
          className={`group flex h-full w-full flex-col justify-between gap-1.5 px-4 py-3 text-left transition-opacity duration-150 hover:opacity-95 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white active:opacity-90 md:px-7 md:py-8 ${
            isEnlarged ? 'overflow-visible' : 'min-h-0 overflow-hidden'
          }`}
        >
          <div className="flex w-full items-center justify-between gap-2 md:items-start">
            <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white md:h-14 md:w-14">
                <FileSpreadsheet className="h-5 w-5 md:h-7 md:w-7" />
              </div>
              <div className="min-w-0">
                <p
                  className="font-semibold tracking-wide"
                  style={{
                    ...scaledClampStyle(0.66, 2.2, 0.78, textScale, 1.2),
                    color: 'var(--theme-tile-3-muted)',
                  }}
                >
                  03 · Analytics &amp; Export
                </p>
                <h3
                  className="font-display font-extrabold tracking-tight text-white md:mt-1"
                  style={scaledClampStyle(1.06, 4.1, 1.5, textScale, 1.15)}
                >
                  Generate Report
                </h3>
              </div>
            </div>

            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-transform duration-150 group-hover:translate-x-0.5 md:hidden">
              <ArrowRight className="h-4 w-4" />
            </span>
          </div>

          <p
            className={isEnlarged ? 'break-words' : 'line-clamp-2 md:line-clamp-none'}
            style={{
              ...scaledClampStyle(0.75, 2.5, 1, textScale, 1.32),
              color: 'var(--theme-tile-3-muted)',
            }}
          >
            Filter price, promo, and expiry reports and export to PDF, Excel, or CSV.
          </p>

          <div className="flex flex-col gap-2 border-t border-white/25 pt-2 md:gap-3 md:pt-4">
            <div className="grid grid-cols-3 gap-2">
              <div className="min-w-0">
                <p
                  className="font-mono font-extrabold text-white tabular-nums"
                  style={scaledClampStyle(0.94, 3, 1.25, textScale, 1.15)}
                >
                  {expiryRegisterCount > 0 ? expiryRegisterCount.toLocaleString() : '0'}
                </p>
                <p
                  className="font-medium md:mt-0.5"
                  style={{
                    ...scaledClampStyle(0.66, 2, 0.78, textScale, 1.2),
                    color: 'var(--theme-tile-3-muted)',
                  }}
                >
                  Register lots
                </p>
              </div>
              <div className="min-w-0 border-l border-white/25 pl-2">
                <p
                  className="font-mono font-extrabold text-white tabular-nums"
                  style={scaledClampStyle(0.94, 3, 1.25, textScale, 1.15)}
                >
                  {receiptsCount.toLocaleString()}
                </p>
                <p
                  className="font-medium md:mt-0.5"
                  style={{
                    ...scaledClampStyle(0.66, 2, 0.78, textScale, 1.2),
                    color: 'var(--theme-tile-3-muted)',
                  }}
                >
                  {receiptsCount === 1 ? 'Receipt' : 'Receipts'}
                </p>
              </div>
              <div className="min-w-0 border-l border-white/25 pl-2">
                <p
                  className="font-mono font-extrabold tabular-nums"
                  style={{
                    ...scaledClampStyle(0.94, 3, 1.25, textScale, 1.15),
                    color: expiringSoonCount > 0 ? 'var(--theme-tile-3-accent)' : '#FFFFFF',
                  }}
                >
                  {expiringSoonCount.toLocaleString()}
                </p>
                <p
                  className="font-medium md:mt-0.5"
                  style={{
                    ...scaledClampStyle(0.66, 2, 0.78, textScale, 1.2),
                    color: 'var(--theme-tile-3-muted)',
                  }}
                >
                  Expiring
                </p>
              </div>
            </div>

            <div
              className="hidden items-center justify-between font-bold text-white md:flex"
              style={scaledClampStyle(0.875, 1.2, 0.95, textScale, 1.2)}
            >
              <span className="whitespace-nowrap">View reports</span>
              <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1" />
            </div>
          </div>
        </button>
      </section>
    </div>
  );
}
