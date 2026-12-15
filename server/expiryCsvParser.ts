import crypto from 'crypto';
import type {ExpiryRegisterDataset, ExpiryRegisterTuple} from '../src/types/catalog.ts';

const ITEM_LINE_REGEX =
  /^(.+?)\s+([A-Za-z0-9\-_./]+)\s+(\d{2}-\d{2}-\d{4})\s+(-?(?:[\d,]*\.\d+|\d+))\s+(-?(?:[\d,]*\.\d+|\d+))\s+(-?(?:[\d,]*\.\d+|\d+))$/;

function stripCsvQuotes(raw: string): string {
  let line = raw;
  if (line.startsWith('"') && line.endsWith('"') && line.length >= 2) {
    line = line.slice(1, -1).replace(/""/g, '"');
  }
  return line.replace(/^\f+/, '').trim();
}

function parseDdMmYyyyToIso(ddMmYyyy: string): string {
  const parts = ddMmYyyy.split('-');
  if (parts.length !== 3) return ddMmYyyy;
  const [dd, mm, yyyy] = parts;
  return `${yyyy}-${mm}-${dd}`;
}

function parseNumericField(raw: string): number {
  const normalized = raw.replace(/,/g, '').trim();
  const num = Number(normalized);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 1000) / 1000;
}

function internLabel(
  value: string,
  list: string[],
  indexMap: Map<string, number>,
): number {
  const clean = value.trim() || 'UNSPECIFIED';
  const existing = indexMap.get(clean);
  if (existing !== undefined) {
    return existing;
  }
  const idx = list.length;
  list.push(clean);
  indexMap.set(clean, idx);
  return idx;
}

export function parseExpiryRegisterCsv(
  csvText: string,
  sourceFile = 'EXPIRY.csv',
): ExpiryRegisterDataset {
  const cleanText = csvText.replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/);

  const zones: string[] = [];
  const zoneMap = new Map<string, number>();
  const departments: string[] = [];
  const deptMap = new Map<string, number>();
  const groups: string[] = [];
  const groupMap = new Map<string, number>();
  const subGroups: string[] = [];
  const subGroupMap = new Map<string, number>();

  let currentZoneIdx = internLabel('UNSPECIFIED', zones, zoneMap);
  let currentDeptIdx = internLabel('UNSPECIFIED', departments, deptMap);
  let currentGroupIdx = internLabel('UNSPECIFIED', groups, groupMap);
  let currentSubGroupIdx = internLabel('UNSPECIFIED', subGroups, subGroupMap);

  let reportDate = new Date().toISOString().slice(0, 10);
  let foundReportDate = false;
  const items: ExpiryRegisterTuple[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = stripCsvQuotes(lines[i] ?? '');
    if (!line) continue;

    if (!foundReportDate && line.startsWith('Item Expiry Register')) {
      const timeMatch = line.match(/Time:\s*(\d{2}-\d{2}-\d{4})/);
      if (timeMatch?.[1]) {
        reportDate = parseDdMmYyyyToIso(timeMatch[1]);
        foundReportDate = true;
      }
      continue;
    }

    if (
      line.startsWith('MELCOM LIMITED') ||
      line.startsWith('Item Expiry Register') ||
      line.startsWith('Page ') ||
      line.startsWith('Expiry ') ||
      line.startsWith('Item Description') ||
      line.startsWith('Date ') ||
      line.startsWith('Division Tota') ||
      line.startsWith('Total ')
    ) {
      continue;
    }

    if (line.startsWith('Zone:')) {
      currentZoneIdx = internLabel(line.slice(5), zones, zoneMap);
      continue;
    }

    if (line.startsWith('Department:')) {
      currentDeptIdx = internLabel(line.slice(11), departments, deptMap);
      continue;
    }

    if (line.startsWith('Group:')) {
      currentGroupIdx = internLabel(line.slice(6), groups, groupMap);
      continue;
    }

    if (line.startsWith('Sub Group:')) {
      currentSubGroupIdx = internLabel(line.slice(10), subGroups, subGroupMap);
      continue;
    }

    const match = line.match(ITEM_LINE_REGEX);
    if (!match) {
      continue;
    }

    const itemName = match[1].trim();
    const lotNo = match[2].trim();
    const expiryDate = parseDdMmYyyyToIso(match[3]);
    const balanceQty = parseNumericField(match[4]);
    const price = parseNumericField(match[5]);
    const valueOfGoods = parseNumericField(match[6]);

    items.push([
      currentZoneIdx,
      currentDeptIdx,
      currentGroupIdx,
      currentSubGroupIdx,
      itemName,
      lotNo,
      expiryDate,
      balanceQty,
      price,
      valueOfGoods,
    ]);
  }

  const contentHash = crypto
    .createHash('sha1')
    .update(`${reportDate}:${items.length}:${sourceFile}:${items[0]?.[4] ?? ''}`)
    .digest('hex')
    .slice(0, 10);

  return {
    version: `expiry-${reportDate}-${contentHash}`,
    reportDate,
    sourceFile: sourceFile.trim() || 'EXPIRY.csv',
    uploadedAt: new Date().toISOString(),
    count: items.length,
    zones,
    departments,
    groups,
    subGroups,
    items,
  };
}
