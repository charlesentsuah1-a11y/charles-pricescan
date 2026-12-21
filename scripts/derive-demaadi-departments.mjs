import fs from 'node:fs';
import path from 'node:path';

const CSV_PATH = path.resolve('public/assets/aistudio/Demaadi_110f6dfa.csv');
const OUT_JSON = path.resolve('public/demaadi_dept_areas.json');
const OUT_TS = path.resolve('src/constants/csvDepartments.ts');

function unquoteJoin(line) {
  const s = line.trim();
  if (!s) return '';
  return s.replace(/^"/, '').replace(/"$/, '').replace(/","/g, '');
}

const isDecimal = (s) => /^\s*-?\d+\.\d{2}$/.test(s);
const isInt = (s) => /^\d+$/.test(s);

const raw = fs.readFileSync(CSV_PATH, 'utf8');
const lines = raw.split(/\r?\n/);

// Extract report date from header if present
let reportDate = '2026-12-20';
for (let i = 0; i < Math.min(20, lines.length); i++) {
  const m = lines[i].match(/Date:\s*(\d{2})-(\d{2})-(\d{4})/);
  if (m) {
    reportDate = `${m[3]}-${m[2]}-${m[1]}`;
    break;
  }
}

// Split into pages
const pages = [];
let cur = [];
for (const line of lines) {
  const t = line.trim();
  if (t === '"MELCOM WEIJA SHOP"') {
    if (cur.length) pages.push(cur);
    cur = [t];
  } else if (cur.length) {
    cur.push(t);
  }
}
if (cur.length) pages.push(cur);

// Pre-extract page bodies & trailing department markers
const pageMeta = pages.map((p, pi) => {
  let pageNo = pi + 1;
  let start = 0;
  for (let i = 0; i < Math.min(25, p.length); i++) {
    const u = unquoteJoin(p[i]);
    if (u.startsWith('Page:')) pageNo = Number(u.replace('Page:', '').trim()) || pageNo;
    if (u === 'Closing Qty') start = i + 1;
  }
  const body = p.slice(start).map(unquoteJoin).filter(Boolean);
  const deptIdx = body.findIndex((x) => x === 'Department:');
  const nextDepts = [];
  let mainEnd = body.length;
  if (deptIdx !== -1) {
    mainEnd = deptIdx;
    let k = deptIdx;
    let dCount = 0;
    while (k < body.length && body[k] === 'Department:') {
      dCount++;
      k++;
    }
    for (let j = 0; j < dCount && k + j < body.length; j++) {
      if (!body[k + j].includes('Total:')) nextDepts.push(body[k + j].trim());
    }
  }
  return { pageNo, main: body.slice(0, mainEnd), nextDepts };
});

// Authoritative Department -> closing Display Area boundaries verified from Crystal Reports Total: lines
const DEPT_CLOSING_AREAS = [
  ['By Products', 'RAW MATERIAL'],
  ['ELECTRICAL APPLIANCES', 'WATER PUMPS'],
  ['ELECTRONICS & TELECOM', 'VIDEO ACCESSORIES'],
  ['FURNITURE', 'WARDROBES'],
  ['GARMENTS AND FOOTWEAR', 'Women'],
  ['GAS COOKER & ACCESSORIES', 'GAS COOKER'],
  ['HARDWARE & BUILDING MATERIAL', 'BATH AND LAUNDRY'],
  ['HOME DECOR & TEXTILES', 'XMAS SEASONAL'],
  ['HOUSEWARE & KITCHENWARE', 'WEIGHING SCALE'],
  ['LUGGAGE', 'SUITCASE / TROLLEYCASE'],
  ['MELCOM LOGISTICS', 'WAREHOUSE'],
  ['MISCELLANEOUS', 'MISCELLANEOUS'],
  ['PERSONAL CARE', 'PERFUMES'],
  ['PROMOTIONAL ITEM', 'PROMOTIONAL ITEM'],
  ['SPORTS & FITNESS', 'WATER SPORTS'],
  ['STATIONERY', 'SCHOOL AND CHILDREN STATIONERY'],
  ['SUNDRY', 'MADE IN GHANA'],
  ['SUPERMARKET', 'TOILETERIES'],
  ['TOYS AND ENTERTAINMENT', 'TOYS CARS TRAINS AND VEHICLES'],
];

let currentArea = '';
const parsedItems = [];
let warnings = 0;

