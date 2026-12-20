import type {
  ExpiryRegisterRecord,
  PromoChangeReason,
  PromoLifecycleStatus,
  StockReceiptRecord,
} from '../types/catalog.ts';
import {normalizeItemCodeNumber} from './itemCode.ts';
import {normalizeMonitorDate} from './pricePromoMonitor.ts';

export type StandardExpirySortOption =
  | 'expiryAsc'
  | 'expiryDesc'
  | 'valueDesc'
  | 'valueAsc'
  | 'qtyDesc'
  | 'qtyAsc'
  | 'nameAsc'
  | 'nameDesc'
  | 'zoneAsc'
  | 'storeAsc'
  | 'deptAsc';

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

function roundQty(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1000) / 1000;
}

function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function normalizeDescriptionKey(raw: string | undefined | null): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

function addDaysIsoUtc(dateStr: string, days: number): string {
  const norm = formatConsistentDate(dateStr);
  if (!norm) return dateStr;
  const parts = norm.split('-').map(Number);
  if (parts.length !== 3) return norm;
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Formats unique non-empty labels compactly (e.g. "Accra", "Accra, Kumasi", "Accra (+3)").
 */
function formatUniqueLabels(values: Iterable<string>, maxInline = 3, fallback = ''): string {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const clean = String(raw ?? '').trim();
    if (!clean) continue;
    const key = clean.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(clean);
  }
  if (unique.length === 0) return fallback;
  if (unique.length <= maxInline) return unique.join(', ');
  return `${unique[0]} (+${unique.length - 1})`;
}

function canonicalNumericCodeKey(validCode: string): string {
  const stripped = validCode.replace(/^0+/, '');
  return stripped || '0';
}

/**
 * Builds a two-pass description -> unique numeric Item Code lookup so an uncoded row
 * can merge with its coded counterpart without ever merging two distinct Item Codes.
 */
function buildUniqueDescToCodeMap<T>(
  records: readonly T[],
  getItemCode: (r: T) => string | undefined | null,
  getDescription: (r: T) => string | undefined | null,
): Map<string, string> {
  const descToCode = new Map<string, string>();
  const descToCanon = new Map<string, string>();
  for (let i = 0; i < records.length; i += 1) {
    const code = normalizeItemCodeNumber(getItemCode(records[i]));
    if (!code) continue;
    const desc = normalizeDescriptionKey(getDescription(records[i]));
    if (!desc) continue;
    const canon = canonicalNumericCodeKey(code);
    const existingCanon = descToCanon.get(desc);
    if (existingCanon === undefined) {
      descToCanon.set(desc, canon);
      descToCode.set(desc, code);
    } else if (existingCanon !== canon) {
      // Mark ambiguous descriptions so two distinct valid codes are never falsely merged
      descToCanon.set(desc, '');
      descToCode.set(desc, '');
    }
  }
  return descToCode;
}

function resolveCanonicalItemKey(
  itemCode: string | undefined | null,
  itemName: string | undefined | null,
  fallbackId: string,
  descToCode: Map<string, string>,
): {canonicalKey: string; validCode: string} {
  const validCode = normalizeItemCodeNumber(itemCode);
  if (validCode) {
    return {canonicalKey: `code:${canonicalNumericCodeKey(validCode)}`, validCode};
  }
  const descKey = normalizeDescriptionKey(itemName);
  if (descKey) {
    const uniqueCode = descToCode.get(descKey);
    if (uniqueCode) {
      return {canonicalKey: `code:${canonicalNumericCodeKey(uniqueCode)}`, validCode: uniqueCode};
    }
    return {canonicalKey: `desc:${descKey}`, validCode: ''};
  }
  return {canonicalKey: `id:${fallbackId}`, validCode: ''};
}

export interface ConsolidatedExpirySummaryMetrics {
  matchingRecords: number;
  totalQty: number;
  totalValue: number;
  expiredCount: number;
  expiredValue: number;
  expiring7DaysCount: number;
  expiring14DaysCount: number;
  expiring30DaysCount: number;
  expiring30DaysValue: number;
}

/**
 * Read-only consolidation for Expiry Register records:
 * merges entries sharing the same (Item Code or Description) + normalized Expiry Date,
 * sums their quantities and values, keeps distinct expiry dates separate, and recomputes summary metrics.
 */
