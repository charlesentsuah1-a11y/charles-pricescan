import type {PromoChangeReason, PromoLifecycleStatus} from '../types/catalog.ts';
import {normalizeMonitorDate} from './pricePromoMonitor.ts';

export type ExpiryRemarkLabel = 'Expired' | 'Expiring Soon' | 'Near Expiry' | 'Valid' | '';

export interface ExpiryRemarkInfo {
  label: ExpiryRemarkLabel;
  daysLeft: number | null;
  detail: string;
  toneClass: string;
  pdfRgb: string;
}

/**
 * Formats any date string consistently as YYYY-MM-DD (empty string when missing/invalid).
 */
export function formatConsistentDate(raw: string | undefined | null): string {
  return normalizeMonitorDate(raw);
}

/**
 * Computes signed whole-day difference (target - base) in UTC to avoid DST shifts.
 */
export function diffIsoCalendarDays(targetIso: string, baseIso: string): number | null {
  const tNorm = formatConsistentDate(targetIso);
  const bNorm = formatConsistentDate(baseIso);
  if (!tNorm || !bNorm) return null;
  const tp = tNorm.split('-').map(Number);
  const bp = bNorm.split('-').map(Number);
  if (tp.length !== 3 || bp.length !== 3) return null;
  const tMs = Date.UTC(tp[0], tp[1] - 1, tp[2]);
  const bMs = Date.UTC(bp[0], bp[1] - 1, bp[2]);
  if (Number.isNaN(tMs) || Number.isNaN(bMs)) return null;
  return Math.round((tMs - bMs) / 86_400_000);
}

/**
 * Standardized Expiry Report remark status matching required classifications:
 * Expired | Expiring Soon | Near Expiry | Valid
 */
export function getExpiryRemark(
  expiryDate: string | undefined | null,
  todayStr: string,
): ExpiryRemarkInfo {
  const daysLeft = diffIsoCalendarDays(expiryDate || '', todayStr);
  if (daysLeft === null) {
    return {
      label: '',
      daysLeft: null,
      detail: '—',
      toneClass: 'text-slate-500',
      pdfRgb: '0.35 0.40 0.48',
    };
  }
  if (daysLeft < 0) {
    const overdue = Math.abs(daysLeft);
    return {
      label: 'Expired',
      daysLeft,
      detail: `Expired (${overdue} ${overdue === 1 ? 'day' : 'days'} ago)`,
      toneClass: 'text-[#C8161D]',
      pdfRgb: '0.784 0.086 0.114',
    };
  }
  if (daysLeft === 0) {
    return {
      label: 'Expiring Soon',
      daysLeft: 0,
      detail: 'Expiring Soon (Today)',
      toneClass: 'text-[#C8161D]',
      pdfRgb: '0.784 0.086 0.114',
    };
  }
  if (daysLeft <= 7) {
    return {
      label: 'Expiring Soon',
      daysLeft,
      detail: `Expiring Soon (${daysLeft} ${daysLeft === 1 ? 'day' : 'days'})`,
      toneClass: 'text-[#B45309]',
      pdfRgb: '0.78 0.42 0.04',
    };
  }
  if (daysLeft <= 30) {
    return {
      label: 'Near Expiry',
      daysLeft,
      detail: `Near Expiry (${daysLeft} days)`,
      toneClass: 'text-[#B45309]',
      pdfRgb: '0.78 0.42 0.04',
    };
  }
  return {
    label: 'Valid',
    daysLeft,
    detail: `Valid (${daysLeft} days)`,
    toneClass: 'text-[#0F8A4B]',
    pdfRgb: '0.06 0.54 0.29',
  };
}

/**
 * Formats a promotional start & end date range consistently.
 */
export function formatPromoPeriod(
  startDate?: string | null,
  endDate?: string | null,
): string {
  const start = formatConsistentDate(startDate);
  const end = formatConsistentDate(endDate);
  if (start && end) return `${start} - ${end}`;
  if (start && !end) return `${start} - Open`;
  if (!start && end) return `— - ${end}`;
  return '';
}

