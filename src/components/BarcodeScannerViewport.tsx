import {
  type ChangeEvent,
  type ClipboardEvent,
  type CompositionEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type {Html5Qrcode} from 'html5-qrcode';
import {
  Eye,
  EyeOff,
  Flashlight,
  Loader2,
  RefreshCw,
  ScanBarcode,
  Search,
  Smartphone,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  type ScanFeedbackMode,
  executeScanFeedback,
  loadScanFeedbackMode,
  saveScanFeedbackMode,
  unlockScanAudio,
} from '../utils/scannerFeedback.ts';

interface BarcodeScannerViewportProps {
  barcode: string;
  isScanning: boolean;
  isLoading: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  feedbackMode?: ScanFeedbackMode;
  onFeedbackModeChange?: (mode: ScanFeedbackMode) => void;
  onBarcodeChange: (value: string) => void;
  onSubmitLookup: (e: FormEvent) => void;
  onBarcodeDetected: (barcode: string) => void;
}

interface BarcodeDetectorResult {
  rawValue?: string;
}

interface BarcodeDetectorInstance {
  detect: (source: HTMLVideoElement) => Promise<BarcodeDetectorResult[]>;
}

interface BarcodeDetectorConstructor {
  new (options?: {formats?: string[]}): BarcodeDetectorInstance;
}


const DETECTOR_FORMAT_NAMES = [
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'code_128',
  'code_39',
  'code_93',
  'itf',
  'codabar',
  'qr_code',
];

function scoreCameraForRear(label: string): number {
  const lower = label.toLowerCase();
  if (/(front|user|selfie|facetime|integrated|webcam)/.test(lower)) {
    return -10;
  }
  let score = 0;
  if (/(back|rear|environment)/.test(lower)) score += 10;
  if (/(main|primary|camera2 0|facing back)/.test(lower)) score += 4;
  if (/(ultra|tele|macro|depth)/.test(lower)) score -= 2;
  return score;
}

function orderCamerasRearFirst(list: MediaDeviceInfo[]): MediaDeviceInfo[] {
  return [...list].sort((a, b) => scoreCameraForRear(b.label) - scoreCameraForRear(a.label));
}



function requestCameraStream(constraints: MediaTrackConstraints): Promise<MediaStream> {
  if (typeof navigator === 'undefined') {
    return Promise.reject(new Error('Navigator unavailable'));
  }
  if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
    return navigator.mediaDevices.getUserMedia({video: constraints, audio: false});
  }
  const legacyNav = navigator as unknown as {
    webkitGetUserMedia?: (
      c: MediaStreamConstraints,
      ok: (s: MediaStream) => void,
      err: (e: unknown) => void,
    ) => void;
    mozGetUserMedia?: (
      c: MediaStreamConstraints,
      ok: (s: MediaStream) => void,
      err: (e: unknown) => void,
    ) => void;
    getUserMedia?: (
      c: MediaStreamConstraints,
      ok: (s: MediaStream) => void,
      err: (e: unknown) => void,
    ) => void;
  };
  const legacyGetUserMedia =
    legacyNav.webkitGetUserMedia || legacyNav.mozGetUserMedia || legacyNav.getUserMedia;
  if (!legacyGetUserMedia) {
    return Promise.reject(new Error('Camera API unsupported'));
  }
  return new Promise((resolve, reject) => {
    legacyGetUserMedia.call(navigator, {video: constraints, audio: false}, resolve, reject);
  });
}

async function canvasToFrameFile(canvas: HTMLCanvasElement): Promise<File | null> {
  let blob: Blob | null = null;
  if (typeof canvas.toBlob === 'function') {
    blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.88),
    );
  } else {
    try {
      const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
      const base64 = dataUrl.split(',')[1];
      if (base64) {
        const binary = window.atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        blob = new Blob([bytes], {type: 'image/jpeg'});
      }
    } catch {
      blob = null;
    }
  }
  if (!blob) return null;
  try {
    return new File([blob], 'frame.jpg', {type: 'image/jpeg'});
  } catch {
    return Object.assign(blob, {
      name: 'frame.jpg',
      lastModified: Date.now(),
    }) as File;
  }
}

