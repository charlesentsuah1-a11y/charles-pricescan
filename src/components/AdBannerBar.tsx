import {useEffect, useMemo, useRef, useState} from 'react';
import {ExternalLink} from 'lucide-react';
import {fetchActivePublicAds} from '../db/catalogDb.ts';
import type {AdRecord} from '../types/catalog.ts';

declare global {
  interface Window {
    adsbygoogle?: Array<Record<string, unknown>>;
  }
}

const DEMAADI_ADSENSE_CLIENT = 'ca-pub-5247538242500655';
const DEMAADI_ADSENSE_SLOT = '9090894987';
const PUBLIC_ADS_CACHE_KEY = 'demaadi_public_ads_cache_v1';

interface CachedAdsState {
  adsEnabled: boolean;
  ads: AdRecord[];
}

function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function sanitizeHttpUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

export function buildSandboxedAdDoc(code: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 12px;
    color: #0B1220;
  }
  #ad-fit-root {
    display: flex;
    align-items: center;
    justify-content: center;
    max-width: 100%;
    max-height: 100%;
    transform-origin: center center;
    white-space: nowrap;
  }
  #ad-fit-root img,
  #ad-fit-root svg,
  #ad-fit-root video,
  #ad-fit-root iframe {
    max-height: 100%;
    max-width: 100%;
    object-fit: contain;
  }
</style>
</head>
<body>
  <div id="ad-fit-root">${code}</div>
  <script>
    (function () {
      var root = document.getElementById('ad-fit-root');
      if (!root) return;
      function fit() {
        root.style.transform = 'none';
        var vw = window.innerWidth || document.documentElement.clientWidth || 1;
        var vh = window.innerHeight || document.documentElement.clientHeight || 1;
        var rw = root.scrollWidth || root.offsetWidth || 1;
        var rh = root.scrollHeight || root.offsetHeight || 1;
        var scale = Math.min(1, vw / rw, vh / rh);
        if (scale < 1) {
          root.style.transform = 'scale(' + scale.toFixed(4) + ')';
        }
      }
      fit();
      window.addEventListener('resize', fit);
      window.addEventListener('load', fit);
      if (typeof ResizeObserver !== 'undefined') {
        try { new ResizeObserver(fit).observe(root); } catch (e) {}
      }
      setTimeout(fit, 300);
      setTimeout(fit, 1200);
    })();
  </script>
</body>
</html>`;
}

function loadCachedAds(): CachedAdsState {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) {
      return {adsEnabled: true, ads: []};
    }
    const raw = window.sessionStorage.getItem(PUBLIC_ADS_CACHE_KEY);
    if (!raw) return {adsEnabled: true, ads: []};
    const parsed = JSON.parse(raw) as Partial<CachedAdsState>;
    return {
      adsEnabled: parsed.adsEnabled !== false,
      ads: Array.isArray(parsed.ads) ? parsed.ads : [],
    };
  } catch {
    return {adsEnabled: true, ads: []};
  }
}

function saveCachedAds(state: CachedAdsState): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(PUBLIC_ADS_CACHE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors
  }
}

interface AdBannerBarProps {
  maxWidthClass?: string;
}

function ensureAdSenseScriptLoaded(): void {
  if (typeof document === 'undefined') return;
  const src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${DEMAADI_ADSENSE_CLIENT}`;
  const existing = document.querySelector(
    'script[src*="pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"]',
  );
  if (existing) return;
  const script = document.createElement('script');
  script.async = true;
  script.crossOrigin = 'anonymous';
  script.src = src;
  document.head.appendChild(script);
}

interface ParsedAdSenseUnit {
  client: string;
  slot: string;
  format: string;
}

