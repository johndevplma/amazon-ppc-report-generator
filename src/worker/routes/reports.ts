/**
 * Reports API. Types: src/shared/reports-api.ts. Errors: `{ error: { code, message, details? } }` (lib/http.ts).
 *
 * Drafts: the server serves a LIVE ReportInputs dataset (src/shared/reports/inputs.ts, built by lib/report-inputs.ts)
 * and the browser runs `computeReport(inputs)`; they recalculate after imports / master data change.
 * Finalize copies the live inputs into `frozen_inputs` AND runs the pure `computeReport` on them once, storing the
 * result in `frozen_model` (node, 170 listings / 90 ASINs / 38 stores: ~0.7 ms warm, ~4.5 ms on a cold first call; once per finalize).
 * A finalized report serves both forever and refuses every edit (server-enforced); clients render `model` as is, so
 * later code changes never change frozen numbers. Rows finalized before `frozen_model` existed serve model null.
 *
 * Endpoints (signed-in user, any role; unsafe methods need the CSRF header; 401 without a session):
 *
 *   GET    /api/reports?type=&brandId=&accountId=&periodId=&status=   -> ReportListResponse (newest first)
 *            Filters are optional and combine with AND; periodId matches the report period (not the comparison).
 *            400 on an invalid filter value.
 *   POST   /api/reports  CreateReportRequest                          -> 201 ReportDetail
 *            v1_brand / v2_brand need brandId (and no accountId); v2_store needs accountId (and no brandId).
 *            404 when the brand / store (non-deleted) or a period does not exist. 400 when comparePeriodId = periodId.
 *            409 `no_sync` when the sheet was never synced (master data comes from the sheet); 409 `store_inactive`
 *            for a store report of a store that is no longer in the sheet. The report records the last applied sync
 *            (`reports.sheet_sync_id`; `ReportDetail.sheetSyncAt` = that sync's time, null for older reports).
 *            Content starts EMPTY (`emptyContent(type, compare)`): nothing is copied from earlier reports.
 *            The same type + scope + period may exist any number of times.
 *   GET    /api/reports/:id                                           -> ReportResponse { report, content, inputs, model }
 *            inputs: live for drafts, frozen for finalized (version-1 inputs frozen before stage 6 are converted with
 *            `readReportInputs`). model: the frozen model for finalized (null for drafts, and for models frozen before
 *            stage 6, which lack `campaignTypes`: clients compute those from the converted inputs). A draft whose period row was deleted still opens:
 *            `report.periodDeleted` is true, its current totals are empty and every store is 'missing'.
 *   PUT    /api/reports/:id/content  SaveReportContentRequest         -> SaveReportContentResponse
 *            409 `locked` when finalized; 409 `stale` when expectedUpdatedAt is given and differs from the stored
 *            updatedAt (another tab saved). 413 `too_large` over REPORT_CONTENT_MAX_BYTES. Stores
 *            `normalizeContent(type, content)`. Identical content: nothing written (`changed: false`).
 *   POST   /api/reports/:id/finalize  FinalizeReportRequest           -> ReportDetail
 *            409 `locked` when already finalized; 409 `period_deleted` / `compare_period_deleted` when the report /
 *            comparison period was deleted; 409 `inputs_changed` when `inputsDigest` differs from the digest of the
 *            live inputs (the user has not seen the current numbers; details.inputsDigest = the live one).
 *            409 `no_sync` when the sheet was never synced.
 *            One batch: status, frozen_inputs (live inputs now), frozen_model (computeReport of them), scope name,
 *            finalized_at/by, sheet_sync_id = the last applied sync (the master data frozen) and the audit row. The
 *            text is the content stored at that moment.
 *   POST   /api/reports/:id/duplicate                                 -> 201 ReportDetail (the new draft)
 *            Only from a finalized report (409 `not_final` otherwise). Same checks as create (`creatableWith`): 409
 *            `no_sync`, 409 `store_inactive`. New draft: same type, scope and periods, the original's text, live
 *            inputs, duplicatedFrom = original id, sheet_sync_id = the last applied sync. The original is untouched.
 *   DELETE /api/reports/:id                                           -> DeleteReportResponse
 *            Drafts and finalized reports alike.
 *
 * Audit (entity 'report', same batch as the change): create (newValue: type, scope, periods, duplicatedFrom),
 * update field 'content' on every real content change with a SUMMARY only ({ chars, sha256 } before and after,
 * not the text: autosave would otherwise copy the whole document on every keystroke pause), update field 'status'
 * draft -> final on finalize, delete (oldValue: type, scope, periods, status, finalizedAt, content summary).
 * Guarded writes (content, finalize, delete) insert their audit row with the same WHERE as the change, so a
 * write that loses a race leaves no audit row.
 *
 * Raw SQL in batches goes through `c.env.DB.batch` with prepared statements (drizzle's `db.batch` cannot bind
 * parameters of raw `sql`); drizzle builders are converted with `.toSQL()`.
 */
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { UserRef } from '../../shared/api-types';
import {
  REPORT_CONTENT_MAX_BYTES,
  REPORT_ERROR,
  REPORT_STATUSES,
  type DeleteReportResponse,
  type FinalizeReportRequest,
  type ReportDetail,
  type ReportListItem,
  type ReportListResponse,
  type ReportResponse,
  type ReportStatus,
  type SaveReportContentResponse,
} from '../../shared/reports-api';
import {
  computeReport,
  emptyContent,
  inputsDigest,
  normalizeContent,
  readReportInputs,
  REPORT_TYPES,
  type ReportContent,
  type ReportInputs,
  type ReportInputsV1,
  type ReportModel,
  type ReportPeriodRef,
  type ReportScope,
  type ReportType,
} from '../../shared/reports';
import { accounts, auditLog, brands, periods, reports, sheetSyncs } from '../db/schema';
import type { AppEnv, Db } from '../env';
import { sha256Hex } from '../lib/crypto';
import { ApiError, badRequest, body, idParam, notFound } from '../lib/http';
import { buildReportInputs } from '../lib/report-inputs';

