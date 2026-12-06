import { LEGACY_CAMPAIGN_KEYS, type LegacyCampaignKey } from '@shared/api-types';
import {
  LEGACY_CAMPAIGN_TYPES,
  type ReportCampaigns,
  type ReportInputs,
  type ReportListing,
  type ReportTotalsRow,
  type StoreCoverage,
} from '@shared/reports';

/** The 7 campaign types of the sheet, in its order: All Auto, Auto CL, Catch All Auto, BR, PH, PAT, SKW. */
export const TYPES = LEGACY_CAMPAIGN_TYPES;

export const PERIOD = { id: 2, start: '2026-10-16', end: '2026-10-29' };
export const COMPARE = { id: 1, start: '2026-10-02', end: '2026-10-15' };

/** Campaign counts aligned with TYPES; `over` by the legacy short keys (allAuto, br, ...). */
export function campaigns(active: number | null, over: Partial<Record<LegacyCampaignKey, number | null>> = {}): ReportCampaigns {
  return { active, counts: LEGACY_CAMPAIGN_KEYS.map((k) => (k in over ? over[k]! : 0)) };
}

let nextId = 1;
export function listing(over: Partial<ReportListing> & Pick<ReportListing, 'accountId' | 'asin'>): ReportListing {
  return {
    listingId: nextId++,
    accountName: `Store ${over.accountId}`,
    description: `Desc ${over.asin}`,
    brandName: 'Acme Home',
    status: 'Active',
    inventory: 10,
    campaigns: campaigns(1),
    ...over,
  };
}

export function totals(over: Partial<ReportTotalsRow> & Pick<ReportTotalsRow, 'accountId' | 'asin'>): ReportTotalsRow {
  return { spendCents: 0, adSalesCents: 0, clicks: 0, impressions: 0, salesCents: 0, units: 0, ...over };
}

export function cov(accountId: number, over: Partial<StoreCoverage> = {}): StoreCoverage {
  return { accountId, accountName: `Store ${accountId}`, apr: 'done', br: 'done', files: [], ...over };
}

export function inputs(over: Partial<ReportInputs> = {}): ReportInputs {
  const listings = over.listings ?? [];
  const accounts = [...new Set(listings.map((l) => l.accountId))];
  const asins = [...new Set(listings.map((l) => l.asin))];
  return {
    version: 2,
    type: 'v2_brand',
    scope: { kind: 'brand', id: 1, name: 'Acme Home' },
    period: PERIOD,
    compare: COMPARE,
    generatedAt: '2026-11-01T00:00:00.000Z',
    campaignTypes: [...TYPES],
    listings,
    buyBox: Object.fromEntries(asins.map((a) => [a, { ownerName: 'Us', priceCents: 1999, sellers: 2, ourPriceCents: 1999 }])),
    totals: { current: [], previous: [] },
    coverage: { current: accounts.map((a) => cov(a)), previous: accounts.map((a) => cov(a)) },
    ...over,
  };
}
