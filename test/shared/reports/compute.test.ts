import { describe, expect, it } from 'vitest';
import { metricCell } from '@shared/metrics';
import { accountTableCells, asinTableCells, averagePriceCents, computeReport, type ReportWarning } from '@shared/reports';
import { campaigns, cov, inputs, listing, totals } from './helpers';

const codes = (ws: ReportWarning[]) => ws.map((w) => w.code);

describe('computeReport: overall and per ASIN', () => {
  const listings = [listing({ accountId: 1, asin: 'B0B' }), listing({ accountId: 1, asin: 'B0A' })];
  const model = computeReport(
    inputs({
      listings,
      totals: {
        current: [
          totals({ accountId: 1, asin: 'B0A', spendCents: 1000, adSalesCents: 10000, salesCents: 20000, clicks: 10, units: 4, impressions: 100 }),
          totals({ accountId: 1, asin: 'B0B', spendCents: 9000, adSalesCents: 1000, salesCents: 1000, clicks: 90, units: 1, impressions: 900 }),
        ],
        previous: [
          totals({ accountId: 1, asin: 'B0A', spendCents: 2000, adSalesCents: 10000, salesCents: 10000, clicks: 20, units: 2, impressions: 50 }),
        ],
      },
    }),
  );

  it('sorts ASINs and sums them before recomputing ratios', () => {
    expect(model.asins.map((a) => a.asin)).toEqual(['B0A', 'B0B']);
    expect(model.overall.adSpend.current).toBe(10000);
    expect(model.overall.acos.current).toBeCloseTo(10000 / 11000, 10);
    expect(model.overall.tacos.current).toBeCloseTo(10000 / 21000, 10);
    expect(model.overall.clicks.current).toBe(100);
    expect(model.asins[1]!.metrics.acos.current).toBeCloseTo(9);
  });

  it('fills rows absent from an imported file with 0 (so prev 0 -> "-")', () => {
    const b = model.asins[1]!.metrics;
    expect(b.totalRevenue.previous).toBe(0);
    expect(metricCell('totalRevenue', b.totalRevenue)).toMatchObject({ previous: '$0.00', change: { text: '-' } });
    expect(metricCell('acos', b.acos).previous).toBe('-');
  });

  it('computes change vs previous', () => {
    // Overall revenue 21000 vs 10000.
    expect(metricCell('totalRevenue', model.overall.totalRevenue).change).toEqual({ text: '↑ 110.00%', arrow: '↑', tone: 'good' });
    // Ad spend 10000 vs 2000: up is bad.
    expect(metricCell('adSpend', model.overall.adSpend).change.tone).toBe('bad');
  });

  it('negative organic is shown as is and warned (overall and per ASIN)', () => {
    expect(metricCell('organicRevenue', model.asins[1]!.metrics.organicRevenue).current).toBe('$0.00');
    const m = computeReport(
      inputs({
        listings: [listing({ accountId: 1, asin: 'B0A' })],
        totals: { current: [totals({ accountId: 1, asin: 'B0A', salesCents: 1000, adSalesCents: 3699 })], previous: [] },
      }),
    );
    expect(metricCell('organicRevenue', m.overall.organicRevenue).current).toBe('-$26.99');
    const neg = m.warnings.filter((w) => w.code === 'negative_organic');
    expect(neg).toHaveLength(2);
    expect(neg[0]!.message).toContain('-$26.99');
    expect(neg[1]!.asin).toBe('B0A');
  });
});

