import {useEffect, useState} from 'react';
import {apiUrl} from '../utils/apiUrl.ts';

const PING_INTERVAL_ONLINE_MS = 25_000;
const PING_INTERVAL_OFFLINE_MS = 3_000;
const PING_TIMEOUT_MS = 8_000;
const FAILURES_BEFORE_OFFLINE = 2;

async function probeServerReachability(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  const target = apiUrl('/api/health');
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? window.setTimeout(() => controller.abort(), PING_TIMEOUT_MS)
    : null;
  try {
    const res = await fetch(target, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      signal: controller?.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    if (timer !== null) {
      window.clearTimeout(timer);
    }
  }
}

export function useOnlineStatus(): boolean {
  // Always assume online by default unless the browser explicitly reports offline
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );

  useEffect(() => {
    let active = true;
    let timerId: number | null = null;
    let probeInFlight = false;
    let consecutiveFailures = 0;

    const scheduleNext = (onlineState: boolean) => {
      if (!active) return;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      const delay = onlineState ? PING_INTERVAL_ONLINE_MS : PING_INTERVAL_OFFLINE_MS;
      timerId = window.setTimeout(() => {
        void checkConnectivity();
      }, delay);
    };

    const checkConnectivity = async () => {
      if (!active || probeInFlight) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        consecutiveFailures = FAILURES_BEFORE_OFFLINE;
        setIsOnline(false);
        scheduleNext(false);
        return;
      }
      probeInFlight = true;
      try {
        const reachable = await probeServerReachability();
        if (!active) return;
        if (reachable) {
          consecutiveFailures = 0;
          setIsOnline(true);
          scheduleNext(true);
        } else {
          consecutiveFailures += 1;
          if (consecutiveFailures >= FAILURES_BEFORE_OFFLINE) {
            setIsOnline(false);
            scheduleNext(false);
          } else {
            // Re-verify quickly before switching to offline mode on a single slow response
            scheduleNext(false);
          }
        }
      } finally {
        probeInFlight = false;
      }
    };

    const handleOnline = () => {
      // Immediately resume online mode and verify in the background
      consecutiveFailures = 0;
      setIsOnline(true);
      void checkConnectivity();
    };

    const handleOffline = () => {
      consecutiveFailures = FAILURES_BEFORE_OFFLINE;
      setIsOnline(false);
      scheduleNext(false);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkConnectivity();
      }
    };

    const handleForceCheck = () => {
      void checkConnectivity();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleForceCheck);
    window.addEventListener('demaadi:network-check', handleForceCheck);
    document.addEventListener('visibilitychange', handleVisibility);

    void checkConnectivity();

    return () => {
      active = false;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleForceCheck);
      window.removeEventListener('demaadi:network-check', handleForceCheck);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  return isOnline;
}