export function consolidateExpiryRegisterRecords(
  records: readonly ExpiryRegisterRecord[],
  todayStr: string,
): {records: ExpiryRegisterRecord[]; summary: ConsolidatedExpirySummaryMetrics} {
  const today = formatConsistentDate(todayStr) || todayStr;
  const plus7Str = addDaysIsoUtc(today, 7);
  const plus14Str = addDaysIsoUtc(today, 14);
  const plus30Str = addDaysIsoUtc(today, 30);

  const descToCode = buildUniqueDescToCodeMap(
    records,
    (r) => r.itemCode,
    (r) => r.itemName,
  );

  interface ExpiryMergeBucket {
    primary: ExpiryRegisterRecord;
    validCode: string;
    normExp: string;
    qty: number;
    value: number;
    firstPositivePrice: number;
    pricesUniform: boolean;
    count: number;
    stores?: string[];
    zones?: string[];
    depts?: string[];
    groups?: string[];
    subGroups?: string[];
    lots?: string[];
  }

  const buckets = new Map<string, ExpiryMergeBucket>();
  const ordered: ExpiryMergeBucket[] = [];

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const normExp = formatConsistentDate(rec.expiryDate) || (rec.expiryDate || '').trim();
    const {canonicalKey, validCode} = resolveCanonicalItemKey(
      rec.itemCode,
      rec.itemName,
      rec.id,
      descToCode,
    );
    const key = `${canonicalKey}||${normExp}`;
    const existing = buckets.get(key);

    if (!existing) {
      const bucket: ExpiryMergeBucket = {
        primary: rec,
        validCode,
        normExp,
        qty: Number(rec.balanceQty) || 0,
        value: Number(rec.valueOfGoods) || 0,
        firstPositivePrice: Number(rec.price) > 0 ? Number(rec.price) : 0,
        pricesUniform: true,
        count: 1,
      };
      buckets.set(key, bucket);
      ordered.push(bucket);
      continue;
    }

    if (existing.count === 1) {
      const p = existing.primary;
      existing.stores = p.store && p.store !== 'UNSPECIFIED' ? [p.store] : [];
      existing.zones = p.zone && p.zone !== 'UNSPECIFIED' ? [p.zone] : [];
      existing.depts = p.department && p.department !== 'UNSPECIFIED' ? [p.department] : [];
      existing.groups = p.group && p.group !== 'UNSPECIFIED' ? [p.group] : [];
      existing.subGroups = p.subGroup && p.subGroup !== 'UNSPECIFIED' ? [p.subGroup] : [];
      existing.lots = p.lotNo ? [p.lotNo] : [];
    }

    existing.count += 1;
    existing.qty += Number(rec.balanceQty) || 0;
    existing.value += Number(rec.valueOfGoods) || 0;
    if (!existing.validCode && validCode) {
      existing.validCode = validCode;
    }
    const recPrice = Number(rec.price) || 0;
    if (recPrice > 0) {
      if (existing.firstPositivePrice === 0) {
        existing.firstPositivePrice = recPrice;
      } else if (Math.abs(existing.firstPositivePrice - recPrice) >= 0.005) {
        existing.pricesUniform = false;
      }
    }
    if (rec.store && rec.store !== 'UNSPECIFIED') existing.stores!.push(rec.store);
    if (rec.zone && rec.zone !== 'UNSPECIFIED') existing.zones!.push(rec.zone);
    if (rec.department && rec.department !== 'UNSPECIFIED') existing.depts!.push(rec.department);
    if (rec.group && rec.group !== 'UNSPECIFIED') existing.groups!.push(rec.group);
    if (rec.subGroup && rec.subGroup !== 'UNSPECIFIED') existing.subGroups!.push(rec.subGroup);
    if (rec.lotNo) existing.lots!.push(rec.lotNo);
    if (rec.itemName && rec.itemName.trim().length > existing.primary.itemName.trim().length) {
      existing.primary = {...existing.primary, itemName: rec.itemName};
    }
  }

  const merged: ExpiryRegisterRecord[] = new Array(ordered.length);
  let totalQty = 0;
  let totalValue = 0;
  let expiredCount = 0;
  let expiredValue = 0;
  let expiring7DaysCount = 0;
  let expiring14DaysCount = 0;
  let expiring30DaysCount = 0;
  let expiring30DaysValue = 0;

  for (let i = 0; i < ordered.length; i += 1) {
    const b = ordered[i];
    const p = b.primary;
    const qty = roundQty(b.qty);
    const val = roundCurrency(b.value);
    const price =
      b.count === 1
        ? Number(p.price) || 0
        : b.pricesUniform
          ? b.firstPositivePrice
          : qty > 0
            ? roundCurrency(val / qty)
            : b.firstPositivePrice;

    const record: ExpiryRegisterRecord =
      b.count === 1
        ? {
            ...p,
            itemCode: b.validCode || undefined,
            expiryDate: b.normExp,
            balanceQty: qty,
            price,
            valueOfGoods: val,
          }
        : {
            id: p.id,
            itemCode: b.validCode || undefined,
            store: formatUniqueLabels(b.stores || [], 3, 'UNSPECIFIED'),
            zone: formatUniqueLabels(b.zones || [], 2, 'UNSPECIFIED'),
            department: formatUniqueLabels(b.depts || [], 2, 'UNSPECIFIED'),
            group: formatUniqueLabels(b.groups || [], 2, 'UNSPECIFIED'),
            subGroup: formatUniqueLabels(b.subGroups || [], 2, 'UNSPECIFIED'),
            itemName: p.itemName,
            lotNo: formatUniqueLabels(b.lots || [], 2, ''),
            expiryDate: b.normExp,
            balanceQty: qty,
            price,
            valueOfGoods: val,
          };

    merged[i] = record;
    totalQty += qty;
    totalValue += val;
    if (b.normExp && b.normExp < today) {
      expiredCount += 1;
      expiredValue += val;
    } else if (b.normExp) {
      if (b.normExp <= plus7Str) expiring7DaysCount += 1;
      if (b.normExp <= plus14Str) expiring14DaysCount += 1;
      if (b.normExp <= plus30Str) {
        expiring30DaysCount += 1;
        expiring30DaysValue += val;
      }
    }
  }

  return {
    records: merged,
    summary: {
      matchingRecords: merged.length,
      totalQty: roundCurrency(totalQty),
      totalValue: roundCurrency(totalValue),
      expiredCount,
      expiredValue: roundCurrency(expiredValue),
      expiring7DaysCount,
      expiring14DaysCount,
      expiring30DaysCount,
      expiring30DaysValue: roundCurrency(expiring30DaysValue),
    },
  };
}

