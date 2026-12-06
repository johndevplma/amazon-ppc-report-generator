/**
 * computeReport(inputs) -> ReportModel: exactly the numbers (and display strings, via the cell
 * helpers below) that appear on the Summary screen and in the PDF. Pure; no DOM or Worker APIs.
 *
 * Decisions:
 *  - Per listing (account x ASIN) and period, a value missing from the totals is 0 when coverage
 *    says that file type was imported for the account (APR 'done' / 'no_ads', BR 'done'), and null
 *    (unknown, "-") when it is missing. compare = null makes every previous value null.
 *  - Per ASIN and overall: base values (cents, counts) are summed across listings first (present
 *    values only; all-missing stays null), then ratios are recomputed (see metrics.ts).
 *  - Table sums (inventory, campaigns, units, revenue) sum present values; all-missing -> null.
 *  - Campaign columns follow `inputs.campaignTypes` (the sheet's order); cells are aligned arrays.
 *  - Our Price, sellers and Buy Box come from the ASIN's latest pricing entry (sheet tab "Pricing Position") and are
 *    never summed.
 *  - Organic Revenue and TACoS combine BR and APR values. In each scope (overall cards, each ASIN's cards, the v1
 *    account-table Total row) they are null when some listing in the scope has one file type covered and the other
 *    missing (`BaseSums.mixed`); a `mixed_coverage` warning names the stores. Same-source metrics sum what is present.
 *  - Master data comes from the sheet sync and is treated as current: only missing values are flagged
 *    (`missing_master`, `missing_buybox`); there are no stale / later-dated warnings any more.
 */
import { DASH, formatCents, formatInt, formatPeriod } from '../format';
import {
  EMPTY_BASE,
  addBaseSums,
  computeMetricSet,
  isOneSided,
  organicFromBase,
  sumPresent,
  type BaseSums,
  type MetricSet,
} from '../metrics';
import type {
  CoverageFile,
  ReportInputs,
  ReportListing,
  ReportPeriodRef,
  ReportScope,
  ReportTotalsRow,
  ReportType,
  StoreCoverage,
} from './inputs';

/** Campaign counts aligned with `ReportModel.campaignTypes`. */
export type CampaignCells = (number | null)[];

/** One row of the v1 "Client Account Performance Summary" table. Money in cents. */
export interface AccountRow {
  listingId: number;
  accountId: number;
  accountName: string;
  inventory: number | null;
  activeCampaigns: number | null;
  campaigns: CampaignCells;
  totalRevenueCents: number | null;
  organicRevenueCents: number | null;
  adRevenueCents: number | null;
}
export type AccountTotals = Omit<AccountRow, 'listingId' | 'accountId' | 'accountName'>;
export interface AccountTable {
  rows: AccountRow[];
  total: AccountTotals;
}

/** One ASIN of the report (v1 per-ASIN block; also the per-ASIN numbers on the Summary screen). */
export interface AsinBlock {
  asin: string;
  description: string;
  brandName: string;
  metrics: MetricSet;
  accounts: AccountTable;
}

/** One row of the v2 ASIN table (an ASIN held by several accounts is one row). Money in cents. */
export interface AsinTableRow {
  asin: string;
  description: string;
  inventory: number | null;
  activeCampaigns: number | null;
  campaigns: CampaignCells;
  units: number | null;
  totalRevenueCents: number | null;
  sellers: number | null;
  buyBoxOwner: string | null;
  buyBoxPriceCents: number | null;
  ourPriceCents: number | null;
}
/** TOTAL row: sums only these columns (sellers, Buy Box and prices are not summed). */
export type AsinTableTotals = Pick<
  AsinTableRow,
  'inventory' | 'activeCampaigns' | 'campaigns' | 'units' | 'totalRevenueCents'
>;
export interface AsinTable {
  rows: AsinTableRow[];
  total: AsinTableTotals;
}

export type ReportWarningCode =
  | 'missing_file'
  | 'excluded_asins'
  | 'wrong_store'
  | 'import_warning'
  | 'missing_master'
  | 'missing_buybox'
  | 'mixed_coverage'
  | 'negative_organic';

export interface ReportWarning {
  code: ReportWarningCode;
  severity: 'warning' | 'info';
  message: string;
  /** Which period the warning is about, when it is period-specific. */
  side?: 'current' | 'previous';
  accountId?: number;
  listingId?: number;
  asin?: string;
}

