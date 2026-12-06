/**
 * Sheet sync: validate a SheetSnapshot sent by the browser, diff it against the database (authoritative) and apply it
 * in ONE atomic `D1Database.batch`. Rules: .progress/sheet-sync-design.md sections 3-4.
 *
 *  - `readSnapshot` re-validates the snapshot (shape + invariants); parsing the sheet stays in the browser.
 *  - `loadSyncState` reads the current master data in one round trip (7 statements in one batch).
 *  - `planSync` is pure and linear in the rows: what to create / change / deactivate, the counts and confirmations.
 *  - `syncStatements` turns a plan into a handful of `INSERT ... SELECT FROM json_each(?)` statements (one JSON
 *    parameter each, chunked by size), so D1's 100-parameter limit never applies. Existing stores / brands / listings
 *    are referenced by id (matched by nameKey in JS); rows created by the same batch are found in SQL by their natural
 *    key (exact inserted name, ASIN, store + ASIN): a batch is one transaction and later statements see earlier
 *    inserts. Audit rows (one per entity per sync) are written by the last statement of the same batch.
 *  - The first statement is a guard: it aborts the batch when another sync was applied since the read
 *    (last sheet_syncs id changed), like `sameImportsGuard` in routes/imports.ts.
 *
 * Facts are written only when the value differs from the latest one (null vs value counts as different; no fact yet
 * and a null sheet value writes nothing). as_of = the sync's UTC date (or the current latest fact's as_of when that is
 * later, so the new fact becomes the latest), source = 'sheet', author = the user.
 */
import { z } from 'zod';
import { ASIN_PATTERN, collapseSpaces, nameKey, type SheetListing, type SheetPricing, type SheetSnapshot } from '../../shared/sheet-sync';
import { sha256Hex } from './crypto';
import { badRequest } from './http';
import type { SyncState } from './sheet-sync-plan';

export * from './sheet-sync-plan';

// ---------------------------------------------------------------- snapshot validation

export const SNAPSHOT_LIMITS = { listings: 5000, pricing: 5000, campaignTypes: 50 } as const;

/*
 * The snapshot is read by hand rather than with zod: it is the one large body in the app (a 500-row sheet is ~400 KB)
 * and a zod schema with per-field transforms cost ~8 ms of the 10 ms CPU budget; this reader is linear and cheap.
 * Same rules: names trimmed with spaces collapsed, ASINs uppercase, '' optional text -> null, bounded sizes.
 */
const MAX_COUNT = 1_000_000_000;
const MAX_CENTS = 100_000_000_000;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

class SnapshotReader {
  problems: string[] = [];
  fail(path: string, msg: string): null {
    if (this.problems.length < 50) this.problems.push(`${path}: ${msg}`);
    return null;
  }
  int(v: unknown, path: string, min: number, max: number): number | null {
    if (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max) return v;
    return this.fail(path, `expected a whole number from ${min} to ${max}`);
  }
  /** null or a whole number in range (`ok` false when invalid). */
  optInt(v: unknown, path: string, max: number): { ok: boolean; v: number | null } {
    if (v === null) return { ok: true, v: null };
    const n = this.int(v, path, 0, max);
    return { ok: n !== null, v: n };
  }
  str(v: unknown, path: string, max: number): string | null {
    if (typeof v === 'string' && v.length <= max) return v;
    return this.fail(path, `expected text of at most ${max} characters`);
  }
  name(v: unknown, path: string, max: number): string | null {
    const s = this.str(v, path, max);
    if (s === null) return null;
    const c = collapseSpaces(s);
    return c ? c : this.fail(path, 'must not be blank');
  }
  /** null, or text trimmed ('' -> null). `undefined` when invalid. */
  optText(v: unknown, path: string, max: number): string | null | undefined {
    if (v === null) return null;
    const s = this.str(v, path, max);
    if (s === null) return undefined;
    const t = s.trim();
    return t === '' ? null : t;
  }
  asin(v: unknown, path: string): string | null {
    if (typeof v !== 'string') return this.fail(path, 'expected an ASIN');
    const a = v.trim().toUpperCase();
    return ASIN_PATTERN.test(a) ? a : this.fail(path, 'An ASIN is 10 letters or digits');
  }
  array(v: unknown, path: string, max: number): unknown[] | null {
    if (Array.isArray(v) && v.length <= max) return v;
    return this.fail(path, `expected a list of at most ${max} items`);
  }
}

