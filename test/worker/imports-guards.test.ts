/**
 * Route-level tests of the batch guards: a competing write is made to land between a route's read and its batch,
 * by wrapping the D1 binding. The hook fires on the first `batch()` after a guard statement was prepared
 * (guards are recognized by their abort marker), i.e. exactly between the read and the write.
 */
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/worker/app';
import type { Env } from '../../src/worker/env';
import { createUser, sessionCookie, signedIn } from './helpers';

const ORIGIN = 'http://localhost:5173';
const GUARD_MARKER = "SELECT NULL, 0, 'apr'";

let seq = 0;

async function insert(q: string, ...args: unknown[]) {
  const r = await env.DB.prepare(`${q} RETURNING id`).bind(...args).first<{ id: number }>();
  return r!.id;
}
const count = async (q: string, ...args: unknown[]) => (await env.DB.prepare(q).bind(...args).first<{ n: number }>())!.n;

async function store(n = 2) {
  const s = ++seq;
  const accountId = await insert('INSERT INTO accounts (name) VALUES (?)', `Guard store ${s}`);
  const brandId = await insert('INSERT INTO brands (name) VALUES (?)', `Guard brand ${s}`);
  const list: string[] = [];
  for (let i = 0; i < n; i++) {
    const asin = `G${String(s).padStart(4, '0')}${String(i).padStart(5, '0')}`;
    const asinId = await insert('INSERT INTO asins (asin, brand_id) VALUES (?, ?)', asin, brandId);
    await insert('INSERT INTO listings (account_id, asin_id) VALUES (?, ?)', accountId, asinId);
    list.push(asin);
  }
  return { accountId, asins: list };
}

async function period() {
  const y = 3000 + ++seq;
  const id = await insert('INSERT INTO periods (start_date, end_date) VALUES (?, ?)', `${y}-01-01`, `${y}-01-31`);
  return { id, startDate: `${y}-01-01`, endDate: `${y}-01-31`, y };
}

const addImport = (periodId: number, accountId: number, type: 'apr' | 'br' | 'no_ads' = 'br') =>
  insert("INSERT INTO imports (period_id, account_id, type, filename) VALUES (?, ?, ?, 'x')", periodId, accountId, type);

/** A D1 binding that runs `before()` once, right before the first batch that follows a guard's prepare. */
function hookedDb(before: () => Promise<unknown>) {
  const real = env.DB;
  let armed = false;
  let fired = false;
  const db = new Proxy(real, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (q: string) => {
          if (q.includes(GUARD_MARKER)) armed = true;
          return target.prepare(q);
        };
      }
      if (prop === 'batch') {
        return async (stmts: D1PreparedStatement[]) => {
          if (armed && !fired) {
            fired = true;
            await before();
          }
          return target.batch(stmts);
        };
      }
      const v = Reflect.get(target, prop) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return { db, fired: () => fired };
}

async function call(db: D1Database, cookie: string, method: string, path: string, data?: unknown) {
  const ctx = createExecutionContext();
  const res = await createApp().fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        'x-requested-with': 'fetch',
        cookie,
        ...(data !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: data !== undefined ? JSON.stringify(data) : undefined,
    }),
    { ...(env as unknown as Env), DB: db },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return { status: res.status, body: (await res.json()) as any };
}

const brFile = (asins: string[]) => ({
  type: 'br',
  filename: 'br.csv',
  rowCount: asins.length,
  usedRowCount: asins.length,
  warnings: [],
  excludedAsins: [],
  totals: asins.map((asin) => ({ asin, salesCents: 100, units: 1 })),
});

async function session() {
  const u = await createUser('user');
  return sessionCookie(u.id);
}

