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
    title: 'Sign In to the App',
    badge: 'Getting Started',
    badgeColor: 'bg-[#FFF5F5] text-[#C8161D] border-[#C8161D]/20',
    image: '/guide/01-signin.png',
    summary:
      'Open Demaadi and log in with your company email or username and password when you have internet.',
    bullets: [
      'Type your email or username and password, then tap the red Sign In button.',
      'Tap Forgot password? if you need an administrator to reset your password.',
      'Use the - T 1x + control in the top bar anytime to make text bigger (up to 20x).',
    ],
  },
  {
    step: '2',
    title: 'Sign In Without Internet (Offline Mode)',
    badge: 'Offline Access',
    badgeColor: 'bg-[#EAF5FF] text-[#0B63B8] border-[#0B63B8]/25',
    image: '/guide/02-offline-signin.png',
    summary:
      'Every staff member can sign in and keep working even when mobile data or Wi-Fi is off.',
    bullets: [
      'Tap Offline Mode Sign-In (or the blue Continue in Offline Mode banner).',
      'Enter your Username or Email, Full Name, and select your Shop / Branch.',
      'Tap Enter Offline Mode to check prices, record stock receipts, and inspect saved reports offline.',
    ],
  },
  {
    step: '3',
    title: 'Create a New Account (Trial Version)',
    badge: 'New Users',
    badgeColor: 'bg-[#FFF7DA] text-[#8C4A0B] border-amber-300',
    image: '/guide/03-signup-trial.png',
    summary:
      'New staff members can request an account right from their phone and start with full Trial Version access.',
    bullets: [
      'Open the Sign Up tab and read the blue Trial Version notice.',
      'Fill in your Full Name, Email, Shop / Branch, and a password (8+ characters).',
      'Tick the Trial Version checkbox and tap Sign Up so an administrator can approve your account.',
    ],
  },
  {
    step: '4',
    title: 'Home Screen & Colour-Coded Tiles',
    badge: 'Main Menu',
    badgeColor: 'bg-[#EEFAF2] text-[#0F8A4B] border-emerald-300',
    image: '/guide/04-landing.png',
    summary:
      'The home menu uses three clear colour shades so you can jump straight to the task you need.',
    bullets: [
      'Blue Tile — Stock Details: Check selling prices, promo prices, and shop/warehouse stock.',
      'Amber Tile — Stock Receipt & Expiry date: Record deliveries and monitor Next 7 days / Next 14 days alerts.',
      'Green Tile — Generate Report: Filter all 83,000+ expiry register lots and export PDF, Excel, or CSV.',
    ],
  },
  {
    step: '5',
    title: 'Check Prices & Stock (Stock Details)',
    badge: 'Price & Stock Check',
    badgeColor: 'bg-[#EAF5FF] text-[#0B63B8] border-[#0B63B8]/25',
    image: '/guide/05-stock-details.png',
    summary:
      'Scan a barcode with your phone camera or enter an item code to view prices and quantities immediately.',
    bullets: [
      'Tap Enable Viewfinder (or the red Scan button) to scan barcodes when online.',
      'Or type an Item Code or Barcode (for example 134464) and tap Lookup (works online and offline).',
      'Check Selling Price (GH₵), Promo Price, Shop Stock Qty, Warehouse Stock Qty, and Pack Size.',
    ],
  },
  {
    step: '6',
    title: 'Record Deliveries & Expiry Dates',
    badge: 'Stock Receiving',
    badgeColor: 'bg-[#FFF7DA] text-[#8C4A0B] border-amber-300',
    image: '/guide/06-stock-receiving.png',
    summary:
      'Log arriving deliveries quickly so short-dated or expired stock is flagged early.',
    bullets: [
      'Pick your Department (for example CONSUMABLE) once at the top of the card.',
      'Scan or enter an Item Code (or tap By Name to search by product name).',
      'Confirm Date Received, Expiry Date, and No. of Cartons, then tap Save as Draft or Save Permanently.',
    ],
  },
  {
    step: '7',
    title: 'Expiry Register Filters & Exports',
    badge: '83,000+ Lots',
    badgeColor: 'bg-[#FFF5F5] text-[#C8161D] border-[#C8161D]/20',
    image: '/guide/07-reports-register.png',
    summary:
      'Filter the company expiry register using any single filter or a combination of filters, then export to PDF, Excel, or CSV.',
    bullets: [
      'Combine Stores, Zones, Departments, Groups, Sub Groups, and Sort Order in any combination.',
      'Use quick buttons (Expired, 1 Day, 7 days, 14 days, 30 days, This Month) or exact date filters.',
      'Tap PDF, Excel, or CSV at the top to save or print the filtered report.',
    ],
  },
  {
    step: '8',
    title: 'Store Expiry & Stock Receipt Reports',
    badge: 'Branch Reports',
    badgeColor: 'bg-[#EEFAF2] text-[#0F8A4B] border-emerald-300',
    image: '/guide/08-reports-store.png',
    summary:
      'Review branch deliveries and store-level expiry alerts recorded directly by your team.',
    bullets: [
      'Switch to Store Expiry or Stock Receipts tabs at the top of Generate Report.',
      'Filter and combine Stores, Zones, Departments, Groups, Sub Groups, and Sort Order.',
      'Review Total Cartons, Total Qty, Expired Qty, and Close <=30 days totals, or export PDF / Excel / CSV.',
    ],
  },
  {
    step: '9',
    title: 'Profile, Text Size & Offline Status',
    badge: 'Settings',
    badgeColor: 'bg-[#EAF5FF] text-[#0B63B8] border-[#0B63B8]/25',
    image: '/guide/09-profile-settings.png',
    summary:
      'Check your personal branch statistics, adjust display text size, or update your password.',
    bullets: [
      'Tap the person icon in the top red bar to open Summary, Lookups, and Edit / Pass tabs.',
      'Change Display Settings (Text Size 0.5x to 20x) to make all screens easier to read.',
      'Verify how many items are cached offline at the bottom before tapping Sign Out.',
    ],
  },
  {
    step: '10',
    title: 'Price Database & Offline Sync',
    badge: 'Database & Sync',
    badgeColor: 'bg-[#FFF7DA] text-[#8C4A0B] border-amber-300',
    image: '/guide/10-database-sync.png',
    summary:
      'Keep both the internal price catalog and the company expiry register updated for fast offline use.',
    bullets: [
      'Tap the database cylinder icon in the top bar and hit Sync to refresh prices and barcodes.',
      'Tap Install App to add Demaadi to your phone home screen for one-tap offline opening.',
      'Admins can upload fresh Expiry CSV files and staff can tap Sync Offline Copy anytime.',
    ],
  },
  {
    step: '11',
    title: 'Admin User & Store Control',
    badge: 'Administrators',
    badgeColor: 'bg-[#FFF5F5] text-[#C8161D] border-[#C8161D]/20',
    image: '/guide/11-admin-users.png',
    summary:
      'Administrators can approve new staff accounts, unlock accounts after payment, and check store devices.',
    bullets: [
      'Tap the shield icon in the top bar (yellow badge shows pending approvals or resets).',
      'Filter users by shop or status (Pending, Approved, Suspended) to approve or edit access.',
      'Use Reset to help staff recover passwords or Share / Copy to invite new branch staff.',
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
              <h2 id="demaadi-guide-title" className="truncate font-display text-lg font-extrabold sm:text-xl">
                Demaadi Simple User Guide
              </h2>
              <p className="truncate text-sm text-white/90">
                Plain step-by-step instructions using real app screens
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <a
              href="/demaadi-user-guide.pdf"
              download="Demaadi-User-Guide.pdf"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#FCD223] px-3.5 py-2 text-sm font-extrabold text-[#0B1220] shadow-xs transition-colors hover:bg-[#f2c60d]"
            >
              <Download className="h-4 w-4 shrink-0" />
              <span>Download PDF</span>
            </a>

            <a
              href="/demaadi-user-guide.pdf"
              target="_blank"
              rel="noopener noreferrer"
              className="hidden items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-sm font-bold text-white transition-colors hover:bg-white/25 sm:inline-flex"
            >
              <ExternalLink className="h-4 w-4 shrink-0" />
              <span>Open PDF</span>
            </a>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close user guide"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Pictorial Steps */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto bg-[#F6F7F9] p-3.5 sm:p-5">
          {/* Quick Summary Strip */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
            <p className="text-sm font-extrabold tracking-wide text-[#C8161D] uppercase">
              Quick Start Workflow
            </p>
            <div className="mt-2.5 grid grid-cols-1 gap-2.5 text-sm font-semibold text-slate-800 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl bg-slate-50 px-3.5 py-2.5">
                1. Sign in online or tap Offline Mode Sign-In
              </div>
              <div className="rounded-xl bg-slate-50 px-3.5 py-2.5">
                2. Open Stock Details or Stock Receipt
              </div>
              <div className="rounded-xl bg-slate-50 px-3.5 py-2.5">
                3. Scan barcode or type item code
              </div>
              <div className="rounded-xl bg-slate-50 px-3.5 py-2.5">
                4. Filter expiry &amp; export PDF, Excel, or CSV
              </div>
            </div>
          </div>

          {GUIDE_STEPS.map((item) => (
            <article
              key={item.step}
              className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs"
            >
              <div className="grid gap-4 p-4 sm:grid-cols-12 sm:items-center sm:p-5">
                {/* Screenshot */}
                <div className="sm:col-span-5">
                  <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-100 p-2 shadow-inner">
                    <img
                      src={item.image}
                      alt={`${item.title} interface screenshot`}
                      loading="lazy"
                      className="mx-auto max-h-[360px] w-auto rounded-lg object-contain"
                    />
                  </div>
                </div>

                {/* Plain-language Instructions */}
                <div className="space-y-3 sm:col-span-7">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#C8161D] text-sm font-extrabold text-white">
                      {item.step}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-lg border px-2.5 py-1 text-xs font-bold ${item.badgeColor}`}
                    >
                      {item.badge}
                    </span>
                  </div>

                  <h3 className="font-display text-xl font-extrabold tracking-tight text-[#0B1220]">
                    {item.title}
                  </h3>

                  <p className="text-base leading-relaxed text-slate-700">{item.summary}</p>

                  <ul className="space-y-2 pt-1 text-[15px] leading-relaxed text-slate-800">
                    {item.bullets.map((bullet, idx) => (
                      <li key={idx} className="flex items-start gap-2.5">
                        <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-[#0B63B8]" />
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
