import zlib from 'zlib';
import type {ExpiryRegisterRecord, ExpiryRegisterSummary} from '../src/types/catalog.ts';
import {normalizeItemCodeNumber} from '../src/utils/itemCode.ts';

export interface ExpiryExportMeta {
  title: string;
  reportDate: string;
  todayStr: string;
  filtersSummary: string;
  sortLabel: string;
  summary: ExpiryRegisterSummary;
}

const MAX_PDF_ROWS = Number.POSITIVE_INFINITY;

function diffDaysIso(targetIso: string, baseIso: string): number {
  const tp = targetIso.split('-').map(Number);
  const bp = baseIso.split('-').map(Number);
  if (tp.length !== 3 || bp.length !== 3) return 999999;
  const tMs = Date.UTC(tp[0], tp[1] - 1, tp[2]);
  const bMs = Date.UTC(bp[0], bp[1] - 1, bp[2]);
  if (Number.isNaN(tMs) || Number.isNaN(bMs)) return 999999;
  return Math.round((tMs - bMs) / 86_400_000);
}

export function formatExpiryStatusLabel(expiryDate: string, todayStr: string): string {
  const daysLeft = diffDaysIso(expiryDate, todayStr);
  if (daysLeft === 999999) return 'Unknown';
  if (daysLeft < 0) {
    const d = Math.abs(daysLeft);
    return `Expired (${d} ${d === 1 ? 'day' : 'days'} ago)`;
  }
  if (daysLeft === 0) return 'Expires Today';
  if (daysLeft === 1) return '1 day left';
  if (daysLeft <= 30) return `Close (${daysLeft} days left)`;
  return `${daysLeft} days left`;
}

// --- CSV Builder (UTF-8 with BOM for seamless Excel compatibility) ---

