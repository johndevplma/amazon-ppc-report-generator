import { describe, expect, it } from 'vitest';
import { detectKind, parseApr, parseBr, readTable } from '@shared/imports';
import { APR_HEADERS, aprRow, aprXlsx, fixture, textBuffer, xlsxBuffer } from './helpers';

const read = (name: string) => readTable(fixture(name), name);

describe('detectKind', () => {
  it('detects an APR xlsx with trailing-space headers (header row 1)', () => {
    const rows = readTable(aprXlsx([{ date: '2026-11-14', asin: 'B0TEST0001', impressions: 10, clicks: 1, spend: 1, totalSales: 2 }]), 'x.xlsx');
    expect(detectKind(rows)).toEqual({ kind: 'apr', headerRow: 0 });
  });

  it('detects an APR CSV with odd-case headers', () => {
    expect(detectKind(read('apr_text_dates.csv'))).toEqual({ kind: 'apr', headerRow: 0 });
  });

  it('detects an APR whose header sits below a preamble', () => {
    const buf = xlsxBuffer(
      [['Sponsored Products advertised product report'], [], ['Generated', 'today'], APR_HEADERS,
        aprRow({ date: '2026-11-14', asin: 'B0TEST0001', impressions: 1, clicks: 0, spend: 0, totalSales: 0 })],
    );
    expect(detectKind(readTable(buf, 'x.xlsx'))).toMatchObject({ kind: 'apr' });
  });

  it.each(['br_full.csv', 'br_min.csv', 'br_noparent_sessions.csv', 'br_b2b.csv'])('detects BR %s with BOM on row 1', (name) => {
    expect(detectKind(read(name))).toEqual({ kind: 'br', headerRow: 0 });
  });

  it('finds the BR header after preamble rows', () => {
    const rows = read('br_preamble.csv');
    const det = detectKind(rows);
    expect(det.kind).toBe('br');
    expect(rows[det.kind ? det.headerRow : -1]?.[1]).toBe('(Child) ASIN');
  });

  it('is case-insensitive and whitespace-tolerant', () => {
    const rows = [['\uFEFF(CHILD)  asin', ' ordered product SALES ', 'UNITS ORDERED']];
    expect(detectKind(rows)).toEqual({ kind: 'br', headerRow: 0 });
  });

  it('does not take "Units Ordered - B2B" for "Units Ordered"', () => {
    const rows = [['(Child) ASIN', 'Ordered Product Sales', 'Units Ordered - B2B']];
    expect(detectKind(rows)).toEqual({ kind: null, missing: ['Units Ordered'] });
  });

  it('names missing columns for an unknown file', () => {
    expect(detectKind(read('unknown.csv'))).toEqual({
      kind: null,
      missing: ['Advertised ASIN', 'Spend', '7 Day Total Sales', '(Child) ASIN', 'Ordered Product Sales', 'Units Ordered'],
    });
    expect(detectKind([['Advertised ASIN', 'Spend']])).toEqual({ kind: null, missing: ['7 Day Total Sales'] });
  });

  it('only scans the first 30 rows', () => {
    const rows: unknown[][] = Array.from({ length: 30 }, () => ['x']);
    rows.push(['(Child) ASIN', 'Ordered Product Sales', 'Units Ordered']);
    expect(detectKind(rows).kind).toBeNull();
  });
});

describe('readTable', () => {
  it('reads xlsx dates as raw serials and ignores the filename', () => {
    const rows = readTable(aprXlsx([{ date: '2026-11-14', asin: 'B0TEST0001', impressions: 1, clicks: 0, spend: 0, totalSales: 0 }]), 'report.csv');
    expect(rows[1]?.[0]).toBe(46340);
  });

  it('picks the first sheet that has a recognizable header', () => {
    const buf = xlsxBuffer([APR_HEADERS, aprRow({ date: '2026-11-14', asin: 'B0TEST0001', impressions: 1, clicks: 0, spend: 0, totalSales: 0 })], {
      extraSheetsBefore: [[['Read me'], ['nothing here']]],
    });
    expect(detectKind(readTable(buf, 'x.xlsx')).kind).toBe('apr');
  });

  it('parses CSV text with BOM and quoted commas', () => {
    const rows = read('br_full.csv');
    expect(rows[0]?.[0]).toBe('(Parent) ASIN');
    expect(rows[1]?.[2]).toBe('Test Widget, Large, Blue');
    expect(rows[4]?.[2]).toBe('Test "Pro" Kit');
    expect(rows).toHaveLength(5);
  });

  it('reads CRLF CSV', () => {
    const rows = readTable(textBuffer('(Child) ASIN,Ordered Product Sales,Units Ordered\r\nB0TEST0001,$1.00,1\r\n'), 'a.txt');
    expect(rows).toEqual([['(Child) ASIN', 'Ordered Product Sales', 'Units Ordered'], ['B0TEST0001', '$1.00', '1']]);
  });
});

