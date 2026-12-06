import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { drizzle } from 'drizzle-orm/d1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/worker/app';
import { signInVerifiedGoogleUser } from '../../src/worker/auth/routes';
import { GOOGLE_JWKS_URL, GOOGLE_TOKEN_URL, IdTokenError, KID_REFETCH_INTERVAL_MS, resetJwksCache, verifyIdToken } from '../../src/worker/auth/google';
import * as schema from '../../src/worker/db/schema';
import type { Env } from '../../src/worker/env';
import { base64url, signJson, verifyJson } from '../../src/worker/lib/crypto';
import { createUser, sessionCookie } from './helpers';

const db = () => drizzle(env.DB, { schema });

// ---------------------------------------------------------------- allow-list

describe('signInVerifiedGoogleUser', () => {
  it('accepts a verified, listed, active user and binds the Google sub', async () => {
    const u = await createUser('user', 'listed@example.com');
    const r = await signInVerifiedGoogleUser(db(), { sub: 'sub-1', email: 'listed@example.com', email_verified: true });
    expect(r).toEqual({ ok: true, userId: u.id });
    const row = await env.DB.prepare('SELECT google_sub, last_login_at FROM users WHERE id = ?').bind(u.id).first<Record<string, string>>();
    expect(row!.google_sub).toBe('sub-1');
    expect(row!.last_login_at).toEqual(expect.any(String));
  });

  it('accepts email_verified as the string "true" and compares emails case-insensitively', async () => {
    const u = await createUser('user', 'mixed.case@example.com');
    const r = await signInVerifiedGoogleUser(db(), { sub: 's-mixed', email: ' Mixed.Case@EXAMPLE.com', email_verified: 'true' });
    expect(r).toEqual({ ok: true, userId: u.id });
  });

  it('rejects unverified emails', async () => {
    await createUser('user', 'unverified@example.com');
    expect(await signInVerifiedGoogleUser(db(), { sub: 's', email: 'unverified@example.com', email_verified: false })).toEqual({ ok: false, error: 'unverified' });
    expect(await signInVerifiedGoogleUser(db(), { sub: 's', email: 'unverified@example.com' })).toEqual({ ok: false, error: 'unverified' });
    expect(await signInVerifiedGoogleUser(db(), { sub: 's', email_verified: true })).toEqual({ ok: false, error: 'unverified' });
  });

  it('rejects emails that are not on the allow-list', async () => {
    expect(await signInVerifiedGoogleUser(db(), { sub: 's', email: 'stranger@example.com', email_verified: true })).toEqual({ ok: false, error: 'not_allowed' });
  });

  it('rejects deactivated users', async () => {
    await createUser('admin', 'inactive@example.com', false);
    expect(await signInVerifiedGoogleUser(db(), { sub: 's', email: 'inactive@example.com', email_verified: true })).toEqual({ ok: false, error: 'not_allowed' });
  });

  it('rejects a different Google account once a sub is bound', async () => {
    await createUser('user', 'bound@example.com');
    expect((await signInVerifiedGoogleUser(db(), { sub: 'first', email: 'bound@example.com', email_verified: true })).ok).toBe(true);
    expect(await signInVerifiedGoogleUser(db(), { sub: 'second', email: 'bound@example.com', email_verified: true })).toEqual({ ok: false, error: 'account_mismatch' });
    expect((await signInVerifiedGoogleUser(db(), { sub: 'first', email: 'bound@example.com', email_verified: true })).ok).toBe(true);
  });
});

// ---------------------------------------------------------------- ID token verification

const CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
const enc = (v: unknown) => base64url(new TextEncoder().encode(JSON.stringify(v)));

async function keypair(kid: string) {
  const kp = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  return { privateKey: kp.privateKey, jwk: { ...jwk, kid, alg: 'RS256', use: 'sig' } };
}

