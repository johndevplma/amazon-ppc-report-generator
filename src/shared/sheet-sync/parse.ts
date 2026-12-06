/**
 * parseSheet(grids): validate the two tabs of the Campaign Tracker sheet into a `SheetSnapshot`.
 * Rules: .progress/sheet-sync-design.md section 2. Pure (no DOM / Worker APIs); used by the browser for both the
 * Google grids and an uploaded .xlsx export, and by the local seed. Any error blocks the whole sync; ALL errors are
 * reported, not just the first.
 */
import {
  MAX_CAMPAIGN_TYPES_FOR_PDF,
  MONITORING_TAB,
  PRICING_TAB,
  type ParseSheetResult,
  type SheetGrids,
  type SheetIssue,
  type SheetListing,
  type SheetPricing,
  type SheetTab,
} from './types';

// ---------------------------------------------------------------- helpers (exported for the Worker and tests)

/** Required headers of the PL ASINs Monitoring tab, as written in the sheet. */
export const MONITORING_HEADERS = {
  account: 'Account',
  asin: 'ASIN',
  description: 'Description',
  brand: 'Brand',
  status: 'Status',
  ppcVa: 'PPC VA',
  active: 'No. of active Campaigns',
  inventory: 'Total Inventory',
  notes: 'Notes',
} as const;

/** Required headers of the Pricing Position tab. */
export const PRICING_HEADERS = {
  asin: 'ASIN',
  sellers: 'No. of Sellers',
  owner: 'Current BB Owner',
  buyBoxPrice: 'Buy Box Price',
  ourPrice: 'Our Price',
} as const;

export const ASIN_PATTERN = /^[A-Z0-9]{10}$/;