describe('computeReport: missing data', () => {
  it('missing files make values null, and are warned per store and period', () => {
    const m = computeReport(
      inputs({
        listings: [listing({ accountId: 1, asin: 'B0A' }), listing({ accountId: 2, asin: 'B0A' })],
        totals: { current: [totals({ accountId: 2, asin: 'B0A', salesCents: 500 })], previous: [] },
        coverage: {
          current: [cov(1, { apr: 'missing', br: 'missing' }), cov(2, { apr: 'no_ads' })],
          previous: [cov(1, { apr: 'missing', br: 'missing' }), cov(2, { apr: 'missing', br: 'missing' })],
        },
      }),
    );
    expect(m.overall.totalRevenue.current).toBe(500);
    expect(m.overall.adSpend.current).toBe(0); // no_ads at store 2, unknown at store 1
    expect(m.overall.totalRevenue.previous).toBeNull();
    expect(metricCell('totalRevenue', m.overall.totalRevenue).change.text).toBe('-');
    const missing = m.warnings.filter((w) => w.code === 'missing_file');
    expect(missing.map((w) => [w.side, w.accountId])).toEqual([
      ['current', 1],
      ['previous', 1],
      ['previous', 2],
    ]);
    expect(missing[0]!.message).toBe('Store 1: APR and BR files missing for the report period (Oct 16, 2026 - Oct 29, 2026).');
  });

  it('compare None: previous null, no previous warnings', () => {
    const m = computeReport(
      inputs({
        listings: [listing({ accountId: 1, asin: 'B0A' })],
        compare: null,
        totals: { current: [totals({ accountId: 1, asin: 'B0A', salesCents: 500 })], previous: [totals({ accountId: 1, asin: 'B0A', salesCents: 1 })] },
        coverage: { current: [cov(1)], previous: [cov(1, { apr: 'missing' })] },
      }),
    );
    expect(m.compareLabel).toBeNull();
    expect(m.overall.totalRevenue.previous).toBeNull();
    expect(m.warnings.filter((w) => w.side === 'previous')).toEqual([]);
  });

  it('an account without a coverage entry counts as missing both files', () => {
    const m = computeReport(
      inputs({ listings: [listing({ accountId: 7, asin: 'B0A' })], coverage: { current: [], previous: [] } }),
    );
    expect(m.overall.totalRevenue.current).toBeNull();
    expect(codes(m.warnings).filter((c) => c === 'missing_file')).toHaveLength(2);
  });

  it('warns about excluded ASINs, wrong-store files and other import warnings (once each)', () => {
    const m = computeReport(
      inputs({
        listings: [listing({ accountId: 1, asin: 'B0A' })],
        totals: { current: [totals({ accountId: 9, asin: 'B0Z', salesCents: 5 })], previous: [] },
        coverage: {
          current: [
            cov(1, {
              files: [
                {
                  type: 'apr',
                  filename: 'apr.csv',
                  excludedAsins: ['B0X', 'B0Y'],
                  wrongStore: true,
                  warnings: [
                    "2 ASINs in this file aren't listed under this store and were left out: B0X, B0Y.",
                    "Wrong store's file? 2 of 3 ASINs in this file aren't listed under this store.",
                    'Dates outside the period',
                  ],
                },
              ],
            }),
          ],
          previous: [cov(1)],
        },
      }),
    );
    expect(codes(m.warnings).filter((c) => ['excluded_asins', 'wrong_store', 'import_warning'].includes(c))).toEqual([
      'wrong_store',
      'excluded_asins',
      'import_warning',
    ]);
    expect(m.warnings.find((w) => w.code === 'excluded_asins')!.message).toContain('B0X, B0Y');
    // The excluded-ASIN and wrong-store texts are already shown by their own warnings: only the other one is a note.
    expect(m.warnings.find((w) => w.code === 'import_warning')!.message).toContain('Dates outside the period');
    // Totals of a pair with no in-scope listing never reach the numbers (the server does not send them either).
    expect(m.overall.totalRevenue.current).toBe(0);
  });
});

describe('master data warnings', () => {
  it('flags only missing values (sheet data is treated as current)', () => {
    const m = computeReport(
      inputs({
        listings: [
          listing({ accountId: 1, asin: 'B0A', inventory: null, status: null }),
          listing({ accountId: 2, asin: 'B0A', campaigns: null }),
        ],
        buyBox: {},
      }),
    );
    expect(m.warnings.filter((w) => w.code === 'missing_master').map((w) => w.message)).toEqual([
      'B0A at Store 1: no status, inventory value in the sheet.',
      'B0A at Store 2: no campaigns value in the sheet.',
    ]);
    expect(m.warnings.find((w) => w.code === 'missing_buybox')!.message).toBe('B0A: no pricing (Buy Box) entry in the sheet yet.');
    expect(codes(m.warnings)).toEqual(['missing_master', 'missing_master', 'missing_buybox']);
  });

  it('no warnings for a clean report', () => {
    const m = computeReport(inputs({ listings: [listing({ accountId: 1, asin: 'B0A' })] }));
    expect(m.warnings).toEqual([]);
  });
});

