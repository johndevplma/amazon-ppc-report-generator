import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { PeriodChecklist, PeriodListItem } from '../../src/shared/imports-api';
import { auditFor, client, signedIn } from './helpers';

let seq = 0;
const uniqueRange = () => {
  const n = ++seq;
  const year = 2000 + n;
  return { startDate: `${year}-01-01`, endDate: `${year}-01-31` };
};

async function insert(q: string, ...args: unknown[]) {
  const r = await env.DB.prepare(`${q} RETURNING id`).bind(...args).first<{ id: number }>();
  return r!.id;
}

describe('periods', () => {
  it('requires a session', async () => {
    expect((await client().get('/api/periods')).status).toBe(401);
    expect((await client().post('/api/periods', uniqueRange())).status).toBe(401);
  });

  it('creates a period and audits it', async () => {
    const { api, user } = await signedIn();
    const range = uniqueRange();
    const r = await api.post('/api/periods', range);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ id: expect.any(Number), ...range, createdAt: expect.any(String) });
    const audit = await auditFor('period', r.body.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'create', user_id: user.id });
    expect(JSON.parse(String(audit[0]!.new_value))).toEqual(range);
    expect((await api.get(`/api/periods/${r.body.id}`)).body).toEqual(r.body);
  });

  it('validates dates', async () => {
    const { api } = await signedIn();
    expect((await api.post('/api/periods', { startDate: '2024-02-10', endDate: '2024-02-01' })).status).toBe(400);
    expect((await api.post('/api/periods', { startDate: '2024-02-30', endDate: '2024-03-01' })).status).toBe(400);
    expect((await api.post('/api/periods', { startDate: '2024/02/01', endDate: '2024-03-01' })).status).toBe(400);
    // A one-day period is fine.
    expect((await api.post('/api/periods', { startDate: '1999-05-05', endDate: '1999-05-05' })).status).toBe(201);
  });

  it('blocks an exact duplicate range but allows overlaps', async () => {
    const { api } = await signedIn();
    const range = uniqueRange();
    expect((await api.post('/api/periods', range)).status).toBe(201);
    const dup = await api.post('/api/periods', range);
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('conflict');
    const year = range.startDate.slice(0, 4);
    expect((await api.post('/api/periods', { startDate: range.startDate, endDate: `${year}-01-15` })).status).toBe(201);
    expect((await api.post('/api/periods', { startDate: `${year}-01-10`, endDate: range.endDate })).status).toBe(201);
  });

  it('lists periods newest first with store counts', async () => {
    const { api } = await signedIn();
    const a = (await api.post('/api/periods', { startDate: '2090-01-01', endDate: '2090-01-31' })).body;
    const b = (await api.post('/api/periods', { startDate: '2091-01-01', endDate: '2091-01-31' })).body;
    const accountId = await insert('INSERT INTO accounts (name) VALUES (?)', `List store ${++seq}`);
    await insert("INSERT INTO imports (period_id, account_id, type) VALUES (?, ?, 'no_ads')", b.id, accountId);
    await insert("INSERT INTO imports (period_id, account_id, type, filename) VALUES (?, ?, 'br', 'x.csv')", b.id, accountId);
    const r = await api.get<{ items: PeriodListItem[] }>('/api/periods');
    expect(r.status).toBe(200);
    const ids = r.body.items.map((p) => p.id);
    expect(ids.indexOf(b.id)).toBeLessThan(ids.indexOf(a.id));
    const total = (await env.DB.prepare('SELECT count(*) AS n FROM accounts WHERE deleted_at IS NULL').first<{ n: number }>())!.n;
    expect(r.body.items.find((p) => p.id === b.id)).toMatchObject({ storesDone: 1, storesTotal: total, importCount: 2 });
    expect(r.body.items.find((p) => p.id === a.id)).toMatchObject({ storesDone: 0, storesTotal: total, importCount: 0 });
  });

  it('returns 404 for an unknown period', async () => {
    const { api } = await signedIn();
    expect((await api.get('/api/periods/999999/checklist')).status).toBe(404);
    expect((await api.del('/api/periods/999999')).status).toBe(404);
  });

  it('builds a checklist with every non-deleted account', async () => {
    const { api } = await signedIn();
    const p = (await api.post('/api/periods', uniqueRange())).body;
    const live = await insert('INSERT INTO accounts (name) VALUES (?)', `Checklist store ${++seq}`);
    const gone = await insert("INSERT INTO accounts (name, deleted_at) VALUES (?, '2024-01-01')", `Deleted store ${++seq}`);
    const r = await api.get<PeriodChecklist>(`/api/periods/${p.id}/checklist`);
    expect(r.status).toBe(200);
    expect(r.body.period).toEqual(p);
    const ids = r.body.rows.map((row) => row.accountId);
    expect(ids).toContain(live);
    expect(ids).not.toContain(gone);
    expect(r.body.storesTotal).toBe(r.body.rows.length);
    expect(r.body.rows.find((row) => row.accountId === live)).toMatchObject({
      apr: [],
      br: null,
      noAds: null,
      status: 'missing',
      listedAsins: [],
    });
  });
});
