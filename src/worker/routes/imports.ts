/**
 * Imports API: APR / BR uploads and "No ads" markers per store (account) and period.
 * Types: src/shared/imports-api.ts. Errors: `{ error: { code, message, details? } }` (lib/http.ts).
 *
 * The browser parses the files and sends only aggregated totals per ASIN; raw files are never stored.
 *
 * Endpoints (all need a signed-in user, any role; unsafe methods need the CSRF header):
 *
 *   GET    /api/periods                                         -> { items: PeriodListItem[] } (newest first)
 *   POST   /api/periods  CreatePeriodRequest                    -> 201 Period
 *            400 invalid dates / start > end; 409 code 'conflict' when the exact same range exists.
 *   GET    /api/periods/:id                                     -> Period
 *   GET    /api/periods/:id/checklist                           -> PeriodChecklist
 *   DELETE /api/periods/:id                                     -> DeletePeriodResponse (period, imports, totals; audited)
 *
 *   POST   /api/periods/:id/accounts/:accountId/imports  SaveImportsRequest   -> 201 SaveImportsResponse
 *   POST   /api/periods/:id/accounts/:accountId/no-ads   MarkNoAdsRequest     -> 201 SaveImportsResponse
 *   DELETE /api/periods/:id/accounts/:accountId/imports                      -> DeleteImportsResponse (all of the store's imports)
 *   DELETE /api/imports/:id                                                  -> DeleteImportsResponse (one file or the no-ads marker)
 *
 * Save rules (POST .../imports and .../no-ads):
 *  - 404 when the period or the (non-deleted) account does not exist; 409 `store_inactive` when the store is no
 *    longer in the sheet (inactive since a sheet sync). Its existing imports still show and can be deleted.
 *  - 400 `bad_request` when: the body is invalid (zod; APR needs spendCents/adSalesCents/clicks/impressions, BR needs
 *    salesCents/units, all non-negative integers; <= 500 ASINs per file, no duplicate ASIN in a file;
 *    usedRowCount <= rowCount); an APR has no covered dates or they lie outside the period (also for BR covered dates
 *    when sent); two APR files of the request overlap each other or the request has two BR files;
 *    a total is for an ASIN not listed under the store (`details.unlistedAsins`); a `replaces` id is not an import
 *    of this period + store, or is not actually replaced by this save (`details.replaces`).
 *  - What replaces what (each needs confirmation):
 *      new APR      replaces existing APRs whose covered dates overlap it, and the no-ads marker;
 *                   non-overlapping APRs are kept and their totals add together;
 *      new BR       replaces the existing BR;
 *      new no-ads   replaces every existing APR and an existing no-ads marker.
 *    If any import that would be replaced is not in `replaces`: 409 code `needs_confirmation`,
 *    `details: ReplaceConflictDetails` listing all of them, nothing written. Resend with their ids in `replaces`.
 *  - One D1 batch, all-or-nothing: a guard, the deletes of replaced imports (and their totals), each new import row,
 *    its totals and the audit rows. The guard aborts the batch when another save for the same period + store landed
 *    after we read, or a replaced import is already gone (also checked before the batch): 409 code `stale` (reload and retry).
 *  - New import ids are linked to their totals inside the batch with `(SELECT max(id) FROM imports)` right after each
 *    import INSERT: the batch is one SQLite transaction, writes are serialized, and AUTOINCREMENT gives the new row the
 *    highest id, so no id is pre-allocated and no race exists. Totals go in as JSON through `json_each` (1 bound
 *    parameter per statement), TOTALS_PER_STATEMENT rows per statement.
 *
 * Deletes: any user. Deleting a store's imports when it has none returns 200 with `deletedImportIds: []`.
 * Store and period deletes remove exactly the imports they read (by id) and start their batch with
 * `sameImportsGuard`: if an import of that scope was added or removed since the read, nothing is deleted and the
 * response is 409 `stale` (404 if the period itself is gone). A single-file delete of an import that is already gone
 * (e.g. two concurrent deletes) is a 404 with no audit row. A save into a period deleted meanwhile is 409 `stale`.
 * Deleting a period sets reports.period_id to NULL (FK); finalized reports keep their frozen numbers. Each removed import gets an `import` delete audit row with what was removed; a period delete
 * also gets a `period` delete row. Draft reports read current totals, so they recalculate.
 */
