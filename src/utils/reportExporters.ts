import type {ExpiryRegisterRecord, ExpiryRegisterSummary} from '../types/catalog.ts';
import {normalizeItemCodeNumber} from './itemCode.ts';
import {formatConsistentDate, getExpiryRemark} from './reportStandards.ts';

export type ReportExportFormat = 'pdf' | 'xlsx' | 'xls' | 'ods' | 'csv';

export interface ReportColumn<T> {
  header: string;
  excelWidth: number;
  pdfMaxChars: number;
  pdfRatio: number; // relative column width share
  type?: 'string' | 'number';
  format?: 'integer' | 'decimal';
  getValue: (row: T, rowIndex: number) => string | number;
  getPdfTextColor?: (row: T, rowIndex: number) => string | null;
}

export interface TabularExportOptions<T> {
  title: string;
  reportDate: string;
  todayStr: string;
  filtersSummary: string;
  sortLabel: string;
  summaryLine: string;
  filenameBase: string;
  sheetName?: string;
  columns: ReportColumn<T>[];
  rows: T[];
  totalsRow?: Record<number, string | number>;
  maxPdfRows?: number;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- CSV Builder (UTF-8 BOM) ---

function escapeCsvCell(val: unknown): string {
  let str = String(val ?? '');
  if (
    str.length > 0 &&
    /^[=+\-@\t\r]/.test(str) &&
    !/^[-+]?\d+(?:\.\d+)?$/.test(str.trim())
  ) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildTabularCsvBlob<T>(options: TabularExportOptions<T>): Blob {
  const lines: string[] = [
    [escapeCsvCell(`DEMAADI - ${options.title}`)].join(','),
    [
      escapeCsvCell(
        `Generated: ${options.todayStr} | Report Date: ${options.reportDate || options.todayStr} | Filters: ${options.filtersSummary} | Sort: ${options.sortLabel}`,
      ),
    ].join(','),
    [escapeCsvCell(options.summaryLine)].join(','),
    '',
    options.columns.map((c) => escapeCsvCell(c.header)).join(','),
  ];
  for (let i = 0; i < options.rows.length; i += 1) {
    const row = options.rows[i];
    lines.push(options.columns.map((c) => escapeCsvCell(c.getValue(row, i))).join(','));
  }
  if (options.totalsRow && Object.keys(options.totalsRow).length > 0) {
    const totalCells: string[] = [];
    for (let ci = 0; ci < options.columns.length; ci += 1) {
      const val = options.totalsRow[ci];
      totalCells.push(escapeCsvCell(val === undefined ? '' : val));
    }
    lines.push(totalCells.join(','));
  }
  return new Blob([`\uFEFF${lines.join('\n')}`], {type: 'text/csv;charset=utf-8;'});
}

// --- Browser OpenXML .xlsx Generator (ECMA-376) ---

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

function crc32Bytes(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRawIfSupported(
  data: Uint8Array,
): Promise<{bytes: Uint8Array; method: 0 | 8}> {
  if (typeof CompressionStream === 'function') {
    try {
      const stream = new CompressionStream('deflate-raw');
      const writer = stream.writable.getWriter();
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      void writer.write(copy);
      void writer.close();
      const compressedBuffer = await new Response(stream.readable).arrayBuffer();
      return {bytes: new Uint8Array(compressedBuffer), method: 8};
    } catch {
      // Fallback to STORE (method 0) if deflate-raw is unavailable
    }
  }
  return {bytes: data, method: 0};
}

function writeU16LE(view: DataView, offset: number, val: number): void {
  view.setUint16(offset, val & 0xffff, true);
}

function writeU32LE(view: DataView, offset: number, val: number): void {
  view.setUint32(offset, val >>> 0, true);
}

async function buildBrowserZip(
  entries: Array<{name: string; data: Uint8Array; storeOnly?: boolean}>,
): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const uncompressed = entry.data;
    const crc = crc32Bytes(uncompressed);
    const {bytes: payload, method} = entry.storeOnly
      ? {bytes: uncompressed, method: 0 as const}
      : await deflateRawIfSupported(uncompressed);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lhView = new DataView(localHeader.buffer);
    writeU32LE(lhView, 0, 0x04034b50);
    writeU16LE(lhView, 4, 20);
    writeU16LE(lhView, 6, 0x0800);
    writeU16LE(lhView, 8, method);
    writeU16LE(lhView, 10, 0);
    writeU16LE(lhView, 12, 0);
    writeU32LE(lhView, 14, crc);
    writeU32LE(lhView, 18, payload.length);
    writeU32LE(lhView, 22, uncompressed.length);
    writeU16LE(lhView, 26, nameBytes.length);
    writeU16LE(lhView, 28, 0);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, payload);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const chView = new DataView(centralHeader.buffer);
    writeU32LE(chView, 0, 0x02014b50);
    writeU16LE(chView, 4, 20);
    writeU16LE(chView, 6, 20);
    writeU16LE(chView, 8, 0x0800);
    writeU16LE(chView, 10, method);
    writeU16LE(chView, 12, 0);
    writeU16LE(chView, 14, 0);
    writeU32LE(chView, 16, crc);
    writeU32LE(chView, 20, payload.length);
    writeU32LE(chView, 24, uncompressed.length);
    writeU16LE(chView, 28, nameBytes.length);
    writeU16LE(chView, 30, 0);
    writeU16LE(chView, 32, 0);
    writeU16LE(chView, 34, 0);
    writeU16LE(chView, 36, 0);
    writeU32LE(chView, 38, 0);
    writeU32LE(chView, 42, offset);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  let centralSize = 0;
  for (const cp of centralParts) centralSize += cp.length;

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  writeU32LE(eocdView, 0, 0x06054b50);
  writeU16LE(eocdView, 4, 0);
  writeU16LE(eocdView, 6, 0);
  writeU16LE(eocdView, 8, entries.length);
  writeU16LE(eocdView, 10, entries.length);
  writeU32LE(eocdView, 12, centralSize);
  writeU32LE(eocdView, 16, offset);
  writeU16LE(eocdView, 20, 0);

  let totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  out.set(eocd, cursor);
  return out;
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

export async function buildTabularXlsxBlob<T>(options: TabularExportOptions<T>): Promise<Blob> {
  const encoder = new TextEncoder();
  const rowsXml: string[] = [];

  rowsXml.push(
    `<row r="1" ht="22" customHeight="1">${xmlStrCell(0, 1, `DEMAADI - ${options.title}`, 3)}</row>`,
  );
  rowsXml.push(
    `<row r="2">${xmlStrCell(
      0,
      2,
      `Generated: ${options.todayStr} | Report Date: ${options.reportDate || options.todayStr} | Filters: ${options.filtersSummary} | Sort: ${options.sortLabel}`,
      4,
    )}</row>`,
  );
  rowsXml.push(`<row r="3">${xmlStrCell(0, 3, options.summaryLine, 4)}</row>`);
  rowsXml.push('<row r="4"></row>');

  rowsXml.push(
    `<row r="5" ht="20" customHeight="1">${options.columns
      .map((c, ci) => xmlStrCell(ci, 5, c.header, 1))
      .join('')}</row>`,
  );

  for (let i = 0; i < options.rows.length; i += 1) {
    const rec = options.rows[i];
    const rowNum = 6 + i;
    rowsXml.push(
      `<row r="${rowNum}">${options.columns
        .map((c, ci) => {
          const val = c.getValue(rec, i);
          if (c.type === 'number' && typeof val === 'number') {
            return xmlNumCell(ci, rowNum, val, c.format === 'integer' ? 6 : 2);
          }
          return xmlStrCell(ci, rowNum, String(val ?? ''), 0);
        })
        .join('')}</row>`,
    );
  }

  let lastDataRow = 5 + options.rows.length;
  if (options.totalsRow && Object.keys(options.totalsRow).length > 0) {
    const totalRowNum = 6 + options.rows.length;
    const cells: string[] = [];
    for (let ci = 0; ci < options.columns.length; ci += 1) {
      const val = options.totalsRow[ci];
      if (val === undefined) continue;
      if (typeof val === 'number') {
        cells.push(xmlNumCell(ci, totalRowNum, val, 5));
      } else {
        cells.push(xmlStrCell(ci, totalRowNum, val, 3));
      }
    }
    rowsXml.push(`<row r="${totalRowNum}">${cells.join('')}</row>`);
  }

  const colsXml = options.columns
    .map(
      (c, idx) =>
        `<col min="${idx + 1}" max="${idx + 1}" width="${c.excelWidth}" customWidth="1"/>`,
    )
    .join('');

  const lastCol = colLetter(Math.max(0, options.columns.length - 1));
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane ySplit="5" topLeftCell="A6" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml.join('')}</sheetData>
  <autoFilter ref="A5:${lastCol}${Math.max(5, lastDataRow)}"/>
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
  <cellXfs count="7">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="164" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyNumberFormat="1" applyBorder="1"/>
    <xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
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

  const safeSheet = escapeXml((options.sheetName || 'Report').slice(0, 31));
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="${safeSheet}" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const zipBytes = await buildBrowserZip([
    {name: '[Content_Types].xml', data: encoder.encode(contentTypesXml)},
    {name: '_rels/.rels', data: encoder.encode(relsXml)},
    {name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(workbookRelsXml)},
    {name: 'xl/workbook.xml', data: encoder.encode(workbookXml)},
    {name: 'xl/styles.xml', data: encoder.encode(stylesXml)},
    {name: 'xl/worksheets/sheet1.xml', data: encoder.encode(sheetXml)},
  ]);

  const blobBuffer = new Uint8Array(zipBytes.byteLength);
  blobBuffer.set(zipBytes);
  return new Blob([blobBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

// --- Excel 97-2003 SpreadsheetML (.xls) Generator ---

export function buildTabularXlsBlob<T>(options: TabularExportOptions<T>): Blob {
  const safeSheet = escapeXml((options.sheetName || 'Report').slice(0, 31));
  const metaLine = `Generated: ${options.todayStr} | Report Date: ${options.reportDate || options.todayStr} | Filters: ${options.filtersSummary} | Sort: ${options.sortLabel}`;

  const colsXml = options.columns
    .map((c) => `<Column ss:Width="${Math.max(55, Math.round(c.excelWidth * 5.8))}"/>`)
    .join('');

  const rowsXml: string[] = [];
  rowsXml.push(`<Row><Cell ss:StyleID="Title"><Data ss:Type="String">${escapeXml(`DEMAADI - ${options.title}`)}</Data></Cell></Row>`);
  rowsXml.push(`<Row><Cell ss:StyleID="Meta"><Data ss:Type="String">${escapeXml(metaLine)}</Data></Cell></Row>`);
  rowsXml.push(`<Row><Cell ss:StyleID="Meta"><Data ss:Type="String">${escapeXml(options.summaryLine)}</Data></Cell></Row>`);
  rowsXml.push('<Row/>');

  rowsXml.push(
    `<Row ss:Height="20">${options.columns
      .map((c) => `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXml(c.header)}</Data></Cell>`)
      .join('')}</Row>`,
  );

  for (let i = 0; i < options.rows.length; i += 1) {
    const rec = options.rows[i];
    const cells = options.columns.map((c) => {
      const val = c.getValue(rec, i);
      if (c.type === 'number' && typeof val === 'number') {
        const safeNum = Number.isFinite(val) ? val : 0;
        const styleId = c.format === 'integer' ? 'Int' : 'Num';
        return `<Cell ss:StyleID="${styleId}"><Data ss:Type="Number">${safeNum}</Data></Cell>`;
      }
      return `<Cell><Data ss:Type="String">${escapeXml(val)}</Data></Cell>`;
    });
    rowsXml.push(`<Row>${cells.join('')}</Row>`);
  }

  if (options.totalsRow && Object.keys(options.totalsRow).length > 0) {
    const totalCells: string[] = [];
    for (let ci = 0; ci < options.columns.length; ci += 1) {
      const val = options.totalsRow[ci];
      if (val === undefined) continue;
      if (typeof val === 'number') {
        const safeNum = Number.isFinite(val) ? val : 0;
        totalCells.push(
          `<Cell ss:Index="${ci + 1}" ss:StyleID="TotalNum"><Data ss:Type="Number">${safeNum}</Data></Cell>`,
        );
      } else {
        totalCells.push(
          `<Cell ss:Index="${ci + 1}" ss:StyleID="TotalLabel"><Data ss:Type="String">${escapeXml(val)}</Data></Cell>`,
        );
      }
    }
    rowsXml.push(`<Row>${totalCells.join('')}</Row>`);
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal">
      <Alignment ss:Vertical="Center"/>
      <Font ss:FontName="Calibri" ss:Size="10" ss:Color="#0B1220"/>
    </Style>
    <Style ss:ID="Title">
      <Font ss:FontName="Calibri" ss:Size="12" ss:Bold="1" ss:Color="#0B1220"/>
    </Style>
    <Style ss:ID="Meta">
      <Font ss:FontName="Calibri" ss:Size="9" ss:Color="#334155"/>
    </Style>
    <Style ss:ID="Header">
      <Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/>
      <Interior ss:Color="#0B1220" ss:Pattern="Solid"/>
    </Style>
    <Style ss:ID="Int">
      <NumberFormat ss:Format="0"/>
    </Style>
    <Style ss:ID="Num">
      <NumberFormat ss:Format="#,##0.00"/>
    </Style>
    <Style ss:ID="TotalLabel">
      <Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#0B1220"/>
      <Borders>
        <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#CBD5E1"/>
        <Border ss:Position="Bottom" ss:LineStyle="Double" ss:Weight="3" ss:Color="#0B1220"/>
      </Borders>
    </Style>
    <Style ss:ID="TotalNum">
      <Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#0B1220"/>
      <NumberFormat ss:Format="#,##0.00"/>
      <Borders>
        <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#CBD5E1"/>
        <Border ss:Position="Bottom" ss:LineStyle="Double" ss:Weight="3" ss:Color="#0B1220"/>
      </Borders>
    </Style>
  </Styles>
  <Worksheet ss:Name="${safeSheet}">
    <Table>
      ${colsXml}
      ${rowsXml.join('')}
    </Table>
  </Worksheet>
</Workbook>`;

  return new Blob([`\uFEFF${xml}`], {type: 'application/vnd.ms-excel;charset=utf-8;'});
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

export async function buildTabularOdsBlob<T>(options: TabularExportOptions<T>): Promise<Blob> {
  const encoder = new TextEncoder();
  const safeSheet = escapeXml((options.sheetName || 'Report').slice(0, 31));
  const metaLine = `Generated: ${options.todayStr} | Report Date: ${options.reportDate || options.todayStr} | Filters: ${options.filtersSummary} | Sort: ${options.sortLabel}`;

  const tableRows: string[] = [];
  tableRows.push(`<table:table-row>${odsStrCell(`DEMAADI - ${options.title}`, 'ceTitle')}</table:table-row>`);
  tableRows.push(`<table:table-row>${odsStrCell(metaLine, 'ceMeta')}</table:table-row>`);
  tableRows.push(`<table:table-row>${odsStrCell(options.summaryLine, 'ceMeta')}</table:table-row>`);
  tableRows.push('<table:table-row><table:table-cell/></table:table-row>');
  tableRows.push(
    `<table:table-row>${options.columns
      .map((c) => odsStrCell(c.header, 'ceHeader'))
      .join('')}</table:table-row>`,
  );

  for (let i = 0; i < options.rows.length; i += 1) {
    const rec = options.rows[i];
    const cells = options.columns.map((c) => {
      const val = c.getValue(rec, i);
      if (c.type === 'number' && typeof val === 'number') {
        return odsNumCell(val);
      }
      return odsStrCell(String(val ?? ''));
    });
    tableRows.push(`<table:table-row>${cells.join('')}</table:table-row>`);
  }

  if (options.totalsRow && Object.keys(options.totalsRow).length > 0) {
    const totalCells: string[] = [];
    for (let ci = 0; ci < options.columns.length; ci += 1) {
      const val = options.totalsRow[ci];
      if (val === undefined) {
        totalCells.push('<table:table-cell/>');
      } else if (typeof val === 'number') {
        totalCells.push(odsNumCell(val, 'ceTotal'));
      } else {
        totalCells.push(odsStrCell(val, 'ceTotal'));
      }
    }
    tableRows.push(`<table:table-row>${totalCells.join('')}</table:table-row>`);
  }

  const colAutoStyles = options.columns
    .map(
      (c, idx) =>
        `<style:style style:name="co${idx}" style:family="table-column"><style:table-column-properties style:column-width="${Math.max(2, (c.excelWidth * 0.22)).toFixed(2)}cm"/></style:style>`,
    )
    .join('');

  const colDecls = options.columns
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
    <style:style style:name="ceTitle" style:family="table-cell">
      <style:text-properties fo:font-weight="bold" fo:font-size="12pt" fo:color="#0B1220"/>
    </style:style>
    <style:style style:name="ceMeta" style:family="table-cell">
      <style:text-properties fo:font-size="9pt" fo:color="#334155"/>
    </style:style>
    <style:style style:name="ceHeader" style:family="table-cell">
      <style:table-cell-properties fo:background-color="#0B1220"/>
      <style:text-properties fo:font-weight="bold" fo:font-size="10pt" fo:color="#FFFFFF"/>
    </style:style>
    <style:style style:name="ceTotal" style:family="table-cell">
      <style:table-cell-properties fo:border-top="0.5pt solid #CBD5E1" fo:border-bottom="1.5pt double #0B1220"/>
      <style:text-properties fo:font-weight="bold" fo:font-size="10pt" fo:color="#0B1220"/>
    </style:style>
  </office:automatic-styles>
  <office:body>
    <office:spreadsheet>
      <table:table table:name="${safeSheet}">
        ${colDecls}
        ${tableRows.join('')}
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

  const zipBytes = await buildBrowserZip([
    {
      name: 'mimetype',
      data: encoder.encode('application/vnd.oasis.opendocument.spreadsheet'),
      storeOnly: true,
    },
    {name: 'META-INF/manifest.xml', data: encoder.encode(manifestXml)},
    {name: 'styles.xml', data: encoder.encode(stylesXml)},
    {name: 'meta.xml', data: encoder.encode(metaXml)},
    {name: 'content.xml', data: encoder.encode(contentXml)},
  ]);

  const blobBuffer = new Uint8Array(zipBytes.byteLength);
  blobBuffer.set(zipBytes);
  return new Blob([blobBuffer], {type: 'application/vnd.oasis.opendocument.spreadsheet'});
}

// --- Landscape A4 PDF 1.4 Generator ---

function pdfSafeText(raw: string, maxChars: number): string {
  const clean = (raw || '')
    .replace(/GH₵/g, 'GHS')
    .replace(/₵/g, 'GHS')
    .replace(/\u2020/g, '\x86')
    .replace(/[^\x20-\x7E\x86]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const sliced =
    clean.length > maxChars ? `${clean.slice(0, Math.max(1, maxChars - 2))}..` : clean;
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

function latin1ToUint8Array(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

export function buildTabularPdfBlob<T>(options: TabularExportOptions<T>): Blob {
  const maxRows = options.maxPdfRows ?? Number.POSITIVE_INFINITY;
  const truncated = options.rows.length > maxRows;
  const rows = truncated ? options.rows.slice(0, maxRows) : options.rows;

  const pageWidth = 842;
  const pageHeight = 595;
  const marginX = 24;
  const tableWidth = pageWidth - marginX * 2;
  const firstPageRows = 23;
  const nextPageRows = 27;

  const pagesRows: T[][] = [];
  if (rows.length === 0) {
    pagesRows.push([]);
  } else {
    pagesRows.push(rows.slice(0, firstPageRows));
    for (let idx = firstPageRows; idx < rows.length; idx += nextPageRows) {
      pagesRows.push(rows.slice(idx, idx + nextPageRows));
    }
  }

  const ratioSum = options.columns.reduce((acc, c) => acc + c.pdfRatio, 0) || 1;
  const colPositions: Array<{x: number; col: ReportColumn<T>}> = [];
  let runX = marginX + 4;
  const usableWidth = tableWidth - 8;
  for (const col of options.columns) {
    colPositions.push({x: runX, col});
    runX += (col.pdfRatio / ratioSum) * usableWidth;
  }

  const totalPages = pagesRows.length;
  const contentStreams: string[] = [];

  for (let p = 0; p < totalPages; p += 1) {
    const cmds: string[] = [];
    const isFirst = p === 0;

    cmds.push(`0.784 0.086 0.114 rg ${marginX} ${pageHeight - 54} ${tableWidth} 32 re f`);
    cmds.push(
      pdfTextOp(
        'F2',
        13,
        marginX + 10,
        pageHeight - 36,
        '1 1 1',
        pdfSafeText(`DEMAADI - ${options.title}`, 85),
      ),
    );
    cmds.push(
      pdfTextOp(
        'F1',
        8.5,
        pageWidth - marginX - 185,
        pageHeight - 35,
        '1 1 1',
        pdfSafeText(`Report: ${options.reportDate || options.todayStr} | Print: ${options.todayStr}`, 40),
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
          pdfSafeText(`Filters: ${options.filtersSummary} | Sort: ${options.sortLabel}`, 145),
        ),
      );
      cursorY -= 14;

      const kpiLine = truncated
        ? `${options.summaryLine} (PDF capped at ${maxRows.toLocaleString()} rows; use Excel/CSV for full export)`
        : options.summaryLine;
      cmds.push(`0.95 0.96 0.97 rg ${marginX} ${cursorY - 6} ${tableWidth} 18 re f`);
      cmds.push(
        pdfTextOp('F2', 8, marginX + 6, cursorY, '0.043 0.071 0.125', pdfSafeText(kpiLine, 155)),
      );
      cursorY -= 22;
    }

    cmds.push(`0.043 0.071 0.125 rg ${marginX} ${cursorY - 12} ${tableWidth} 16 re f`);
    for (const cp of colPositions) {
      cmds.push(
        pdfTextOp('F2', 7.5, cp.x, cursorY - 7, '1 1 1', pdfSafeText(cp.col.header, cp.col.pdfMaxChars)),
      );
    }
    cursorY -= 26;

    const slice = pagesRows[p];
    if (slice.length === 0) {
      cmds.push(
        pdfTextOp(
          'F1',
          9,
          marginX + 8,
          cursorY,
          '0.4 0.45 0.5',
          'No matching records for selected filters.',
        ),
      );
    } else {
      const pageStartIndex = p === 0 ? 0 : firstPageRows + (p - 1) * nextPageRows;
      for (let rIdx = 0; rIdx < slice.length; rIdx += 1) {
        const rec = slice[rIdx];
        const globalIdx = pageStartIndex + rIdx;
        if (rIdx % 2 === 1) {
          cmds.push(`0.97 0.975 0.985 rg ${marginX} ${cursorY - 4} ${tableWidth} 15.5 re f`);
        }

        for (let ci = 0; ci < colPositions.length; ci += 1) {
          const {x, col} = colPositions[ci];
          const val = col.getValue(rec, globalIdx);
          const textStr =
            typeof val === 'number' && col.type === 'number'
              ? col.format === 'integer' || Number.isInteger(val)
                ? String(Math.round(val))
                : val.toFixed(2)
              : String(val ?? '');
          const customColor = col.getPdfTextColor ? col.getPdfTextColor(rec, globalIdx) : null;
          const color = customColor || '0.08 0.11 0.16';
          const font = customColor ? 'F2' : 'F1';
          cmds.push(pdfTextOp(font, 7, x, cursorY, color, pdfSafeText(textStr, col.pdfMaxChars)));
        }
        cursorY -= 16;
      }
    }

    // Render TOTAL row on the final page so PDF matches Excel/ODS/CSV data
    if (p === totalPages - 1 && options.totalsRow && Object.keys(options.totalsRow).length > 0) {
      const totalY = Math.max(40, cursorY - 2);
      cmds.push(`0.94 0.96 0.98 rg ${marginX} ${totalY - 4} ${tableWidth} 16 re f`);
      cmds.push(`0.043 0.071 0.125 RG 0.8 w ${marginX} ${totalY + 12} m ${pageWidth - marginX} ${totalY + 12} l S`);
      for (let ci = 0; ci < colPositions.length; ci += 1) {
        const val = options.totalsRow[ci];
        if (val === undefined) continue;
        const {x, col} = colPositions[ci];
        const textStr =
          typeof val === 'number' && col.type === 'number'
            ? Number.isInteger(val)
              ? String(val)
              : val.toFixed(2)
            : String(val);
        cmds.push(
          pdfTextOp('F2', 7.2, x, totalY, '0.043 0.071 0.125', pdfSafeText(textStr, col.pdfMaxChars)),
        );
      }
    }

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

  const objects: string[] = [];
  const pageObjIds: number[] = [];
  for (let i = 0; i < totalPages; i += 1) {
    pageObjIds.push(5 + i * 2);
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
    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${streamStr.length} >>\nstream\n${streamStr}\nendstream\nendobj\n`,
    );
  }

  const header = '%PDF-1.4\n%\xFF\xFF\xFF\xFF\n';
  let body = '';
  const offsets: number[] = [0];
  let cursor = header.length;
  for (const obj of objects) {
    offsets.push(cursor);
    body += obj;
    cursor += obj.length;
  }

  const xrefStart = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  const pdfBytes = latin1ToUint8Array(header + body + xref + trailer);
  const blobBuffer = new Uint8Array(pdfBytes.byteLength);
  blobBuffer.set(pdfBytes);
  return new Blob([blobBuffer], {type: 'application/pdf'});
}

export async function exportTabularReport<T>(
  format: ReportExportFormat,
  options: TabularExportOptions<T>,
): Promise<void> {
  if (format === 'csv') {
    const blob = buildTabularCsvBlob(options);
    triggerBlobDownload(blob, `${options.filenameBase}.csv`);
    return;
  }
  if (format === 'xlsx') {
    const blob = await buildTabularXlsxBlob(options);
    triggerBlobDownload(blob, `${options.filenameBase}.xlsx`);
    return;
  }
  if (format === 'xls') {
    const blob = buildTabularXlsBlob(options);
    triggerBlobDownload(blob, `${options.filenameBase}.xls`);
    return;
  }
  if (format === 'ods') {
    const blob = await buildTabularOdsBlob(options);
    triggerBlobDownload(blob, `${options.filenameBase}.ods`);
    return;
  }
  const blob = buildTabularPdfBlob(options);
  triggerBlobDownload(blob, `${options.filenameBase}.pdf`);
}

function diffDaysIso(targetIso: string, baseIso: string): number {
  const tp = targetIso.split('-').map(Number);
  const bp = baseIso.split('-').map(Number);
  if (tp.length !== 3 || bp.length !== 3) return 999999;
  const tMs = Date.UTC(tp[0], tp[1] - 1, tp[2]);
  const bMs = Date.UTC(bp[0], bp[1] - 1, bp[2]);
  if (Number.isNaN(tMs) || Number.isNaN(bMs)) return 999999;
  return Math.round((tMs - bMs) / 86_400_000);
}

function formatExpiryStatusShort(expiryDate: string, todayStr: string): string {
  return getExpiryRemark(expiryDate, todayStr).label;
}

export async function exportExpiryRegisterOffline(
  format: ReportExportFormat,
  payload: {
    records: ExpiryRegisterRecord[];
    summary: ExpiryRegisterSummary;
    reportDate: string;
    todayStr: string;
    filtersSummary: string;
    sortLabel: string;
  },
): Promise<void> {
  const columns: ReportColumn<ExpiryRegisterRecord>[] = [
    {
      header: 'S/No',
      excelWidth: 8,
      pdfMaxChars: 6,
      pdfRatio: 4,
      type: 'number',
      format: 'integer',
      getValue: (_r, idx) => idx + 1,
    },
    {
      header: 'Item Code',
      excelWidth: 14,
      pdfMaxChars: 9,
      pdfRatio: 7,
      getValue: (r) => normalizeItemCodeNumber(r.itemCode),
    },
    {
      header: 'Item Description',
      excelWidth: 44,
      pdfMaxChars: 32,
      pdfRatio: 20,
      getValue: (r) => r.itemName,
    },
    {
      header: 'Price',
      excelWidth: 14,
      pdfMaxChars: 8,
      pdfRatio: 6,
      type: 'number',
      getValue: (r) => r.price,
    },
    {
      header: 'Expiry Date',
      excelWidth: 14,
      pdfMaxChars: 10,
      pdfRatio: 7,
      getValue: (r) => formatConsistentDate(r.expiryDate) || r.expiryDate,
    },
    {
      header: 'Quantity',
      excelWidth: 14,
      pdfMaxChars: 8,
      pdfRatio: 6,
      type: 'number',
      getValue: (r) => r.balanceQty,
    },
    {
      header: 'Remark',
      excelWidth: 18,
      pdfMaxChars: 13,
      pdfRatio: 9,
      getValue: (r) => formatExpiryStatusShort(r.expiryDate, payload.todayStr),
      getPdfTextColor: (r) => getExpiryRemark(r.expiryDate, payload.todayStr).pdfRgb,
    },
    {header: 'Store', excelWidth: 20, pdfMaxChars: 11, pdfRatio: 8, getValue: (r) => r.store},
    {header: 'Zone', excelWidth: 26, pdfMaxChars: 15, pdfRatio: 11, getValue: (r) => r.zone},
    {header: 'Department', excelWidth: 20, pdfMaxChars: 11, pdfRatio: 8, getValue: (r) => r.department},
    {header: 'Lot No.', excelWidth: 14, pdfMaxChars: 9, pdfRatio: 6, getValue: (r) => r.lotNo},
    {
      header: 'Value (GHS)',
      excelWidth: 18,
      pdfMaxChars: 12,
      pdfRatio: 8,
      type: 'number',
      getValue: (r) => r.valueOfGoods,
    },
  ];

  await exportTabularReport(format, {
    title: 'Expiry Report',
    reportDate: payload.reportDate || payload.todayStr,
    todayStr: payload.todayStr,
    filtersSummary: payload.filtersSummary,
    sortLabel: payload.sortLabel,
    summaryLine: `Lots: ${payload.summary.matchingRecords.toLocaleString()} | Qty: ${payload.summary.totalQty.toLocaleString()} | Value: GHS ${payload.summary.totalValue.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} | Expired: ${payload.summary.expiredCount.toLocaleString()} | Expiring/Near <=30d: ${payload.summary.expiring30DaysCount.toLocaleString()}`,
    filenameBase: `expiry-report-${payload.todayStr}`,
    sheetName: 'Expiry Report',
    columns,
    rows: payload.records,
    totalsRow: {
      0: 'TOTAL',
      2: `${payload.records.length.toLocaleString()} lots`,
      5: payload.summary.totalQty,
      11: payload.summary.totalValue,
    },
  });
}
