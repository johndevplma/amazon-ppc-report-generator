/**
 * buildReportInputs: the live ReportInputs of a report (see src/shared/reports/inputs.ts), built with cheap reads.
 *
 * Two parallel rounds, at most seven statements in all:
 *  1. in-scope listings with their latest master values (one SQL with window functions), the latest pricing (Buy Box
 *     and Our Price) per in-scope ASIN, the current campaign types (sheet order) and the import rows (coverage) of both
 *     periods for the in-scope stores;
 *  2. `loadPeriodTotals` for the current and the comparison period, limited to the in-scope stores, and (brand
 *     reports with excluded ASINs only) which excluded ASINs are catalog ASINs of another brand.
 * JS work is linear in the in-scope listings / imports / totals rows (no math: the browser runs computeReport).
 *
 * Scope: brand = every non-deleted listing of every non-deleted ASIN of the brand, any status, any (non-deleted)
 * account; store = every non-deleted listing of that account, across brands. Store membership comes only from listings.
 * A period with id null (deleted) contributes no totals and every in-scope store is 'missing' for it.
 */
import { sql, type SQL } from 'drizzle-orm';
import {
  REPORT_INPUTS_VERSION,
  type CoverageFile,
  type ReportBuyBox,
  type ReportCampaigns,
  type ReportInputs,
  type ReportListing,
  type ReportPeriodRef,
  type ReportScope,
  type ReportTotalsRow,
  type ReportType,
  type StoreCoverage,
} from '../../shared/reports';
import type { Db } from '../env';
import { loadPeriodTotals } from './period-totals';
import { alignCounts } from './sheet-sync';

export interface BuildReportInputsParams {
  type: ReportType;
  scope: ReportScope;
  period: ReportPeriodRef;
  /** null = comparison "None". */
  compare: ReportPeriodRef | null;
  generatedAt?: string;
}

/** Import warnings that flag a file as probably another store's (see src/shared/imports/analyze.ts). */
const WRONG_STORE_RE = /wrong store/i;

type Raw = Record<string, string | number | null>;

/** In-scope listings (alias l, joined to asins s and accounts a) as a WHERE fragment. */
function scopeWhere(scope: ReportScope): SQL {
  const base = sql`l.deleted_at IS NULL AND s.deleted_at IS NULL AND a.deleted_at IS NULL`;
  return scope.kind === 'brand' ? sql`${base} AND s.brand_id = ${scope.id}` : sql`${base} AND l.account_id = ${scope.id}`;
}

const latest = (table: string, cols: string) =>
  sql.raw(`SELECT listing_id, as_of, ${cols},
    ROW_NUMBER() OVER (PARTITION BY listing_id ORDER BY as_of DESC, id DESC) AS rn
  FROM ${table} WHERE listing_id IN (SELECT id FROM sl)`);

function listingsQuery(scope: ReportScope): SQL {
  return sql`
WITH
sl AS (
  SELECT l.id FROM listings l JOIN asins s ON s.id = l.asin_id JOIN accounts a ON a.id = l.account_id
  WHERE ${scopeWhere(scope)}
),
inv AS (${latest('listing_inventory', 'quantity')}),
camp AS (${latest('listing_campaign_counts', 'active, counts')}),
st AS (${latest('listing_status', 'status')})
SELECT l.id, l.account_id, a.name AS account_name, s.asin, s.description, b.name AS brand_name,
  st.status AS st_value, st.as_of AS st_as_of,
  inv.quantity AS i_quantity, inv.as_of AS i_as_of,
  camp.as_of AS c_as_of, camp.active AS c_active, camp.counts AS c_counts
FROM listings l
JOIN sl ON sl.id = l.id
JOIN accounts a ON a.id = l.account_id
JOIN asins s ON s.id = l.asin_id
JOIN brands b ON b.id = s.brand_id
LEFT JOIN st ON st.listing_id = l.id AND st.rn = 1
LEFT JOIN inv ON inv.listing_id = l.id AND inv.rn = 1
LEFT JOIN camp ON camp.listing_id = l.id AND camp.rn = 1
ORDER BY a.name COLLATE NOCASE, a.id, s.asin, l.id`;
}

