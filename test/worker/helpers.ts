import { env } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';

export const ORIGIN = 'http://localhost:5173';

let seq = 0;

/** Insert a user directly (bypasses the API). */
export async function createUser(role: 'sysad' | 'admin' | 'user' = 'user', email?: string, active = true) {
  const e = (email ?? `user${++seq}-${role}@example.com`).toLowerCase();
  const row = await env.DB.prepare('INSERT INTO users (email, name, role, active) VALUES (?, ?, ?, ?) RETURNING id')
    .bind(e, `Test ${role} ${seq}`, role, active ? 1 : 0)
    .first<{ id: number }>();
  return { id: row!.id, email: e, role };
}

async function sha256Hex(s: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Create a session row for a user and return the Cookie header value. */
export async function sessionCookie(userId: number) {
  const token = `test-token-${userId}-${++seq}-${crypto.randomUUID()}`;
  await env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256Hex(token), userId, new Date(Date.now() + 86400000).toISOString())
    .run();
  return `pws_sid=${token}`;
}

/** Create a user of `role` and return a client bound to its session. */
export async function signedIn(role: 'sysad' | 'admin' | 'user' = 'user', email?: string) {
  const user = await createUser(role, email);
  const cookie = await sessionCookie(user.id);
  return { user, cookie, api: client(cookie) };
}

export interface ApiResult<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

/** Same-origin JSON client that sends the CSRF header like the SPA does. */
export function client(cookie?: string) {
  const call = async <T = any>(method: string, path: string, data?: unknown, extra: Record<string, string> = {}) => {
    const headers: Record<string, string> = {
      origin: ORIGIN,
      'x-requested-with': 'fetch',
      ...(cookie ? { cookie } : {}),
      ...(data !== undefined ? { 'content-type': 'application/json' } : {}),
      ...extra,
    };
    const res = await (exports as unknown as { default: Fetcher }).default.fetch(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers,
        body: data !== undefined ? JSON.stringify(data) : undefined,
        redirect: 'manual',
      }),
    );
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* not json */
    }
    return { status: res.status, body: parsed as T, headers: res.headers } satisfies ApiResult<T>;
  };
  return {
    get: <T = any>(p: string, h?: Record<string, string>) => call<T>('GET', p, undefined, h),
    post: <T = any>(p: string, d?: unknown, h?: Record<string, string>) => call<T>('POST', p, d ?? {}, h),
    patch: <T = any>(p: string, d?: unknown, h?: Record<string, string>) => call<T>('PATCH', p, d ?? {}, h),
    put: <T = any>(p: string, d?: unknown, h?: Record<string, string>) => call<T>('PUT', p, d ?? {}, h),
    del: <T = any>(p: string, d?: unknown, h?: Record<string, string>) => call<T>('DELETE', p, d, h),
  };
}

/** Audit rows for an entity, oldest first. */
export async function auditFor(entity: string, entityId?: string | number) {
  const q = entityId === undefined
    ? env.DB.prepare('SELECT * FROM audit_log WHERE entity = ? ORDER BY id').bind(entity)
    : env.DB.prepare('SELECT * FROM audit_log WHERE entity = ? AND entity_id = ? ORDER BY id').bind(entity, String(entityId));
  return (await q.all<Record<string, unknown>>()).results;
}
