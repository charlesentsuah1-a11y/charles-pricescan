import {BookOpen, Download, ExternalLink, X} from 'lucide-react';
import {useEffect} from 'react';

interface AppUserGuideModalProps {
  onClose: () => void;
}

interface GuideStep {
  step: string;
  title: string;
  badge: string;
  badgeColor: string;
  image: string;
  summary: string;
  bullets: string[];
}

const GUIDE_STEPS: GuideStep[] = [
  {
    step: '1',
    title: 'Sign In to Your Store Account',
    badge: 'Access & Offline Ready',
    badgeColor: 'bg-[#FFF5F5] text-[#C8161D] border-[#C8161D]/20',
    image: '/guide/01-signin.png',
    summary:
      'Open Demaadi and sign in using your staff email or username and password. Once signed in online, you can keep scanning even without internet.',
    bullets: [
      'Enter your email or username and password, then tap Sign In.',
      'Use the top - T + buttons anytime to adjust text size from 0.5x to 20x.',
      'Tap Forgot Password / Recover Account if you need admin help resetting access.',
    ],
  },
  {
    step: '2',
    title: 'New Staff: 30-Day Free Trial Sign Up',
    badge: 'Registration',
    badgeColor: 'bg-[#FFF7DA] text-[#8C4A0B] border-amber-300',
    image: '/guide/02-signup-trial.png',
    summary:
      'New staff members can request an account under the 30-day free trial from the Sign Up tab.',
    bullets: [
      'Read the 30-day free trial notice and select your assigned store branch.',
      'Tick the mandatory trial terms checkbox before tapping Create Account.',
      'Your administrator approves your account so you can sign in and access all features.',
    ],
  },
  {
    step: '3',
    title: 'Home Dashboard & Expiry Alerts',
    badge: 'Main Menu',
    badgeColor: 'bg-[#EAF5FF] text-[#0B63B8] border-[#0B63B8]/25',
    image: '/guide/03-landing.png',
    summary:
      'Choose one of three main operations from the home screen or tap a quick expiry alert badge.',
    bullets: [
      'Stock Details: Scan barcodes (online) or type item codes (online/offline) to check prices and stock.',
      'Stock Receipt & Expiry date: Record deliveries and monitor live Next 7d and Next 14d expiry alerts.',
      'Generate Report: Filter expired/expiring items or review received deliveries.',
    ],
  },
  {
    step: '4',
    title: 'Stock Details (Price & Live Stock Check)',
    badge: 'Scanner & Lookup',
    badgeColor: 'bg-[#EAF5FF] text-[#0B63B8] border-[#0B63B8]/25',
    image: '/guide/04-stock-details.png',
    summary:
      'Point your camera at a barcode or type an item code to view selling price, promo price, and live warehouse/shop stock.',
    bullets: [
      'Tap Scan (red button) to open the camera scanner, or type a code and tap Lookup.',
      'Green Selling Price, Blue Promo Price, and Warehouse/Shop stock cards update instantly.',
      'Tap Clear (yellow button) before starting your next lookup.',
    ],
  },
  {
    step: '5',
    title: 'Stock Receipt & Expiry Date Entry',
    badge: 'Receiving Stock',
    badgeColor: 'bg-[#FFF7DA] text-[#8C4A0B] border-amber-300',
    image: '/guide/05-stock-receiving.png',
    summary:
      'Select your department once for the batch, scan or search items by name, and log cartons, quantities, and expiry dates.',
    bullets: [
      'Pick your Dept once at the top (tap Lock/Unlock if you want to keep it fixed).',
      'Scan a barcode, enter a code, or tap By Name to search the catalog.',
      'Enter Cartons, Qty, and Expiry Date, then save directly or queue in Drafts and tap Save All.',
    ],
  },
  {
    step: '6',
    title: 'Expiry & Stock Receipt Reports',
    badge: 'Reports & Export',
    badgeColor: 'bg-[#EEFAF2] text-[#0F8A4B] border-emerald-300',
    image: '/guide/06-reports.png',
    summary:
      'Track expired or close-to-expiry items and review delivery history across dates and departments.',
    bullets: [
      'Use one-tap presets: Expired, 1 Day, 7 Days, Close to Expiry (14d), 30 Days, or This Month.',
      'Switch to the Stock Receipt Report tab to check items received within any date range.',
      'Tap Export CSV to download a spreadsheet copy for store records.',
    ],
  },
  {
    step: '7',
    title: 'Profile, Display Size & Offline Catalog',
    badge: 'Settings',
    badgeColor: 'bg-slate-100 text-slate-700 border-slate-300',
    image: '/guide/07-profile-settings.png',
    summary:
      'Manage your account details, default display text size, password, and offline database status in Profile.',
    bullets: [
      'Check your store branch and remaining 30-day free trial status at the top.',
      'Adjust Display Settings (Text Size) between 0.5x and 20x anytime.',
      'View offline stored items and barcodes synced for offline shop lookups.',
    ],
  },
];

