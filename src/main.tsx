import {Component, type ErrorInfo, type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

const SW_RELOAD_GUARD_KEY = 'demaadi_sw_last_reload_at';

interface RootErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class RootErrorBoundary extends Component<{children: ReactNode}, RootErrorBoundaryState> {
  state: RootErrorBoundaryState = {hasError: false, errorMessage: ''};

  static getDerivedStateFromError(error: Error): RootErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected display error.',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error captured for clean UI recovery
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen-safe flex w-full flex-col items-center justify-center bg-[#F6F7F9] px-4 text-center text-[#0B1220]">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h1 className="font-display text-base font-bold text-[#C8161D]">Demaadi</h1>
            <p className="mt-1.5 text-xs text-slate-600">{this.state.errorMessage}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 inline-flex h-9 items-center justify-center rounded-xl bg-[#C8161D] px-4 text-xs font-bold text-white hover:bg-[#a91218]"
            >
              Reload Preview
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

try {
  if (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    window.location.protocol !== 'file:'
  ) {
    if (import.meta.env.DEV) {
      // Clear any previously registered dev/workbox service workers so live preview never renders stale caches
      void navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => Promise.all(registrations.map((reg) => reg.unregister())))
        .catch(() => {});
      if ('caches' in window) {
        void caches
          .keys()
          .then((keys) =>
            Promise.all(
              keys
                .filter((k) => k.includes('workbox') || k.includes('vite-pwa'))
                .map((k) => caches.delete(k)),
            ),
          )
          .catch(() => {});
      }
    } else {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let reloadTriggered = false;

      const triggerUpdateNotification = () => {
        if (!hadController || reloadTriggered) {
          return;
        }
        reloadTriggered = true;
        try {
          const lastReload = Number(window.sessionStorage.getItem(SW_RELOAD_GUARD_KEY) || 0);
          if (Date.now() - lastReload < 15000) {
            return;
          }
          window.sessionStorage.setItem(SW_RELOAD_GUARD_KEY, String(Date.now()));
        } catch {
          // Ignore sessionStorage errors
        }
        window.dispatchEvent(new CustomEvent('demaadi:app-updated'));
      };

      navigator.serviceWorker.addEventListener('controllerchange', triggerUpdateNotification);

      const updateSW = registerSW({
        immediate: true,
        onNeedRefresh() {
          window.dispatchEvent(
            new CustomEvent('demaadi:sw-update-available', {
              detail: {
                applyUpdate: () => {
                  void updateSW(true);
                },
              },
            }),
          );
          // Automatically push the waiting service worker update live
          void updateSW(true);
        },
        onRegisteredSW(_swUrl, registration) {
          if (!registration) {
            return;
          }

          const checkUpdate = () => {
            if (typeof navigator !== 'undefined' && !navigator.onLine) {
              return;
            }
            void registration.update().catch(() => {});
          };

          // Check immediately, every 60 seconds, and whenever returning to foreground or online
          checkUpdate();
          window.setInterval(checkUpdate, 60 * 1000);
          window.addEventListener('online', checkUpdate);
          window.addEventListener('focus', checkUpdate);
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
              checkUpdate();
            }
          });
        },
      });
    }
  }
} catch {
  // Ignore SW registration failure in legacy WebViews or restricted modes
}

createRoot(document.getElementById('root')!).render(
  <RootErrorBoundary>
    <App />
  </RootErrorBoundary>,
);
