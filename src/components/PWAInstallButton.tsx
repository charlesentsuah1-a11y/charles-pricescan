import {useEffect, useState} from 'react';
import {Check, Download, Laptop, Share, Share2, Smartphone, X} from 'lucide-react';
import {type DevicePlatform, usePWAInstall} from '../hooks/usePWAInstall.ts';

interface PWAInstallButtonProps {
  compact?: boolean;
  label?: string;
}

type GuideTab = 'android' | 'ios' | 'windows';

function platformToTab(platform: DevicePlatform): GuideTab {
  if (platform === 'ios') return 'ios';
  if (platform === 'android') return 'android';
  return 'windows';
}

export function PWAInstallButton({compact = false, label}: PWAInstallButtonProps) {
  const {isInstallable, isInstalled, platform, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [activeTab, setActiveTab] = useState<GuideTab>(() => platformToTab(platform));
  const [sharedApp, setSharedApp] = useState(false);

  useEffect(() => {
    setActiveTab(platformToTab(platform));
  }, [platform]);

  const handleAction = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (!accepted) {
        setShowGuide(true);
      }
      return;
    }
    setActiveTab(platformToTab(platform));
    setShowGuide(true);
  };

  const handleShareApk = async () => {
    const appOrigin =
      typeof window !== 'undefined' ? window.location.origin : 'https://charles-pricescan.vercel.app';
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Demaadi App (APK / Install)',
          text: 'Install Demaadi Retail & Inventory App on Android, iOS, or Windows for online and offline stock & expiry tracking.',
          url: appOrigin,
        });
        setSharedApp(true);
        window.setTimeout(() => setSharedApp(false), 2500);
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }
    try {
      await navigator.clipboard.writeText(appOrigin);
      setSharedApp(true);
      window.setTimeout(() => setSharedApp(false), 2500);
    } catch {
      setShowGuide(true);
    }
  };

  const buttonLabel =
    label ||
    (isInstalled
      ? 'Share App APK'
      : isInstallable
        ? 'Install / Share App'
        : platform === 'ios'
          ? 'Install / Share App'
          : platform === 'windows'
            ? 'Install / Share App'
            : platform === 'android'
              ? 'Android APK / Share'
              : 'Install / Share App');

  return (
    <>
      {compact ? (
        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <button
            type="button"
            onClick={() => void handleShareApk()}
            aria-label="Share App APK"
            title="Share App APK"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 sm:w-9"
          >
            {sharedApp ? (
              <Check className="h-3.5 w-3.5 shrink-0 text-[#FCD223] sm:h-4 sm:w-4" />
            ) : (
              <Share2 className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
            )}
          </button>
          {!isInstalled && (
            <button
              type="button"
              onClick={() => void handleAction()}
              aria-label={buttonLabel}
              title={buttonLabel}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 sm:w-9"
            >
              <Download className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {!isInstalled && (
            <button
              type="button"
              onClick={() => void handleAction()}
              aria-label={buttonLabel}
              title={buttonLabel}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#C8161D] px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-[#AD1117] whitespace-nowrap shrink-0"
            >
              <Download className="h-4 w-4 shrink-0" />
              <span>{buttonLabel}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleShareApk()}
            aria-label="Share App APK"
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-900 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            {sharedApp ? (
              <>
                <Check className="h-4 w-4 shrink-0 text-[#0F8A4B]" />
                <span>Ready to Share</span>
              </>
            ) : (
              <>
                <Share2 className="h-4 w-4 shrink-0" />
                <span>Share App APK</span>
              </>
            )}
          </button>
        </div>
      )}

      {showGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Install & Share Demaadi App"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Install &amp; Share Demaadi App
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Runs offline and online on Android (APK / Home Screen), iOS, and Windows.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Platform Tabs */}
            <div className="mt-4 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setActiveTab('android')}
                className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition-colors ${
                  activeTab === 'android'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                <span>Android APK</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('ios')}
                className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition-colors ${
                  activeTab === 'ios'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Share className="h-3.5 w-3.5" />
                <span>iPhone / iPad</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('windows')}
                className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition-colors ${
                  activeTab === 'windows'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Laptop className="h-3.5 w-3.5" />
                <span>Windows</span>
              </button>
            </div>

            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-700">
              {activeTab === 'android' && (
                <ol className="list-decimal space-y-1.5 pl-4">
                  <li>
                    Open Demaadi in <strong>Chrome</strong>, <strong>Edge</strong>, or{' '}
                    <strong>Samsung Internet</strong>.
                  </li>
                  <li>
                    Tap the browser menu (<strong>⋮</strong>) at the top right.
                  </li>
                  <li>
                    Tap <strong>Install app</strong> or <strong>Add to Home screen</strong> to
                    package and install the Android app on your device.
                  </li>
                </ol>
              )}

              {activeTab === 'ios' && (
                <ol className="list-decimal space-y-1.5 pl-4">
                  <li>
                    Open Demaadi in <strong>Safari</strong> on your iPhone or iPad.
                  </li>
                  <li>
                    Tap the <strong>Share</strong> icon in the Safari toolbar.
                  </li>
                  <li>
                    Scroll down and tap <strong>Add to Home Screen</strong>, then tap{' '}
                    <strong>Add</strong>.
                  </li>
                </ol>
              )}

              {activeTab === 'windows' && (
                <ol className="list-decimal space-y-1.5 pl-4">
                  <li>
                    Open Demaadi in <strong>Microsoft Edge</strong> or <strong>Google Chrome</strong>{' '}
                    on Windows 10 or 11.
                  </li>
                  <li>
                    Click the <strong>Install app</strong> icon on the right side of the toolbar.
                  </li>
                  <li>
                    Or open the browser menu (<strong>⋯</strong> / <strong>⋮</strong>) →{' '}
                    <strong>Apps</strong> → <strong>Install this site as an app</strong>.
                  </li>
                </ol>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {isInstallable && (
                <button
                  type="button"
                  onClick={() => void install().then((ok) => ok && setShowGuide(false))}
                  className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#C8161D] px-3 py-2 text-xs font-bold text-white hover:bg-[#a91218]"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Install Now</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleShareApk()}
                className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50"
              >
                {sharedApp ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    <span>Shared</span>
                  </>
                ) : (
                  <>
                    <Share2 className="h-3.5 w-3.5" />
                    <span>Share App APK</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="inline-flex min-h-[40px] items-center justify-center rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