describe('v2 ASIN table', () => {
  const model = computeReport(
    inputs({
      listings: [
        listing({ accountId: 1, accountName: 'Alpha', asin: 'B0A', inventory: 5, campaigns: campaigns(2, { allAuto: 1, br: 1 }) }),
        listing({ accountId: 2, accountName: 'Beta', asin: 'B0A', inventory: 7, campaigns: campaigns(3, { skw: 3 }) }),
        listing({ accountId: 3, accountName: 'Gamma', asin: 'B0A', inventory: null, campaigns: null }),
        listing({ accountId: 1, accountName: 'Alpha', asin: 'B0C', inventory: null, campaigns: null }),
      ],
      buyBox: { B0A: { ownerName: 'Competitor LLC', priceCents: 1899, sellers: 4, ourPriceCents: 2000 }, B0C: null },
      totals: {
        current: [
          totals({ accountId: 1, asin: 'B0A', salesCents: 10000, units: 5 }),
          totals({ accountId: 2, asin: 'B0A', salesCents: 2550, units: 1 }),
          totals({ accountId: 1, asin: 'B0C', salesCents: 100, units: 1 }),
        ],
        previous: [],
      },
    }),
  );

  it('an ASIN held by several accounts is one row with summed inventory and campaigns', () => {
    expect(model.asinTable.rows.map((r) => r.asin)).toEqual(['B0A', 'B0C']);
    const a = model.asinTable.rows[0]!;
    expect(a.inventory).toBe(12);
    expect(a.activeCampaigns).toBe(5);
    // Sheet order: All Auto, Auto CL, Catch All Auto, BR, PH, PAT, SKW.
    expect(model.campaignTypes).toEqual(['All Auto', 'Auto CL', 'Catch All Auto', 'BR', 'PH', 'PAT', 'SKW']);
    expect(a.campaigns).toEqual([1, 0, 0, 1, 0, 0, 3]);
    expect(a.units).toBe(6);
    expect(a.totalRevenueCents).toBe(12550);
    expect(a.sellers).toBe(4);
    expect(a.buyBoxOwner).toBe('Competitor LLC');
    // Our Price is the ASIN's pricing entry (per ASIN since stage 6).
    expect(a.ourPriceCents).toBe(2000);
    const c = model.asinTable.rows[1]!;
    expect([c.inventory, c.activeCampaigns, c.campaigns[3], c.ourPriceCents, c.sellers, c.buyBoxOwner]).toEqual([null, null, null, null, null, null]);
  });

  it('cells: campaign columns in sheet order, "-" for missing, TOTAL sums only the right columns', () => {
    const cells = asinTableCells(model);
    expect(cells.header).toEqual([
      'ASIN', 'Inventory', 'Active Campaigns', 'All Auto', 'Auto CL', 'Catch All Auto', 'BR', 'PH', 'PAT', 'SKW',
      'Units Sold', 'Total Revenue', 'No. of Sellers', 'Current Buy Box Owner', 'Buy Box Price', 'Our Price',
    ]);
    expect(cells.rows[0]).toEqual(['B0A', '12', '5', '1', '0', '0', '1', '0', '0', '3', '6', '$125.50', '4', 'Competitor LLC', '$18.99', '$20.00']);
    expect(cells.rows[1]).toEqual(['B0C', '-', '-', '-', '-', '-', '-', '-', '-', '-', '1', '$1.00', '-', '-', '-', '-']);
    expect(cells.total).toEqual(['TOTAL', '12', '5', '1', '0', '0', '1', '0', '0', '3', '7', '$126.50', '', '', '', '']);
  });

  it('the columns follow the campaign types of the inputs (any number, any names)', () => {
    const m = computeReport(
      inputs({
        campaignTypes: ['SP Auto', 'SB Video'],
        listings: [listing({ accountId: 1, asin: 'B0A', campaigns: { active: 2, counts: [2, null] } })],
      }),
    );
    expect(m.campaignTypes).toEqual(['SP Auto', 'SB Video']);
    const cells = asinTableCells(m);
    expect(cells.header.slice(3, 5)).toEqual(['SP Auto', 'SB Video']);
    expect(cells.rows[0]!.slice(0, 5)).toEqual(['B0A', '10', '2', '2', '-']);
    expect(cells.header).toHaveLength(11);
    expect(accountTableCells(m, m.asins[0]!.accounts).header).toEqual([
      'Client Account', 'Inventory', 'Active Campaigns', 'SP Auto', 'SB Video', 'Total Revenue', 'Organic Revenue', 'Ad Revenue',
    ]);
  });

  it('averagePriceCents (v1 inputs reader) ignores missing and rounds to cents', () => {
    expect(averagePriceCents([1999, 2000, 2000])).toBe(2000);
    expect(averagePriceCents([1999, null, 2000])).toBe(2000); // 1999.5 -> 2000
    expect(averagePriceCents([1000, 1001, 1001])).toBe(1001); // 1000.67
    expect(averagePriceCents([1000, 1000, 1001])).toBe(1000); // 1000.33
    expect(averagePriceCents([null, undefined])).toBeNull();
  });
});

