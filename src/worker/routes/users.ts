import { asc, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { revokeUserSessions } from '../auth/session';
import { requireRole } from '../auth/middleware';
import { auditLog, users } from '../db/schema';
import type { AppEnv, Db, SessionUser } from '../env';
import { auditInserts, diffEntries } from '../lib/audit';
import { body, conflict, forbidden, idParam, notFound, nowIso } from '../lib/http';

type Role = SessionUser['role'];

/** One row of GET /api/users (admin / sysad only). Mirrored in src/client/features/users/types.ts. */
export interface UserAdminRow {
  id: number;
  email: string;
  name: string | null;
  role: Role;
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  deactivatedAt: string | null;
}

const adminColumns = {
  id: users.id,
  email: users.email,
  name: users.name,
  role: users.role,
  active: users.active,
  createdAt: users.createdAt,
  lastLoginAt: users.lastLoginAt,
  deactivatedAt: users.deactivatedAt,
};

const ENTITY = 'user';

/**
 * Can `actor` manage (rename, deactivate, reactivate) `target`?
 *  - nobody acts on the sysad (only the laptop script changes it), nor deactivates themselves;
 *  - an admin manages only role `user`;
 *  - the sysad manages admins and users.
 */
function canManage(actor: SessionUser, target: { id: number; role: Role }) {
  if (target.role === 'sysad') return false;
  if (actor.role === 'sysad') return true;
  return actor.role === 'admin' && target.role === 'user';
}

/** Roles `actor` may hand out through the app. Nobody grants `sysad` here. */
function grantableRoles(actor: SessionUser): Role[] {
  return actor.role === 'sysad' ? ['user', 'admin'] : actor.role === 'admin' ? ['user'] : [];
}

/**
 * A reactivated account starts unbound: its Google `sub` is cleared (audited) so the next sign-in binds
 * whichever Google account now owns the email. Active accounts keep the mismatch guard.
 */
const withSub = { ...adminColumns, googleSub: users.googleSub };

async function loadUser(db: Db, id: number) {
  const u = await db.select(adminColumns).from(users).where(eq(users.id, id)).get();
  if (!u) throw notFound('User');
  return u;
}

const nameSchema = z
  .string()
  .trim()
  .max(120, 'Use at most 120 characters')
  .transform((s) => (s === '' ? null : s));

const createSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254, 'Use at most 254 characters')
    .pipe(z.email({ message: 'Enter a valid email address' })),
  name: nameSchema.nullish(),
  role: z.enum(['sysad', 'admin', 'user']).optional(),
});

const patchSchema = z
  .object({
    name: nameSchema.nullish(),
    role: z.enum(['sysad', 'admin', 'user']).optional(),
  })
  .refine((v) => v.name !== undefined || v.role !== undefined, { message: 'Nothing to update' });

