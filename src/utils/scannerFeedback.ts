export function playScanBeep(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AudioCtx) {
      return;
    }
    const ctx = new AudioCtx();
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
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 150);
  } catch {
    // Ignore audio context restrictions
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