describe('v1 account table', () => {
  it('one row per account holding the ASIN plus a totals row', () => {
    const m = computeReport(
      inputs({
        type: 'v1_brand',
        listings: [
          listing({ accountId: 2, accountName: 'Beta', asin: 'B0A', inventory: 3, campaigns: campaigns(2, { pat: 2, skw: 1 }) }),
          listing({ accountId: 1, accountName: 'Alpha', asin: 'B0A', inventory: null, campaigns: campaigns(1, { allAuto: 1 }) }),
        ],
        totals: {
          current: [
            totals({ accountId: 1, asin: 'B0A', salesCents: 10000, adSalesCents: 4000 }),
            totals({ accountId: 2, asin: 'B0A', salesCents: 1000, adSalesCents: 3699 }),
          ],
          previous: [],
        },
      }),
    );
    const t = m.asins[0]!.accounts;
    expect(t.rows.map((r) => r.accountName)).toEqual(['Alpha', 'Beta']);
    expect(t.total.inventory).toBe(3);
    expect(t.total.organicRevenueCents).toBe(6000 - 2699);
    const cells = accountTableCells(m, t);
    expect(cells.header).toEqual([
      'Client Account', 'Inventory', 'Active Campaigns', 'All Auto', 'Auto CL', 'Catch All Auto', 'BR', 'PH', 'PAT', 'SKW',
      'Total Revenue', 'Organic Revenue', 'Ad Revenue',
    ]);
    expect(cells.rows).toEqual([
      ['Alpha', '-', '1', '1', '0', '0', '0', '0', '0', '0', '$100.00', '$60.00', '$40.00'],
      ['Beta', '3', '2', '0', '0', '0', '0', '0', '2', '1', '$10.00', '-$26.99', '$36.99'],
    ]);
    expect(cells.total).toEqual(['Total', '3', '3', '1', '0', '0', '0', '0', '2', '1', '$110.00', '$33.01', '$76.99']);
  });
});

describe('v1 account table: store with a BR but no APR', () => {
  it('the Total organic matches the ASIN organic card: both "-" (mixed coverage)', () => {
    const m = computeReport(
      inputs({
        type: 'v1_brand',
        listings: [listing({ accountId: 1, accountName: 'Alpha', asin: 'B0A' }), listing({ accountId: 2, accountName: 'Beta', asin: 'B0A' })],
        totals: {
          current: [
            totals({ accountId: 1, asin: 'B0A', salesCents: 10000, adSalesCents: 4000 }),
            totals({ accountId: 2, asin: 'B0A', salesCents: 500, spendCents: null, adSalesCents: null, clicks: null, impressions: null }),
          ],
          previous: [],
        },
        coverage: { current: [cov(1), cov(2, { apr: 'missing' })], previous: [cov(1), cov(2)] },
      }),
    );
    const a = m.asins[0]!;
    const beta = a.accounts.rows.find((r) => r.accountName === 'Beta')!;
    expect(beta.organicRevenueCents).toBeNull();
    expect(a.accounts.total.organicRevenueCents).toBe(a.metrics.organicRevenue.current);
    expect(a.accounts.total.organicRevenueCents).toBeNull();
    // Per-row values stay: Alpha has both files.
    expect(a.accounts.rows.find((r) => r.accountName === 'Alpha')!.organicRevenueCents).toBe(6000);
    expect(a.accounts.total.totalRevenueCents).toBe(10500);
    expect(m.warnings.find((w) => w.code === 'mixed_coverage')!.message).toContain('Beta (BR but no APR)');
  });
});

describe('model strings never contain forbidden values', () => {
  it('has no em dash, NaN, Infinity or #VALUE! anywhere', () => {
    const m = computeReport(
      inputs({
        listings: [listing({ accountId: 1, asin: 'B0A', inventory: null, campaigns: null })],
        buyBox: {},
        totals: { current: [totals({ accountId: 1, asin: 'B0A' })], previous: [totals({ accountId: 1, asin: 'B0A' })] },
      }),
    );
    const strings = [
      ...Object.entries(m.overall).flatMap(([k, v]) => {
        const c = metricCell(k as never, v);
        return [c.current, c.previous, c.change.text];
      }),
      ...asinTableCells(m).rows.flat(),
      ...asinTableCells(m).total,
      ...accountTableCells(m, m.asins[0]!.accounts).rows.flat(),
      ...m.warnings.map((w) => w.message),
    ];
    for (const s of strings) expect(s).not.toMatch(/—|NaN|Infinity|#VALUE!|undefined|null/);
  });
});
