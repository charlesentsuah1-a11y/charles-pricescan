export type ScanFeedbackMode = 'both' | 'sound' | 'vibrate' | 'mute';

const SCAN_FEEDBACK_STORAGE_KEY = 'cake_stock_scan_feedback_mode_v1';

export function loadScanFeedbackMode(): ScanFeedbackMode {
  if (typeof window === 'undefined') {
    return 'both';
  }
  try {
    const raw = window.localStorage.getItem(SCAN_FEEDBACK_STORAGE_KEY);
    if (raw === 'both' || raw === 'sound' || raw === 'vibrate' || raw === 'mute') {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return 'both';
}

export function saveScanFeedbackMode(mode: ScanFeedbackMode): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(SCAN_FEEDBACK_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
  if (!AudioCtx) {
    return null;
  }
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

export function unlockScanAudio(): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
  } catch {
    // Ignore audio context restrictions
  }
}

export function playScanBeep(): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) {
      return;
    }
    const triggerTone = () => {
      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(1800, ctx.currentTime);
      gainNode.gain.setValueAtTime(0.12, ctx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);
      oscillator.start();
      oscillator.stop(ctx.currentTime + 0.085);
    };

    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(triggerTone)
        .catch(() => {});
    } else {
      triggerTone();
    }
  } catch {
    // Ignore audio context restrictions
  }
}

export function triggerScanVibration(pattern: number | number[] = 70): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Ignore vibration restrictions
  }
}

export function executeScanFeedback(mode?: ScanFeedbackMode): void {
  const activeMode = mode ?? loadScanFeedbackMode();
  if (activeMode === 'mute') {
    return;
  }
  if (activeMode === 'both' || activeMode === 'sound') {
    playScanBeep();
  }
  if (activeMode === 'both' || activeMode === 'vibrate') {
    triggerScanVibration(70);
  }
}

export function triggerNativeHardwareScanner(): void {
  try {
    const win = window as unknown as Record<string, unknown>;
    const androidScanner = win.AndroidScanner as {startScan?: () => void; scan?: () => void} | undefined;
    if (androidScanner?.startScan) {
      androidScanner.startScan();
      return;
    }
    if (androidScanner?.scan) {
      androidScanner.scan();
      return;
    }
    const barcodeBridge = win.BarcodeScanner as {startScan?: () => void; trigger?: () => void} | undefined;
    if (barcodeBridge?.startScan) {
      barcodeBridge.startScan();
      return;
    }
    if (barcodeBridge?.trigger) {
      barcodeBridge.trigger();
    }
  } catch {
    // Ignore when running in standard browser
  }
}