import { and, asc, eq, getTableColumns, inArray, isNull, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  IMPORT_LIMITS,
  type AprTotal,
  type BrTotal,
  type ChecklistRow,
  type ChecklistStatus,
  type DeleteImportsResponse,
  type ImportSummary,
  type ImportType,
  type ReplaceConflictDetails,
  type ReplaceReason,
  type SaveImportsResponse,
} from '../../shared/imports-api';
import { accounts, asins, auditLog, imports, importTotals, listings, periods, users } from '../db/schema';
import type { AppEnv, Db } from '../env';
import { auditInserts, type AuditEntry } from '../lib/audit';
import { ApiError, badRequest, body, idParam, isoDate, notFound } from '../lib/http';

/** Totals rows per INSERT statement (JSON in one bound parameter, expanded by json_each). */
export const TOTALS_PER_STATEMENT = 200;

// ---------------------------------------------------------------- reading

const importColumns = {
  ...getTableColumns(imports),
  uploaderName: users.name,
  uploaderEmail: users.email,
};

type ImportRecord = typeof imports.$inferSelect & { uploaderName: string | null; uploaderEmail: string | null };

function selectImports(db: Db) {
  return db.select(importColumns).from(imports).leftJoin(users, eq(users.id, imports.uploadedBy));
}

