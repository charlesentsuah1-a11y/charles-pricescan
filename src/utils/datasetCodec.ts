import type {
  CatalogSeedPayload,
  CatalogTuple,
  ExpiryRegisterDataset,
  ExpiryRegisterTuple,
} from '../types/catalog.ts';

/**
 * Compact wire/disk format for default-catalog.json where repeated department
 * strings (191 unique across 12,149 items) are stored in a lookup table.
 */
export interface CompactCatalogSeedPayload {
  version: string;
  source: string;
  count: number;
  depts?: string[];
  items: Array<
    [
      code: string,
      itemName: string,
      deptOrIdx: string | number,
      sellingPrice: string,
      closingQty: string,
      barcode?: string | string[],
    ]
  >;
}

/**
 * Compact wire/disk format for expiry_register.json where repeated item names
 * (11,318 unique across 83,824 rows) and expiry dates (1,435 unique) are
 * dictionary-encoded into `names` and `dates`.
 */
export interface CompactExpiryRegisterDataset {
  version: string;
  reportDate: string;
  sourceFile: string;
  uploadedAt: string;
  count: number;
  zones: string[];
  departments: string[];
  groups: string[];
  subGroups: string[];
  names?: string[];
  dates?: string[];
  items: Array<
    [
      zoneIdx: number,
      departmentIdx: number,
      groupIdx: number,
      subGroupIdx: number,
      itemNameOrIdx: string | number,
      lotNo: string,
      expiryDateOrIdx: string | number,
      balanceQty: number,
      price: number,
      valueOfGoods: number,
      itemCode?: string,
    ]
  >;
}

export function hydrateCatalogSeedPayload(raw: unknown): CatalogSeedPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<CompactCatalogSeedPayload>;
  if (!Array.isArray(obj.items)) return null;

  const depts = Array.isArray(obj.depts) ? obj.depts : null;
  const items: CatalogTuple[] = [];

  for (const row of obj.items) {
    if (!Array.isArray(row)) continue;
    const deptRaw = row[2];
    const dept =
      depts && typeof deptRaw === 'number'
        ? (depts[deptRaw] ?? '')
        : typeof deptRaw === 'string'
          ? deptRaw
          : '';
    if (row.length > 5 && row[5] !== undefined) {
      items.push([
        String(row[0] ?? ''),
        String(row[1] ?? ''),
        dept,
        String(row[3] ?? ''),
        String(row[4] ?? ''),
        row[5],
      ]);
    } else {
      items.push([
        String(row[0] ?? ''),
        String(row[1] ?? ''),
        dept,
        String(row[3] ?? ''),
        String(row[4] ?? ''),
      ]);
    }
  }

  return {
    version: typeof obj.version === 'string' ? obj.version : 'csv-seed-2',
    source: typeof obj.source === 'string' ? obj.source : 'default-catalog',
    count: typeof obj.count === 'number' && obj.count > 0 ? obj.count : items.length,
    items,
  };
}

export function compactCatalogSeedPayload(payload: CatalogSeedPayload): CompactCatalogSeedPayload {
  const deptIndex = new Map<string, number>();
  const depts: string[] = [];
  const items: CompactCatalogSeedPayload['items'] = payload.items.map((row) => {
    const dept = typeof row[2] === 'string' ? row[2] : '';
    let idx = deptIndex.get(dept);
    if (idx === undefined) {
      idx = depts.length;
      deptIndex.set(dept, idx);
      depts.push(dept);
    }
    if (row.length > 5 && row[5] !== undefined) {
      return [row[0], row[1], idx, row[3], row[4], row[5]];
    }
    return [row[0], row[1], idx, row[3], row[4]];
  });

  return {
    version: payload.version,
    source: payload.source,
    count: payload.count,
    depts,
    items,
  };
}

