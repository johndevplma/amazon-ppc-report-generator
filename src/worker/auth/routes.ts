import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { users } from '../db/schema';
import type { AppEnv, Env } from '../env';
import { randomToken, sha256B64url, signJson, verifyJson } from '../lib/crypto';
import { body, notFound } from '../lib/http';
import { GOOGLE_AUTH_URL, GOOGLE_TOKEN_URL, IdTokenError, isEmailVerified, verifyIdToken } from './google';
import { cookieName, cookieOptions, endSession, isLocalEnv, startSession } from './session';

const OAUTH_TTL_S = 600;

interface OAuthState {
  state: string;
  nonce: string;
  verifier: string;
  exp: number;
}

/**
 * The local-only "pick a seeded user" sign-in. Enabled only when ALL hold:
 *  - DEV_LOGIN === '1' (set only in the gitignored .dev.vars; never in wrangler.jsonc or a secret),
 *  - APP_ENV === 'local',
 *  - the request host is localhost / 127.0.0.1.
 */
export function devLoginEnabled(env: Env, url: string): boolean {
  const host = new URL(url).hostname;
  return env.DEV_LOGIN === '1' && isLocalEnv(env) && (host === 'localhost' || host === '127.0.0.1');
}

function callbackUrl(reqUrl: string) {
  return `${new URL(reqUrl).origin}/api/auth/google/callback`;
}

const fail = (code: string) => `/login?error=${encodeURIComponent(code)}`;

export const authRoutes = new Hono<AppEnv>()
  /** Public: what sign-in options this deployment offers. */
  .get('/config', (c) =>
    c.json({ google: Boolean(c.env.GOOGLE_CLIENT_SECRET), devLogin: devLoginEnabled(c.env, c.req.url) }),
  )

  .get('/google/start', async (c) => {
    if (!c.env.GOOGLE_CLIENT_SECRET) return c.redirect(fail('google_not_configured'));
    const st: OAuthState = {
      state: randomToken(16),
      nonce: randomToken(16),
      verifier: randomToken(32),
      exp: Date.now() + OAUTH_TTL_S * 1000,
    };
    setCookie(c, cookieName(c.env, 'oauth'), await signJson(st, c.env.SESSION_SECRET), cookieOptions(c.env, OAUTH_TTL_S));
    const q = new URLSearchParams({
      client_id: c.env.GOOGLE_CLIENT_ID,
      redirect_uri: callbackUrl(c.req.url),
      response_type: 'code',
      scope: 'openid email profile',
      state: st.state,
      nonce: st.nonce,
      code_challenge: await sha256B64url(st.verifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return c.redirect(`${GOOGLE_AUTH_URL}?${q}`);
  })

  .get('/google/callback', async (c) => {
    const raw = getCookie(c, cookieName(c.env, 'oauth'));
    deleteCookie(c, cookieName(c.env, 'oauth'), { path: '/', secure: !isLocalEnv(c.env) });
    const st = raw ? await verifyJson<OAuthState>(raw, c.env.SESSION_SECRET) : null;
    const code = c.req.query('code');
    if (!st || st.exp < Date.now() || !code || c.req.query('state') !== st.state) return c.redirect(fail('state'));

    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: c.env.GOOGLE_CLIENT_ID,
        client_secret: c.env.GOOGLE_CLIENT_SECRET ?? '',
        redirect_uri: callbackUrl(c.req.url),
        grant_type: 'authorization_code',
        code_verifier: st.verifier,
      }),
    });
    if (!tokenRes.ok) return c.redirect(fail('google'));
    const { id_token } = (await tokenRes.json()) as { id_token?: string };
    if (!id_token) return c.redirect(fail('google'));

    let claims;
    try {
      claims = await verifyIdToken(id_token, { clientId: c.env.GOOGLE_CLIENT_ID, nonce: st.nonce });
    } catch (e) {
      if (e instanceof IdTokenError) return c.redirect(fail('token'));
      throw e;
    }
    const result = await signInVerifiedGoogleUser(c.var.db, claims);
    if (!result.ok) return c.redirect(fail(result.error));
    await startSession(c, c.var.db, result.userId);
    return c.redirect('/');
  })

  .post('/dev-login', async (c) => {
    if (!devLoginEnabled(c.env, c.req.url)) throw notFound('Route');
    const { email } = await body(c, z.object({ email: z.string().min(3) }));
    const u = await c.var.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, email.trim().toLowerCase()), eq(users.active, true)))
      .get();
    if (!u) throw notFound('Active user');
    await c.var.db.update(users).set({ lastLoginAt: new Date().toISOString() }).where(eq(users.id, u.id));
    await startSession(c, c.var.db, u.id);
    return c.json({ ok: true });
  })

  /** Local only: the users the dev sign-in can pick from. */
  .get('/dev-users', async (c) => {
    if (!devLoginEnabled(c.env, c.req.url)) throw notFound('Route');
    const rows = await c.var.db
      .select({ email: users.email, name: users.name, role: users.role })
      .from(users)
      .where(eq(users.active, true))
      .all();
    return c.json({ items: rows });
  })

  .post('/logout', async (c) => {
    await endSession(c, c.var.db);
    return c.json({ ok: true });
  });

/**
 * Allow-list check for a Google identity whose ID token is already verified.
 * Requires email_verified; compares lowercased emails; the account must be active.
 * Binds the Google `sub` on first sign-in and refuses a different `sub` later.
 */
export async function signInVerifiedGoogleUser(
  db: AppEnv['Variables']['db'],
  claims: { sub: string; email?: string; email_verified?: boolean | string; name?: string },
): Promise<{ ok: true; userId: number } | { ok: false; error: 'unverified' | 'not_allowed' | 'account_mismatch' }> {
  if (!claims.email || !isEmailVerified(claims)) return { ok: false, error: 'unverified' };
  const email = claims.email.trim().toLowerCase();
  const u = await db.select().from(users).where(eq(users.email, email)).get();
  if (!u || !u.active) return { ok: false, error: 'not_allowed' };
  if (u.googleSub && u.googleSub !== claims.sub) return { ok: false, error: 'account_mismatch' };
  await db
    .update(users)
    .set({ googleSub: claims.sub, name: u.name ?? claims.name ?? null, lastLoginAt: new Date().toISOString() })
    .where(eq(users.id, u.id));
  return { ok: true, userId: u.id };
}
