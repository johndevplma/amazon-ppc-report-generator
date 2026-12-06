import type { ListingRow } from '@shared/api-types';

/** Filter value for "no value" (blank status or PPC VA). */
export const NONE = '__none__';

export interface ListingFilters {
  /** Free text; matched (case-insensitive, substring) against ASIN, description, brand, store, PPC VA and status. */
  q: string;
  /** Selected values per filter; an empty list means "all". Values: brand id, store (account) id, lowercased PPC VA
   * text, lowercased status text, or NONE. */
  brands: string[];
  stores: string[];
  vas: string[];
  statuses: string[];
}

export interface FilterOption {
  value: string;
  label: string;
  count: number;
}

const key = (s: string | null | undefined) => (s ? s.trim().toLocaleLowerCase() : NONE);

export const brandValue = (r: ListingRow) => String(r.brandId);
export const storeValue = (r: ListingRow) => String(r.accountId);
export const vaValue = (r: ListingRow) => key(r.ppcVa?.name);
export const statusValue = (r: ListingRow) => key(r.status?.value);

/** The text the search box looks in. */
function haystack(r: ListingRow): string {
  return [r.asin, r.description, r.brandName, r.accountName, r.ppcVa?.name ?? '', r.status?.value ?? ''].join('\n').toLocaleLowerCase();
}

function within(selected: string[], value: string): boolean {
  return selected.length === 0 || selected.includes(value);
}

export function filterListings(rows: ListingRow[], f: ListingFilters): ListingRow[] {
  const q = f.q.trim().toLocaleLowerCase();
  return rows.filter(
    (r) =>
      within(f.brands, brandValue(r)) &&
      within(f.stores, storeValue(r)) &&
      within(f.vas, vaValue(r)) &&
      within(f.statuses, statusValue(r)) &&
      (!q || haystack(r).includes(q)),
  );
}

/** Distinct options of one filter with how many rows each has, sorted by label; the "none" option (if any) last. */
export function optionsOf(
  rows: ListingRow[],
  value: (r: ListingRow) => string,
  label: (r: ListingRow) => string | null | undefined,
  noneLabel: string,
): FilterOption[] {
  const m = new Map<string, FilterOption>();
  for (const r of rows) {
    const v = value(r);
    const o = m.get(v);
    if (o) o.count++;
    else
      m.set(v, {
        value: v,
        label: v === NONE ? noneLabel : (label(r) ?? '').trim() || noneLabel,
        count: 1,
      });
  }
  const opts = [...m.values()];
  return [
    ...opts.filter((o) => o.value !== NONE).sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })),
    ...opts.filter((o) => o.value === NONE),
  ];
}
