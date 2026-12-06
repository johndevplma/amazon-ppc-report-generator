/** Reading an .xlsx export into SheetGrids (synthetic workbooks built in memory). */
import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { gridsFromWorkbook, SheetReadError } from '@/features/sync/read-xlsx';
import { formatRelative } from '@/lib/relative-time';

function book(sheets: Record<string, XLSX.WorkSheet>): Uint8Array {
  const wb = XLSX.utils.book_new();
  for (const [name, ws] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, ws, name);
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
}

const pricing = () => XLSX.utils.aoa_to_sheet([['ASIN', 'No. of Sellers', 'Current BB Owner', 'Buy Box Price', 'Our Price'], ['B0TEST0001', 3, 'Store A', 18.99, 19.5]]);

describe('gridsFromWorkbook', () => {
  it('reads both tabs as display text, HYPERLINK cells as their text, row 0 = sheet row 1', () => {
    const mon = XLSX.utils.aoa_to_sheet([
      ['Account', 'ASIN', 'Total Inventory'],
      ['Store A', 'placeholder', 1759],
    ]);
    // A HYPERLINK formula cell with its cached value (what Google Sheets exports).
    mon.B2 = { t: 's', v: 'B0TEST0001', f: 'HYPERLINK("https://www.amazon.com/dp/B0TEST0001","B0TEST0001")' };
    mon.C2 = { t: 'n', v: 1759, z: '#,##0' };
    const ps = pricing();
    ps.D2 = { t: 'n', v: 18.99, z: '"$"#,##0.00' };
    const grids = gridsFromWorkbook(XLSX, book({ 'PL ASINs Monitoring': mon, 'Pricing Position': ps }));
    expect(grids.monitoring[0]).toEqual(['Account', 'ASIN', 'Total Inventory']);
    expect(grids.monitoring[1]).toEqual(['Store A', 'B0TEST0001', '1,759']);
    expect(grids.pricing[1]![3]).toBe('$18.99');
    for (const row of [...grids.monitoring, ...grids.pricing]) for (const c of row) expect(typeof c).toBe('string');
  });

  it('keeps blank rows and a used range that starts below row 1, so row numbers match the sheet', () => {
    const mon = XLSX.utils.aoa_to_sheet([]);
    XLSX.utils.sheet_add_aoa(mon, [['Account', 'ASIN']], { origin: 'B2' });
    XLSX.utils.sheet_add_aoa(mon, [['Store A', 'B0TEST0001']], { origin: 'B4' });
    const grids = gridsFromWorkbook(XLSX, book({ 'PL ASINs Monitoring': mon, 'Pricing Position': pricing() }));
    expect(grids.monitoring[1]).toEqual(['', 'Account', 'ASIN']);
    expect(grids.monitoring[3]).toEqual(['', 'Store A', 'B0TEST0001']);
    expect(grids.monitoring[2]!.every((c) => c === '')).toBe(true);
  });

  it('finds tabs whatever the case and spacing, and names a missing tab', () => {
    const ok = gridsFromWorkbook(XLSX, book({ ' pl asins  monitoring ': XLSX.utils.aoa_to_sheet([['Account']]), 'Pricing Position': pricing() }));
    expect(ok.monitoring[0]).toEqual(['Account']);
    expect(() => gridsFromWorkbook(XLSX, book({ 'Pricing Position': pricing() }))).toThrow(SheetReadError);
    expect(() => gridsFromWorkbook(XLSX, book({ 'Pricing Position': pricing() }))).toThrow(/PL ASINs Monitoring/);
  });

  it('rejects bytes that are not a spreadsheet', () => {
    expect(() => gridsFromWorkbook(XLSX, new TextEncoder().encode('not a workbook \u0000\u0001'))).toThrow(SheetReadError);
  });
});

describe('formatRelative', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  it('says how long ago, and "-" when missing', () => {
    expect(formatRelative('2026-12-07T11:59:50Z', now)).toBe('just now');
    expect(formatRelative('2026-12-07T11:55:00Z', now)).toBe('5 minutes ago');
    expect(formatRelative('2026-12-07T09:00:00Z', now)).toBe('3 hours ago');
    expect(formatRelative('2026-12-06T12:00:00Z', now)).toBe('yesterday');
    expect(formatRelative('2026-11-16T12:00:00Z', now)).toBe('3 weeks ago');
    expect(formatRelative(null, now)).toBe('-');
    expect(formatRelative('nope', now)).toBe('-');
  });
});
