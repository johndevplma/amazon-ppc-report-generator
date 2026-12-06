/** Periods API. The full Periods + Imports contract is documented at the top of routes/imports.ts. */
import { eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Period } from '../../shared/api-types';
import type { DeletePeriodResponse, PeriodChecklist, PeriodListItem } from '../../shared/imports-api';
import { accounts, auditLog, imports, periods } from '../db/schema';
import type { AppEnv, Db } from '../env';
import { auditInserts } from '../lib/audit';
import { body, conflict, idParam, isoDate, isUniqueViolation, notFound } from '../lib/http';
import {
  deleteAuditEntries,
  deleteImportStatements,
  fromBuilder,
  isDone,
  loadChecklistRows,
  runGuardedDelete,
  sameImportsGuard,
  storeImportRoutes,
} from './imports';

const date = isoDate.refine((s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}, 'Not a real date');

const createSchema = z
  .object({ startDate: date, endDate: date })
  .refine((v) => v.startDate <= v.endDate, { message: 'Start date must be on or before the end date', path: ['endDate'] });

const periodColumns = {
  id: periods.id,
  startDate: periods.startDate,
  endDate: periods.endDate,
  createdAt: periods.createdAt,
};

async function loadPeriod(db: Db, id: number): Promise<Period> {
  const p = await db.select(periodColumns).from(periods).where(eq(periods.id, id)).get();
  if (!p) throw notFound('Period');
  return p;
}

const importsSelect = {
  id: imports.id,
  periodId: imports.periodId,
  accountId: imports.accountId,
  type: imports.type,
  filename: imports.filename,
  uploadedBy: imports.uploadedBy,
  uploadedAt: imports.uploadedAt,
  coveredStart: imports.coveredStart,
  coveredEnd: imports.coveredEnd,
  rowCount: imports.rowCount,
  usedRowCount: imports.usedRowCount,
  warnings: imports.warnings,
  excludedAsins: imports.excludedAsins,
};

const duplicate = (v: { startDate: string; endDate: string }) =>
  conflict(`A period from ${v.startDate} to ${v.endDate} already exists`, { startDate: ['This exact period already exists'] });

export const periodRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const items = await c.var.db.all<PeriodListItem>(sql`
      SELECT p.id, p.start_date AS startDate, p.end_date AS endDate, p.created_at AS createdAt,
        (SELECT count(*) FROM imports i WHERE i.period_id = p.id) AS importCount,
        (SELECT count(*) FROM accounts a WHERE a.deleted_at IS NULL
          AND (a.inactive_at IS NULL OR EXISTS (SELECT 1 FROM imports i WHERE i.period_id = p.id AND i.account_id = a.id))) AS storesTotal,
        (SELECT count(*) FROM accounts a WHERE a.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM imports i WHERE i.period_id = p.id AND i.account_id = a.id AND i.type IN ('apr', 'no_ads'))
          AND EXISTS (SELECT 1 FROM imports i WHERE i.period_id = p.id AND i.account_id = a.id AND i.type = 'br')) AS storesDone
      FROM periods p
      ORDER BY p.start_date DESC, p.end_date DESC, p.id DESC`);
    return c.json({ items });
  })

  .post('/', async (c) => {
    const input = await body(c, createSchema);
    const db = c.var.db;
    const values = { startDate: input.startDate, endDate: input.endDate };
    const existing = await db
      .select({ id: periods.id })
      .from(periods)
      .where(sql`${periods.startDate} = ${values.startDate} AND ${periods.endDate} = ${values.endDate}`)
      .get();
    if (existing) throw duplicate(values);
    try {
      const [rows] = await db.batch([
        db.insert(periods).values({ ...values, createdBy: c.var.user.id }).returning(periodColumns),
        db.insert(auditLog).values({
          userId: c.var.user.id,
          action: 'create',
          entity: 'period',
          entityId: sql`CAST(last_insert_rowid() AS TEXT)`,
          newValue: JSON.stringify(values),
        }),
      ]);
      return c.json(rows[0]! satisfies Period, 201);
    } catch (e) {
      if (isUniqueViolation(e)) throw duplicate(values);
      throw e;
    }
  })

  .get('/:id', async (c) => c.json(await loadPeriod(c.var.db, idParam(c))))

  .get('/:id/checklist', async (c) => {
    const db = c.var.db;
    const period = await loadPeriod(db, idParam(c));
    const rows = await loadChecklistRows(db, period.id);
    const res: PeriodChecklist = {
      period,
      storesDone: rows.filter(isDone).length,
      storesTotal: rows.length,
      rows,
    };
    return c.json(res);
  })

  /** Delete a period with all its imports and totals (one batch; each import and the period audited). */
  .delete('/:id', async (c) => {
    const db = c.var.db;
    const period = await loadPeriod(db, idParam(c));
    const recs = await db
      .select({ ...importsSelect, accountName: accounts.name })
      .from(imports)
      .leftJoin(accounts, eq(accounts.id, imports.accountId))
      .where(eq(imports.periodId, period.id));
    const importAudit = await deleteAuditEntries(
      db,
      recs.map((r) => ({ ...r, uploaderName: null, uploaderEmail: null, accountName: r.accountName ?? undefined })),
      'period deleted',
    );
    const ids = recs.map((r) => r.id);
    // Delete exactly the imports read (and audited), then the period. The guard aborts the whole batch with 409
    // `stale` if any import of the period was added or removed since the read (or 404 if the period is gone), so the
    // FK cascade never removes an unaudited import. A save racing the other way fails its own guard (period gone).
    const d1 = c.env.DB;
    await runGuardedDelete(d1, period.id, [
      sameImportsGuard(d1, { periodId: period.id }, ids),
      ...deleteImportStatements(db, ids).map((q) => fromBuilder(d1, q)),
      fromBuilder(d1, db.delete(periods).where(eq(periods.id, period.id))),
      ...auditInserts(db, c.var.user.id, [
        ...importAudit,
        {
          action: 'delete',
          entity: 'period',
          entityId: period.id,
          oldValue: { startDate: period.startDate, endDate: period.endDate, importIds: ids },
        },
      ]).map((q) => fromBuilder(d1, q)),
    ]);
    const res: DeletePeriodResponse = { deletedImportIds: ids };
    return c.json(res);
  })

  .route('/:id/accounts/:accountId', storeImportRoutes);