export const reportRoutes = new Hono<AppEnv>();

// ---------------------------------------------------------------- reading

const isBrandType = (t: ReportType) => t !== 'v2_store';

/** Report row plus live scope name and user refs (raw columns, camelCased in SQL). */
interface ReportRaw {
  id: number;
  type: ReportType;
  brandId: number | null;
  accountId: number | null;
  scopeName: string;
  liveName: string | null;
  periodId: number | null;
  periodStart: string;
  periodEnd: string;
  comparePeriodId: number | null;
  compareStart: string | null;
  compareEnd: string | null;
  status: ReportStatus;
  createdAt: string;
  updatedAt: string;
  finalizedAt: string | null;
  duplicatedFrom: number | null;
  sheetSyncAt: string | null;
  cbId: number | null;
  cbName: string | null;
  cbEmail: string | null;
  fbId: number | null;
  fbName: string | null;
  fbEmail: string | null;
}

const SELECT_REPORT = sql`
SELECT r.id, r.type, r.brand_id AS brandId, r.account_id AS accountId, r.scope_name AS scopeName,
  CASE WHEN r.brand_id IS NOT NULL THEN b.name ELSE a.name END AS liveName,
  r.period_id AS periodId, r.period_start AS periodStart, r.period_end AS periodEnd,
  r.compare_period_id AS comparePeriodId, r.compare_start AS compareStart, r.compare_end AS compareEnd,
  r.status, r.created_at AS createdAt, r.updated_at AS updatedAt, r.finalized_at AS finalizedAt,
  r.duplicated_from AS duplicatedFrom, ss.at AS sheetSyncAt,
  cb.id AS cbId, cb.name AS cbName, cb.email AS cbEmail, fb.id AS fbId, fb.name AS fbName, fb.email AS fbEmail
FROM reports r
LEFT JOIN brands b ON b.id = r.brand_id
LEFT JOIN accounts a ON a.id = r.account_id
LEFT JOIN sheet_syncs ss ON ss.id = r.sheet_sync_id
LEFT JOIN users cb ON cb.id = r.created_by
LEFT JOIN users fb ON fb.id = r.finalized_by`;

const userRef = (id: number | null, name: string | null, email: string | null): UserRef | null =>
  id === null ? null : { id, name, email: email ?? '' };

