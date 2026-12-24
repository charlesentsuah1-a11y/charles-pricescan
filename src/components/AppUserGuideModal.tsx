import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  BookOpen,
  Download,
  ExternalLink,
  Filter,
  Hash,
  Layers,
  Palette,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {useEffect, useState} from 'react';
import {APP_THEMES} from '../utils/appTheme.ts';

interface AppUserGuideModalProps {
  onClose: () => void;
}

interface GuidePage {
  id: number;
  shortTitle: string;
  title: string;
  subtitle: string;
  shots: Array<{src: string; label: string; tip: string}>;
  highlights: Array<{
    title: string;
    detail: string;
    tone: string;
    icon: 'palette' | 'hash' | 'search' | 'alert' | 'filter' | 'layers' | 'bell' | 'sync' | 'shield';
  }>;
  showThemes?: boolean;
  flowSteps?: string[];
}

const GUIDE_PAGES: GuidePage[] = [
  {
    id: 1,
    shortTitle: '1. Start & Themes',
    title: 'Sign In, Home Tiles & 9 Themes',
    subtitle: 'Open online or offline, then personalize Demaadi with your favorite color palette.',
    shots: [
      {
        src: '/guide/01-signin.png',
        label: 'Sign In Screen',
        tip: 'Use email/username or tap Offline Mode when mobile data is off.',
      },
      {
        src: '/guide/04-landing.png',
        label: 'Home Menu',
        tip: 'Tap Stock Details, Stock Receipt & Expiry, or Generate Report.',
      },
    ],
    highlights: [
      {
        icon: 'palette',
        title: '9 App-Wide Themes',
        detail: 'Blue, Green, Brown, Black, Red Velvet, Wine, Violet, Orange & Gold across every screen.',
        tone: 'border-[var(--theme-accent-border)] bg-[var(--theme-accent-soft)]',
      },
      {
        icon: 'shield',
        title: 'Online & Offline Ready',
        detail: 'Cached prices and expiry batches keep working even without internet.',
        tone: 'border-emerald-200 bg-emerald-50/70',
      },
    ],
    showThemes: true,
    flowSteps: ['Sign In (Online / Offline)', 'Pick a Theme', 'Tap a Home Tile'],
  },
  {
    id: 2,
    shortTitle: '2. Lookup & Receipt',
    title: 'Fast Lookup, By Code & Clearance Alerts',
    subtitle: 'Find items instantly and see when Reduced to Clear prices return to normal.',
    shots: [
      {
        src: '/guide/05-stock-details.png',
        label: 'Stock Details',
        tip: 'Scan barcode or type code to view price, promo & Reduced to Clear alerts.',
      },
      {
        src: '/guide/06-stock-receiving.png',
        label: 'Stock Receipt & Expiry',
        tip: 'Use By Name or the new By Code button right beside Reports →.',
      },
    ],
    highlights: [
      {
        icon: 'hash',
        title: 'New "By Code" Button',
        detail: 'Tap By Code in Stock Receipt to type an item code and select matches fast.',
        tone: 'border-[var(--theme-accent-border)] bg-[var(--theme-accent-soft)]',
      },
      {
        icon: 'search',
        title: 'By Name Search',
        detail: 'Not sure of the code? Tap By Name to search by product description.',
        tone: 'border-sky-200 bg-sky-50/70',
      },
      {
        icon: 'alert',
        title: 'Reduced to Clear Alerts',
        detail: 'Flags clearance items and shows the exact date normal price resumes.',
        tone: 'border-amber-300 bg-amber-50/80',
      },
    ],
    flowSteps: ['Scan / By Code / By Name', 'Check Resume Date', 'Save Draft or Log'],
  },
  {
    id: 3,
    shortTitle: '3. Smart Reports',
    title: 'Guided Reports, Departments & Promo Alerts',
    subtitle: 'Build accurate reports faster with interactive filter suggestions and grouped departments.',
    shots: [
      {
        src: '/guide/07-reports-register.png',
        label: 'Expiry Register Reports',
        tip: 'Filter 83,000+ lots and export clean PDF, Excel, or CSV files.',
      },
      {
        src: '/guide/08-reports-store.png',
        label: 'Promo & Store Reports',
        tip: 'Review Ending/Ended (3d), Ended Past 7 Days, and Reduced to Clear.',
      },
    ],
    highlights: [
      {
        icon: 'layers',
        title: 'Main Department Grouping',
        detail: 'Sub-areas (e.g. Bakery, Beverages) roll up under their Main Dept like SUPERMARKET.',
        tone: 'border-[var(--theme-accent-border)] bg-[var(--theme-accent-soft)]',
      },
      {
        icon: 'filter',
        title: 'Guided Next Filter',
        detail: 'One-tap suggestions point you to the best next filter for your report.',
        tone: 'border-sky-200 bg-sky-50/70',
      },
      {
        icon: 'bell',
        title: '3-Day Alert · 7-Day Report',
        detail: 'Ended promo alerts stay 3 days. Promo Report covers all ended promos from Past 7 Days.',
        tone: 'border-rose-200 bg-rose-50/70',
      },
    ],
    flowSteps: ['Pick Report Type', 'Follow Next-Filter Hint', 'Group by Main Dept', 'Export'],
  },
  {
    id: 4,
    shortTitle: '4. Sync & Privacy',
    title: 'Daily Auto-Sync, Exact % & Zero Footprint',
    subtitle: 'Fresh data automatically after 00:00 GMT with private, clean lookups and sync.',
    shots: [
      {
        src: '/guide/10-database-sync.png',
        label: 'Database & Sync',
        tip: 'Shows exact % progress (never falsely 100%) and pulls missing live items.',
      },
      {
        src: '/guide/09-profile-settings.png',
        label: 'Profile & Themes',
        tip: 'Switch among the 9 themes and adjust text size anytime.',
      },
      {
        src: '/guide/11-admin-users.png',
        label: 'Admin Controls',
        tip: 'Manage staff approvals, resets, and branch access.',
      },
    ],
    highlights: [
      {
        icon: 'sync',
        title: 'Auto-Sync After 00:00 GMT',
        detail: 'Runs automatically on your first visit each day and adds missing live catalog items.',
        tone: 'border-emerald-200 bg-emerald-50/70',
      },
      {
        icon: 'hash',
        title: 'Exact Percentage',
        detail: 'Displays precise progress like 94.3% — only shows 100% when every item completes.',
        tone: 'border-sky-200 bg-sky-50/70',
      },
      {
        icon: 'shield',
        title: 'Zero Footprint',
        detail: 'Lookups and sync leave no last-item history, user tags, or device IDs.',
        tone: 'border-[var(--theme-accent-border)] bg-[var(--theme-accent-soft)]',
      },
    ],
    flowSteps: ['First Open After 00:00 GMT', 'Sync Missing Items', 'Exact % Complete'],
  },
];

