/**
 * Periods and Imports API contract (request/response shapes). Server: src/worker/routes/periods.ts and
 * src/worker/routes/imports.ts (the endpoint list and rules are documented at the top of imports.ts).
 *
 * The browser parses APR (.xlsx) and BR (.csv) files and sends only aggregated totals per ASIN.
 * Money is integer cents, dates `YYYY-MM-DD`, timestamps ISO strings.
 */
import type { Period, UserRef } from './api-types';

export type ImportType = 'apr' | 'br' | 'no_ads';

/** Server-enforced limits (the browser should check them first). */
export const IMPORT_LIMITS = {
  /** Files in one save request. */
  maxFilesPerSave: 10,
  /** ASIN totals in one file (one row per ASIN, no duplicates). */
  maxAsinsPerFile: 500,
  maxWarningsPerFile: 200,
  maxWarningLength: 1000,
  maxExcludedAsinsPerFile: 5000,
  maxFilenameLength: 255,
  maxReplaces: 50,
} as const;

// ---------------------------------------------------------------- periods

/** POST /api/periods */
export interface CreatePeriodRequest {
  startDate: string;
  endDate: string;
}

/** One item of GET /api/periods (newest first: start date desc, end date desc, id desc). */
export interface PeriodListItem extends Period {
  /** Stores (non-deleted accounts) whose row is complete: status 'done' or 'warning'. */
  storesDone: number;
  /** Non-deleted accounts. */
  storesTotal: number;
  /** Import records in the period (APR files, BR files and no-ads markers, any store). */
  importCount: number;
}

// ---------------------------------------------------------------- checklist

export interface ImportSummary {
  id: number;
  type: ImportType;
  /** null for a no-ads marker. */
  filename: string | null;
  uploadedBy: UserRef | null;
  uploadedAt: string;
  /** APR: min/max date found in the file. BR: as sent by the browser (optional). no_ads: null. */
  coveredStart: string | null;
  coveredEnd: string | null;
  /** Data rows in the file / rows that matched a listed ASIN. */
  rowCount: number;
  usedRowCount: number;
  warnings: string[];
  /** ASINs present in the file but not listed under the store (not saved). */
  excludedAsins: string[];
}

/**
 * Row status:
 *  - 'done'    APR side complete (at least one APR file, or the no-ads marker) AND a BR file, no warnings;
 *  - 'warning' complete as above, but some import of the row carries warnings;
 *  - 'partial' exactly one side complete;
 *  - 'missing' nothing uploaded.
 * "Done" for the header counts = 'done' or 'warning' (warnings are informational, they never block).
 */
export type ChecklistStatus = 'done' | 'warning' | 'partial' | 'missing';

export interface ChecklistRow {
  accountId: number;
  accountName: string;
  /** The store is no longer in the sheet: shown only when it has imports in the period; new uploads are refused (409 store_inactive). */
  inactive: boolean;
  /** Uppercased ASINs of the store's non-deleted listings, sorted. Only these may be saved. */
  listedAsins: string[];
  /** APR files, oldest first (their totals add together). */
  apr: ImportSummary[];
  br: ImportSummary | null;
  noAds: ImportSummary | null;
  status: ChecklistStatus;
}

/** GET /api/periods/:id/checklist — every active store plus inactive stores with imports in the period, sorted by name. */
export interface PeriodChecklist {
  period: Period;
  storesDone: number;
  storesTotal: number;
  rows: ChecklistRow[];
}

// ---------------------------------------------------------------- saving

/** APR totals for one ASIN (sums over the file's rows). All required, non-negative integers. */
export interface AprTotal {
  asin: string;
  spendCents: number;
  /** "7 Day Total Sales". */
  adSalesCents: number;
  clicks: number;
  impressions: number;
}

/** BR totals for one ASIN. All required, non-negative integers. */
export interface BrTotal {
  asin: string;
  /** "Ordered Product Sales". */
  salesCents: number;
  /** "Units Ordered". */
  units: number;
}

interface FileUploadBase {
  filename: string;
  rowCount: number;
  /** Must be <= rowCount. */
  usedRowCount: number;
  warnings: string[];
  excludedAsins: string[];
}

export interface AprFileUpload extends FileUploadBase {
  type: 'apr';
  /** Required; must lie within the period, start <= end. */
  coveredStart: string;
  coveredEnd: string;
  totals: AprTotal[];
}

export interface BrFileUpload extends FileUploadBase {
  type: 'br';
  /** Optional (both or neither); when sent they must lie within the period. */
  coveredStart?: string | null;
  coveredEnd?: string | null;
  totals: BrTotal[];
}

export type FileUpload = AprFileUpload | BrFileUpload;

/** POST /api/periods/:periodId/accounts/:accountId/imports */
export interface SaveImportsRequest {
  files: FileUpload[];
  /** Ids of existing imports the user confirmed may be replaced (from a previous 409's details). */
  replaces: number[];
}

/** POST /api/periods/:periodId/accounts/:accountId/no-ads */
export interface MarkNoAdsRequest {
  replaces: number[];
}

/** 201 response of both save endpoints. */
export interface SaveImportsResponse {
  row: ChecklistRow;
  createdImportIds: number[];
  replacedImportIds: number[];
}

/** Why an existing import would be replaced. */
export type ReplaceReason =
  /** A new APR's covered dates overlap an existing APR's. */
  | 'apr_overlap'
  /** A new BR replaces the existing BR. */
  | 'br_exists'
  /** A new APR replaces the no-ads marker, or a new no-ads marker replaces the existing one. */
  | 'no_ads_exists'
  /** A new no-ads marker replaces existing APR files. */
  | 'apr_exists';

/**
 * `details` of a 409 with `error.code === 'needs_confirmation'`: the save would replace these imports,
 * which were not listed in `replaces`. Nothing was written. Ask the user, then resend with their ids.
 */
export interface ReplaceConflictDetails {
  conflicts: Array<ImportSummary & { reason: ReplaceReason }>;
}

/** DELETE /api/imports/:id and DELETE /api/periods/:periodId/accounts/:accountId/imports */
export interface DeleteImportsResponse {
  deletedImportIds: number[];
  /** The store's checklist row after the delete (null if the account is deleted). */
  row: ChecklistRow | null;
}

/** DELETE /api/periods/:id */
export interface DeletePeriodResponse {
  deletedImportIds: number[];
}

// ---------------------------------------------------------------- totals (server helper loadPeriodTotals)

/**
 * Totals per account x ASIN for one period. APR columns are summed across the store's APR files;
 * BR columns come from its BR file. A column is null when no import of that kind has the ASIN.
 * A store marked "No ads" has no APR rows: its ad metrics count as 0 (see PeriodCoverage.noAds).
 */
export interface PeriodTotalsRow {
  accountId: number;
  asin: string;
  spendCents: number | null;
  adSalesCents: number | null;
  clicks: number | null;
  impressions: number | null;
  salesCents: number | null;
  units: number | null;
}

/** What a store has uploaded for the period (only stores with at least one import appear). */
export interface PeriodCoverage {
  accountId: number;
  aprImportCount: number;
  /** min coveredStart / max coveredEnd over the APR files (null without APR files). */
  aprCoveredStart: string | null;
  aprCoveredEnd: string | null;
  noAds: boolean;
  hasBr: boolean;
}

export interface PeriodTotals {
  rows: PeriodTotalsRow[];
  coverage: PeriodCoverage[];
}