export function AppUserGuideModal({onClose}: AppUserGuideModalProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="demaadi-guide-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-2 backdrop-blur-[2px] sm:p-5"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-[#C8161D] px-3.5 py-3 text-white sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15">
              <BookOpen className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 id="demaadi-guide-title" className="truncate font-display text-base font-extrabold sm:text-lg">
                Demaadi Pictorial User Guide
              </h2>
              <p className="truncate text-xs text-white/85">
                Visual step-by-step guide using real app screens
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <a
              href="/demaadi-user-guide.pdf"
              download="Demaadi-User-Guide.pdf"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#FCD223] px-3 py-1.5 text-xs font-extrabold text-[#0B1220] shadow-xs transition-colors hover:bg-[#f2c60d] sm:px-3.5 sm:py-2 sm:text-sm"
            >
              <Download className="h-4 w-4 shrink-0" />
              <span>Download PDF</span>
            </a>

            <a
              href="/demaadi-user-guide.pdf"
              target="_blank"
              rel="noopener noreferrer"
              className="hidden items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-white/25 sm:inline-flex"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              <span>Open PDF</span>
            </a>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close user guide"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 sm:h-9 sm:w-9"
            >
              <X className="h-4 w-4 sm:h-5 sm:w-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Pictorial Steps */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-[#F6F7F9] p-3 sm:space-y-5 sm:p-5">
          {/* Quick Summary Strip */}
          <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs sm:p-4">
            <p className="text-xs font-extrabold tracking-wide text-[#C8161D] uppercase">
              Quick Start Workflow
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs font-semibold text-slate-700 sm:grid-cols-4">
              <div className="rounded-xl bg-slate-50 px-3 py-2">
                1. Sign in or start 30-day trial
              </div>
              <div className="rounded-xl bg-slate-50 px-3 py-2">
                2. Pick Stock Details or Receiving
              </div>
              <div className="rounded-xl bg-slate-50 px-3 py-2">
                3. Scan barcode or enter item code
              </div>
              <div className="rounded-xl bg-slate-50 px-3 py-2">
                4. Track 7d/14d expiry &amp; export CSV
              </div>
            </div>
          </div>

          {GUIDE_STEPS.map((item) => (
            <article
              key={item.step}
              className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs"
            >
              <div className="grid gap-4 p-3.5 sm:grid-cols-12 sm:items-center sm:p-5">
                {/* Screenshot */}
                <div className="sm:col-span-5">
                  <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-100 p-1.5 shadow-inner">
                    <img
                      src={item.image}
                      alt={`${item.title} interface screenshot`}
                      loading="lazy"
                      className="mx-auto max-h-[340px] w-auto rounded-lg object-contain"
                    />
                  </div>
                </div>

                {/* Plain-language Instructions */}
                <div className="space-y-2.5 sm:col-span-7">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#C8161D] text-xs font-extrabold text-white">
                      {item.step}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-lg border px-2 py-0.5 text-[11px] font-bold ${item.badgeColor}`}
                    >
                      {item.badge}
                    </span>
                  </div>

                  <h3 className="font-display text-lg font-extrabold tracking-tight text-[#0B1220]">
                    {item.title}
                  </h3>

                  <p className="text-sm leading-relaxed text-slate-600">{item.summary}</p>

                  <ul className="space-y-1.5 pt-1 text-xs leading-relaxed text-slate-700 sm:text-sm">
                    {item.bullets.map((bullet, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#0B63B8]" />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </article>
          ))}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 bg-white px-4 py-2.5 sm:px-5">
          <span className="text-xs font-medium text-slate-500">
            Save the PDF to view or print anytime offline.
          </span>
          <div className="flex items-center gap-2">
            <a
              href="/demaadi-user-guide.pdf"
              download="Demaadi-User-Guide.pdf"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#C8161D] px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-[#a91218]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download PDF</span>
            </a>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 transition-colors hover:bg-slate-50"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