export interface ReportModel {
  type: ReportType;
  scope: ReportScope;
  period: ReportPeriodRef;
  compare: ReportPeriodRef | null;
  generatedAt: string;
  /** Campaign types in the sheet's order; every campaign cell array is aligned with it. */
  campaignTypes: string[];
  /** "Oct 16, 2026 - Oct 29, 2026". */
  periodLabel: string;
  /** null when compare is None. */
  compareLabel: string | null;
  overall: MetricSet;
  /** One per in-scope ASIN, sorted by ASIN. */
  asins: AsinBlock[];
  /** v2 table, rows sorted by ASIN. */
  asinTable: AsinTable;
  warnings: ReportWarning[];
}

// ---------------------------------------------------------------- compute

type Side = 'current' | 'previous';

const norm = (asin: string) => asin.trim().toUpperCase();
const pairKey = (accountId: number, asin: string) => `${accountId}|${norm(asin)}`;

function listingBase(row: ReportTotalsRow | undefined, cov: StoreCoverage | undefined): BaseSums {
  const apr0 = cov?.apr === 'done' || cov?.apr === 'no_ads' ? 0 : null;
  const br0 = cov?.br === 'done' ? 0 : null;
  const b: BaseSums = {
    spendCents: row?.spendCents ?? apr0,
    adSalesCents: row?.adSalesCents ?? apr0,
    clicks: row?.clicks ?? apr0,
    impressions: row?.impressions ?? apr0,
    salesCents: row?.salesCents ?? br0,
    units: row?.units ?? br0,
  };
  if (isOneSided(b)) b.mixed = true;
  return b;
}

/** Totals rows summed per account x ASIN (defensive: the server should already send one per pair). */
function indexTotals(rows: ReportTotalsRow[]): Map<string, ReportTotalsRow> {
  const map = new Map<string, ReportTotalsRow>();
  for (const r of rows) {
    const key = pairKey(r.accountId, r.asin);
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...r, asin: norm(r.asin) });
      continue;
    }
    map.set(key, {
      ...prev,
      spendCents: sumPresent([prev.spendCents, r.spendCents]),
      adSalesCents: sumPresent([prev.adSalesCents, r.adSalesCents]),
      clicks: sumPresent([prev.clicks, r.clicks]),
      impressions: sumPresent([prev.impressions, r.impressions]),
      salesCents: sumPresent([prev.salesCents, r.salesCents]),
      units: sumPresent([prev.units, r.units]),
    });
  }
  return map;
}

function campaignCells(listings: ReportListing[], n: number): CampaignCells {
  return Array.from({ length: n }, (_, i) => sumPresent(listings.map((l) => l.campaigns?.counts[i])));
}

function sumCampaignCells(rows: CampaignCells[], n: number): CampaignCells {
  return Array.from({ length: n }, (_, i) => sumPresent(rows.map((r) => r[i])));
}

const byAccount = (a: ReportListing, b: ReportListing) =>
  a.accountName.localeCompare(b.accountName) || a.accountId - b.accountId;

