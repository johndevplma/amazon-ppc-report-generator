/**
 * ReportInputs: everything a report's numbers are computed from.
 *
 * The Worker builds it with cheap reads (no math beyond SQL SUMs). At finalize it is frozen verbatim
 * into `reports.frozen_inputs`, so this shape is persisted: keep it JSON-serializable and stable.
 * Additive changes are fine; a breaking change needs a new version plus a reader for the older ones
 * (`readReportInputs`). The browser (and the PDF) compute every displayed number from it with `computeReport`.
 *
 * Version 2 (stage 6, master data from the sheet sync): `campaignTypes` (sheet order) and campaign counts aligned with
 * it, Our Price per ASIN in `buyBox`, free-text status, no as-of dates (sheet data is treated as current).
 *
 * Conventions: money is integer cents, dates are `YYYY-MM-DD`, `generatedAt` is an ISO timestamp,
 * ASINs are uppercase. null always means "no value / no entry yet", never zero.
 */
import { LEGACY_CAMPAIGN_KEYS, LEGACY_CAMPAIGN_LABELS, type LegacyCampaignKey } from '../api-types';

export const REPORT_INPUTS_VERSION = 2 as const;

export const REPORT_TYPES = ['v1_brand', 'v2_brand', 'v2_store'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export interface ReportScope {
  /** brand for v1_brand / v2_brand, store (account) for v2_store. */
  kind: 'brand' | 'store';
  /** brands.id or accounts.id. */
  id: number;
  name: string;
}

export interface ReportPeriodRef {
  /** periods.id; null when the period row was deleted (dates are denormalized). */
  id: number | null;
  start: string;
  end: string;
}

/** Campaign counts of a listing; `counts` is aligned with `ReportInputs.campaignTypes`. */
export interface ReportCampaigns {
  /** "No. of active Campaigns". */
  active: number | null;
  counts: (number | null)[];
}

/**
 * One in-scope listing with its LATEST master values (max as_of, then max id).
 * Scope: brand = every non-deleted listing of every ASIN of the brand (any status, any account);
 * store = every non-deleted listing of that account.
 */
export interface ReportListing {
  listingId: number;
  accountId: number;
  accountName: string;
  asin: string;
  description: string;
  brandName: string;
  status: string | null;
  inventory: number | null;
  /** null = no campaign entry for this listing yet. */
  campaigns: ReportCampaigns | null;
}

/** Latest pricing of an ASIN from the sheet (null / absent = none yet). */
export interface ReportBuyBox {
  ownerName: string | null;
  priceCents: number | null;
  sellers: number | null;
  ourPriceCents: number | null;
}

/**
 * Totals for one account x ASIN, already summed across that period's imports.
 * APR columns (spend, adSales, clicks, impressions) and BR columns (sales, units) may be null when
 * that file type contributed nothing. An absent row means "no row in any file": `computeReport`
 * turns it into 0 when coverage says the file was imported (or no_ads), else null.
 */
export interface ReportTotalsRow {
  accountId: number;
  asin: string;
  spendCents: number | null;
  /** APR 7 Day Total Sales. */
  adSalesCents: number | null;
  clicks: number | null;
  impressions: number | null;
  /** BR Ordered Product Sales. */
  salesCents: number | null;
  /** BR Units Ordered. */
  units: number | null;
}

export interface CoverageFile {
  type: 'apr' | 'br';
  filename: string | null;
  /** ASINs present in the file but not listed under this account (they were dropped). */
  excludedAsins: string[];
  /** The file looks like it belongs to another store. */
  wrongStore: boolean;
  /** Import-time warnings, shown as-is. */
  warnings: string[];
}

/** Import status of one in-scope account for one period. */
export interface StoreCoverage {
  accountId: number;
  accountName: string;
  /** no_ads = the user marked "this store ran no ads in this period" (ad metrics are 0). */
  apr: 'done' | 'no_ads' | 'missing';
  br: 'done' | 'missing';
  files: CoverageFile[];
}

export interface ReportInputs {
  version: typeof REPORT_INPUTS_VERSION;
  type: ReportType;
  scope: ReportScope;
  period: ReportPeriodRef;
  /** null = comparison "None". */
  compare: ReportPeriodRef | null;
  generatedAt: string;
  /** Current campaign types in the sheet's order, captured when the inputs were built. */
  campaignTypes: string[];
  listings: ReportListing[];
  /** Keyed by ASIN; null or absent = no observation. */
  buyBox: Record<string, ReportBuyBox | null>;
  /** previous is [] when compare is null. */
  totals: { current: ReportTotalsRow[]; previous: ReportTotalsRow[] };
  /** One entry per in-scope account per period; previous is [] when compare is null. An account with no entry counts as all-missing. */
  coverage: { current: StoreCoverage[]; previous: StoreCoverage[] };
}

// ---------------------------------------------------------------- version 1 (frozen before stage 6)

/** Version-1 listing (stages 1-5): fixed campaign keys, a price per listing and as-of dates. */
export interface ReportListingV1 {
  listingId: number;
  accountId: number;
  accountName: string;
  asin: string;
  description: string;
  brandName: string;
  status: string | null;
  statusAsOf: string | null;
  inventory: number | null;
  inventoryAsOf: string | null;
  campaigns: ({ active: number } & Record<LegacyCampaignKey, number>) | null;
  campaignsAsOf: string | null;
  priceCents: number | null;
  priceAsOf: string | null;
}

export interface ReportInputsV1 extends Omit<ReportInputs, 'version' | 'campaignTypes' | 'listings' | 'buyBox'> {
  version: 1;
  listings: ReportListingV1[];
  buyBox: Record<string, { ownerName: string | null; priceCents: number | null; sellers: number | null; asOf: string } | null>;
}

/** The 7 legacy campaign types in the sheet's order (All Auto, Auto CL, Catch All Auto, BR, PH, PAT, SKW). */
export const LEGACY_CAMPAIGN_TYPES: string[] = LEGACY_CAMPAIGN_KEYS.map((k) => LEGACY_CAMPAIGN_LABELS[k]);

/** Unweighted average of the present prices, rounded to whole cents; null when none (the v1 Our Price rule). */
export function averagePriceCents(prices: Array<number | null | undefined>): number | null {
  const present = prices.filter((p): p is number => typeof p === 'number' && Number.isFinite(p));
  if (present.length === 0) return null;
  return Math.round(present.reduce((a, b) => a + b, 0) / present.length);
}

/** Convert version-1 inputs: legacy campaign types, Our Price per ASIN = the average of its listings' prices. */
export function upgradeInputsV1(v1: ReportInputsV1): ReportInputs {
  const prices = new Map<string, Array<number | null>>();
  for (const l of v1.listings) {
    const asin = l.asin.trim().toUpperCase();
    const list = prices.get(asin);
    if (list) list.push(l.priceCents);
    else prices.set(asin, [l.priceCents]);
  }
  const buyBox: Record<string, ReportBuyBox | null> = {};
  for (const [asin, bb] of Object.entries(v1.buyBox)) {
    buyBox[asin] = bb
      ? { ownerName: bb.ownerName, priceCents: bb.priceCents, sellers: bb.sellers, ourPriceCents: averagePriceCents(prices.get(asin) ?? []) }
      : null;
  }
  // An ASIN with listing prices but no Buy Box observation still had an Our Price in v1.
  for (const [asin, list] of prices) {
    if (buyBox[asin]) continue;
    const ours = averagePriceCents(list);
    if (ours !== null) buyBox[asin] = { ownerName: null, priceCents: null, sellers: null, ourPriceCents: ours };
  }
  return {
    version: REPORT_INPUTS_VERSION,
    type: v1.type,
    scope: v1.scope,
    period: v1.period,
    compare: v1.compare,
    generatedAt: v1.generatedAt,
    campaignTypes: [...LEGACY_CAMPAIGN_TYPES],
    listings: v1.listings.map((l) => ({
      listingId: l.listingId,
      accountId: l.accountId,
      accountName: l.accountName,
      asin: l.asin,
      description: l.description,
      brandName: l.brandName,
      status: l.status,
      inventory: l.inventory,
      campaigns: l.campaigns
        ? { active: l.campaigns.active, counts: LEGACY_CAMPAIGN_KEYS.map((k) => l.campaigns![k] ?? null) }
        : null,
    })),
    buyBox,
    totals: v1.totals,
    coverage: v1.coverage,
  };
}

/** Read stored inputs of any version (frozen finals) as the current version. */
export function readReportInputs(raw: ReportInputs | ReportInputsV1): ReportInputs {
  return raw.version === 1 ? upgradeInputsV1(raw) : raw;
}
