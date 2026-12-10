import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

const SW_RELOAD_GUARD_KEY = 'demaadi_sw_last_reload_at';

try {
  if (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    window.location.protocol !== 'file:'
  ) {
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

        // Check immediately, every 3 minutes, and whenever returning to foreground or online
        checkUpdate();
        window.setInterval(checkUpdate, 3 * 60 * 1000);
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
} catch {
  // Ignore SW registration failure in legacy WebViews or restricted modes
}

createRoot(document.getElementById('root')!).render(<App />);
