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
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-white">
      {/* Full-Width Flush Workspace Header */}
      <section className="w-full shrink-0 border-b border-slate-200 bg-white px-3 py-2 sm:px-5 sm:py-2.5">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-tight font-medium text-slate-500 sm:text-xs">
          <span>Welcome, {firstName}</span>
          {user.storeBranch && (
            <>
              <span aria-hidden="true">·</span>
              <span className="truncate">{user.storeBranch}</span>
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
          <h2 className="min-w-0 truncate font-display text-[17px] leading-tight font-extrabold tracking-tight text-[#0B1220] sm:text-2xl">
            Choose an operation
          </h2>

          <button
            type="button"
            onClick={onOpenUserGuide}
            aria-label="Open pictorial PDF user guide"
            title="View or download the pictorial PDF user guide"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-2.5 text-[11px] font-bold text-[#0B1220] transition-colors hover:border-[#C8161D]/40 hover:bg-[#FFF5F5] hover:text-[#C8161D] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C8161D] sm:h-9 sm:px-3.5 sm:text-xs"
          >
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-[#C8161D] sm:h-4 sm:w-4" />
            <span className="whitespace-nowrap sm:hidden">PDF Guide</span>
            <span className="hidden whitespace-nowrap sm:inline">User Guide (PDF)</span>
          </button>
        </div>
      </section>

      {/* Full-Bleed Three Operation Panels — covers 100% of remaining screen with zero outer space */}
      <section
        aria-label="Store operations"
        className="grid min-h-0 w-full flex-1 grid-cols-1 grid-rows-3 gap-0 md:grid-cols-3 md:grid-rows-1"
      >
        {/* 01. Stock Details — Full-Bleed Deep Cobalt Panel */}
        <button
          type="button"
          onClick={onOpenStockDetails}
          className="group flex h-full min-h-0 w-full flex-col justify-between gap-1.5 overflow-hidden border-b border-[#083B7C] bg-[#0B4EA2] px-4 py-3 text-left text-white transition-colors duration-150 hover:bg-[#09438D] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white active:bg-[#083B7C] md:border-r md:border-b-0 md:px-7 md:py-8"
        >
          <div className="flex w-full items-center justify-between gap-2 md:items-start">
            <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white md:h-14 md:w-14">
                <ScanBarcode className="h-5 w-5 md:h-7 md:w-7" />
              </div>
              <div className="min-w-0">
                <p className="text-[10.5px] font-semibold tracking-wide text-sky-200 md:text-xs">
                  01 · Barcode &amp; Price Lookup
                </p>
                <h3 className="font-display text-[17px] leading-tight font-extrabold tracking-tight text-white md:mt-1 md:text-2xl">
                  Stock Details
                </h3>
              </div>
            </div>

            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-transform duration-150 group-hover:translate-x-0.5 md:hidden">
              <ArrowRight className="h-4 w-4" />
            </span>
          </div>

          <p className="line-clamp-2 text-[12px] leading-snug text-sky-100 md:line-clamp-none md:text-base md:leading-relaxed">
            Scan barcodes or enter item codes to check selling price, promo price, and live stock.
          </p>

          <div className="flex w-full items-center justify-between gap-2 border-t border-white/20 pt-2 text-[11px] font-semibold md:pt-4 md:text-sm">
            <span className="truncate text-sky-100">Scan online · Enter code offline</span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-bold text-[#0B4EA2] transition-colors group-hover:bg-sky-50 whitespace-nowrap md:px-3.5 md:py-1.5 md:text-xs">
              <span>Open</span>
              <ArrowRight className="h-3 w-3 transition-transform duration-150 group-hover:translate-x-0.5 md:h-3.5 md:w-3.5" />
            </span>
          </div>
        </button>

        {/* 02. Stock Receipt & Expiry — Full-Bleed Warm Cream Panel with Balanced Dual Alert Controls */}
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
          className="group flex h-full min-h-0 w-full cursor-pointer flex-col justify-between overflow-hidden border-b border-amber-300 bg-white text-left transition-colors duration-150 hover:bg-[#FFFDF5] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#B45309] md:border-r md:border-b-0"
        >
          <div className="flex min-h-0 flex-1 flex-col justify-between bg-[#FFFBEB] px-4 py-2.5 md:px-7 md:pt-8 md:pb-6">
            <div className="flex w-full items-center justify-between gap-2 md:items-start">
              <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-4">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#B45309] text-white md:h-14 md:w-14">
                  <PackagePlus className="h-5 w-5 md:h-7 md:w-7" />
                </div>
                <div className="min-w-0">
                  <p className="text-[10.5px] font-semibold tracking-wide text-[#92400E] md:text-xs">
                    02 · Incoming Deliveries
                  </p>
                  <h3 className="truncate font-display text-[16px] leading-tight font-extrabold tracking-tight text-[#422006] md:mt-1 md:text-2xl">
                    Stock Receipt &amp; Expiry
                  </h3>
                </div>
              </div>

              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-200/70 text-[#92400E] transition-transform duration-150 group-hover:translate-x-0.5 md:hidden">
                <ArrowRight className="h-4 w-4" />
              </span>
            </div>

            <p className="hidden line-clamp-2 text-[12px] leading-snug text-[#5C3A16] sm:block md:line-clamp-none md:text-base md:leading-relaxed">
              Record received cartons, quantities, and expiry dates by department.
            </p>
          </div>

          <div
            role={hasUrgent7 || hasUrgent14 ? 'status' : undefined}
            aria-label={`Expiry alert: ${expiring7DaysCount} expiring in next 7 days, ${expiring14DaysCount} expiring in next 14 days`}
            className="flex shrink-0 flex-col gap-1.5 border-t border-amber-200/90 bg-white px-4 py-2 md:gap-3 md:px-7 md:py-5"
          >
            <div className="flex items-center justify-between text-[11px] font-bold text-[#78350F] md:text-xs">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle
                  className={`h-3.5 w-3.5 shrink-0 ${
                    hasUrgent7 ? 'text-[#C8161D]' : hasUrgent14 ? 'text-[#B45309]' : 'text-amber-600'
                  }`}
                />
                <span>Expiry Alerts</span>
              </span>
              <span className="hidden text-xs font-semibold text-[#92400E] md:inline">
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
                className={`flex h-8 items-center justify-between rounded-xl border px-3 text-[11.5px] font-bold transition-colors md:h-11 md:px-4 md:text-sm ${
                  hasUrgent7
                    ? 'border-[#C8161D] bg-[#C8161D] text-white hover:bg-[#A91218]'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-amber-300 hover:bg-amber-50'
                }`}
              >
                <span className="whitespace-nowrap">7 days</span>
                <span className="font-mono text-[13px] font-extrabold tabular-nums md:text-base">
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
                className={`flex h-8 items-center justify-between rounded-xl border px-3 text-[11.5px] font-bold transition-colors md:h-11 md:px-4 md:text-sm ${
                  hasUrgent14
                    ? 'border-[#D97706] bg-[#D97706] text-white hover:bg-[#B45309]'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-amber-300 hover:bg-amber-50'
                }`}
              >
                <span className="whitespace-nowrap">14 days</span>
                <span className="font-mono text-[13px] font-extrabold tabular-nums md:text-base">
                  {expiring14DaysCount}
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* 03. Generate Report — Full-Bleed Cool Mint Panel with Unboxed Tabular KPI Summary */}
        <button
          type="button"
          onClick={onOpenReports}
          className="group flex h-full min-h-0 w-full flex-col justify-between gap-1.5 overflow-hidden bg-[#F2FBF6] px-4 py-3 text-left transition-colors duration-150 hover:bg-[#E8F8EF] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#0F8A4B] active:bg-[#DDF3E7] md:px-7 md:py-8"
        >
          <div className="flex w-full items-center justify-between gap-2 md:items-start">
            <div className="flex min-w-0 items-center gap-3 md:flex-col md:items-start md:gap-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0F8A4B] text-white md:h-14 md:w-14">
                <FileSpreadsheet className="h-5 w-5 md:h-7 md:w-7" />
              </div>
              <div className="min-w-0">
                <p className="text-[10.5px] font-semibold tracking-wide text-[#0B6938] md:text-xs">
                  03 · Analytics &amp; Export
                </p>
                <h3 className="font-display text-[17px] leading-tight font-extrabold tracking-tight text-[#062E1B] md:mt-1 md:text-2xl">
                  Generate Report
                </h3>
              </div>
            </div>

            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-200/70 text-[#0B6938] transition-transform duration-150 group-hover:translate-x-0.5 md:hidden">
              <ArrowRight className="h-4 w-4" />
            </span>
          </div>

          <p className="line-clamp-2 text-[12px] leading-snug text-[#1B4332] md:line-clamp-none md:text-base md:leading-relaxed">
            Filter price, promo, and expiry reports and export to PDF, Excel, or CSV.
          </p>

          <div className="flex flex-col gap-2 border-t border-emerald-200 pt-2 md:gap-3 md:pt-4">
            <div className="grid grid-cols-3 gap-2">
              <div className="min-w-0">
                <p className="font-mono text-[15px] leading-tight font-extrabold text-[#062E1B] tabular-nums md:text-xl">
                  {expiryRegisterCount > 0 ? expiryRegisterCount.toLocaleString() : '0'}
                </p>
                <p className="text-[10.5px] font-medium text-[#1B4332] md:mt-0.5 md:text-xs">
                  Register lots
                </p>
              </div>
              <div className="min-w-0 border-l border-emerald-200 pl-2">
                <p className="font-mono text-[15px] leading-tight font-extrabold text-[#062E1B] tabular-nums md:text-xl">
                  {receiptsCount.toLocaleString()}
                </p>
                <p className="text-[10.5px] font-medium text-[#1B4332] md:mt-0.5 md:text-xs">
                  {receiptsCount === 1 ? 'Receipt' : 'Receipts'}
                </p>
              </div>
              <div className="min-w-0 border-l border-emerald-200 pl-2">
                <p
                  className={`font-mono text-[15px] leading-tight font-extrabold tabular-nums md:text-xl ${
                    expiringSoonCount > 0 ? 'text-[#B45309]' : 'text-[#062E1B]'
                  }`}
                >
                  {expiringSoonCount.toLocaleString()}
                </p>
                <p className="text-[10.5px] font-medium text-[#1B4332] md:mt-0.5 md:text-xs">
                  Expiring
                </p>
              </div>
            </div>

            <div className="hidden items-center justify-between text-sm font-bold text-[#0B6938] md:flex">
              <span className="whitespace-nowrap">View reports</span>
              <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1" />
            </div>
          </div>
        </button>
      </section>
    </div>
  );
}
