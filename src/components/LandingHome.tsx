import {AlertTriangle, ArrowRight, BookOpen, FileSpreadsheet, PackagePlus, ScanBarcode} from 'lucide-react';
import type {AuthUser} from '../types/catalog.ts';

interface LandingHomeProps {
  user: AuthUser;
  isOnline: boolean;
  textScale?: number;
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
  textScale = 1,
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
  const firstName = (user.fullName || user.username || 'Staff').trim().split(/\s+/)[0];
  const clampDescriptions = textScale <= 1.25;
  const hasUrgentExpiryAlert = expiring7DaysCount > 0 || expiring14DaysCount > 0;

  return (
    <div className="mx-auto flex h-full w-full max-w-6xl flex-col justify-between gap-2 overflow-hidden py-0.5 sm:justify-center sm:gap-5 sm:py-3">
      {/* Compact Workspace Header */}
      <section className="shrink-0 border-b border-slate-200 pb-2 sm:pb-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs leading-snug font-medium text-slate-500">
          <span>Welcome, {firstName}</span>
          {user.storeBranch && (
            <>
              <span aria-hidden="true">·</span>
              <span>{user.storeBranch}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{isOnline ? 'Connected' : 'Offline mode'}</span>
          {user.subscriptionStatus === 'trial' && typeof user.trialDaysRemaining === 'number' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-[#8C4A0B]">
                Trial Version ({user.trialDaysRemaining}d left)
              </span>
            </>
          )}
        </div>

        <div className="mt-0.5 flex items-center justify-between gap-2">
          <h2 className="min-w-0 font-display text-2xl leading-tight font-extrabold tracking-tight text-[#0B1220] text-balance sm:text-3xl">
            Choose an operation
          </h2>

          <button
            type="button"
            onClick={onOpenUserGuide}
            aria-label="Open pictorial PDF user guide"
            title="View or download the pictorial PDF user guide"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[#C8161D]/25 bg-[#FFF5F5] px-2.5 py-1.5 text-xs font-extrabold text-[#C8161D] shadow-2xs transition-colors hover:border-[#C8161D]/50 hover:bg-[#FEE8E8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C8161D] sm:px-3.5 sm:py-2 sm:text-sm"
          >
            <BookOpen className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
            <span className="whitespace-nowrap sm:hidden">PDF Guide</span>
            <span className="hidden whitespace-nowrap sm:inline">User Guide (PDF)</span>
          </button>
        </div>

        <p className="mt-1 hidden max-w-2xl text-sm leading-snug text-slate-600 sm:block">
          Check live prices and stock levels, receive incoming deliveries with expiry dates, or
          generate stock receipt and expiry reports.
        </p>
      </section>

      {/* Three Primary Operation Tiles — exact viewport fit on mobile & desktop */}
      <section
        aria-label="Store operations"
        className="grid min-h-0 flex-1 grid-cols-1 grid-rows-3 gap-2 sm:gap-4 md:flex-initial md:grid-cols-3 md:grid-rows-1 md:gap-5"
      >
        {/* Tile 1: Stock Details — Cool Cobalt / Sky Blue Shade */}
        <button
          type="button"
          onClick={onOpenStockDetails}
          className="group flex h-full min-h-0 flex-col justify-between gap-1 rounded-2xl border border-sky-200 bg-gradient-to-br from-[#EFF6FF] via-[#F6FAFF] to-[#DFECFE] px-3.5 py-2.5 text-left transition-all duration-150 hover:border-[#0B63B8]/60 hover:from-[#E5F0FF] hover:to-[#D1E4FE] hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B63B8] active:scale-[0.99] md:min-h-[300px] md:items-stretch md:justify-between md:gap-0 md:p-6"
        >
          <div className="flex w-full items-center justify-between gap-2.5 md:flex-col md:items-start md:gap-0">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 md:w-full md:flex-col md:items-start md:gap-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0B63B8] text-white shadow-2xs md:h-12 md:w-12">
                <ScanBarcode className="h-5 w-5 md:h-6 md:w-6" />
              </div>
              <h3 className="min-w-0 flex-1 font-display text-lg leading-tight font-extrabold tracking-tight text-[#082544] md:mt-3.5 md:w-full md:text-xl">
                Stock Details
              </h3>
            </div>

            <div className="flex shrink-0 items-center justify-end text-sm font-bold text-[#0B63B8] md:hidden">
              <ArrowRight className="h-5 w-5 transition-transform duration-150 group-hover:translate-x-1" />
            </div>
          </div>

          <div className="min-w-0 w-full md:mt-2 md:flex-1">
            <p
              className={`text-xs leading-snug text-[#1E3A5F] md:leading-relaxed ${
                clampDescriptions ? 'line-clamp-2 md:line-clamp-none' : ''
              }`}
            >
              Scan item barcodes or enter item codes to check selling price, promo price, and live
              shop or warehouse stock.
            </p>
            <p className="mt-1 hidden text-xs leading-snug font-extrabold tracking-tight text-[#0B4A8A] md:mt-2 md:block">
              Scan for online/ Enter code for offline
            </p>
          </div>

          <p className="w-full text-center text-xs leading-tight font-extrabold tracking-tight text-[#0B4A8A] md:hidden">
            Scan for online/ Enter code for offline
          </p>

          <div className="hidden shrink-0 items-center justify-between border-t border-sky-200/80 pt-3.5 text-sm font-bold text-[#084C8D] md:mt-4 md:flex">
            <span className="whitespace-nowrap">Open scanner</span>
            <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1" />
          </div>
        </button>

        {/* Tile 2: Stock Receipt & Expiry date — Warm Amber / Honey Shade */}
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
          className="group flex h-full min-h-0 cursor-pointer flex-col justify-between gap-1 rounded-2xl border border-amber-200 bg-gradient-to-br from-[#FFF9E6] via-[#FFFDF2] to-[#FCECC4] px-3.5 py-2 text-left transition-all duration-150 hover:border-[#B45309]/60 hover:from-[#FFF3CC] hover:to-[#F9E1A4] hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B45309] active:scale-[0.99] md:min-h-[300px] md:items-stretch md:justify-between md:gap-0 md:p-6"
        >
          <div className="flex w-full items-center justify-between gap-2.5 md:flex-col md:items-start md:gap-0">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 md:w-full md:flex-col md:items-start md:gap-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#B45309] text-white shadow-2xs md:h-12 md:w-12">
                <PackagePlus className="h-5 w-5 md:h-6 md:w-6" />
              </div>
              <h3 className="min-w-0 flex-1 font-display text-lg leading-tight font-extrabold tracking-tight text-[#422006] md:mt-3.5 md:w-full md:text-xl">
                Stock Receipt &amp; Expiry date
              </h3>
            </div>

            <div className="flex shrink-0 items-center justify-end text-sm font-bold text-[#92400E] md:hidden">
              <ArrowRight className="h-5 w-5 transition-transform duration-150 group-hover:translate-x-1" />
            </div>
          </div>

          <div className="min-w-0 w-full md:mt-2 md:flex-1">
            <p
              className={`text-xs leading-snug text-[#5C3A16] md:leading-relaxed ${
                clampDescriptions ? 'line-clamp-2 md:line-clamp-none' : ''
              }`}
            >
              Select department once, scan received items, and record no. of cartons, qty, and
              expiry date.
            </p>
          </div>

          {/* Next 7-day & 14-day Expiry Alert Strip */}
          <div
            role={hasUrgentExpiryAlert ? 'status' : undefined}
            aria-label={`Expiry alert: ${expiring7DaysCount} expiring in next 7 days, ${expiring14DaysCount} expiring in next 14 days`}
            className={`flex w-full flex-wrap items-center justify-between gap-1 rounded-xl border px-2 py-1 text-xs font-bold md:mt-2 md:px-2.5 md:py-1.5 ${
              expiring7DaysCount > 0
                ? 'border-red-300 bg-red-50/95 text-[#C8161D]'
                : expiring14DaysCount > 0
                  ? 'border-amber-400 bg-white/85 text-[#8C4A0B]'
                  : 'border-amber-200/90 bg-white/80 text-[#5C3A16]'
            }`}
          >
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>Expiry Alert</span>
            </span>

            <div className="flex flex-wrap items-center gap-1 font-mono tabular-nums">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenExpiryAlert('7days');
                }}
                title="View items expiring in the next 7 days"
                className={`rounded-md px-1.5 py-0.5 whitespace-nowrap transition-colors ${
                  expiring7DaysCount > 0
                    ? 'bg-[#C8161D] text-white hover:bg-[#a91218]'
                    : 'bg-white text-slate-800 hover:bg-amber-50'
                }`}
              >
                Next 7d: {expiring7DaysCount}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenExpiryAlert('14days');
                }}
                title="View items expiring in the next 14 days"
                className={`rounded-md px-1.5 py-0.5 whitespace-nowrap transition-colors ${
                  expiring14DaysCount > 0
                    ? 'bg-[#D97706] text-white hover:bg-[#b45309]'
                    : 'bg-white text-slate-800 hover:bg-amber-50'
                }`}
              >
                Next 14d: {expiring14DaysCount}
              </button>
            </div>
          </div>

          <div className="hidden shrink-0 items-center justify-between border-t border-amber-200/80 pt-3.5 text-sm font-bold text-[#92400E] md:mt-4 md:flex">
            <span className="whitespace-nowrap">Receive stock</span>
            <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1" />
          </div>
        </div>

        {/* Tile 3: Generate Report — Fresh Mint / Emerald Shade */}
        <button
          type="button"
          onClick={onOpenReports}
          className="group flex h-full min-h-0 flex-col justify-center gap-1 rounded-2xl border border-emerald-200 bg-gradient-to-br from-[#ECF9F1] via-[#F4FCF7] to-[#D6F3E2] px-3.5 py-2.5 text-left transition-all duration-150 hover:border-[#0F8A4B]/60 hover:from-[#DFF5E8] hover:to-[#C6ECD6] hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F8A4B] active:scale-[0.99] md:min-h-[300px] md:items-stretch md:justify-between md:gap-0 md:p-6"
        >
          <div className="flex w-full items-center justify-between gap-2.5 md:flex-col md:items-start md:gap-0">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 md:w-full md:flex-col md:items-start md:gap-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0F8A4B] text-white shadow-2xs md:h-12 md:w-12">
                <FileSpreadsheet className="h-5 w-5 md:h-6 md:w-6" />
              </div>
              <h3 className="min-w-0 flex-1 font-display text-lg leading-tight font-extrabold tracking-tight text-[#062E1B] md:mt-3.5 md:w-full md:text-xl">
                Generate Report
              </h3>
            </div>

            <div className="flex shrink-0 items-center justify-end text-sm font-bold text-[#0F8A4B] md:hidden">
              <ArrowRight className="h-5 w-5 transition-transform duration-150 group-hover:translate-x-1" />
            </div>
          </div>

          <div className="min-w-0 w-full md:mt-2 md:flex-1">
            <p
              className={`text-xs leading-snug text-[#1B4332] md:leading-relaxed ${
                clampDescriptions ? 'line-clamp-2 md:line-clamp-none' : ''
              }`}
            >
              Track expired or close-to-expiry items by date range and see when stock was received.
            </p>
            {(receiptsCount > 0 || expiryRegisterCount > 0) && (
              <p className="mt-0.5 truncate font-mono text-xs font-semibold text-[#0B6938] tabular-nums md:mt-2">
                {expiryRegisterCount > 0
                  ? `${expiryRegisterCount.toLocaleString()} register lots`
                  : ''}
                {expiryRegisterCount > 0 && receiptsCount > 0 ? ' · ' : ''}
                {receiptsCount > 0
                  ? `${receiptsCount} ${receiptsCount === 1 ? 'receipt' : 'receipts'}${
                      expiringSoonCount > 0 ? ` · ${expiringSoonCount} expiring soon` : ''
                    }`
                  : ''}
              </p>
            )}
          </div>

          <div className="hidden shrink-0 items-center justify-between border-t border-emerald-200/80 pt-3.5 text-sm font-bold text-[#0B6938] md:mt-4 md:flex">
            <span className="whitespace-nowrap">View reports</span>
            <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1" />
          </div>
        </button>
      </section>
    </div>
  );
}
