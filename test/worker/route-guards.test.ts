/**
 * Route-wide guards: every non-auth route needs a session (401 without one), and every unsafe method needs the
 * CSRF header (403 without `X-Requested-With: fetch`, even with a valid session). The table is checked against the
 * app's registered routes, so a new route without an entry here fails the test.
 */
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/worker/app';
import { createUser, ORIGIN, sessionCookie } from './helpers';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Every non-auth route: [method, registered path, concrete path]. */
const ROUTES: [Method, string, string][] = [
  ['GET', '/api/me', '/api/me'],
  ['GET', '/api/users/options', '/api/users/options'],
  ['GET', '/api/users', '/api/users'],
  ['POST', '/api/users', '/api/users'],
  ['PATCH', '/api/users/:id', '/api/users/1'],
  ['POST', '/api/users/:id/deactivate', '/api/users/1/deactivate'],
  ['POST', '/api/users/:id/reactivate', '/api/users/1/reactivate'],
  ['GET', '/api/accounts', '/api/accounts'],
  ['GET', '/api/brands', '/api/brands'],
  ['GET', '/api/asins', '/api/asins'],
  ['GET', '/api/asins/:id', '/api/asins/1'],
  ['GET', '/api/asins/:id/buybox', '/api/asins/1/buybox'],
  ['GET', '/api/listings', '/api/listings'],
  ['GET', '/api/listings/deleted', '/api/listings/deleted'],
  ['GET', '/api/listings/:id/history', '/api/listings/1/history'],
  ['GET', '/api/periods', '/api/periods'],
  ['POST', '/api/periods', '/api/periods'],
  ['GET', '/api/periods/:id', '/api/periods/1'],
  ['GET', '/api/periods/:id/checklist', '/api/periods/1/checklist'],
  ['DELETE', '/api/periods/:id', '/api/periods/1'],
  ['POST', '/api/periods/:id/accounts/:accountId/imports', '/api/periods/1/accounts/1/imports'],
  ['POST', '/api/periods/:id/accounts/:accountId/no-ads', '/api/periods/1/accounts/1/no-ads'],
  ['DELETE', '/api/periods/:id/accounts/:accountId/imports', '/api/periods/1/accounts/1/imports'],
  ['DELETE', '/api/imports/:id', '/api/imports/1'],
  ['GET', '/api/reports', '/api/reports'],
  ['POST', '/api/reports', '/api/reports'],
  ['GET', '/api/reports/:id', '/api/reports/1'],
  ['PUT', '/api/reports/:id/content', '/api/reports/1/content'],
  ['POST', '/api/reports/:id/finalize', '/api/reports/1/finalize'],
  ['POST', '/api/reports/:id/duplicate', '/api/reports/1/duplicate'],
  ['DELETE', '/api/reports/:id', '/api/reports/1'],
  ['GET', '/api/sheet-sync', '/api/sheet-sync'],
  ['POST', '/api/sheet-sync/fetch', '/api/sheet-sync/fetch'],
  ['POST', '/api/sheet-sync/preview', '/api/sheet-sync/preview'],
  ['POST', '/api/sheet-sync/apply', '/api/sheet-sync/apply'],
  ['GET', '/api/audit', '/api/audit'],
  ['GET', '/api/audit/entities', '/api/audit/entities'],
];

const UNSAFE = new Set<Method>(['POST', 'PUT', 'PATCH', 'DELETE']);

async function rawFetch(method: Method, path: string, headers: Record<string, string>) {
  const res = await (exports as unknown as { default: Fetcher }).default.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { origin: ORIGIN, ...(UNSAFE.has(method) ? { 'content-type': 'application/json' } : {}), ...headers },
      body: UNSAFE.has(method) ? '{}' : undefined,
      redirect: 'manual',
    }),
  );
  return { status: res.status, body: (await res.json().catch(() => null)) as { error?: { code?: string } } | null };
}

describe('route guards', () => {
  it('the table lists every registered non-auth route', () => {
    const registered = createApp()
      .routes.filter((r) => r.method !== 'ALL' && !r.path.startsWith('/api/auth/'))
      .map((r) => `${r.method} ${r.path}`);
    const table = ROUTES.map(([m, p]) => `${m} ${p}`);
    expect([...new Set(registered)].sort()).toEqual([...table].sort());
  });

  for (const [method, pattern, path] of ROUTES) {
    it(`${method} ${pattern}: 401 without a session`, async () => {
      const r = await rawFetch(method, path, { 'x-requested-with': 'fetch' });
      expect(r.status).toBe(401);
    });

    if (UNSAFE.has(method)) {
      it(`${method} ${pattern}: 403 csrf without X-Requested-With, even signed in`, async () => {
        const u = await createUser('sysad');
        const r = await rawFetch(method, path, { cookie: await sessionCookie(u.id) });
        expect(r.status).toBe(403);
        expect(r.body?.error?.code).toBe('csrf');
      });
    }
  }
});
