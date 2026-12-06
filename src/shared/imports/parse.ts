import { headerIndex } from './detect';
import { isBlank, isEmptyNumberCell, normalizeAsin, normalizeHeader, parseCount, parseMoneyCents, toIsoDate } from './values';

type Rows = readonly (readonly unknown[])[];

/** A numeric column with non-blank cells that couldn't be read (they would otherwise silently count as 0). */
export interface UnreadableColumn {
  column: string;
  kind: 'money' | 'count';
  /** Cells in this column that couldn't be read (rows with an ASIN only). */
  count: number;
  /** The first such cell, as text. */
  example: string;
}

/** Reads numeric cells and records the ones it can't read, per column, in first-seen order. */
function numberReader() {
  const bad = new Map<string, UnreadableColumn>();
  const read = (v: unknown, column: string, kind: 'money' | 'count'): number => {
    const n = kind === 'money' ? parseMoneyCents(v) : parseCount(v);
    if (n !== null) return n;
    if (!isEmptyNumberCell(v)) {
      const b = bad.get(column) ?? { column, kind, count: 0, example: String(v).trim() };
      b.count++;
      bad.set(column, b);
    }
    return 0;
  };
  return { read, unreadable: () => [...bad.values()] };
}

export interface AprAsinSums {
  spendCents: number;
  /** "7 Day Total Sales" (never the advertised-SKU sales). */
  adSalesCents: number;
  clicks: number;
  impressions: number;
  rows: number;
}

export interface AprParse {
  perAsin: Map<string, AprAsinSums>;
  /** Sorted unique ISO dates found in the file (per-row Date, or every Start/End Date value); null when none. */
  dates: string[] | null;
  /** 'row' = per-row Date column; 'range' = Start Date / End Date columns; 'none' = no date column at all. */
  dateSource: 'row' | 'range' | 'none';
  /** Data rows that carry an ASIN (blank and footer rows are not counted). */
  rowCount: number;
  /** Rows with a non-blank cell but no valid ASIN (e.g. a "Total" footer). Not counted in rowCount. */
  skippedRows: number;
  /** ASIN rows whose date cell(s) couldn't be read. */
  badDateRows: number;
  /** Optional metric columns not present in the header (their values count as 0). */
  missingColumns: string[];
  /** Numeric columns with cells that couldn't be read (the file must be blocked). */
  unreadable: UnreadableColumn[];
}

export interface BrAsinSums {
  salesCents: number;
  units: number;
  rows: number;
}

export interface BrParse {
  perAsin: Map<string, BrAsinSums>;
  rowCount: number;
  skippedRows: number;
  /** Child ASINs that appear on more than one row (e.g. under two parents); their rows were summed. */
  duplicateAsins: string[];
  /** Numeric columns with cells that couldn't be read (the file must be blocked). */
  unreadable: UnreadableColumn[];
}

function col(idx: Map<string, number>, name: string): number | undefined {
  return idx.get(normalizeHeader(name));
}

const rowIsBlank = (row: readonly unknown[] | undefined) => !row || row.every(isBlank);

/** Parse an APR (Sponsored Products advertised product report) from the detected header row. */
export function parseApr(rows: Rows, headerRow: number): AprParse {
  const idx = headerIndex(rows[headerRow]);
  const cAsin = col(idx, 'Advertised ASIN')!;
  const cSpend = col(idx, 'Spend')!;
  const cSales = col(idx, '7 Day Total Sales')!;
  const cClicks = col(idx, 'Clicks');
  const cImpr = col(idx, 'Impressions');
  const cDate = col(idx, 'Date');
  const cStart = col(idx, 'Start Date');
  const cEnd = col(idx, 'End Date');
  const dateSource: AprParse['dateSource'] = cDate !== undefined ? 'row' : cStart !== undefined && cEnd !== undefined ? 'range' : 'none';

  const missingColumns: string[] = [];
  if (cClicks === undefined) missingColumns.push('Clicks');
  if (cImpr === undefined) missingColumns.push('Impressions');

  const perAsin = new Map<string, AprAsinSums>();
  const dates = new Set<string>();
  let rowCount = 0;
  let skippedRows = 0;
  let badDateRows = 0;
  const num = numberReader();

  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r];
    if (rowIsBlank(row)) continue;
    const asin = normalizeAsin(row![cAsin]);
    if (!asin) {
      skippedRows++;
      continue;
    }
    rowCount++;
    if (dateSource === 'row') {
      const d = toIsoDate(row![cDate!]);
      if (d) dates.add(d);
      else badDateRows++;
    } else if (dateSource === 'range') {
      const s = toIsoDate(row![cStart!]);
      const e = toIsoDate(row![cEnd!]);
      if (s && e) {
        dates.add(s);
        dates.add(e);
      } else badDateRows++;
    }
    const sums = perAsin.get(asin) ?? { spendCents: 0, adSalesCents: 0, clicks: 0, impressions: 0, rows: 0 };
    sums.spendCents += num.read(row![cSpend], 'Spend', 'money');
    sums.adSalesCents += num.read(row![cSales], '7 Day Total Sales', 'money');
    if (cClicks !== undefined) sums.clicks += num.read(row![cClicks], 'Clicks', 'count');
    if (cImpr !== undefined) sums.impressions += num.read(row![cImpr], 'Impressions', 'count');
    sums.rows++;
    perAsin.set(asin, sums);
  }

  return {
    perAsin,
    dates: dates.size ? [...dates].sort() : null,
    dateSource,
    rowCount,
    skippedRows,
    badDateRows,
    missingColumns,
    unreadable: num.unreadable(),
  };
}

/** Parse a BR (Detail Page Sales and Traffic by Child Item) from the detected header row. */
export function parseBr(rows: Rows, headerRow: number): BrParse {
  const idx = headerIndex(rows[headerRow]);
  const cAsin = col(idx, '(Child) ASIN')!;
  const cSales = col(idx, 'Ordered Product Sales')!;
  const cUnits = col(idx, 'Units Ordered')!;

  const perAsin = new Map<string, BrAsinSums>();
  let rowCount = 0;
  let skippedRows = 0;
  const num = numberReader();
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r];
    if (rowIsBlank(row)) continue;
    const asin = normalizeAsin(row![cAsin]);
    if (!asin) {
      skippedRows++;
      continue;
    }
    rowCount++;
    const sums = perAsin.get(asin) ?? { salesCents: 0, units: 0, rows: 0 };
    sums.salesCents += num.read(row![cSales], 'Ordered Product Sales', 'money');
    sums.units += num.read(row![cUnits], 'Units Ordered', 'count');
    sums.rows++;
    perAsin.set(asin, sums);
  }
  const duplicateAsins = [...perAsin].filter(([, s]) => s.rows > 1).map(([a]) => a).sort();
  return { perAsin, rowCount, skippedRows, duplicateAsins, unreadable: num.unreadable() };
}