function scopeOf(r: Pick<ReportRaw, 'type' | 'brandId' | 'accountId' | 'scopeName' | 'liveName' | 'status'>): ReportScope {
  const kind = isBrandType(r.type) ? 'brand' : 'store';
  const id = (kind === 'brand' ? r.brandId : r.accountId) ?? 0;
  // Finalized: the name frozen at finalize (stored in scope_name). Draft: the live name.
  const name = r.status === 'final' ? r.scopeName : (r.liveName ?? r.scopeName);
  return { kind, id, name };
}

function toListItem(r: ReportRaw): ReportListItem {
  return {
    id: r.id,
    type: r.type,
    scope: scopeOf(r),
    periodId: r.periodId,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    comparePeriodId: r.comparePeriodId,
    compareStart: r.compareStart,
    compareEnd: r.compareEnd,
    status: r.status,
    createdBy: userRef(r.cbId, r.cbName, r.cbEmail),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    finalizedAt: r.finalizedAt,
    finalizedBy: userRef(r.fbId, r.fbName, r.fbEmail),
    duplicatedFrom: r.duplicatedFrom,
  };
}

function toDetail(r: ReportRaw): ReportDetail {
  return {
    ...toListItem(r),
    periodDeleted: r.periodId === null,
    compareDeleted: r.compareStart !== null && r.comparePeriodId === null,
    sheetSyncAt: r.sheetSyncAt,
  };
}

async function loadReportRaw(db: Db, id: number): Promise<ReportRaw> {
  const rows = await db.all<ReportRaw>(sql`${SELECT_REPORT} WHERE r.id = ${id}`);
  const r = rows[0];
  if (!r) throw notFound('Report');
  return r;
}

/** Content, frozen inputs and the stored updatedAt (separate from the list columns: these can be large). */
async function loadBlobs(db: Db, id: number) {
  const r = await db
    .select({ content: reports.content, frozenInputs: reports.frozenInputs, frozenModel: reports.frozenModel })
    .from(reports)
    .where(eq(reports.id, id))
    .get();
  if (!r) throw notFound('Report');
  return r;
}

const periodRef = (id: number | null, start: string, end: string): ReportPeriodRef => ({ id, start, end });
const compareRef = (r: Pick<ReportRaw, 'comparePeriodId' | 'compareStart' | 'compareEnd'>): ReportPeriodRef | null =>
  r.compareStart !== null && r.compareEnd !== null ? periodRef(r.comparePeriodId, r.compareStart, r.compareEnd) : null;

function parseJson(s: string | null): unknown {
  if (s === null) return null;
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return null;
  }
}

function contentOf(r: Pick<ReportRaw, 'type' | 'comparePeriodId' | 'compareStart' | 'compareEnd'>, raw: string): ReportContent {
  return normalizeContent(r.type, parseJson(raw), compareRef(r));
}

/** Live inputs of a report row (scope name = live name). */
function liveInputs(db: Db, r: ReportRaw): Promise<ReportInputs> {
  return buildReportInputs(db, {
    type: r.type,
    scope: { ...scopeOf(r), name: r.liveName ?? r.scopeName },
    period: periodRef(r.periodId, r.periodStart, r.periodEnd),
    compare: compareRef(r),
  });
}

// ---------------------------------------------------------------- writing helpers

function fromBuilder(d1: D1Database, q: { toSQL(): { sql: string; params: unknown[] } }): D1PreparedStatement {
  const { sql: text, params } = q.toSQL();
  return d1.prepare(text).bind(...params);
}

/** Audit insert that only happens when `whereSql` (over reports) matches: same guard as the change it logs. */
function guardedAudit(
  d1: D1Database,
  userId: number,
  a: { action: 'update' | 'delete'; entityId: number; field: string | null; oldValue: unknown; newValue: unknown },
  whereSql: string,
  whereParams: unknown[],
): D1PreparedStatement {
  const s = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
  return d1
    .prepare(
      `INSERT INTO audit_log (user_id, action, entity, entity_id, field, old_value, new_value)
       SELECT ?, ?, 'report', ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM reports WHERE ${whereSql})`,
    )
    .bind(userId, a.action, String(a.entityId), a.field, s(a.oldValue), s(a.newValue), ...whereParams);
}

