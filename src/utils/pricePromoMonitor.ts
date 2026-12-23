import type {PromoLifecycleStatus} from '../types/catalog.ts';

export const APP_TIMEZONE = 'Africa/Accra';
export const PRICE_HISTORY_RETENTION_DAYS = 40;
export const PROMO_ENDED_GRACE_DAYS = 2;
export const PROMO_INACTIVE_RETENTION_DAYS = 40;
export const HARVARD_DAGGER_SYMBOL = '\u2020'; // †

const YMD_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const DMY_REGEX = /^(\d{2})[-/](\d{2})[-/](\d{4})$/;

/**
 * Returns YYYY-MM-DD in consistent application timezone (Africa/Accra).
 */
export function getMonitorDateString(date: Date = new Date()): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: APP_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
    if (YMD_REGEX.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback to UTC (Africa/Accra is GMT+0 all year without DST)
  }
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatMonitorDateTime(isoStr: string | null | undefined): string {
  if (!isoStr) return 'Not recorded yet';
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return String(isoStr);
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: APP_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(dt);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} GMT`;
  } catch {
    return `${dt.toISOString().slice(0, 19).replace('T', ' ')} GMT`;
  }
}

export function normalizeMonitorDate(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === '0000-00-00' || trimmed === '1970-01-01') return '';

  const isoPrefix = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (isoPrefix) {
    return `${isoPrefix[1]}-${isoPrefix[2]}-${isoPrefix[3]}`;
  }

  const dmy = DMY_REGEX.exec(trimmed);
  if (dmy) {
    return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  }

  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return getMonitorDateString(new Date(parsed));
  }
  return '';
}

export function diffMonitorDays(fromYmd: string, toYmd: string): number {
  const mFrom = YMD_REGEX.exec((fromYmd || '').trim());
  const mTo = YMD_REGEX.exec((toYmd || '').trim());
  if (!mFrom || !mTo) return 0;
  const fromMs = Date.UTC(Number(mFrom[1]), Number(mFrom[2]) - 1, Number(mFrom[3]));
  const toMs = Date.UTC(Number(mTo[1]), Number(mTo[2]) - 1, Number(mTo[3]));
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) return 0;
  return Math.round((toMs - fromMs) / 86_400_000);
}

export function addMonitorDays(ymd: string, days: number): string {
  const m = YMD_REGEX.exec((ymd || '').trim());
  if (!m) return getMonitorDateString();
  const base = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  base.setUTCDate(base.getUTCDate() + days);
  const y = base.getUTCFullYear();
  const mo = String(base.getUTCMonth() + 1).padStart(2, '0');
  const d = String(base.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

export function extractUpstreamPromoDates(row: Record<string, unknown>): {
  promoStartDate: string;
  promoEndDate: string;
} {
  const startRaw =
    row['PROMO_START_DATE'] ??
    row['PROMO_START'] ??
    row['PROMO_FROM'] ??
    row['DT_PROMO_START'] ??
    row['DT_PROMO_FROM'] ??
    row['START_DATE'] ??
    row['FROM_DATE'] ??
    row['PROMO_FROM_DATE'];
  const endRaw =
    row['PROMO_END_DATE'] ??
    row['PROMO_END'] ??
    row['PROMO_TO'] ??
    row['DT_PROMO_END'] ??
    row['DT_PROMO_TO'] ??
    row['END_DATE'] ??
    row['TO_DATE'] ??
    row['PROMO_TO_DATE'];

  return {
    promoStartDate: normalizeMonitorDate(startRaw),
    promoEndDate: normalizeMonitorDate(endRaw),
  };
}

export function computePromoLifecycleStatus(params: {
  promoPrice: number;
  promoStartDate?: string;
  promoEndDate?: string;
  todayStr?: string;
  referenceDate?: string;
  existingStatus?: PromoLifecycleStatus;
  explicitlyEnded?: boolean;
}): PromoLifecycleStatus {
  const start = normalizeMonitorDate(params.promoStartDate);
  const end = normalizeMonitorDate(params.promoEndDate);
  const today =
    normalizeMonitorDate(params.todayStr || params.referenceDate) || getMonitorDateString();

  if (params.explicitlyEnded || params.promoPrice <= 0) {
    return 'Ended';
  }
  if (end && end < today) {
    return 'Ended';
  }
  if (start && start > today) {
    return 'Upcoming';
  }
  return 'Active';
}

export function formatPromoStatusDisplay(status: PromoLifecycleStatus): string {
  if (status === 'Ended') {
    return `Ended ${HARVARD_DAGGER_SYMBOL}`;
  }
  return status;
}

export function shouldRetainPriceHistoryRecord(
  _recordOrDate: string | {dateRecorded: string},
  _todayStr: string = getMonitorDateString(),
): boolean {
  // Permanent historical audit trail: never delete previous price history records
  return true;
}

export function evaluatePromoHistoryRetention<
  T extends {
    promoStatus: PromoLifecycleStatus;
    promoPrice: number;
    promoStartDate?: string;
    promoEndDate?: string;
    endedDate?: string;
    dateRecorded: string;
    changeReason?: string;
    changeType?: string;
  },
>(
  record: T,
  todayStr: string = getMonitorDateString(),
): {
  retain: boolean;
  resolvedStatus: PromoLifecycleStatus;
  resolvedEndedDate?: string;
  updatedRecord?: T;
} {
  const explicitlyEnded =
    record.promoStatus === 'Ended' ||
    record.changeReason === 'ended' ||
    record.changeType === 'ended_promo' ||
    Boolean(record.endedDate);
  const resolvedStatus = computePromoLifecycleStatus({
    promoPrice: record.promoPrice,
    promoStartDate: record.promoStartDate,
    promoEndDate: record.promoEndDate,
    todayStr,
    explicitlyEnded,
  });

  // Never delete active promotions, regardless of their age.
  if (resolvedStatus === 'Active') {
    const updatedRecord =
      record.promoStatus !== 'Active'
        ? ({...record, promoStatus: 'Active', endedDate: undefined} as T)
        : undefined;
    return {retain: true, resolvedStatus: 'Active', updatedRecord};
  }

  // Upcoming promotions remain retained until their start/end dates pass.
  if (resolvedStatus === 'Upcoming') {
    const updatedRecord =
      record.promoStatus !== 'Upcoming'
        ? ({...record, promoStatus: 'Upcoming', endedDate: undefined} as T)
        : undefined;
    return {retain: true, resolvedStatus: 'Upcoming', updatedRecord};
  }

  // Permanent historical audit trail: never delete ended promo records.
  // Transition status to Ended and stamp endedDate when past end date.
  const endRef =
    normalizeMonitorDate(record.endedDate) ||
    (record.promoEndDate && normalizeMonitorDate(record.promoEndDate) < todayStr
      ? normalizeMonitorDate(record.promoEndDate)
      : '') ||
    normalizeMonitorDate(record.dateRecorded) ||
    todayStr;

  const updatedRecord =
    record.promoStatus !== 'Ended' || record.endedDate !== endRef
      ? ({...record, promoStatus: 'Ended', endedDate: endRef} as T)
      : undefined;

  return {
    retain: true,
    resolvedStatus: 'Ended',
    resolvedEndedDate: endRef,
    updatedRecord,
  };
}

export interface PromoDateAlertRecord {
  itemCode: string;
  itemName: string;
  promoStartDate: string;
  promoEndDate: string;
  promoStatus: PromoLifecycleStatus;
  endedDate?: string;
  detectedAt?: string;
  dateRecorded?: string;
}

export interface PromoDateAlertsResult<T extends PromoDateAlertRecord> {
  todayStr: string;
  startingToday: T[];
  endingToday: T[];
  startingCount: number;
  endingCount: number;
  totalCount: number;
}

/**
 * Finds promos whose start date is today (starting today) and promos whose
 * end date is today or were marked ended today (ending today).
 * Deduplicates by item code (or name) keeping the latest detected record.
 */
export function computePromoDateAlerts<T extends PromoDateAlertRecord>(
  records: T[],
  todayStr: string = getMonitorDateString(),
): PromoDateAlertsResult<T> {
  const normalizedToday = normalizeMonitorDate(todayStr) || getMonitorDateString();
  const latestByItem = new Map<string, T>();

  for (const rec of records ?? []) {
    if (!rec) continue;
    const rawCode = String(rec.itemCode || '').trim().toUpperCase();
    const rawName = String(rec.itemName || '').trim().toUpperCase();
    const key = rawCode || rawName;
    if (!key) continue;
    const existing = latestByItem.get(key);
    const recTs = String(rec.detectedAt || rec.dateRecorded || '');
    const exTs = String(existing?.detectedAt || existing?.dateRecorded || '');
    if (!existing || recTs >= exTs) {
      latestByItem.set(key, rec);
    }
  }

  const startingToday: T[] = [];
  const endingToday: T[] = [];

  for (const rec of latestByItem.values()) {
    const startDate = normalizeMonitorDate(rec.promoStartDate);
    const endDate = normalizeMonitorDate(rec.promoEndDate);
    const endedOn = normalizeMonitorDate(rec.endedDate);

    if (startDate === normalizedToday && rec.promoStatus !== 'Ended') {
      startingToday.push(rec);
    }
    if (
      endDate === normalizedToday ||
      (rec.promoStatus === 'Ended' && endedOn === normalizedToday)
    ) {
      endingToday.push(rec);
    }
  }

  startingToday.sort((a, b) => a.itemName.localeCompare(b.itemName));
  endingToday.sort((a, b) => a.itemName.localeCompare(b.itemName));

  return {
    todayStr: normalizedToday,
    startingToday,
    endingToday,
    startingCount: startingToday.length,
    endingCount: endingToday.length,
    totalCount: startingToday.length + endingToday.length,
  };
}