export function computeReport(inputs: ReportInputs): ReportModel {
  const nTypes = inputs.campaignTypes.length;
  const hasCompare = inputs.compare !== null;
  const totals: Record<Side, Map<string, ReportTotalsRow>> = {
    current: indexTotals(inputs.totals.current),
    previous: hasCompare ? indexTotals(inputs.totals.previous) : new Map(),
  };
  const coverage: Record<Side, Map<number, StoreCoverage>> = {
    current: new Map(inputs.coverage.current.map((c) => [c.accountId, c])),
    previous: hasCompare ? new Map(inputs.coverage.previous.map((c) => [c.accountId, c])) : new Map(),
  };

  const base = (l: ReportListing, side: Side): BaseSums | null => {
    if (side === 'previous' && !hasCompare) return null;
    return listingBase(totals[side].get(pairKey(l.accountId, l.asin)), coverage[side].get(l.accountId));
  };

  // Group in-scope listings by ASIN.
  const byAsin = new Map<string, ReportListing[]>();
  for (const l of inputs.listings) {
    const key = norm(l.asin);
    const list = byAsin.get(key);
    if (list) list.push(l);
    else byAsin.set(key, [l]);
  }
  const asinKeys = [...byAsin.keys()].sort();

  const asins: AsinBlock[] = [];
  const tableRows: AsinTableRow[] = [];
  const asinCurrent: BaseSums[] = [];
  const asinPrevious: BaseSums[] = [];

  for (const asin of asinKeys) {
    const listings = [...byAsin.get(asin)!].sort(byAccount);
    const cur = addBaseSums(listings.map((l) => base(l, 'current') ?? EMPTY_BASE));
    const prev = hasCompare ? addBaseSums(listings.map((l) => base(l, 'previous') ?? EMPTY_BASE)) : null;
    asinCurrent.push(cur);
    if (prev) asinPrevious.push(prev);

    const rows: AccountRow[] = listings.map((l) => {
      const b = base(l, 'current') ?? EMPTY_BASE;
      return {
        listingId: l.listingId,
        accountId: l.accountId,
        accountName: l.accountName,
        inventory: l.inventory,
        activeCampaigns: l.campaigns?.active ?? null,
        campaigns: campaignCells([l], nTypes),
        totalRevenueCents: b.salesCents,
        organicRevenueCents: organicFromBase(b),
        adRevenueCents: b.adSalesCents,
      };
    });
    const first = listings[0]!;
    asins.push({
      asin,
      description: first.description,
      brandName: first.brandName,
      metrics: computeMetricSet(cur, prev),
      accounts: {
        rows,
        total: {
          inventory: sumPresent(rows.map((r) => r.inventory)),
          activeCampaigns: sumPresent(rows.map((r) => r.activeCampaigns)),
          campaigns: sumCampaignCells(rows.map((r) => r.campaigns), nTypes),
          totalRevenueCents: sumPresent(rows.map((r) => r.totalRevenueCents)),
          // Same as the ASIN's organic card: total sales minus total ad sales; null when the stores' coverage is mixed.
          organicRevenueCents: organicFromBase(cur),
          adRevenueCents: sumPresent(rows.map((r) => r.adRevenueCents)),
        },
      },
    });

    const bb = inputs.buyBox[asin] ?? null;
    tableRows.push({
      asin,
      description: first.description,
      inventory: sumPresent(listings.map((l) => l.inventory)),
      activeCampaigns: sumPresent(listings.map((l) => l.campaigns?.active)),
      campaigns: campaignCells(listings, nTypes),
      units: cur.units,
      totalRevenueCents: cur.salesCents,
      sellers: bb?.sellers ?? null,
      buyBoxOwner: bb?.ownerName ?? null,
      buyBoxPriceCents: bb?.priceCents ?? null,
      ourPriceCents: bb?.ourPriceCents ?? null,
    });
  }

  const overall = computeMetricSet(addBaseSums(asinCurrent), hasCompare ? addBaseSums(asinPrevious) : null);

  const model: ReportModel = {
    type: inputs.type,
    scope: inputs.scope,
    period: inputs.period,
    compare: inputs.compare,
    generatedAt: inputs.generatedAt,
    campaignTypes: [...inputs.campaignTypes],
    periodLabel: formatPeriod(inputs.period.start, inputs.period.end),
    compareLabel: inputs.compare ? formatPeriod(inputs.compare.start, inputs.compare.end) : null,
    overall,
    asins,
    asinTable: {
      rows: tableRows,
      total: {
        inventory: sumPresent(tableRows.map((r) => r.inventory)),
        activeCampaigns: sumPresent(tableRows.map((r) => r.activeCampaigns)),
        campaigns: sumCampaignCells(tableRows.map((r) => r.campaigns), nTypes),
        units: sumPresent(tableRows.map((r) => r.units)),
        totalRevenueCents: sumPresent(tableRows.map((r) => r.totalRevenueCents)),
      },
    },
    warnings: [],
  };
  model.warnings = buildWarnings(inputs, model, byAsin, base);
  return model;
}

// ---------------------------------------------------------------- warnings

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Import warnings already shown by a structured flag (excluded ASINs, wrong store) are left out. */
const EXCLUDED_WARNING_RE = /listed under this store/i;
const WRONG_STORE_WARNING_RE = /wrong store/i;

/** A file's import warnings minus those the excluded-ASIN and wrong-store flags already show. */
export function otherImportWarnings(f: CoverageFile): string[] {
  return f.warnings.filter((w) => !EXCLUDED_WARNING_RE.test(w) && !WRONG_STORE_WARNING_RE.test(w));
}

