import { normalizeHeader } from './values';

export type FileKind = 'apr' | 'br';

/** How many leading rows are scanned for a header row (BR exports may have a preamble). */
export const HEADER_SCAN_ROWS = 30;

/** Required columns per kind, as displayed in messages. Matching uses normalizeHeader(). */
export const REQUIRED_COLUMNS: Record<FileKind, readonly string[]> = {
  apr: ['Advertised ASIN', 'Spend', '7 Day Total Sales'],
  br: ['(Child) ASIN', 'Ordered Product Sales', 'Units Ordered'],
};

export const KIND_LABEL: Record<FileKind, string> = { apr: 'APR', br: 'BR' };

export type DetectResult = { kind: FileKind; headerRow: number } | { kind: null; missing: string[] };

/** Normalized header -> column index (first occurrence wins). */
export function headerIndex(row: readonly unknown[] | undefined): Map<string, number> {
  const map = new Map<string, number>();
  (row ?? []).forEach((cell, i) => {
    const h = normalizeHeader(cell);
    if (h && !map.has(h)) map.set(h, i);
  });
  return map;
}

/**
 * Find the header row in the first HEADER_SCAN_ROWS rows and decide the file type from its columns.
 * Headers must match exactly after normalization, so "Units Ordered - B2B" never counts as "Units Ordered".
 * When nothing matches, `missing` lists the required columns of the closest kind (both kinds on a tie).
 */
export function detectKind(rows: readonly (readonly unknown[])[]): DetectResult {
  const best: Record<FileKind, number> = { apr: 0, br: 0 };
  const limit = Math.min(rows.length, HEADER_SCAN_ROWS);
  for (let r = 0; r < limit; r++) {
    const idx = headerIndex(rows[r]);
    for (const kind of ['apr', 'br'] as const) {
      const found = REQUIRED_COLUMNS[kind].filter((c) => idx.has(normalizeHeader(c))).length;
      if (found === REQUIRED_COLUMNS[kind].length) return { kind, headerRow: r };
      best[kind] = Math.max(best[kind], found);
    }
  }
  const kinds: FileKind[] = best.apr > best.br ? ['apr'] : best.br > best.apr ? ['br'] : ['apr', 'br'];
  // Recompute which columns are missing from the closest row of each chosen kind.
  const missing: string[] = [];
  for (const kind of kinds) {
    let bestMissing: string[] = [...REQUIRED_COLUMNS[kind]];
    for (let r = 0; r < limit; r++) {
      const idx = headerIndex(rows[r]);
      const m = REQUIRED_COLUMNS[kind].filter((c) => !idx.has(normalizeHeader(c)));
      if (m.length < bestMissing.length) bestMissing = m;
    }
    missing.push(...bestMissing);
  }
  return { kind: null, missing };
}
