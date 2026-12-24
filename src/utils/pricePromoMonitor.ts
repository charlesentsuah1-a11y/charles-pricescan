import type {PromoLifecycleStatus} from '../types/catalog.ts';

export const APP_TIMEZONE = 'Africa/Accra';
export const PRICE_HISTORY_RETENTION_DAYS = 40;
export const PROMO_ENDED_GRACE_DAYS = 3;
export const PROMO_ENDED_REPORT_WINDOW_DAYS = 7;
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

/**
 * Exact completion percentage — never rounds up to 100% unless processed >= total.
 * Returns up to 1 decimal place (e.g. 99.4, 73.2, or 100 strictly when complete).
 */
export function computeExactPercent(processed: number, total: number): number {
  if (!Number.isFinite(processed) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }
  const safeProcessed = Math.max(0, Math.min(total, processed));
  if (safeProcessed >= total) {
    return 100;
  }
  const raw = (safeProcessed / total) * 100;
  const rounded = Math.floor(raw * 10) / 10;
  return Math.min(99.9, Math.max(0, rounded));
}

export function formatExactPercent(processed: number, total: number): string {
  const pct = computeExactPercent(processed, total);
  if (pct === 0 || pct === 100) return `${pct}%`;
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
}

const CLEARANCE_KEYWORDS_RE =
  /\b(REDUCED\s+TO\s+CLEAR|TO\s+CLEAR|CLEARANCE|MARKDOWN|SHORT\s*DATE|RTC)\b/i;

function parseNumericPriceValue(val: number | string | null | undefined): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val !== 'string') return 0;
  const cleaned = val.replace(/[^0-9.-]/g, '').trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Detects whether an item is "Reduced to Clear" via clearance keywords
 * or an active significant markdown (>= 30% off normal selling price).
 */
export function isReducedToClearItem(input: {
  itemName?: string;
  department?: string;
  type?: string;
  category?: string;
  normalPrice?: number | string;
  sellingPrice?: number | string;
  promoPrice?: number | string;
  promoStatus?: PromoLifecycleStatus | string;
}): boolean {
  if (input.promoStatus === 'Ended') return false;
  const combinedText = [
    input.itemName || '',
    input.department || '',
    input.type || '',
    input.category || '',
  ].join(' ');
  if (CLEARANCE_KEYWORDS_RE.test(combinedText)) {
    return true;
  }
  const normal = parseNumericPriceValue(input.normalPrice ?? input.sellingPrice);
  const promo = parseNumericPriceValue(input.promoPrice);
  if (normal > 0 && promo > 0 && promo < normal) {
    const discountPct = ((normal - promo) / normal) * 100;
    if (discountPct >= 30) {
      return true;
    }
  }
  return false;
}

export interface ReductionResumeInfo {
  endsDate: string;
  resumesDate: string;
  daysLeft: number | null;
  isEndingSoon: boolean;
  isEnded: boolean;
  message: string;
}

/**
 * Builds a clear human message stating when a reduction ends and normal price resumes.
 */
export function getReductionResumeInfo(params: {
  promoEndDate?: string;
  normalPrice?: number | string;
  todayStr?: string;
}): ReductionResumeInfo {
  const today = normalizeMonitorDate(params.todayStr) || getMonitorDateString();
  const endsDate = normalizeMonitorDate(params.promoEndDate);
  const normalVal = parseNumericPriceValue(params.normalPrice);
  const normalText = normalVal > 0 ? `GH₵ ${normalVal.toFixed(2)}` : 'normal price';

  if (!endsDate) {
    return {
      endsDate: '',
      resumesDate: '',
      daysLeft: null,
      isEndingSoon: false,
      isEnded: false,
      message: `End date not set — verify when ${normalText} resumes`,
    };
  }

  const resumesDate = addMonitorDays(endsDate, 1);
  const daysLeft = diffMonitorDays(today, endsDate);

  if (daysLeft < 0) {
    return {
      endsDate,
      resumesDate,
      daysLeft,
      isEndingSoon: false,
      isEnded: true,
      message: `Reduction ended ${endsDate} · ${normalText} resumed ${resumesDate}`,
    };
  }
  if (daysLeft === 0) {
    return {
      endsDate,
      resumesDate,
      daysLeft: 0,
      isEndingSoon: true,
      isEnded: false,
      message: `Reduction ends today (${endsDate}) · ${normalText} resumes tomorrow (${resumesDate})`,
    };
  }
  if (daysLeft === 1) {
    return {
      endsDate,
      resumesDate,
      daysLeft: 1,
      isEndingSoon: true,
      isEnded: false,
      message: `Reduction ends tomorrow (${endsDate}) · ${normalText} resumes ${resumesDate}`,
    };
  }
  return {
    endsDate,
    resumesDate,
    daysLeft,
    isEndingSoon: daysLeft <= 3,
    isEnded: false,
    message: `Reduction ends ${endsDate} (${daysLeft} days left) · ${normalText} resumes ${resumesDate}`,
  };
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
  department?: string;
  normalPrice?: number;
  promoPrice?: number;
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
  endedRecent3Days: T[];
  endedPast7Days: T[];
  reducedToClear: T[];
  startingCount: number;
  endingCount: number;
  endedRecent3DaysCount: number;
  endedPast7DaysCount: number;
  reducedToClearCount: number;
  totalCount: number;
}