export function parseAdSenseUnit(code: string): ParsedAdSenseUnit | null {
  const raw = (code || '').trim();
  if (!raw || !/adsbygoogle/i.test(raw)) return null;
  const clientMatch = /data-ad-client\s*=\s*["'](ca-pub-\d{10,20})["']/i.exec(raw);
  const slotMatch = /data-ad-slot\s*=\s*["'](\d{6,20})["']/i.exec(raw);
  if (!clientMatch || !slotMatch) return null;
  const formatMatch = /data-ad-format\s*=\s*["'](auto|horizontal|rectangle|vertical|fluid)["']/i.exec(raw);
  return {
    client: clientMatch[1],
    slot: slotMatch[1],
    format: formatMatch ? formatMatch[1].toLowerCase() : 'auto',
  };
}

function DemaadiAdSenseSlot({
  client = DEMAADI_ADSENSE_CLIENT,
  slot = DEMAADI_ADSENSE_SLOT,
  format = 'auto',
}: {
  client?: string;
  slot?: string;
  format?: string;
}) {
  const insRef = useRef<HTMLModElement | null>(null);
  const pushedRef = useRef(false);
  const [adState, setAdState] = useState<'loading' | 'filled' | 'unfilled'>('loading');

  useEffect(() => {
    const el = insRef.current;
    if (!el) return;

    ensureAdSenseScriptLoaded();

    let cancelled = false;
    let rafId = 0;
    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    let fallbackTimer: number | null = null;

    const syncStatusFromDom = () => {
      if (cancelled) return;
      const node = insRef.current;
      if (!node) return;
      const status = node.getAttribute('data-ad-status');
      if (status === 'filled') {
        setAdState('filled');
        if (fallbackTimer !== null) {
          window.clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
      } else if (status === 'unfilled') {
        setAdState('unfilled');
      }
    };

    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(syncStatusFromDom);
      mutationObserver.observe(el, {
        attributes: true,
        attributeFilter: ['data-ad-status', 'data-adsbygoogle-status'],
      });
    }

    const tryPush = () => {
      if (cancelled || pushedRef.current) return;
      const node = insRef.current;
      if (!node) return;
      if (node.getAttribute('data-adsbygoogle-status')) {
        pushedRef.current = true;
        syncStatusFromDom();
        return;
      }
      if (node.getBoundingClientRect().width <= 0) return;

      pushedRef.current = true;
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      try {
        (window.adsbygoogle = window.adsbygoogle || []).push({});
      } catch {
        setAdState('unfilled');
      }
    };

    rafId = window.requestAnimationFrame(tryPush);
    if (!pushedRef.current && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(tryPush);
      resizeObserver.observe(el);
    }

    // If AdSense does not fill within 3.5s (e.g. unapproved preview URL, offline, or ad blocker), show clean scrolling strip
    fallbackTimer = window.setTimeout(() => {
      if (cancelled) return;
      const node = insRef.current;
      if (node?.getAttribute('data-ad-status') === 'filled') {
        setAdState('filled');
      } else {
        setAdState('unfilled');
      }
    }, 3500);

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      if (resizeObserver) resizeObserver.disconnect();
      if (mutationObserver) mutationObserver.disconnect();
    };
  }, []);

  const showFallback = adState !== 'filled';

  return (
    <div className="relative block h-[1.5cm] max-h-[1.5cm] w-full min-w-0 flex-1 overflow-hidden">
      {/* Real Google AdSense unit locked to 1.5cm height and full available width */}
      <ins
        ref={insRef}
        className="adsbygoogle"
        style={{
          display: 'block',
          width: '100%',
          maxWidth: '100%',
          height: '1.5cm',
          maxHeight: '1.5cm',
          overflow: 'hidden',
        }}
        data-ad-client={client}
        data-ad-slot={slot}
        data-ad-format={format === 'auto' ? 'horizontal' : format}
        data-full-width-responsive="false"
      />

      {/* Smooth left-scrolling strip shown only when AdSense is unfilled, blocked, or offline */}
      {showFallback && (
        <div
          aria-hidden="true"
          className="ad-marquee-container pointer-events-none absolute inset-0 flex h-[1.5cm] max-h-[1.5cm] w-full items-center overflow-hidden bg-white"
        >
          <div className="animate-ad-scroll-left items-center text-[12px] font-semibold text-slate-700">
            <span className="inline-flex shrink-0 items-center gap-2 pr-12 whitespace-nowrap">
              <span className="font-display font-extrabold text-[#C8161D]">Demaadi</span>
              <span className="text-slate-300">·</span>
              <span>Fast barcode price lookup, stock receipts &amp; expiry tracking</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-2 pr-12 whitespace-nowrap">
              <span className="font-display font-extrabold text-[#0B4EA2]">Daily 00:00 Sync</span>
              <span className="text-slate-300">·</span>
              <span>Automatic price &amp; promotional updates with complete history</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-2 pr-12 whitespace-nowrap">
              <span className="font-display font-extrabold text-[#C8161D]">Demaadi</span>
              <span className="text-slate-300">·</span>
              <span>Fast barcode price lookup, stock receipts &amp; expiry tracking</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-2 pr-12 whitespace-nowrap">
              <span className="font-display font-extrabold text-[#0B4EA2]">Daily 00:00 Sync</span>
              <span className="text-slate-300">·</span>
              <span>Automatic price &amp; promotional updates with complete history</span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

export function AdBannerBar({maxWidthClass: _maxWidthClass = 'max-w-6xl'}: AdBannerBarProps) {
  const [adsState, setAdsState] = useState<CachedAdsState>(() => loadCachedAds());
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    let active = true;

    const refresh = async () => {
      const res = await fetchActivePublicAds().catch(() => null);
      if (!active || !res || !res.ok) return;
      const next: CachedAdsState = {
        adsEnabled: res.adsEnabled !== false,
        ads: Array.isArray(res.ads) ? res.ads : [],
      };
      setAdsState(next);
      saveCachedAds(next);
    };

    void refresh();
    const intervalId = window.setInterval(() => {
      void refresh();
    }, 5 * 60_000);

    const onUpdated = () => {
      void refresh();
    };
    window.addEventListener('demaadi:ads-updated', onUpdated);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener('demaadi:ads-updated', onUpdated);
    };
  }, []);

  const eligibleAds = useMemo(() => {
    if (!adsState.adsEnabled) return [];
    const today = getTodayDateString();
    return adsState.ads.filter((ad) => {
      if (!ad || ad.status !== 'Active') return false;
      if (ad.startDate && today < ad.startDate) return false;
      if (ad.endDate && today > ad.endDate) return false;
      return Boolean((ad.code || '').trim() || sanitizeHttpUrl(ad.linkUrl) || (ad.name || '').trim());
    });
  }, [adsState]);

  const hasAnyCodeAd = useMemo(
    () => eligibleAds.some((ad) => Boolean((ad.code || '').trim())),
    [eligibleAds],
  );

  useEffect(() => {
    if (eligibleAds.length <= 1) return;
    const rotateId = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % eligibleAds.length);
    }, hasAnyCodeAd ? 10_000 : 8_000);
    return () => {
      window.clearInterval(rotateId);
    };
  }, [eligibleAds.length, hasAnyCodeAd]);

  if (!adsState.adsEnabled) {
    return null;
  }

  const currentAd =
    eligibleAds.length > 0 ? eligibleAds[activeIndex % eligibleAds.length] : null;
  const safeHref = currentAd ? sanitizeHttpUrl(currentAd.linkUrl) : '';
  const hasCode = Boolean(currentAd && (currentAd.code || '').trim());
  const parsedAdSense = useMemo(
    () => (currentAd && hasCode ? parseAdSenseUnit(currentAd.code) : null),
    [currentAd, hasCode],
  );
  const adKey = currentAd ? `${currentAd.id || currentAd.name}-${activeIndex % Math.max(1, eligibleAds.length)}` : 'default-banner';

  const renderMarqueeItem = (ad: AdRecord, copyKey: string) => {
    const href = sanitizeHttpUrl(ad.linkUrl);
    const inner = (
      <span className="inline-flex shrink-0 items-center gap-2 pr-10 text-[12px] font-semibold text-slate-800 whitespace-nowrap">
        <span className="shrink-0 rounded bg-[#FFF7DA] px-1.5 py-0.5 text-[10px] font-extrabold tracking-wide text-[#8C4A0B] uppercase">
          Sponsored
        </span>
        <span className="font-bold">{ad.name}</span>
        {href && (
          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0B63B8]">
            <span>Learn more</span>
            <ExternalLink className="h-3 w-3" />
          </span>
        )}
      </span>
    );

    if (href) {
      return (
        <a
          key={copyKey}
          href={href}
          target="_blank"
          rel="noopener noreferrer sponsored"
          className="inline-flex shrink-0 items-center hover:text-[#C8161D]"
        >
          {inner}
        </a>
      );
    }
    return (
      <span key={copyKey} className="inline-flex shrink-0 items-center">
        {inner}
      </span>
    );
  };

  return (
    <aside
      aria-label="Sponsored advertisement"
      className="demaadi-ads-slot h-[1.5cm] max-h-[1.5cm] w-full max-w-full shrink-0 overflow-hidden border-b border-slate-200/90 bg-white px-2"
    >
      <div className={`mx-auto flex h-full max-h-[1.5cm] w-full min-w-0 max-w-full items-center justify-between gap-2 overflow-hidden`}>
        {currentAd ? (
          hasCode && parsedAdSense ? (
            <div
              key={adKey}
              className="flex h-full min-w-0 flex-1 items-center gap-2 overflow-hidden"
            >
              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-slate-500 uppercase">
                Ad
              </span>
              <DemaadiAdSenseSlot
                client={parsedAdSense.client}
                slot={parsedAdSense.slot}
                format={parsedAdSense.format}
              />
            </div>
          ) : hasCode ? (
            <div
              key={adKey}
              className="animate-ad-slide-in-left flex h-full min-w-0 flex-1 items-center gap-2 overflow-hidden"
            >
              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-slate-500 uppercase">
                Ad
              </span>
              <div className="h-full min-w-0 flex-1 overflow-hidden py-0.5">
                <iframe
                  title={currentAd.name || 'Advertisement'}
                  sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
                  referrerPolicy="no-referrer"
                  srcDoc={buildSandboxedAdDoc(currentAd.code)}
                  className="h-full w-full border-0 bg-transparent"
                />
              </div>
              {safeHref && (
                <a
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer sponsored"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-bold text-[#0B63B8] hover:bg-[#EAF5FF] whitespace-nowrap"
                >
                  <span>Visit</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          ) : hasAnyCodeAd ? (
            <div
              key={adKey}
              className="animate-ad-slide-in-left flex h-full min-w-0 flex-1 items-center overflow-hidden"
            >
              {renderMarqueeItem(currentAd, adKey)}
            </div>
          ) : (
            <div className="ad-marquee-container flex h-full min-w-0 flex-1 items-center overflow-hidden">
              <div className="animate-ad-scroll-left items-center">
                {eligibleAds.map((ad, idx) => renderMarqueeItem(ad, `a-${ad.id || idx}`))}
                {eligibleAds.length === 1 && renderMarqueeItem(eligibleAds[0], 'a-extra')}
                {eligibleAds.map((ad, idx) => renderMarqueeItem(ad, `b-${ad.id || idx}`))}
                {eligibleAds.length === 1 && renderMarqueeItem(eligibleAds[0], 'b-extra')}
              </div>
            </div>
          )
        ) : (
          <div className="flex h-full max-h-[1.5cm] w-full items-center gap-2 overflow-hidden">
            <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-slate-500 uppercase">
              Ad
            </span>
            <DemaadiAdSenseSlot />
          </div>
        )}
      </div>
    </aside>
  );
}
