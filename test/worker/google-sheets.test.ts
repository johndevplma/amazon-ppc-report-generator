/**
 * Google Sheets access with a throwaway RSA key and a stubbed fetch (no real Google calls, no real keys).
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SheetFetchResult, SheetSyncStatus } from '../../src/shared/sheet-sync';
import { createApp } from '../../src/worker/app';
import { base64url, base64urlDecode } from '../../src/worker/lib/crypto';
import {
  clearGoogleTokenCache,
  fetchSheetGrids,
  googleConfig,
  padGrid,
  SHEETS_SCOPE,
  TOKEN_URL,
  type GoogleSheetConfig,
} from '../../src/worker/lib/google-sheets';
import { createUser, ORIGIN, sessionCookie } from './helpers';

const EMAIL = 'sync-bot@test-project.iam.gserviceaccount.com';
let pem = '';
let publicKey: CryptoKey;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  publicKey = pair.publicKey;
  const der = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
  const b64 = btoa(String.fromCharCode(...der));
  pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
});

afterEach(() => {
  vi.restoreAllMocks();
  clearGoogleTokenCache();
});

const keyJson = () => JSON.stringify({ type: 'service_account', client_email: EMAIL, private_key: pem, token_uri: TOKEN_URL });
const cfg = (): GoogleSheetConfig => ({ clientEmail: EMAIL, privateKeyPem: pem, tokenUri: TOKEN_URL, sheetId: 'sheet-123' });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const RANGES = {
  valueRanges: [
    { range: "'PL ASINs Monitoring'!A1:ZZ", values: [['Account', 'ASIN', 'Notes'], ['Store A', 'B0TEST0001'], []] },
    { range: "'Pricing Position'!A1:ZZ" },
  ],
};

/** Stub Google: token endpoint + batchGet. Returns the recorded calls. */
function stubGoogle(sheets: () => Response | Promise<Response> = () => json(RANGES)) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    if (url === TOKEN_URL) return json({ access_token: 'tok-1', expires_in: 3600, token_type: 'Bearer' });
    if (url.startsWith('https://sheets.googleapis.com/')) return sheets();
    throw new Error(`unexpected fetch ${url}`);
  });
  return calls;
}

describe('googleConfig', () => {
  it('needs both the key JSON and a real SHEET_ID', () => {
    expect(googleConfig({})).toMatchObject({ configured: false, serviceAccountEmail: null });
    expect(googleConfig({ GOOGLE_SERVICE_ACCOUNT_JSON: '{bad' })).toMatchObject({ configured: false });
    expect(googleConfig({ GOOGLE_SERVICE_ACCOUNT_JSON: keyJson(), SHEET_ID: 'REPLACE_WITH_SHEET_ID' })).toEqual({
      configured: false,
      serviceAccountEmail: EMAIL,
      reason: 'SHEET_ID is not set',
    });
    const ok = googleConfig({ GOOGLE_SERVICE_ACCOUNT_JSON: keyJson(), SHEET_ID: ' abc ' });
    expect(ok).toMatchObject({ configured: true, config: { clientEmail: EMAIL, sheetId: 'abc' } });
  });
});

