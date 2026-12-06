/**
 * Sheet sync API, mounted at /api/sheet-sync (any signed-in user; unsafe methods need the CSRF header).
 * Types: src/shared/sheet-sync/types.ts. Logic: lib/sheet-sync.ts (diff + batch); reading the sheet from Google:
 * lib/sheet-webapp.ts (Apps Script web app, preferred when SHEET_WEBAPP_URL / SHEET_WEBAPP_SECRET are set) or
 * lib/google-sheets.ts (service account).
 *
 *   GET  /api/sheet-sync          -> SheetSyncStatus (configured?, googleVia, service-account email, last sync, recent
 *          syncs, types)
 *   POST /api/sheet-sync/fetch    -> SheetFetchResult { grids, fetchedAt } read from Google.
 *          400 `not_configured` (nothing set up, or the web app settings are incomplete / malformed: the message names
 *          the variable), 400 `sheet_tab_missing`, 502 `google_unreachable`.
 *          Web app: 400 `sheet_webapp_access` (no JSON back: not deployed for "Anyone", wrong / deleted deployment),
 *          400 `sheet_webapp_secret` (secret refused, or SYNC_SECRET not set in the script).
 *          Service account: 400 `sheet_not_shared` (message names the service-account email), 400 `sheet_not_found`,
 *          400 `google_auth` (key refused, Sheets API disabled).
 *   POST /api/sheet-sync/preview  SheetSyncRequest -> SheetSyncPreview (counts, confirmation lists, token). Writes nothing.
 *   POST /api/sheet-sync/apply    SheetSyncApplyRequest -> SheetSyncResult. Recomputes the diff, then ONE batch.
 *          409 `stale` when another sync was applied since the preview (token = sha256(JSON of the snapshot as sent +
 *          ':' + last sync id); the browser sends the same snapshot object to preview and apply) or meanwhile (batch guard); 409 `needs_confirmation` (details: SheetSyncConfirmations) when
 *          stores or campaign types are added / removed (or it is the first sync) and `confirmed` is not true.
 *   400 on an invalid or inconsistent snapshot (the browser's parseSheet should have caught it).
 */
import { Hono, type Context } from 'hono';
import type { z } from 'zod';
import type {
  SheetFetchResult,
  SheetGoogleVia,
  SheetGrids,
  SheetSnapshot,
  SheetSyncCounts,
  SheetSyncPreview,
  SheetSyncRecord,
  SheetSyncResult,
  SheetSyncSource,
  SheetSyncStatus,
} from '../../shared/sheet-sync';
import type { AppEnv, Env } from '../env';
import { fetchSheetGrids, googleConfig } from '../lib/google-sheets';
import { fetchWebAppGrids, webAppConfig } from '../lib/sheet-webapp';
import { ApiError, jsonBody, nowIso, validate } from '../lib/http';
import {
  applyRequestSchema,
  isSyncGuardError,
  loadSyncState,
  planSync,
  readSnapshot,
  syncRequestSchema,
  SYNC_INSERT_INDEX,
  syncStatements,
  syncToken,
} from '../lib/sheet-sync';

interface SyncRaw {
  id: number;
  at: string;
  source: SheetSyncSource;
  filename: string | null;
  counts: string;
  uid: number | null;
  uname: string | null;
  uemail: string | null;
}

const SYNC_SQL = `SELECT s.id, s.at, s.source, s.filename, s.counts, u.id AS uid, u.name AS uname, u.email AS uemail
  FROM sheet_syncs s LEFT JOIN users u ON u.id = s.user_id`;

function toRecord(r: SyncRaw): SheetSyncRecord {
  let counts = {} as SheetSyncCounts;
  try {
    counts = JSON.parse(r.counts) as SheetSyncCounts;
  } catch {
    /* keep {} */
  }
  return {
    id: r.id,
    at: r.at,
    by: r.uid === null ? null : { id: r.uid, name: r.uname, email: r.uemail ?? '' },
    source: r.source,
    filename: r.filename,
    counts,
  };
}

export async function loadSyncRecord(d1: D1Database, id: number): Promise<SheetSyncRecord | null> {
  const r = await d1.prepare(`${SYNC_SQL} WHERE s.id = ?`).bind(id).first<SyncRaw>();
  return r ? toRecord(r) : null;
}

/** The last applied sync (id and time), or null when there was never one. */
export async function lastSync(d1: D1Database): Promise<{ id: number; at: string } | null> {
  return d1.prepare('SELECT id, at FROM sheet_syncs ORDER BY id DESC LIMIT 1').first<{ id: number; at: string }>();
}

