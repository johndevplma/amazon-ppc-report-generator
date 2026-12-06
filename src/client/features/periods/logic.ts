/**
 * Pure helpers for the Imports screens (no React, no DOM): labels, checklist filters, the review plan and the
 * save payload. Unit-tested in test/client/periods.
 */
import type { ExistingImport, FileAnalysis } from '@shared/imports';
import { planBatch, type BatchPlan } from '@shared/imports';
import {
  IMPORT_LIMITS,
  type ChecklistRow,
  type FileUpload,
  type ImportSummary,
  type SaveImportsRequest,
} from '@shared/imports-api';

function parts(iso: string): [number, number, number] | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  return iso.split('-').map(Number) as [number, number, number];
}

const utcDay = (p: [number, number, number]) => new Date(Date.UTC(p[0], p[1] - 1, p[2]));
const rangeFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const rangeFmtYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * Compact date range for chips, from Intl (same month names and order as formatPeriod in shared/format.ts):
 * "Nov 14 - 27", "Oct 31 - Nov 13", "Dec 28, 2026 - Jan 3, 2027", "Nov 14" (one day).
 * `withYear` adds the year to same-year ranges ("Nov 14 - 27, 2026"). The separator is " - ", as in formatPeriod.
 */
export function shortRange(start: string | null, end: string | null, withYear = false): string {
  const a = start ? parts(start) : null;
  const b = end ? parts(end) : null;
  if (!a || !b) return '-';
  const text = (withYear ? rangeFmtYear : rangeFmt).formatRange(utcDay(a), utcDay(b));
  // Intl uses thin / narrow no-break spaces around an en dash; the app writes ranges with a plain " - ".
  return text.replace(/[\u2009\u202F\u00A0]/g, ' ').replace(/\s*[–—]\s*/g, ' - ');
}

/** Filename-agnostic label of a saved import: "APR · Nov 14 - 27", "BR", "No ads this period". */
export function importLabel(i: Pick<ImportSummary, 'type' | 'coveredStart' | 'coveredEnd'>): string {
  if (i.type === 'no_ads') return 'No ads this period';
  const kind = i.type === 'apr' ? 'APR' : 'BR';
  return i.coveredStart && i.coveredEnd ? `${kind} · ${shortRange(i.coveredStart, i.coveredEnd)}` : kind;
}

/** Days in an inclusive date range. */
export function rangeDays(start: string, end: string): number {
  const a = parts(start);
  const b = parts(end);
  if (!a || !b) return 0;
  return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86_400_000) + 1;
}

/** ISO date + n days. */
export function addDays(iso: string, n: number): string {
  const p = parts(iso);
  if (!p) return iso;
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
  return d.toISOString().slice(0, 10);
}

/** Every saved import of a row (APR files, BR, no-ads marker). */
export function rowImports(row: ChecklistRow): ImportSummary[] {
  return [...row.apr, ...(row.br ? [row.br] : []), ...(row.noAds ? [row.noAds] : [])];
}

export function toExisting(row: ChecklistRow): ExistingImport[] {
  return rowImports(row).map((i) => ({
    id: i.id,
    type: i.type,
    filename: i.filename,
    coveredStart: i.coveredStart,
    coveredEnd: i.coveredEnd,
  }));
}

// ---------------------------------------------------------------- checklist filters

export const FILTERS = ['all', 'missing', 'warnings', 'done'] as const;
export type ChecklistFilter = (typeof FILTERS)[number];

export function parseFilter(v: string | null): ChecklistFilter {
  return (FILTERS as readonly string[]).includes(v ?? '') ? (v as ChecklistFilter) : 'all';
}

/** "missing" = not complete yet (nothing or one side); "warnings" = any import with warnings; "done" = complete. */
export function matchesFilter(row: ChecklistRow, f: ChecklistFilter): boolean {
  switch (f) {
    case 'all':
      return true;
    case 'missing':
      return row.status === 'missing' || row.status === 'partial';
    case 'warnings':
      return rowImports(row).some((i) => i.warnings.length > 0);
    case 'done':
      return row.status === 'done' || row.status === 'warning';
  }
}

export function filterCounts(rows: readonly ChecklistRow[]): Record<ChecklistFilter, number> {
  const out = { all: 0, missing: 0, warnings: 0, done: 0 };
  for (const r of rows) for (const f of FILTERS) if (matchesFilter(r, f)) out[f]++;
  return out;
}