function buyBoxQuery(scope: ReportScope): SQL {
  return sql`
WITH
sa AS (
  SELECT DISTINCT s.id, s.asin FROM listings l JOIN asins s ON s.id = l.asin_id JOIN accounts a ON a.id = l.account_id
  WHERE ${scopeWhere(scope)}
),
bb AS (
  SELECT asin_id, as_of, owner_account_id, owner_text, price_cents, sellers, our_price_cents,
    ROW_NUMBER() OVER (PARTITION BY asin_id ORDER BY as_of DESC, id DESC) AS rn
  FROM asin_buybox WHERE asin_id IN (SELECT id FROM sa)
)
SELECT sa.asin, bb.as_of, COALESCE(oa.name, bb.owner_text) AS owner_name, bb.price_cents, bb.sellers, bb.our_price_cents
FROM sa
LEFT JOIN bb ON bb.asin_id = sa.id AND bb.rn = 1
LEFT JOIN accounts oa ON oa.id = bb.owner_account_id`;
}

function importsQuery(scope: ReportScope, periodIds: number[]): SQL {
  const accountsSql =
    scope.kind === 'brand'
      ? sql`SELECT DISTINCT l.account_id FROM listings l JOIN asins s ON s.id = l.asin_id JOIN accounts a ON a.id = l.account_id WHERE ${scopeWhere(scope)}`
      : sql`SELECT ${scope.id}`;
  return sql`
SELECT period_id, account_id, type, filename, warnings, excluded_asins FROM imports
WHERE period_id IN (${sql.join(
    periodIds.map((id) => sql`${id}`),
    sql`, `,
  )}) AND account_id IN (${accountsSql})
ORDER BY id`;
}

