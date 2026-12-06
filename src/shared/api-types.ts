/**
 * Cross-workstream API contract (request/response shapes shared by Worker routes and the SPA).
 * Conventions:
 *  - Lists: `{ items: T[] }`. Single records: the object. Errors: `{ error: { code, message, details? } }`.
 *  - Money is integer cents (`*Cents`). Dates are `YYYY-MM-DD`. Timestamps are ISO strings.
 *  - Every create/update/delete writes audit rows in the same D1 batch.
 * Add a type here only when two workstreams need it; feature-private types stay in the feature.
 */

export type Role = 'sysad' | 'admin' | 'user';
export type FactSource = 'manual' | 'import' | 'api' | 'sheet';

/**
 * Legacy (stages 1-5) fixed campaign keys. Since stage 6 campaign types are data from the sheet (see
 * src/shared/sheet-sync/types.ts); these remain only to read version-1 report inputs frozen before that.
 */
export const LEGACY_CAMPAIGN_KEYS = ['allAuto', 'autoCl', 'catchAllAuto', 'br', 'ph', 'pat', 'skw'] as const;
export type LegacyCampaignKey = (typeof LEGACY_CAMPAIGN_KEYS)[number];
/** Legacy key -> the sheet's column header (the order above is the sheet's left-to-right order). */
export const LEGACY_CAMPAIGN_LABELS: Record<LegacyCampaignKey, string> = {
  allAuto: 'All Auto',
  autoCl: 'Auto CL',
  catchAllAuto: 'Catch All Auto',
  br: 'BR',
  ph: 'PH',
  pat: 'PAT',
  skw: 'SKW',
};

export interface UserRef {
  id: number;
  name: string | null;
  email: string;
}

/** GET /api/users/options — every user (any role, active or not) for pickers such as PPC VA. Any signed-in user. */
export interface UserOption extends UserRef {
  active: boolean;
}

/** GET /api/accounts (read-only since stage 6: stores come from the sheet sync). */
export interface Account {
  id: number;
  name: string;
  marketplace: string;
  /** Set when the store is no longer in the sheet (it keeps its imports and reports). */
  inactiveAt: string | null;
  /** Number of non-deleted listings (delete is blocked while > 0). */
  listingCount: number;
}

/** GET /api/brands (read-only since stage 6). */
export interface Brand {
  id: number;
  name: string;
  asinCount: number;
}

/** GET /api/asins (read-only since stage 6). */
export interface AsinRecord {
  id: number;
  asin: string;
  description: string;
  brandId: number;
  brandName: string;
  listingCount: number;
  /** Latest pricing from the sheet (Pricing Position). */
  latestBuyBox: BuyBoxObservation | null;
}

/** GET /api/asins/:id/buybox (history; read-only). Pricing per ASIN from the sheet. */
export interface BuyBoxObservation {
  id: number;
  asOf: string;
  ownerAccountId: number | null;
  /** Account name when ownerAccountId is set, else the competitor free text. */
  ownerName: string | null;
  priceCents: number | null;
  /** Our Price (per ASIN since stage 6). */
  ourPriceCents: number | null;
  sellers: number | null;
  remark: string | null;
  author: UserRef | null;
  source: FactSource;
  createdAt: string;
}

/** Campaign counts of a listing; `counts` is aligned with the current campaign types (sheet order). */
export interface CampaignCounts {
  active: number | null;
  counts: (number | null)[];
}

/** GET /api/listings -> { items: ListingRow[]; campaignTypes: string[] } (non-deleted, read-only, from the sheet sync). */
export interface ListingRow {
  id: number;
  accountId: number;
  accountName: string;
  accountInactive: boolean;
  asinId: number;
  asin: string;
  description: string;
  brandId: number;
  brandName: string;
  /** Each fact's latest entry; asOf = the date of the sync that wrote it. null = no entry. */
  status: { value: string | null; asOf: string } | null;
  ppcVa: { name: string | null; asOf: string } | null;
  campaigns: (CampaignCounts & { asOf: string }) | null;
  inventory: { quantity: number | null; asOf: string } | null;
  notes: string;
  notesUpdatedAt: string | null;
  createdAt: string;
  deletedAt: string | null;
}

/** Periods: GET/POST /api/periods { startDate, endDate }, DELETE /api/periods/:id */
export interface Period {
  id: number;
  startDate: string;
  endDate: string;
  createdAt: string;
}