/** Rows matching the filter and the store search; `keepId` (the ?account= row) is always kept. */
export function filterRows(rows: readonly ChecklistRow[], f: ChecklistFilter, q: string, keepId?: number): ChecklistRow[] {
  const needle = q.trim().toLowerCase();
  return rows.filter(
    (r) => r.accountId === keepId || (matchesFilter(r, f) && (!needle || r.accountName.toLowerCase().includes(needle))),
  );
}

// ---------------------------------------------------------------- review plan

/** A client-side limit the server would reject (checked before saving). */
export function limitIssue(a: FileAnalysis): string | null {
  if (a.status === 'blocked') return null;
  if (a.totals.length > IMPORT_LIMITS.maxAsinsPerFile) {
    return `This file has ${a.totals.length} listed ASINs; one file can hold at most ${IMPORT_LIMITS.maxAsinsPerFile}. Split the download, or contact a sysad.`;
  }
  if (a.excludedAsins.length > IMPORT_LIMITS.maxExcludedAsinsPerFile) {
    return `This file has ${a.excludedAsins.length} unlisted ASINs, more than ${IMPORT_LIMITS.maxExcludedAsinsPerFile}. Is it the right store's file?`;
  }
  return null;
}

/** planBatch with client-side limits applied first (files over a limit become blocked). */
export function planReview(analyses: readonly FileAnalysis[], existing: readonly ExistingImport[]): BatchPlan {
  const checked = analyses.map((a) => {
    const issue = limitIssue(a);
    return issue ? { ...a, status: 'blocked' as const, blockReason: issue, replaces: [] } : a;
  });
  return planBatch(checked, existing);
}

/**
 * Listed ASINs to show as "No ads this period" for one APR of the batch: those absent from this file AND from every
 * other APR imported with it (an ASIN covered by another accepted APR has ads). Saved APRs are not known per ASIN on
 * the client, so the note says "in this file" when other APRs exist.
 */
export function noAdsForItem(plan: BatchPlan, index: number): string[] {
  const item = plan.items[index];
  if (!item || item.action === 'skip' || item.analysis.kind !== 'apr') return [];
  const covered = new Set<string>();
  plan.items.forEach((it, i) => {
    if (i !== index && it.action !== 'skip' && it.analysis.kind === 'apr') for (const t of it.analysis.totals) covered.add(t.asin);
  });
  return item.analysis.noAdsAsins.filter((x) => !covered.has(x));
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The upload of one analysed file: aggregated totals only, never raw rows. */
export function toUpload(a: FileAnalysis): FileUpload {
  const base = {
    filename: clip(a.filename.trim() || (a.kind === 'apr' ? 'APR' : 'BR'), IMPORT_LIMITS.maxFilenameLength),
    rowCount: a.rowCount,
    usedRowCount: a.usedRowCount,
    warnings: a.warnings.slice(0, IMPORT_LIMITS.maxWarningsPerFile).map((w) => clip(w, IMPORT_LIMITS.maxWarningLength)),
    excludedAsins: a.excludedAsins.slice(0, IMPORT_LIMITS.maxExcludedAsinsPerFile),
  };
  if (a.kind === 'apr') {
    return {
      ...base,
      type: 'apr',
      coveredStart: a.coveredStart!,
      coveredEnd: a.coveredEnd!,
      totals: a.totals.map((t) => ({
        asin: t.asin,
        spendCents: t.spendCents ?? 0,
        adSalesCents: t.adSalesCents ?? 0,
        clicks: t.clicks ?? 0,
        impressions: t.impressions ?? 0,
      })),
    };
  }
  return {
    ...base,
    type: 'br',
    ...(a.coveredStart && a.coveredEnd ? { coveredStart: a.coveredStart, coveredEnd: a.coveredEnd } : {}),
    totals: a.totals.map((t) => ({ asin: t.asin, salesCents: t.salesCents ?? 0, units: t.units ?? 0 })),
  };
}

export function toSaveRequest(plan: BatchPlan, replaces: readonly number[] = plan.replaces): SaveImportsRequest {
  return { files: plan.toImport.map(toUpload), replaces: [...replaces] };
}

/** Button label of the review dialog. */
export function saveLabel(plan: BatchPlan, replacing: boolean): string {
  const n = plan.toImport.length;
  if (n === 0) return 'Nothing to save';
  if (replacing) return 'Replace and save';
  return `Save ${n} ${n === 1 ? 'file' : 'files'}`;
}