export const userRoutes = new Hono<AppEnv>()
  /** Any signed-in user: every user (any role, active or not) for pickers such as PPC VA. */
  .get('/options', async (c) => {
    const items = await c.var.db
      .select({ id: users.id, name: users.name, email: users.email, active: users.active })
      .from(users)
      .orderBy(sql`coalesce(${users.name}, ${users.email}) collate nocase`, asc(users.id))
      .all();
    return c.json({ items });
  })

  .use(requireRole('admin', 'sysad'))

  .get('/', async (c) => {
    const items = await c.var.db
      .select(adminColumns)
      .from(users)
      .orderBy(sql`${users.active} desc`, sql`coalesce(${users.name}, ${users.email}) collate nocase`, asc(users.id))
      .all();
    return c.json({ items: items satisfies UserAdminRow[] });
  })

  /** Add an email to the allow-list (or reactivate a deactivated one). */
  .post('/', async (c) => {
    const me = c.var.user;
    const db = c.var.db;
    const input = await body(c, createSchema);
    const role: Role = input.role ?? 'user';
    if (role === 'sysad') throw forbidden('The sysad is assigned only by the sysad script');
    if (!grantableRoles(me).includes(role)) throw forbidden('Only the sysad can add admins');

    const existing = await db.select(withSub).from(users).where(eq(users.email, input.email)).get();
    if (existing?.active) throw conflict('This email is already on the allow-list', { email: ['Already added'] });

    if (existing) {
      // Reactivate a deactivated account; it comes back with the role asked for.
      if (!canManage(me, existing)) throw forbidden('Only the sysad can restore an admin');
      const patch = {
        active: true,
        deactivatedAt: null,
        googleSub: null,
        role,
        ...(input.name !== undefined && input.name !== null ? { name: input.name } : {}),
      };
      await db.batch([
        db.update(users).set(patch).where(eq(users.id, existing.id)),
        ...auditInserts(db, me.id, diffEntries(ENTITY, existing.id, existing, patch)),
      ]);
      return c.json(await loadUser(db, existing.id), 200);
    }

    const name = input.name ?? null;
    // The new id is not known before the batch runs, so the audit row looks it up by email inside the batch.
    await db.batch([
      db.insert(users).values({ email: input.email, name, role, active: true, createdBy: me.id }),
      db.insert(auditLog).values({
        userId: me.id,
        action: 'create',
        entity: ENTITY,
        entityId: sql`(select cast(${users.id} as text) from ${users} where ${users.email} = ${input.email})`,
        newValue: JSON.stringify({ email: input.email, name, role }),
      }),
    ]);
    const created = await db.select(adminColumns).from(users).where(eq(users.email, input.email)).get();
    return c.json(created!, 201);
  })

  /** Rename (admin on users, sysad on admins and users) or change role (sysad only, admin <-> user). */
  .patch('/:id', async (c) => {
    const me = c.var.user;
    const db = c.var.db;
    const id = idParam(c);
    const input = await body(c, patchSchema);
    const target = await loadUser(db, id);

    const renamingSelf = target.id === me.id && input.role === undefined;
    if (!renamingSelf && !canManage(me, target)) throw forbidden();

    const patch: { name?: string | null; role?: Role } = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.role !== undefined && input.role !== target.role) {
      if (me.role !== 'sysad') throw forbidden('Only the sysad can change roles');
      if (input.role === 'sysad') throw forbidden('The sysad is assigned only by the sysad script');
      if (target.id === me.id) throw forbidden('You cannot change your own role');
      patch.role = input.role;
    }

    const entries = diffEntries(ENTITY, id, target, patch);
    if (entries.length > 0) {
      await db.batch([db.update(users).set(patch).where(eq(users.id, id)), ...auditInserts(db, me.id, entries)]);
    }
    return c.json(await loadUser(db, id));
  })

  /** Block sign-in immediately: mark inactive and revoke every session, in one batch. */
  .post('/:id/deactivate', async (c) => {
    const me = c.var.user;
    const db = c.var.db;
    const id = idParam(c);
    const target = await loadUser(db, id);
    if (target.id === me.id) throw forbidden('You cannot deactivate yourself');
    if (!canManage(me, target)) throw forbidden();
    if (!target.active) throw conflict('This user is already deactivated');

    const patch = { active: false, deactivatedAt: nowIso() };
    await db.batch([
      db.update(users).set(patch).where(eq(users.id, id)),
      revokeUserSessions(db, id),
      ...auditInserts(db, me.id, diffEntries(ENTITY, id, target, patch)),
    ]);
    return c.json(await loadUser(db, id));
  })

  .post('/:id/reactivate', async (c) => {
    const me = c.var.user;
    const db = c.var.db;
    const id = idParam(c);
    const target = await db.select(withSub).from(users).where(eq(users.id, id)).get();
    if (!target) throw notFound('User');
    if (target.id === me.id) throw forbidden();
    if (!canManage(me, target)) throw forbidden();
    if (target.active) throw conflict('This user is already active');

    const patch = { active: true, deactivatedAt: null, googleSub: null };
    await db.batch([
      db.update(users).set(patch).where(eq(users.id, id)),
      ...auditInserts(db, me.id, diffEntries(ENTITY, id, target, patch)),
    ]);
    return c.json(await loadUser(db, id));
  });
