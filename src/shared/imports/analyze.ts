import { formatPeriod } from '../format';
import { detectKind, KIND_LABEL, type FileKind } from './detect';
import { parseApr, parseBr, type UnreadableColumn } from './parse';
import { readTable } from './table';
import { normalizeAsin } from './values';

/** An import already saved for this store and period. */
export interface ExistingImport {
  id: number;
  type: 'apr' | 'br' | 'no_ads';
  filename: string | null;
  coveredStart: string | null;
  coveredEnd: string | null;
}

/** Per-ASIN totals sent to the server. APR fields or BR fields are set, depending on the file kind. */
export interface AsinTotals {
  asin: string;
  spendCents?: number;
  adSalesCents?: number;
  clicks?: number;
  impressions?: number;
  salesCents?: number;
  units?: number;
}

export interface FileAnalysis {
  filename: string;
  kind: FileKind | null;
  status: 'ok' | 'warning' | 'blocked';
  /** Human sentence; set only when status is 'blocked'. */
  blockReason?: string;
  /** Human sentences. */
  warnings: string[];
  /** APR only: first/last date in the file. */
  coveredStart: string | null;
  coveredEnd: string | null;
  /** Data rows with an ASIN. */
  rowCount: number;
  /** Rows belonging to listed ASINs (the rows that feed `totals`). */
  usedRowCount: number;
  distinctAsins: number;
  /** ASINs in the file that are not listed under the store (excluded from totals), sorted. */
  excludedAsins: string[];
  wrongStoreSuspected: boolean;
  /** APR only: listed ASINs absent from this file ("No ads this period", ad metrics 0), sorted. */
  noAdsAsins: string[];
  /** BR only: child ASINs found on more than one row; their rows were summed. */
  duplicateAsins: string[];
  /** Only listed ASINs present in the file, sorted by ASIN. Money in integer cents. */
  totals: AsinTotals[];
  /** Ids of existing imports this file would replace (ask the user to confirm when non-empty). */
  replaces: number[];
}

