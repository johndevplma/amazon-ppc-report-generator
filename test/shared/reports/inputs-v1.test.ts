/** Version-1 ReportInputs (frozen before stage 6) are read as version 2. */
import { describe, expect, it } from 'vitest';
import { computeReport, readReportInputs, upgradeInputsV1, type ReportInputsV1 } from '@shared/reports';
import { COMPARE, PERIOD, cov } from './helpers';

const legacyCampaigns = (active: number, over: Partial<Record<string, number>> = {}) => ({
  active,
  allAuto: 0,
  autoCl: 0,
  catchAllAuto: 0,
  br: 0,
  ph: 0,
  pat: 0,
  skw: 0,
  ...over,
});

function v1Listing(id: number, accountId: number, asin: string, priceCents: number | null) {
  return {
    listingId: id,
    accountId,
    accountName: `Store ${accountId}`,
    asin,
    description: `Desc ${asin}`,
    brandName: 'Acme',
    status: 'Active',
    statusAsOf: '2026-10-01',
    inventory: 5,
    inventoryAsOf: '2026-10-01',
    campaigns: legacyCampaigns(4, { allAuto: 1, br: 2, skw: 1 }),
    campaignsAsOf: '2026-10-01',
    priceCents,
    priceAsOf: priceCents === null ? null : '2026-10-01',
  };
}

const v1: ReportInputsV1 = {
  version: 1,
  type: 'v2_brand',
  scope: { kind: 'brand', id: 1, name: 'Acme' },
  period: PERIOD,
  compare: COMPARE,
  generatedAt: '2026-11-01T00:00:00.000Z',
  listings: [v1Listing(1, 1, 'B0A', 1999), v1Listing(2, 2, 'B0A', 2000), v1Listing(3, 1, 'B0B', null), v1Listing(4, 1, 'B0C', 1500)],
  buyBox: {
    B0A: { ownerName: 'X', priceCents: 1899, sellers: 3, asOf: '2026-09-01' },
    B0B: { ownerName: null, priceCents: null, sellers: 1, asOf: '2026-09-01' },
  },
  totals: { current: [], previous: [] },
  coverage: { current: [cov(1), cov(2)], previous: [cov(1), cov(2)] },
};

describe('readReportInputs', () => {
  it('converts v1: legacy campaign types in sheet order, counts aligned, Our Price = average listing price', () => {
    const v2 = readReportInputs(v1);
    expect(v2.version).toBe(2);
    expect(v2.campaignTypes).toEqual(['All Auto', 'Auto CL', 'Catch All Auto', 'BR', 'PH', 'PAT', 'SKW']);
    expect(v2.listings[0]).toEqual({
      listingId: 1,
      accountId: 1,
      accountName: 'Store 1',
      asin: 'B0A',
      description: 'Desc B0A',
      brandName: 'Acme',
      status: 'Active',
      inventory: 5,
      campaigns: { active: 4, counts: [1, 0, 0, 2, 0, 0, 1] },
    });
    // (1999 + 2000) / 2 = 1999.5 -> 2000
    expect(v2.buyBox.B0A).toEqual({ ownerName: 'X', priceCents: 1899, sellers: 3, ourPriceCents: 2000 });
    expect(v2.buyBox.B0B).toEqual({ ownerName: null, priceCents: null, sellers: 1, ourPriceCents: null });
    // No Buy Box observation but a listing price: Our Price is kept.
    expect(v2.buyBox.B0C).toEqual({ ownerName: null, priceCents: null, sellers: null, ourPriceCents: 1500 });
  });

  it('passes v2 through and computes a model with the legacy columns', () => {
    const v2 = upgradeInputsV1(v1);
    expect(readReportInputs(v2)).toBe(v2);
    const m = computeReport(v2);
    expect(m.campaignTypes).toHaveLength(7);
    expect(m.asinTable.rows[0]!.campaigns).toEqual([2, 0, 0, 4, 0, 0, 2]);
    expect(m.asinTable.rows[0]!.ourPriceCents).toBe(2000);
    expect(m.warnings.map((w) => w.code)).toEqual([]);
  });
});