function buildWarnings(
  inputs: ReportInputs,
  model: ReportModel,
  byAsin: Map<string, ReportListing[]>,
  base: (l: ReportListing, side: Side) => BaseSums | null,
): ReportWarning[] {
  const out: ReportWarning[] = [];

  // Files per store and period.
  const sides: Array<[Side, StoreCoverage[], string]> = [['current', inputs.coverage.current, model.periodLabel]];
  if (inputs.compare && model.compareLabel) sides.push(['previous', inputs.coverage.previous, model.compareLabel]);
  const accounts = new Map<number, string>();
  for (const l of inputs.listings) accounts.set(l.accountId, l.accountName);
  for (const [side, list, label] of sides) {
    const which = side === 'current' ? 'report period' : 'comparison period';
    const covered = new Map(list.map((c) => [c.accountId, c]));
    // Accounts holding in-scope listings but absent from coverage count as missing both files.
    const all: StoreCoverage[] = [...list];
    for (const [accountId, accountName] of accounts) {
      if (!covered.has(accountId)) all.push({ accountId, accountName, apr: 'missing', br: 'missing', files: [] });
    }
    all.sort((a, b) => a.accountName.localeCompare(b.accountName) || a.accountId - b.accountId);
    for (const c of all) {
      const missing = [c.apr === 'missing' ? 'APR' : null, c.br === 'missing' ? 'BR' : null].filter(Boolean);
      if (missing.length > 0) {
        out.push({
          code: 'missing_file',
          severity: 'warning',
          side,
          accountId: c.accountId,
          message: `${c.accountName}: ${missing.join(' and ')} ${missing.length > 1 ? 'files' : 'file'} missing for the ${which} (${label}).`,
        });
      }
      for (const f of c.files) {
        const kind = f.type.toUpperCase();
        if (f.wrongStore) {
          out.push({
            code: 'wrong_store',
            severity: 'warning',
            side,
            accountId: c.accountId,
            message: `${c.accountName}: the ${kind} file${f.filename ? ` "${f.filename}"` : ''} for the ${which} may belong to another store.`,
          });
        }
        if (f.excludedAsins.length > 0) {
          out.push({
            code: 'excluded_asins',
            severity: 'warning',
            side,
            accountId: c.accountId,
            message: `${c.accountName}: ${plural(f.excludedAsins.length, 'ASIN')} in the ${kind} file for the ${which} ${f.excludedAsins.length === 1 ? 'is' : 'are'} not listed under this store and ${f.excludedAsins.length === 1 ? 'was' : 'were'} excluded: ${f.excludedAsins.join(', ')}.`,
          });
        }
        for (const w of otherImportWarnings(f)) {
          out.push({
            code: 'import_warning',
            severity: 'info',
            side,
            accountId: c.accountId,
            message: `${c.accountName} (${kind}, ${which}): ${w}`,
          });
        }
      }
    }
  }

  // Stores with only one of the two files: organic revenue and TACoS are not shown (see the file header).
  for (const [side, , label] of sides) {
    const which = side === 'current' ? 'report period' : 'comparison period';
    const oneSided = new Map<number, string>();
    for (const l of [...inputs.listings].sort(byAccount)) {
      if (oneSided.has(l.accountId)) continue;
      const b = base(l, side);
      if (!b?.mixed) continue;
      const hasBr = b.salesCents !== null || b.units !== null;
      oneSided.set(l.accountId, `${l.accountName} (${hasBr ? 'BR but no APR' : 'APR but no BR'})`);
    }
    if (oneSided.size > 0) {
      const n = oneSided.size;
      out.push({
        code: 'mixed_coverage',
        severity: 'warning',
        side,
        message: `Organic revenue and TACoS show "-" for the ${which} (${label}): ${[...oneSided.values()].join(', ')} ${n === 1 ? 'has' : 'have'} only one of the two files, so sales and ad sales would come from different stores. Total revenue and units sum the stores with a BR; ad metrics sum the stores with an APR.`,
      });
    }
  }

  // Master data per listing: only missing values (sheet data is treated as current).
  for (const asin of [...byAsin.keys()].sort()) {
    for (const l of [...byAsin.get(asin)!].sort(byAccount)) {
      const facts: Array<[string, unknown]> = [
        ['status', l.status],
        ['inventory', l.inventory],
        ['campaigns', l.campaigns],
      ];
      const missing = facts.filter(([, v]) => v === null || v === undefined).map(([name]) => name);
      if (missing.length > 0) {
        out.push({
          code: 'missing_master',
          severity: 'warning',
          accountId: l.accountId,
          listingId: l.listingId,
          asin,
          message: `${asin} at ${l.accountName}: no ${missing.join(', ')} value in the sheet.`,
        });
      }
    }
    if (!inputs.buyBox[asin]) {
      out.push({ code: 'missing_buybox', severity: 'warning', asin, message: `${asin}: no pricing (Buy Box) entry in the sheet yet.` });
    }
  }

  // Negative organic revenue (shown as is, but flagged).
  const neg = model.overall.organicRevenue.current;
  if (neg !== null && neg < 0) {
    out.push({
      code: 'negative_organic',
      severity: 'warning',
      side: 'current',
      message: `Overall organic revenue is negative (${formatCents(neg)}): ad revenue exceeds total revenue.`,
    });
  }
  for (const a of model.asins) {
    const v = a.metrics.organicRevenue.current;
    if (v !== null && v < 0) {
      out.push({
        code: 'negative_organic',
        severity: 'warning',
        side: 'current',
        asin: a.asin,
        message: `${a.asin}: organic revenue is negative (${formatCents(v)}): ad revenue exceeds total revenue.`,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- table cells (display strings)

/** v1 account table headers: Client Account, Inventory, Active Campaigns, ...campaign types, revenues. */
export function accountTableHeaders(model: Pick<ReportModel, 'campaignTypes'>): string[] {
  return [
    'Client Account',
    'Inventory',
    'Active Campaigns',
    ...model.campaignTypes,
    'Total Revenue',
    'Organic Revenue',
    'Ad Revenue',
  ];
}

/** v2 ASIN table headers: ASIN, Inventory, Active Campaigns, ...campaign types, units, revenue, pricing. */
export function asinTableHeaders(model: Pick<ReportModel, 'campaignTypes'>): string[] {
  return [
    'ASIN',
    'Inventory',
    'Active Campaigns',
    ...model.campaignTypes,
    'Units Sold',
    'Total Revenue',
    'No. of Sellers',
    'Current Buy Box Owner',
    'Buy Box Price',
    'Our Price',
  ];
}

export interface TableCells {
  header: readonly string[];
  rows: string[][];
  /** Totals row; its first cell is the label ("Total" in v1, "TOTAL" in v2). */
  total: string[];
}

function accountCells(label: string, r: AccountTotals, nTypes: number): string[] {
  return [
    label,
    formatInt(r.inventory),
    formatInt(r.activeCampaigns),
    ...Array.from({ length: nTypes }, (_, i) => formatInt(r.campaigns[i] ?? null)),
    formatCents(r.totalRevenueCents),
    formatCents(r.organicRevenueCents),
    formatCents(r.adRevenueCents),
  ];
}

/** Display strings of a v1 account table (one ASIN block of `model`), in header order. */
export function accountTableCells(model: Pick<ReportModel, 'campaignTypes'>, table: AccountTable): TableCells {
  const n = model.campaignTypes.length;
  return {
    header: accountTableHeaders(model),
    rows: table.rows.map((r) => accountCells(r.accountName, r, n)),
    total: accountCells('Total', table.total, n),
  };
}

/** Display strings of the model's v2 ASIN table, in header order. The TOTAL row leaves the last 4 cells blank. */
export function asinTableCells(model: Pick<ReportModel, 'campaignTypes' | 'asinTable'>): TableCells {
  const table = model.asinTable;
  const n = model.campaignTypes.length;
  const sums = (label: string, r: AsinTableTotals) => [
    label,
    formatInt(r.inventory),
    formatInt(r.activeCampaigns),
    ...Array.from({ length: n }, (_, i) => formatInt(r.campaigns[i] ?? null)),
    formatInt(r.units),
    formatCents(r.totalRevenueCents),
  ];
  return {
    header: asinTableHeaders(model),
    rows: table.rows.map((r) => [
      ...sums(r.asin, r),
      formatInt(r.sellers),
      r.buyBoxOwner?.trim() ? r.buyBoxOwner.trim() : DASH,
      formatCents(r.buyBoxPriceCents),
      formatCents(r.ourPriceCents),
    ]),
    total: [...sums('TOTAL', table.total), '', '', '', ''],
  };
}