function jsonStrings(s: string): string[] {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function toSummary(r: ImportRecord): ImportSummary {
  return {
    id: r.id,
    type: r.type,
    filename: r.filename,
    uploadedBy:
      r.uploadedBy !== null && r.uploaderEmail !== null
        ? { id: r.uploadedBy, name: r.uploaderName, email: r.uploaderEmail }
        : null,
    uploadedAt: r.uploadedAt,
    coveredStart: r.coveredStart,
    coveredEnd: r.coveredEnd,
    rowCount: r.rowCount,
    usedRowCount: r.usedRowCount,
    warnings: jsonStrings(r.warnings),
    excludedAsins: jsonStrings(r.excludedAsins),
  };
}

function buildRow(
  account: { id: number; name: string; inactiveAt: string | null },
  listedAsins: string[],
  recs: ImportRecord[],
): ChecklistRow {
  const sums = recs.map(toSummary);
  const apr = sums.filter((s) => s.type === 'apr');
  const br = sums.filter((s) => s.type === 'br').at(-1) ?? null;
  const noAds = sums.filter((s) => s.type === 'no_ads').at(-1) ?? null;
  const aprOk = apr.length > 0 || noAds !== null;
  const brOk = br !== null;
  let status: ChecklistStatus;
  if (aprOk && brOk) status = sums.some((s) => s.warnings.length > 0) ? 'warning' : 'done';
  else status = aprOk || brOk ? 'partial' : 'missing';
  return {
    accountId: account.id,
    accountName: account.name,
    inactive: account.inactiveAt !== null,
    listedAsins,
    apr,
    br,
    noAds,
    status,
  };
}

/** "Done" for the header counts: APR side (files or no-ads) and BR present; warnings do not block. */
export const isDone = (row: ChecklistRow) => row.status === 'done' || row.status === 'warning';

/**
 * Checklist rows of a period (or just one store's): every active store, plus inactive stores (no longer in the sheet)
 * that have imports in the period. Three reads in one round trip.
 */
export async function loadChecklistRows(db: Db, periodId: number, accountId?: number): Promise<ChecklistRow[]> {
  const [accs, listed, recs] = await db.batch([
    db
      .select({ id: accounts.id, name: accounts.name, inactiveAt: accounts.inactiveAt })
      .from(accounts)
      .where(and(isNull(accounts.deletedAt), accountId === undefined ? undefined : eq(accounts.id, accountId)))
      .orderBy(sql`${accounts.name} collate nocase`, asc(accounts.id)),
    db
      .select({ accountId: listings.accountId, asin: asins.asin })
      .from(listings)
      .innerJoin(asins, eq(asins.id, listings.asinId))
      .where(
        and(
          isNull(listings.deletedAt),
          isNull(asins.deletedAt),
          accountId === undefined ? undefined : eq(listings.accountId, accountId),
        ),
      )
      .orderBy(asc(asins.asin)),
    selectImports(db)
      .where(and(eq(imports.periodId, periodId), accountId === undefined ? undefined : eq(imports.accountId, accountId)))
      .orderBy(asc(imports.id)),
  ]);
  const asinsBy = new Map<number, string[]>();
  for (const l of listed) {
    const list = asinsBy.get(l.accountId) ?? [];
    list.push(l.asin.toUpperCase());
    asinsBy.set(l.accountId, list);
  }
  const recsBy = new Map<number, ImportRecord[]>();
  for (const r of recs) {
    const list = recsBy.get(r.accountId) ?? [];
    list.push(r);
    recsBy.set(r.accountId, list);
  }
  return accs
    .filter((a) => a.inactiveAt === null || accountId !== undefined || recsBy.has(a.id))
    .map((a) => buildRow(a, asinsBy.get(a.id) ?? [], recsBy.get(a.id) ?? []));
}

export async function loadRow(db: Db, periodId: number, accountId: number): Promise<ChecklistRow | null> {
  return (await loadChecklistRows(db, periodId, accountId))[0] ?? null;
}

// ---------------------------------------------------------------- shared statement builders

function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Delete imports by id together with their totals (ids chunked under the bound-parameter limit). */
export function deleteImportStatements(db: Db, ids: number[]) {
  return chunk(ids, 90).flatMap((part) => [
    db.delete(importTotals).where(inArray(importTotals.importId, part)),
    db.delete(imports).where(inArray(imports.id, part)),
  ]);
}

/** What an `import` audit row records about an import. */
export function importAuditValue(
  r: Pick<ImportRecord, 'periodId' | 'accountId' | 'type' | 'filename' | 'coveredStart' | 'coveredEnd' | 'rowCount' | 'usedRowCount'>,
  extra: Record<string, unknown> = {},
) {
  return {
    periodId: r.periodId,
    accountId: r.accountId,
    type: r.type,
    filename: r.filename,
    coveredStart: r.coveredStart,
    coveredEnd: r.coveredEnd,
    rowCount: r.rowCount,
    usedRowCount: r.usedRowCount,
    ...extra,
  };
}

/** Number of totals rows per import, for audit summaries. */
async function totalsCounts(db: Db, ids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (const part of chunk(ids, 90)) {
    const rows = await db
      .select({ importId: importTotals.importId, n: sql<number>`count(*)` })
      .from(importTotals)
      .where(inArray(importTotals.importId, part))
      .groupBy(importTotals.importId);
    for (const r of rows) out.set(r.importId, r.n);
  }
  return out;
}

export async function deleteAuditEntries(
  db: Db,
  recs: Array<ImportRecord & { accountName?: string }>,
  reason: string,
): Promise<AuditEntry[]> {
  const counts = await totalsCounts(
    db,
    recs.map((r) => r.id),
  );
  return recs.map((r) => ({
    action: 'delete',
    entity: 'import',
    entityId: r.id,
    oldValue: importAuditValue(r, { accountName: r.accountName, asinCount: counts.get(r.id) ?? 0 }),
    newValue: { reason },
  }));
}

// ---------------------------------------------------------------- validation

const nonNeg = z.int('Use a whole number').min(0, 'Must not be negative');
const asin = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9]{10}$/, 'An ASIN is 10 letters or digits'));
const date = isoDate.refine((s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}, 'Not a real date');

const aprTotal = z.strictObject({ asin, spendCents: nonNeg, adSalesCents: nonNeg, clicks: nonNeg, impressions: nonNeg });
const brTotal = z.strictObject({ asin, salesCents: nonNeg, units: nonNeg });

