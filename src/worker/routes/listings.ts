/**
 * /api/listings: campaign listings (store + ASIN), read-only since stage 6 (written only by the sheet sync).
 *
 *   GET /api/listings              -> { items: ListingRow[]; campaignTypes: string[] } (non-deleted; campaign counts
 *                                     aligned with campaignTypes, the current types in sheet order)
 *   GET /api/listings/deleted      -> { items: ListingRow[]; campaignTypes: string[] } (removed from the sheet, newest first)
 *   GET /api/listings/:id/history  -> { items } (facts, notes, lifecycle; newest first)
 */
import { Hono } from 'hono';
import type { ListingRow, UserRef } from '../../shared/api-types';
import type { AppEnv } from '../env';
import { idParam, notFound } from '../lib/http';
import { alignCounts } from '../lib/sheet-sync';

export const listingRoutes = new Hono<AppEnv>();

// ---------------------------------------------------------------- reading rows (one round trip)

/** Latest entry per listing for one fact table: max(as_of), then max(id). */
const latest = (table: string, cols: string) => `
  SELECT listing_id, as_of, ${cols},
    ROW_NUMBER() OVER (PARTITION BY listing_id ORDER BY as_of DESC, id DESC) AS rn
  FROM ${table}`;

function rowsSql(scope: 'active' | 'deleted') {
  const where = scope === 'active' ? 'l.deleted_at IS NULL' : 'l.deleted_at IS NOT NULL';
  const order = scope === 'deleted' ? 'l.deleted_at DESC, l.id DESC' : 'a.name COLLATE NOCASE, s.asin, l.id';
  return `
WITH
inv AS (${latest('listing_inventory', 'quantity')}),
camp AS (${latest('listing_campaign_counts', 'active, counts')}),
st AS (${latest('listing_status', 'status')}),
va AS (${latest('listing_va', 'name')})
SELECT
  l.id, l.account_id, a.name AS account_name, a.inactive_at, l.asin_id, s.asin, s.description, s.brand_id, b.name AS brand_name,
  st.status AS st_value, st.as_of AS st_as_of,
  va.name AS va_name, va.as_of AS va_as_of,
  camp.as_of AS c_as_of, camp.active AS c_active, camp.counts AS c_counts,
  inv.quantity AS i_quantity, inv.as_of AS i_as_of,
  l.notes, l.notes_updated_at, l.created_at, l.deleted_at
FROM listings l
JOIN accounts a ON a.id = l.account_id
JOIN asins s ON s.id = l.asin_id
JOIN brands b ON b.id = s.brand_id
LEFT JOIN st ON st.listing_id = l.id AND st.rn = 1
LEFT JOIN va ON va.listing_id = l.id AND va.rn = 1
LEFT JOIN camp ON camp.listing_id = l.id AND camp.rn = 1
LEFT JOIN inv ON inv.listing_id = l.id AND inv.rn = 1
WHERE ${where}
ORDER BY ${order}`;
}

type Raw = Record<string, string | number | null>;

const userRef = (id: unknown, name: unknown, email: unknown): UserRef | null =>
  id == null ? null : { id: Number(id), name: (name as string | null) ?? null, email: String(email ?? '') };

function toRow(r: Raw, types: string[]): ListingRow {
  return {
    id: Number(r.id),
    accountId: Number(r.account_id),
    accountName: String(r.account_name),
    accountInactive: r.inactive_at != null,
    asinId: Number(r.asin_id),
    asin: String(r.asin),
    description: String(r.description ?? ''),
    brandId: Number(r.brand_id),
    brandName: String(r.brand_name),
    status: r.st_as_of == null ? null : { value: (r.st_value as string | null) ?? null, asOf: String(r.st_as_of) },
    ppcVa: r.va_as_of == null ? null : { name: (r.va_name as string | null) ?? null, asOf: String(r.va_as_of) },
    campaigns:
      r.c_as_of == null
        ? null
        : {
            asOf: String(r.c_as_of),
            active: r.c_active == null ? null : Number(r.c_active),
            counts: alignCounts(r.c_counts, types),
          },
    inventory:
      r.i_as_of == null ? null : { quantity: r.i_quantity == null ? null : Number(r.i_quantity), asOf: String(r.i_as_of) },
    notes: String(r.notes ?? ''),
    notesUpdatedAt: (r.notes_updated_at as string | null) ?? null,
    createdAt: String(r.created_at),
    deletedAt: (r.deleted_at as string | null) ?? null,
  };
}

const TYPES_SQL = 'SELECT name FROM campaign_types WHERE removed_at IS NULL ORDER BY position, id';