/** Insert a new report row and its create audit row (entity id = the new row, inside the batch). Returns the id. */
async function insertReport(c: Context<AppEnv>, values: typeof reports.$inferInsert, auditValue: Record<string, unknown>) {
  const db = c.var.db;
  const d1 = c.env.DB;
  const results = await d1.batch([
    fromBuilder(d1, db.insert(reports).values(values).returning({ id: reports.id })),
    fromBuilder(
      d1,
      db.insert(auditLog).values({
        userId: c.var.user.id,
        action: 'create',
        entity: 'report',
        entityId: sql`(SELECT CAST(max(id) AS TEXT) FROM reports)`,
        newValue: JSON.stringify(auditValue),
      }),
    ),
  ]);
  return (results[0]!.results[0] as { id: number }).id;
}

async function contentSummary(json: string) {
  return { chars: json.length, sha256: (await sha256Hex(json)).slice(0, 16) };
}

const locked = () => new ApiError(409, REPORT_ERROR.locked, 'This report is finalized and can no longer be changed');

/** Next updated_at: now, but always later than the previous value (the optimistic check compares strings). */
function nextUpdatedAt(prev: string): string {
  const now = new Date().toISOString();
  if (now > prev) return now;
  const t = Date.parse(prev);
  return Number.isNaN(t) ? now : new Date(t + 1).toISOString();
}

// ---------------------------------------------------------------- validation

const posInt = z.coerce.number().int().positive();

const listQuery = z.object({
  type: z.enum(REPORT_TYPES).optional(),
  brandId: posInt.optional(),
  accountId: posInt.optional(),
  periodId: posInt.optional(),
  status: z.enum(REPORT_STATUSES).optional(),
});

const createSchema = z.object({
  type: z.enum(REPORT_TYPES),
  brandId: z.int().positive().optional(),
  accountId: z.int().positive().optional(),
  periodId: z.int().positive(),
  comparePeriodId: z.int().positive().nullable(),
});

const finalizeSchema = z.object({
  inputsDigest: z.string().regex(/^[0-9a-f]{64}$/, 'Expected a SHA-256 hex digest'),
}) satisfies z.ZodType<FinalizeReportRequest>;

const saveContentSchema = z.object({
  content: z.record(z.string(), z.unknown()),
  expectedUpdatedAt: z.string().min(1).optional(),
});

const byteLength = (s: string) => new TextEncoder().encode(s).byteLength;
const tooLarge = () =>
  new ApiError(413, REPORT_ERROR.tooLarge, `The report text is too large (max ${REPORT_CONTENT_MAX_BYTES / 1024} KB)`);

// ---------------------------------------------------------------- routes

reportRoutes.get('/', async (c) => {
  const parsed = listQuery.safeParse(c.req.query());
  if (!parsed.success) throw badRequest('Invalid filter', z.flattenError(parsed.error).fieldErrors);
  const q = parsed.data;
  const where: SQL[] = [];
  if (q.type) where.push(sql`r.type = ${q.type}`);
  if (q.brandId) where.push(sql`r.brand_id = ${q.brandId}`);
  if (q.accountId) where.push(sql`r.account_id = ${q.accountId}`);
  if (q.periodId) where.push(sql`r.period_id = ${q.periodId}`);
  if (q.status) where.push(sql`r.status = ${q.status}`);
  const whereSql = where.length ? sql` WHERE ${sql.join(where, sql` AND `)}` : sql``;
  const rows = await c.var.db.all<ReportRaw>(sql`${SELECT_REPORT}${whereSql} ORDER BY r.created_at DESC, r.id DESC`);
  const res: ReportListResponse = { items: rows.map(toListItem) };
  return c.json(res);
});

const noSync = () => new ApiError(409, REPORT_ERROR.noSync, 'Sync the sheet first: reports use the master data from the Google Sheet.');

/**
 * Checks shared by create and duplicate: the sheet was synced at least once (409 `no_sync`) and a store scope is still
 * in the sheet (409 `store_inactive`). Returns the sync id the new report records.
 */
function creatableWith(lastSyncId: number | null | undefined, scope: { name: string; inactiveAt: string | null }): number {
  if (lastSyncId === null || lastSyncId === undefined) throw noSync();
  if (scope.inactiveAt) {
    throw new ApiError(409, REPORT_ERROR.storeInactive, `"${scope.name}" is no longer in the sheet, so no new report can be created for it.`);
  }
  return lastSyncId;
}

const LAST_SYNC_SQL = 'SELECT max(id) AS id FROM sheet_syncs';

