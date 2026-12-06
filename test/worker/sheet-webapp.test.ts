/**
 * Reading the sheet through the Apps Script web app, with a stubbed fetch (no real Google calls; the URL only has
 * the documented format, the secret is made up).
 */
import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SheetFetchResult, SheetSyncStatus } from '../../src/shared/sheet-sync';
import { createApp } from '../../src/worker/app';
import { clearGoogleTokenCache, TOKEN_URL } from '../../src/worker/lib/google-sheets';
import { fetchWebAppGrids, WEBAPP_MAX_BYTES, webAppConfig } from '../../src/worker/lib/sheet-webapp';
import { createUser, ORIGIN, sessionCookie } from './helpers';

const URL_OK = 'https://script.google.com/macros/s/AKfycbTEST_deployment-id_123/exec';
const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
const ECHO = 'https://script.googleusercontent.com/macros/echo?user_content_key=abc&lib=xyz';
const cfg = { url: URL_OK, secret: SECRET };

afterEach(() => {
  vi.restoreAllMocks();
  clearGoogleTokenCache();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
const GRIDS = {
  ok: true,
  version: 1,
  monitoring: [['Account', 'ASIN', 'Notes'], ['Store A', 'B0TEST0001'], [12, null]],
  pricing: [['ASIN', 'Our Price']],
  fetchedAt: '2026-12-07T10:00:00.000Z',
};

type Call = { url: string; method: string; body: string | null; redirect: string | undefined };

/** Stub: the POST to /exec answers `exec()`; a GET of the echo URL answers `echo()`. */
function stub(exec: () => Response | Promise<Response>, echo: () => Response | Promise<Response> = () => json(GRIDS)) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : null, redirect: init?.redirect });
    if (url === URL_OK) return exec();
    if (url === ECHO) return echo();
    if (url === TOKEN_URL) throw new Error('the service account must not be used');
    throw new Error(`unexpected fetch ${url}`);
  });
  return calls;
}

async function failure(exec: () => Response | Promise<Response>, echo?: () => Response | Promise<Response>) {
  stub(exec, echo);
  return (await fetchWebAppGrids(cfg).catch((e: unknown) => e)) as { status: number; code: string; message: string };
}

describe('webAppConfig', () => {
  it('needs both values, the /exec URL form and a long secret; never echoes values', () => {
    expect(webAppConfig({})).toEqual({ state: 'absent' });
    expect(webAppConfig({ SHEET_WEBAPP_URL: URL_OK, SHEET_WEBAPP_SECRET: SECRET })).toEqual({ state: 'configured', config: cfg });
    expect(webAppConfig({ SHEET_WEBAPP_URL: 'https://script.google.com/a/macros/example.com/s/AKfy_x-1/exec', SHEET_WEBAPP_SECRET: SECRET }).state).toBe('configured');
    expect(webAppConfig({ SHEET_WEBAPP_URL: URL_OK })).toMatchObject({ state: 'invalid', reason: 'SHEET_WEBAPP_SECRET is not set' });
    expect(webAppConfig({ SHEET_WEBAPP_SECRET: SECRET })).toMatchObject({ state: 'invalid', reason: 'SHEET_WEBAPP_URL is not set' });
    for (const bad of [
      'http://script.google.com/macros/s/AKfy/exec',
      'https://script.google.com/macros/s/AKfy/dev',
      'https://evil.example.com/macros/s/AKfy/exec',
      'https://script.google.com.evil.com/macros/s/AKfy/exec',
      'https://script.google.com/macros/s/AKfy/exec?x=1',
    ]) {
      const r = webAppConfig({ SHEET_WEBAPP_URL: bad, SHEET_WEBAPP_SECRET: SECRET });
      expect(r.state, bad).toBe('invalid');
      expect(JSON.stringify(r)).not.toContain(bad);
    }
    const short = webAppConfig({ SHEET_WEBAPP_URL: URL_OK, SHEET_WEBAPP_SECRET: 'short' });
    expect(short.state).toBe('invalid');
    expect(JSON.stringify(short)).not.toContain('short"');
  });
});