async function listRows(d1: D1Database, scope: 'active' | 'deleted') {
  const [rows, types] = await d1.batch<Raw>([d1.prepare(rowsSql(scope)), d1.prepare(TYPES_SQL)]);
  const campaignTypes = types!.results.map((t) => String(t.name));
  return { items: rows!.results.map((r) => toRow(r, campaignTypes)), campaignTypes };
}

listingRoutes.get('/', async (c) => c.json(await listRows(c.env.DB, 'active')));

listingRoutes.get('/deleted', async (c) => c.json(await listRows(c.env.DB, 'deleted')));

// ---------------------------------------------------------------- history

/**
 * Every fact entry, notes change and lifecycle event of one listing, newest first (by when it was recorded).
 * Item `data` by kind: inventory { quantity | null, remark, source }, campaigns { active | null, counts: { "<type>": n | null },
 * source }, status { status | null, source }, ppcVa { name | null, source }, notes { oldText, newText }; created / deleted: null.
 * D1 caps compound SELECTs at a few terms, so each source is its own statement in ONE batch (one round trip).
 */
const AUTHOR = 'LEFT JOIN users au ON au.id = h.author_id';
const HISTORY_SQL = [
  `SELECT 'created' AS kind, NULL AS as_of, h.created_at AS at, 0 AS ord, h.id AS eid, NULL AS data, au.id AS au_id, au.name AS au_name, au.email AS au_email
     FROM (SELECT id, created_at, created_by AS author_id FROM listings WHERE id = ?1) h ${AUTHOR}`,
  `SELECT 'deleted' AS kind, NULL AS as_of, h.deleted_at AS at, 9 AS ord, h.id AS eid, NULL AS data, au.id AS au_id, au.name AS au_name, au.email AS au_email
     FROM (SELECT id, deleted_at, deleted_by AS author_id FROM listings WHERE id = ?1 AND deleted_at IS NOT NULL) h ${AUTHOR}`,
  `SELECT 'inventory' AS kind, h.as_of, h.created_at AS at, 1 AS ord, h.id AS eid,
       json_object('quantity', h.quantity, 'remark', h.remark, 'source', h.source) AS data, au.id AS au_id, au.name AS au_name, au.email AS au_email
     FROM listing_inventory h ${AUTHOR} WHERE h.listing_id = ?1`,
  `SELECT 'campaigns' AS kind, h.as_of, h.created_at AS at, 1 AS ord, h.id AS eid,
       json_object('active', h.active, 'counts', json(h.counts), 'source', h.source) AS data, au.id AS au_id, au.name AS au_name, au.email AS au_email
     FROM listing_campaign_counts h ${AUTHOR} WHERE h.listing_id = ?1`,
  `SELECT 'status' AS kind, h.as_of, h.created_at AS at, 1 AS ord, h.id AS eid,
       json_object('status', h.status, 'source', h.source) AS data, au.id AS au_id, au.name AS au_name, au.email AS au_email
     FROM listing_status h ${AUTHOR} WHERE h.listing_id = ?1`,
  `SELECT 'ppcVa' AS kind, h.as_of, h.created_at AS at, 1 AS ord, h.id AS eid,
       json_object('name', h.name, 'source', h.source) AS data, au.id AS au_id, au.name AS au_name, au.email AS au_email
     FROM listing_va h ${AUTHOR} WHERE h.listing_id = ?1`,
  `SELECT 'notes' AS kind, NULL AS as_of, h.at, 1 AS ord, h.id AS eid,
       json_object('oldText', h.old_text, 'newText', h.new_text) AS data, au.id AS au_id, au.name AS au_name, au.email AS au_email
     FROM listing_note_log h ${AUTHOR} WHERE h.listing_id = ?1`,
];

listingRoutes.get('/:id/history', async (c) => {
  const id = idParam(c);
  const results = await c.env.DB.batch<Raw>(HISTORY_SQL.map((q) => c.env.DB.prepare(q).bind(id)));
  const rows = results.flatMap((r) => r.results);
  if (!rows.some((r) => r.kind === 'created')) throw notFound('Listing');
  rows.sort(
    (a, b) =>
      String(b.at).localeCompare(String(a.at)) || Number(b.ord) - Number(a.ord) || Number(b.eid) - Number(a.eid),
  );
  const items = rows.map((r) => ({
    kind: String(r.kind),
    ...(r.as_of != null ? { asOf: String(r.as_of) } : {}),
    at: String(r.at),
    author: userRef(r.au_id, r.au_name, r.au_email),
    data: r.data == null ? null : (JSON.parse(String(r.data)) as unknown),
  }));
  return c.json({ items });
});
