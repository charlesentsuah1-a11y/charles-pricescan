import {useEffect, useState} from 'react';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{outcome: 'accepted' | 'dismissed'; platform: string}>;
}

export type DevicePlatform = 'android' | 'ios' | 'windows' | 'desktop';

function detectStandalone(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const winNav = window.navigator as unknown as {standalone?: boolean};
  if (winNav.standalone === true) {
    return true;
  }
  if (typeof document !== 'undefined' && document.referrer.startsWith('android-app://')) {
    return true;
  }
  if (typeof window.matchMedia === 'function') {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: window-controls-overlay)').matches
    );
  }
  return false;
}

function detectPlatform(): DevicePlatform {
  if (typeof window === 'undefined') {
    return 'desktop';
  }
  const ua = window.navigator.userAgent.toLowerCase();
  const navPlatform = (window.navigator.platform || '').toLowerCase();
  const maxTouchPoints = window.navigator.maxTouchPoints || 0;

  if (/iphone|ipad|ipod/.test(ua) || (navPlatform === 'macintel' && maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/android/.test(ua)) {
    return 'android';
  }
  if (/windows|win32|win64|wow64/.test(ua) || /win/.test(navPlatform)) {
    return 'windows';
  }
  return 'desktop';
}

// Module-level store so beforeinstallprompt is captured immediately even before React mounts
let sharedDeferredPrompt: BeforeInstallPromptEvent | null = null;
let sharedIsInstalled = detectStandalone();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    sharedDeferredPrompt = e as BeforeInstallPromptEvent;
    notifyListeners();
  });

  window.addEventListener('appinstalled', () => {
    sharedIsInstalled = true;
    sharedDeferredPrompt = null;
    notifyListeners();
  });
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => sharedDeferredPrompt,
  );
  const [isInstalled, setIsInstalled] = useState<boolean>(() => sharedIsInstalled || detectStandalone());
  const [platform, setPlatform] = useState<DevicePlatform>(() => detectPlatform());

  useEffect(() => {
    setPlatform(detectPlatform());
    const syncState = () => {
      sharedIsInstalled = sharedIsInstalled || detectStandalone();
      setDeferredPrompt(sharedDeferredPrompt);
      setIsInstalled(sharedIsInstalled);
    };

    syncState();
    listeners.add(syncState);

    let mediaQuery: MediaQueryList | null = null;
    const handleDisplayChange = () => syncState();
    if (typeof window.matchMedia === 'function') {
      mediaQuery = window.matchMedia('(display-mode: standalone)');
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', handleDisplayChange);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(handleDisplayChange);
      }
    }

    return () => {
      listeners.delete(syncState);
      if (mediaQuery) {
        if (typeof mediaQuery.removeEventListener === 'function') {
          mediaQuery.removeEventListener('change', handleDisplayChange);
        } else if (typeof mediaQuery.removeListener === 'function') {
          mediaQuery.removeListener(handleDisplayChange);
        }
      }
    };
  }, []);

  const install = async (): Promise<boolean> => {
    const promptEvent = sharedDeferredPrompt ?? deferredPrompt;
    if (!promptEvent) {
      return false;
    }
    try {
      await promptEvent.prompt();
      const {outcome} = await promptEvent.userChoice;
      if (outcome === 'accepted') {
        sharedIsInstalled = true;
        sharedDeferredPrompt = null;
        notifyListeners();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS: platform === 'ios',
    isAndroid: platform === 'android',
    isWindows: platform === 'windows',
    platform,
    install,
  };
}
