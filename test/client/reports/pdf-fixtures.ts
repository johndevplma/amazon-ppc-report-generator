/** Synthetic report inputs and content for the PDF tests (no real client data). */
import type { ReportCampaigns, ReportInputs, ReportListing, ReportTotalsRow, RichText, V2Content } from '@shared/reports';
import { defaultComparisonNote } from '@shared/reports';

export const PERIOD = { id: 2, start: '2026-10-16', end: '2026-10-29' };
export const COMPARE = { id: 1, start: '2026-10-02', end: '2026-10-15' };

/** The sheet's campaign types, left to right (as synced). */
export const CAMPAIGN_TYPES = ['All Auto', 'Auto CL', 'Catch All Auto', 'BR', 'PH', 'PAT', 'SKW'];
const KEY: Record<string, string> = { allAuto: 'All Auto', autoCl: 'Auto CL', catchAllAuto: 'Catch All Auto', br: 'BR', ph: 'PH', pat: 'PAT', skw: 'SKW' };

const camp = (active: number, over: Record<string, number> = {}): ReportCampaigns => ({
  active,
  counts: CAMPAIGN_TYPES.map((t) => {
    const k = Object.keys(KEY).find((key) => KEY[key] === t)!;
    return over[k] ?? 0;
  }),
});

/**
 * Re-shape inputs to `types` campaign types (synthetic "Type N" names past the 7 real ones): counts are padded with
 * small numbers, so the PDF tables can be checked at 7, 10 or more types.
 */
export function withCampaignTypes(inputs: ReportInputs, types: string[]): ReportInputs {
  return {
    ...inputs,
    campaignTypes: types,
    listings: inputs.listings.map((l, i) =>
      l.campaigns ? { ...l, campaigns: { active: l.campaigns.active, counts: types.map((_, j) => l.campaigns!.counts[j] ?? (i + j) % 3) } } : l,
    ),
  };
}

let id = 100;
function listing(over: Partial<ReportListing> & Pick<ReportListing, 'accountId' | 'asin'>): ReportListing {
  return {
    listingId: id++,
    accountName: over.accountId === 1 ? 'Northwind Goods' : 'Harbor Lane Supply',
    description: `Sample product ${over.asin}`,
    brandName: 'Acme Outdoor',
    status: 'Active',
    inventory: 40,
    campaigns: camp(5, { allAuto: 2, br: 1, pat: 1, skw: 1 }),
    ...over,
  };
}

const t = (over: Partial<ReportTotalsRow> & Pick<ReportTotalsRow, 'accountId' | 'asin'>): ReportTotalsRow => ({
  spendCents: 0,
  adSalesCents: 0,
  clicks: 0,
  impressions: 0,
  salesCents: 0,
  units: 0,
  ...over,
});

/**
 * 2 accounts, 6 ASINs: B0SHARED01 held by both accounts, B0NEGORG03 with negative organic revenue,
 * B0NOADS004 with no ads, B0NOMASTR5 with missing master values, a long Buy Box owner name and a
 * long description.
 */
export function sampleInputs(over: Partial<ReportInputs> = {}): ReportInputs {
  const listings: ReportListing[] = [
    listing({ accountId: 1, asin: 'B0SHARED01', inventory: 93, campaigns: camp(5, { allAuto: 2, br: 1, pat: 1, skw: 1 }) }),
    listing({ accountId: 2, asin: 'B0SHARED01', inventory: 12, campaigns: camp(3, { allAuto: 1, ph: 1, autoCl: 1 }) }),
    listing({
      accountId: 1,
      asin: 'B0LONGDSC2',
      description:
        'Extra-large insulated stainless steel camping tumbler with a spill-proof sliding lid, double-wall vacuum construction and a lifetime warranty, 40 oz, forest green',
      inventory: 106,
      campaigns: camp(7, { allAuto: 2, br: 2, pat: 1, skw: 1, catchAllAuto: 1 }),
    }),
    listing({ accountId: 1, asin: 'B0NEGORG03', inventory: 87 }),
    listing({ accountId: 2, asin: 'B0NOADS004', inventory: 0, campaigns: camp(0) }),
    listing({
      accountId: 2,
      asin: 'B0NOMASTR5',
      status: null,
      inventory: null,
      campaigns: null,
    }),
    listing({ accountId: 1, asin: 'B0LONGOWN6', inventory: 1250, campaigns: camp(6, { allAuto: 2, br: 1, ph: 1, skw: 2 }) }),
  ];
  return {
    version: 2,
    type: 'v2_brand',
    scope: { kind: 'brand', id: 1, name: 'Acme Outdoor' },
    period: PERIOD,
    compare: COMPARE,
    generatedAt: '2026-11-01T00:00:00.000Z',
    campaignTypes: [...CAMPAIGN_TYPES],
    listings,
    buyBox: {
      B0SHARED01: { ownerName: 'Northwind Goods', priceCents: 1895, sellers: 4, ourPriceCents: 1945 },
      B0LONGDSC2: { ownerName: 'Northwind Traders', priceCents: 1895, sellers: 3, ourPriceCents: 1895 },
      B0NEGORG03: { ownerName: 'Żółw Handel Łódź', priceCents: 1995, sellers: 4, ourPriceCents: 1895 },
      B0NOADS004: { ownerName: 'Harbor Lane Supply', priceCents: 1995, sellers: 2, ourPriceCents: 1995 },
      // B0NOMASTR5: never observed.
      B0LONGOWN6: {
        ownerName: 'Superlongcompanynamewithoutspaces Wholesale International Trading Company LLC',
        priceCents: 124999,
        sellers: 11,
        ourPriceCents: 124999,
      },
    },
    totals: {
      current: [
        t({ accountId: 1, asin: 'B0SHARED01', spendCents: 5320, adSalesCents: 3990, clicks: 61, impressions: 18077, salesCents: 7980, units: 4 }),
        t({ accountId: 2, asin: 'B0SHARED01', spendCents: 1210, adSalesCents: 1995, clicks: 14, impressions: 4210, salesCents: 3990, units: 2 }),
        t({ accountId: 1, asin: 'B0LONGDSC2', spendCents: 9020, adSalesCents: 5985, clicks: 98, impressions: 29000, salesCents: 1234567, units: 612 }),
        t({ accountId: 1, asin: 'B0NEGORG03', spendCents: 1500, adSalesCents: 3699, clicks: 20, impressions: 6627, salesCents: 1000, units: 1 }),
        t({ accountId: 2, asin: 'B0NOADS004', salesCents: 1995, units: 1 }),
        t({ accountId: 1, asin: 'B0LONGOWN6', spendCents: 2100, adSalesCents: 0, clicks: 25, impressions: 3000, salesCents: 0, units: 0 }),
      ],
      previous: [
        t({ accountId: 1, asin: 'B0SHARED01', spendCents: 4100, adSalesCents: 5985, clicks: 55, impressions: 12000, salesCents: 11970, units: 6 }),
        t({ accountId: 1, asin: 'B0LONGDSC2', spendCents: 7827, adSalesCents: 7980, clicks: 112, impressions: 20359, salesCents: 980000, units: 501 }),
        t({ accountId: 1, asin: 'B0NEGORG03', spendCents: 1000, adSalesCents: 1995, clicks: 12, impressions: 4000, salesCents: 1995, units: 1 }),
        t({ accountId: 2, asin: 'B0NOADS004', salesCents: 3990, units: 2 }),
      ],
    },
    coverage: {
      current: [
        { accountId: 1, accountName: 'Northwind Goods', apr: 'done', br: 'done', files: [] },
        { accountId: 2, accountName: 'Harbor Lane Supply', apr: 'done', br: 'done', files: [] },
      ],
      previous: [
        { accountId: 1, accountName: 'Northwind Goods', apr: 'done', br: 'done', files: [] },
        { accountId: 2, accountName: 'Harbor Lane Supply', apr: 'done', br: 'done', files: [] },
      ],
    },
    ...over,
  };
}