export interface AnalyzeContext {
  periodStart: string;
  periodEnd: string;
  listedAsins: readonly string[];
  existing: readonly ExistingImport[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function overlaps(aStart: string | null, aEnd: string | null, bStart: string | null, bEnd: string | null): boolean {
  // Unknown dates are treated as overlapping, so nothing can be double-counted.
  if (!aStart || !aEnd || !bStart || !bEnd) return true;
  return aStart <= bEnd && bStart <= aEnd;
}

/**
 * Existing imports a new file would replace:
 * - APR: existing APRs whose dates overlap the new file's dates, plus any "No ads this period" marker.
 *   Non-overlapping APRs are kept and the new one is added alongside.
 * - BR: the existing BR (one BR per store and period).
 */
export function findReplacements(
  kind: FileKind,
  coveredStart: string | null,
  coveredEnd: string | null,
  existing: readonly ExistingImport[],
): number[] {
  return existing
    .filter((e) =>
      kind === 'br'
        ? e.type === 'br'
        : e.type === 'no_ads' || (e.type === 'apr' && overlaps(coveredStart, coveredEnd, e.coveredStart, e.coveredEnd)),
    )
    .map((e) => e.id);
}

/** Existing imports that a new "No ads this period" marker replaces: every APR (and an older marker). */
export function noAdsMarkerReplaces(existing: readonly ExistingImport[]): number[] {
  return existing.filter((e) => e.type === 'apr' || e.type === 'no_ads').map((e) => e.id);
}

function emptyAnalysis(filename: string): FileAnalysis {
  return {
    filename,
    kind: null,
    status: 'blocked',
    warnings: [],
    coveredStart: null,
    coveredEnd: null,
    rowCount: 0,
    usedRowCount: 0,
    distinctAsins: 0,
    excludedAsins: [],
    wrongStoreSuspected: false,
    noAdsAsins: [],
    duplicateAsins: [],
    totals: [],
    replaces: [],
  };
}

/** Block reason for numeric cells that couldn't be read (they must never silently count as 0). */
export function unreadableReason(cols: readonly UnreadableColumn[]): string | null {
  const first = cols[0];
  if (!first) return null;
  const names = cols.map((c) => c.column);
  const which = names.length === 1 ? `${names[0]} has` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} have`;
  const scope = cols.some((c) => c.kind === 'money') ? 'Only US-dollar exports are supported.' : 'Only US-format exports are supported.';
  const where = cols.length > 1 ? ` in ${first.column}` : '';
  return `${which} values this app can't read, e.g. "${first.example}"${where}. ${scope}`;
}

const NEGATIVE_LABEL: Record<Exclude<keyof AsinTotals, 'asin'>, string> = {
  spendCents: 'ad spend',
  adSalesCents: 'ad sales',
  clicks: 'clicks',
  impressions: 'impressions',
  salesCents: 'sales',
  units: 'units',
};

/** Block reason when a listed ASIN's total is negative (the server only accepts zero or more). */
export function negativeReason(totals: readonly AsinTotals[], label: string): string | null {
  for (const t of totals) {
    for (const [k, name] of Object.entries(NEGATIVE_LABEL) as [Exclude<keyof AsinTotals, 'asin'>, string][]) {
      const v = t[k];
      if (typeof v === 'number' && v < 0) {
        return `This ${label} has negative ${name} for ${t.asin}. Only exports with zero or positive values can be imported.`;
      }
    }
  }
  return null;
}

function finish(a: FileAnalysis, blockReason?: string): FileAnalysis {
  if (blockReason) return { ...a, status: 'blocked', blockReason, replaces: [] };
  return { ...a, status: a.warnings.length ? 'warning' : 'ok', blockReason: undefined };
}

/**
 * Read, detect and check one dropped file against the store's listed ASINs and the period.
 * Never throws: unreadable files come back blocked.
 */
export function analyzeFile(input: { data: ArrayBuffer; filename: string }, ctx: AnalyzeContext): FileAnalysis {
  const a = emptyAnalysis(input.filename);
  const period = formatPeriod(ctx.periodStart, ctx.periodEnd);

  let rows: unknown[][];
  try {
    rows = readTable(input.data, input.filename);
  } catch {
    return finish(a, "This file couldn't be read. Upload the APR (.xlsx) or BR (.csv) exactly as downloaded from Amazon.");
  }

  const detected = detectKind(rows);
  if (!detected.kind) {
    return finish(a, `Not an APR or BR export: missing ${detected.missing.join(', ')}.`);
  }
  const kind = detected.kind;
  a.kind = kind;
  const label = KIND_LABEL[kind];

  // Per-ASIN sums (both kinds reduced to a common shape for listing checks).
  let perAsinRows: Map<string, number>;
  let toTotals: (asin: string) => AsinTotals;
  let skippedRows: number;

  if (kind === 'apr') {
    const apr = parseApr(rows, detected.headerRow);
    a.rowCount = apr.rowCount;
    skippedRows = apr.skippedRows;
    perAsinRows = new Map([...apr.perAsin].map(([k, v]) => [k, v.rows]));
    toTotals = (asin) => {
      const s = apr.perAsin.get(asin)!;
      return { asin, spendCents: s.spendCents, adSalesCents: s.adSalesCents, clicks: s.clicks, impressions: s.impressions };
    };
    if (apr.dates) {
      a.coveredStart = apr.dates[0]!;
      a.coveredEnd = apr.dates[apr.dates.length - 1]!;
    }
    if (apr.rowCount === 0) {
      return finish(a, 'This APR has no data rows. If the store had no ads this period, mark it "No ads this period" instead.');
    }
    if (apr.dateSource === 'none' || !apr.dates) {
      return finish(
        a,
        `This APR has no dates (no Date or Start Date/End Date column), so its period can't be checked. Download the APR again for ${period}.`,
      );
    }
    const unreadable = unreadableReason(apr.unreadable);
    if (unreadable) return finish(a, unreadable);
    if (apr.badDateRows > 0) {
      return finish(
        a,
        `${plural(apr.badDateRows, 'row')} in this APR ${apr.badDateRows === 1 ? 'has a date' : 'have dates'} that can't be read. Download the APR again for ${period}.`,
      );
    }
    const covered = formatPeriod(a.coveredStart!, a.coveredEnd!);
    if (a.coveredStart! < ctx.periodStart || a.coveredEnd! > ctx.periodEnd) {
      return finish(a, `This file covers ${covered}, but the period is ${period}. Download the APR again for ${period}.`);
    }
    if (a.coveredStart! > ctx.periodStart || a.coveredEnd! < ctx.periodEnd) {
      a.warnings.push(
        `This file covers ${covered}, which is shorter than the period ${period}. Days without ad spend have no rows, so this can be normal; if spend is missing, download the APR again for ${period}.`,
      );
    }
    if (apr.missingColumns.length) {
      a.warnings.push(`This APR has no ${apr.missingColumns.join(' or ')} column; ${apr.missingColumns.join(' and ').toLowerCase()} count as 0.`);
    }
  } else {
    const br = parseBr(rows, detected.headerRow);
    a.rowCount = br.rowCount;
    skippedRows = br.skippedRows;
    a.duplicateAsins = br.duplicateAsins;
    perAsinRows = new Map([...br.perAsin].map(([k, v]) => [k, v.rows]));
    toTotals = (asin) => {
      const s = br.perAsin.get(asin)!;
      return { asin, salesCents: s.salesCents, units: s.units };
    };
    if (br.rowCount === 0) return finish(a, 'This BR has no data rows.');
    const unreadable = unreadableReason(br.unreadable);
    if (unreadable) return finish(a, unreadable);
  }

  if (skippedRows > 0) a.warnings.push(`${plural(skippedRows, 'row')} without an ASIN ${skippedRows === 1 ? 'was' : 'were'} skipped.`);

  // Listed-ASIN checks.
  const listed = new Set(ctx.listedAsins.map((x) => normalizeAsin(x) ?? x.trim().toUpperCase()));
  const fileAsins = [...perAsinRows.keys()].sort();
  a.distinctAsins = fileAsins.length;
  a.excludedAsins = fileAsins.filter((x) => !listed.has(x));
  const used = fileAsins.filter((x) => listed.has(x));
  a.usedRowCount = used.reduce((n, x) => n + (perAsinRows.get(x) ?? 0), 0);
  a.totals = used.map(toTotals);
  if (kind === 'apr') a.noAdsAsins = [...listed].filter((x) => !perAsinRows.has(x)).sort();

  if (used.length === 0) {
    a.wrongStoreSuspected = true;
    return finish(
      a,
      `None of the ${plural(fileAsins.length, 'ASIN')} in this ${label} ${fileAsins.length === 1 ? 'is' : 'are'} listed under this store. Wrong store's file?`,
    );
  }
  const negative = negativeReason(a.totals, label);
  if (negative) return finish(a, negative);
  if (a.excludedAsins.length) {
    const n = a.excludedAsins.length;
    a.warnings.push(
      `${plural(n, 'ASIN')} in this file ${n === 1 ? "isn't" : "aren't"} listed under this store and ${n === 1 ? 'was' : 'were'} left out: ${listSome(a.excludedAsins)}.`,
    );
  }
  if (a.excludedAsins.length * 2 > a.distinctAsins) {
    a.wrongStoreSuspected = true;
    a.warnings.push(`Wrong store's file? ${a.excludedAsins.length} of ${a.distinctAsins} ASINs in this file aren't listed under this store.`);
  }

  a.replaces = findReplacements(kind, a.coveredStart, a.coveredEnd, ctx.existing);
  return finish(a);
}

/** Up to `max` items, then "and N more", so a warning stays well under the API's length limit. */
export function listSome(items: string[], max = 20): string {
  if (items.length <= max) return items.join(', ');
  return `${items.slice(0, max).join(', ')} and ${items.length - max} more`;
}

export interface BatchItem {
  analysis: FileAnalysis;
  /** 'add' = new import alongside existing ones; 'replace' = replaces `replaces` (confirm); 'skip' = not imported. */
  action: 'add' | 'replace' | 'skip';
  replaces: number[];
  /** Why the file is skipped (its block reason, or a conflict with another file in the same drop). */
  skipReason?: string;
}

export interface BatchPlan {
  /** One item per analysis, in drop order. */
  items: BatchItem[];
  /** Analyses that will be imported (action 'add' or 'replace'), in drop order. */
  toImport: FileAnalysis[];
  /** Union of existing import ids that will be replaced, sorted. */
  replaces: number[];
  /** True when anything existing will be replaced: ask the user before saving. */
  needsConfirmation: boolean;
  /** Human sentences about conflicts inside the drop. */
  warnings: string[];
}

/**
 * Plan a drop of several files on one store:
 * - blocked files are skipped;
 * - two BRs in one drop: the last one is used, earlier ones are skipped (warning);
 * - an APR whose dates overlap an earlier APR in the same drop is skipped (warning): import one, then drop the other
 *   to replace it. Non-overlapping APRs are all added;
 * - replacements of existing imports are recomputed from `existing` (see findReplacements).
 */
export function planBatch(analyses: readonly FileAnalysis[], existing: readonly ExistingImport[]): BatchPlan {
  const warnings: string[] = [];
  const skip = new Map<number, string>();

  analyses.forEach((a, i) => {
    if (a.status === 'blocked' || !a.kind) skip.set(i, a.blockReason ?? 'This file is blocked.');
  });

  const brIdx = analyses.map((a, i) => (a.kind === 'br' && !skip.has(i) ? i : -1)).filter((i) => i >= 0);
  if (brIdx.length > 1) {
    const keep = brIdx[brIdx.length - 1]!;
    const keptName = analyses[keep]!.filename;
    for (const i of brIdx.slice(0, -1)) {
      skip.set(i, `Only one BR per store and period: ${keptName} is used instead.`);
    }
    warnings.push(`${brIdx.length} BRs were dropped together; only the last one (${keptName}) is used.`);
  }

  const acceptedApr: number[] = [];
  analyses.forEach((a, i) => {
    if (a.kind !== 'apr' || skip.has(i)) return;
    const clash = acceptedApr.find((j) => {
      const b = analyses[j]!;
      return overlaps(a.coveredStart, a.coveredEnd, b.coveredStart, b.coveredEnd);
    });
    if (clash !== undefined) {
      const other = analyses[clash]!.filename;
      const dates = a.coveredStart && a.coveredEnd ? formatPeriod(a.coveredStart, a.coveredEnd) : 'unknown dates';
      skip.set(i, `Its dates (${dates}) overlap ${other}, which is in the same drop. Import one, then drop the other to replace it.`);
      warnings.push(`${a.filename} overlaps ${other} and was skipped.`);
    } else acceptedApr.push(i);
  });

  const items: BatchItem[] = analyses.map((analysis, i) => {
    const reason = skip.get(i);
    if (reason !== undefined) return { analysis, action: 'skip', replaces: [], skipReason: reason };
    const replaces = findReplacements(analysis.kind!, analysis.coveredStart, analysis.coveredEnd, existing);
    return { analysis, action: replaces.length ? 'replace' : 'add', replaces };
  });
  const replaces = [...new Set(items.flatMap((it) => it.replaces))].sort((x, y) => x - y);
  return {
    items,
    toImport: items.filter((it) => it.action !== 'skip').map((it) => it.analysis),
    replaces,
    needsConfirmation: replaces.length > 0,
    warnings,
  };
}
