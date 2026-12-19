import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  FileSpreadsheet,
  PackagePlus,
  ScanBarcode,
} from 'lucide-react';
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
  const hasUrgent7 = expiring7DaysCount > 0;
  const hasUrgent14 = expiring14DaysCount > 0;

  return (
    <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col gap-3 py-1 sm:justify-center sm:gap-5 sm:py-3">
      {/* Compact Workspace Header */}
      <section className="shrink-0 border-b border-slate-200 pb-2.5 sm:pb-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs leading-snug font-medium text-slate-500">
          <span>Welcome, {firstName}</span>
          {user.storeBranch && (
            <>
              <span aria-hidden="true">·</span>
              <span>{user.storeBranch}</span>
            </>
          )}
          {!isOnline && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-[#B45309]">Connection lost</span>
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
            className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-[#0B1220] transition-colors hover:border-[#C8161D]/40 hover:bg-[#FFF5F5] hover:text-[#C8161D] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C8161D] sm:px-4 sm:py-2 sm:text-sm"
          >
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-[#C8161D] sm:h-4 sm:w-4" />
            <span className="whitespace-nowrap sm:hidden">PDF Guide</span>
            <span className="hidden whitespace-nowrap sm:inline">User Guide (PDF)</span>
          </button>
        </div>

        <p className="mt-1 hidden max-w-2xl text-sm leading-snug text-slate-600 sm:block">
          Check live prices and stock levels, receive incoming deliveries with expiry dates, or
          generate stock receipt and expiry reports.
        </p>
      </section>

      {/* Three Distinct Operation Cards — each with unique surface tone, hierarchy, and footer structure */}
      <section
        aria-label="Store operations"
        className="grid flex-1 grid-cols-1 gap-3 sm:gap-4 md:flex-initial md:grid-cols-3 md:gap-5"
      >
        {/* 01. Stock Details — Primary Deep Cobalt Action Card */}
        <button
          type="button"
          onClick={onOpenStockDetails}
          className="group flex flex-col justify-between gap-3 rounded-2xl border border-[#083B7C] bg-[#0B4EA2] p-4 text-left text-white shadow-xs transition-all duration-150 hover:bg-[#09438D] hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B4EA2] active:scale-[0.99] md:min-h-[300px] md:p-6"
        >
          <div className="flex w-full items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white md:h-12 md:w-12">
                <ScanBarcode className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold tracking-wide text-sky-200">
                  01 · Barcode &amp; Price Lookup
                </p>
                <h3 className="mt-0.5 font-display text-xl leading-tight font-extrabold tracking-tight text-white">
                  Stock Details
                </h3>
              </div>
            </div>

            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-transform duration-150 group-hover:translate-x-0.5 md:hidden">
              <ArrowRight className="h-4 w-4" />
            </span>
          </div>

          <p className="text-sm leading-snug text-sky-100 md:leading-relaxed">
            Scan barcodes or enter item codes to check selling price, promo price, and live stock.
          </p>

          <div className="flex w-full items-center justify-between gap-2 border-t border-white/15 pt-3 text-xs font-semibold">
            <span className="text-sky-100">Scan online · Enter code offline</span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-bold text-[#0B4EA2] transition-colors group-hover:bg-sky-50 whitespace-nowrap">
              <span>Open</span>
              <ArrowRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
            </span>
          </div>
        </button>

        {/* 02. Stock Receipt & Expiry — Warm Crisp White Card with Balanced Dual Alert Controls */}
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
          className="group flex cursor-pointer flex-col justify-between gap-3 overflow-hidden rounded-2xl border border-amber-300 bg-white text-left shadow-xs transition-all duration-150 hover:border-[#B45309] hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B45309] active:scale-[0.99] md:min-h-[300px]"
        >
          <div className="flex flex-col gap-2.5 bg-[#FFFBEB] px-4 pt-4 pb-3 md:px-6 md:pt-6 md:pb-4">
            <div className="flex w-full items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-3.5">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#B45309] text-white md:h-12 md:w-12">
                  <PackagePlus className="h-6 w-6" />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold tracking-wide text-[#92400E]">
                    02 · Incoming Deliveries
                  </p>
                  <h3 className="mt-0.5 font-display text-xl leading-tight font-extrabold tracking-tight text-[#422006]">
                    Stock Receipt &amp; Expiry
                  </h3>
                </div>
              </div>

              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-200/70 text-[#92400E] transition-transform duration-150 group-hover:translate-x-0.5 md:hidden">
                <ArrowRight className="h-4 w-4" />
              </span>
            </div>

            <p className="text-sm leading-snug text-[#5C3A16] md:leading-relaxed">
              Record received cartons, quantities, and expiry dates by department.
            </p>
          </div>

          <div
            role={hasUrgent7 || hasUrgent14 ? 'status' : undefined}
            aria-label={`Expiry alert: ${expiring7DaysCount} expiring in next 7 days, ${expiring14DaysCount} expiring in next 14 days`}
            className="flex flex-col gap-2 border-t border-amber-200/80 px-4 pt-3 pb-4 md:px-6 md:pb-6"
          >
            <div className="flex items-center justify-between text-xs font-bold text-[#78350F]">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle
                  className={`h-3.5 w-3.5 shrink-0 ${
                    hasUrgent7 ? 'text-[#C8161D]' : hasUrgent14 ? 'text-[#B45309]' : 'text-amber-600'
                  }`}
                />
                <span>Expiry Alerts</span>
              </span>
              <span className="hidden text-[11px] font-semibold text-[#92400E] md:inline">
                Receive stock →
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenExpiryAlert('7days');
                }}
                title="View items expiring in the next 7 days"
                className={`flex min-h-[40px] items-center justify-between rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors ${
                  hasUrgent7
                    ? 'border-[#C8161D] bg-[#C8161D] text-white hover:bg-[#A91218]'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-amber-300 hover:bg-amber-50'
                }`}
              >
                <span className="whitespace-nowrap">7 days</span>
                <span className="font-mono text-sm font-extrabold tabular-nums">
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
                className={`flex min-h-[40px] items-center justify-between rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors ${
                  hasUrgent14
                    ? 'border-[#D97706] bg-[#D97706] text-white hover:bg-[#B45309]'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-amber-300 hover:bg-amber-50'
                }`}
              >
                <span className="whitespace-nowrap">14 days</span>
                <span className="font-mono text-sm font-extrabold tabular-nums">
                  {expiring14DaysCount}
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* 03. Generate Report — Cool Mint Analytics Card with Unboxed Tabular KPI Summary */}
        <button
          type="button"
          onClick={onOpenReports}
          className="group flex flex-col justify-between gap-3 rounded-2xl border border-emerald-300 bg-[#F2FBF6] p-4 text-left shadow-xs transition-all duration-150 hover:border-[#0F8A4B] hover:bg-[#E8F8EF] hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F8A4B] active:scale-[0.99] md:min-h-[300px] md:p-6"
        >
          <div className="flex w-full items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#0F8A4B] text-white md:h-12 md:w-12">
                <FileSpreadsheet className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold tracking-wide text-[#0B6938]">
                  03 · Analytics &amp; Export
                </p>
                <h3 className="mt-0.5 font-display text-xl leading-tight font-extrabold tracking-tight text-[#062E1B]">
                  Generate Report
                </h3>
              </div>
            </div>

            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-200/70 text-[#0B6938] transition-transform duration-150 group-hover:translate-x-0.5 md:hidden">
              <ArrowRight className="h-4 w-4" />
            </span>
          </div>

          <p className="text-sm leading-snug text-[#1B4332] md:leading-relaxed">
            Filter price, promo, and expiry reports and export to PDF, Excel, or CSV.
          </p>

          <div className="flex flex-col gap-2.5 border-t border-emerald-200 pt-3">
            <div className="grid grid-cols-3 gap-2">
              <div className="min-w-0">
                <p className="font-mono text-base leading-tight font-extrabold text-[#062E1B] tabular-nums">
                  {expiryRegisterCount > 0 ? expiryRegisterCount.toLocaleString() : '0'}
                </p>
                <p className="mt-0.5 text-[11px] font-medium text-[#1B4332]">Register lots</p>
              </div>
              <div className="min-w-0 border-l border-emerald-200 pl-2">
                <p className="font-mono text-base leading-tight font-extrabold text-[#062E1B] tabular-nums">
                  {receiptsCount.toLocaleString()}
                </p>
                <p className="mt-0.5 text-[11px] font-medium text-[#1B4332]">
                  {receiptsCount === 1 ? 'Receipt' : 'Receipts'}
                </p>
              </div>
              <div className="min-w-0 border-l border-emerald-200 pl-2">
                <p
                  className={`font-mono text-base leading-tight font-extrabold tabular-nums ${
                    expiringSoonCount > 0 ? 'text-[#B45309]' : 'text-[#062E1B]'
                  }`}
                >
                  {expiringSoonCount.toLocaleString()}
                </p>
                <p className="mt-0.5 text-[11px] font-medium text-[#1B4332]">Expiring</p>
              </div>
            </div>

            <div className="hidden items-center justify-between text-xs font-bold text-[#0B6938] md:flex">
              <span className="whitespace-nowrap">View reports</span>
              <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1" />
            </div>
          </div>
        </button>
      </section>
    </div>
  );
}