reportRoutes.post('/', async (c) => {
  const db = c.var.db;
  const input = await body(c, createSchema);
  const brandType = isBrandType(input.type);
  if (brandType && (input.brandId === undefined || input.accountId !== undefined)) {
    throw badRequest('A brand report needs a brand (and no store)', { brandId: ['Pick a brand'] });
  }
  if (!brandType && (input.accountId === undefined || input.brandId !== undefined)) {
    throw badRequest('A store report needs a store (and no brand)', { accountId: ['Pick a store'] });
  }
  if (input.comparePeriodId === input.periodId) {
    throw badRequest('The comparison period must differ from the report period', {
      comparePeriodId: ['Pick another period or None'],
    });
  }

  const [scopeRows, periodRows, syncRows] = await db.batch([
    brandType
      ? db
          .select({ id: brands.id, name: brands.name, inactiveAt: sql<string | null>`NULL` })
          .from(brands)
          .where(and(eq(brands.id, input.brandId!), isNull(brands.deletedAt)))
      : db
          .select({ id: accounts.id, name: accounts.name, inactiveAt: accounts.inactiveAt })
          .from(accounts)
          .where(and(eq(accounts.id, input.accountId!), isNull(accounts.deletedAt))),
    db
      .select({ id: periods.id, startDate: periods.startDate, endDate: periods.endDate })
      .from(periods)
      .where(inArray(periods.id, [input.periodId, input.comparePeriodId ?? input.periodId])),
    db.select({ id: sheetSyncs.id }).from(sheetSyncs).orderBy(desc(sheetSyncs.id)).limit(1),
  ]);
  const scope = scopeRows[0];
  if (!scope) throw notFound(brandType ? 'Brand' : 'Store');
  const syncId = creatableWith(syncRows[0]?.id, scope);
  const period = periodRows.find((p) => p.id === input.periodId);
  if (!period) throw notFound('Period');
  const compare = input.comparePeriodId === null ? null : periodRows.find((p) => p.id === input.comparePeriodId);
  if (compare === undefined) throw notFound('Comparison period');

  const content = emptyContent(input.type, compare ? { start: compare.startDate, end: compare.endDate } : null);
  const me = c.var.user.id;
  const values = {
    type: input.type,
    brandId: brandType ? scope.id : null,
    accountId: brandType ? null : scope.id,
    scopeName: scope.name,
    periodId: period.id,
    periodStart: period.startDate,
    periodEnd: period.endDate,
    comparePeriodId: compare?.id ?? null,
    compareStart: compare?.startDate ?? null,
    compareEnd: compare?.endDate ?? null,
    content: JSON.stringify(content),
    sheetSyncId: syncId,
    createdBy: me,
    updatedBy: me,
  };
  const id = await insertReport(c, values, {
    type: values.type,
    scope: { kind: brandType ? 'brand' : 'store', id: scope.id, name: scope.name },
    periodId: values.periodId,
    periodStart: values.periodStart,
    periodEnd: values.periodEnd,
    comparePeriodId: values.comparePeriodId,
    compareStart: values.compareStart,
    compareEnd: values.compareEnd,
  });
  return c.json(toDetail(await loadReportRaw(db, id)), 201);
});

reportRoutes.get('/:id', async (c) => {
  const db = c.var.db;
  const id = idParam(c);
  const [r, blobs] = await Promise.all([loadReportRaw(db, id), loadBlobs(db, id)]);
  let inputs: ReportInputs;
  let model: ReportModel | null = null;
  if (r.status === 'final' && blobs.frozenInputs !== null) {
    // Frozen at finalize; served as is (never recomputed). Version-1 inputs are converted to the current shape; a model
    // frozen before campaign types were dynamic is not served (the client computes it from the converted inputs).
    inputs = readReportInputs(parseJson(blobs.frozenInputs) as ReportInputs | ReportInputsV1);
    const frozen = parseJson(blobs.frozenModel) as ReportModel | null;
    model = frozen && Array.isArray(frozen.campaignTypes) ? frozen : null;
  } else {
    inputs = await liveInputs(db, r);
  }
  const res: ReportResponse = { report: toDetail(r), content: contentOf(r, blobs.content), inputs, model };
  return c.json(res);
});