const p = (...runs: Array<string | [string]>): RichText[number] => ({
  type: 'p',
  runs: runs.map((r) => (typeof r === 'string' ? { text: r } : { text: r[0], bold: true })),
});
const b = (...runs: Array<string | [string]>): RichText[number] => ({ ...p(...runs), type: 'bullet' });

export function sampleContent(compare = COMPARE as { start: string; end: string } | null): V2Content {
  return {
    kind: 'v2',
    overallSummary: [
      p(['Acme Outdoor generated $12,495.32'], ' in total revenue from ', ['620 units.'], ' Organic revenue contributed most of the total, while ad revenue held steady across the two stores.'),
      p(['Campaign visibility expanded'], ', with impressions rising and clicks increasing. The next opportunity is to ', ['convert this broader reach more efficiently'], ' through search-term, bid and campaign-structure refinements.'),
    ],
    comparisonNote: compare ? defaultComparisonNote(compare) : '',
    performanceReview: [
      p(['Sales Performance']),
      b(['Total Revenue'], ' increased from the previous period, led by the tumbler line.'),
      b(['Units Sold'], ' grew as the larger listing kept its Buy Box.'),
      p(['Advertising Performance']),
      b(['Ad Spend'], ' rose as campaign reach expanded across both stores.'),
      b(['Ad Revenue'], ' softened slightly; conversion on new keywords is still ramping up.'),
      p(['Advertising Efficiency']),
      b(['ACoS'], ' moved above target and needs bid refinement on broad campaigns.'),
      b(['ROAS'], ' declined, showing room to improve revenue per dollar spent. [bullet points]'),
      b('[bullet points]'),
    ],
    areasToAddress: [
      b(['Concentrate spend around demonstrated revenue drivers.'], ' Prioritize campaigns supporting the revenue-producing ASINs while keeping controlled tests for products that have not yet generated revenue.'),
      b(['Strengthen engagement as visibility grows.'], ' Review keyword relevance, match types and placements on high-impression campaigns to support a stronger CTR.'),
      b(['Align bids and budgets with the efficiency targets.'], ' Apply measured changes and allow attribution time before making additional adjustments.'),
    ],
    keyHighlights: [
      b(['B0LONGDSC2'], ' led the brand with ', ['612 units'], ' and most of the revenue.'),
      b(['Campaign Coverage:'], ' every active ASIN has at least one running campaign except the newest listing.'),
      b('One ASIN shows negative organic revenue because ad-attributed sales exceeded ordered sales in the window.'),
    ],
    additionalNotes: [
      { id: 'n1', heading: 'Inventory', body: [b('Inventory is healthy on the top sellers; one listing is out of stock.'), b('Reorder the shared ASIN at the second store before the next period.')] },
      { id: 'n2', heading: 'Pricing', body: [] },
      { id: 'n3', heading: '[additional notes]', body: [b('[bullet points]')] },
    ],
    overallAssessment: [
      p('Acme Outdoor achieved ', ['broader visibility'], ' during the period, creating a larger pool of traffic to optimize. Revenue and units improved on the previous period, while efficiency slipped as spend expanded.'),
      p('The next step is to ', ['concentrate spend around proven search terms'], ' and revenue-producing ASINs, reduce overlap and make gradual bid adjustments that move ACoS and TACoS toward their targets.'),
    ],
    // Deliberately empty: the heading must not print.
    immediateFocus: [],
  };
}
