/**
 * Sheet sync contract (browser <-> Worker). Design: .progress/sheet-sync-design.md (stage 6).
 *
 * The Google Sheet (tabs "PL ASINs Monitoring" and "Pricing Position") is the source of truth for stores, brands,
 * ASINs, campaign listings and pricing. The browser turns the two tabs into `SheetGrids` (from Google via the Worker,
 * or from an uploaded .xlsx export), `parseSheet` validates them into a `SheetSnapshot`, and the Worker diffs the
 * snapshot against the database and applies it in one atomic batch.
 *
 * Conventions: money is integer cents, null = no value ('' / '-' in the sheet), row numbers are 1-based sheet rows.
 */

export const MONITORING_TAB = 'PL ASINs Monitoring' as const;
export const PRICING_TAB = 'Pricing Position' as const;
export type SheetTab = typeof MONITORING_TAB | typeof PRICING_TAB;

/** More campaign types than this only warns: the PDF tables are designed for up to 10. */
export const MAX_CAMPAIGN_TYPES_FOR_PDF = 10;

/** Display value of every cell, row 0 = the header row; '' for blank. Rows may be ragged. */
export interface SheetGrids {
  monitoring: string[][];
  pricing: string[][];
}

/** One blocking problem. `row` is null for header problems. */
export interface SheetIssue {
  tab: SheetTab;
  row: number | null;
  /** The column header, when the problem is about one column. */
  column: string | null;
  /** The cell's text as found (trimmed, may be ''). */
  value: string | null;
  /** Plain-language reason, e.g. 'Our Price must be a dollar amount like $18.99, or blank / "-".' */
  message: string;
}

export interface SheetListing {
  /** Sheet row on the PL ASINs Monitoring tab. */
  row: number;
  /** Store (account) name, trimmed with spaces collapsed. Identity is case-insensitive. */
  store: string;
  /** Uppercase, 10 characters. */
  asin: string;
  description: string;
  /** Brand name, trimmed with spaces collapsed. Identity is case-insensitive. */
  brand: string;
  status: string | null;
  ppcVa: string;
  activeCampaigns: number | null;
  /** Aligned with `SheetSnapshot.campaignTypes`. */
  campaignCounts: (number | null)[];
  inventory: number | null;
  notes: string;
}

export interface SheetPricing {
  /** Sheet row on the Pricing Position tab. */
  row: number;
  asin: string;
  sellers: number | null;
  buyBoxOwner: string | null;
  buyBoxPriceCents: number | null;
  ourPriceCents: number | null;
}

export interface SheetSnapshot {
  /** Campaign-type column headers between "No. of active Campaigns" and "Total Inventory", left to right. */
  campaignTypes: string[];
  listings: SheetListing[];
  pricing: SheetPricing[];
  /** Counts for the summary. */
  stats: { monitoringRows: number; skippedNoPpcVa: number; pricingRows: number };
}

export type ParseSheetResult =
  | { ok: true; snapshot: SheetSnapshot; warnings: string[] }
  | { ok: false; errors: SheetIssue[]; warnings: string[] };

export type SheetSyncSource = 'google' | 'upload';

/** Counts of what a sync creates / changes. */
export interface SheetSyncCounts {
  storesCreated: number;
  storesDeactivated: number;
  storesReactivated: number;
  brandsCreated: number;
  asinsCreated: number;
  asinsUpdated: number;
  listingsCreated: number;
  listingsRemoved: number;
  /** Listings with at least one changed fact (status, PPC VA, campaigns, inventory, notes). */
  listingsChanged: number;
  /** ASINs whose pricing (sellers, Buy Box owner/price, Our Price) changed. */
  pricingChanged: number;
  campaignTypesAdded: number;
  campaignTypesRemoved: number;
}

/**
 * A sync that removes at least this many campaign listings, or at least this share of the current ones, needs
 * confirmation (guards against e.g. a cleared PPC VA column silently removing listings).
 */
export const LISTING_REMOVAL_CONFIRM_COUNT = 10;
export const LISTING_REMOVAL_CONFIRM_SHARE = 0.1;

/** True when removing `removed` of `current` campaign listings needs the user's confirmation. */
export function listingRemovalNeedsConfirmation(removed: number, current: number): boolean {
  if (removed <= 0) return false;
  return removed >= LISTING_REMOVAL_CONFIRM_COUNT || removed >= current * LISTING_REMOVAL_CONFIRM_SHARE;
}

/** Changes that need the user's confirmation before the sync applies. */
export interface SheetSyncConfirmations {
  storesAdded: string[];
  storesRemoved: string[];
  campaignTypesAdded: string[];
  campaignTypesRemoved: string[];
  /** Filled only when the removal is large enough to need confirmation (see listingRemovalNeedsConfirmation). */
  listingsRemoved: Array<{ store: string; asin: string }>;
}

export interface SheetSyncRecord {
  id: number;
  at: string;
  by: { id: number; name: string | null; email: string } | null;
  source: SheetSyncSource;
  filename: string | null;
  counts: SheetSyncCounts;
}

/** GET /api/sheet-sync */
export interface SheetSyncStatus {
  /** The app can read the sheet from Google in this environment (Apps Script web app or service account). */
  googleConfigured: boolean;
  /** How Sync from Sheet reads the sheet: the Apps Script web app (preferred when set up), a service account, or null. */
  googleVia: SheetGoogleVia | null;
  /** The service account's email (to share the sheet with); only for the service-account path. */
  serviceAccountEmail: string | null;
  lastSync: SheetSyncRecord | null;
  recent: SheetSyncRecord[];
  /** Current campaign types in sheet order (from the last sync). */
  campaignTypes: string[];
}

export type SheetGoogleVia = 'apps_script' | 'service_account';

/** POST /api/sheet-sync/fetch */
export interface SheetFetchResult {
  grids: SheetGrids;
  fetchedAt: string;
}

/** POST /api/sheet-sync/preview and /apply request body. */
export interface SheetSyncRequest {
  snapshot: SheetSnapshot;
  source: SheetSyncSource;
  filename?: string | null;
}

/** POST /api/sheet-sync/preview */
export interface SheetSyncPreview {
  counts: SheetSyncCounts;
  confirmations: SheetSyncConfirmations;
  needsConfirmation: boolean;
  /** Echo in /apply; stale when another sync was applied in between. */
  token: string;
}

/** POST /api/sheet-sync/apply body = SheetSyncRequest & { token, confirmed } */
export interface SheetSyncApplyRequest extends SheetSyncRequest {
  token: string;
  confirmed: boolean;
}

/** POST /api/sheet-sync/apply */
export interface SheetSyncResult {
  sync: SheetSyncRecord;
}