reportRoutes.put('/:id/content', async (c) => {
  const db = c.var.db;
  const d1 = c.env.DB;
  const id = idParam(c);

  const text = await c.req.text();
  if (byteLength(text) > REPORT_CONTENT_MAX_BYTES) throw tooLarge();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw badRequest('Request body must be JSON');
  }
  const parsed = saveContentSchema.safeParse(raw);
  if (!parsed.success) throw badRequest('Invalid input', z.flattenError(parsed.error).fieldErrors);
  const { expectedUpdatedAt } = parsed.data;

  const cur = await db
    .select({
      type: reports.type,
      status: reports.status,
      content: reports.content,
      updatedAt: reports.updatedAt,
      comparePeriodId: reports.comparePeriodId,
      compareStart: reports.compareStart,
      compareEnd: reports.compareEnd,
    })
    .from(reports)
    .where(eq(reports.id, id))
    .get();
  if (!cur) throw notFound('Report');
  if (cur.status === 'final') throw locked();
  const stale = () =>
    new ApiError(409, REPORT_ERROR.stale, 'This report was changed in another tab or by someone else; reload to continue', {
      updatedAt: cur.updatedAt,
    });
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== cur.updatedAt) throw stale();

  const json = JSON.stringify(normalizeContent(cur.type, parsed.data.content, compareRef(cur)));
  if (byteLength(json) > REPORT_CONTENT_MAX_BYTES) throw tooLarge();
  if (json === cur.content) {
    const res: SaveReportContentResponse = { updatedAt: cur.updatedAt, changed: false };
    return c.json(res);
  }

  const updatedAt = nextUpdatedAt(cur.updatedAt);
  // Guard: still a draft and (when the client asked for it) not changed since we read it.
  const guardSql = expectedUpdatedAt !== undefined ? `id = ? AND status = 'draft' AND updated_at = ?` : `id = ? AND status = 'draft'`;
  const guardParams = expectedUpdatedAt !== undefined ? [id, cur.updatedAt] : [id];
  const [before, after] = await Promise.all([contentSummary(cur.content), contentSummary(json)]);
  const results = await d1.batch([
    guardedAudit(d1, c.var.user.id, { action: 'update', entityId: id, field: 'content', oldValue: before, newValue: after }, guardSql, guardParams),
    d1
      .prepare(`UPDATE reports SET content = ?, updated_at = ?, updated_by = ? WHERE ${guardSql}`)
      .bind(json, updatedAt, c.var.user.id, ...guardParams),
  ]);
  if ((results[1]!.meta.changes ?? 0) === 0) {
    const now = await db.select({ status: reports.status }).from(reports).where(eq(reports.id, id)).get();
    if (!now) throw notFound('Report');
    if (now.status === 'final') throw locked();
    throw stale();
  }
  const res: SaveReportContentResponse = { updatedAt, changed: true };
  return c.json(res);
});

reportRoutes.post('/:id/finalize', async (c) => {
  const db = c.var.db;
  const d1 = c.env.DB;
  const id = idParam(c);
  const { inputsDigest: seen } = await body(c, finalizeSchema);
  const [r, sync] = await Promise.all([loadReportRaw(db, id), d1.prepare(LAST_SYNC_SQL).first<{ id: number | null }>()]);
  if (r.status === 'final') throw locked();
  if (sync?.id === null || sync?.id === undefined) throw noSync();
  // Freezing a report whose period was deleted would lock in empty numbers forever.
  if (r.periodId === null) {
    throw new ApiError(
      409,
      REPORT_ERROR.periodDeleted,
      "This report's period was deleted, so there is nothing to freeze. Create a new report for an existing period.",
    );
  }
  // Same for a deleted comparison period: every previous value and change would be frozen empty.
  if (r.compareStart !== null && r.comparePeriodId === null) {
    throw new ApiError(
      409,
      REPORT_ERROR.comparePeriodDeleted,
      "This report's comparison period was deleted, so its previous values are empty. Create a new report to compare against an existing period.",
    );
  }

  const inputs = await liveInputs(db, r);
  const live = await inputsDigest(inputs);
  if (live !== seen) {
    throw new ApiError(
      409,
      REPORT_ERROR.inputsChanged,
      'The numbers changed since you opened this report (new imports or master data). Review them and mark as final again.',
      { inputsDigest: live },
    );
  }
  // Pure and cheap (see the file header): the frozen numbers never depend on later code.
  const model = computeReport(inputs);
  const now = nextUpdatedAt(r.updatedAt);
  const me = c.var.user.id;
  const guardSql = `id = ? AND status = 'draft'`;
  const results = await d1.batch([
    guardedAudit(
      d1,
      me,
      { action: 'update', entityId: id, field: 'status', oldValue: 'draft', newValue: { status: 'final', finalizedAt: now } },
      guardSql,
      [id],
    ),
    d1
      .prepare(
        `UPDATE reports SET status = 'final', frozen_inputs = ?, frozen_model = ?, scope_name = ?, finalized_at = ?,
           finalized_by = ?, updated_at = ?, updated_by = ?, sheet_sync_id = (${LAST_SYNC_SQL}) WHERE ${guardSql}`,
      )
      .bind(JSON.stringify(inputs), JSON.stringify(model), inputs.scope.name, now, me, now, me, id),
  ]);
  if ((results[1]!.meta.changes ?? 0) === 0) {
    await loadReportRaw(db, id); // 404 when deleted meanwhile
    throw locked();
  }
  return c.json(toDetail(await loadReportRaw(db, id)));
});

