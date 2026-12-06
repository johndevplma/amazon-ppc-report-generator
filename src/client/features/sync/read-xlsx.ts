/**
 * Read an .xlsx export of the Google Sheet into `SheetGrids` in the browser (design: .progress/sheet-sync-design.md
 * section 1). Each cell is its display text (`w`, what the sheet shows), so HYPERLINK cells yield their cached text,
 * never the formula. Row index 0 is sheet row 1 whatever the sheet's used range, so row numbers in errors match the sheet.
 */
import { MONITORING_TAB, PRICING_TAB, type SheetGrids } from '@shared/sheet-sync/types';
import type { WorkBook, WorkSheet } from 'xlsx';

export class SheetReadError extends Error {}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

function findSheet(wb: WorkBook, tab: string): WorkSheet | null {
  const name = wb.SheetNames.find((n) => n === tab) ?? wb.SheetNames.find((n) => norm(n) === norm(tab));
  return name ? (wb.Sheets[name] ?? null) : null;
}

type Xlsx = typeof import('xlsx');

function gridOf(X: Xlsx, ws: WorkSheet): string[][] {
  const ref = ws['!ref'];
  if (!ref) return [];
  const range = X.utils.decode_range(ref);
  // Start at A1 so index 0 is always sheet row 1 (a used range can start lower or further right).
  range.s.r = 0;
  range.s.c = 0;
  const rows = X.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '', blankrows: true, range });
  return rows.map((r) => r.map((v) => (v === null || v === undefined ? '' : String(v))));
}

/** Parse workbook bytes (already loaded) into the two grids; a missing tab throws `SheetReadError`. */
export function gridsFromWorkbook(X: Xlsx, data: ArrayBuffer | Uint8Array): SheetGrids {
  let wb: WorkBook;
  try {
    // cellFormula off: formula cells keep their cached value (the HYPERLINK text), never the formula source.
    wb = X.read(data, { type: 'array', cellFormula: false, cellHTML: false, cellDates: false });
  } catch {
    throw new SheetReadError('This file could not be read as a spreadsheet. Export the sheet as .xlsx (File > Download > Microsoft Excel) and try again.');
  }
  const monitoring = findSheet(wb, MONITORING_TAB);
  const pricing = findSheet(wb, PRICING_TAB);
  const missing = [!monitoring && MONITORING_TAB, !pricing && PRICING_TAB].filter(Boolean) as string[];
  if (missing.length) {
    throw new SheetReadError(
      `The file has no ${missing.map((t) => `“${t}”`).join(' or ')} tab. Export the whole Campaign Tracker sheet, not a single tab.`,
    );
  }
  return { monitoring: gridOf(X, monitoring!), pricing: gridOf(X, pricing!) };
}

/** Read an uploaded .xlsx file. SheetJS is loaded on demand so it stays out of the first page load. */
export async function readSheetFile(file: File): Promise<SheetGrids> {
  if (!/\.xlsx$/i.test(file.name)) {
    throw new SheetReadError(`“${file.name}” is not an .xlsx file. Export the sheet as .xlsx (File > Download > Microsoft Excel).`);
  }
  const [X, data] = await Promise.all([import('xlsx'), file.arrayBuffer()]);
  return gridsFromWorkbook(X, data);
}