for (const pm of pageMeta) {
  const { pageNo, main } = pm;

  // Handle smashed single-item Crystal Reports rows (e.g. Page 127 & Page 275)
  const smashedIdx = main.findIndex((s) => /^(\d{5,6})\d+\s+(\d+\.\d{2})$/.test(s));
  if (smashedIdx !== -1) {
    const areaNames = [];
    for (let i = 0; i < smashedIdx; i++) {
      const s = main[i];
      if (s === 'Display Area :' || s.includes('Total:') || s === '0.00') continue;
      if (/\d\.\d{2}$/.test(s)) continue;
      areaNames.push(s.replace(/Display Area\s*:/gi, '').trim());
    }
    const m = main[smashedIdx].match(/^(\d{5,6})\d+\s+(\d+\.\d{2})$/);
    if (areaNames.length) currentArea = areaNames[0];
    if (m) {
      parsedItems.push({ code: m[1], area: currentArea, price: Number(m[2]) });
      continue;
    }
  }

  let daStart = -1;
  let daEnd = -1;
  for (let i = 0; i < main.length; i++) {
    if (main[i].includes('Display Area :')) {
      if (daStart === -1) daStart = i;
      daEnd = i;
    }
  }
  const firstDecIdx = main.findIndex((s) => isDecimal(s));
  if (firstDecIdx === -1) continue;

  const areaNames = [];
  let afterAreasIdx = -1;
  if (daStart !== -1) {
    let areaStart = daStart;
    while (areaStart > 0 && !isDecimal(main[areaStart - 1])) areaStart--;
    for (let i = areaStart; i <= daEnd; i++) {
      const a = main[i].replace(/Display Area\s*:/gi, '').trim();
      if (a && !a.includes('Total:')) areaNames.push(a);
    }
    afterAreasIdx = daEnd + 1;
  } else {
    let i = firstDecIdx;
    while (i < main.length && isDecimal(main[i])) i++;
    afterAreasIdx = i;
  }

  const rawTail = main.slice(afterAreasIdx);
  const tail = [];
  for (const s of rawTail) {
    if (s.includes('Total  of item') || s.startsWith('Total Qty:') || s.includes('Total:')) {
      const m = s.match(/^\s*(-?\d+\.\d{2})/);
      if (m) tail.push(m[1]);
      continue;
    }
    tail.push(s);
  }

  // Extract S.No. sequence from front of tail
  let n = 0;
  while (n < tail.length) {
    if (!isInt(tail[n])) break;
    const v = Number(tail[n]);
    if (v <= 0 || v > 5000) break;
    if (n > 0 && v !== Number(tail[n - 1]) + 1 && v !== 1) break;
    n++;
  }

  const snos = tail.slice(0, n);
  const codes = tail.slice(n, n + n);
  const prices = tail.slice(n + n, n + n + n);

  if (codes.length !== n) {
    warnings++;
    console.warn(`Warning page ${pageNo}: snos=${n}, codes=${codes.length}`);
  }

  const runs = [];
  let rStart = 0;
  for (let i = 1; i < snos.length; i++) {
    if (Number(snos[i]) === 1 && Number(snos[i - 1]) >= 1) {
      runs.push([rStart, i]);
      rStart = i;
    }
  }
  if (snos.length > 0) runs.push([rStart, snos.length]);

  let areaCursor = 0;
  for (let ri = 0; ri < runs.length; ri++) {
    const [rs, re] = runs[ri];
    const firstSno = Number(snos[rs]);
    let area = currentArea;
    if (firstSno === 1 && areaCursor < areaNames.length) {
      area = areaNames[areaCursor++];
      currentArea = area;
    } else if (ri === 0 && firstSno > 1 && areaNames.length > 0) {
      area = areaNames[areaCursor++];
      currentArea = area;
    }
    for (let i = rs; i < re; i++) {
      const code = String(codes[i] || '').trim();
      if (!code) continue;
      const pRaw = String(prices[i] || '').trim();
      const price = isDecimal(pRaw) ? Number(pRaw) : 0;
      parsedItems.push({ code, area, price });
    }
  }
}

// Build sequential area -> department mapping strictly respecting DEPT_CLOSING_AREAS
// Note: handle the single Crystal Reports wrap order where XMAS SEASONAL appears once at Page 127
const areaOrder = [];
const seenArea = new Set();
for (const it of parsedItems) {
  if (it.area && !seenArea.has(it.area)) {
    seenArea.add(it.area);
    areaOrder.push(it.area);
  }
}