export interface PromoPriceSnapshotInput {
  normalPrice: number;
  previousNormalPrice?: number;
  newNormalPrice?: number;
  promoPrice: number;
  previousPromoPrice?: number;
  newPromoPrice?: number;
  promoStatus: PromoLifecycleStatus;
  changeReason: PromoChangeReason;
}

export interface ResolvedPromoPrices {
  oldPrice: number;
  newPrice: number;
  oldPromoPrice: number;
  newPromoPrice: number;
}

/**
 * Resolves Old/New Regular & Promo prices consistently without fabricating missing data.
 */
export function resolvePromoPrices(rec: PromoPriceSnapshotInput): ResolvedPromoPrices {
  const isEnded = rec.promoStatus === 'Ended' || rec.changeReason === 'ended';
  const newPrice =
    typeof rec.newNormalPrice === 'number' && rec.newNormalPrice > 0
      ? rec.newNormalPrice
      : rec.normalPrice || 0;
  const oldPrice =
    typeof rec.previousNormalPrice === 'number' && rec.previousNormalPrice > 0
      ? rec.previousNormalPrice
      : rec.normalPrice || 0;
  const oldPromoPrice =
    typeof rec.previousPromoPrice === 'number' && rec.previousPromoPrice > 0
      ? rec.previousPromoPrice
      : 0;
  const newPromoPrice =
    typeof rec.newPromoPrice === 'number'
      ? rec.newPromoPrice
      : isEnded
        ? 0
        : rec.promoPrice || 0;

  return {oldPrice, newPrice, oldPromoPrice, newPromoPrice};
}

export interface PromoChangeLabelInput extends PromoPriceSnapshotInput {
  promoStartDate?: string;
  promoEndDate?: string;
  previousPromoStartDate?: string;
  previousPromoEndDate?: string;
}

/**
 * Describes the exact nature of a promotional change for Promo Price Report preview & export.
 */
export function describePromoChange(
  rec: PromoChangeLabelInput,
  todayStr: string,
): string {
  const start = formatConsistentDate(rec.promoStartDate);
  const end = formatConsistentDate(rec.promoEndDate);
  const prevStart = formatConsistentDate(rec.previousPromoStartDate);
  const prevEnd = formatConsistentDate(rec.previousPromoEndDate);
  const today = formatConsistentDate(todayStr) || todayStr;

  let base = 'Promo Updated';
  if (rec.changeReason === 'ended' || rec.promoStatus === 'Ended') {
    if (end && end < today) {
      base = 'Promo Ended';
    } else {
      base = 'Discontinued';
    }
  } else if (rec.changeReason === 'new_promo') {
    base = 'New Promo';
  } else if (rec.changeReason === 'price_changed') {
    base = 'Promo Price Changed';
  } else if (rec.changeReason === 'regular_price_changed') {
    base = 'Regular Price Changed';
  } else if (rec.changeReason === 'period_changed') {
    const startChanged = Boolean(start && prevStart && start !== prevStart);
    const endChanged = Boolean(end && prevEnd && end !== prevEnd);
    if (endChanged && end > prevEnd && !startChanged) {
      base = 'Promo Extended';
    } else if (startChanged && !endChanged) {
      base = 'Start Date Changed';
    } else if (endChanged && !startChanged) {
      base = 'End Date Changed';
    } else {
      base = 'Period Changed';
    }
  }

  if (rec.promoStatus === 'Active' && end) {
    const daysLeft = diffIsoCalendarDays(end, today);
    if (daysLeft !== null && daysLeft >= 0 && daysLeft <= 7) {
      return `${base} (Ending Soon)`;
    }
  }

  return base;
}

/**
 * Exact rounded price difference: New Price - Old Price.
 */
export function computePriceDifference(oldPrice: number, newPrice: number): number {
  return Math.round((newPrice - oldPrice) * 100) / 100;
}