function escapeCsvCell(val: unknown): string {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildExpiryCsvBuffer(
  records: ExpiryRegisterRecord[],
  todayStr: string,
  meta?: ExpiryExportMeta,
): Buffer {
  const totalQty =
    meta?.summary.totalQty ?? records.reduce((acc, r) => acc + (r.balanceQty || 0), 0);
  const totalValue =
    meta?.summary.totalValue ?? records.reduce((acc, r) => acc + (r.valueOfGoods || 0), 0);
  const lines: string[] = [];

  if (meta) {
    lines.push(escapeCsvCell(`DEMAADI - ${meta.title}`));
    lines.push(
      escapeCsvCell(
        `Generated: ${meta.todayStr} | Report Date: ${meta.reportDate || meta.todayStr} | Filters: ${meta.filtersSummary} | Sort: ${meta.sortLabel}`,
      ),
    );
    lines.push(
      escapeCsvCell(
        `Matching Lots: ${meta.summary.matchingRecords.toLocaleString()} | Balance Qty: ${meta.summary.totalQty.toLocaleString()} | Total Value: GHS ${meta.summary.totalValue.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} | Expired: ${meta.summary.expiredCount.toLocaleString()} | Close <=30 days: ${meta.summary.expiring30DaysCount.toLocaleString()}`,
      ),
    );
    lines.push('');
  }

  lines.push(
    [
      'Store',
      'Zone',
      'Department',
      'Group',
      'Sub Group',
      'Item Code',
      'Item Description',
      'Lot No.',
      'Expiry Date',
      'Balance Qty',
      'Price (GHS)',
      'Value of Goods (GHS)',
      'Expiry Status',
    ].join(','),
  );

  for (let i = 0; i < records.length; i += 1) {
    const r = records[i];
    lines.push(
      [
        r.store,
        r.zone,
        r.department,
        r.group,
        r.subGroup,
        normalizeItemCodeNumber(r.itemCode),
        r.itemName,
        r.lotNo,
        r.expiryDate,
        r.balanceQty,
        r.price,
        r.valueOfGoods,
        formatExpiryStatusLabel(r.expiryDate, todayStr),
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  lines.push(
    [
      'TOTAL',
      `${records.length.toLocaleString()} lots`,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      totalQty,
      '',
      totalValue,
      '',
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  return Buffer.from(`\uFEFF${lines.join('\n')}`, 'utf8');
}

// --- Real OpenXML .xlsx Generator (ECMA-376) ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipFromEntries(
  entries: Array<{name: string; data: Buffer; storeOnly?: boolean}>,
): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const method = entry.storeOnly ? 0 : 8;
    const compressed = entry.storeOnly ? uncompressed : zlib.deflateRawSync(uncompressed, {level: 6});
    const crc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    localChunks.push(localHeader, compressed);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);

    centralChunks.push(centralHeader);
    offset += localHeader.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

function escapeXml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(colIdx: number): string {
  let s = '';
  let n = colIdx + 1;
  while (n > 0) {
    const mod = (n - 1) % 26;
    s = String.fromCharCode(65 + mod) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function xmlStrCell(colIdx: number, rowNum: number, val: string, styleIdx = 0): string {
  return `<c r="${colLetter(colIdx)}${rowNum}" t="inlineStr" s="${styleIdx}"><is><t>${escapeXml(val)}</t></is></c>`;
}

function xmlNumCell(colIdx: number, rowNum: number, val: number, styleIdx = 2): string {
  const safe = Number.isFinite(val) ? val : 0;
  return `<c r="${colLetter(colIdx)}${rowNum}" t="n" s="${styleIdx}"><v>${safe}</v></c>`;
}

export function buildExpiryXlsxBuffer(
  records: ExpiryRegisterRecord[],
  meta: ExpiryExportMeta,
): Buffer {
  const rows: string[] = [];

  // Row 1: Title
  rows.push(
    `<row r="1" ht="22" customHeight="1">${xmlStrCell(0, 1, `DEMAADI - ${meta.title}`, 3)}</row>`,
  );
  // Row 2: Filters & Sort Info
  rows.push(
    `<row r="2">${xmlStrCell(
      0,
      2,
      `Generated: ${meta.todayStr} | Report Date: ${meta.reportDate || meta.todayStr} | Filters: ${meta.filtersSummary} | Sort: ${meta.sortLabel}`,
      4,
    )}</row>`,
  );
  // Row 3: Summary Line
  rows.push(
    `<row r="3">${xmlStrCell(
      0,
      3,
      `Matching Lots: ${meta.summary.matchingRecords.toLocaleString()} | Balance Qty: ${meta.summary.totalQty.toLocaleString()} | Total Value: GHS ${meta.summary.totalValue.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} | Expired: ${meta.summary.expiredCount.toLocaleString()} | Close <=30 days: ${meta.summary.expiring30DaysCount.toLocaleString()}`,
      4,
    )}</row>`,
  );
  // Row 4: Blank spacer
  rows.push('<row r="4"></row>');

  // Row 5: Table Header (style 1)
  const headers = [
    'Store',
    'Zone',
    'Department',
    'Group',
    'Sub Group',
    'Item Code',
    'Item Description',
    'Lot No.',
    'Expiry Date',
    'Balance Qty',
    'Price (GHS)',
    'Value of Goods (GHS)',
    'Expiry Status',
  ];
  rows.push(
    `<row r="5" ht="20" customHeight="1">${headers
      .map((h, ci) => xmlStrCell(ci, 5, h, 1))
      .join('')}</row>`,
  );

  // Data Rows starting at Row 6
  for (let i = 0; i < records.length; i += 1) {
    const r = records[i];
    const rowNum = 6 + i;
    const status = formatExpiryStatusLabel(r.expiryDate, meta.todayStr);
    rows.push(
      `<row r="${rowNum}">${[
        xmlStrCell(0, rowNum, r.store, 0),
        xmlStrCell(1, rowNum, r.zone, 0),
        xmlStrCell(2, rowNum, r.department, 0),
        xmlStrCell(3, rowNum, r.group, 0),
        xmlStrCell(4, rowNum, r.subGroup, 0),
        xmlStrCell(5, rowNum, normalizeItemCodeNumber(r.itemCode), 0),
        xmlStrCell(6, rowNum, r.itemName, 0),
        xmlStrCell(7, rowNum, r.lotNo, 0),
        xmlStrCell(8, rowNum, r.expiryDate, 0),
        xmlNumCell(9, rowNum, r.balanceQty, 2),
        xmlNumCell(10, rowNum, r.price, 2),
        xmlNumCell(11, rowNum, r.valueOfGoods, 2),
        xmlStrCell(12, rowNum, status, 0),
      ].join('')}</row>`,
    );
  }

  // Totals Row
  const totalRowNum = 6 + records.length;
  rows.push(
    `<row r="${totalRowNum}">${[
      xmlStrCell(0, totalRowNum, 'TOTAL', 3),
      xmlStrCell(1, totalRowNum, `${records.length.toLocaleString()} lots`, 3),
      xmlNumCell(9, totalRowNum, meta.summary.totalQty, 5),
      xmlNumCell(11, totalRowNum, meta.summary.totalValue, 5),
    ].join('')}</row>`,
  );

  const lastRow = totalRowNum - 1;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane ySplit="5" topLeftCell="A6" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <cols>
    <col min="1" max="1" width="20" customWidth="1"/>
    <col min="2" max="2" width="28" customWidth="1"/>
    <col min="3" max="3" width="20" customWidth="1"/>
    <col min="4" max="4" width="22" customWidth="1"/>
    <col min="5" max="5" width="22" customWidth="1"/>
    <col min="6" max="6" width="16" customWidth="1"/>
    <col min="7" max="7" width="44" customWidth="1"/>
    <col min="8" max="8" width="14" customWidth="1"/>
    <col min="9" max="9" width="14" customWidth="1"/>
    <col min="10" max="10" width="14" customWidth="1"/>
    <col min="11" max="11" width="14" customWidth="1"/>
    <col min="12" max="12" width="18" customWidth="1"/>
    <col min="13" max="13" width="20" customWidth="1"/>
  </cols>
  <sheetData>${rows.join('')}</sheetData>
  <autoFilter ref="A5:M${Math.max(5, lastRow)}"/>
</worksheet>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="#,##0.00"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="10"/><color rgb="FF0B1220"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF0B1220"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0B1220"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left/><right/>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="double"><color rgb="FF0B1220"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="164" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyNumberFormat="1" applyBorder="1"/>
  </cellXfs>
</styleSheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Expiry Report" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  return buildZipFromEntries([
    {name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8')},
    {name: '_rels/.rels', data: Buffer.from(relsXml, 'utf8')},
    {name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRelsXml, 'utf8')},
    {name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8')},
    {name: 'xl/styles.xml', data: Buffer.from(stylesXml, 'utf8')},
    {name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8')},
  ]);
}

// --- Excel 97-2003 (.xls SpreadsheetML) Generator ---

export function buildExpiryXlsBuffer(
  records: ExpiryRegisterRecord[],
  meta: ExpiryExportMeta,
): Buffer {
  const rows: string[] = [];
  const metaLine = `Generated: ${meta.todayStr} | Report Date: ${meta.reportDate || meta.todayStr} | Filters: ${meta.filtersSummary} | Sort: ${meta.sortLabel}`;
  const summaryLine = `Matching Lots: ${meta.summary.matchingRecords.toLocaleString()} | Balance Qty: ${meta.summary.totalQty.toLocaleString()} | Total Value: GHS ${meta.summary.totalValue.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} | Expired: ${meta.summary.expiredCount.toLocaleString()} | Close <=30 days: ${meta.summary.expiring30DaysCount.toLocaleString()}`;

  rows.push(`<Row><Cell ss:StyleID="Title"><Data ss:Type="String">${escapeXml(`DEMAADI - ${meta.title}`)}</Data></Cell></Row>`);
  rows.push(`<Row><Cell ss:StyleID="Meta"><Data ss:Type="String">${escapeXml(metaLine)}</Data></Cell></Row>`);
  rows.push(`<Row><Cell ss:StyleID="Meta"><Data ss:Type="String">${escapeXml(summaryLine)}</Data></Cell></Row>`);
  rows.push('<Row/>');

  const headers = [
    'Store',
    'Zone',
    'Department',
    'Group',
    'Sub Group',
    'Item Code',
    'Item Description',
    'Lot No.',
    'Expiry Date',
    'Balance Qty',
    'Price (GHS)',
    'Value of Goods (GHS)',
    'Expiry Status',
  ];
  rows.push(
    `<Row ss:Height="20">${headers
      .map((h) => `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
      .join('')}</Row>`,
  );

  for (let i = 0; i < records.length; i += 1) {
    const r = records[i];
    const status = formatExpiryStatusLabel(r.expiryDate, meta.todayStr);
    rows.push(
      `<Row>${[
        `<Cell><Data ss:Type="String">${escapeXml(r.store)}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(r.zone)}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(r.department)}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(r.group)}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(r.subGroup)}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(normalizeItemCodeNumber(r.itemCode))}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(r.itemName)}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(r.lotNo)}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(r.expiryDate)}</Data></Cell>`,
        `<Cell ss:StyleID="Num"><Data ss:Type="Number">${Number.isFinite(r.balanceQty) ? r.balanceQty : 0}</Data></Cell>`,
        `<Cell ss:StyleID="Num"><Data ss:Type="Number">${Number.isFinite(r.price) ? r.price : 0}</Data></Cell>`,
        `<Cell ss:StyleID="Num"><Data ss:Type="Number">${Number.isFinite(r.valueOfGoods) ? r.valueOfGoods : 0}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(status)}</Data></Cell>`,
      ].join('')}</Row>`,
    );
  }

  rows.push(
    `<Row>${[
      '<Cell ss:Index="1" ss:StyleID="TotalLabel"><Data ss:Type="String">TOTAL</Data></Cell>',
      `<Cell ss:Index="2" ss:StyleID="TotalLabel"><Data ss:Type="String">${escapeXml(`${records.length.toLocaleString()} lots`)}</Data></Cell>`,
      `<Cell ss:Index="10" ss:StyleID="TotalNum"><Data ss:Type="Number">${Number.isFinite(meta.summary.totalQty) ? meta.summary.totalQty : 0}</Data></Cell>`,
      `<Cell ss:Index="12" ss:StyleID="TotalNum"><Data ss:Type="Number">${Number.isFinite(meta.summary.totalValue) ? meta.summary.totalValue : 0}</Data></Cell>`,
    ].join('')}</Row>`,
  );

  const widths = [116, 162, 116, 128, 128, 92, 255, 81, 81, 81, 81, 104, 116];
  const colsXml = widths.map((w) => `<Column ss:Width="${w}"/>`).join('');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Vertical="Center"/><Font ss:FontName="Calibri" ss:Size="10" ss:Color="#0B1220"/></Style>
    <Style ss:ID="Title"><Font ss:FontName="Calibri" ss:Size="12" ss:Bold="1" ss:Color="#0B1220"/></Style>
    <Style ss:ID="Meta"><Font ss:FontName="Calibri" ss:Size="9" ss:Color="#334155"/></Style>
    <Style ss:ID="Header"><Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#0B1220" ss:Pattern="Solid"/></Style>
    <Style ss:ID="Num"><NumberFormat ss:Format="#,##0.00"/></Style>
    <Style ss:ID="TotalLabel"><Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#0B1220"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#CBD5E1"/><Border ss:Position="Bottom" ss:LineStyle="Double" ss:Weight="3" ss:Color="#0B1220"/></Borders></Style>
    <Style ss:ID="TotalNum"><Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#0B1220"/><NumberFormat ss:Format="#,##0.00"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#CBD5E1"/><Border ss:Position="Bottom" ss:LineStyle="Double" ss:Weight="3" ss:Color="#0B1220"/></Borders></Style>
  </Styles>
  <Worksheet ss:Name="Expiry Report">
    <Table>
      ${colsXml}
      ${rows.join('')}
    </Table>
  </Worksheet>
</Workbook>`;

  return Buffer.from(`\uFEFF${xml}`, 'utf8');
}

// --- OpenDocument Spreadsheet (.ods) Generator ---

function odsStrCell(val: string, styleName?: string): string {
  const styleAttr = styleName ? ` table:style-name="${styleName}"` : '';
  return `<table:table-cell${styleAttr} office:value-type="string"><text:p>${escapeXml(val)}</text:p></table:table-cell>`;
}

function odsNumCell(val: number, styleName?: string): string {
  const safe = Number.isFinite(val) ? val : 0;
  const styleAttr = styleName ? ` table:style-name="${styleName}"` : '';
  return `<table:table-cell${styleAttr} office:value-type="float" office:value="${safe}"><text:p>${safe}</text:p></table:table-cell>`;
}

export function buildExpiryOdsBuffer(
  records: ExpiryRegisterRecord[],
  meta: ExpiryExportMeta,
): Buffer {
  const rows: string[] = [];
  const metaLine = `Generated: ${meta.todayStr} | Report Date: ${meta.reportDate || meta.todayStr} | Filters: ${meta.filtersSummary} | Sort: ${meta.sortLabel}`;
  const summaryLine = `Matching Lots: ${meta.summary.matchingRecords.toLocaleString()} | Balance Qty: ${meta.summary.totalQty.toLocaleString()} | Total Value: GHS ${meta.summary.totalValue.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} | Expired: ${meta.summary.expiredCount.toLocaleString()} | Close <=30 days: ${meta.summary.expiring30DaysCount.toLocaleString()}`;

  rows.push(`<table:table-row>${odsStrCell(`DEMAADI - ${meta.title}`, 'ceTitle')}</table:table-row>`);
  rows.push(`<table:table-row>${odsStrCell(metaLine, 'ceMeta')}</table:table-row>`);
  rows.push(`<table:table-row>${odsStrCell(summaryLine, 'ceMeta')}</table:table-row>`);
  rows.push('<table:table-row><table:table-cell/></table:table-row>');

  const headers = [
    'Store',
    'Zone',
    'Department',
    'Group',
    'Sub Group',
    'Item Code',
    'Item Description',
    'Lot No.',
    'Expiry Date',
    'Balance Qty',
    'Price (GHS)',
    'Value of Goods (GHS)',
    'Expiry Status',
  ];
  rows.push(
    `<table:table-row>${headers.map((h) => odsStrCell(h, 'ceHeader')).join('')}</table:table-row>`,
  );

  for (let i = 0; i < records.length; i += 1) {
    const r = records[i];
    const status = formatExpiryStatusLabel(r.expiryDate, meta.todayStr);
    rows.push(
      `<table:table-row>${[
        odsStrCell(r.store),
        odsStrCell(r.zone),
        odsStrCell(r.department),
        odsStrCell(r.group),
        odsStrCell(r.subGroup),
        odsStrCell(normalizeItemCodeNumber(r.itemCode)),
        odsStrCell(r.itemName),
        odsStrCell(r.lotNo),
        odsStrCell(r.expiryDate),
        odsNumCell(r.balanceQty),
        odsNumCell(r.price),
        odsNumCell(r.valueOfGoods),
        odsStrCell(status),
      ].join('')}</table:table-row>`,
    );
  }

  rows.push(
    `<table:table-row>${[
      odsStrCell('TOTAL', 'ceTotal'),
      odsStrCell(`${records.length.toLocaleString()} lots`, 'ceTotal'),
      '<table:table-cell/>',
      '<table:table-cell/>',
      '<table:table-cell/>',
      '<table:table-cell/>',
      '<table:table-cell/>',
      '<table:table-cell/>',
      '<table:table-cell/>',
      odsNumCell(meta.summary.totalQty, 'ceTotal'),
      '<table:table-cell/>',
      odsNumCell(meta.summary.totalValue, 'ceTotal'),
      '<table:table-cell/>',
    ].join('')}</table:table-row>`,
  );

  const colWidthsCm = [4.4, 6.1, 4.4, 4.8, 4.8, 3.4, 9.6, 3.0, 3.0, 3.0, 3.0, 3.9, 4.4];
  const colAutoStyles = colWidthsCm
    .map(
      (w, idx) =>
        `<style:style style:name="co${idx}" style:family="table-column"><style:table-column-properties style:column-width="${w.toFixed(2)}cm"/></style:style>`,
    )
    .join('');
  const colDecls = colWidthsCm
    .map((_, idx) => `<table:table-column table:style-name="co${idx}"/>`)
    .join('');

  const contentXml = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content
  xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
  xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
  xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
  xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
  office:version="1.2">
  <office:automatic-styles>
    ${colAutoStyles}
    <style:style style:name="ceTitle" style:family="table-cell"><style:text-properties fo:font-weight="bold" fo:font-size="12pt" fo:color="#0B1220"/></style:style>
    <style:style style:name="ceMeta" style:family="table-cell"><style:text-properties fo:font-size="9pt" fo:color="#334155"/></style:style>
    <style:style style:name="ceHeader" style:family="table-cell"><style:table-cell-properties fo:background-color="#0B1220"/><style:text-properties fo:font-weight="bold" fo:font-size="10pt" fo:color="#FFFFFF"/></style:style>
    <style:style style:name="ceTotal" style:family="table-cell"><style:table-cell-properties fo:border-top="0.5pt solid #CBD5E1" fo:border-bottom="1.5pt double #0B1220"/><style:text-properties fo:font-weight="bold" fo:font-size="10pt" fo:color="#0B1220"/></style:style>
  </office:automatic-styles>
  <office:body>
    <office:spreadsheet>
      <table:table table:name="Expiry Report">
        ${colDecls}
        ${rows.join('')}
      </table:table>
    </office:spreadsheet>
  </office:body>
</office:document-content>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.2"/>`;
  const metaXml = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.2"/>`;
  const manifestXml = `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">
  <manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
  <manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>
  <manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`;

  return buildZipFromEntries([
    {
      name: 'mimetype',
      data: Buffer.from('application/vnd.oasis.opendocument.spreadsheet', 'utf8'),
      storeOnly: true,
    },
    {name: 'META-INF/manifest.xml', data: Buffer.from(manifestXml, 'utf8')},
    {name: 'styles.xml', data: Buffer.from(stylesXml, 'utf8')},
    {name: 'meta.xml', data: Buffer.from(metaXml, 'utf8')},
    {name: 'content.xml', data: Buffer.from(contentXml, 'utf8')},
  ]);
}

// --- Real Landscape A4 PDF 1.4 Generator ---

function pdfSafeText(raw: string, maxChars: number): string {
  const clean = (raw || '')
    .replace(/GH₵/g, 'GHS')
    .replace(/₵/g, 'GHS')
    .replace(/\u2020/g, '\x86')
    .replace(/[^\x20-\x7E\x86]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const sliced = clean.length > maxChars ? `${clean.slice(0, Math.max(1, maxChars - 2))}..` : clean;
  return sliced.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function pdfTextOp(
  font: 'F1' | 'F2',
  size: number,
  x: number,
  y: number,
  rgb: string,
  text: string,
): string {
  return `BT /${font} ${size} Tf ${rgb} rg 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${text}) Tj ET`;
}

export function buildExpiryPdfBuffer(
  allRecords: ExpiryRegisterRecord[],
  meta: ExpiryExportMeta,
): Buffer {
  const truncated = allRecords.length > MAX_PDF_ROWS;
  const records = truncated ? allRecords.slice(0, MAX_PDF_ROWS) : allRecords;

  const pageWidth = 842; // A4 landscape
  const pageHeight = 595;
  const marginX = 24;
  const tableWidth = pageWidth - marginX * 2; // 794
  const firstPageRows = 23;
  const nextPageRows = 27;

  const pagesRows: ExpiryRegisterRecord[][] = [];
  if (records.length === 0) {
    pagesRows.push([]);
  } else {
    pagesRows.push(records.slice(0, firstPageRows));
    for (let idx = firstPageRows; idx < records.length; idx += nextPageRows) {
      pagesRows.push(records.slice(idx, idx + nextPageRows));
    }
  }

  const totalPages = pagesRows.length;
  const contentStreams: string[] = [];

  for (let p = 0; p < totalPages; p += 1) {
    const cmds: string[] = [];
    const isFirst = p === 0;

    // Top crimson banner
    cmds.push(`0.784 0.086 0.114 rg ${marginX} ${pageHeight - 54} ${tableWidth} 32 re f`);
    cmds.push(
      pdfTextOp('F2', 13, marginX + 10, pageHeight - 36, '1 1 1', pdfSafeText(`DEMAADI - ${meta.title}`, 85)),
    );
    cmds.push(
      pdfTextOp(
        'F1',
        8.5,
        pageWidth - marginX - 185,
        pageHeight - 35,
        '1 1 1',
        pdfSafeText(`Report: ${meta.reportDate || meta.todayStr} | Print: ${meta.todayStr}`, 40),
      ),
    );

    let cursorY = pageHeight - 68;

    if (isFirst) {
      cmds.push(
        pdfTextOp(
          'F1',
          8,
          marginX,
          cursorY,
          '0.20 0.25 0.33',
          pdfSafeText(`Filters: ${meta.filtersSummary} | Sort: ${meta.sortLabel}`, 145),
        ),
      );
      cursorY -= 14;

      const kpiText = `Lots: ${meta.summary.matchingRecords.toLocaleString()}   Qty: ${meta.summary.totalQty.toLocaleString()}   Value: GHS ${meta.summary.totalValue.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}   Expired: ${meta.summary.expiredCount.toLocaleString()}   Close <=30 days: ${meta.summary.expiring30DaysCount.toLocaleString()}${
        truncated ? `   (PDF shows top ${MAX_PDF_ROWS.toLocaleString()} rows; use Excel/CSV for full export)` : ''
      }`;
      cmds.push(`0.95 0.96 0.97 rg ${marginX} ${cursorY - 6} ${tableWidth} 18 re f`);
      cmds.push(pdfTextOp('F2', 8, marginX + 6, cursorY, '0.043 0.071 0.125', pdfSafeText(kpiText, 155)));
      cursorY -= 22;
    }

    // Column layout (total width = 794)
    const cols = [
      {label: 'Store', x: marginX + 4, max: 11},
      {label: 'Zone', x: marginX + 64, max: 16},
      {label: 'Dept', x: marginX + 144, max: 11},
      {label: 'Group / Sub', x: marginX + 202, max: 18},
      {label: 'Item Code', x: marginX + 296, max: 12},
      {label: 'Item Description', x: marginX + 354, max: 32},
      {label: 'Lot No.', x: marginX + 518, max: 9},
      {label: 'Qty', x: marginX + 566, max: 8},
      {label: 'Value (GHS)', x: marginX + 610, max: 11},
      {label: 'Expiry', x: marginX + 668, max: 10},
      {label: 'Status', x: marginX + 722, max: 14},
    ];

    // Table Header Bar
    cmds.push(`0.043 0.071 0.125 rg ${marginX} ${cursorY - 12} ${tableWidth} 16 re f`);
    for (const col of cols) {
      cmds.push(pdfTextOp('F2', 7.5, col.x, cursorY - 7, '1 1 1', col.label));
    }
    cursorY -= 26;

    const pageSlice = pagesRows[p];
    if (pageSlice.length === 0) {
      cmds.push(pdfTextOp('F1', 9, marginX + 8, cursorY, '0.4 0.45 0.5', 'No matching expiry records for selected filters.'));
    } else {
      for (let rIdx = 0; rIdx < pageSlice.length; rIdx += 1) {
        const rec = pageSlice[rIdx];
        if (rIdx % 2 === 1) {
          cmds.push(`0.97 0.975 0.985 rg ${marginX} ${cursorY - 4} ${tableWidth} 15.5 re f`);
        }
        const statusStr = formatExpiryStatusLabel(rec.expiryDate, meta.todayStr);
        const daysLeft = diffDaysIso(rec.expiryDate, meta.todayStr);
        const statusColor =
          daysLeft < 0 || daysLeft === 0
            ? '0.784 0.086 0.114'
            : daysLeft <= 30
              ? '0.78 0.42 0.04'
              : '0.06 0.54 0.29';

        const vals = [
          rec.store,
          rec.zone,
          rec.department,
          `${rec.group} / ${rec.subGroup}`,
          normalizeItemCodeNumber(rec.itemCode),
          rec.itemName,
          rec.lotNo,
          rec.balanceQty.toFixed(2),
          rec.valueOfGoods.toFixed(2),
          rec.expiryDate,
          statusStr,
        ];

        for (let ci = 0; ci < cols.length; ci += 1) {
          const color = ci === 10 ? statusColor : '0.08 0.11 0.16';
          const font = ci === 5 || ci === 10 ? 'F2' : 'F1';
          cmds.push(
            pdfTextOp(
              font,
              7,
              cols[ci].x,
              cursorY,
              color,
              pdfSafeText(vals[ci], cols[ci].max),
            ),
          );
        }
        cursorY -= 16;
      }
    }

    // Totals Row on last page matching Excel/ODS/CSV
    if (p === totalPages - 1) {
      const totalY = Math.max(40, cursorY - 2);
      cmds.push(`0.94 0.96 0.98 rg ${marginX} ${totalY - 4} ${tableWidth} 16 re f`);
      cmds.push(`0.043 0.071 0.125 RG 0.8 w ${marginX} ${totalY + 12} m ${pageWidth - marginX} ${totalY + 12} l S`);
      cmds.push(pdfTextOp('F2', 7.2, cols[0].x, totalY, '0.043 0.071 0.125', 'TOTAL'));
      cmds.push(pdfTextOp('F2', 7.2, cols[1].x, totalY, '0.043 0.071 0.125', pdfSafeText(`${records.length.toLocaleString()} lots`, cols[1].max)));
      cmds.push(pdfTextOp('F2', 7.2, cols[7].x, totalY, '0.043 0.071 0.125', pdfSafeText(meta.summary.totalQty.toFixed(2), cols[7].max)));
      cmds.push(pdfTextOp('F2', 7.2, cols[8].x, totalY, '0.043 0.071 0.125', pdfSafeText(meta.summary.totalValue.toFixed(2), cols[8].max)));
    }

    // Footer
    cmds.push(`0.85 0.87 0.90 RG 0.5 w ${marginX} 28 m ${pageWidth - marginX} 28 l S`);
    cmds.push(
      pdfTextOp(
        'F1',
        7.5,
        marginX,
        16,
        '0.4 0.45 0.52',
        'Demaadi Stock & Expiry Management System',
      ),
    );
    cmds.push(
      pdfTextOp(
        'F2',
        7.5,
        pageWidth - marginX - 65,
        16,
        '0.25 0.30 0.38',
        `Page ${p + 1} of ${totalPages}`,
      ),
    );

    contentStreams.push(cmds.join('\n'));
  }

  // Assemble PDF objects
  // 1: Catalog, 2: Pages, 3: F1 Helvetica, 4: F2 Helvetica-Bold, 5..: Page + Content pairs
  const objects: string[] = [];
  const pageObjIds: number[] = [];

  for (let i = 0; i < totalPages; i += 1) {
    const pageObjId = 5 + i * 2;
    pageObjIds.push(pageObjId);
  }

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>\nendobj\n`,
  );
  objects.push(
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n',
  );
  objects.push(
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n',
  );

  for (let i = 0; i < totalPages; i += 1) {
    const pageObjId = 5 + i * 2;
    const contentObjId = pageObjId + 1;
    const streamStr = contentStreams[i];
    const streamLen = Buffer.byteLength(streamStr, 'latin1');
    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamStr}\nendstream\nendobj\n`,
    );
  }

  const header = '%PDF-1.4\n%\xFF\xFF\xFF\xFF\n';
  let body = '';
  const offsets: number[] = [0];
  let cursor = Buffer.byteLength(header, 'latin1');

  for (const obj of objects) {
    offsets.push(cursor);
    body += obj;
    cursor += Buffer.byteLength(obj, 'latin1');
  }

  const xrefStart = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(header + body + xref + trailer, 'latin1');
}
