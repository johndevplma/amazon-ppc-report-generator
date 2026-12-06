import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import type { AnalyzeContext, ExistingImport } from '@shared/imports';

/** Exact APR header from the real export, including trailing spaces. */
export const APR_HEADERS = [
  'Date', 'Portfolio name', 'Currency', 'Campaign Name', 'Ad Group Name', 'Retailer', 'Country', 'Advertised SKU',
  'Advertised ASIN', 'Impressions', 'Clicks', 'Click-Thru Rate (CTR)', 'Cost Per Click (CPC)', 'Spend',
  '7 Day Total Sales ', 'Total Advertising Cost of Sales (ACOS) ', 'Total Return on Advertising Spend (ROAS)',
  '7 Day Total Orders (#)', '7 Day Total Units (#)', '7 Day Conversion Rate', '7 Day Advertised SKU Units (#)',
  '7 Day Other SKU Units (#)', '7 Day Advertised SKU Sales ', '7 Day Other SKU Sales ',
];

/** ISO date -> Excel serial (1900 system). */
export function serial(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000;
}

export interface AprRowInput {
  date: string; // ISO, written as a real date cell (serial + MMM dd, yyyy format)
  asin: string;
  impressions: number;
  clicks: number;
  spend: number;
  totalSales: number;
  advSkuSales?: number;
  campaign?: string;
}

/** One APR data row aligned to APR_HEADERS. Undefined ratios (0 clicks / 0 sales) are blank like the real export. */
export function aprRow(r: AprRowInput): unknown[] {
  const adv = r.advSkuSales ?? r.totalSales;
  return [
    serial(r.date), '', 'USD', r.campaign ?? 'Test Campaign A', 'Test Ad Group', 'Amazon', 'United States', `SKU-${r.asin}`,
    r.asin, r.impressions, r.clicks, r.impressions ? r.clicks / r.impressions : 0, r.clicks ? r.spend / r.clicks : null, r.spend,
    r.totalSales, r.totalSales ? r.spend / r.totalSales : null, r.spend && r.totalSales ? r.totalSales / r.spend : null,
    r.totalSales ? 1 : 0, r.totalSales ? 1 : 0, r.clicks && r.totalSales ? 1 / r.clicks : null, r.totalSales ? 1 : 0, 0,
    adv, r.totalSales - adv,
  ];
}

/** Build an .xlsx ArrayBuffer from rows; numeric cells in `dateCol` get the APR date format. */
export function xlsxBuffer(
  aoa: unknown[][],
  opts: { sheetName?: string; dateCol?: number; extraSheetsBefore?: unknown[][][] } = {},
): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  (opts.extraSheetsBefore ?? []).forEach((s, i) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s), `Notes${i + 1}`));
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const dateCol = opts.dateCol ?? 0;
  const range = XLSX.utils.decode_range(ws['!ref']!);
  for (let r = range.s.r; r <= range.e.r; r++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c: dateCol })];
    if (cell && cell.t === 'n') cell.z = 'MMM dd, yyyy';
    for (const c of [13, 14, 22, 23]) {
      const money = ws[XLSX.utils.encode_cell({ r, c })];
      if (money && money.t === 'n') money.z = '[$$-en-US]#,##0.00';
    }
  }
  XLSX.utils.book_append_sheet(wb, ws, opts.sheetName ?? 'APR_2026-01-01_to_2026-01-14_Te');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

export function aprXlsx(rows: AprRowInput[], opts: Parameters<typeof xlsxBuffer>[1] = {}): ArrayBuffer {
  return xlsxBuffer([APR_HEADERS, ...rows.map(aprRow)], opts);
}

export function fixture(name: string): ArrayBuffer {
  const buf = readFileSync(fileURLToPath(new URL(`../../fixtures/imports/${name}`, import.meta.url)));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

export function textBuffer(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}

export function ctx(over: Partial<AnalyzeContext> = {}): AnalyzeContext {
  return {
    periodStart: '2026-11-14',
    periodEnd: '2026-11-27',
    listedAsins: ['B0TEST0001', 'B0TEST0002', 'B0TEST0003'],
    existing: [] as ExistingImport[],
    ...over,
  };
}
