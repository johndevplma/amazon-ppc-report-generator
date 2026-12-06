import { env } from 'cloudflare:test';
import { drizzle } from 'drizzle-orm/d1';
import { describe, expect, it } from 'vitest';
import { signInVerifiedGoogleUser } from '../../src/worker/auth/routes';
import * as schema from '../../src/worker/db/schema';
import { auditFor, client, createUser, sessionCookie, signedIn } from './helpers';

const sessionsOf = async (userId: number) =>
  (await env.DB.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?').bind(userId).first<{ n: number }>())!.n;

describe('GET /api/users/options', () => {
  it('is available to every signed-in user with the exact UserOption shape', async () => {
    const { api } = await signedIn('user');
    const inactive = await createUser('user', 'gone.options@example.com', false);
    const r = await api.get('/api/users/options');
    expect(r.status).toBe(200);
    const row = r.body.items.find((u: { id: number }) => u.id === inactive.id);
    expect(row).toEqual({ id: inactive.id, name: expect.any(String), email: 'gone.options@example.com', active: false });
    for (const item of r.body.items) expect(Object.keys(item).sort()).toEqual(['active', 'email', 'id', 'name']);
  });

  it('rejects anonymous requests', async () => {
    expect((await client().get('/api/users/options')).status).toBe(401);
  });
});

describe('role: user', () => {
  it('gets 403 on every users endpoint except /options', async () => {
    const { api } = await signedIn('user');
    const other = await createUser('user');
    expect((await api.get('/api/users')).status).toBe(403);
    expect((await api.post('/api/users', { email: 'x1@example.com' })).status).toBe(403);
    expect((await api.patch(`/api/users/${other.id}`, { name: 'X' })).status).toBe(403);
    expect((await api.post(`/api/users/${other.id}/deactivate`)).status).toBe(403);
    expect((await api.post(`/api/users/${other.id}/reactivate`)).status).toBe(403);
    expect((await api.get('/api/users/options')).status).toBe(200);
  });
});

describe('role: admin', () => {
  it('lists users with the admin columns', async () => {
    const { api, user } = await signedIn('admin');
    const r = await api.get('/api/users');
    expect(r.status).toBe(200);
    const me = r.body.items.find((u: { id: number }) => u.id === user.id);
    expect(Object.keys(me).sort()).toEqual(
      ['active', 'createdAt', 'deactivatedAt', 'email', 'id', 'lastLoginAt', 'name', 'role'].sort(),
    );
  });

  it('adds a user (lowercased) and audits it in the same batch', async () => {
    const { api, user } = await signedIn('admin');
    const r = await api.post('/api/users', { email: '  New.Person@Example.COM ', name: ' New Person ' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ email: 'new.person@example.com', name: 'New Person', role: 'user', active: true });
    const rows = await auditFor('user', r.body.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'create', user_id: user.id, field: null });
    expect(JSON.parse(rows[0]!.new_value as string)).toEqual({ email: 'new.person@example.com', name: 'New Person', role: 'user' });
  });

  it('rejects invalid emails with field details', async () => {
    const { api } = await signedIn('admin');
    const r = await api.post('/api/users', { email: 'not-an-email' });
    expect(r.status).toBe(400);
    expect(r.body.error.details.email).toBeTruthy();
  });

  it('cannot create admins or the sysad', async () => {
    const { api } = await signedIn('admin');
    expect((await api.post('/api/users', { email: 'a-admin@example.com', role: 'admin' })).status).toBe(403);
    expect((await api.post('/api/users', { email: 'a-sysad@example.com', role: 'sysad' })).status).toBe(403);
    const none = await env.DB.prepare("SELECT count(*) AS n FROM users WHERE email IN ('a-admin@example.com','a-sysad@example.com')").first<{ n: number }>();
    expect(none!.n).toBe(0);
  });

  it('gets 409 for an email that is already active', async () => {
    const { api } = await signedIn('admin');
    const existing = await createUser('user', 'dupe@example.com');
    const r = await api.post('/api/users', { email: 'DUPE@example.com' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('conflict');
    expect(existing.id).toBeGreaterThan(0);
  });

  it('re-adding a deactivated user reactivates it (audited)', async () => {
    const { api, user } = await signedIn('admin');
    const gone = await createUser('user', 'back@example.com', false);
    const r = await api.post('/api/users', { email: 'back@example.com' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: gone.id, active: true, deactivatedAt: null });
    const rows = await auditFor('user', gone.id);
    expect(rows).toEqual([expect.objectContaining({ action: 'update', field: 'active', old_value: 'false', new_value: 'true', user_id: user.id })]);
  });

  it('cannot promote, rename or deactivate an admin, and cannot change roles at all', async () => {
    const { api } = await signedIn('admin');
    const otherAdmin = await createUser('admin');
    const plain = await createUser('user');
    expect((await api.patch(`/api/users/${plain.id}`, { role: 'admin' })).status).toBe(403);
    expect((await api.patch(`/api/users/${otherAdmin.id}`, { role: 'user' })).status).toBe(403);
    expect((await api.patch(`/api/users/${otherAdmin.id}`, { name: 'Renamed' })).status).toBe(403);
    expect((await api.post(`/api/users/${otherAdmin.id}/deactivate`)).status).toBe(403);
    const row = await env.DB.prepare('SELECT role, active FROM users WHERE id = ?').bind(plain.id).first();
    expect(row).toEqual({ role: 'user', active: 1 });
  });

  it('can rename a user and itself', async () => {
    const { api, user } = await signedIn('admin');
    const plain = await createUser('user');
    const r = await api.patch(`/api/users/${plain.id}`, { name: 'Maria VA' });
    expect(r.status).toBe(200);
    expect(r.body.name).toBe('Maria VA');
    expect((await auditFor('user', plain.id))[0]).toMatchObject({ field: 'name', new_value: 'Maria VA' });
    expect((await api.patch(`/api/users/${user.id}`, { name: 'Me' })).status).toBe(200);
  });

  it('deactivates a user: sessions revoked in the same request, next request 401', async () => {
    const { api, user } = await signedIn('admin');
    const victim = await signedIn('user');
    await sessionCookie(victim.user.id); // a second device
    expect((await victim.api.get('/api/me')).status).toBe(200);
    expect(await sessionsOf(victim.user.id)).toBe(2);

    const r = await api.post(`/api/users/${victim.user.id}/deactivate`);
    expect(r.status).toBe(200);
    expect(r.body.active).toBe(false);
    expect(r.body.deactivatedAt).toEqual(expect.any(String));
    expect(await sessionsOf(victim.user.id)).toBe(0);
    expect((await victim.api.get('/api/me')).status).toBe(401);

    const rows = await auditFor('user', victim.user.id);
    expect(rows.map((x) => x.field).sort()).toEqual(['active', 'deactivatedAt']);
    expect(rows.every((x) => x.user_id === user.id)).toBe(true);

    expect((await api.post(`/api/users/${victim.user.id}/deactivate`)).status).toBe(409);
    expect((await api.post(`/api/users/${victim.user.id}/reactivate`)).status).toBe(200);
    expect((await api.post(`/api/users/${victim.user.id}/reactivate`)).status).toBe(409);
  });

  it('even a stale session of a deactivated user is refused', async () => {
    const victim = await createUser('user', 'stale@example.com', false);
    const cookie = await sessionCookie(victim.id);
    expect((await client(cookie).get('/api/me')).status).toBe(401);
  });

  it('cannot deactivate itself or the sysad', async () => {
    const { api, user } = await signedIn('admin');
    const sysad = await createUser('sysad');
    expect((await api.post(`/api/users/${user.id}/deactivate`)).status).toBe(403);
    expect((await api.post(`/api/users/${sysad.id}/deactivate`)).status).toBe(403);
  });

  it('404s for unknown ids', async () => {
    const { api } = await signedIn('admin');
    expect((await api.post('/api/users/999999/deactivate')).status).toBe(404);
    expect((await api.patch('/api/users/abc', { name: 'x' })).status).toBe(404);
  });
});

describe('role: sysad', () => {
  it('creates admins but never a sysad', async () => {
    const { api } = await signedIn('sysad');
    const r = await api.post('/api/users', { email: 'made-admin@example.com', role: 'admin' });
    expect(r.status).toBe(201);
    expect(r.body.role).toBe('admin');
    expect((await api.post('/api/users', { email: 'made-sysad@example.com', role: 'sysad' })).status).toBe(403);
  });

  it('promotes and demotes between admin and user, audited', async () => {
    const { api, user } = await signedIn('sysad');
    const u = await createUser('user');
    const up = await api.patch(`/api/users/${u.id}`, { role: 'admin' });
    expect(up.status).toBe(200);
    expect(up.body.role).toBe('admin');
    const down = await api.patch(`/api/users/${u.id}`, { role: 'user' });
    expect(down.body.role).toBe('user');
    const rows = await auditFor('user', u.id);
    expect(rows.map((r) => [r.field, r.old_value, r.new_value, r.user_id])).toEqual([
      ['role', 'user', 'admin', user.id],
      ['role', 'admin', 'user', user.id],
    ]);
  });

  it('nobody grants sysad through the app, and the sysad role cannot be changed', async () => {
    const { api, user } = await signedIn('sysad');
    const u = await createUser('admin');
    expect((await api.patch(`/api/users/${u.id}`, { role: 'sysad' })).status).toBe(403);
    expect((await api.patch(`/api/users/${user.id}`, { role: 'admin' })).status).toBe(403);
    expect((await api.post(`/api/users/${user.id}/deactivate`)).status).toBe(403);
    const other = await createUser('sysad');
    expect((await api.post(`/api/users/${other.id}/deactivate`)).status).toBe(403);
  });

  it('deactivates and reactivates an admin', async () => {
    const { api } = await signedIn('sysad');
    const adm = await signedIn('admin');
    expect((await api.post(`/api/users/${adm.user.id}/deactivate`)).status).toBe(200);
    expect((await adm.api.get('/api/users')).status).toBe(401);
    expect((await api.post(`/api/users/${adm.user.id}/reactivate`)).status).toBe(200);
  });

  it('an admin cannot reactivate a deactivated admin, even via re-adding', async () => {
    const { api } = await signedIn('admin');
    const gone = await createUser('admin', 'gone-admin@example.com', false);
    expect((await api.post(`/api/users/${gone.id}/reactivate`)).status).toBe(403);
    expect((await api.post('/api/users', { email: 'gone-admin@example.com' })).status).toBe(403);
  });
});

describe('Google account binding on reactivation', () => {
  const sub = (id: number) => env.DB.prepare('SELECT google_sub FROM users WHERE id = ?').bind(id).first<{ google_sub: string | null }>();
  const bind = (id: number, s: string) => env.DB.prepare('UPDATE users SET google_sub = ? WHERE id = ?').bind(s, id).run();

  it('reactivating clears the bound Google sub (audited), so a new Google account can sign in', async () => {
    const { api, user } = await signedIn('admin');
    const u = await createUser('user', 'rebind.reactivate@example.com');
    await bind(u.id, 'old-sub');
    expect((await api.post(`/api/users/${u.id}/deactivate`)).status).toBe(200);
    expect((await sub(u.id))!.google_sub).toBe('old-sub');
    const r = await api.post(`/api/users/${u.id}/reactivate`);
    expect(r.status).toBe(200);
    expect(r.body).not.toHaveProperty('googleSub');
    expect((await sub(u.id))!.google_sub).toBeNull();
    expect(await auditFor('user', u.id)).toContainEqual(
      expect.objectContaining({ field: 'googleSub', old_value: 'old-sub', new_value: null, user_id: user.id }),
    );
    const db = drizzle(env.DB, { schema });
    expect(await signInVerifiedGoogleUser(db, { sub: 'new-sub', email: u.email, email_verified: true })).toEqual({ ok: true, userId: u.id });
  });

  it('re-adding a deactivated user through POST /api/users clears the sub too', async () => {
    const { api } = await signedIn('admin');
    const u = await createUser('user', 'rebind.readd@example.com', false);
    await bind(u.id, 'old-sub-2');
    expect((await api.post('/api/users', { email: u.email })).status).toBe(200);
    expect((await sub(u.id))!.google_sub).toBeNull();
    expect((await auditFor('user', u.id)).map((r) => r.field)).toContain('googleSub');
  });

  it('an unbound reactivation writes no googleSub audit row; an active user keeps the mismatch guard', async () => {
    const { api } = await signedIn('admin');
    const u = await createUser('user', 'rebind.none@example.com', false);
    expect((await api.post(`/api/users/${u.id}/reactivate`)).status).toBe(200);
    expect((await auditFor('user', u.id)).map((r) => r.field)).not.toContain('googleSub');
    const db = drizzle(env.DB, { schema });
    expect((await signInVerifiedGoogleUser(db, { sub: 'a', email: u.email, email_verified: true })).ok).toBe(true);
    expect(await signInVerifiedGoogleUser(db, { sub: 'b', email: u.email, email_verified: true })).toEqual({ ok: false, error: 'account_mismatch' });
  });
});