const fileBase = {
  filename: z.string().trim().min(1, 'Filename is required').max(IMPORT_LIMITS.maxFilenameLength),
  rowCount: nonNeg,
  usedRowCount: nonNeg,
  warnings: z.array(z.string().max(IMPORT_LIMITS.maxWarningLength)).max(IMPORT_LIMITS.maxWarningsPerFile),
  excludedAsins: z.array(z.string().trim().max(40)).max(IMPORT_LIMITS.maxExcludedAsinsPerFile),
};

const aprFile = z.strictObject({
  type: z.literal('apr'),
  ...fileBase,
  coveredStart: date,
  coveredEnd: date,
  totals: z.array(aprTotal).min(1, 'An APR file needs at least one ASIN total').max(IMPORT_LIMITS.maxAsinsPerFile),
});
const brFile = z.strictObject({
  type: z.literal('br'),
  ...fileBase,
  coveredStart: date.nullish(),
  coveredEnd: date.nullish(),
  totals: z.array(brTotal).min(1, 'A BR file needs at least one ASIN total').max(IMPORT_LIMITS.maxAsinsPerFile),
});

const replaces = z.array(z.int().positive()).max(IMPORT_LIMITS.maxReplaces).default([]);

const saveSchema = z.object({
  files: z
    .array(
      z
        .discriminatedUnion('type', [aprFile, brFile])
        .refine((f) => f.usedRowCount <= f.rowCount, 'usedRowCount must not exceed rowCount')
        .refine((f) => (f.coveredStart == null) === (f.coveredEnd == null), 'Send both covered dates or neither')
        .refine((f) => f.coveredStart == null || f.coveredEnd == null || f.coveredStart <= f.coveredEnd, 'Covered start is after covered end')
        .refine((f) => new Set(f.totals.map((t) => t.asin)).size === f.totals.length, 'An ASIN appears twice in one file'),
    )
    .min(1, 'Send at least one file')
    .max(IMPORT_LIMITS.maxFilesPerSave),
  replaces,
});

const noAdsSchema = z.object({ replaces });

// ---------------------------------------------------------------- saving

/** A new import to write (a parsed file or a no-ads marker). */
interface NewImport {
  type: ImportType;
  filename: string | null;
  coveredStart: string | null;
  coveredEnd: string | null;
  rowCount: number;
  usedRowCount: number;
  warnings: string[];
  excludedAsins: string[];
  totals: AprTotal[] | BrTotal[];
}

const overlaps = (a: { coveredStart: string | null; coveredEnd: string | null }, b: { coveredStart: string | null; coveredEnd: string | null }) =>
  // An APR without covered dates (should not exist) is treated as overlapping everything.
  !a.coveredStart || !a.coveredEnd || !b.coveredStart || !b.coveredEnd
    ? true
    : a.coveredStart <= b.coveredEnd && b.coveredStart <= a.coveredEnd;

/** Why `existing` would be replaced by `n`, or null when both stay. */
function replaceReason(existing: ImportRecord, n: NewImport): ReplaceReason | null {
  if (n.type === 'apr') {
    if (existing.type === 'apr' && overlaps(existing, n)) return 'apr_overlap';
    if (existing.type === 'no_ads') return 'no_ads_exists';
  } else if (n.type === 'br') {
    if (existing.type === 'br') return 'br_exists';
  } else {
    if (existing.type === 'apr') return 'apr_exists';
    if (existing.type === 'no_ads') return 'no_ads_exists';
  }
  return null;
}

/** Marker for the guard statement: it inserts a NULL period_id, so the NOT NULL constraint aborts the batch. */
const GUARD_ERROR = /NOT NULL constraint failed: imports\.period_id/i;

function errorText(e: unknown): string {
  const parts: string[] = [];
  let cur: unknown = e;
  for (let i = 0; i < 5 && cur; i++) {
    parts.push(cur instanceof Error ? cur.message : String(cur));
    cur = cur instanceof Error ? (cur as { cause?: unknown }).cause : undefined;
  }
  return parts.join(' | ');
}

/** True when a batch failed because its staleGuard fired. */
export const isStaleGuardError = (e: unknown) => GUARD_ERROR.test(errorText(e));