/** Validate and normalise the snapshot of a sync request. Throws 400 listing the problems (at most 50). */
export function readSnapshot(raw: unknown): SheetSnapshot {
  const r = new SnapshotReader();
  if (!isObj(raw)) throw badRequest('Invalid input', { snapshot: ['snapshot: expected an object'] });

  const campaignTypes: string[] = [];
  const typesRaw = r.array(raw.campaignTypes, 'campaignTypes', SNAPSHOT_LIMITS.campaignTypes);
  if (typesRaw) {
    if (typesRaw.length === 0) r.fail('campaignTypes', 'at least one campaign type is required');
    typesRaw.forEach((t, i) => {
      const nm = r.name(t, `campaignTypes[${i}]`, 100);
      if (nm !== null) campaignTypes.push(nm);
    });
  }

  const listings: SheetListing[] = [];
  for (const [i, l] of (r.array(raw.listings, 'listings', SNAPSHOT_LIMITS.listings) ?? []).entries()) {
    const at = `listings[${i}]`;
    if (!isObj(l)) {
      r.fail(at, 'expected an object');
      continue;
    }
    const counts: (number | null)[] = [];
    let countsOk = true;
    for (const [k, c] of (r.array(l.campaignCounts, `${at}.campaignCounts`, SNAPSHOT_LIMITS.campaignTypes) ?? [null]).entries()) {
      const n = r.optInt(c, `${at}.campaignCounts[${k}]`, MAX_COUNT);
      countsOk &&= n.ok;
      counts.push(n.v);
    }
    const row = r.int(l.row, `${at}.row`, 1, 10_000_000);
    const store = r.name(l.store, `${at}.store`, 200);
    const asin = r.asin(l.asin, `${at}.asin`);
    const description = r.str(l.description, `${at}.description`, 2000);
    const brand = r.name(l.brand, `${at}.brand`, 200);
    const status = r.optText(l.status, `${at}.status`, 200);
    const ppcVa = r.optText(l.ppcVa, `${at}.ppcVa`, 200);
    if (ppcVa === null) r.fail(`${at}.ppcVa`, 'must not be blank');
    const active = r.optInt(l.activeCampaigns, `${at}.activeCampaigns`, MAX_COUNT);
    const inventory = r.optInt(l.inventory, `${at}.inventory`, MAX_COUNT);
    const notes = r.str(l.notes, `${at}.notes`, 10_000);
    if (
      row === null || store === null || asin === null || description === null || brand === null || status === undefined ||
      !ppcVa || !active.ok || !inventory.ok || notes === null || !countsOk
    ) {
      continue;
    }
    listings.push({
      row,
      store,
      asin,
      description: description.trim(),
      brand,
      status,
      ppcVa,
      activeCampaigns: active.v,
      campaignCounts: counts,
      inventory: inventory.v,
      notes: notes.trim(),
    });
  }

  const pricing: SheetPricing[] = [];
  for (const [i, p] of (r.array(raw.pricing, 'pricing', SNAPSHOT_LIMITS.pricing) ?? []).entries()) {
    const at = `pricing[${i}]`;
    if (!isObj(p)) {
      r.fail(at, 'expected an object');
      continue;
    }
    const row = r.int(p.row, `${at}.row`, 1, 10_000_000);
    const asin = r.asin(p.asin, `${at}.asin`);
    const sellers = r.optInt(p.sellers, `${at}.sellers`, MAX_COUNT);
    const owner = r.optText(p.buyBoxOwner, `${at}.buyBoxOwner`, 200);
    const bb = r.optInt(p.buyBoxPriceCents, `${at}.buyBoxPriceCents`, MAX_CENTS);
    const ours = r.optInt(p.ourPriceCents, `${at}.ourPriceCents`, MAX_CENTS);
    if (row === null || asin === null || !sellers.ok || owner === undefined || !bb.ok || !ours.ok) continue;
    pricing.push({
      row,
      asin,
      sellers: sellers.v,
      buyBoxOwner: owner === null ? null : collapseSpaces(owner),
      buyBoxPriceCents: bb.v,
      ourPriceCents: ours.v,
    });
  }

  const statsRaw = isObj(raw.stats) ? raw.stats : {};
  const stats = {
    monitoringRows: r.int(statsRaw.monitoringRows, 'stats.monitoringRows', 0, MAX_COUNT) ?? 0,
    skippedNoPpcVa: r.int(statsRaw.skippedNoPpcVa, 'stats.skippedNoPpcVa', 0, MAX_COUNT) ?? 0,
    pricingRows: r.int(statsRaw.pricingRows, 'stats.pricingRows', 0, MAX_COUNT) ?? 0,
  };
  if (r.problems.length) throw badRequest('Invalid input', { snapshot: r.problems });
  const snapshot: SheetSnapshot = { campaignTypes, listings, pricing, stats };
  checkSnapshot(snapshot);
  return snapshot;
}