reportRoutes.post('/:id/duplicate', async (c) => {
  const db = c.var.db;
  const id = idParam(c);
  const d1 = c.env.DB;
  const [r, blobs, state] = await Promise.all([
    loadReportRaw(db, id),
    loadBlobs(db, id),
    d1
      .prepare(
        `SELECT (${LAST_SYNC_SQL}) AS syncId,
           (SELECT a.inactive_at FROM reports r JOIN accounts a ON a.id = r.account_id WHERE r.id = ?) AS inactiveAt`,
      )
      .bind(id)
      .first<{ syncId: number | null; inactiveAt: string | null }>(),
  ]);
  if (r.status !== 'final') {
    throw new ApiError(409, REPORT_ERROR.notFinal, 'Only a finalized report can be duplicated; edit the draft instead');
  }
  const me = c.var.user.id;
  const scope = { ...scopeOf(r), name: r.liveName ?? r.scopeName };
  const syncId = creatableWith(state?.syncId, { name: scope.name, inactiveAt: r.accountId === null ? null : (state?.inactiveAt ?? null) });
  const values = {
    type: r.type,
    brandId: r.brandId,
    accountId: r.accountId,
    scopeName: scope.name,
    periodId: r.periodId,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    comparePeriodId: r.comparePeriodId,
    compareStart: r.compareStart,
    compareEnd: r.compareEnd,
    content: JSON.stringify(contentOf(r, blobs.content)),
    duplicatedFrom: r.id,
    sheetSyncId: syncId,
    createdBy: me,
    updatedBy: me,
  };
  const newId = await insertReport(c, values, {
    type: values.type,
    scope,
    periodId: values.periodId,
    periodStart: values.periodStart,
    periodEnd: values.periodEnd,
    comparePeriodId: values.comparePeriodId,
    compareStart: values.compareStart,
    compareEnd: values.compareEnd,
    duplicatedFrom: r.id,
  });
  return c.json(toDetail(await loadReportRaw(db, newId)), 201);
});

reportRoutes.delete('/:id', async (c) => {
  const db = c.var.db;
  const d1 = c.env.DB;
  const id = idParam(c);
  const [r, blobs] = await Promise.all([loadReportRaw(db, id), loadBlobs(db, id)]);
  const oldValue = {
    type: r.type,
    scope: scopeOf(r),
    periodId: r.periodId,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    comparePeriodId: r.comparePeriodId,
    compareStart: r.compareStart,
    compareEnd: r.compareEnd,
    status: r.status,
    finalizedAt: r.finalizedAt,
    content: await contentSummary(blobs.content),
  };
  const results = await d1.batch([
    guardedAudit(d1, c.var.user.id, { action: 'delete', entityId: id, field: null, oldValue, newValue: null }, 'id = ?', [id]),
    d1.prepare('DELETE FROM reports WHERE id = ?').bind(id),
  ]);
  if ((results[1]!.meta.changes ?? 0) === 0) throw notFound('Report');
  const res: DeleteReportResponse = { id };
  return c.json(res);
});