describe('fetchWebAppGrids', () => {
  it('POSTs the secret, follows the 302 to googleusercontent.com with a GET, pads rows and stringifies cells', async () => {
    const calls = stub(() => redirect(ECHO));
    const grids = await fetchWebAppGrids(cfg);
    expect(grids.monitoring).toEqual([
      ['Account', 'ASIN', 'Notes'],
      ['Store A', 'B0TEST0001', ''],
      ['12', '', ''],
    ]);
    expect(grids.pricing).toEqual([['ASIN', 'Our Price']]);
    expect(calls.map((c) => [c.url, c.method])).toEqual([
      [URL_OK, 'POST'],
      [ECHO, 'GET'],
    ]);
    expect(JSON.parse(calls[0]!.body!)).toEqual({ secret: SECRET });
    // The secret is only sent to script.google.com.
    expect(calls[1]!.body).toBeNull();
  });

  it('also accepts a direct 200 answer', async () => {
    stub(() => json(GRIDS));
    expect((await fetchWebAppGrids(cfg)).pricing).toEqual([['ASIN', 'Our Price']]);
  });

  it('maps the script errors, HTML pages and network failures; never leaks the URL or the secret', async () => {
    const errors = [
      [await failure(() => redirect(ECHO), () => json({ ok: false, error: 'unauthorized' })), 400, 'sheet_webapp_secret', 'must equal the script property SYNC_SECRET'],
      [await failure(() => json({ ok: false, error: 'not_set_up' })), 400, 'sheet_webapp_secret', 'set SYNC_SECRET in the script’s properties'],
      [await failure(() => json({ ok: false, error: 'tab_missing', tab: 'Pricing Position' })), 400, 'sheet_tab_missing', '"Pricing Position"'],
      // "Who has access" is not Anyone: Google answers with a sign-in redirect or an HTML page.
      [await failure(() => redirect('https://accounts.google.com/ServiceLogin?continue=x')), 400, 'sheet_webapp_access', 'Who has access: Anyone'],
      [await failure(() => new Response('<!DOCTYPE html><html>Sign in</html>', { headers: { 'content-type': 'text/html' } })), 400, 'sheet_webapp_access', 'Anyone'],
      [await failure(() => redirect(ECHO), () => new Response('<html>Page not found</html>', { status: 404 })), 400, 'sheet_webapp_access', 'Anyone'],
      [await failure(() => json({ ok: true, monitoring: 'nope' })), 400, 'sheet_webapp_access', 'Anyone'],
      [await failure(() => json({}, 503)), 502, 'google_unreachable', 'could not be reached'],
      [await failure(() => {
        throw new TypeError('network down');
      }), 502, 'google_unreachable', 'could not be reached'],
      [await failure(() => {
        throw new DOMException('timed out', 'TimeoutError');
      }), 502, 'google_unreachable', 'could not be reached'],
    ] as const;
    for (const [err, status, code, text] of errors) {
      expect([err.status, err.code]).toEqual([status, code]);
      expect(err.message).toContain(text);
      expect(err.message).not.toContain(SECRET);
      expect(err.message).not.toContain('AKfycbTEST');
    }
  });

  it('refuses an answer over the size limit', async () => {
    const err = await failure(() => new Response('x', { headers: { 'content-length': String(WEBAPP_MAX_BYTES + 1) } }));
    expect(err.code).toBe('sheet_webapp_access');
    const big = new Uint8Array(WEBAPP_MAX_BYTES + 10).fill(32);
    const err2 = await failure(() => new Response(new Blob([big]).stream()));
    expect(err2.code).toBe('sheet_webapp_access');
  });
});

describe('routes: web app precedence and status', () => {
  const SA_JSON = JSON.stringify({ client_email: 'bot@p.iam.gserviceaccount.com', private_key: 'unused' });
  async function call(method: string, path: string, extra: Record<string, string>) {
    const u = await createUser('user');
    const cookie = await sessionCookie(u.id);
    const res = await createApp().request(
      `${ORIGIN}${path}`,
      { method, headers: { origin: ORIGIN, 'x-requested-with': 'fetch', cookie, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' },
      { ...env, ...extra },
    );
    return { status: res.status, body: (await res.json()) as any };
  }

  it('web app set: googleVia apps_script (no service-account email), fetch uses it even when a service account is set', async () => {
    const both = { SHEET_WEBAPP_URL: URL_OK, SHEET_WEBAPP_SECRET: SECRET, GOOGLE_SERVICE_ACCOUNT_JSON: SA_JSON, SHEET_ID: 'sheet-123' };
    const status = await call('GET', '/api/sheet-sync', both);
    expect(status.body as SheetSyncStatus).toMatchObject({ googleConfigured: true, googleVia: 'apps_script', serviceAccountEmail: null });
    const calls = stub(() => redirect(ECHO));
    const f = await call('POST', '/api/sheet-sync/fetch', both);
    expect(f.status).toBe(200);
    expect((f.body as SheetFetchResult).grids.monitoring[1]).toEqual(['Store A', 'B0TEST0001', '']);
    expect(calls.some((c) => c.url === TOKEN_URL)).toBe(false);
    expect(JSON.stringify(f.body)).not.toContain(SECRET);
  });

  it('service account only: googleVia service_account with the email', async () => {
    const status = await call('GET', '/api/sheet-sync', { GOOGLE_SERVICE_ACCOUNT_JSON: SA_JSON, SHEET_ID: 'sheet-123' });
    expect(status.body).toMatchObject({ googleConfigured: true, googleVia: 'service_account', serviceAccountEmail: 'bot@p.iam.gserviceaccount.com' });
  });

  it('malformed web app settings turn Google sync off with the reason (no fallback, no value echoed)', async () => {
    const bad = { SHEET_WEBAPP_URL: 'https://example.com/exec', SHEET_WEBAPP_SECRET: SECRET, GOOGLE_SERVICE_ACCOUNT_JSON: SA_JSON, SHEET_ID: 'sheet-123' };
    const status = await call('GET', '/api/sheet-sync', bad);
    expect(status.body).toMatchObject({ googleConfigured: false, googleVia: null, serviceAccountEmail: null });
    const f = await call('POST', '/api/sheet-sync/fetch', bad);
    expect(f.status).toBe(400);
    expect(f.body.error.code).toBe('not_configured');
    expect(f.body.error.message).toContain('SHEET_WEBAPP_URL must be the web app URL');
    expect(f.body.error.message).not.toContain('example.com');
    const none = await call('POST', '/api/sheet-sync/fetch', {});
    expect(none.body.error.message).toContain('SHEET_WEBAPP_URL and SHEET_WEBAPP_SECRET are not set');
  });
});