/** A drizzle query builder as a plain D1 statement, so it can share a `D1Database.batch` with raw SQL. */
export function fromBuilder(d1: D1Database, q: { toSQL(): { sql: string; params: unknown[] } }): D1PreparedStatement {
  const { sql: text, params } = q.toSQL();
  return d1.prepare(text).bind(...params);
}

/**
 * First statement of a save batch: aborts the whole batch (NOT NULL violation) when, since the read,
 * another import for this period + store was inserted (id > maxKnownId) or a replaced import is gone.
 * (Raw D1 statements: drizzle's `db.batch` cannot bind parameters of raw `sql`.)
 */
export function staleGuard(d1: D1Database, periodId: number, accountId: number, maxKnownId: number, replaceIds: number[]) {
  return abortBatchIf(
    d1,
    `NOT EXISTS (SELECT 1 FROM periods WHERE id = ?)
     OR EXISTS (SELECT 1 FROM accounts WHERE id = ? AND inactive_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM imports WHERE period_id = ? AND account_id = ? AND id > ?)
     OR (SELECT count(*) FROM imports WHERE id IN (SELECT value FROM json_each(?))) <> ?`,
    [periodId, accountId, periodId, accountId, maxKnownId, JSON.stringify(replaceIds), replaceIds.length],
  );
}

/**
 * A statement that aborts its batch (NOT NULL violation on imports.period_id, see GUARD_ERROR) when
 * `condition` holds at the moment it runs inside the batch's transaction.
 */
function abortBatchIf(d1: D1Database, condition: string, params: unknown[]) {
  return d1
    .prepare(`INSERT INTO imports (period_id, account_id, type) SELECT NULL, 0, 'apr' WHERE ${condition}`)
    .bind(...params);
}

/**
 * First statement of a delete batch: aborts it unless the imports of the scope (a period, or a period + store) are
 * still exactly `ids` — none added, none removed since the read — and the period still exists. So a delete removes
 * exactly what it read and audited, never an import saved meanwhile. One JSON parameter, any number of ids.
 */
export function sameImportsGuard(d1: D1Database, scope: { periodId: number; accountId?: number }, ids: number[]) {
  const inScope = scope.accountId === undefined ? 'period_id = ?' : 'period_id = ? AND account_id = ?';
  const scopeParams = scope.accountId === undefined ? [scope.periodId] : [scope.periodId, scope.accountId];
  return abortBatchIf(
    d1,
    `NOT EXISTS (SELECT 1 FROM periods WHERE id = ?)
     OR (SELECT count(*) FROM imports WHERE ${inScope}) <> ?
     OR (SELECT count(*) FROM imports WHERE ${inScope} AND id IN (SELECT value FROM json_each(?))) <> ?`,
    [scope.periodId, ...scopeParams, ids.length, ...scopeParams, JSON.stringify(ids), ids.length],
  );
}

/**
 * Run a guarded delete batch. When the guard fires: 404 if the period is gone meanwhile, else 409 `stale`.
 */
export async function runGuardedDelete(d1: D1Database, periodId: number, statements: D1PreparedStatement[]) {
  try {
    await d1.batch(statements);
  } catch (e) {
    if (!isStaleGuardError(e)) throw e;
    const p = await d1.prepare('SELECT 1 AS ok FROM periods WHERE id = ?').bind(periodId).first();
    if (!p) throw notFound('Period');
    throw new ApiError(409, 'stale', 'Someone changed these imports meanwhile; nothing was deleted. Reload and try again');
  }
}