export const syncRequestSchema = z.object({
  /** Validated by `readSnapshot`. */
  snapshot: z.unknown(),
  source: z.enum(['google', 'upload']),
  filename: z.string().trim().max(255).nullish().transform((s) => (s ? s : null)),
});

export const applyRequestSchema = syncRequestSchema.extend({
  token: z.string().regex(/^[0-9a-f]{64}$/, 'Expected the token from the preview'),
  confirmed: z.boolean(),
});

/** Invariants zod cannot express. Throws 400 listing every problem. */
export function checkSnapshot(s: SheetSnapshot): void {
  const problems: string[] = [];
  const typeKeys = new Set<string>();
  for (const t of s.campaignTypes) {
    if (typeKeys.has(nameKey(t))) problems.push(`Campaign type "${t}" appears twice`);
    typeKeys.add(nameKey(t));
  }
  const pairs = new Set<string>();
  const asinBrand = new Map<string, string>();
  const asinDesc = new Map<string, string>();
  for (const l of s.listings) {
    if (l.campaignCounts.length !== s.campaignTypes.length) {
      problems.push(`Row ${l.row}: ${l.campaignCounts.length} campaign counts for ${s.campaignTypes.length} campaign types`);
    }
    const key = `${nameKey(l.store)}|${l.asin}`;
    if (pairs.has(key)) problems.push(`Row ${l.row}: ${l.asin} is listed twice for "${l.store}"`);
    pairs.add(key);
    const b = asinBrand.get(l.asin);
    if (b !== undefined && b !== nameKey(l.brand)) problems.push(`Row ${l.row}: ${l.asin} has two brands`);
    asinBrand.set(l.asin, nameKey(l.brand));
    const d = asinDesc.get(l.asin);
    if (l.description && d && d !== l.description) problems.push(`Row ${l.row}: ${l.asin} has two descriptions`);
    if (l.description && !d) asinDesc.set(l.asin, l.description);
  }
  const priced = new Set<string>();
  for (const p of s.pricing) {
    if (priced.has(p.asin)) problems.push(`Pricing row ${p.row}: ${p.asin} appears twice`);
    priced.add(p.asin);
    if (!asinBrand.has(p.asin)) problems.push(`Pricing row ${p.row}: ${p.asin} is not on a campaign listing row`);
  }
  if (problems.length) throw badRequest('The sheet data is not consistent; parse the sheet again', { snapshot: problems.slice(0, 50) });
}

/**
 * Token binding a preview to its snapshot and to the last applied sync. `snapshotText` = `JSON.stringify` of the
 * request's `snapshot` as received (before validation): the browser sends the same object to preview and apply, and
 * JSON.parse / JSON.stringify keep key order, so it is deterministic and costs no canonicalisation.
 */
export async function syncToken(snapshotText: string, lastSyncId: number | null): Promise<string> {
  return sha256Hex(`${snapshotText}:${lastSyncId ?? 0}`);
}

// ---------------------------------------------------------------- current state

const latestFact = (table: string, cols: string) => `
  SELECT listing_id, as_of, ${cols}, ROW_NUMBER() OVER (PARTITION BY listing_id ORDER BY as_of DESC, id DESC) AS rn
  FROM ${table} WHERE listing_id IN (SELECT id FROM listings WHERE deleted_at IS NULL)`;