/**
 * Finds:
 * - promos starting today
 * - promos ending today or that ended within the last 3 days (3-day ended alert retention)
 * - promos ended in the past 7 days (for reporting)
 * - reduced-to-clear items currently active (with end dates so normal price resume is clear)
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
  const endedRecent3Days: T[] = [];
  const endedPast7Days: T[] = [];
  const reducedToClear: T[] = [];

  for (const rec of latestByItem.values()) {
    const startDate = normalizeMonitorDate(rec.promoStartDate);
    const endDate = normalizeMonitorDate(rec.promoEndDate);
    const endedOn = normalizeMonitorDate(rec.endedDate) || endDate || normalizeMonitorDate(rec.dateRecorded);

    if (startDate === normalizedToday && rec.promoStatus !== 'Ended') {
      startingToday.push(rec);
    }

    const isEndedStatus = rec.promoStatus === 'Ended';
    if (isEndedStatus && endedOn) {
      const daysSinceEnded = diffMonitorDays(endedOn, normalizedToday);
      // 3-day alert window (today = 0, yesterday = 1, 2 days ago = 2 -> stays for 3 days)
      if (daysSinceEnded >= 0 && daysSinceEnded < PROMO_ENDED_GRACE_DAYS) {
        endedRecent3Days.push(rec);
      }
      // Past 7 days window (0..6 days ago inclusive)
      if (daysSinceEnded >= 0 && daysSinceEnded < PROMO_ENDED_REPORT_WINDOW_DAYS) {
        endedPast7Days.push(rec);
      }
    }

    const endsToday = endDate === normalizedToday;
    const endedWithinAlertWindow =
      isEndedStatus &&
      endedOn &&
      diffMonitorDays(endedOn, normalizedToday) >= 0 &&
      diffMonitorDays(endedOn, normalizedToday) < PROMO_ENDED_GRACE_DAYS;
    if (endsToday || endedWithinAlertWindow) {
      endingToday.push(rec);
    }

    if (
      !isEndedStatus &&
      isReducedToClearItem({
        itemName: rec.itemName,
        department: rec.department,
        normalPrice: rec.normalPrice,
        promoPrice: rec.promoPrice,
        promoStatus: rec.promoStatus,
      })
    ) {
      reducedToClear.push(rec);
    }
  }

  startingToday.sort((a, b) => a.itemName.localeCompare(b.itemName));
  endingToday.sort((a, b) => a.itemName.localeCompare(b.itemName));
  endedRecent3Days.sort((a, b) => (b.endedDate || b.promoEndDate || '').localeCompare(a.endedDate || a.promoEndDate || ''));
  endedPast7Days.sort((a, b) => (b.endedDate || b.promoEndDate || '').localeCompare(a.endedDate || a.promoEndDate || ''));
  reducedToClear.sort((a, b) => (a.promoEndDate || '9999-12-31').localeCompare(b.promoEndDate || '9999-12-31'));

  return {
    todayStr: normalizedToday,
    startingToday,
    endingToday,
    endedRecent3Days,
    endedPast7Days,
    reducedToClear,
    startingCount: startingToday.length,
    endingCount: endingToday.length,
    endedRecent3DaysCount: endedRecent3Days.length,
    endedPast7DaysCount: endedPast7Days.length,
    reducedToClearCount: reducedToClear.length,
    totalCount: startingToday.length + endingToday.length + reducedToClear.length,
  };
}


