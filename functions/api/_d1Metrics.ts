export interface D1QueryMetrics {
  totalRowsRead: number;
  totalRowsWritten: number;
  queryCount: number;
  readLimitExceeded: boolean;
  lastErrorAt?: string;
  lastErrorMessage?: string;
  queries: Array<{
    sql: string;
    durationMs: number;
    rowsRead: number;
    module: string;
    timestamp: string;
  }>;
}

let d1MetricsState: D1QueryMetrics = {
  totalRowsRead: 0,
  totalRowsWritten: 0,
  queryCount: 0,
  readLimitExceeded: false,
  queries: [],
};

const queryCache = new Map<string, {data: unknown; expiresAt: number}>();
const CACHE_TTL_MS = 60_000; // 60s intelligent caching

export function getD1QueryMetrics(): D1QueryMetrics {
  return {
    ...d1MetricsState,
    queries: [...d1MetricsState.queries].slice(0, 100),
  };
}

export function recordD1QueryExecution(
  sql: string,
  rowsRead: number,
  rowsWritten: number,
  durationMs: number,
  module = 'worker',
): void {
  d1MetricsState.queryCount += 1;
  d1MetricsState.totalRowsRead += rowsRead;
  d1MetricsState.totalRowsWritten += rowsWritten;

  const sample = {
    sql: sql.slice(0, 120),
    durationMs: Math.round(durationMs),
    rowsRead,
    module,
    timestamp: new Date().toISOString(),
  };

  d1MetricsState.queries.unshift(sample);
  if (d1MetricsState.queries.length > 200) {
    d1MetricsState.queries.pop();
  }
}

export function recordD1ReadLimitError(errMsg: string): void {
  d1MetricsState.readLimitExceeded = true;
  d1MetricsState.lastErrorAt = new Date().toISOString();
  d1MetricsState.lastErrorMessage = errMsg;
}

export function getCachedD1Result<T>(cacheKey: string): T | null {
  const cached = queryCache.get(cacheKey);
  if (!cached) return null;
  if (Date.now() > cached.expiresAt) {
    queryCache.delete(cacheKey);
    return null;
  }
  return cached.data as T;
}

export function setCachedD1Result(cacheKey: string, data: unknown, ttlMs = CACHE_TTL_MS): void {
  queryCache.set(cacheKey, {data, expiresAt: Date.now() + ttlMs});
  if (queryCache.size > 500) {
    const firstKey = queryCache.keys().next().value;
    if (firstKey !== undefined) queryCache.delete(firstKey);
  }
}

export function invalidateD1Cache(): void {
  queryCache.clear();
}