describe('fetchSheetGrids', () => {
  it('signs an RS256 JWT, gets a token, reads both tabs as display values and pads ragged rows', async () => {
    const calls = stubGoogle();
    const grids = await fetchSheetGrids(cfg());
    expect(grids).toEqual({
      monitoring: [
        ['Account', 'ASIN', 'Notes'],
        ['Store A', 'B0TEST0001', ''],
        ['', '', ''],
      ],
      pricing: [],
    });
    // Token request: JWT bearer grant with a valid signature and the read-only scope.
    const form = new URLSearchParams(String(calls[0]!.init!.body));
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [h, p, sig] = form.get('assertion')!.split('.') as [string, string, string];
    expect(JSON.parse(new TextDecoder().decode(base64urlDecode(h)))).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(new TextDecoder().decode(base64urlDecode(p)));
    expect(claims).toMatchObject({ iss: EMAIL, scope: SHEETS_SCOPE, aud: TOKEN_URL });
    expect(claims.exp - claims.iat).toBe(3600);
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, base64urlDecode(sig), new TextEncoder().encode(`${h}.${p}`));
    expect(valid).toBe(true);
    expect(base64url(base64urlDecode(sig))).toBe(sig);
    // batchGet: both ranges, formatted values, rows; bearer token.
    const u = new URL(calls[1]!.url);
    expect(u.pathname).toBe('/v4/spreadsheets/sheet-123/values:batchGet');
    expect(u.searchParams.getAll('ranges')).toEqual(["'PL ASINs Monitoring'!A1:ZZ", "'Pricing Position'!A1:ZZ"]);
    expect(u.searchParams.get('valueRenderOption')).toBe('FORMATTED_VALUE');
    expect(u.searchParams.get('majorDimension')).toBe('ROWS');
    expect(new Headers(calls[1]!.init!.headers).get('authorization')).toBe('Bearer tok-1');

    // The token is cached: a second read does not sign again.
    await fetchSheetGrids(cfg());
    expect(calls.map((c) => c.url === TOKEN_URL)).toEqual([true, false, false]);
  });

  it('maps Google errors to clear API errors', async () => {
    const expectError = async (res: () => Response, status: number, code: string, text?: string) => {
      clearGoogleTokenCache();
      vi.restoreAllMocks();
      stubGoogle(res);
      const err = (await fetchSheetGrids(cfg()).catch((e: unknown) => e)) as { status: number; code: string; message: string };
      expect([err.status, err.code]).toEqual([status, code]);
      if (text) expect(err.message).toContain(text);
    };
    await expectError(() => json({ error: { code: 403 } }, 403), 400, 'sheet_not_shared', EMAIL);
    await expectError(() => json({ error: { code: 404 } }, 404), 400, 'sheet_not_found');
    await expectError(
      () => json({ error: { code: 400, message: "Unable to parse range: 'Pricing Position'!A1:ZZ" } }, 400),
      400,
      'sheet_tab_missing',
      'Pricing Position',
    );
    await expectError(() => json({}, 503), 502, 'google_unreachable');
    await expectError(() => {
      throw new TypeError('network down');
    }, 502, 'google_unreachable');
  });

  it('403 with the Sheets API disabled is google_auth (enable the API), not sheet_not_shared', async () => {
    // Shapes Google uses: google.rpc.ErrorInfo reason, and the older errors[].reason.
    const disabled = {
      error: {
        code: 403,
        message: 'Google Sheets API has not been used in project 123 before or it is disabled.',
        status: 'PERMISSION_DENIED',
        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED', domain: 'googleapis.com' }],
      },
    };
    const legacy = { error: { code: 403, errors: [{ reason: 'accessNotConfigured', domain: 'usageLimits' }] } };
    for (const body of [disabled, legacy]) {
      clearGoogleTokenCache();
      vi.restoreAllMocks();
      stubGoogle(() => json(body, 403));
      const err = (await fetchSheetGrids(cfg()).catch((e: unknown) => e)) as { status: number; code: string; message: string };
      expect([err.status, err.code]).toEqual([400, 'google_auth']);
      expect(err.message).toContain("Enable the Google Sheets API for the service account's project");
    }
    // A plain permission denial is a sharing problem.
    clearGoogleTokenCache();
    vi.restoreAllMocks();
    stubGoogle(() => json({ error: { code: 403, message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } }, 403));
    const err = (await fetchSheetGrids(cfg()).catch((e: unknown) => e)) as { code: string };
    expect(err.code).toBe('sheet_not_shared');
  });

  it('401: drops the cached token and retries once with a new one; a second 401 is google_auth', async () => {
    // Retry succeeds.
    let sheetCalls = 0;
    const calls = stubGoogle(() => (++sheetCalls === 1 ? json({ error: { code: 401 } }, 401) : json(RANGES)));
    const grids = await fetchSheetGrids(cfg());
    expect(grids.monitoring[1]).toEqual(['Store A', 'B0TEST0001', '']);
    expect(calls.map((c) => (c.url === TOKEN_URL ? 'token' : 'sheets'))).toEqual(['token', 'sheets', 'token', 'sheets']);
    // The new token is cached: the next read needs no token call.
    await fetchSheetGrids(cfg());
    expect(calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(2);

    // Still 401 after the retry: google_auth, and the cache is empty.
    clearGoogleTokenCache();
    vi.restoreAllMocks();
    const calls2 = stubGoogle(() => json({ error: { code: 401 } }, 401));
    const err = (await fetchSheetGrids(cfg()).catch((e: unknown) => e)) as { status: number; code: string };
    expect([err.status, err.code]).toEqual([400, 'google_auth']);
    expect(calls2.filter((c) => c.url !== TOKEN_URL)).toHaveLength(2);
    vi.restoreAllMocks();
    const calls3 = stubGoogle();
    await fetchSheetGrids(cfg());
    expect(calls3[0]!.url).toBe(TOKEN_URL);
  });

  it('a refused key is a google_auth error', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ error: 'invalid_grant' }, 400));
    const err = (await fetchSheetGrids(cfg()).catch((e: unknown) => e)) as { code: string };
    expect(err.code).toBe('google_auth');
  });

  it('padGrid stringifies values', () => {
    expect(padGrid([[1, null], ['a']])).toEqual([
      ['1', ''],
      ['a', ''],
    ]);
    expect(padGrid(undefined)).toEqual([]);
  });
});

describe('routes with Google configured', () => {
  async function call(method: string, path: string) {
    const u = await createUser('user');
    const cookie = await sessionCookie(u.id);
    const res = await createApp().request(
      `${ORIGIN}${path}`,
      { method, headers: { origin: ORIGIN, 'x-requested-with': 'fetch', cookie, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' },
      { ...env, GOOGLE_SERVICE_ACCOUNT_JSON: keyJson(), SHEET_ID: 'sheet-123' },
    );
    return { status: res.status, body: (await res.json()) as any };
  }

  it('GET status reports configured and the email to share the sheet with; POST fetch returns grids', async () => {
    const status = await call('GET', '/api/sheet-sync');
    expect(status.status).toBe(200);
    expect(status.body as SheetSyncStatus).toMatchObject({ googleConfigured: true, serviceAccountEmail: EMAIL });
    stubGoogle();
    const f = await call('POST', '/api/sheet-sync/fetch');
    expect(f.status).toBe(200);
    expect((f.body as SheetFetchResult).grids.monitoring[1]).toEqual(['Store A', 'B0TEST0001', '']);
    expect(f.body.fetchedAt).toBeTruthy();
  });

  it('POST fetch: 403 from Google names the service account', async () => {
    stubGoogle(() => json({}, 403));
    const f = await call('POST', '/api/sheet-sync/fetch');
    expect(f.status).toBe(400);
    expect(f.body.error).toMatchObject({ code: 'sheet_not_shared', details: { serviceAccountEmail: EMAIL } });
  });
});
