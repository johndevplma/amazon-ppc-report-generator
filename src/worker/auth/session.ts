import { and, eq, gt, lte } from 'drizzle-orm';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { sessions, users } from '../db/schema';
import type { AppEnv, Db, Env, SessionUser } from '../env';
import { randomToken, sha256Hex } from '../lib/crypto';

export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const TOUCH_AFTER_MS = 60 * 60 * 1000;

/** Deployed environments use the `__Host-` prefix (Secure, Path=/, no Domain). Local http dev uses a plain name. */
export function isLocalEnv(env: Env) {
  return env.APP_ENV === 'local';
}
export function cookieName(env: Env, base: string) {
  return isLocalEnv(env) ? `pws_${base}` : `__Host-pws_${base}`;
}
export function cookieOptions(env: Env, maxAgeSeconds: number) {
  return {
    path: '/',
    httpOnly: true,
    secure: !isLocalEnv(env),
    sameSite: 'Lax' as const,
    maxAge: maxAgeSeconds,
  };
}

/**
 * Create a session row for `userId` and set the cookie. Only the SHA-256 of the token is stored.
 * In the same batch: delete the session this browser presented (if any, whoever it belonged to) and
 * the user's expired sessions, so old rows do not linger. Both deletes use indexes (id, user_id).
 */
export async function startSession(c: Context<AppEnv>, db: Db, userId: number) {
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  const previous = getCookie(c, cookieName(c.env, 'sid'));
  const cleanup =
    previous && previous.length <= 200 ? [db.delete(sessions).where(eq(sessions.id, await sha256Hex(previous)))] : [];
  await db.batch([
    db.delete(sessions).where(and(eq(sessions.userId, userId), lte(sessions.expiresAt, now.toISOString()))),
    ...cleanup,
    db.insert(sessions).values({ id, userId, expiresAt }),
  ]);
  setCookie(c, cookieName(c.env, 'sid'), token, cookieOptions(c.env, SESSION_TTL_MS / 1000));
}

export async function endSession(c: Context<AppEnv>, db: Db) {
  const token = getCookie(c, cookieName(c.env, 'sid'));
  if (token) await db.delete(sessions).where(eq(sessions.id, await sha256Hex(token)));
  deleteCookie(c, cookieName(c.env, 'sid'), { path: '/', secure: !isLocalEnv(c.env) });
}

/** Resolve the session cookie to an active user, or null. Inactive users never resolve. */
export async function loadSession(c: Context<AppEnv>, db: Db): Promise<{ user: SessionUser; sessionId: string } | null> {
  const token = getCookie(c, cookieName(c.env, 'sid'));
  if (!token || token.length > 200) return null;
  const id = await sha256Hex(token);
  const nowIso = new Date().toISOString();
  const row = await db
    .select({
      sessionId: sessions.id,
      lastSeenAt: sessions.lastSeenAt,
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, nowIso), eq(users.active, true)))
    .get();
  if (!row) return null;
  if (Date.now() - Date.parse(row.lastSeenAt) > TOUCH_AFTER_MS) {
    const touch = db.update(sessions).set({ lastSeenAt: nowIso }).where(eq(sessions.id, id)).run();
    try {
      c.executionCtx.waitUntil(touch);
    } catch {
      await touch;
    }
  }
  return {
    sessionId: row.sessionId,
    user: { id: row.id, email: row.email, name: row.name, role: row.role },
  };
}

/** Revoke every session of a user (used when a user is deactivated). Returns the statement for batching. */
export function revokeUserSessions(db: Db, userId: number) {
  return db.delete(sessions).where(eq(sessions.userId, userId));
}
