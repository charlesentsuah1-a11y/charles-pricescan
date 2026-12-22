import {useEffect, useState} from 'react';
import {apiUrl} from '../utils/apiUrl.ts';

const PING_INTERVAL_ONLINE_MS = 25_000;
const PING_INTERVAL_OFFLINE_MS = 3_000;
const PING_TIMEOUT_MS = 8_000;
const FAILURES_BEFORE_OFFLINE = 2;
const DB_STATUS_EVENT = 'demaadi:db-status';

export type ConnectionIssue = 'none' | 'internet' | 'database';
export type ConnectionMode = 'online' | 'offline' | 'reconnecting';

export interface ConnectionStatus {
  isOnline: boolean;
  issue: ConnectionIssue;
  mode: ConnectionMode;
}

export function reportSourceDbStatus(ok: boolean): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.dispatchEvent(new CustomEvent<{ok: boolean}>(DB_STATUS_EVENT, {detail: {ok}}));
  } catch {
    // Ignore event dispatch errors
  }
}

async function probeServerReachability(): Promise<'ok' | 'internet' | 'database'> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'internet';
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
    if (!res.ok) {
      return 'database';
    }
    const payload = (await res.json().catch(() => null)) as {
      ok?: boolean;
      databaseOk?: boolean;
      database?: string;
    } | null;
    if (
      payload &&
      (payload.ok === false ||
        payload.databaseOk === false ||
        payload.database === 'unconfigured' ||
        payload.database === 'unavailable')
    ) {
      return 'database';
    }
    return 'ok';
  } catch {
    return 'internet';
  } finally {
    if (timer !== null) {
      window.clearTimeout(timer);
    }
  }
}

export function useConnectionStatus(): ConnectionStatus {
  const [status, setStatus] = useState<ConnectionStatus>(() => {
    const online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
    return {isOnline: online, issue: online ? 'none' : 'internet', mode: online ? 'online' : 'offline'};
  });

  useEffect(() => {
    let active = true;
    let timerId: number | null = null;
    let probeInFlight = false;
    let consecutiveFailures = 0;

    const scheduleNext = (healthy: boolean) => {
      if (!active) return;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      const delay = healthy ? PING_INTERVAL_ONLINE_MS : PING_INTERVAL_OFFLINE_MS;
      timerId = window.setTimeout(() => {
        void checkConnectivity();
      }, delay);
    };

    const checkConnectivity = async () => {
      if (!active || probeInFlight) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        consecutiveFailures = FAILURES_BEFORE_OFFLINE;
        setStatus({isOnline: false, issue: 'internet', mode: 'offline'});
        scheduleNext(false);
        return;
      }
      probeInFlight = true;
      try {
        const result = await probeServerReachability();
        if (!active) return;
        if (result === 'ok') {
          consecutiveFailures = 0;
          setStatus((prev) =>
            prev.isOnline && prev.issue === 'none' && prev.mode === 'online'
              ? prev
              : {isOnline: true, issue: 'none', mode: 'online'},
          );
          scheduleNext(true);
        } else if (result === 'database') {
          consecutiveFailures = 0;
          setStatus({isOnline: true, issue: 'database', mode: 'reconnecting'});
          scheduleNext(false);
        } else {
          consecutiveFailures += 1;
          if (consecutiveFailures >= FAILURES_BEFORE_OFFLINE) {
            setStatus({isOnline: false, issue: 'internet', mode: 'offline'});
            scheduleNext(false);
          } else {
            // Re-verify quickly before switching to offline mode on a single slow response
            setStatus((prev) => (prev.mode === 'reconnecting' ? prev : {...prev, mode: 'reconnecting'}));
            scheduleNext(false);
          }
        }
      } finally {
        probeInFlight = false;
      }
    };

    const handleOnline = () => {
      consecutiveFailures = 0;
      setStatus((prev) =>
        prev.isOnline && prev.issue === 'none' && prev.mode === 'online'
          ? prev
          : {isOnline: true, issue: 'none', mode: 'reconnecting'},
      );
      void checkConnectivity();
    };

    const handleOffline = () => {
      consecutiveFailures = FAILURES_BEFORE_OFFLINE;
      setStatus({isOnline: false, issue: 'internet', mode: 'offline'});
      scheduleNext(false);
    };

    const handleDbStatus = (event: Event) => {
      const ok = Boolean((event as CustomEvent<{ok?: boolean}>).detail?.ok);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setStatus({isOnline: false, issue: 'internet', mode: 'offline'});
        return;
      }
      setStatus((prev) => {
        if (!prev.isOnline) return prev;
        if (ok) {
          return prev.issue === 'database' || prev.mode === 'reconnecting'
            ? {isOnline: true, issue: 'none', mode: 'online'}
            : prev;
        }
        return prev.issue === 'database' ? prev : {isOnline: true, issue: 'database', mode: 'reconnecting'};
      });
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
    window.addEventListener(DB_STATUS_EVENT, handleDbStatus);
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
      window.removeEventListener(DB_STATUS_EVENT, handleDbStatus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  return status;
}

export function useOnlineStatus(): boolean {
  return useConnectionStatus().isOnline;
}