/** Totals of the import inserted just before (max(id) of imports), TOTALS_PER_STATEMENT rows per statement. */
function totalsStatements(d1: D1Database, n: NewImport): D1PreparedStatement[] {
  const j = (i: number) => `json_extract(value, '$[${i}]')`;
  if (n.type === 'apr') {
    const rows = (n.totals as AprTotal[]).map((t) => [t.asin, t.spendCents, t.adSalesCents, t.clicks, t.impressions]);
    return chunk(rows, TOTALS_PER_STATEMENT).map((part) =>
      d1
        .prepare(
          `INSERT INTO import_totals (import_id, asin, spend_cents, ad_sales_cents, clicks, impressions)
           SELECT (SELECT max(id) FROM imports), ${j(0)}, ${j(1)}, ${j(2)}, ${j(3)}, ${j(4)} FROM json_each(?)`,
        )
        .bind(JSON.stringify(part)),
    );
  }
  if (n.type === 'br') {
    const rows = (n.totals as BrTotal[]).map((t) => [t.asin, t.salesCents, t.units]);
    return chunk(rows, TOTALS_PER_STATEMENT).map((part) =>
      d1
        .prepare(
          `INSERT INTO import_totals (import_id, asin, sales_cents, units)
           SELECT (SELECT max(id) FROM imports), ${j(0)}, ${j(1)}, ${j(2)} FROM json_each(?)`,
        )
        .bind(JSON.stringify(part)),
    );
  }
  return [];
}