/**
 * Sorts consolidated ExpiryRegisterRecord entries using the exact same sort options everywhere.
 */
export function sortExpiryRegisterRecords(
  records: ExpiryRegisterRecord[],
  sortBy: StandardExpirySortOption = 'expiryAsc',
): ExpiryRegisterRecord[] {
  const copy = [...records];
  if (sortBy === 'expiryAsc') {
    copy.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate) || b.valueOfGoods - a.valueOfGoods);
  } else if (sortBy === 'expiryDesc') {
    copy.sort((a, b) => b.expiryDate.localeCompare(a.expiryDate) || b.valueOfGoods - a.valueOfGoods);
  } else if (sortBy === 'valueDesc') {
    copy.sort((a, b) => b.valueOfGoods - a.valueOfGoods);
  } else if (sortBy === 'valueAsc') {
    copy.sort((a, b) => a.valueOfGoods - b.valueOfGoods);
  } else if (sortBy === 'qtyDesc') {
    copy.sort((a, b) => b.balanceQty - a.balanceQty);
  } else if (sortBy === 'qtyAsc') {
    copy.sort((a, b) => a.balanceQty - b.balanceQty);
  } else if (sortBy === 'nameAsc') {
    copy.sort((a, b) => a.itemName.localeCompare(b.itemName));
  } else if (sortBy === 'nameDesc') {
    copy.sort((a, b) => b.itemName.localeCompare(a.itemName));
  } else if (sortBy === 'zoneAsc') {
    copy.sort((a, b) => a.zone.localeCompare(b.zone) || a.expiryDate.localeCompare(b.expiryDate));
  } else if (sortBy === 'storeAsc') {
    copy.sort((a, b) => a.store.localeCompare(b.store) || a.expiryDate.localeCompare(b.expiryDate));
  } else if (sortBy === 'deptAsc') {
    copy.sort(
      (a, b) => a.department.localeCompare(b.department) || a.expiryDate.localeCompare(b.expiryDate),
    );
  }
  return copy;
}

/**
 * Read-only consolidation for Stock Receipt / Store Expiry records:
 * merges entries sharing the same (Item Code or Description) + normalized Expiry Date,
 * summing quantity and cartons while keeping distinct expiry dates separate.
 */