describe('parseBr', () => {
  it('sums a duplicate child ASIN across parents and parses currency strings', () => {
    const rows = read('br_full.csv');
    const p = parseBr(rows, 0);
    expect(p.rowCount).toBe(4);
    expect(p.duplicateAsins).toEqual(['B0TEST0001']);
    expect(p.perAsin.get('B0TEST0001')).toEqual({ salesCents: 123275, units: 12, rows: 2 });
    expect(p.perAsin.get('B0TEST0002')).toEqual({ salesCents: 0, units: 0, rows: 1 });
    expect(p.perAsin.get('B0TEST0003')).toEqual({ salesCents: 1234567, units: 1001, rows: 1 });
  });

  it.each([
    ['br_min.csv', { B0TEST0001: [3000, 3], B0TEST0002: [999, 1] }],
    ['br_noparent_sessions.csv', { B0TEST0001: [0, 0], B0TEST0002: [1550, 1] }],
    ['br_preamble.csv', { B0TEST0001: [2000, 2], B0TEST0002: [500, 1] }],
    ['br_b2b.csv', { B0TEST0001: [4000, 4], B0TEST0002: [120050, 1200] }],
  ])('reads the right columns in %s', (name, expected) => {
    const rows = read(name);
    const det = detectKind(rows);
    if (!det.kind) throw new Error('not detected');
    const p = parseBr(rows, det.headerRow);
    const got = Object.fromEntries([...p.perAsin].map(([a, s]) => [a, [s.salesCents, s.units]]));
    expect(got).toEqual(expected);
  });
});

describe('parseApr', () => {
  it('sums per Advertised ASIN using 7 Day Total Sales, not advertised-SKU sales', () => {
    const rows = readTable(
      aprXlsx([
        { date: '2026-11-14', asin: 'B0TEST0001', impressions: 100, clicks: 3, spend: 1.11, totalSales: 20, advSkuSales: 5 },
        { date: '2026-11-16', asin: 'B0TEST0001', impressions: 50, clicks: 0, spend: 0, totalSales: 0 },
        { date: '2026-11-16', asin: 'B0TEST0002', impressions: 7, clicks: 1, spend: 0.29, totalSales: 10.5, advSkuSales: 10.5 },
        { date: '2026-11-20', asin: 'b0test0002', impressions: 3, clicks: 1, spend: 0.3, totalSales: 0 },
      ]),
      'x.xlsx',
    );
    const p = parseApr(rows, 0);
    expect(p.dateSource).toBe('row');
    expect(p.dates).toEqual(['2026-11-14', '2026-11-16', '2026-11-20']);
    expect(p.rowCount).toBe(4);
    expect(p.perAsin.get('B0TEST0001')).toEqual({ spendCents: 111, adSalesCents: 2000, clicks: 3, impressions: 150, rows: 2 });
    expect(p.perAsin.get('B0TEST0002')).toEqual({ spendCents: 59, adSalesCents: 1050, clicks: 2, impressions: 10, rows: 2 });
  });

  it('reads text dates and string numbers from a CSV APR', () => {
    const p = parseApr(read('apr_text_dates.csv'), 0);
    expect(p.dates).toEqual(['2026-11-14', '2026-11-15', '2026-11-16']);
    expect(p.perAsin.get('B0TEST0001')).toEqual({ spendCents: 730, adSalesCents: 2000, clicks: 15, impressions: 1500, rows: 2 });
  });

  it('falls back to Start Date / End Date', () => {
    const rows = [
      ['Start Date', 'End Date', 'Advertised ASIN', 'Spend', '7 Day Total Sales', 'Clicks', 'Impressions'],
      ['Nov 14, 2026', 'Nov 27, 2026', 'B0TEST0001', '$1.00', '$2.00', '1', '10'],
    ];
    const p = parseApr(rows, 0);
    expect(p.dateSource).toBe('range');
    expect(p.dates).toEqual(['2026-11-14', '2026-11-27']);
  });

  it('skips footer rows without an ASIN', () => {
    const rows = [
      ['Date', 'Advertised ASIN', 'Spend', '7 Day Total Sales'],
      ['2026-11-14', 'B0TEST0001', 1, 2],
      [],
      ['', 'Total', 1, 2],
    ];
    const p = parseApr(rows, 0);
    expect(p.rowCount).toBe(1);
    expect(p.skippedRows).toBe(1);
    expect(p.missingColumns).toEqual(['Clicks', 'Impressions']);
  });
});