const deleteAudits = (ids: number[]) =>
  count(`SELECT count(*) AS n FROM audit_log WHERE entity = 'import' AND action = 'delete' AND entity_id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids.map(String)));

describe('save: stale guard inside the batch', () => {
  it('a competing import that lands after the read gives 409 stale and writes nothing', async () => {
    const cookie = await session();
    const s = await store();
    const p = await period();
    let competing = 0;
    const h = hookedDb(async () => {
      competing = await addImport(p.id, s.accountId, 'apr');
    });
    const before = await count('SELECT count(*) AS n FROM audit_log');
    const r = await call(h.db, cookie, 'POST', `/api/periods/${p.id}/accounts/${s.accountId}/imports`, { files: [brFile(s.asins)], replaces: [] });
    expect(h.fired()).toBe(true);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('stale');
    expect(await count('SELECT count(*) AS n FROM imports WHERE period_id = ?', p.id)).toBe(1); // only the competing one
    expect(await count('SELECT count(*) AS n FROM imports WHERE id = ?', competing)).toBe(1);
    expect(await count('SELECT count(*) AS n FROM audit_log')).toBe(before);
  });

  it('a save into a period deleted after the read gives 409 stale, not a 500', async () => {
    const cookie = await session();
    const s = await store();
    const p = await period();
    const h = hookedDb(() => env.DB.prepare('DELETE FROM periods WHERE id = ?').bind(p.id).run());
    const r = await call(h.db, cookie, 'POST', `/api/periods/${p.id}/accounts/${s.accountId}/imports`, { files: [brFile(s.asins)], replaces: [] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('stale');
    expect(await count('SELECT count(*) AS n FROM imports WHERE period_id = ?', p.id)).toBe(0);
  });
});

describe('store delete: deletes exactly what it read', () => {
  it('an import saved after the read gives 409 stale; nothing deleted, nothing audited', async () => {
    const cookie = await session();
    const s = await store();
    const p = await period();
    const a = await addImport(p.id, s.accountId, 'br');
    let competing = 0;
    const h = hookedDb(async () => {
      competing = await addImport(p.id, s.accountId, 'apr');
    });
    const r = await call(h.db, cookie, 'DELETE', `/api/periods/${p.id}/accounts/${s.accountId}/imports`);
    expect(h.fired()).toBe(true);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('stale');
    expect(await count('SELECT count(*) AS n FROM imports WHERE id IN (?, ?)', a, competing)).toBe(2);
    expect(await deleteAudits([a, competing])).toBe(0);
  });

  it('an import removed after the read gives 409 stale; the rest stays', async () => {
    const cookie = await session();
    const s = await store();
    const p = await period();
    const a = await addImport(p.id, s.accountId, 'br');
    const b = await addImport(p.id, s.accountId, 'apr');
    const h = hookedDb(() => env.DB.prepare('DELETE FROM imports WHERE id = ?').bind(b).run());
    const r = await call(h.db, cookie, 'DELETE', `/api/periods/${p.id}/accounts/${s.accountId}/imports`);
    expect(r.status).toBe(409);
    expect(await count('SELECT count(*) AS n FROM imports WHERE id = ?', a)).toBe(1);
    expect(await deleteAudits([a, b])).toBe(0);
  });

  it('another store of the same period does not trip the guard', async () => {
    const cookie = await session();
    const s = await store();
    const other = await store();
    const p = await period();
    const a = await addImport(p.id, s.accountId, 'br');
    const h = hookedDb(() => addImport(p.id, other.accountId, 'br'));
    const r = await call(h.db, cookie, 'DELETE', `/api/periods/${p.id}/accounts/${s.accountId}/imports`);
    expect(r.status).toBe(200);
    expect(r.body.deletedImportIds).toEqual([a]);
  });

  it('deletes 15+ imports in one batch with one audit row each (audit insert chunking)', async () => {
    const { api } = await signedIn();
    const s = await store();
    const p = await period();
    const ids: number[] = [];
    for (let i = 0; i < 16; i++) ids.push(await addImport(p.id, s.accountId, 'apr'));
    ids.push(await addImport(p.id, s.accountId, 'br'));
    const r = await api.del(`/api/periods/${p.id}/accounts/${s.accountId}/imports`);
    expect(r.status).toBe(200);
    expect([...r.body.deletedImportIds].sort((x: number, y: number) => x - y)).toEqual(ids);
    expect(await deleteAudits(ids)).toBe(ids.length);
    expect(await count('SELECT count(*) AS n FROM imports WHERE period_id = ?', p.id)).toBe(0);
  });
});

describe('period delete: deletes exactly what it read, never orphans', () => {
  it('an import saved after the read gives 409 stale; period and imports stay, nothing audited', async () => {
    const cookie = await session();
    const s = await store();
    const p = await period();
    const a = await addImport(p.id, s.accountId, 'br');
    let competing = 0;
    const h = hookedDb(async () => {
      competing = await addImport(p.id, s.accountId, 'apr');
    });
    const r = await call(h.db, cookie, 'DELETE', `/api/periods/${p.id}`);
    expect(h.fired()).toBe(true);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('stale');
    expect(await count('SELECT count(*) AS n FROM periods WHERE id = ?', p.id)).toBe(1);
    expect(await count('SELECT count(*) AS n FROM imports WHERE id IN (?, ?)', a, competing)).toBe(2);
    expect(await deleteAudits([a, competing])).toBe(0);
    expect(await count("SELECT count(*) AS n FROM audit_log WHERE entity = 'period' AND action = 'delete' AND entity_id = ?", String(p.id))).toBe(0);
  });

  it('a period deleted by someone else after the read gives 404 and a single period audit row', async () => {
    const { cookie } = await signedIn();
    const p = await period();
    const h = hookedDb(() => call(env.DB, cookie, 'DELETE', `/api/periods/${p.id}`));
    const r = await call(h.db, cookie, 'DELETE', `/api/periods/${p.id}`);
    expect(r.status).toBe(404);
    expect(await count("SELECT count(*) AS n FROM audit_log WHERE entity = 'period' AND action = 'delete' AND entity_id = ?", String(p.id))).toBe(1);
  });

  it('deletes 120 imports across stores: one audit row each, no orphans (id and audit chunking)', async () => {
    const { api } = await signedIn();
    const p = await period();
    const stores = [await store(1), await store(1), await store(1)];
    const ids: number[] = [];
    for (let i = 0; i < 120; i++) ids.push(await addImport(p.id, stores[i % 3]!.accountId, i % 3 === 0 ? 'br' : 'apr'));
    await env.DB.prepare(
      "INSERT INTO import_totals (import_id, asin, sales_cents, units) SELECT value, 'B000000000', 1, 1 FROM json_each(?)",
    ).bind(JSON.stringify(ids)).run();
    const r = await api.del(`/api/periods/${p.id}`);
    expect(r.status).toBe(200);
    expect(r.body.deletedImportIds).toHaveLength(120);
    expect(await deleteAudits(ids)).toBe(120);
    expect(await count('SELECT count(*) AS n FROM imports WHERE period_id = ?', p.id)).toBe(0);
    expect(await count('SELECT count(*) AS n FROM import_totals WHERE import_id IN (SELECT value FROM json_each(?))', JSON.stringify(ids))).toBe(0);
  });
});

describe('single-file delete', () => {
  it('when the import is deleted by someone else after the read: 404 and no second audit row', async () => {
    const { cookie } = await signedIn();
    const s = await store();
    const p = await period();
    const a = await addImport(p.id, s.accountId, 'br');
    const h = hookedDb(() => call(env.DB, cookie, 'DELETE', `/api/imports/${a}`));
    const r = await call(h.db, cookie, 'DELETE', `/api/imports/${a}`);
    expect(h.fired()).toBe(true);
    expect(r.status).toBe(404);
    expect(await deleteAudits([a])).toBe(1);
  });

  it('concurrent deletes of one file: exactly one 200 and one audit row', async () => {
    const { api } = await signedIn();
    const s = await store();
    const p = await period();
    const a = await addImport(p.id, s.accountId, 'br');
    const [x, y] = await Promise.all([api.del(`/api/imports/${a}`), api.del(`/api/imports/${a}`)]);
    expect([x.status, y.status].sort()).toEqual([200, 404]);
    expect(await deleteAudits([a])).toBe(1);
  });
});
