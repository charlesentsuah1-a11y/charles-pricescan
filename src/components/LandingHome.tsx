import {ArrowRight, FileSpreadsheet, PackagePlus, ScanBarcode} from 'lucide-react';
import type {AuthUser} from '../types/catalog.ts';

interface LandingHomeProps {
  user: AuthUser;
  isOnline: boolean;
  textScale?: number;
  receiptsCount: number;
  expiringSoonCount: number;
  onOpenStockDetails: () => void;
  onOpenReceiving: () => void;
  onOpenReports: () => void;
}

export function LandingHome({
  user,
  isOnline,
  textScale = 1,
  receiptsCount,
  expiringSoonCount,
  onOpenStockDetails,
  onOpenReceiving,
  onOpenReports,
}: LandingHomeProps) {
  const firstName = (user.fullName || user.username || 'Staff').trim().split(/\s+/)[0];
  const clampDescriptions = textScale <= 1.25;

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
                30-day trial ({user.trialDaysRemaining}d left)
              </span>
            </>
          )}
        </div>

        <h2 className="mt-0.5 font-display text-2xl leading-tight font-extrabold tracking-tight text-[#0B1220] text-balance sm:text-3xl">
          Choose an operation
        </h2>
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
        {/* Tile 1: Stock Details */}
        <button
          type="button"
          onClick={onOpenStockDetails}
          className="group flex h-full min-h-0 flex-col justify-between gap-1 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-left transition-all duration-150 hover:border-[#0B63B8]/50 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C8161D] active:scale-[0.99] md:min-h-[300px] md:items-stretch md:justify-between md:gap-0 md:p-6"
        >
          <div className="flex w-full items-center justify-between gap-2.5 md:flex-col md:items-start md:gap-0">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 md:w-full md:flex-col md:items-start md:gap-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EAF5FF] text-[#0B63B8] md:h-12 md:w-12">
                <ScanBarcode className="h-5 w-5 md:h-6 md:w-6" />
              </div>
              <h3 className="min-w-0 flex-1 font-display text-lg leading-tight font-extrabold tracking-tight text-[#0B1220] md:mt-3.5 md:w-full md:text-xl">
                Stock Details
              </h3>
            </div>

            <div className="flex shrink-0 items-center justify-end text-sm font-bold text-[#0B63B8] md:hidden">
              <ArrowRight className="h-5 w-5 transition-transform duration-150 group-hover:translate-x-1" />
            </div>
          </div>

          <div className="min-w-0 w-full md:mt-2 md:flex-1">
            <p
              className={`text-xs leading-snug text-slate-600 md:leading-relaxed ${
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

          <div className="hidden shrink-0 items-center justify-between border-t border-slate-100 pt-3.5 text-sm font-bold text-[#0B63B8] md:mt-4 md:flex">
            <span className="whitespace-nowrap">Open scanner</span>
            <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1" />
          </div>
        </button>

        {/* Tile 2: Stock Receipt & Expiry date */}
        <button
          type="button"
          onClick={onOpenReceiving}
          className="group flex h-full min-h-0 flex-col justify-center gap-1.5 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-left transition-all duration-150 hover:border-[#8C4A0B]/50 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C8161D] active:scale-[0.99] md:min-h-[300px] md:items-stretch md:justify-between md:gap-0 md:p-6"
        >
          <div className="flex w-full items-center justify-between gap-2.5 md:flex-col md:items-start md:gap-0">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 md:w-full md:flex-col md:items-start md:gap-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FFF7DA] text-[#8C4A0B] md:h-12 md:w-12">
                <PackagePlus className="h-5 w-5 md:h-6 md:w-6" />
              </div>
              <h3 className="min-w-0 flex-1 font-display text-lg leading-tight font-extrabold tracking-tight text-[#0B1220] md:mt-3.5 md:w-full md:text-xl">
                Stock Receipt &amp; Expiry date
              </h3>
            </div>

            <div className="flex shrink-0 items-center justify-end text-sm font-bold text-[#8C4A0B] md:hidden">
              <ArrowRight className="h-5 w-5 transition-transform duration-150 group-hover:translate-x-1" />
            </div>
          </div>

          <div className="min-w-0 w-full md:mt-2 md:flex-1">
            <p
              className={`text-xs leading-snug text-slate-600 md:leading-relaxed ${
                clampDescriptions ? 'line-clamp-2 md:line-clamp-none' : ''
              }`}
            >
              Select department once, scan received items, and record no. of cartons, qty, and
              expiry date.
            </p>
          </div>

          <div className="hidden shrink-0 items-center justify-between border-t border-slate-100 pt-3.5 text-sm font-bold text-[#8C4A0B] md:mt-4 md:flex">
            <span className="whitespace-nowrap">Receive stock</span>
            <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1" />
          </div>
        </button>

        {/* Tile 3: Generate Report */}
        <button
          type="button"
          onClick={onOpenReports}
          className="group flex h-full min-h-0 flex-col justify-center gap-1 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-left transition-all duration-150 hover:border-[#0F8A4B]/50 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C8161D] active:scale-[0.99] md:min-h-[300px] md:items-stretch md:justify-between md:gap-0 md:p-6"
        >
          <div className="flex w-full items-center justify-between gap-2.5 md:flex-col md:items-start md:gap-0">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 md:w-full md:flex-col md:items-start md:gap-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EEFAF2] text-[#0F8A4B] md:h-12 md:w-12">
                <FileSpreadsheet className="h-5 w-5 md:h-6 md:w-6" />
              </div>
              <h3 className="min-w-0 flex-1 font-display text-lg leading-tight font-extrabold tracking-tight text-[#0B1220] md:mt-3.5 md:w-full md:text-xl">
                Generate Report
              </h3>
            </div>

            <div className="flex shrink-0 items-center justify-end text-sm font-bold text-[#0F8A4B] md:hidden">
              <ArrowRight className="h-5 w-5 transition-transform duration-150 group-hover:translate-x-1" />
            </div>
          </div>

          <div className="min-w-0 w-full md:mt-2 md:flex-1">
            <p
              className={`text-xs leading-snug text-slate-600 md:leading-relaxed ${
                clampDescriptions ? 'line-clamp-2 md:line-clamp-none' : ''
              }`}
            >
              Track expired or close-to-expiry items by date range and see when stock was received.
            </p>
            {receiptsCount > 0 && (
              <p className="mt-0.5 truncate font-mono text-xs font-semibold text-slate-500 md:mt-2">
                {receiptsCount} {receiptsCount === 1 ? 'receipt' : 'receipts'}
                {expiringSoonCount > 0 ? ` · ${expiringSoonCount} expiring soon` : ''}
              </p>
            )}
          </div>

          <div className="hidden shrink-0 items-center justify-between border-t border-slate-100 pt-3.5 text-sm font-bold text-[#0F8A4B] md:mt-4 md:flex">
            <span className="whitespace-nowrap">View reports</span>
            <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1" />
          </div>
        </button>
      </section>
    </div>
  );
}
