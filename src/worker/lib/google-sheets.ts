/**
 * Read the Campaign Tracker sheet with a Google service account (OAuth 2.0 JWT bearer flow, read-only scope).
 * No dependencies: the RS256 JWT is signed with WebCrypto from the PKCS#8 key in the service-account JSON.
 * The access token is cached in module memory (per isolate) until 60 s before it expires.
 *
 * Config: secret GOOGLE_SERVICE_ACCOUNT_JSON (the downloaded key JSON) and var SHEET_ID. Missing either (or the
 * placeholder REPLACE_WITH_SHEET_ID) = not configured. Setup: docs/SETUP.md.
 */
import { MONITORING_TAB, PRICING_TAB, type SheetGrids } from '../../shared/sheet-sync';
import type { Env } from '../env';
import { base64url } from './crypto';
import { ApiError } from './http';

export const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const SHEET_ID_PLACEHOLDER = 'REPLACE_WITH_SHEET_ID';
const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';

export interface GoogleSheetConfig {
  clientEmail: string;
  privateKeyPem: string;
  tokenUri: string;
  sheetId: string;
}

export type GoogleConfigState =
  | { configured: true; config: GoogleSheetConfig }
  | { configured: false; serviceAccountEmail: string | null; reason: string };

/** Read the Google config from the Worker env. Never throws; never exposes the key. */
export function googleConfig(env: Pick<Env, 'GOOGLE_SERVICE_ACCOUNT_JSON' | 'SHEET_ID'>): GoogleConfigState {
  const sheetId = (env.SHEET_ID ?? '').trim();
  let clientEmail: string | null = null;
  let privateKeyPem = '';
  let tokenUri = TOKEN_URL;
  const raw = (env.GOOGLE_SERVICE_ACCOUNT_JSON ?? '').trim();
  if (raw) {
    try {
      const j = JSON.parse(raw) as { client_email?: unknown; private_key?: unknown; token_uri?: unknown };
      if (typeof j.client_email === 'string') clientEmail = j.client_email;
      if (typeof j.private_key === 'string') privateKeyPem = j.private_key;
      if (typeof j.token_uri === 'string' && j.token_uri.startsWith('https://')) tokenUri = j.token_uri;
    } catch {
      return { configured: false, serviceAccountEmail: null, reason: 'GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON' };
    }
  }
  if (!raw) return { configured: false, serviceAccountEmail: null, reason: 'GOOGLE_SERVICE_ACCOUNT_JSON is not set' };
  if (!clientEmail || !privateKeyPem) {
    return { configured: false, serviceAccountEmail: clientEmail, reason: 'GOOGLE_SERVICE_ACCOUNT_JSON has no client_email / private_key' };
  }
  if (!sheetId || sheetId === SHEET_ID_PLACEHOLDER) {
    return { configured: false, serviceAccountEmail: clientEmail, reason: 'SHEET_ID is not set' };
  }
  return { configured: true, config: { clientEmail, privateKeyPem, tokenUri, sheetId } };
}

// ---------------------------------------------------------------- access token

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

/** Tests only. */
export function clearGoogleTokenCache() {
  tokenCache.clear();
}

function pemToPkcs8(pem: string): ArrayBuffer {
  const b64 = pem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

const enc = new TextEncoder();
const b64json = (v: unknown) => base64url(enc.encode(JSON.stringify(v)));

/** RS256-signed JWT assertion for the token endpoint. */
export async function signServiceAccountJwt(cfg: GoogleSheetConfig, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      'pkcs8',
      pemToPkcs8(cfg.privateKeyPem),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    );
  } catch {
    throw new ApiError(400, 'google_auth', 'The service account key in GOOGLE_SERVICE_ACCOUNT_JSON could not be read');
  }
  const unsigned = `${b64json({ alg: 'RS256', typ: 'JWT' })}.${b64json({
    iss: cfg.clientEmail,
    scope: SHEETS_SCOPE,
    aud: cfg.tokenUri,
    iat: nowSec,
    exp: nowSec + 3600,
  })}`;
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(unsigned)));
  return `${unsigned}.${base64url(sig)}`;
}

const unreachable = () =>
  new ApiError(502, 'google_unreachable', 'Google could not be reached. Try again in a minute, or upload an .xlsx export of the sheet.');