function GuideIcon({name}: {name: GuidePage['highlights'][number]['icon']}) {
  const cls = 'h-4 w-4 shrink-0 text-[var(--theme-accent)]';
  switch (name) {
    case 'palette':
      return <Palette className={cls} />;
    case 'hash':
      return <Hash className={cls} />;
    case 'search':
      return <Search className={cls} />;
    case 'alert':
      return <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />;
    case 'filter':
      return <Filter className={cls} />;
    case 'layers':
      return <Layers className={cls} />;
    case 'bell':
      return <Bell className="h-4 w-4 shrink-0 text-rose-700" />;
    case 'sync':
      return <RefreshCw className="h-4 w-4 shrink-0 text-emerald-700" />;
    default:
      return <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" />;
  }
}

export function AppUserGuideModal({onClose}: AppUserGuideModalProps) {
  const [pageIdx, setPageIdx] = useState(0);
  const [viewAll, setViewAll] = useState(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (!viewAll && e.key === 'ArrowRight') {
        setPageIdx((i) => Math.min(GUIDE_PAGES.length - 1, i + 1));
      } else if (!viewAll && e.key === 'ArrowLeft') {
        setPageIdx((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, viewAll]);

  const pagesToShow = viewAll ? GUIDE_PAGES : [GUIDE_PAGES[pageIdx]];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="demaadi-guide-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-2 backdrop-blur-[2px] sm:p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Themed Header */}
        <div className="theme-header-surface flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-3 text-[var(--theme-header-ink)] sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15">
              <BookOpen className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 id="demaadi-guide-title" className="truncate font-display text-lg font-extrabold">
                Demaadi Visual App Guide
              </h2>
              <p className="truncate text-xs opacity-90">
                4 short picture pages · Easy to read at a glance
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setViewAll((v) => !v)}
              className="rounded-xl bg-white/15 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-white/25 whitespace-nowrap"
            >
              {viewAll ? 'Page View' : 'All 4 Pages'}
            </button>
            <a
              href="/demaadi-user-guide.pdf"
              download="Demaadi-User-Guide.pdf"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#FCD223] px-3 py-1.5 text-xs font-extrabold text-[#0B1220] hover:bg-[#f2c60d] whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">PDF</span>
            </a>
            <a
              href="/demaadi-user-guide.pdf"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open PDF guide"
              className="hidden h-8 w-8 items-center justify-center rounded-xl bg-white/15 text-white hover:bg-white/25 sm:inline-flex"
            >
              <ExternalLink className="h-4 w-4" />
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close user guide"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Page Tabs */}
        {!viewAll && (
          <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50 px-3 py-2 sm:px-5">
            {GUIDE_PAGES.map((p, idx) => {
              const active = idx === pageIdx;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPageIdx(idx)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-extrabold transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'theme-accent-btn shadow-xs'
                      : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {p.shortTitle}
                </button>
              );
            })}
          </div>
        )}

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-[var(--theme-workspace)] p-3.5 sm:p-5">
          {pagesToShow.map((page) => (
            <section
              key={page.id}
              className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs sm:p-5"
            >
              {/* Title + Page Badge */}
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <span className="text-[11px] font-extrabold tracking-wide text-[var(--theme-accent)] uppercase">
                    Page {page.id} of {GUIDE_PAGES.length}
                  </span>
                  <h3 className="font-display text-xl font-black text-slate-900">{page.title}</h3>
                  <p className="mt-0.5 text-xs font-medium text-slate-600">{page.subtitle}</p>
                </div>
              </div>

              {/* Flow Strip */}
              {page.flowSteps && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {page.flowSteps.map((step, i) => (
                    <div key={step} className="flex items-center gap-1.5">
                      <span className="rounded-lg bg-[var(--theme-accent-soft)] px-2.5 py-1 text-xs font-bold text-[var(--theme-accent-ink)]">
                        {i + 1}. {step}
                      </span>
                      {i < page.flowSteps!.length - 1 && (
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Highlights Grid */}
              <div
                className={`grid gap-2.5 ${
                  page.highlights.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3'
                }`}
              >
                {page.highlights.map((h) => (
                  <div key={h.title} className={`rounded-xl border p-3 ${h.tone}`}>
                    <div className="flex items-center gap-2">
                      <GuideIcon name={h.icon} />
                      <h4 className="text-xs font-extrabold text-slate-900">{h.title}</h4>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-slate-700">{h.detail}</p>
                  </div>
                ))}
              </div>

              {/* Theme Swatches on Page 1 */}
              {page.showThemes && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <p className="mb-2 text-[11px] font-extrabold tracking-wide text-slate-600 uppercase">
                    Available Theme Palettes
                  </p>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-9">
                    {APP_THEMES.map((t) => (
                      <div
                        key={t.id}
                        className="rounded-lg border border-slate-200 bg-white p-1.5 text-center"
                      >
                        <div className="flex h-4 overflow-hidden rounded">
                          {t.swatches.map((hex, i) => (
                            <span key={`${t.id}-${i}`} className="flex-1" style={{backgroundColor: hex}} />
                          ))}
                        </div>
                        <p className="mt-1 truncate text-[10px] font-bold text-slate-700">
                          {t.name}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Real Screenshots Grid */}
              <div
                className={`grid gap-3 ${
                  page.shots.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
                }`}
              >
                {page.shots.map((shot) => (
                  <figure
                    key={shot.src}
                    className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50"
                  >
                    <div className="bg-slate-100 p-2">
                      <img
                        src={shot.src}
                        alt={shot.label}
                        loading="lazy"
                        className="mx-auto max-h-[270px] w-auto rounded-lg object-contain shadow-xs"
                      />
                    </div>
                    <figcaption className="border-t border-slate-200 bg-white px-3 py-2">
                      <p className="text-xs font-extrabold text-slate-900">{shot.label}</p>
                      <p className="mt-0.5 text-[11px] text-slate-600">{shot.tip}</p>
                    </figcaption>
                  </figure>
                ))}
              </div>
            </section>
          ))}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 bg-white px-4 py-2.5 sm:px-5">
          {!viewAll ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pageIdx === 0}
                onClick={() => setPageIdx((i) => Math.max(0, i - 1))}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Prev</span>
              </button>
              <span className="font-mono text-xs font-bold text-slate-600 tabular-nums">
                {pageIdx + 1} / {GUIDE_PAGES.length}
              </span>
              <button
                type="button"
                disabled={pageIdx === GUIDE_PAGES.length - 1}
                onClick={() => setPageIdx((i) => Math.min(GUIDE_PAGES.length - 1, i + 1))}
                className="theme-accent-btn inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-bold disabled:opacity-40"
              >
                <span>Next</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <span className="text-xs font-semibold text-slate-500">
              Showing all {GUIDE_PAGES.length} visual pages
            </span>
          )}

          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-300 bg-white px-4 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-50"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