export function consolidateStockReceiptRecords(
  records: readonly StockReceiptRecord[],
): StockReceiptRecord[] {
  const descToCode = buildUniqueDescToCodeMap(
    records,
    (r) => r.itemCode,
    (r) => r.itemName,
  );

  interface ReceiptMergeBucket {
    primary: StockReceiptRecord;
    validCode: string;
    normExp: string;
    qty: number;
    cartons: number;
    latestReceivedDate: string;
    latestCreatedAt: string;
    latestUpdatedAt: string;
    count: number;
    stores?: string[];
    depts?: string[];
    barcodes?: string[];
    receivers?: string[];
    receiverNames?: string[];
  }

  const buckets = new Map<string, ReceiptMergeBucket>();
  const ordered: ReceiptMergeBucket[] = [];

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const normExp = formatConsistentDate(rec.expiryDate) || (rec.expiryDate || '').trim();
    const normRecDate = formatConsistentDate(rec.receivedDate) || (rec.receivedDate || '').trim();
    const {canonicalKey, validCode} = resolveCanonicalItemKey(
      rec.itemCode,
      rec.itemName,
      rec.id,
      descToCode,
    );
    const key = `${canonicalKey}||${normExp}`;
    const recCartons =
      typeof rec.cartons === 'number' && rec.cartons > 0 ? rec.cartons : rec.quantity;
    const existing = buckets.get(key);

    if (!existing) {
      const bucket: ReceiptMergeBucket = {
        primary: rec,
        validCode,
        normExp,
        qty: Number(rec.quantity) || 0,
        cartons: Number(recCartons) || 0,
        latestReceivedDate: normRecDate,
        latestCreatedAt: rec.createdAt || '',
        latestUpdatedAt: rec.updatedAt || rec.createdAt || '',
        count: 1,
      };
      buckets.set(key, bucket);
      ordered.push(bucket);
      continue;
    }

    if (existing.count === 1) {
      const p = existing.primary;
      existing.stores = p.storeBranch ? [p.storeBranch] : [];
      existing.depts = p.department ? [p.department] : [];
      existing.barcodes = p.barcode ? [p.barcode] : [];
      existing.receivers = p.receivedBy ? [p.receivedBy] : [];
      existing.receiverNames = p.receivedByName ? [p.receivedByName] : [];
    }

    existing.count += 1;
    existing.qty += Number(rec.quantity) || 0;
    existing.cartons += Number(recCartons) || 0;
    if (!existing.validCode && validCode) {
      existing.validCode = validCode;
    }
    if (normRecDate && normRecDate > existing.latestReceivedDate) {
      existing.latestReceivedDate = normRecDate;
    }
    if ((rec.createdAt || '') > existing.latestCreatedAt) {
      existing.latestCreatedAt = rec.createdAt || '';
    }
    if ((rec.updatedAt || rec.createdAt || '') > existing.latestUpdatedAt) {
      existing.latestUpdatedAt = rec.updatedAt || rec.createdAt || '';
    }
    if (rec.storeBranch) existing.stores!.push(rec.storeBranch);
    if (rec.department) existing.depts!.push(rec.department);
    if (rec.barcode) existing.barcodes!.push(rec.barcode);
    if (rec.receivedBy) existing.receivers!.push(rec.receivedBy);
    if (rec.receivedByName) existing.receiverNames!.push(rec.receivedByName);
    if (rec.itemName && rec.itemName.trim().length > existing.primary.itemName.trim().length) {
      existing.primary = {...existing.primary, itemName: rec.itemName};
    }
  }

  return ordered.map((b) => {
    const p = b.primary;
    const qty = roundQty(b.qty);
    const cartons = roundQty(b.cartons);
    if (b.count === 1) {
      return {
        ...p,
        itemCode: b.validCode || p.itemCode,
        receivedDate: b.latestReceivedDate,
        expiryDate: b.normExp,
        quantity: qty,
        cartons,
      };
    }
    return {
      ...p,
      itemCode: b.validCode || p.itemCode,
      receivedDate: b.latestReceivedDate,
      expiryDate: b.normExp,
      quantity: qty,
      cartons,
      storeBranch: formatUniqueLabels(b.stores || [], 3, p.storeBranch),
      department: formatUniqueLabels(b.depts || [], 2, p.department || 'GENERAL'),
      barcode: formatUniqueLabels(b.barcodes || [], 2, p.barcode || '') || undefined,
      receivedBy: formatUniqueLabels(b.receivers || [], 2, p.receivedBy),
      receivedByName: formatUniqueLabels(b.receiverNames || [], 2, p.receivedByName || '') || undefined,
      status: p.status ?? 'saved',
      createdAt: b.latestCreatedAt || p.createdAt,
      updatedAt: b.latestUpdatedAt || p.updatedAt,
    };
  });
}

/**
 * Deduplicates report rows by composite key while preserving the most recent record.
 */
export function dedupeByKeyLatest<T>(
  records: readonly T[],
  getKey: (record: T) => string,
  getTimestamp: (record: T) => string,
): T[] {
  const best = new Map<string, {record: T; ts: string}>();
  const order: string[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const key = getKey(rec);
    const ts = getTimestamp(rec) || '';
    const existing = best.get(key);
    if (!existing) {
      best.set(key, {record: rec, ts});
      order.push(key);
    } else if (ts > existing.ts) {
      best.set(key, {record: rec, ts});
    }
  }
  return order.map((k) => best.get(k)!.record);
}