async function saveImports(
  c: Context<AppEnv>,
  periodId: number,
  accountId: number,
  news: NewImport[],
  replaceIds: number[],
): Promise<SaveImportsResponse> {
  const db = c.var.db;
  const me = c.var.user;

  const [period, account, listed, existing] = await db.batch([
    db.select().from(periods).where(eq(periods.id, periodId)),
    db
      .select({ id: accounts.id, name: accounts.name, inactiveAt: accounts.inactiveAt })
      .from(accounts)
      .where(and(eq(accounts.id, accountId), isNull(accounts.deletedAt))),
    db
      .select({ asin: asins.asin })
      .from(listings)
      .innerJoin(asins, eq(asins.id, listings.asinId))
      .where(and(eq(listings.accountId, accountId), isNull(listings.deletedAt), isNull(asins.deletedAt))),
    selectImports(db)
      .where(and(eq(imports.periodId, periodId), eq(imports.accountId, accountId)))
      .orderBy(asc(imports.id)),
  ]);
  const p = period[0];
  if (!p) throw notFound('Period');
  const acc = account[0];
  if (!acc) throw notFound('Account');
  if (acc.inactiveAt !== null) {
    throw new ApiError(
      409,
      'store_inactive',
      `"${acc.name}" is no longer in the sheet, so no new files can be uploaded for it. Its existing uploads stay.`,
    );
  }

  // Dates within the period.
  news.forEach((n, i) => {
    if (n.type === 'apr' && (!n.coveredStart || !n.coveredEnd)) throw badRequest(`File ${i + 1}: APR covered dates are required`);
    if (n.coveredStart && n.coveredEnd && (n.coveredStart < p.startDate || n.coveredEnd > p.endDate)) {
      throw badRequest(
        `File ${i + 1} ("${n.filename}") has dates ${n.coveredStart} to ${n.coveredEnd}, outside the period ${p.startDate} to ${p.endDate}`,
        { files: [`File ${i + 1}: dates outside the period`] },
      );
    }
  });

  // Files of one request must not replace each other.
  const aprs = news.filter((n) => n.type === 'apr');
  for (let i = 0; i < aprs.length; i++) {
    for (let j = i + 1; j < aprs.length; j++) {
      if (overlaps(aprs[i]!, aprs[j]!)) throw badRequest(`"${aprs[i]!.filename}" and "${aprs[j]!.filename}" cover overlapping dates`);
    }
  }
  if (news.filter((n) => n.type === 'br').length > 1) throw badRequest('Send at most one BR file per store and period');

  // Integrity: only ASINs listed under this store.
  const listedSet = new Set(listed.map((l) => l.asin.toUpperCase()));
  const unlisted = [...new Set(news.flatMap((n) => n.totals.map((t) => t.asin)).filter((a) => !listedSet.has(a)))];
  if (unlisted.length > 0) {
    throw badRequest(`${unlisted.length} ASIN(s) are not listed under ${acc.name}`, { unlistedAsins: unlisted });
  }

  // Replacements and the confirmation protocol.
  const conflicts = new Map<number, ReplaceReason>();
  for (const e of existing) {
    for (const n of news) {
      const reason = replaceReason(e, n);
      if (reason && !conflicts.has(e.id)) conflicts.set(e.id, reason);
    }
  }
  const replaceSet = [...new Set(replaceIds)];
  const existingIds = new Set(existing.map((e) => e.id));
  const foreign = replaceSet.filter((id) => !existingIds.has(id));
  if (foreign.length > 0) {
    // An id that no longer exists was deleted or replaced by someone else meanwhile: stale, reload and retry.
    // An id that exists under another store or period is a bad request.
    const found = await db.select({ id: imports.id }).from(imports).where(inArray(imports.id, foreign));
    if (found.length < foreign.length) {
      throw new ApiError(409, 'stale', 'An import to replace was already removed meanwhile; reload and try again');
    }
    throw badRequest('Some imports to replace do not belong to this store and period', {
      replaces: foreign.map((id) => `Import ${id} is not an import of this store and period`),
    });
  }
  const notReplaced = replaceSet.filter((id) => !conflicts.has(id));
  if (notReplaced.length > 0) {
    throw badRequest('Some imports listed in replaces are not replaced by this save', {
      replaces: notReplaced.map((id) => `Import ${id} is not replaced by this save`),
    });
  }
  const unconfirmed = existing.filter((e) => conflicts.has(e.id) && !replaceSet.includes(e.id));
  if (unconfirmed.length > 0) {
    const details: ReplaceConflictDetails = {
      conflicts: unconfirmed.map((e) => ({ ...toSummary(e), reason: conflicts.get(e.id)! })),
    };
    throw new ApiError(409, 'needs_confirmation', 'This save replaces existing imports; confirm to continue', details);
  }

  // One batch, all-or-nothing.
  const maxKnownId = existing.reduce((m, e) => Math.max(m, e.id), 0);
  const replaced = existing.filter((e) => replaceSet.includes(e.id));
  const d1 = c.env.DB;
  const deleteAudit = await deleteAuditEntries(
    db,
    replaced.map((r) => ({ ...r, accountName: acc.name })),
    'replaced',
  );

  const statements: D1PreparedStatement[] = [
    staleGuard(d1, periodId, accountId, maxKnownId, replaceSet),
    ...deleteImportStatements(db, replaceSet).map((q) => fromBuilder(d1, q)),
    ...auditInserts(db, me.id, deleteAudit).map((q) => fromBuilder(d1, q)),
  ];
  const importInsertAt: number[] = [];
  for (const n of news) {
    const values = {
      periodId,
      accountId,
      type: n.type,
      filename: n.filename,
      uploadedBy: me.id,
      coveredStart: n.coveredStart,
      coveredEnd: n.coveredEnd,
      rowCount: n.rowCount,
      usedRowCount: n.usedRowCount,
      warnings: JSON.stringify(n.warnings),
      excludedAsins: JSON.stringify(n.excludedAsins),
    };
    importInsertAt.push(statements.length);
    statements.push(
      fromBuilder(d1, db.insert(imports).values(values).returning({ id: imports.id })),
      ...totalsStatements(d1, n),
      fromBuilder(
        d1,
        db.insert(auditLog).values({
          userId: me.id,
          action: 'create',
          entity: 'import',
          entityId: sql`(SELECT CAST(max(id) AS TEXT) FROM imports)`,
          newValue: JSON.stringify(
            importAuditValue(values, {
              accountName: acc.name,
              asinCount: n.totals.length,
              warnings: n.warnings.length,
              excludedAsins: n.excludedAsins.length,
              replaced: replaceSet,
            }),
          ),
        }),
      ),
    );
  }

  let results: D1Result[];
  try {
    results = await d1.batch(statements);
  } catch (e) {
    if (isStaleGuardError(e)) {
      throw new ApiError(409, 'stale', 'Another change to this store and period happened meanwhile; reload and try again');
    }
    throw e;
  }
  const createdImportIds = importInsertAt.map((i) => (results[i]!.results[0] as { id: number }).id);

  const row = await loadRow(db, periodId, accountId);
  return { row: row!, createdImportIds, replacedImportIds: replaceSet };
}

// ---------------------------------------------------------------- routes