function jsonStrings(s: unknown): string[] {
  if (typeof s !== 'string') return [];
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Brand reports: the excluded ASINs (of any import file) that are catalog ASINs of a different brand. They belong to
 * another brand's report, so they are not reported here. Unknown (non-catalog) ASINs are kept. One JSON parameter.
 */
async function otherBrandAsins(db: Db, scope: ReportScope, recs: ImportRaw[]): Promise<Set<string>> {
  if (scope.kind !== 'brand') return new Set();
  const excluded = new Set<string>();
  for (const r of recs) for (const a of jsonStrings(r.excluded_asins)) excluded.add(a.trim().toUpperCase());
  if (excluded.size === 0) return new Set();
  const rows = await db.all<{ asin: string }>(sql`
SELECT DISTINCT UPPER(asin) AS asin FROM asins
WHERE deleted_at IS NULL AND brand_id <> ${scope.id} AND UPPER(asin) IN (SELECT value FROM json_each(${JSON.stringify([...excluded])}))`);
  return new Set(rows.map((r) => String(r.asin)));
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function toListing(r: Raw, campaignTypes: string[]): ReportListing {
  const campaigns: ReportCampaigns | null =
    r.c_as_of == null ? null : { active: num(r.c_active), counts: alignCounts(r.c_counts, campaignTypes) };
  return {
    listingId: Number(r.id),
    accountId: Number(r.account_id),
    accountName: String(r.account_name),
    asin: String(r.asin).toUpperCase(),
    description: String(r.description ?? ''),
    brandName: String(r.brand_name),
    status: r.st_as_of == null ? null : str(r.st_value),
    inventory: r.i_as_of == null ? null : num(r.i_quantity),
    campaigns,
  };
}

interface ImportRaw {
  period_id: number;
  account_id: number;
  type: 'apr' | 'br' | 'no_ads';
  filename: string | null;
  warnings: string;
  excluded_asins: string;
}

/** Coverage of each in-scope store for one period (a null period id = deleted period: everything missing). */
function coverageFor(
  periodId: number | null,
  stores: Array<{ id: number; name: string }>,
  recs: ImportRaw[],
  dropExcluded: Set<string>,
): StoreCoverage[] {
  const by = new Map<number, ImportRaw[]>();
  if (periodId !== null) {
    for (const r of recs) {
      if (r.period_id !== periodId) continue;
      const list = by.get(r.account_id);
      if (list) list.push(r);
      else by.set(r.account_id, [r]);
    }
  }
  return stores.map((s) => {
    const mine = by.get(s.id) ?? [];
    const files: CoverageFile[] = [];
    let apr = false;
    let noAds = false;
    let br = false;
    for (const r of mine) {
      if (r.type === 'no_ads') {
        noAds = true;
        continue;
      }
      if (r.type === 'apr') apr = true;
      else br = true;
      const warnings = jsonStrings(r.warnings);
      files.push({
        type: r.type,
        filename: r.filename,
        excludedAsins: jsonStrings(r.excluded_asins).filter((a) => !dropExcluded.has(a.trim().toUpperCase())),
        wrongStore: warnings.some((w) => WRONG_STORE_RE.test(w)),
        warnings,
      });
    }
    return {
      accountId: s.id,
      accountName: s.name,
      apr: apr ? 'done' : noAds ? 'no_ads' : 'missing',
      br: br ? 'done' : 'missing',
      files,
    };
  });
}

/** Live ReportInputs for a report. See the file header for scope and query rules. */
export async function buildReportInputs(db: Db, p: BuildReportInputsParams): Promise<ReportInputs> {
  const periodIds = [p.period.id, p.compare?.id ?? null].filter((id): id is number => id !== null);

  const [listingRows, bbRows, typeRows, importRows] = await Promise.all([
    db.all<Raw>(listingsQuery(p.scope)),
    db.all<Raw>(buyBoxQuery(p.scope)),
    db.all<{ name: string }>(sql`SELECT name FROM campaign_types WHERE removed_at IS NULL ORDER BY position, id`),
    periodIds.length ? db.all<ImportRaw>(importsQuery(p.scope, periodIds)) : Promise.resolve([] as ImportRaw[]),
  ]);

  const campaignTypes = typeRows.map((t) => String(t.name));
  const listings = listingRows.map((r) => toListing(r, campaignTypes));

  // In-scope stores: those listing an in-scope ASIN (a store report always covers its own store).
  const stores: Array<{ id: number; name: string }> = [];
  const seen = new Set<number>();
  if (p.scope.kind === 'store') {
    seen.add(p.scope.id);
    stores.push({ id: p.scope.id, name: listings[0]?.accountName ?? p.scope.name });
  }
  for (const l of listings) {
    if (seen.has(l.accountId)) continue;
    seen.add(l.accountId);
    stores.push({ id: l.accountId, name: l.accountName });
  }
  const accountIds = stores.map((s) => s.id);

  const pairs = new Set(listings.map((l) => `${l.accountId}|${l.asin}`));
  const totalsFor = async (periodId: number | null | undefined): Promise<ReportTotalsRow[]> => {
    if (periodId === null || periodId === undefined || accountIds.length === 0) return [];
    const t = await loadPeriodTotals(db, periodId, accountIds);
    return t.rows
      .filter((r) => pairs.has(`${r.accountId}|${r.asin.toUpperCase()}`))
      .map((r) => ({
        accountId: r.accountId,
        asin: r.asin.toUpperCase(),
        spendCents: num(r.spendCents),
        adSalesCents: num(r.adSalesCents),
        clicks: num(r.clicks),
        impressions: num(r.impressions),
        salesCents: num(r.salesCents),
        units: num(r.units),
      }));
  };
  const [current, previous, dropExcluded] = await Promise.all([
    totalsFor(p.period.id),
    p.compare ? totalsFor(p.compare.id) : Promise.resolve([]),
    otherBrandAsins(db, p.scope, importRows),
  ]);

  const buyBox: Record<string, ReportBuyBox | null> = {};
  for (const r of bbRows) {
    const asin = String(r.asin).toUpperCase();
    buyBox[asin] =
      r.as_of == null
        ? null
        : {
            ownerName: str(r.owner_name),
            priceCents: num(r.price_cents),
            sellers: num(r.sellers),
            ourPriceCents: num(r.our_price_cents),
          };
  }

  return {
    version: REPORT_INPUTS_VERSION,
    type: p.type,
    scope: p.scope,
    period: p.period,
    compare: p.compare,
    generatedAt: p.generatedAt ?? new Date().toISOString(),
    campaignTypes,
    listings,
    buyBox,
    totals: { current, previous },
    coverage: {
      current: coverageFor(p.period.id, stores, importRows, dropExcluded),
      previous: p.compare ? coverageFor(p.compare.id, stores, importRows, dropExcluded) : [],
    },
  };
}