async function accessToken(cfg: GoogleSheetConfig): Promise<string> {
  const cached = tokenCache.get(cfg.clientEmail);
  if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token;
  const assertion = await signServiceAccountJwt(cfg);
  let res: Response;
  try {
    res = await fetch(cfg.tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    });
  } catch {
    throw unreachable();
  }
  if (res.status >= 500) throw unreachable();
  const data = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
  if (!res.ok || !data?.access_token) {
    throw new ApiError(
      400,
      'google_auth',
      `Google refused the service account ${cfg.clientEmail}. Check that its key in GOOGLE_SERVICE_ACCOUNT_JSON is current (not deleted) and that the Google Sheets API is enabled for its project.`,
    );
  }
  tokenCache.set(cfg.clientEmail, { token: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 });
  return data.access_token;
}

// ---------------------------------------------------------------- values:batchGet

const rangeOf = (tab: string) => `'${tab.replace(/'/g, "''")}'!A1:ZZ`;

/** Ragged rows -> rectangular string grid (every row as wide as the widest). */
export function padGrid(values: unknown[][] | undefined): string[][] {
  const rows = (values ?? []).map((r) => (Array.isArray(r) ? r : []).map((v) => (v === null || v === undefined ? '' : String(v))));
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  for (const r of rows) while (r.length < width) r.push('');
  return rows;
}

/** A 403 body saying the Sheets API is not enabled for the service account's project (not a sharing problem). */
export function isServiceDisabled(body: string): boolean {
  return /SERVICE_DISABLED|accessNotConfigured/.test(body);
}

/**
 * Read both tabs as display values. Errors are ApiErrors with a clear message:
 *  - 401 (token revoked / expired early): the cached token is dropped and the call retried once with a new token;
 *    a second 401 is `google_auth`.
 *  - 403 with SERVICE_DISABLED / accessNotConfigured: `google_auth` (enable the Sheets API); any other 403:
 *    `sheet_not_shared` (details.serviceAccountEmail).
 *  - 404 `sheet_not_found`, 400 `sheet_tab_missing`, 5xx / network `google_unreachable` (502).
 */
export async function fetchSheetGrids(cfg: GoogleSheetConfig): Promise<SheetGrids> {
  const params = new URLSearchParams();
  params.append('ranges', rangeOf(MONITORING_TAB));
  params.append('ranges', rangeOf(PRICING_TAB));
  params.set('valueRenderOption', 'FORMATTED_VALUE');
  params.set('majorDimension', 'ROWS');
  const url = `${SHEETS_API}/${encodeURIComponent(cfg.sheetId)}/values:batchGet?${params.toString()}`;
  let res: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await accessToken(cfg);
    try {
      res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    } catch {
      throw unreachable();
    }
    if (res.status !== 401) break;
    tokenCache.delete(cfg.clientEmail);
  }
  if (!res) throw unreachable();
  if (res.status === 401) {
    throw new ApiError(
      400,
      'google_auth',
      `Google did not accept the access token of the service account ${cfg.clientEmail}. Check that its key in GOOGLE_SERVICE_ACCOUNT_JSON is current (not deleted or disabled).`,
    );
  }
  if (res.status === 403) {
    const text = await res.text().catch(() => '');
    if (isServiceDisabled(text)) {
      throw new ApiError(
        400,
        'google_auth',
        `Enable the Google Sheets API for the service account's project (Google Cloud console > APIs & Services > Library > Google Sheets API), then sync again. Service account: ${cfg.clientEmail}.`,
      );
    }
    throw new ApiError(
      400,
      'sheet_not_shared',
      `The sheet is not shared with the service account. In Google Sheets, share it as Viewer with ${cfg.clientEmail}.`,
      { serviceAccountEmail: cfg.clientEmail },
    );
  }
  if (res.status === 404) {
    throw new ApiError(400, 'sheet_not_found', 'No sheet with the configured SHEET_ID was found. Check SHEET_ID in wrangler.jsonc (or .dev.vars).');
  }
  if (res.status === 400) {
    const text = await res.text().catch(() => '');
    const missing = [MONITORING_TAB, PRICING_TAB].filter((t) => text.includes(t));
    throw new ApiError(
      400,
      'sheet_tab_missing',
      missing.length
        ? `The sheet has no tab named "${missing[0]}". The sync needs the tabs "${MONITORING_TAB}" and "${PRICING_TAB}".`
        : `Google could not read the tabs "${MONITORING_TAB}" and "${PRICING_TAB}"; check that both exist with these exact names.`,
    );
  }
  if (!res.ok) throw unreachable();
  const data = (await res.json().catch(() => null)) as { valueRanges?: Array<{ values?: unknown[][] }> } | null;
  const ranges = data?.valueRanges;
  if (!ranges || ranges.length !== 2) throw unreachable();
  return { monitoring: padGrid(ranges[0]!.values), pricing: padGrid(ranges[1]!.values) };
}