/** Routes under /api/periods/:id/accounts/:accountId (mounted by routes/periods.ts). */
export const storeImportRoutes = new Hono<AppEnv>()
  .post('/imports', async (c) => {
    const periodId = idParam(c, 'id');
    const accountId = idParam(c, 'accountId');
    const input = await body(c, saveSchema);
    const news: NewImport[] = input.files.map((f) => ({
      type: f.type,
      filename: f.filename,
      coveredStart: f.coveredStart ?? null,
      coveredEnd: f.coveredEnd ?? null,
      rowCount: f.rowCount,
      usedRowCount: f.usedRowCount,
      warnings: f.warnings,
      excludedAsins: f.excludedAsins,
      totals: f.totals,
    }));
    return c.json(await saveImports(c, periodId, accountId, news, input.replaces), 201);
  })

  .post('/no-ads', async (c) => {
    const periodId = idParam(c, 'id');
    const accountId = idParam(c, 'accountId');
    const input = await body(c, noAdsSchema);
    const marker: NewImport = {
      type: 'no_ads',
      filename: null,
      coveredStart: null,
      coveredEnd: null,
      rowCount: 0,
      usedRowCount: 0,
      warnings: [],
      excludedAsins: [],
      totals: [],
    };
    return c.json(await saveImports(c, periodId, accountId, [marker], input.replaces), 201);
  })

  /** Remove every import of this store for the period. */
  .delete('/imports', async (c) => {
    const periodId = idParam(c, 'id');
    const accountId = idParam(c, 'accountId');
    const db = c.var.db;
    const [period, account, recs] = await db.batch([
      db.select({ id: periods.id }).from(periods).where(eq(periods.id, periodId)),
      db.select({ name: accounts.name }).from(accounts).where(eq(accounts.id, accountId)),
      selectImports(db).where(and(eq(imports.periodId, periodId), eq(imports.accountId, accountId))),
    ]);
    if (!period[0]) throw notFound('Period');
    if (!account[0]) throw notFound('Account');
    const ids = recs.map((r) => r.id);
    if (ids.length > 0) {
      const audit = await deleteAuditEntries(
        db,
        recs.map((r) => ({ ...r, accountName: account[0]!.name })),
        'store imports deleted',
      );
      // Delete exactly the ids read (and audited); the guard turns a concurrent save or delete into 409 `stale`.
      const d1 = c.env.DB;
      await runGuardedDelete(d1, periodId, [
        sameImportsGuard(d1, { periodId, accountId }, ids),
        ...deleteImportStatements(db, ids).map((q) => fromBuilder(d1, q)),
        ...auditInserts(db, c.var.user.id, audit).map((q) => fromBuilder(d1, q)),
      ]);
    }
    const res: DeleteImportsResponse = { deletedImportIds: ids, row: await loadRow(db, periodId, accountId) };
    return c.json(res);
  });

/** Mounted at /api/imports. */
export const importRoutes = new Hono<AppEnv>().delete('/:id', async (c) => {
  const id = idParam(c);
  const db = c.var.db;
  const rec = await selectImports(db)
    .where(eq(imports.id, id))
    .get();
  if (!rec) throw notFound('Import');
  const acc = await db.select({ name: accounts.name }).from(accounts).where(eq(accounts.id, rec.accountId)).get();
  const audit = await deleteAuditEntries(db, [{ ...rec, accountName: acc?.name }], 'file deleted');
  // The guard aborts the batch when the import is already gone (a concurrent delete or replace won): 404, no audit row.
  const d1 = c.env.DB;
  try {
    await d1.batch([
      abortBatchIf(d1, 'NOT EXISTS (SELECT 1 FROM imports WHERE id = ?)', [id]),
      ...deleteImportStatements(db, [id]).map((q) => fromBuilder(d1, q)),
      ...auditInserts(db, c.var.user.id, audit).map((q) => fromBuilder(d1, q)),
    ]);
  } catch (e) {
    if (isStaleGuardError(e)) throw notFound('Import');
    throw e;
  }
  const res: DeleteImportsResponse = { deletedImportIds: [id], row: await loadRow(db, rec.periodId, rec.accountId) };
  return c.json(res);
});