const STATE_SQL = [
  `SELECT max(id) AS id FROM sheet_syncs`,
  `SELECT id, name, inactive_at AS inactiveAt FROM accounts WHERE deleted_at IS NULL`,
  `SELECT id, name FROM brands WHERE deleted_at IS NULL`,
  `SELECT s.id, s.asin, s.description, b.name AS brandName FROM asins s JOIN brands b ON b.id = s.brand_id WHERE s.deleted_at IS NULL`,
  `WITH
   st AS (${latestFact('listing_status', 'status')}),
   va AS (${latestFact('listing_va', 'name')}),
   cc AS (${latestFact('listing_campaign_counts', 'active, counts')}),
   inv AS (${latestFact('listing_inventory', 'quantity')})
   SELECT l.id, a.name AS storeName, s.asin, l.notes,
     st.as_of AS st_d, st.status AS st_v, va.as_of AS va_d, va.name AS va_v,
     cc.as_of AS cc_d, cc.active AS cc_active, cc.counts AS cc_counts, inv.as_of AS inv_d, inv.quantity AS inv_v
   FROM listings l
   JOIN accounts a ON a.id = l.account_id
   JOIN asins s ON s.id = l.asin_id
   LEFT JOIN st ON st.listing_id = l.id AND st.rn = 1
   LEFT JOIN va ON va.listing_id = l.id AND va.rn = 1
   LEFT JOIN cc ON cc.listing_id = l.id AND cc.rn = 1
   LEFT JOIN inv ON inv.listing_id = l.id AND inv.rn = 1
   WHERE l.deleted_at IS NULL AND a.deleted_at IS NULL AND s.deleted_at IS NULL`,
  `WITH bb AS (
     SELECT asin_id, as_of, owner_account_id, owner_text, price_cents, sellers, our_price_cents,
       ROW_NUMBER() OVER (PARTITION BY asin_id ORDER BY as_of DESC, id DESC) AS rn
     FROM asin_buybox)
   SELECT s.asin, bb.as_of AS asOf, COALESCE(oa.name, bb.owner_text) AS ownerName, bb.price_cents AS priceCents, bb.sellers,
     bb.our_price_cents AS ourPriceCents
   FROM bb JOIN asins s ON s.id = bb.asin_id AND s.deleted_at IS NULL
   LEFT JOIN accounts oa ON oa.id = bb.owner_account_id
   WHERE bb.rn = 1`,
  `SELECT id, name, position FROM campaign_types WHERE removed_at IS NULL ORDER BY position, id`,
];

type Raw = Record<string, unknown>;
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const strOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));

export async function loadSyncState(d1: D1Database): Promise<SyncState> {
  const [last, stores, brands, asins, listings, pricing, types] = (await d1.batch<Raw>(STATE_SQL.map((q) => d1.prepare(q)))).map(
    (r) => r.results,
  );
  return {
    lastSyncId: numOrNull(last![0]?.id),
    stores: stores!.map((r) => ({ id: Number(r.id), name: String(r.name), inactiveAt: strOrNull(r.inactiveAt) })),
    brands: brands!.map((r) => ({ id: Number(r.id), name: String(r.name) })),
    asins: asins!.map((r) => ({
      id: Number(r.id),
      asin: String(r.asin).toUpperCase(),
      description: String(r.description ?? ''),
      brandName: String(r.brandName),
    })),
    listings: listings!.map((r) => ({
      id: Number(r.id),
      storeName: String(r.storeName),
      asin: String(r.asin).toUpperCase(),
      notes: String(r.notes ?? ''),
      ...(r.st_d != null ? { status: { value: strOrNull(r.st_v), asOf: String(r.st_d) } } : {}),
      ...(r.va_d != null ? { va: { value: strOrNull(r.va_v), asOf: String(r.va_d) } } : {}),
      ...(r.cc_d != null
        ? { campaigns: { value: { active: numOrNull(r.cc_active), counts: String(r.cc_counts ?? '{}') }, asOf: String(r.cc_d) } }
        : {}),
      ...(r.inv_d != null ? { inventory: { value: numOrNull(r.inv_v), asOf: String(r.inv_d) } } : {}),
    })),
    pricing: new Map(
      pricing!.map((r) => [
        String(r.asin).toUpperCase(),
        {
          asOf: String(r.asOf),
          ownerName: strOrNull(r.ownerName),
          priceCents: numOrNull(r.priceCents),
          sellers: numOrNull(r.sellers),
          ourPriceCents: numOrNull(r.ourPriceCents),
        },
      ]),
    ),
    types: types!.map((r) => ({ id: Number(r.id), name: String(r.name), position: Number(r.position) })),
  };
}