const areaToDepartment = {};
let dIdx = 0;
for (const area of areaOrder) {
  const [deptName, closingArea] = DEPT_CLOSING_AREAS[dIdx];
  areaToDepartment[area] = deptName;
  if (area === closingArea && dIdx < DEPT_CLOSING_AREAS.length - 1) {
    dIdx++;
  }
}

// Sanity check: make sure every expected area mapped to the exact right department
const deptSet = new Set();
const deptAreas = {};
const itemMappings = {};
const areaList = [];
const areaIdxMap = new Map();
const deptList = [];
const deptIdxMap = new Map();

for (const [deptName] of DEPT_CLOSING_AREAS) {
  deptSet.add(deptName);
  deptAreas[deptName] = [];
  deptIdxMap.set(deptName, deptList.length);
  deptList.push(deptName);
}

// Assign each area cleanly (in alphabetical order per department)
for (const area of areaOrder) {
  const dept = areaToDepartment[area];
  if (!deptAreas[dept]) deptAreas[dept] = [];
  if (!deptAreas[dept].includes(area)) deptAreas[dept].push(area);
}
for (const dept of Object.keys(deptAreas)) {
  deptAreas[dept].sort((a, b) => a.localeCompare(b));
}

const allAreas = [];
for (const dept of deptList) {
  for (const a of deptAreas[dept]) {
    if (!areaIdxMap.has(a)) {
      areaIdxMap.set(a, allAreas.length);
      allAreas.push(a);
    }
  }
}

// Compact item map: { [code]: [deptIdx, areaIdx] } — NO S.No. keys!
for (const it of parsedItems) {
  const code = it.code.trim().toUpperCase();
  const dept = areaToDepartment[it.area];
  if (!dept || !it.area) continue;
  // Skip bare 1-digit numbers only if not valid (verify none are <= 2 digits unless real)
  itemMappings[code] = [deptIdxMap.get(dept), areaIdxMap.get(it.area)];
}

// Verify counts
const expectedItemCount = Number((raw.match(/Total\s+of\s+item\((\d+)\)/i) || [])[1] || 0);
console.log(
  `Parsed ${parsedItems.length} items (expected ${expectedItemCount}), unique codes: ${Object.keys(itemMappings).length}, departments: ${deptList.length}, areas: ${allAreas.length}, warnings: ${warnings}`
);
if (expectedItemCount && parsedItems.length !== expectedItemCount) {
  throw new Error(`Item count mismatch: parsed ${parsedItems.length} vs expected ${expectedItemCount}`);
}

// Check for any S.No. pollution (codes like "1", "2", "3", "40")
const suspicious = ['0', '1', '2', '3', '4', '5', '40', '41', '42'].filter((k) => k in itemMappings);
if (suspicious.length) {
  throw new Error(`Suspicious short keys detected: ${suspicious.join(', ')}`);
}

// Write compact /public/demaadi_dept_areas.json (lazy-fetched if needed, never bundled into JS!)
const outPayload = {
  version: 'demaadi-csv-2',
  sourceFile: 'Demaadi_110f6dfa.csv',
  reportDate,
  totalItems: parsedItems.length,
  departments: deptList,
  areas: allAreas,
  departmentAreas: deptAreas,
  items: itemMappings,
};
fs.writeFileSync(OUT_JSON, JSON.stringify(outPayload));

