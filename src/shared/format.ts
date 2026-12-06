/**
 * Display formatting shared by the SPA and the PDF renderer.
 * Rule: every missing / undefined / non-finite value displays as a single ASCII hyphen "-". Never "—".
 */
export const DASH = '-';

const money2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const int0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const num2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const ok = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** Dollars -> "$1,234.56", negative "-$26.99". */
export function formatMoney(dollars: number | null | undefined): string {
  if (!ok(dollars)) return DASH;
  const s = money2.format(Math.abs(dollars));
  return dollars < 0 && s !== '0.00' ? `-$${s}` : `$${s}`;
}

/** Integer cents -> "$1,234.56". */
export function formatCents(cents: number | null | undefined): string {
  return ok(cents) ? formatMoney(cents / 100) : DASH;
}

/** "18,077". */
export function formatInt(n: number | null | undefined): string {
  return ok(n) ? int0.format(n) : DASH;
}

/** Ratio as percent: 0.9774 -> "97.74%". */
export function formatPct(ratio: number | null | undefined): string {
  return ok(ratio) ? `${num2.format(ratio * 100)}%` : DASH;
}

/** Plain 2-decimal number (ROAS): "1.30". */
export function formatNum2(n: number | null | undefined): string {
  return ok(n) ? num2.format(n) : DASH;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-10-16" -> "Oct 16, 2026" (pure string math; no timezone shifts). */
export function formatDate(iso: string | null | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return DASH;
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number) as [number, number, number];
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/** "Oct 16, 2026 - Oct 29, 2026". */
export function formatPeriod(start: string, end: string): string {
  return `${formatDate(start)} - ${formatDate(end)}`;
}

/** ISO timestamp -> "Dec 6, 2026, 3:04 PM" in the viewer's locale/timezone. */
export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return DASH;
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(d);
}

/** Today's date in the viewer's local timezone as YYYY-MM-DD (default for as-of fields). */
export function todayLocalIso(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** "$12.34" / "12.34" / "1,234" -> cents; null when empty/invalid. */
export function parseMoneyToCents(input: string): number | null {
  const s = input.replace(/[$,\s]/g, '');
  if (!s || !/^-?\d+(\.\d{0,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}
