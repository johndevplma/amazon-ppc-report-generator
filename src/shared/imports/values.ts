/**
 * Cell value parsing for Amazon exports (APR .xlsx, BR .csv).
 * Pure functions: no DOM, no Worker APIs, no timezone-dependent Date math.
 */

const BOM = /\uFEFF/g;
const NBSP = /[\u00A0\u2007\u202F]/g;

/** Header normalization: strip BOM, non-breaking spaces -> space, collapse whitespace, trim, lowercase. */
export function normalizeHeader(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(BOM, '').replace(NBSP, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** ASIN cell -> uppercase trimmed ASIN, or null when the cell is not a 10-character ASIN (blank, footer, "Total"). */
export function normalizeAsin(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(BOM, '').replace(NBSP, '').trim().toUpperCase();
  return /^[A-Z0-9]{10}$/.test(s) ? s : null;
}

/** True when a cell holds nothing meaningful. */
export function isBlank(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === 'string' && v.replace(BOM, '').replace(NBSP, '').trim() === '');
}

const squash = (raw: string) => raw.replace(BOM, '').replace(NBSP, '').replace(/\s+/g, '');
const isPlaceholder = (s: string) => s === '' || /^[-–—]+$/.test(s) || /^n\/?a$/i.test(s);

/**
 * True for a cell that means "no value" in a numeric column: empty, blank text, or a placeholder ("-", "--", "N/A").
 * Such cells parse to null and count as 0 by design. Any other cell that parses to null is unreadable.
 */
export function isEmptyNumberCell(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  return typeof v === 'string' && isPlaceholder(squash(v));
}

/**
 * Clean a numeric string: strip US-dollar markers, US thousands separators, spaces (incl. NBSP).
 * "(12.50)" -> "-12.50". Returns null for blank or placeholder values ("-", "--", "N/A") and for anything else
 * it can't read safely: other currencies ("£12.00", "CA$5.00"), decimal commas ("12,50") and European grouping
 * ("1.140,00") are never guessed at.
 */
function cleanNumber(raw: string): string | null {
  let s = squash(raw);
  if (isPlaceholder(s)) return null;
  let negative = false;
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) {
    negative = true;
    s = paren[1] ?? '';
  }
  s = s.replace(/^(USD|US\$|\$)/i, '').replace(/(USD)$/i, '');
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  }
  s = s.replace(/^(USD|US\$|\$)/i, '');
  // Commas only as US thousands separators: "1,140.00" yes; "12,50" and "1.140,00" no.
  if (s.includes(',')) {
    if (!/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(s)) return null;
    s = s.replace(/,/g, '');
  }
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
  return (negative ? '-' : '') + s;
}

/** Money cell -> integer cents. Numbers: Math.round(v * 100). Strings: "$1,140.00", "(12.50)", "-$3.00". Blank/"-" -> null. */
export function parseMoneyCents(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  if (typeof v !== 'string') return null;
  const s = cleanNumber(v);
  if (s === null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

/**
 * Count cell (clicks, impressions, units) -> integer. "1,593" -> 1593. Blank/"-" -> null.
 * Text with a fractional part ("1.140", European for 1140) is unreadable (null), never rounded.
 */
export function parseCount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null;
  if (typeof v !== 'string') return null;
  const s = cleanNumber(v);
  if (s === null) return null;
  const n = Number(s);
  return Number.isInteger(n) ? n : null;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function iso(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Excel serial (1900 date system) -> ISO date, computed in UTC so no timezone shift. */
export function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1) return null;
  const days = Math.floor(serial);
  const t = new Date(Date.UTC(1899, 11, 30) + days * 86_400_000);
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/**
 * Date cell -> "YYYY-MM-DD", or null.
 * Accepts Excel serials (numbers, or 5-digit numeric strings), Date objects, and text:
 * "Nov 14, 2026", "November 14, 2026", "14 Nov 2026", "2026-11-14" (optionally with a time), "2026/11/14",
 * "11/14/2026", "11/14/26" (US month-first, as Amazon US exports), "20261114".
 */
export function toIsoDate(v: unknown): string | null {
  if (typeof v === 'number') return v >= 20_000 && v <= 110_000 ? excelSerialToIso(v) : null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    // A Date at exact UTC midnight is a pure date; otherwise trust the local calendar day it was built from.
    const utcMidnight = v.getUTCHours() === 0 && v.getUTCMinutes() === 0 && v.getUTCSeconds() === 0;
    return utcMidnight
      ? iso(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate())
      : iso(v.getFullYear(), v.getMonth() + 1, v.getDate());
  }
  if (typeof v !== 'string') return null;
  const s = v.replace(BOM, '').replace(NBSP, ' ').trim();
  if (!s) return null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s))) return iso(+m[1]!, +m[2]!, +m[3]!);
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?: .*)?$/.exec(s))) {
    const y = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
    return iso(y, +m[1]!, +m[2]!);
  }
  if ((m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s))) {
    const mon = MONTHS[m[1]!.toLowerCase().slice(0, 3)];
    return mon ? iso(+m[3]!, mon, +m[2]!) : null;
  }
  if ((m = /^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(\d{4})$/.exec(s))) {
    const mon = MONTHS[m[2]!.toLowerCase().slice(0, 3)];
    return mon ? iso(+m[3]!, mon, +m[1]!) : null;
  }
  if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) return iso(+m[1]!, +m[2]!, +m[3]!);
  if (/^\d{5}(\.\d+)?$/.test(s)) return toIsoDate(Number(s));
  return null;
}
