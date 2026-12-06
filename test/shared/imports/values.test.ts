import { describe, expect, it } from 'vitest';
import { excelSerialToIso, isEmptyNumberCell, normalizeHeader, parseCount, parseMoneyCents, toIsoDate } from '@shared/imports';

describe('parseMoneyCents', () => {
  it.each([
    ['$1,140.00', 114000],
    ['$92.75', 9275],
    ['$0.00', 0],
    ['(12.50)', -1250],
    ['($1,000.10)', -100010],
    ['-$3.00', -300],
    ['$-3.00', -300],
    ['\u00A0$1\u00A0234.56\u00A0', 123456],
    ['USD 7.10', 710],
    ['12', 1200],
    ['.5', 50],
  ])('%j -> %d', (input, cents) => {
    expect(parseMoneyCents(input)).toBe(cents);
  });

  it.each(['', ' ', '-', '--', 'N/A', 'abc', '1.2.3', null, undefined, true])('%j -> null', (input) => {
    expect(parseMoneyCents(input)).toBeNull();
  });

  it('numbers round to the nearest cent', () => {
    expect(parseMoneyCents(49.37)).toBe(4937);
    expect(parseMoneyCents(0.29)).toBe(29); // 0.29 * 100 = 28.999999999999996
    expect(parseMoneyCents(Number.NaN)).toBeNull();
  });

  it('summing cents has no float drift', () => {
    const values = [0.1, 0.2, 0.1, 0.2, 0.1, 0.2, 0.1, 0.2, 0.1, 0.2];
    const floatSum = values.reduce((a, b) => a + b, 0);
    expect(floatSum).not.toBe(1.5); // demonstrates the drift we avoid
    expect(values.reduce((a, v) => a + parseMoneyCents(v)!, 0)).toBe(150);
  });
});

describe('parseCount', () => {
  it.each([
    ['1,593', 1593],
    ['0', 0],
    [' 12 ', 12],
    [7, 7],
    ['\u00A01\u00A0000', 1000],
  ])('%j -> %d', (input, n) => {
    expect(parseCount(input)).toBe(n);
  });
  it.each(['', '-', null, 'x'])('%j -> null', (input) => {
    expect(parseCount(input)).toBeNull();
  });
});

describe('toIsoDate', () => {
  it('converts Excel serials in UTC (no timezone shift)', () => {
    expect(toIsoDate(46340)).toBe('2026-11-14');
    expect(toIsoDate(46353)).toBe('2026-11-27');
    expect(toIsoDate(46340.75)).toBe('2026-11-14');
    expect(excelSerialToIso(61)).toBe('1900-03-01');
    expect(toIsoDate('46340')).toBe('2026-11-14');
  });
  it.each([
    ['Nov 14, 2026', '2026-11-14'],
    ['November 14, 2026', '2026-11-14'],
    ['Sept 3, 2026', '2026-09-03'],
    ['14 Nov 2026', '2026-11-14'],
    ['2026-11-14', '2026-11-14'],
    ['2026-11-14T00:00:00Z', '2026-11-14'],
    ['2026/11/14', '2026-11-14'],
    ['11/14/2026', '2026-11-14'],
    ['1/2/2026', '2026-01-02'],
    ['11/14/26', '2026-11-14'],
    ['20261114', '2026-11-14'],
  ])('%j -> %s', (input, out) => {
    expect(toIsoDate(input)).toBe(out);
  });
  it('accepts Date objects', () => {
    expect(toIsoDate(new Date(Date.UTC(2026, 10, 14)))).toBe('2026-11-14');
  });
  it.each(['', 'Total', '2026-02-30', '13/01/2026', 'Foo 1, 2026', 12, null])('%j -> null', (input) => {
    expect(toIsoDate(input)).toBeNull();
  });
});

describe('normalizeHeader', () => {
  it('strips BOM, trims, collapses whitespace, lowercases', () => {
    expect(normalizeHeader('\uFEFF(Child)  ASIN ')).toBe('(child) asin');
    expect(normalizeHeader('7 Day Total Sales ')).toBe('7 day total sales');
    expect(normalizeHeader('Units\u00A0Ordered')).toBe('units ordered');
  });
});

describe('number cells that must not be guessed at', () => {
  it.each(['£12.00', '€12,50', 'CA$5.00', 'MX$5.00', '12,50', '1.140,00', '1,14', '12.00 EUR'])('money %j -> null', (input) => {
    expect(parseMoneyCents(input)).toBeNull();
  });

  it('European "1.140,00" is not misread as 114 cents', () => {
    expect(parseMoneyCents('1.140,00')).not.toBe(114);
    expect(parseMoneyCents('1.140,00')).toBeNull();
  });

  it('US thousands separators still work', () => {
    expect(parseMoneyCents('$1,140.00')).toBe(114000);
    expect(parseMoneyCents('$12,345,678.90')).toBe(1234567890);
    expect(parseCount('12,345')).toBe(12345);
  });

  it.each(['1.140', '2.5', '1,5'])('count %j (not a whole number in US format) -> null', (input) => {
    expect(parseCount(input)).toBeNull();
  });

  it('isEmptyNumberCell tells blank/placeholder cells (count as 0) from unreadable ones', () => {
    for (const v of [null, undefined, '', '  ', '-', '--', 'N/A', 'n/a', ' ']) expect(isEmptyNumberCell(v)).toBe(true);
    for (const v of ['£12.00', 'abc', '1.140,00', 0, true]) expect(isEmptyNumberCell(v)).toBe(false);
  });
});
