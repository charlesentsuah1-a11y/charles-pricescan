const RAW_BASE = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

export function apiUrl(path: string): string {
  if (!RAW_BASE) {
    return path;
  }
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${RAW_BASE}${normalized}`;
}

export function isCrossOriginApi(): boolean {
  if (!RAW_BASE || typeof window === 'undefined') {
    return false;
  }
  try {
    return new URL(RAW_BASE, window.location.origin).origin !== window.location.origin;
  } catch {
    return false;
  }
}