/** Parse the body once: the validated input and the snapshot's JSON text as sent (for the token). */
async function syncBody<S extends z.ZodType<{ snapshot: unknown }>>(c: Context<AppEnv>, schema: S) {
  const raw = await jsonBody(c);
  const input: z.infer<S> = validate(raw, schema);
  const snapshotText = JSON.stringify(input.snapshot ?? null);
  const snapshot: SheetSnapshot = readSnapshot(input.snapshot);
  return { input, snapshot, snapshotText };
}

/**
 * How this environment reads the sheet. The web app wins when its settings are present; when they are present but
 * unusable, Google sync is off (with the reason) rather than silently falling back to the service account.
 */
function sheetSource(env: Env): {
  via: SheetGoogleVia | null;
  serviceAccountEmail: string | null;
  read: (() => Promise<SheetGrids>) | null;
  reason: string;
} {
  const w = webAppConfig(env);
  if (w.state === 'configured') return { via: 'apps_script', serviceAccountEmail: null, read: () => fetchWebAppGrids(w.config), reason: '' };
  if (w.state === 'invalid') return { via: null, serviceAccountEmail: null, read: null, reason: w.reason };
  const g = googleConfig(env);
  if (g.configured) {
    return { via: 'service_account', serviceAccountEmail: g.config.clientEmail, read: () => fetchSheetGrids(g.config), reason: '' };
  }
  const reason = (env.GOOGLE_SERVICE_ACCOUNT_JSON ?? '').trim() ? g.reason : 'SHEET_WEBAPP_URL and SHEET_WEBAPP_SECRET are not set';
  return { via: null, serviceAccountEmail: null, read: null, reason };
}

const stale = () =>
  new ApiError(409, 'stale', 'Another sheet sync was applied meanwhile; nothing was changed. Sync again to see the current changes.');

export const sheetSyncRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const d1 = c.env.DB;
    const [recent, types] = await d1.batch([
      d1.prepare(`${SYNC_SQL} ORDER BY s.id DESC LIMIT 10`),
      d1.prepare('SELECT name FROM campaign_types WHERE removed_at IS NULL ORDER BY position, id'),
    ]);
    const records = (recent!.results as SyncRaw[]).map(toRecord);
    const source = sheetSource(c.env);
    const res: SheetSyncStatus = {
      googleConfigured: source.via !== null,
      googleVia: source.via,
      serviceAccountEmail: source.serviceAccountEmail,
      lastSync: records[0] ?? null,
      recent: records,
      campaignTypes: (types!.results as Array<{ name: string }>).map((t) => t.name),
    };
    return c.json(res);
  })

  .post('/fetch', async (c) => {
    const source = sheetSource(c.env);
    if (!source.read) {
      throw new ApiError(400, 'not_configured', `Sync from Google is not set up for this environment (${source.reason}). Upload an .xlsx export instead.`);
    }
    const grids = await source.read();
    const res: SheetFetchResult = { grids, fetchedAt: nowIso() };
    return c.json(res);
  })

  .post('/preview', async (c) => {
    const { snapshot, snapshotText } = await syncBody(c, syncRequestSchema);
    const state = await loadSyncState(c.env.DB);
    const plan = planSync(state, snapshot);
    const res: SheetSyncPreview = {
      counts: plan.counts,
      confirmations: plan.confirmations,
      needsConfirmation: plan.needsConfirmation,
      token: await syncToken(snapshotText, state.lastSyncId),
    };
    return c.json(res);
  })

  .post('/apply', async (c) => {
    const { input, snapshot, snapshotText } = await syncBody(c, applyRequestSchema);
    const d1 = c.env.DB;
    const state = await loadSyncState(d1);
    if ((await syncToken(snapshotText, state.lastSyncId)) !== input.token) throw stale();
    const plan = planSync(state, snapshot);
    if (plan.needsConfirmation && !input.confirmed) {
      throw new ApiError(409, 'needs_confirmation', 'This sync adds or removes stores or campaign types, or removes many campaign listings; confirm to continue', plan.confirmations);
    }
    const statements = syncStatements(d1, plan, {
      userId: c.var.user.id,
      at: nowIso(),
      source: input.source,
      filename: input.filename,
      stats: snapshot.stats,
      lastSyncId: state.lastSyncId,
    });
    let results: D1Result[];
    try {
      results = await d1.batch(statements);
    } catch (e) {
      if (isSyncGuardError(e)) throw stale();
      throw e;
    }
    // The id of the row this batch inserted (not max(id): another sync could land right after).
    const sync = await loadSyncRecord(d1, Number(results[SYNC_INSERT_INDEX]!.meta.last_row_id));
    if (!sync) throw stale();
    const res: SheetSyncResult = { sync };
    return c.json(res);
  });