async function sign(privateKey: CryptoKey, claims: Record<string, unknown>, kid = 'k1') {
  const h = enc({ alg: 'RS256', kid, typ: 'JWT' });
  const p = enc(claims);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${h}.${p}`)));
  return `${h}.${p}.${base64url(sig)}`;
}

describe('verifyIdToken', () => {
  let good: Awaited<ReturnType<typeof keypair>>;
  let other: Awaited<ReturnType<typeof keypair>>;
  let fetcher: typeof fetch;
  const now = Date.UTC(2026, 11, 6, 12);
  const base = () => ({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: '1234567890',
    email: 'someone@example.com',
    email_verified: true,
    nonce: 'n-123',
    exp: Math.floor(now / 1000) + 600,
    iat: Math.floor(now / 1000),
  });
  const verify = (token: string) => verifyIdToken(token, { clientId: CLIENT_ID, nonce: 'n-123', fetcher, now });

  beforeEach(async () => {
    resetJwksCache();
    good ??= await keypair('k1');
    other ??= await keypair('k1');
    fetcher = (async () => new Response(JSON.stringify({ keys: [good.jwk] }), { headers: { 'cache-control': 'max-age=60' } })) as unknown as typeof fetch;
  });

  it('accepts a valid token', async () => {
    const claims = await verify(await sign(good.privateKey, base()));
    expect(claims).toMatchObject({ sub: '1234567890', email: 'someone@example.com' });
  });

  it('accepts the bare "accounts.google.com" issuer', async () => {
    await expect(verify(await sign(good.privateKey, { ...base(), iss: 'accounts.google.com' }))).resolves.toBeTruthy();
  });

  const rejects = async (token: string, code: string) => {
    const err = await verify(token).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IdTokenError);
    expect((err as Error).message).toBe(code);
  };

  it('rejects a bad signature (signed by another key with the same kid)', async () => {
    await rejects(await sign(other.privateKey, base()), 'bad_signature');
  });

  it('rejects a tampered payload', async () => {
    const [h, , s] = (await sign(good.privateKey, base())).split('.');
    await rejects(`${h}.${enc({ ...base(), email: 'attacker@example.com' })}.${s}`, 'bad_signature');
  });

  it('rejects an unknown kid and a non-RS256 alg', async () => {
    await rejects(await sign(good.privateKey, base(), 'nope'), 'unknown_kid');
    const [, p, s] = (await sign(good.privateKey, base())).split('.');
    await rejects(`${enc({ alg: 'none', kid: 'k1' })}.${p}.${s}`, 'bad_alg');
  });

  it('rejects a wrong issuer', async () => {
    await rejects(await sign(good.privateKey, { ...base(), iss: 'https://evil.example' }), 'bad_iss');
  });

  it('rejects a wrong audience', async () => {
    await rejects(await sign(good.privateKey, { ...base(), aud: 'someone-else' }), 'bad_aud');
  });

  it('rejects an expired token (beyond 60 s of skew)', async () => {
    await rejects(await sign(good.privateKey, { ...base(), exp: Math.floor(now / 1000) - 120 }), 'expired');
  });

  it('rejects a missing or different nonce', async () => {
    await rejects(await sign(good.privateKey, { ...base(), nonce: 'other' }), 'bad_nonce');
    const { nonce: _n, ...noNonce } = base();
    await rejects(await sign(good.privateKey, noNonce), 'bad_nonce');
  });

  it('rejects malformed tokens', async () => {
    await rejects('abc.def', 'malformed');
    await rejects('!!!.def.ghi', 'malformed');
  });

  it('refetches the JWKS once for an unknown kid (key rotation), at most once per interval', async () => {
    const rotated = await keypair('k2');
    let calls = 0;
    fetcher = (async () => {
      calls++;
      // First fetch: only the old key. Later fetches: the rotated key too.
      const keys = calls === 1 ? [good.jwk] : [good.jwk, rotated.jwk];
      return new Response(JSON.stringify({ keys }), { headers: { 'cache-control': 'max-age=3600' } });
    }) as unknown as typeof fetch;
    await verify(await sign(good.privateKey, base())); // fills the cache with [k1]
    expect(calls).toBe(1);
    await expect(verify(await sign(rotated.privateKey, base(), 'k2'))).resolves.toMatchObject({ sub: '1234567890' });
    expect(calls).toBe(2);
    // A forged kid right after: no refetch storm, just unknown_kid.
    await rejects(await sign(good.privateKey, base(), 'forged-1'), 'unknown_kid');
    await rejects(await sign(good.privateKey, base(), 'forged-2'), 'unknown_kid');
    expect(calls).toBe(2);
    // After the interval, one more refetch is allowed.
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + KID_REFETCH_INTERVAL_MS + 1);
    try {
      await rejects(await sign(good.privateKey, base(), 'forged-3'), 'unknown_kid');
      expect(calls).toBe(3);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('verifyJson', () => {
  it('returns null (never throws) for malformed tokens', async () => {
    for (const t of ['abc.!!!', '!!!.abc', 'a.b.c', '.', '', 'abc', '%%%.%%%']) {
      await expect(verifyJson(t, 'secret')).resolves.toBeNull();
    }
    const ok = await signJson({ a: 1 }, 'secret');
    await expect(verifyJson(ok, 'secret')).resolves.toEqual({ a: 1 });
  });
});

// ---------------------------------------------------------------- OAuth callback state

async function appFetch(path: string, envOverride: Partial<Env> = {}, init: RequestInit = {}, origin = 'http://localhost:5173') {
  const ctx = createExecutionContext();
  const res = await createApp().fetch(
    new Request(`${origin}${path}`, { redirect: 'manual', ...init }),
    { ...(env as unknown as Env), ...envOverride },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

describe('GET /api/auth/google/callback', () => {
  const expectStateError = (res: Response) => {
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/login?error=state');
    expect(res.headers.get('set-cookie') ?? '').not.toMatch(/pws_sid=[^;]/);
  };

  it('redirects to /login?error=state without the state cookie', async () => {
    expectStateError(await appFetch('/api/auth/google/callback?code=c&state=s'));
  });

  it('redirects to /login?error=state with a forged cookie', async () => {
    const forged = await signJson({ state: 's', nonce: 'n', verifier: 'v', exp: Date.now() + 60_000 }, 'not-the-secret');
    expectStateError(await appFetch('/api/auth/google/callback?code=c&state=s', {}, { headers: { cookie: `pws_oauth=${forged}` } }));
  });

  it('redirects to /login?error=state with a malformed cookie (not a 500)', async () => {
    expectStateError(await appFetch('/api/auth/google/callback?code=x&state=y', {}, { headers: { cookie: 'pws_oauth=abc.!!!' } }));
    expectStateError(await appFetch('/api/auth/google/callback?code=x&state=y', {}, { headers: { cookie: 'pws_oauth=!!!.abc' } }));
  });

  it('redirects to /login?error=state when the state does not match or has expired', async () => {
    const secret = (env as unknown as Env).SESSION_SECRET;
    const valid = await signJson({ state: 's', nonce: 'n', verifier: 'v', exp: Date.now() + 60_000 }, secret);
    expectStateError(await appFetch('/api/auth/google/callback?code=c&state=other', {}, { headers: { cookie: `pws_oauth=${valid}` } }));
    expectStateError(await appFetch('/api/auth/google/callback?state=s', {}, { headers: { cookie: `pws_oauth=${valid}` } }));
    const expired = await signJson({ state: 's', nonce: 'n', verifier: 'v', exp: Date.now() - 1 }, secret);
    expectStateError(await appFetch('/api/auth/google/callback?code=c&state=s', {}, { headers: { cookie: `pws_oauth=${expired}` } }));
  });
});

describe('GET /api/auth/google/callback: full flow with Google stubbed', () => {
  let key: Awaited<ReturnType<typeof keypair>>;
  let idClaims: Record<string, unknown>;
  const realFetch = globalThis.fetch;

  beforeEach(async () => {
    resetJwksCache();
    key ??= await keypair('cb1');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (u === GOOGLE_JWKS_URL) return new Response(JSON.stringify({ keys: [key.jwk] }));
      if (u === GOOGLE_TOKEN_URL) return new Response(JSON.stringify({ id_token: await sign(key.privateKey, idClaims, 'cb1') }));
      return realFetch(input);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const flow = async (claims: Record<string, unknown>, cookieExtra = '') => {
    const secret = (env as unknown as Env).SESSION_SECRET;
    const st = await signJson({ state: 'st', nonce: 'nn', verifier: 'vv', exp: Date.now() + 60_000 }, secret);
    idClaims = {
      iss: 'https://accounts.google.com',
      aud: CLIENT_ID,
      nonce: 'nn',
      exp: Math.floor(Date.now() / 1000) + 600,
      ...claims,
    };
    return appFetch('/api/auth/google/callback?code=c&state=st', {}, { headers: { cookie: `pws_oauth=${st}${cookieExtra}` } });
  };

  it('signs in a verified, allow-listed user: session cookie, sub bound', async () => {
    const u = await createUser('user', 'cb.ok@example.com');
    const res = await flow({ sub: 'cb-sub', email: 'cb.ok@example.com', email_verified: true });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
    expect(res.headers.get('set-cookie')).toMatch(/pws_sid=[^;]+/);
    const row = await env.DB.prepare('SELECT google_sub FROM users WHERE id = ?').bind(u.id).first<{ google_sub: string }>();
    expect(row!.google_sub).toBe('cb-sub');
  });

  it('an unverified email gets an error redirect and no session cookie', async () => {
    await createUser('user', 'cb.unverified@example.com');
    const res = await flow({ sub: 'cb-sub-2', email: 'cb.unverified@example.com', email_verified: false });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/login?error=unverified');
    expect(res.headers.get('set-cookie') ?? '').not.toMatch(/pws_sid=[^;]/);
  });

  it('an email not on the allow-list gets an error redirect and no session cookie', async () => {
    const res = await flow({ sub: 'cb-sub-3', email: 'cb.stranger@example.com', email_verified: true });
    expect(res.headers.get('location')).toBe('/login?error=not_allowed');
    expect(res.headers.get('set-cookie') ?? '').not.toMatch(/pws_sid=[^;]/);
  });

  it('replaces the session the browser already had', async () => {
    const u = await createUser('user', 'cb.replace@example.com');
    const old = await sessionCookie(u.id);
    const res = await flow({ sub: 'cb-sub-4', email: 'cb.replace@example.com', email_verified: true }, `; ${old}`);
    expect(res.headers.get('set-cookie')).toMatch(/pws_sid=[^;]+/);
    const n = await env.DB.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?').bind(u.id).first<{ n: number }>();
    expect(n!.n).toBe(1);
  });
});

// ---------------------------------------------------------------- dev sign-in is local-only

describe('dev sign-in', () => {
  const LOCAL: Partial<Env> = { DEV_LOGIN: '1', APP_ENV: 'local' };
  const post = (email: string, envOverride: Partial<Env>, origin = 'http://localhost:5173') =>
    appFetch(
      '/api/auth/dev-login',
      envOverride,
      {
        method: 'POST',
        headers: { origin, 'x-requested-with': 'fetch', 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      origin,
    );

  it('works only when DEV_LOGIN=1, APP_ENV=local and the host is localhost', async () => {
    await createUser('user', 'dev.user@example.com');
    const ok = await post('dev.user@example.com', LOCAL);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toMatch(/^pws_sid=[^;]+/);
    expect((await appFetch('/api/auth/dev-users', LOCAL)).status).toBe(200);
    expect((await post('dev.user@example.com', LOCAL, 'http://127.0.0.1:5173')).status).toBe(200);
    const cfg = await (await appFetch('/api/auth/config', LOCAL)).json<{ devLogin: boolean }>();
    expect(cfg.devLogin).toBe(true);
  });

  const blocked: [string, Partial<Env>, string?][] = [
    ['DEV_LOGIN unset', { DEV_LOGIN: undefined, APP_ENV: 'local' }],
    ['DEV_LOGIN = "true" (only "1" counts)', { DEV_LOGIN: 'true', APP_ENV: 'local' }],
    ['APP_ENV staging', { DEV_LOGIN: '1', APP_ENV: 'staging' }],
    ['APP_ENV production', { DEV_LOGIN: '1', APP_ENV: 'production' }],
    ['non-localhost host', LOCAL, 'https://app.example.com'],
    ['localhost-looking subdomain', LOCAL, 'http://localhost.evil.example'],
  ];
  for (const [label, override, origin] of blocked) {
    it(`404s and sets no session when ${label}`, async () => {
      await createUser('sysad', `dev-${label.replace(/\W+/g, '-')}@example.com`.toLowerCase());
      const email = `dev-${label.replace(/\W+/g, '-')}@example.com`.toLowerCase();
      const r = await post(email, override, origin);
      expect(r.status).toBe(404);
      expect(r.headers.get('set-cookie')).toBeNull();
      const list = await appFetch('/api/auth/dev-users', override, {}, origin);
      expect(list.status).toBe(404);
      const cfg = await (await appFetch('/api/auth/config', override, {}, origin)).json<{ devLogin: boolean }>();
      expect(cfg.devLogin).toBe(false);
    });
  }

  it('deletes the session the browser presented and the user\'s expired sessions, keeping the rest', async () => {
    const u = await createUser('user', 'dev.cleanup@example.com');
    const other = await createUser('user', 'dev.cleanup.other@example.com');
    const presented = await sessionCookie(u.id);
    const keep = await sessionCookie(u.id); // another device, still valid
    const otherKeep = await sessionCookie(other.id);
    await env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES ('expired-a', ?, '2020-01-01T00:00:00.000Z')").bind(u.id).run();
    await env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES ('expired-other', ?, '2020-01-01T00:00:00.000Z')").bind(other.id).run();
    const hash = async (cookie: string) => {
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(cookie.split('=')[1]!)));
      return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
    };
    const r = await appFetch('/api/auth/dev-login', LOCAL, {
      method: 'POST',
      headers: { origin: 'http://localhost:5173', 'x-requested-with': 'fetch', 'content-type': 'application/json', cookie: presented },
      body: JSON.stringify({ email: 'dev.cleanup@example.com' }),
    });
    expect(r.status).toBe(200);
    const ids = (await env.DB.prepare('SELECT id FROM sessions WHERE user_id IN (?, ?)').bind(u.id, other.id).all<{ id: string }>()).results.map((x) => x.id);
    expect(ids).not.toContain(await hash(presented));
    expect(ids).not.toContain('expired-a');
    expect(ids).toContain(await hash(keep));
    expect(ids).toContain(await hash(otherKeep));
    expect(ids).toContain('expired-other'); // another user's rows are not this sign-in's business
    expect(ids.filter((x) => x !== 'expired-other')).toHaveLength(3); // keep, otherKeep, the new one
  });

  it('never signs in a deactivated user', async () => {
    await createUser('user', 'dev.inactive@example.com', false);
    const r = await post('dev.inactive@example.com', LOCAL);
    expect(r.status).toBe(404);
    expect(r.headers.get('set-cookie')).toBeNull();
  });
});
