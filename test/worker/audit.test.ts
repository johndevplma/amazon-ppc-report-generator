import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { client, createUser, signedIn } from './helpers';

/** Insert audit rows directly with controlled timestamps. Returns their ids in insert order. */
async function insertAudit(rows: { at: string; userId: number | null; entity: string; entityId: string; field?: string; oldValue?: string; newValue?: string; action?: string }[]) {
  const ids: number[] = [];
  for (const r of rows) {
    const row = await env.DB.prepare(
      'INSERT INTO audit_log (at, user_id, action, entity, entity_id, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
    )
      .bind(r.at, r.userId, r.action ?? 'update', r.entity, r.entityId, r.field ?? null, r.oldValue ?? null, r.newValue ?? null)
      .first<{ id: number }>();
    ids.push(row!.id);
  }
  return ids;
}

describe('GET /api/audit', () => {
  let api: ReturnType<typeof client>;
  let actor: { id: number; email: string };
  let other: { id: number; email: string };
  let ids: number[];

  beforeAll(async () => {
    const s = await signedIn('user', 'history.viewer@example.com');
    api = s.api;
    actor = await createUser('admin', 'history.actor@example.com');
    other = await createUser('user', 'history.other@example.com');
    ids = await insertAudit([
      { at: '2026-11-01T10:00:00.000Z', userId: actor.id, entity: 'account', entityId: '1', action: 'create', newValue: '{"name":"Acme"}' },
      { at: '2026-11-02T10:00:00.000Z', userId: other.id, entity: 'account', entityId: '1', field: 'name', oldValue: 'Acme', newValue: 'Acme US' },
      { at: '2026-11-03T23:59:59.000Z', userId: actor.id, entity: 'brand', entityId: '7', field: 'name', oldValue: 'A', newValue: 'B' },
      { at: '2026-11-04T00:00:00.000Z', userId: null, entity: 'user', entityId: '3', field: 'role', oldValue: 'admin', newValue: 'sysad' },
      { at: '2026-11-05T08:00:00.000Z', userId: actor.id, entity: 'account', entityId: '2', action: 'delete' },
    ]);
  });

  it('is readable by any signed-in user, newest first, with the actor', async () => {
    const r = await api.get('/api/audit?entity=account');
    expect(r.status).toBe(200);
    expect(r.body.items.map((x: { id: number }) => x.id)).toEqual([ids[4], ids[1], ids[0]]);
    expect(r.body.items[1]).toEqual({
      id: ids[1],
      at: '2026-11-02T10:00:00.000Z',
      action: 'update',
      entity: 'account',
      entityId: '1',
      field: 'name',
      oldValue: 'Acme',
      newValue: 'Acme US',
      actor: { id: other.id, name: expect.any(String), email: 'history.other@example.com' },
    });
    expect(r.body.nextBefore).toBeNull();
  });

  it('returns actor null for system actions', async () => {
    const r = await api.get('/api/audit?entity=user&entityId=3');
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0].actor).toBeNull();
  });

  it('filters by entity + entityId, by user, and by date range (to = whole day, inclusive)', async () => {
    const byId = await api.get('/api/audit?entity=account&entityId=1');
    expect(byId.body.items.map((x: { id: number }) => x.id)).toEqual([ids[1], ids[0]]);

    const byUser = await api.get(`/api/audit?userId=${actor.id}`);
    expect(byUser.body.items.map((x: { id: number }) => x.id)).toEqual([ids[4], ids[2], ids[0]]);

    const range = await api.get('/api/audit?from=2026-11-02&to=2026-11-03');
    expect(range.body.items.map((x: { id: number }) => x.id)).toEqual([ids[2], ids[1]]);

    const instants = await api.get(`/api/audit?from=${encodeURIComponent('2026-11-03T23:59:59.000Z')}&to=${encodeURIComponent('2026-11-05T00:00:00.000Z')}`);
    expect(instants.body.items.map((x: { id: number }) => x.id)).toEqual([ids[3], ids[2]]);
  });

  it('paginates with ?before=<id>&limit', async () => {
    const window = `from=2026-11-01&to=2026-11-05`;
    const p1 = await api.get(`/api/audit?${window}&limit=2`);
    expect(p1.body.items.map((x: { id: number }) => x.id)).toEqual([ids[4], ids[3]]);
    expect(p1.body.nextBefore).toBe(ids[3]);
    const p2 = await api.get(`/api/audit?${window}&limit=2&before=${p1.body.nextBefore}`);
    expect(p2.body.items.map((x: { id: number }) => x.id)).toEqual([ids[2], ids[1]]);
    const p3 = await api.get(`/api/audit?${window}&limit=2&before=${p2.body.nextBefore}`);
    expect(p3.body.items.map((x: { id: number }) => x.id)).toEqual([ids[0]]);
    expect(p3.body.nextBefore).toBeNull();
  });

  it('rejects bad filters with 400', async () => {
    expect((await api.get('/api/audit?limit=0')).status).toBe(400);
    expect((await api.get('/api/audit?limit=500')).status).toBe(400);
    expect((await api.get('/api/audit?from=yesterday')).status).toBe(400);
    expect((await api.get('/api/audit?userId=abc')).status).toBe(400);
  });

  it('lists the distinct entities', async () => {
    const r = await api.get('/api/audit/entities');
    expect(r.body.items).toEqual(expect.arrayContaining(['account', 'brand', 'user']));
  });

  it('rejects anonymous requests', async () => {
    expect((await client().get('/api/audit')).status).toBe(401);
  });

  it('records user changes made through the API', async () => {
    const sysad = await signedIn('sysad');
    const created = await sysad.api.post('/api/users', { email: 'audited@example.com', role: 'admin' });
    const r = await api.get(`/api/audit?entity=user&entityId=${created.body.id}`);
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0]).toMatchObject({ action: 'create', actor: { id: sysad.user.id, email: sysad.user.email } });
  });
});