/** Trim and collapse every run of whitespace (incl. newlines) to one space. */
export function collapseSpaces(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Header matching key: whitespace collapsed, case-insensitive. */
export function normalizeHeader(s: string): string {
  return asciiLower(collapseSpaces(s));
}

/**
 * Lowercase ASCII letters only. Used for every case-insensitive identity (stores, brands, campaign types) so the
 * browser, the Worker and SQLite's `lower()` (ASCII only) always agree.
 */
export function asciiLower(s: string): string {
  // Printable ASCII and spaces (the usual case): toLowerCase changes only A-Z there and is much cheaper.
  return /^[ -~\s]*$/.test(s) ? s.toLowerCase() : s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** Identity key of a store / brand / campaign type name. */
export function nameKey(s: string): string {
  return asciiLower(collapseSpaces(s));
}

const isNone = (s: string) => s === '' || s === '-';

/** Whole number >= 0 with optional thousands commas ("1,759"); '' / '-' -> null; anything else -> undefined. */
export function parseCount(raw: string): number | null | undefined {
  const s = raw.trim();
  if (isNone(s)) return null;
  if (!/^(\d{1,3}(,\d{3})+|\d+)$/.test(s)) return undefined;
  const n = Number(s.replace(/,/g, ''));
  return Number.isSafeInteger(n) ? n : undefined;
}

/**
 * US dollar amount -> integer cents ("$18.99", "18.99", "$1,234.50", "$0.00", "$5"); "$ -" / "$-" (Google's
 * Accounting format for zero, any spacing) -> 0; '' / '-' -> null; anything else (text such as "Deleted", negatives, more than 2 decimals) -> undefined.
 */
export function parseDollars(raw: string): number | null | undefined {
  const s = raw.trim();
  if (isNone(s)) return null;
  // Google's Accounting format shows zero as "$ -" (any spacing): that is $0.00, not "no value".
  if (/^\$\s*-$/.test(s)) return 0;
  const m = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return undefined;
  const cents = Number(m[1]!.replace(/,/g, '')) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : undefined;
}

/** Spreadsheet column letter of a 0-based index (0 -> A, 26 -> AA). */
export function columnLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Any 2D array of cell values (e.g. SheetJS `sheet_to_json(ws, { header: 1, raw: false, defval: '' })`) as strings. */
export function toGrid(rows: readonly (readonly unknown[] | null | undefined)[]): string[][] {
  return rows.map((r) => (r ?? []).map((v) => (v === null || v === undefined ? '' : String(v))));
}

// ---------------------------------------------------------------- header resolution

interface HeaderResult<K extends string> {
  cols: Record<K, number> | null;
  /** Header text as found per column index. */
  headers: string[];
}

function resolveHeaders<K extends string>(
  tab: SheetTab,
  grid: string[][],
  required: Record<K, string>,
  issues: SheetIssue[],
): HeaderResult<K> {
  const headers = (grid[0] ?? []).map((h) => h ?? '');
  if (grid.length === 0 || headers.every((h) => h.trim() === '')) {
    issues.push({
      tab,
      row: null,
      column: null,
      value: null,
      message: `The "${tab}" tab is empty: row 1 must hold the column headers.`,
    });
    return { cols: null, headers };
  }
  const byKey = new Map<string, number[]>();
  headers.forEach((h, i) => {
    const k = normalizeHeader(h);
    if (!k) return;
    const list = byKey.get(k);
    if (list) list.push(i);
    else byKey.set(k, [i]);
  });
  const cols = {} as Record<K, number>;
  let ok = true;
  for (const [key, label] of Object.entries(required) as [K, string][]) {
    const found = byKey.get(normalizeHeader(label)) ?? [];
    if (found.length === 0) {
      ok = false;
      issues.push({ tab, row: null, column: label, value: null, message: `Required column "${label}" is missing from row 1.` });
    } else if (found.length > 1) {
      ok = false;
      issues.push({
        tab,
        row: null,
        column: label,
        value: null,
        message: `Column "${label}" appears ${found.length} times in row 1 (columns ${found.map(columnLetter).join(', ')}); keep only one.`,
      });
    } else {
      cols[key] = found[0]!;
    }
  }
  return { cols: ok ? cols : null, headers };
}

// ---------------------------------------------------------------- parseSheet

const cell = (row: string[] | undefined, i: number) => String(row?.[i] ?? '');

export function parseSheet(grids: SheetGrids): ParseSheetResult {
  const errors: SheetIssue[] = [];
  const warnings: string[] = [];
  const monitoring = grids.monitoring ?? [];
  const pricing = grids.pricing ?? [];

  // ---- headers
  const mon = resolveHeaders(MONITORING_TAB, monitoring, MONITORING_HEADERS, errors);
  const pri = resolveHeaders(PRICING_TAB, pricing, PRICING_HEADERS, errors);

  // Campaign types: every column strictly between "No. of active Campaigns" and "Total Inventory".
  const campaignTypes: string[] = [];
  const typeCols: number[] = [];
  let typesOk = mon.cols !== null;
  if (mon.cols) {
    const from = mon.cols.active;
    const to = mon.cols.inventory;
    if (to <= from) {
      typesOk = false;
      errors.push({
        tab: MONITORING_TAB,
        row: null,
        column: MONITORING_HEADERS.inventory,
        value: null,
        message: `"Total Inventory" must be to the right of "No. of active Campaigns"; the campaign-type columns go between them.`,
      });
    } else if (to - from < 2) {
      typesOk = false;
      errors.push({
        tab: MONITORING_TAB,
        row: null,
        column: null,
        value: null,
        message: `No campaign-type columns: put at least one between "No. of active Campaigns" and "Total Inventory".`,
      });
    } else {
      const seen = new Map<string, number>();
      for (let i = from + 1; i < to; i++) {
        const name = collapseSpaces(mon.headers[i] ?? '');
        if (!name) {
          typesOk = false;
          errors.push({
            tab: MONITORING_TAB,
            row: null,
            column: `Column ${columnLetter(i)}`,
            value: '',
            message: `Column ${columnLetter(i)} is between "No. of active Campaigns" and "Total Inventory" but has no header: name the campaign type or remove the column.`,
          });
          continue;
        }
        const key = asciiLower(name);
        const first = seen.get(key);
        if (first !== undefined) {
          typesOk = false;
          errors.push({
            tab: MONITORING_TAB,
            row: null,
            column: name,
            value: name,
            message: `Campaign type "${name}" appears twice (columns ${columnLetter(first)} and ${columnLetter(i)}).`,
          });
          continue;
        }
        seen.set(key, i);
        campaignTypes.push(name);
        typeCols.push(i);
      }
    }
  }
  if (typesOk && campaignTypes.length > MAX_CAMPAIGN_TYPES_FOR_PDF) {
    warnings.push(
      `${campaignTypes.length} campaign types: the PDF tables are designed for up to ${MAX_CAMPAIGN_TYPES_FOR_PDF}`,
    );
  }

  if (!mon.cols || !typesOk || !pri.cols) return { ok: false, errors, warnings };
  const mc = mon.cols;
  const pc = pri.cols;

  // ---- PL ASINs Monitoring rows
  const listings: SheetListing[] = [];
  const stats = { monitoringRows: 0, skippedNoPpcVa: 0, pricingRows: 0 };
  /** Every ASIN on any PL row (with or without a PPC VA), for the pricing check. */
  const plAsins = new Set<string>();
  const pairs = new Map<string, number>();
  const storeSpelling = new Map<string, string>();
  const brandSpelling = new Map<string, string>();
  const asinInfo = new Map<string, { brand: string; brandRow: number; description: string; descRow: number | null }>();
  const requiredCols = [...Object.values(mc), ...typeCols];

  for (let r = 1; r < monitoring.length; r++) {
    const row = monitoring[r];
    const sheetRow = r + 1;
    const account = collapseSpaces(cell(row, mc.account));
    if (asciiLower(account) === 'total') break;
    if (requiredCols.every((i) => cell(row, i).trim() === '')) continue;
    stats.monitoringRows++;
    const asinRaw = cell(row, mc.asin).trim().toUpperCase();
    if (asinRaw) plAsins.add(asinRaw);
    const ppcVa = cell(row, mc.ppcVa).trim();
    if (!ppcVa) {
      stats.skippedNoPpcVa++;
      continue;
    }

    const before = errors.length;
    const err = (column: string, value: string, message: string) =>
      errors.push({ tab: MONITORING_TAB, row: sheetRow, column, value, message });

    if (!account) err(MONITORING_HEADERS.account, '', 'Account (store) is required.');
    if (!asinRaw) err(MONITORING_HEADERS.asin, '', 'ASIN is required.');
    else if (!ASIN_PATTERN.test(asinRaw)) {
      err(MONITORING_HEADERS.asin, cell(row, mc.asin).trim(), 'An ASIN is 10 letters or digits, e.g. B0XXXXXXXX.');
    }
    const brand = collapseSpaces(cell(row, mc.brand));
    if (!brand) err(MONITORING_HEADERS.brand, '', 'Brand is required.');
    const description = cell(row, mc.description).trim();
    const statusText = cell(row, mc.status).trim();

    const count = (col: number, label: string): number | null => {
      const raw = cell(row, col);
      const v = parseCount(raw);
      if (v === undefined) err(label, raw.trim(), `${label} must be a whole number (0 or more), or blank / "-".`);
      return v ?? null;
    };
    const activeCampaigns = count(mc.active, MONITORING_HEADERS.active);
    const campaignCounts = typeCols.map((col, i) => count(col, campaignTypes[i]!));
    const inventory = count(mc.inventory, MONITORING_HEADERS.inventory);
    const notes = cell(row, mc.notes).replace(/\r\n?/g, '\n').trim();

    if (errors.length > before) continue;

    // Cross-row checks (only for rows that are valid on their own).
    const storeKey = nameKey(account);
    const pairKey = `${storeKey}|${asinRaw}`;
    const firstPairRow = pairs.get(pairKey);
    if (firstPairRow !== undefined) {
      err(MONITORING_HEADERS.asin, asinRaw, `${asinRaw} is listed twice for the store "${account}" (first on row ${firstPairRow}).`);
      continue;
    }
    const info = asinInfo.get(asinRaw);
    let conflict = false;
    if (info) {
      if (nameKey(info.brand) !== nameKey(brand)) {
        err(
          MONITORING_HEADERS.brand,
          brand,
          `${asinRaw} has brand "${brand}" here but "${info.brand}" on row ${info.brandRow}; one ASIN has one brand.`,
        );
        conflict = true;
      }
      if (description && info.description && collapseSpaces(info.description) !== collapseSpaces(description)) {
        err(
          MONITORING_HEADERS.description,
          description,
          `${asinRaw} has a different description here than on row ${info.descRow}; one ASIN has one description.`,
        );
        conflict = true;
      }
    }
    if (conflict) continue;
    pairs.set(pairKey, sheetRow);
    if (!info) asinInfo.set(asinRaw, { brand, brandRow: sheetRow, description, descRow: description ? sheetRow : null });
    else if (!info.description && description) {
      info.description = description;
      info.descRow = sheetRow;
    }
    if (!storeSpelling.has(storeKey)) storeSpelling.set(storeKey, account);
    if (!brandSpelling.has(nameKey(brand))) brandSpelling.set(nameKey(brand), brand);

    listings.push({
      row: sheetRow,
      store: account,
      asin: asinRaw,
      description,
      brand,
      status: statusText || null,
      ppcVa,
      activeCampaigns,
      campaignCounts,
      inventory,
      notes,
    });
  }

  // One spelling per store / brand and one description per ASIN across rows (the first spelling, the text wins).
  for (const l of listings) {
    l.store = storeSpelling.get(nameKey(l.store)) ?? l.store;
    l.brand = brandSpelling.get(nameKey(l.brand)) ?? l.brand;
    l.description = asinInfo.get(l.asin)?.description ?? l.description;
  }
  const listedAsins = new Set(listings.map((l) => l.asin));

  // ---- Pricing Position rows
  const prices: SheetPricing[] = [];
  const pricingRowOf = new Map<string, number>();
  const pricingCols = Object.values(pc);
  for (let r = 1; r < pricing.length; r++) {
    const row = pricing[r];
    const sheetRow = r + 1;
    if (pricingCols.every((i) => cell(row, i).trim() === '')) continue;
    stats.pricingRows++;
    const before = errors.length;
    const err = (column: string, value: string, message: string) =>
      errors.push({ tab: PRICING_TAB, row: sheetRow, column, value, message });

    const asinCell = cell(row, pc.asin).trim();
    const asin = asinCell.toUpperCase();
    if (!asin) err(PRICING_HEADERS.asin, '', 'ASIN is required when the row has pricing.');
    else if (!ASIN_PATTERN.test(asin)) err(PRICING_HEADERS.asin, asinCell, 'An ASIN is 10 letters or digits, e.g. B0XXXXXXXX.');

    const sellersRaw = cell(row, pc.sellers);
    const sellers = parseCount(sellersRaw);
    if (sellers === undefined) {
      err(PRICING_HEADERS.sellers, sellersRaw.trim(), 'No. of Sellers must be a whole number (0 or more), or blank / "-".');
    }
    const money = (col: number, label: string) => {
      const raw = cell(row, col);
      const v = parseDollars(raw);
      if (v === undefined) err(label, raw.trim(), `${label} must be a dollar amount like $18.99, or blank / "-".`);
      return v ?? null;
    };
    const buyBoxPriceCents = money(pc.buyBoxPrice, PRICING_HEADERS.buyBoxPrice);
    const ourPriceCents = money(pc.ourPrice, PRICING_HEADERS.ourPrice);
    const owner = collapseSpaces(cell(row, pc.owner));

    if (asin && ASIN_PATTERN.test(asin)) {
      const first = pricingRowOf.get(asin);
      if (first !== undefined) {
        err(PRICING_HEADERS.asin, asin, `${asin} is on the Pricing Position tab twice (first on row ${first}).`);
      } else {
        pricingRowOf.set(asin, sheetRow);
        if (!plAsins.has(asin)) {
          err(PRICING_HEADERS.asin, asin, `${asin} is not in PL ASINs Monitoring.`);
        }
      }
    }
    if (errors.length > before) continue;
    // On PL rows, but only on rows without a PPC VA (or rows with their own errors): skipped silently.
    if (!listedAsins.has(asin)) continue;
    prices.push({
      row: sheetRow,
      asin,
      sellers: sellers ?? null,
      buyBoxOwner: owner || null,
      buyBoxPriceCents,
      ourPriceCents,
    });
  }

  if (errors.length > 0) return { ok: false, errors, warnings };
  return { ok: true, snapshot: { campaignTypes, listings, pricing: prices, stats }, warnings };
}