export function BarcodeScannerViewport({
  barcode,
  isScanning,
  isLoading,
  inputRef,
  feedbackMode: controlledFeedbackMode,
  onFeedbackModeChange,
  onBarcodeChange,
  onSubmitLookup,
  onBarcodeDetected,
}: BarcodeScannerViewportProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastScanRef = useRef<{code: string; time: number}>({code: '', time: 0});
  const wedgeBurstTimerRef = useRef<number | null>(null);
  const wedgeKeyTimestampsRef = useRef<number[]>([]);
  const isComposingRef = useRef(false);
  const onDetectedRef = useRef(onBarcodeDetected);
  onDetectedRef.current = onBarcodeDetected;

  const [isPreviewEnabled, setIsPreviewEnabled] = useState(true);
  const [isStreamActive, setIsStreamActive] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraIndex, setSelectedCameraIndex] = useState(0);
  const [hasUserSwitchedCamera, setHasUserSwitchedCamera] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchEnabled, setTorchEnabled] = useState(false);
  const [retryCounter, setRetryCounter] = useState(0);

  const [isManualInput, setIsManualInput] = useState(false);
  const [internalFeedbackMode, setInternalFeedbackMode] = useState<ScanFeedbackMode>(() =>
    loadScanFeedbackMode(),
  );
  const [showFeedbackMenu, setShowFeedbackMenu] = useState(false);
  const feedbackMode = controlledFeedbackMode ?? internalFeedbackMode;
  const feedbackModeRef = useRef<ScanFeedbackMode>(feedbackMode);
  feedbackModeRef.current = feedbackMode;

  const selectFeedbackMode = (nextMode: ScanFeedbackMode) => {
    unlockScanAudio();
    setInternalFeedbackMode(nextMode);
    saveScanFeedbackMode(nextMode);
    onFeedbackModeChange?.(nextMode);
    setShowFeedbackMenu(false);
    executeScanFeedback(nextMode);
  };

  // Ensure legacy iOS Safari/WKWebView inline video playback attribute is set
  useEffect(() => {
    const el = videoRef.current;
    if (el) {
      el.setAttribute('webkit-playsinline', 'true');
      el.setAttribute('playsinline', 'true');
    }
  }, []);

  const triggerDetected = useCallback((rawCode: string) => {
    const normalized = rawCode.replace(/[\r\n\t]+/g, '').trim().toUpperCase();
    if (!normalized) {
      return;
    }
    if (wedgeBurstTimerRef.current !== null) {
      window.clearTimeout(wedgeBurstTimerRef.current);
      wedgeBurstTimerRef.current = null;
    }
    const now = Date.now();
    if (lastScanRef.current.code === normalized && now - lastScanRef.current.time < 1000) {
      return;
    }
    lastScanRef.current = {code: normalized, time: now};

    executeScanFeedback(feedbackModeRef.current);
    onDetectedRef.current(normalized);
  }, []);

  // Keep live see-through rear-camera preview active BEFORE and DURING scanning
  useEffect(() => {
    let cancelled = false;

    function stopStream() {
      const stream = streamRef.current;
      streamRef.current = null;
      if (stream) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setIsStreamActive(false);
      setTorchSupported(false);
      setTorchEnabled(false);
    }

    async function startSeeThroughPreview() {
      if (!isPreviewEnabled) {
        stopStream();
        return;
      }

      const hasModernCamera =
        typeof navigator !== 'undefined' &&
        Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
      const legacyNav =
        typeof navigator !== 'undefined'
          ? (navigator as unknown as {
              webkitGetUserMedia?: unknown;
              mozGetUserMedia?: unknown;
              getUserMedia?: unknown;
            })
          : null;
      const hasLegacyCamera = Boolean(
        legacyNav &&
          (legacyNav.webkitGetUserMedia || legacyNav.mozGetUserMedia || legacyNav.getUserMedia),
      );

      if (!hasModernCamera && !hasLegacyCamera) {
        setPreviewError('See-through preview unavailable on this browser.');
        return;
      }

      setPreviewError(null);
      stopStream();

      try {
        let videoConstraints: MediaTrackConstraints;
        if (hasUserSwitchedCamera && cameras.length > 0) {
          const safeIdx = selectedCameraIndex % cameras.length;
          videoConstraints = {
            deviceId: {exact: cameras[safeIdx].deviceId},
            width: {ideal: 1280},
            height: {ideal: 720},
          };
        } else {
          videoConstraints = {
            facingMode: {ideal: 'environment'},
            width: {ideal: 1280},
            height: {ideal: 720},
          };
        }

        const stream = await requestCameraStream(videoConstraints);

        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setIsStreamActive(true);

        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
          try {
            const caps = videoTrack.getCapabilities?.() as {torch?: boolean} | undefined;
            setTorchSupported(Boolean(caps?.torch));
          } catch {
            setTorchSupported(false);
          }

          try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const videoInputs = orderCamerasRearFirst(
              devices.filter((d) => d.kind === 'videoinput'),
            );
            if (!cancelled && videoInputs.length > 0) {
              setCameras(videoInputs);
              const activeId = videoTrack.getSettings?.().deviceId;
              if (activeId) {
                const idx = videoInputs.findIndex((c) => c.deviceId === activeId);
                if (idx >= 0) {
                  setSelectedCameraIndex(idx);
                }
              }
            }
          } catch {
            // Ignore enumerateDevices restrictions
          }
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message.toLowerCase() : '';
          if (msg.includes('permission') || msg.includes('notallowed')) {
            setPreviewError('Allow camera access to enable the see-through viewfinder.');
          } else {
            setPreviewError('Use your phone scanner or enter item code below.');
          }
          setIsStreamActive(false);
        }
      }
    }

    void startSeeThroughPreview();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [isPreviewEnabled, selectedCameraIndex, hasUserSwitchedCamera, retryCounter]);

  // Decode barcode directly from the live see-through viewfinder ONLY when Scan is pressed
  useEffect(() => {
    if (!isScanning || !isStreamActive) {
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;
    let isDecodingFrame = false;

    const DetectorCtor = (
      window as unknown as {
        BarcodeDetector?: BarcodeDetectorConstructor & {
          getSupportedFormats?: () => Promise<string[]>;
        };
      }
    ).BarcodeDetector;
    let nativeDetector: BarcodeDetectorInstance | null = null;
    if (DetectorCtor) {
      try {
        nativeDetector = new DetectorCtor({formats: DETECTOR_FORMAT_NAMES});
      } catch {
        try {
          nativeDetector = new DetectorCtor();
        } catch {
          nativeDetector = null;
        }
      }
    }

    let html5Fallback: Html5Qrcode | null = null;
    let loadingFallback = false;

    const getHtml5Fallback = async (): Promise<Html5Qrcode | null> => {
      if (html5Fallback) return html5Fallback;
      if (loadingFallback || cancelled) return null;
      loadingFallback = true;
      try {
        const mod = await import('html5-qrcode');
        if (cancelled) return null;
        const formats = mod.Html5QrcodeSupportedFormats;
        html5Fallback = new mod.Html5Qrcode('barcode-frame-scratch', {
          formatsToSupport: [
            formats.EAN_13,
            formats.EAN_8,
            formats.UPC_A,
            formats.UPC_E,
            formats.CODE_128,
            formats.CODE_39,
            formats.CODE_93,
            formats.ITF,
            formats.CODABAR,
            formats.QR_CODE,
          ],
          verbose: false,
        });
        return html5Fallback;
      } catch {
        return null;
      } finally {
        loadingFallback = false;
      }
    };

    const pollFrame = async () => {
      if (cancelled || isDecodingFrame) {
        return;
      }
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) {
        return;
      }

      isDecodingFrame = true;
      try {
        if (nativeDetector) {
          const hits = await nativeDetector.detect(video);
          const firstValid = hits.find((h) => typeof h.rawValue === 'string' && h.rawValue.trim());
          if (!cancelled && firstValid?.rawValue) {
            triggerDetected(firstValid.rawValue);
            return;
          }
        } else {
          const fallbackScanner = await getHtml5Fallback();
          if (!fallbackScanner || cancelled) {
            return;
          }
          if (!offscreenCanvasRef.current) {
            offscreenCanvasRef.current = document.createElement('canvas');
          }
          const canvas = offscreenCanvasRef.current;
          const targetW = Math.min(video.videoWidth, 960);
          const scale = targetW / video.videoWidth;
          canvas.width = targetW;
          canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const frameFile = await canvasToFrameFile(canvas);
            if (frameFile && !cancelled) {
              const decoded = await fallbackScanner.scanFile(frameFile, false).catch(() => '');
              if (!cancelled && decoded.trim()) {
                triggerDetected(decoded);
                return;
              }
            }
          }
        }
      } catch {
        // Frame had no readable barcode yet
      } finally {
        isDecodingFrame = false;
      }
    };

    timerId = window.setInterval(() => {
      void pollFrame();
    }, nativeDetector ? 120 : 280);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearInterval(timerId);
      }
      if (html5Fallback) {
        try {
          html5Fallback.clear();
        } catch {
          // Ignore clear errors
        }
      }
    };
  }, [isScanning, isStreamActive, triggerDetected]);

  // Arm phone hardware scanner wedge when Scan is active
  useEffect(() => {
    if (isScanning) {
      setIsManualInput(false);
      wedgeKeyTimestampsRef.current = [];
      const el = inputRef.current;
      if (el) {
        try {
          el.focus({preventScroll: true});
        } catch {
          el.focus();
        }
      }
    } else {
      if (wedgeBurstTimerRef.current !== null) {
        window.clearTimeout(wedgeBurstTimerRef.current);
        wedgeBurstTimerRef.current = null;
      }
      wedgeKeyTimestampsRef.current = [];
    }
  }, [isScanning, inputRef]);

  // Listen for native Android WebView / postMessage / CustomEvent barcode scanner callbacks
  useEffect(() => {
    const win = window as unknown as Record<string, unknown>;
    win.onBarcodeScanned = (scannedCode: unknown) => {
      if (typeof scannedCode === 'string' && scannedCode.trim()) {
        triggerDetected(scannedCode);
      }
    };

    const handleCustomScanEvent = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      const candidate =
        typeof detail === 'string'
          ? detail
          : detail && typeof detail === 'object'
            ? ((detail as {barcode?: unknown; code?: unknown; data?: unknown}).barcode ??
              (detail as {barcode?: unknown; code?: unknown; data?: unknown}).code ??
              (detail as {barcode?: unknown; code?: unknown; data?: unknown}).data)
            : undefined;
      if (typeof candidate === 'string' && candidate.trim()) {
        triggerDetected(candidate);
      }
    };

    const handleWindowMessage = (event: MessageEvent<unknown>) => {
      if (event.origin && event.origin !== window.location.origin) {
        return;
      }
      const payload = event.data;
      if (payload && typeof payload === 'object') {
        const record = payload as {type?: unknown; barcode?: unknown; code?: unknown; data?: unknown};
        if (record.type === 'barcode' || record.type === 'scan') {
          const candidate = record.barcode ?? record.code ?? record.data;
          if (typeof candidate === 'string' && candidate.trim()) {
            triggerDetected(candidate);
          }
        }
      }
    };

    document.addEventListener('barcodeScanned', handleCustomScanEvent);
    document.addEventListener('datawedge', handleCustomScanEvent);
    window.addEventListener('message', handleWindowMessage);

    return () => {
      delete win.onBarcodeScanned;
      document.removeEventListener('barcodeScanned', handleCustomScanEvent);
      document.removeEventListener('datawedge', handleCustomScanEvent);
      window.removeEventListener('message', handleWindowMessage);
    };
  }, [triggerDetected]);

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) {
      return;
    }
    try {
      const next = !torchEnabled;
      await track.applyConstraints({
        advanced: [{torch: next} as MediaTrackConstraintSet],
      });
      setTorchEnabled(next);
    } catch {
      // Ignore torch constraint error
    }
  };

  const handleSwitchCamera = () => {
    if (cameras.length < 2) {
      return;
    }
    setHasUserSwitchedCamera(true);
    setSelectedCameraIndex((prev) => (prev + 1) % cameras.length);
  };

  const scheduleBurstCapture = (value: string, prevValue: string) => {
    const now = Date.now();
    wedgeKeyTimestampsRef.current.push(now);
    if (wedgeKeyTimestampsRef.current.length > 32) {
      wedgeKeyTimestampsRef.current.shift();
    }

    if (wedgeBurstTimerRef.current !== null) {
      window.clearTimeout(wedgeBurstTimerRef.current);
      wedgeBurstTimerRef.current = null;
    }

    const insertedBulk = value.length - prevValue.length >= 3;
    const recent = wedgeKeyTimestampsRef.current;
    const isRapidBurst =
      recent.length >= 3 && recent[recent.length - 1] - recent[recent.length - 3] < 220;

    if ((insertedBulk || isRapidBurst) && value.trim().length >= 3) {
      wedgeBurstTimerRef.current = window.setTimeout(() => {
        wedgeBurstTimerRef.current = null;
        triggerDetected(value);
      }, 110);
    }
  };

  const handleInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const rawValue = e.target.value;
    const hasNewline = /[\r\n]/.test(rawValue);
    const nextValue = rawValue.replace(/[\r\n\t]+/g, '').toUpperCase();
    const prevValue = barcode;
    onBarcodeChange(nextValue);

    if (hasNewline && nextValue.trim()) {
      triggerDetected(nextValue);
      return;
    }

    if (!isScanning || isManualInput || isComposingRef.current) {
      return;
    }

    scheduleBurstCapture(nextValue, prevValue);
  };

  const handleCompositionEnd = (e: CompositionEvent<HTMLInputElement>) => {
    isComposingRef.current = false;
    const committed = e.currentTarget.value.replace(/[\r\n\t]+/g, '').trim().toUpperCase();
    onBarcodeChange(committed);
    if (isScanning && !isManualInput && committed.length >= 3) {
      triggerDetected(committed);
    }
  };

  const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if ((e.key === 'Enter' || e.key === 'Tab') && isScanning && barcode.trim().length >= 1) {
      e.preventDefault();
      triggerDetected(barcode);
    }
  };

  const handleInputPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').replace(/[\r\n\t]+/g, '').trim().toUpperCase();
    if (pasted && (isScanning || !isManualInput)) {
      e.preventDefault();
      onBarcodeChange(pasted);
      triggerDetected(pasted);
    }
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col rounded-2xl bg-[#040D1E] p-1.5 text-white shadow-sm sm:rounded-[20px] sm:p-3 lg:flex-none">
      <div id="barcode-frame-scratch" className="hidden" aria-hidden="true" />

      {/* See-Through Live Scanner Viewfinder (flex-fits remaining mobile height above all product properties) */}
      <div className="scanner-viewfinder-fit relative w-full overflow-hidden rounded-xl border border-[#19253C] bg-[#071124] sm:rounded-2xl">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`h-full w-full object-cover transition-opacity duration-200 ${
            isStreamActive && isPreviewEnabled ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {/* Subtle gradient scrim at top for legible viewfinder controls */}
        {isStreamActive && isPreviewEnabled && (
          <div className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-black/60 to-transparent" />
        )}

        {/* Corner Reticle Brackets */}
        <div className="pointer-events-none absolute inset-3 sm:inset-4">
          <span
            className={`absolute top-0 left-0 h-4 w-4 rounded-tl-md border-t-2 border-l-2 transition-colors sm:h-5 sm:w-5 ${
              isScanning ? 'border-red-500' : 'border-white/75'
            }`}
          />
          <span
            className={`absolute top-0 right-0 h-4 w-4 rounded-tr-md border-t-2 border-r-2 transition-colors sm:h-5 sm:w-5 ${
              isScanning ? 'border-red-500' : 'border-white/75'
            }`}
          />
          <span
            className={`absolute bottom-0 left-0 h-4 w-4 rounded-bl-md border-b-2 border-l-2 transition-colors sm:h-5 sm:w-5 ${
              isScanning ? 'border-red-500' : 'border-white/75'
            }`}
          />
          <span
            className={`absolute right-0 bottom-0 h-4 w-4 rounded-br-md border-r-2 border-b-2 transition-colors sm:h-5 sm:w-5 ${
              isScanning ? 'border-red-500' : 'border-white/75'
            }`}
          />
          {isScanning && (
            <div className="animate-scan-sweep absolute inset-x-3 top-2 h-0.5 bg-red-500/95 shadow-[0_0_8px_rgba(239,68,68,0.9)]" />
          )}
        </div>

        {/* Top Bar Status & Viewfinder Controls */}
        <div className="pointer-events-none absolute inset-x-2.5 top-2 z-10 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <span className="inline-block truncate rounded-lg bg-[#040D1E]/75 px-2 py-0.5 text-xs leading-tight font-semibold text-white backdrop-blur-sm">
              {isScanning
                ? 'Scanning barcode...'
                : isStreamActive && isPreviewEnabled
                  ? 'Aim barcode · Press Scan'
                  : 'Scanner ready'}
            </span>
          </div>

          <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
            {isStreamActive && isPreviewEnabled && torchSupported && (
              <button
                type="button"
                onClick={handleToggleTorch}
                aria-label={torchEnabled ? 'Turn off flashlight' : 'Turn on flashlight'}
                title={torchEnabled ? 'Turn off flashlight' : 'Turn on flashlight'}
                className={`flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 sm:w-9 ${
                  torchEnabled
                    ? 'bg-amber-400 text-slate-950'
                    : 'bg-[#040D1E]/75 text-slate-100 hover:bg-[#1B263B]'
                }`}
              >
                <Flashlight className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              </button>
            )}

            {isStreamActive && isPreviewEnabled && cameras.length > 1 && (
              <button
                type="button"
                onClick={handleSwitchCamera}
                aria-label="Switch camera"
                title="Switch camera"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-[#040D1E]/75 text-slate-100 transition-colors hover:bg-[#1B263B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 sm:w-9"
              >
                <RefreshCw className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsPreviewEnabled((prev) => !prev)}
              aria-label={isPreviewEnabled ? 'Hide see-through preview' : 'Show see-through preview'}
              title={isPreviewEnabled ? 'Hide see-through preview' : 'Show see-through preview'}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-[#040D1E]/75 text-slate-100 transition-colors hover:bg-[#1B263B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 sm:w-9"
            >
              {isPreviewEnabled ? (
                <Eye className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              ) : (
                <EyeOff className="h-3.5 w-3.5 text-slate-400 sm:h-4 sm:w-4" />
              )}
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setShowFeedbackMenu((prev) => !prev)}
                aria-label="Scan feedback options: Sound, Vibrate, Both, or Mute"
                title={`Scan feedback: ${
                  feedbackMode === 'both'
                    ? 'Sound + Vibrate'
                    : feedbackMode === 'sound'
                      ? 'Sound Only'
                      : feedbackMode === 'vibrate'
                        ? 'Vibrate Only'
                        : 'Muted'
                }`}
                className={`flex h-8 items-center gap-1 rounded-lg border border-white/15 px-2 text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-9 ${
                  feedbackMode === 'mute'
                    ? 'bg-[#040D1E]/75 text-slate-400 hover:bg-[#1B263B]'
                    : 'bg-[#040D1E]/85 text-white hover:bg-[#1B263B]'
                }`}
              >
                {feedbackMode === 'both' ? (
                  <>
                    <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                    <Smartphone className="h-3 w-3 text-[#FCD223]" />
                    <span className="hidden sm:inline">Both</span>
                  </>
                ) : feedbackMode === 'sound' ? (
                  <>
                    <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="hidden sm:inline">Sound</span>
                  </>
                ) : feedbackMode === 'vibrate' ? (
                  <>
                    <Smartphone className="h-3.5 w-3.5 text-[#FCD223]" />
                    <span className="hidden sm:inline">Vibrate</span>
                  </>
                ) : (
                  <>
                    <VolumeX className="h-3.5 w-3.5 text-slate-400" />
                    <span className="hidden sm:inline">Mute</span>
                  </>
                )}
              </button>

              {showFeedbackMenu && (
                <div className="absolute top-10 right-0 z-30 w-44 rounded-xl border border-white/15 bg-[#040D1E]/95 p-1.5 text-xs shadow-xl backdrop-blur-md">
                  {(
                    [
                      ['both', 'Sound + Vibrate'],
                      ['sound', 'Sound Only'],
                      ['vibrate', 'Vibrate Only'],
                      ['mute', 'Mute'],
                    ] as Array<[ScanFeedbackMode, string]>
                  ).map(([modeKey, label]) => (
                    <button
                      key={modeKey}
                      type="button"
                      onClick={() => selectFeedbackMode(modeKey)}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left font-semibold transition-colors ${
                        feedbackMode === modeKey
                          ? 'bg-[#C8161D] text-white'
                          : 'text-slate-200 hover:bg-white/10'
                      }`}
                    >
                      <span>{label}</span>
                      {feedbackMode === modeKey && <span className="text-[10px]">Active</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Fallback overlay ONLY when live see-through preview is off or blocked */}
        {(!isStreamActive || !isPreviewEnabled) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
            <ScanBarcode
              className={`mx-auto mb-1 h-5 w-5 sm:h-7 sm:w-7 ${
                isScanning ? 'text-red-400' : 'text-slate-300'
              }`}
            />
            <p className="font-display text-base leading-tight font-bold text-white">
              {isScanning ? 'Scanner Listening' : 'Barcode Scanner Ready'}
            </p>
            <p className="mt-0.5 line-clamp-1 max-w-xs text-xs text-slate-300">
              {previewError || 'Press Scan or enter item code below'}
            </p>
            {previewError && isPreviewEnabled && (
              <button
                type="button"
                onClick={() => setRetryCounter((prev) => prev + 1)}
                className="mt-2 rounded-lg border border-white/15 bg-[#1B263B] px-3 py-1 text-xs font-semibold text-white hover:bg-[#25334F]"
              >
                Enable Viewfinder
              </button>
            )}
          </div>
        )}
      </div>

      {/* Compact Catalog Query Input + Lookup Button on one horizontal line */}
      <form
        onSubmit={onSubmitLookup}
        className="mx-auto mt-1 flex w-full max-w-sm shrink-0 items-center gap-1.5 sm:mt-2 sm:max-w-md sm:gap-2"
      >
        <input
          ref={inputRef}
          id="catalog-item-query"
          name="item"
          type="text"
          inputMode={isScanning && !isManualInput ? 'none' : 'text'}
          value={barcode}
          onPointerDown={() => setIsManualInput(true)}
          onChange={handleInputChange}
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={handleCompositionEnd}
          onKeyDown={handleInputKeyDown}
          onPaste={handleInputPaste}
          placeholder={
            isScanning ? 'Scanning barcode...' : 'Enter barcode or item code'
          }
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          aria-label="Item code or barcode query box"
          className="h-8 min-h-8 min-w-0 flex-1 rounded-lg border border-[#1F2C44] bg-[#050E20] px-2.5 py-0.5 font-mono text-xs font-semibold text-white placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 focus:border-sky-400 focus:outline-none sm:h-10 sm:min-h-10 sm:px-3 sm:py-1 sm:text-sm"
        />

        <button
          type="submit"
          disabled={isLoading}
          className="inline-flex h-8 min-h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-[#1B263B] px-2.5 py-0.5 text-xs font-semibold text-white transition-colors hover:bg-[#25334F] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap sm:h-10 sm:min-h-10 sm:px-3.5 sm:py-1 sm:text-sm"
        >
          {isLoading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin sm:h-4 sm:w-4" />
          ) : (
            <Search className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          )}
          <span>{isLoading ? 'Checking' : 'Lookup'}</span>
        </button>
      </form>
    </section>
  );
}
