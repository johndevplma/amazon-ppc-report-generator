/**
 * Read the Campaign Tracker sheet through the Apps Script web app in apps-script/Code.gs (recommended setup: no Google
 * Cloud project, no admin rights). The script is bound to the sheet, runs as its owner and answers a POST
 * `{ secret }` with the display values of both tabs.
 *
 * Config (both secrets: `wrangler secret put … --env <env>`, `.dev.vars` locally): SHEET_WEBAPP_URL (the deployment's
 * /exec URL) and SHEET_WEBAPP_SECRET (= the script property SYNC_SECRET). When set, this path takes precedence over
 * the service account (lib/google-sheets.ts). The URL and the secret never appear in errors, responses or logs.
 *
 * Redirects: Apps Script answers the POST with 302 to script.googleusercontent.com, where the result is read with a
 * GET. `fetch` with `redirect: 'follow'` does the same (302 after POST becomes GET), but following by hand lets us
 * refuse any host other than Google's and keeps the POST body (the secret) on script.google.com only.
 */
import { MONITORING_TAB, PRICING_TAB, type SheetGrids } from '../../shared/sheet-sync';
import type { Env } from '../env';
import { padGrid } from './google-sheets';
import { ApiError } from './http';

/** The /exec URL of a web app deployment (consumer or Workspace form). */
export const WEBAPP_URL_PATTERN = /^https:\/\/script\.google\.com\/(?:a\/macros\/[A-Za-z0-9.-]+|macros)\/s\/[A-Za-z0-9_-]+\/exec$/;
export const WEBAPP_SECRET_MIN = 16;
/** Largest answer accepted (two tabs of display values are far smaller). */
export const WEBAPP_MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;

export interface WebAppConfig {
  url: string;
  secret: string;
}

export type WebAppState =
  | { state: 'configured'; config: WebAppConfig }
  /** Set but unusable (one value missing, wrong URL form): the reason names the variable, never its value. */
  | { state: 'invalid'; reason: string }
  | { state: 'absent' };

export function webAppConfig(env: Pick<Env, 'SHEET_WEBAPP_URL' | 'SHEET_WEBAPP_SECRET'>): WebAppState {
  const url = (env.SHEET_WEBAPP_URL ?? '').trim();
  const secret = (env.SHEET_WEBAPP_SECRET ?? '').trim();
  if (!url && !secret) return { state: 'absent' };
  if (!url) return { state: 'invalid', reason: 'SHEET_WEBAPP_URL is not set' };
  if (!secret) return { state: 'invalid', reason: 'SHEET_WEBAPP_SECRET is not set' };
  if (!WEBAPP_URL_PATTERN.test(url)) {
    return { state: 'invalid', reason: 'SHEET_WEBAPP_URL must be the web app URL https://script.google.com/macros/s/…/exec' };
  }
  if (secret.length < WEBAPP_SECRET_MIN) {
    return { state: 'invalid', reason: `SHEET_WEBAPP_SECRET is shorter than ${WEBAPP_SECRET_MIN} characters (use openssl rand -hex 32)` };
  }
  return { state: 'configured', config: { url, secret } };
}

const unreachable = () =>
  new ApiError(502, 'google_unreachable', 'Google could not be reached. Try again in a minute, or upload an .xlsx export of the sheet.');
const noAccess = () =>
  new ApiError(
    400,
    'sheet_webapp_access',
    'The sheet’s Apps Script web app did not return data. Deploy it with “Execute as: Me” and “Who has access: Anyone”, and check that SHEET_WEBAPP_URL is the current /exec URL (docs/SETUP.md, “Sheet sync”).',
  );

/** Google hosts the answer may be redirected to (anything else is refused). */
const isGoogleHost = (u: URL) =>
  u.protocol === 'https:' && (u.hostname === 'script.google.com' || u.hostname.endsWith('.googleusercontent.com'));

async function readLimited(res: Response): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > WEBAPP_MAX_BYTES) throw tooLarge();
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > WEBAPP_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

const tooLarge = () =>
  new ApiError(400, 'sheet_webapp_access', `The sheet’s Apps Script web app answered with more than ${WEBAPP_MAX_BYTES / 1024 / 1024} MB; upload an .xlsx export instead.`);

interface WebAppAnswer {
  ok?: unknown;
  error?: unknown;
  tab?: unknown;
  monitoring?: unknown;
  pricing?: unknown;
}

/** POST the secret, follow Google's redirect, map every failure to a clear ApiError. */
export async function fetchWebAppGrids(cfg: WebAppConfig): Promise<SheetGrids> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(cfg.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret: cfg.secret }),
      redirect: 'manual',
      signal,
    });
    for (let hop = 0; res.status >= 300 && res.status < 400; hop++) {
      const location = res.headers.get('location');
      if (!location || hop >= MAX_REDIRECTS) throw noAccess();
      const next = new URL(location, cfg.url);
      // A sign-in page (accounts.google.com) means the deployment is not "Anyone".
      if (!isGoogleHost(next)) throw noAccess();
      await res.body?.cancel().catch(() => undefined);
      res = await fetch(next.toString(), { method: 'GET', redirect: 'manual', signal });
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw unreachable();
  }
  if (res.status >= 500) throw unreachable();
  if (!res.ok) throw noAccess();
  let text: string;
  try {
    text = await readLimited(res);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw unreachable();
  }
  let data: WebAppAnswer | null = null;
  try {
    const v: unknown = JSON.parse(text);
    if (v && typeof v === 'object' && !Array.isArray(v)) data = v as WebAppAnswer;
  } catch {
    /* HTML (sign-in or error page) */
  }
  if (!data) throw noAccess();
  if (data.ok !== true) {
    if (data.error === 'unauthorized') {
      throw new ApiError(
        400,
        'sheet_webapp_secret',
        'The sheet’s Apps Script web app refused the secret: SHEET_WEBAPP_SECRET must equal the script property SYNC_SECRET.',
      );
    }
    if (data.error === 'not_set_up') {
      throw new ApiError(
        400,
        'sheet_webapp_secret',
        'The sheet’s Apps Script web app has no secret yet: set SYNC_SECRET in the script’s properties (Project Settings > Script properties) to the value of SHEET_WEBAPP_SECRET.',
      );
    }
    if (data.error === 'tab_missing') {
      const tab = data.tab === PRICING_TAB ? PRICING_TAB : MONITORING_TAB;
      throw new ApiError(
        400,
        'sheet_tab_missing',
        `The sheet has no tab named "${tab}". The sync needs the tabs "${MONITORING_TAB}" and "${PRICING_TAB}".`,
      );
    }
    throw noAccess();
  }
  if (!Array.isArray(data.monitoring) || !Array.isArray(data.pricing)) throw noAccess();
  return { monitoring: padGrid(data.monitoring as unknown[][]), pricing: padGrid(data.pricing as unknown[][]) };
}
