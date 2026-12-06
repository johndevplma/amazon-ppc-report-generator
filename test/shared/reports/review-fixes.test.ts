/** Mixed BR/APR coverage, entries dated after the period, the inputs digest and the import-warning dedup. */
import { describe, expect, it } from 'vitest';
import { METRIC_KEYS, metricCell } from '@shared/metrics';
import {
  accountTableCells,
  canonicalJson,
  computeReport,
  inputsDigest,
  otherImportWarnings,
  type ReportInputs,
  type ReportModel,
} from '@shared/reports';
import { cov, inputs, listing, totals } from './helpers';

/** One ASIN in 2 stores. A: APR + BR (sales $1,000, ad sales $400, spend $200). B: APR only (ad sales $700, spend $300). */
function mixedInputs(bBr: 'missing' | 'done'): ReportInputs {
  return inputs({
    type: 'v1_brand',
    listings: [
      listing({ accountId: 1, accountName: 'Store A', asin: 'B0A' }),
      listing({ accountId: 2, accountName: 'Store B', asin: 'B0A' }),
    ],
    totals: {
      current: [
        totals({ accountId: 1, asin: 'B0A', salesCents: 100000, units: 10, adSalesCents: 40000, spendCents: 20000, clicks: 100, impressions: 1000 }),
        totals({
          accountId: 2,
          asin: 'B0A',
          salesCents: bBr === 'done' ? 150000 : null,
          units: bBr === 'done' ? 15 : null,
          adSalesCents: 70000,
          spendCents: 30000,
          clicks: 100,
          impressions: 1000,
        }),
      ],
      previous: [],
    },
    coverage: { current: [cov(1, { accountName: 'Store A' }), cov(2, { accountName: 'Store B', br: bBr })], previous: [] },
    compare: null,
  });
}

const cards = (m: ReportModel['overall']) => Object.fromEntries(METRIC_KEYS.map((k) => [k, metricCell(k, m[k]).current]));

describe('mixed BR / APR coverage', () => {
  it('the review scenario: organic and TACoS are "-", same-source metrics sum what is present, warned once', () => {
    const m = computeReport(mixedInputs('missing'));
    expect(cards(m.overall)).toEqual({
      totalRevenue: '$1,000.00',
      units: '10',
      organicRevenue: '-',
      tacos: '-',
      acos: '45.45%',
      adSpend: '$500.00',
      adRevenue: '$1,100.00',
      roas: '2.20',
      cpc: '$2.50',
      impressions: '2,000',
    });
    // The ASIN's cards: same scope, same rule.
    expect(cards(m.asins[0]!.metrics)).toEqual(cards(m.overall));
    // The v1 account table: per-row values unchanged, the Total row's organic is "-".
    const cells = accountTableCells(m, m.asins[0]!.accounts);
    expect(cells.rows.map((r) => r.slice(-3))).toEqual([
      ['$1,000.00', '$600.00', '$400.00'],
      ['-', '-', '$700.00'],
    ]);
    expect(cells.total.slice(-3)).toEqual(['$1,000.00', '-', '$1,100.00']);

    const codes = m.warnings.map((w) => w.code);
    expect(codes).not.toContain('negative_organic');
    const mixed = m.warnings.filter((w) => w.code === 'mixed_coverage');
    expect(mixed).toHaveLength(1);
    expect(mixed[0]).toMatchObject({ severity: 'warning', side: 'current' });
    expect(mixed[0]!.message).toContain('Organic revenue and TACoS show "-" for the report period');
    expect(mixed[0]!.message).toContain('Store B (APR but no BR)');
    expect(mixed[0]!.message).not.toContain('Store A');
  });

  it('both files for every store: nothing changes', () => {
    const m = computeReport(mixedInputs('done'));
    expect(cards(m.overall)).toEqual({
      totalRevenue: '$2,500.00',
      units: '25',
      organicRevenue: '$1,400.00',
      tacos: '20.00%',
      acos: '45.45%',
      adSpend: '$500.00',
      adRevenue: '$1,100.00',
      roas: '2.20',
      cpc: '$2.50',
      impressions: '2,000',
    });
    expect(accountTableCells(m, m.asins[0]!.accounts).total.slice(-3)).toEqual(['$2,500.00', '$1,400.00', '$1,100.00']);
    expect(m.warnings.map((w) => w.code)).toEqual([]);
  });

  it('a store with neither file is not mixed (it adds nothing to either side)', () => {
    const i = mixedInputs('done');
    i.totals.current = i.totals.current.filter((t) => t.accountId === 1);
    i.coverage.current = [cov(1, { accountName: 'Store A' }), cov(2, { accountName: 'Store B', apr: 'missing', br: 'missing' })];
    const m = computeReport(i);
    expect(m.overall.organicRevenue.current).toBe(60000);
    expect(m.overall.tacos.current).toBeCloseTo(0.2, 10);
    expect(m.warnings.map((w) => w.code)).toEqual(['missing_file']);
  });

  it('the comparison side is judged on its own: previous organic "-", so the change is "-"', () => {
    const i = mixedInputs('done');
    i.compare = { id: 1, start: '2026-10-02', end: '2026-10-15' };
    i.totals.previous = mixedInputs('missing').totals.current;
    i.coverage.previous = mixedInputs('missing').coverage.current;
    const m = computeReport(i);
    expect(m.overall.organicRevenue).toEqual({ current: 140000, previous: null, change: null });
    expect(m.overall.tacos.previous).toBeNull();
    expect(m.overall.totalRevenue.previous).toBe(100000);
    const mixed = m.warnings.filter((w) => w.code === 'mixed_coverage');
    expect(mixed.map((w) => w.side)).toEqual(['previous']);
    expect(mixed[0]!.message).toContain('comparison period');
  });
});

describe('otherImportWarnings', () => {
  it('drops the texts the excluded-ASIN and wrong-store flags already show', () => {
    expect(
      otherImportWarnings({
        type: 'apr',
        filename: 'a.csv',
        excludedAsins: ['B0X'],
        wrongStore: false,
        warnings: ["1 ASIN in this file isn't listed under this store and was left out: B0X.", '2 rows without an ASIN were skipped.'],
      }),
    ).toEqual(['2 rows without an ASIN were skipped.']);
    expect(
      otherImportWarnings({
        type: 'br',
        filename: null,
        excludedAsins: [],
        wrongStore: true,
        warnings: ["Wrong store's file? 3 of 4 ASINs in this file aren't listed under this store."],
      }),
    ).toEqual([]);
  });
});

describe('inputsDigest', () => {
  it('ignores generatedAt and key order, and changes with any data change', async () => {
    const a = mixedInputs('done');
    const d = await inputsDigest(a);
    expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(await inputsDigest({ ...a, generatedAt: '2030-01-01T00:00:00.000Z' })).toBe(d);
    const reordered = JSON.parse(canonicalJson(a)) as ReportInputs; // keys sorted: a different insertion order
    expect(Object.keys(reordered)).not.toEqual(Object.keys(a));
    expect(await inputsDigest(reordered)).toBe(d);
    // A JSON round trip (what the browser receives) gives the same digest.
    expect(await inputsDigest(JSON.parse(JSON.stringify(a)) as ReportInputs)).toBe(d);
    const changed = structuredClone(a);
    changed.listings[0]!.inventory = 11;
    expect(await inputsDigest(changed)).not.toBe(d);
  });

  it('canonicalJson sorts keys recursively and drops undefined like JSON.stringify', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: undefined }], c: null } })).toBe('{"a":{"c":null,"d":[1,{"z":1}]},"b":1}');
  });
});
