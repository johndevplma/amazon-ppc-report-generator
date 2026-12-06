import { and, desc, eq, gte, lt, sql, type SQL } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { auditLog, users } from '../db/schema';
import type { AppEnv } from '../env';
import { badRequest } from '../lib/http';

/** One row of GET /api/audit. Mirrored in src/client/features/history/types.ts. */
export interface AuditRow {
  id: number;
  at: string;
  action: 'create' | 'update' | 'delete';
  entity: string;
  entityId: string | null;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  /** null for system actions (e.g. the sysad script). */
  actor: { id: number; name: string | null; email: string } | null;
}

/** `YYYY-MM-DD` (whole UTC day) or a full ISO timestamp. */
const dateOrInstant = z.string().refine((s) => /^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isNaN(Date.parse(s)), 'Use YYYY-MM-DD or an ISO timestamp');
const positiveInt = z.coerce.number().int().positive();

const querySchema = z.object({
  entity: z.string().trim().min(1).max(64).optional(),
  entityId: z.string().trim().min(1).max(64).optional(),
  userId: positiveInt.optional(),
  from: dateOrInstant.optional(),
  to: dateOrInstant.optional(),
  before: positiveInt.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

function instant(s: string, endOfDay: boolean): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    if (!endOfDay) return `${s}T00:00:00.000Z`;
    const d = new Date(`${s}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString();
  }
  return new Date(s).toISOString();
}

export const auditRoutes = new Hono<AppEnv>()
  /**
   * History: newest first, keyset-paginated by id (`?before=<id>&limit=50`).
   * `from` is inclusive; `to` is exclusive for timestamps and covers the whole day for `YYYY-MM-DD`.
   */
  .get('/', async (c) => {
    const parsed = querySchema.safeParse(c.req.query());
    if (!parsed.success) throw badRequest('Invalid filters', z.flattenError(parsed.error).fieldErrors);
    const q = parsed.data;

    const where: SQL[] = [];
    if (q.entity) where.push(eq(auditLog.entity, q.entity));
    if (q.entityId) where.push(eq(auditLog.entityId, q.entityId));
    if (q.userId) where.push(eq(auditLog.userId, q.userId));
    if (q.from) where.push(gte(auditLog.at, instant(q.from, false)));
    if (q.to) where.push(lt(auditLog.at, instant(q.to, true)));
    if (q.before) where.push(lt(auditLog.id, q.before));

    const rows = await c.var.db
      .select({
        id: auditLog.id,
        at: auditLog.at,
        action: auditLog.action,
        entity: auditLog.entity,
        entityId: auditLog.entityId,
        field: auditLog.field,
        oldValue: auditLog.oldValue,
        newValue: auditLog.newValue,
        actorId: users.id,
        actorName: users.name,
        actorEmail: users.email,
      })
      .from(auditLog)
      .leftJoin(users, eq(users.id, auditLog.userId))
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(auditLog.id))
      .limit(q.limit + 1)
      .all();

    const page = rows.slice(0, q.limit);
    const items: AuditRow[] = page.map(({ actorId, actorName, actorEmail, ...r }) => ({
      ...r,
      actor: actorId === null || actorEmail === null ? null : { id: actorId, name: actorName, email: actorEmail },
    }));
    const last = page.at(-1);
    return c.json({ items, nextBefore: rows.length > q.limit && last ? last.id : null });
  })

  /** Distinct entity names present in the log (for the History filter). */
  .get('/entities', async (c) => {
    const rows = await c.var.db
      .select({ entity: auditLog.entity })
      .from(auditLog)
      .groupBy(auditLog.entity)
      .orderBy(sql`${auditLog.entity}`)
      .all();
    return c.json({ items: rows.map((r) => r.entity) });
  });
