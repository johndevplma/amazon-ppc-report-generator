/** Pure helpers for the report screens (tested in test/client/reports/logic.test.ts). */
import type { PeriodListItem } from '@shared/imports-api';
import {
  PERFORMANCE_OVERVIEW_GROUPS,
  V1_HIDDEN_KEYS,
  emptySections,
  emptyV1Asin,
  isRichTextEmpty,
  otherImportWarnings,
  type ReportContent,
  type ReportInputs,
  type ReportModel,
  type ReportType,
  type StoreCoverage,
  type V1AsinContent,
  type V1Content,
  type V1Hidden,
} from '@shared/reports';

/** The latest period that ends before `p` starts (the natural comparison), else null. */
export function previousPeriod(periods: PeriodListItem[], p: PeriodListItem | undefined): PeriodListItem | null {
  if (!p) return null;
  let best: PeriodListItem | null = null;
  for (const c of periods) {
    if (c.id === p.id || c.endDate >= p.startDate) continue;
    if (!best || c.endDate > best.endDate || (c.endDate === best.endDate && c.startDate > best.startDate)) best = c;
  }
  return best;
}

/**
 * Empty sections worth warning about before generating the PDF. The comparison note is left out: an empty
 * note is a legitimate choice (it is simply omitted from the PDF), not an unfinished section.
 */
export function sectionsToWarn(type: ReportType, content: ReportContent, model: ReportModel): string[] {
  return emptySections(type, content, model).filter((s) => s !== 'Comparison note');
}

export interface CoverageRow extends StoreCoverage {
  /** Every expected file is in (APR done or no ads, BR done). */
  complete: boolean;
  /** Has an excluded-ASIN, wrong-store or import warning flag on one of its files. */
  flagged: boolean;
}

/**
 * The in-scope stores of one period: the server's coverage entries plus every account that holds an in-scope
 * listing but has no entry (it counts as all-missing, like computeReport does). Sorted: incomplete first, then
 * by name.
 */
export function coverageRows(inputs: ReportInputs, side: 'current' | 'previous'): CoverageRow[] {
  const list = inputs.coverage[side];
  const byId = new Map(list.map((c) => [c.accountId, c]));
  const all: StoreCoverage[] = [...list];
  for (const l of inputs.listings) {
    if (!byId.has(l.accountId)) {
      const c: StoreCoverage = { accountId: l.accountId, accountName: l.accountName, apr: 'missing', br: 'missing', files: [] };
      byId.set(l.accountId, c);
      all.push(c);
    }
  }
  return all
    .map((c) => ({
      ...c,
      complete: c.apr !== 'missing' && c.br === 'done',
      flagged: c.files.some((f) => f.wrongStore || f.excludedAsins.length > 0 || otherImportWarnings(f).length > 0),
    }))
    .sort((a, b) => Number(a.complete) - Number(b.complete) || a.accountName.localeCompare(b.accountName) || a.accountId - b.accountId);
}

/** Link to the period checklist focused on one store. */
export function checklistHref(periodId: number, accountId: number): string {
  return `/periods/${periodId}?account=${accountId}`;
}

// ---------------------------------------------------------------- v1 per-ASIN status

/** The text sections of a v1 ASIN block, in document order, with the toggle that hides each (null = always shown). */
export const V1_TEXT_SECTIONS = [
  { key: 'summary', title: 'Summary', hiddenBy: null },
  ...PERFORMANCE_OVERVIEW_GROUPS.map((g) => ({ key: g.key, title: g.heading, hiddenBy: 'performanceOverview' as const })),
  { key: 'keyTakeaways', title: 'Key Takeaways', hiddenBy: 'keyTakeaways' },
  { key: 'overallAssessment', title: 'Overall Assessment', hiddenBy: 'overallAssessment' },
  { key: 'immediateFocus', title: 'Immediate Focus Moving Forward', hiddenBy: 'immediateFocus' },
] as const satisfies ReadonlyArray<{ key: keyof V1AsinContent; title: string; hiddenBy: keyof V1Hidden | null }>;

export interface V1AsinStatus {
  /** Shown text sections with text. */
  filled: number;
  /** Shown text sections still empty (they are left out of the PDF). */
  empty: number;
  /** Parts the user excluded from the PDF (any of the 6 toggles). */
  hidden: number;
}

/** One-line status of an ASIN block; a missing entry reads as `emptyV1Asin()`. */
export function v1AsinStatus(ac: V1AsinContent | undefined): V1AsinStatus {
  const c = ac ?? emptyV1Asin();
  let filled = 0;
  let empty = 0;
  for (const s of V1_TEXT_SECTIONS) {
    if (s.hiddenBy && c.hidden[s.hiddenBy]) continue;
    if (isRichTextEmpty(c[s.key])) empty++;
    else filled++;
  }
  const hidden = V1_HIDDEN_KEYS.filter((k) => c.hidden[k]).length;
  return { filled, empty, hidden };
}

/** Apply a patch to one ASIN's v1 content, creating the entry from `emptyV1Asin()` on first edit. */
export function patchV1Asin(
  content: V1Content,
  asin: string,
  patch: Partial<Omit<V1AsinContent, 'hidden'>> & { hidden?: Partial<V1Hidden> },
): V1Content {
  const cur = content.asins[asin] ?? emptyV1Asin();
  const { hidden, ...rest } = patch;
  const next: V1AsinContent = { ...cur, ...rest, hidden: hidden ? { ...cur.hidden, ...hidden } : cur.hidden };
  return { ...content, asins: { ...content.asins, [asin]: next } };
}

/**
 * Where a report's master data comes from, for the Coverage step:
 * - finalized: the sync recorded with it (`sheetSyncAt`), or `pre_sync` when it was finalized before the sheet sync
 *   existed (master data entered in the app);
 * - draft: drafts read the current master data, so the latest sync (falling back to the one recorded at creation
 *   while the status loads); `never` when there is no sync at all.
 */
export type MasterDataSource = { kind: 'sync'; at: string; latest: boolean } | { kind: 'pre_sync' } | { kind: 'never' };

export function masterDataSource(frozen: boolean, sheetSyncAt: string | null, latestSyncAt: string | null): MasterDataSource {
  if (frozen) return sheetSyncAt ? { kind: 'sync', at: sheetSyncAt, latest: false } : { kind: 'pre_sync' };
  const at = latestSyncAt ?? sheetSyncAt;
  return at ? { kind: 'sync', at, latest: true } : { kind: 'never' };
}