export function isValidExpiryDatasetLike(candidate: unknown): candidate is CompactExpiryRegisterDataset {
  if (!candidate || typeof candidate !== 'object') return false;
  const obj = candidate as Partial<CompactExpiryRegisterDataset>;
  return (
    typeof obj.version === 'string' &&
    Array.isArray(obj.zones) &&
    Array.isArray(obj.departments) &&
    Array.isArray(obj.groups) &&
    Array.isArray(obj.subGroups) &&
    Array.isArray(obj.items)
  );
}

export function hydrateExpiryDataset(raw: unknown): ExpiryRegisterDataset | null {
  if (!isValidExpiryDatasetLike(raw)) return null;

  const hasNames = Array.isArray(raw.names);
  const hasDates = Array.isArray(raw.dates);
  if (!hasNames && !hasDates) {
    return raw as ExpiryRegisterDataset;
  }

  const names = hasNames ? raw.names! : null;
  const dates = hasDates ? raw.dates! : null;
  const items: ExpiryRegisterTuple[] = new Array(raw.items.length);

  for (let i = 0; i < raw.items.length; i += 1) {
    const r = raw.items[i];
    const name =
      names && typeof r[4] === 'number' ? (names[r[4]] ?? '') : String(r[4] ?? '');
    const expiryDate =
      dates && typeof r[6] === 'number' ? (dates[r[6]] ?? '') : String(r[6] ?? '');
    if (r.length > 10 && r[10] !== undefined) {
      items[i] = [r[0], r[1], r[2], r[3], name, r[5], expiryDate, r[7], r[8], r[9], r[10]];
    } else {
      items[i] = [r[0], r[1], r[2], r[3], name, r[5], expiryDate, r[7], r[8], r[9]];
    }
  }

  return {
    version: raw.version,
    reportDate: raw.reportDate,
    sourceFile: raw.sourceFile,
    uploadedAt: raw.uploadedAt,
    count: raw.count || items.length,
    zones: raw.zones,
    departments: raw.departments,
    groups: raw.groups,
    subGroups: raw.subGroups,
    items,
  };
}

export function compactExpiryDataset(dataset: ExpiryRegisterDataset): CompactExpiryRegisterDataset {
  const nameIndex = new Map<string, number>();
  const names: string[] = [];
  const dateIndex = new Map<string, number>();
  const dates: string[] = [];

  const items: CompactExpiryRegisterDataset['items'] = new Array(dataset.items.length);
  for (let i = 0; i < dataset.items.length; i += 1) {
    const r = dataset.items[i];
    const nameStr = typeof r[4] === 'string' ? r[4] : String(r[4] ?? '');
    let ni = nameIndex.get(nameStr);
    if (ni === undefined) {
      ni = names.length;
      nameIndex.set(nameStr, ni);
      names.push(nameStr);
    }

    const dateStr = typeof r[6] === 'string' ? r[6] : String(r[6] ?? '');
    let di = dateIndex.get(dateStr);
    if (di === undefined) {
      di = dates.length;
      dateIndex.set(dateStr, di);
      dates.push(dateStr);
    }

    if (r.length > 10 && r[10] !== undefined) {
      items[i] = [r[0], r[1], r[2], r[3], ni, r[5], di, r[7], r[8], r[9], r[10]];
    } else {
      items[i] = [r[0], r[1], r[2], r[3], ni, r[5], di, r[7], r[8], r[9]];
    }
  }

  // Sorting rows by hierarchy + dictionary indices maximizes gzip compression ratio.
  items.sort(
    (a, b) =>
      a[0] - b[0] ||
      a[1] - b[1] ||
      a[2] - b[2] ||
      a[3] - b[3] ||
      (a[4] as number) - (b[4] as number) ||
      (a[6] as number) - (b[6] as number),
  );

  return {
    version: dataset.version,
    reportDate: dataset.reportDate,
    sourceFile: dataset.sourceFile,
    uploadedAt: dataset.uploadedAt,
    count: dataset.count,
    zones: dataset.zones,
    departments: dataset.departments,
    groups: dataset.groups,
    subGroups: dataset.subGroups,
    names,
    dates,
    items,
  };
}
