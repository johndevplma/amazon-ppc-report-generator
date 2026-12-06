import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { detectKind } from './detect';

/** True when the bytes are a ZIP (xlsx) or OLE2 (legacy xls) container. Filenames are not trusted. */
function isSpreadsheetBinary(bytes: Uint8Array): boolean {
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b; // "PK"
  const ole = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  return zip || ole;
}

/**
 * Read a file into rows of raw cell values.
 * - .xlsx / .xls (sniffed from the bytes): SheetJS, raw values (date cells stay Excel serials, so no
 *   timezone shift); the first sheet that contains a recognizable APR/BR header, else the first sheet.
 * - Anything else is decoded as UTF-8 text (BOM stripped) and parsed by papaparse (delimiter auto-detected).
 * The filename is ignored: type is detected from the columns (see detectKind).
 */
export function readTable(data: ArrayBuffer, _filename: string): unknown[][] {
  const bytes = new Uint8Array(data);
  if (isSpreadsheetBinary(bytes)) {
    const wb = XLSX.read(bytes, { type: 'array', cellDates: false, cellFormula: false, cellHTML: false });
    let first: unknown[][] | null = null;
    for (const name of wb.SheetNames) {
      const ws = wb.Sheets[name];
      if (!ws) continue;
      const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: false });
      first ??= rows;
      if (detectKind(rows).kind) return rows;
    }
    return first ?? [];
  }
  let text = new TextDecoder('utf-8').decode(bytes);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const parsed = Papa.parse<string[]>(text, { header: false, skipEmptyLines: 'greedy' });
  return parsed.data;
}
