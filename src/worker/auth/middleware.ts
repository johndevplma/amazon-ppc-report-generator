import type { MiddlewareHandler } from 'hono';
import type { AppEnv, SessionUser } from '../env';
import { ApiError, forbidden, unauthorized } from '../lib/http';
import { loadSession } from './session';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF guard for every state-changing request:
 *  - the custom header `X-Requested-With: fetch` (cross-site forms can't set it; cross-origin fetch would need CORS preflight, which we never allow),
 *  - and the Origin (or Sec-Fetch-Site when Origin is absent) must be this same origin.
 * Combined with SameSite=Lax cookies and JSON-only bodies.
 */
export const csrfGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (SAFE.has(c.req.method)) return next();
  const origin = c.req.header('origin');
  const self = new URL(c.req.url).origin;
  const sameOrigin = origin ? origin === self : c.req.header('sec-fetch-site') === 'same-origin';
  if (!sameOrigin || c.req.header('x-requested-with') !== 'fetch') {
    throw new ApiError(403, 'csrf', 'Cross-site request blocked');
  }
  return next();
};

export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const s = await loadSession(c, c.var.db);
  if (!s) throw unauthorized();
  c.set('user', s.user);
  c.set('sessionId', s.sessionId);
  return next();
};

export const requireRole =
  (...roles: SessionUser['role'][]): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    if (!roles.includes(c.var.user.role)) throw forbidden();
    return next();
  };
