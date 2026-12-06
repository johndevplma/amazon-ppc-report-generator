import { sql, type SQL } from 'drizzle-orm';
import type { PeriodCoverage, PeriodTotals, PeriodTotalsRow } from '../../shared/imports-api';
import type { Db } from '../env';

/** Over this many account ids the filter runs in JS instead of SQL (D1: 100 bound parameters per statement). */
const MAX_SQL_IDS = 90;

/**
 * Totals for one period summed per account x ASIN, plus per-account coverage. Pure SQL aggregation, two
 * statements run in parallel (drizzle's `db.batch` cannot bind raw `sql` with parameters). APR columns are
 * summed across the store's APR imports, BR columns come from the BR import, no-ads markers contribute no rows. Each period stands alone (never combined).
 * `accountIds` limits the result to those stores (an empty array returns nothing).
 */
export async function loadPeriodTotals(db: Db, periodId: number, accountIds?: number[]): Promise<PeriodTotals> {
  if (accountIds && accountIds.length === 0) return { rows: [], coverage: [] };
  const inSql = accountIds && accountIds.length <= MAX_SQL_IDS;
  const filter = (col: SQL): SQL =>
    inSql ? sql` AND ${col} IN (${sql.join(accountIds.map((id) => sql`${id}`), sql`, `)})` : sql``;

  const [rows, coverage] = await Promise.all([
    db.all<PeriodTotalsRow>(sql`
      SELECT imports.account_id AS accountId, import_totals.asin AS asin,
        sum(CASE WHEN imports.type = 'apr' THEN import_totals.spend_cents END) AS spendCents,
        sum(CASE WHEN imports.type = 'apr' THEN import_totals.ad_sales_cents END) AS adSalesCents,
        sum(CASE WHEN imports.type = 'apr' THEN import_totals.clicks END) AS clicks,
        sum(CASE WHEN imports.type = 'apr' THEN import_totals.impressions END) AS impressions,
        sum(CASE WHEN imports.type = 'br' THEN import_totals.sales_cents END) AS salesCents,
        sum(CASE WHEN imports.type = 'br' THEN import_totals.units END) AS units
      FROM import_totals JOIN imports ON imports.id = import_totals.import_id
      WHERE imports.period_id = ${periodId}${filter(sql`imports.account_id`)}
      GROUP BY imports.account_id, import_totals.asin
      ORDER BY imports.account_id, import_totals.asin`),
    db.all<Omit<PeriodCoverage, 'noAds' | 'hasBr'> & { noAds: number; hasBr: number }>(sql`
      SELECT account_id AS accountId,
        sum(type = 'apr') AS aprImportCount,
        min(CASE WHEN type = 'apr' THEN covered_start END) AS aprCoveredStart,
        max(CASE WHEN type = 'apr' THEN covered_end END) AS aprCoveredEnd,
        max(type = 'no_ads') AS noAds,
        max(type = 'br') AS hasBr
      FROM imports
      WHERE period_id = ${periodId}${filter(sql`account_id`)}
      GROUP BY account_id
      ORDER BY account_id`),
  ]);

  const keep = accountIds && !inSql ? new Set(accountIds) : null;
  return {
    rows: keep ? rows.filter((r) => keep.has(r.accountId)) : rows,
    coverage: coverage
      .filter((c) => !keep || keep.has(c.accountId))
      .map((c) => ({ ...c, noAds: Boolean(c.noAds), hasBr: Boolean(c.hasBr) })),
  };
}
