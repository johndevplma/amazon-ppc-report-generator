/**
 * Reports API contract (request / response types). Endpoints and rules: top of src/worker/routes/reports.ts.
 * Drafts: the client runs `computeReport(inputs)` (src/shared/reports) on live inputs. Finalize: the Worker runs the
 * same pure `computeReport` once on the frozen inputs and stores the model; finalized reports render from it.
 */
import type { UserRef } from './api-types';
import type { ReportContent, ReportInputs, ReportModel, ReportScope, ReportType } from './reports';

export type ReportStatus = 'draft' | 'final';
export const REPORT_STATUSES = ['draft', 'final'] as const satisfies readonly ReportStatus[];

/** Max size of a content save (raw request body and stored JSON), in bytes. Over it: 413 `too_large`. */
export const REPORT_CONTENT_MAX_BYTES = 256 * 1024;

/** Error codes specific to reports (409 unless noted). */
export const REPORT_ERROR = {
  /** The report is finalized: no edit, no second finalize. */
  locked: 'locked',
  /** Content save with an `expectedUpdatedAt` that no longer matches (another tab saved meanwhile). */
  stale: 'stale',
  /** Duplicate asked on a draft (only finalized reports can be duplicated). */
  notFinal: 'not_final',
  /** 413: content too large. */
  tooLarge: 'too_large',
  /** Finalize of a report whose period row was deleted. */
  periodDeleted: 'period_deleted',
  /** Finalize of a report whose comparison period row was deleted. */
  comparePeriodDeleted: 'compare_period_deleted',
  /** Finalize with an `inputsDigest` that no longer matches the live inputs (imports or master data changed). */
  inputsChanged: 'inputs_changed',
  /** Create when the sheet was never synced (master data comes from the sheet sync). */
  noSync: 'no_sync',
  /** Create a store report for a store no longer in the sheet (inactive). */
  storeInactive: 'store_inactive',
} as const;

/** One row of GET /api/reports. */
export interface ReportListItem {
  id: number;
  type: ReportType;
  /** Drafts show the live brand / store name; finalized reports the name frozen at finalize. */
  scope: ReportScope;
  /** null when the period was deleted (dates are kept). */
  periodId: number | null;
  periodStart: string;
  periodEnd: string;
  /** All three null when the comparison is "None"; compareStart/End are kept when the compare period is deleted. */
  comparePeriodId: number | null;
  compareStart: string | null;
  compareEnd: string | null;
  status: ReportStatus;
  createdBy: UserRef | null;
  createdAt: string;
  updatedAt: string;
  finalizedAt: string | null;
  finalizedBy: UserRef | null;
  /** Id of the finalized report this draft was duplicated from (that report may since be deleted). */
  duplicatedFrom: number | null;
}

export interface ReportDetail extends ReportListItem {
  /** The report's period row was deleted. For a draft: totals are empty and every store shows as missing. */
  periodDeleted: boolean;
  /** The comparison period row was deleted (false when compare is None). Draft previous values are then empty. */
  compareDeleted: boolean;
  /**
   * When the sheet sync recorded at creation was applied ("Master data from the sheet sync of <date time>");
   * null for reports created before stage 6. Drafts always read the current master data.
   */
  sheetSyncAt: string | null;
}

/** GET /api/reports query (all optional; numbers as decimal strings in the URL). */
export interface ReportListQuery {
  type?: ReportType;
  brandId?: number;
  accountId?: number;
  periodId?: number;
  status?: ReportStatus;
}

export interface ReportListResponse {
  items: ReportListItem[];
}

/** POST /api/reports. brandId for v1_brand / v2_brand, accountId for v2_store (exactly one). */
export interface CreateReportRequest {
  type: ReportType;
  brandId?: number;
  accountId?: number;
  periodId: number;
  /** null = comparison "None". Must differ from periodId. */
  comparePeriodId: number | null;
}

/** GET /api/reports/:id. inputs are live for drafts and frozen for finalized reports. */
export interface ReportResponse {
  report: ReportDetail;
  content: ReportContent;
  inputs: ReportInputs;
  /**
   * Finalized reports: the model computed at finalize from the frozen inputs; render it as is (never recompute).
   * null for drafts, for reports finalized before models were stored, and for models frozen before stage 6 (no
   * `campaignTypes`): compute those from `inputs` (always the current version; older frozen inputs are converted).
   */
  model: ReportModel | null;
}

/** POST /api/reports/:id/finalize. */
export interface FinalizeReportRequest {
  /** `inputsDigest(inputs)` of the inputs the user reviewed; 409 `inputs_changed` when the live inputs differ. */
  inputsDigest: string;
}

/** PUT /api/reports/:id/content. */
export interface SaveReportContentRequest {
  content: ReportContent;
  /** The updatedAt the client last saw; 409 `stale` when the report changed since. Omit for last-write-wins. */
  expectedUpdatedAt?: string;
}

export interface SaveReportContentResponse {
  updatedAt: string;
  /** false when the content was identical to the stored one (nothing written, nothing audited). */
  changed: boolean;
}

/** DELETE /api/reports/:id. */
export interface DeleteReportResponse {
  id: number;
}