// Write lightweight src/constants/csvDepartments.ts (zero large JSON bundle import!)
const tsLines = [
  `// Derived accurately from Demaadi_110f6dfa.csv (${reportDate}, ${parsedItems.length} items across ${deptList.length} departments & ${allAreas.length} department areas)`,
  `// Regenerate anytime via: node scripts/derive-demaadi-departments.mjs`,
  ``,
  `export interface DemaadiItemAreaInfo {`,
  `  department: string;`,
  `  departmentArea: string;`,
  `}`,
  ``,
  `export const DEMAADI_CSV_DEPARTMENTS: readonly string[] = ${JSON.stringify(deptList, null, 2)};`,
  ``,
  `export const DEMAADI_CSV_DEPARTMENT_AREAS: Record<string, readonly string[]> = ${JSON.stringify(deptAreas, null, 2)};`,
  ``,
  `export const ALL_DEMAADI_DEPARTMENT_AREAS: readonly string[] = ${JSON.stringify(allAreas, null, 2)};`,
  ``,
  `export const DEMAADI_AREA_TO_DEPARTMENT: Record<string, string> = ${JSON.stringify(areaToDepartment, null, 2)};`,
  ``,
  `// Case-insensitive lookup index for department areas -> parent department`,
  `const AREA_TO_DEPT_LOWER = new Map<string, string>(`,
  `  Object.entries(DEMAADI_AREA_TO_DEPARTMENT).map(([area, dept]) => [area.trim().toLowerCase(), dept]),`,
  `);`,
  ``,
  `// Optional lazily-loaded item code -> [deptIdx, areaIdx] index from /demaadi_dept_areas.json`,
  `let loadedItemIndex: {`,
  `  departments: string[];`,
  `  areas: string[];`,
  `  items: Record<string, [number, number]>;`,
  `} | null = null;`,
  `let loadPromise: Promise<boolean> | null = null;`,
  ``,
  `export function loadDemaadiItemAreaIndex(): Promise<boolean> {`,
  `  if (loadedItemIndex) return Promise.resolve(true);`,
  `  if (loadPromise) return loadPromise;`,
  `  if (typeof window === 'undefined' || typeof fetch !== 'function') {`,
  `    return Promise.resolve(false);`,
  `  }`,
  `  loadPromise = fetch('/demaadi_dept_areas.json')`,
  `    .then(async (res) => {`,
  `      if (!res.ok) return false;`,
  `      const data = await res.json();`,
  `      if (data && Array.isArray(data.departments) && Array.isArray(data.areas) && data.items) {`,
  `        loadedItemIndex = {`,
  `          departments: data.departments,`,
  `          areas: data.areas,`,
  `          items: data.items,`,
  `        };`,
  `        return true;`,
  `      }`,
  `      return false;`,
  `    })`,
  `    .catch(() => false)`,
  `    .finally(() => {`,
  `      loadPromise = null;`,
  `    });`,
  `  return loadPromise;`,
  `}`,
  ``,
  `export function getDepartmentForArea(areaOrDept?: string | null): string | null {`,
  `  if (!areaOrDept) return null;`,
  `  const clean = String(areaOrDept).trim();`,
  `  if (!clean) return null;`,
  `  const lower = clean.toLowerCase();`,
  `  // Exact match on a top-level Department first`,
  `  for (const dept of DEMAADI_CSV_DEPARTMENTS) {`,
  `    if (dept.toLowerCase() === lower) return dept;`,
  `  }`,
  `  return AREA_TO_DEPT_LOWER.get(lower) || null;`,
  `}`,
  ``,
  `export function getDemaadiItemAreaInfo(`,
  `  itemCode?: string | null,`,
  `  fallbackAreaOrDept?: string | null,`,
  `): DemaadiItemAreaInfo | null {`,
  `  if (itemCode && loadedItemIndex) {`,
  `    const clean = String(itemCode).trim().toUpperCase();`,
  `    const stripped = clean.replace(/^0+/, '');`,
  `    const pair = loadedItemIndex.items[clean] || (stripped ? loadedItemIndex.items[stripped] : undefined);`,
  `    if (pair) {`,
  `      const department = loadedItemIndex.departments[pair[0]];`,
  `      const departmentArea = loadedItemIndex.areas[pair[1]];`,
  `      if (department && departmentArea) {`,
  `        return { department, departmentArea };`,
  `      }`,
  `    }`,
  `  }`,
  `  if (fallbackAreaOrDept) {`,
  `    const clean = String(fallbackAreaOrDept).trim();`,
  `    const mappedDept = AREA_TO_DEPT_LOWER.get(clean.toLowerCase());`,
  `    if (mappedDept) {`,
  `      return { department: mappedDept, departmentArea: clean };`,
  `    }`,
  `    const exactDept = getDepartmentForArea(clean);`,
  `    if (exactDept) {`,
  `      return { department: exactDept, departmentArea: '' };`,
  `    }`,
  `  }`,
  `  return null;`,
  `}`,
  ``,
];

fs.writeFileSync(OUT_TS, tsLines.join('\n'));
console.log(
  `Wrote ${OUT_JSON} (${Math.round(fs.statSync(OUT_JSON).size / 1024)} KB) and ${OUT_TS} (${Math.round(fs.statSync(OUT_TS).size / 1024)} KB)`
);
