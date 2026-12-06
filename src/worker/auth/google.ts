import { base64urlDecode } from '../lib/crypto';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

export interface IdTokenClaims {
  iss: string;
  aud: string;
  sub: string;
  exp: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
}

export class IdTokenError extends Error {}

let jwksCache: { keys: JsonWebKey[]; expires: number } | null = null;
/** When the JWKS was last fetched because of an unknown `kid` (refetch-storm guard, per isolate). */
let lastKidRefetch = 0;
export const KID_REFETCH_INTERVAL_MS = 60_000;

async function getJwks(fetcher: typeof fetch, force = false): Promise<JsonWebKey[]> {
  if (!force && jwksCache && jwksCache.expires > Date.now()) return jwksCache.keys;
  const res = await fetcher(GOOGLE_JWKS_URL);
  if (!res.ok) throw new IdTokenError('jwks_fetch_failed');
  const json = (await res.json()) as { keys: JsonWebKey[] };
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1] ?? 3600);
  jwksCache = { keys: json.keys, expires: Date.now() + Math.min(maxAge, 86400) * 1000 };
  return json.keys;
}

/** Test hook. */
export function resetJwksCache() {
  jwksCache = null;
  lastKidRefetch = 0;
}

const findKey = (keys: JsonWebKey[], kid: string | undefined) => keys.find((k) => (k as { kid?: string }).kid === kid);

/**
 * The key for `kid`. Google rotates keys, so a kid missing from a still-fresh cache triggers one
 * refetch, at most once per KID_REFETCH_INTERVAL_MS, so forged kids cannot make us hammer Google.
 */
async function keyForKid(fetcher: typeof fetch, kid: string | undefined): Promise<JsonWebKey> {
  const cached = findKey(await getJwks(fetcher), kid);
  if (cached) return cached;
  const now = Date.now();
  if (now - lastKidRefetch >= KID_REFETCH_INTERVAL_MS) {
    lastKidRefetch = now;
    const fresh = findKey(await getJwks(fetcher, true), kid);
    if (fresh) return fresh;
  }
  throw new IdTokenError('unknown_kid');
}

/**
 * Verify a Google ID token: RS256 signature against Google's JWKS, then iss / aud / exp / nonce.
 * email_verified is checked by the caller (it decides the user-facing error).
 */
export async function verifyIdToken(
  idToken: string,
  opts: { clientId: string; nonce: string; fetcher?: typeof fetch; now?: number },
): Promise<IdTokenClaims> {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new IdTokenError('malformed');
  const [h, p, s] = parts as [string, string, string];
  let header: { alg: string; kid?: string };
  try {
    header = JSON.parse(new TextDecoder().decode(base64urlDecode(h))) as { alg: string; kid?: string };
  } catch {
    throw new IdTokenError('malformed');
  }
  if (header.alg !== 'RS256') throw new IdTokenError('bad_alg');
  const jwk = await keyForKid(opts.fetcher ?? fetch, header.kid);
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    base64urlDecode(s),
    new TextEncoder().encode(`${h}.${p}`),
  );
  if (!ok) throw new IdTokenError('bad_signature');
  const claims = JSON.parse(new TextDecoder().decode(base64urlDecode(p))) as IdTokenClaims;
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  if (!ISSUERS.has(claims.iss)) throw new IdTokenError('bad_iss');
  if (claims.aud !== opts.clientId) throw new IdTokenError('bad_aud');
  if (typeof claims.exp !== 'number' || claims.exp < now - 60) throw new IdTokenError('expired');
  if (!claims.nonce || claims.nonce !== opts.nonce) throw new IdTokenError('bad_nonce');
  return claims;
}

export function isEmailVerified(claims: Pick<IdTokenClaims, 'email_verified'>) {
  return claims.email_verified === true || claims.email_verified === 'true';
}
