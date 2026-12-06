import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { buildSysadSql } from '../../scripts/sysad-sql';
import { auditFor, client, createUser, sessionCookie, signedIn } from './helpers';

const userByEmail = (email: string) =>
  env.DB.prepare('SELECT id, email, role, active, deactivated_at FROM users WHERE email = ?').bind(email).first<{
    id: number;
    email: string;
    role: string;
    active: number;
    deactivated_at: string | null;
  }>();

const sysads = async () => (await env.DB.prepare("SELECT email FROM users WHERE role = 'sysad' ORDER BY id").all<{ email: string }>()).results.map((r) => r.email);

/** Run the script's SQL the way D1 does for a multi-statement command. */
const run = (email: string) => env.DB.exec(buildSysadSql(email));

describe('sysad script SQL', () => {
  it('adds a new email as sysad, is idempotent, and reassigns (previous sysad -> admin)', async () => {
    await run('First.Sysad@Example.com');
    const first = await userByEmail('first.sysad@example.com');
    expect(first).toMatchObject({ role: 'sysad', active: 1 });
    expect(await sysads()).toEqual(['first.sysad@example.com']);
    const created = await auditFor('user', first!.id);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ action: 'create', user_id: null, field: null });
    expect(JSON.parse(created[0]!.new_value as string)).toMatchObject({ email: 'first.sysad@example.com', role: 'sysad' });

    // Idempotent: same email again changes nothing and writes no audit rows.
    const auditCount = async () => (await env.DB.prepare('SELECT count(*) AS n FROM audit_log').first<{ n: number }>())!.n;
    const before = await auditCount();
    await run('first.sysad@example.com');
    expect(await sysads()).toEqual(['first.sysad@example.com']);
    expect(await auditCount()).toBe(before);
    expect((await env.DB.prepare("SELECT count(*) AS n FROM users WHERE email = 'first.sysad@example.com'").first<{ n: number }>())!.n).toBe(1);

    // Another email: becomes sysad, previous becomes admin.
    await run('second.sysad@example.com');
    const second = await userByEmail('second.sysad@example.com');
    expect(await sysads()).toEqual(['second.sysad@example.com']);
    expect(await userByEmail('first.sysad@example.com')).toMatchObject({ role: 'admin', active: 1 });
    expect(await auditFor('user', first!.id)).toEqual([
      expect.objectContaining({ action: 'create' }),
      expect.objectContaining({ action: 'update', field: 'role', old_value: 'sysad', new_value: 'admin', user_id: null }),
    ]);
    expect(await auditFor('user', second!.id)).toEqual([expect.objectContaining({ action: 'create', user_id: null })]);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM audit_log WHERE entity = 'user' AND entity_id IS NULL").first<{ n: number }>()).toEqual({ n: 0 });

    // Back to the first one: promoted from admin, second demoted.
    await run('first.sysad@example.com');
    expect(await sysads()).toEqual(['first.sysad@example.com']);
    expect((await userByEmail('second.sysad@example.com'))!.role).toBe('admin');
  });

  it('promotes and reactivates an existing deactivated account, audited', async () => {
    const u = await createUser('user', 'dormant@example.com', false);
    await env.DB.prepare("UPDATE users SET deactivated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").bind(u.id).run();
    await run('dormant@example.com');
    expect(await userByEmail('dormant@example.com')).toMatchObject({ role: 'sysad', active: 1, deactivated_at: null });
    const rows = await auditFor('user', u.id);
    expect(rows.map((r) => [r.field, r.old_value, r.new_value])).toEqual([
      ['role', 'user', 'sysad'],
      ['active', 'false', 'true'],
    ]);
  });

  it('clears a bound Google sub (audited), so the email can sign in again after a Google account change', async () => {
    const u = await createUser('admin', 'locked.out@example.com');
    await env.DB.prepare("UPDATE users SET google_sub = 'stale-sub' WHERE id = ?").bind(u.id).run();
    await run('locked.out@example.com');
    const row = await env.DB.prepare('SELECT role, google_sub FROM users WHERE id = ?').bind(u.id).first<{ role: string; google_sub: string | null }>();
    expect(row).toEqual({ role: 'sysad', google_sub: null });
    expect(await auditFor('user', u.id)).toContainEqual(
      expect.objectContaining({ action: 'update', field: 'googleSub', old_value: 'stale-sub', new_value: null, user_id: null }),
    );
    // Already the sysad and still bound: running it again unbinds again.
    await env.DB.prepare("UPDATE users SET google_sub = 'other-sub' WHERE id = ?").bind(u.id).run();
    await run('locked.out@example.com');
    expect((await env.DB.prepare('SELECT google_sub FROM users WHERE id = ?').bind(u.id).first<{ google_sub: string | null }>())!.google_sub).toBeNull();
  });

  it('the new sysad can use the app immediately', async () => {
    await run('ready.sysad@example.com');
    const id = (await userByEmail('ready.sysad@example.com'))!.id;
    const api = client(await sessionCookie(id));
    expect((await api.get('/api/me')).body.role).toBe('sysad');
    expect((await api.post('/api/users', { email: 'new.admin.by.sysad@example.com', role: 'admin' })).status).toBe(201);
    // an ordinary admin still cannot
    const adm = await signedIn('admin');
    expect((await adm.api.post('/api/users', { email: 'nope@example.com', role: 'admin' })).status).toBe(403);
  });

  it('refuses invalid emails before any SQL is built', () => {
    expect(() => buildSysadSql("x'; DROP TABLE users; --@example.com")).toThrow(/valid email/);
    expect(() => buildSysadSql('')).toThrow();
  });
});
