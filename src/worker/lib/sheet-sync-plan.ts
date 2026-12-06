/**
 * The pure part of the sheet sync (no Worker globals, so the local seed script can run it in Node):
 * `planSync` (diff of a snapshot against the current state) and `syncStatements` (the batch). Overview and rules:
 * lib/sheet-sync.ts and .progress/sheet-sync-design.md sections 3-4.
 *
 * Identity: stores, brands and campaign types match by `nameKey` (ASCII case-insensitive, whitespace collapsed), which
 * SQL cannot reproduce. So `planSync` resolves EXISTING stores and brands to their ids in JS and the statements carry
 * ids; only rows created by the same batch are found by name in SQL, with the exact spelling that was inserted.
 */
import {
  listingRemovalNeedsConfirmation,
  nameKey,
  type SheetSnapshot,
  type SheetSyncConfirmations,
  type SheetSyncCounts,
  type SheetSyncSource,
} from '../../shared/sheet-sync';

/** What `syncStatements` needs from D1 (a real `D1Database` fits; the seed script passes a recorder). */
export interface StatementMaker<S> {
  prepare(query: string): { bind(...values: unknown[]): S };
}

/** Latest value of a dated fact and its as_of. */
export interface FactValue<T> {
  value: T;
  asOf: string;
}

export interface SyncState {
  lastSyncId: number | null;
  stores: Array<{ id: number; name: string; inactiveAt: string | null }>;
  brands: Array<{ id: number; name: string }>;
  asins: Array<{ id: number; asin: string; description: string; brandName: string }>;
  listings: Array<{
    id: number;
    storeName: string;
    asin: string;
    notes: string;
    /** Latest facts; undefined = no fact yet. */
    status?: FactValue<string | null>;
    va?: FactValue<string | null>;
    campaigns?: FactValue<{ active: number | null; counts: string }>;
    inventory?: FactValue<number | null>;
  }>;
  /** Latest pricing per ASIN (uppercase). */
  pricing: Map<string, PricingValue & { asOf: string }>;
  types: Array<{ id: number; name: string; position: number }>;
}

/** The state of an empty database (first sync, local seed). */
export function emptySyncState(): SyncState {
  return { lastSyncId: null, stores: [], brands: [], asins: [], listings: [], pricing: new Map(), types: [] };
}

// ---------------------------------------------------------------- plan (pure)

/** A store or brand: its id when it exists, else the exact name it is created with by this sync. */
export type NamedRef = { id: number; name: string } | { id: null; name: string };

export interface ListingRef {
  /** Existing listing id; null for a listing created by this sync (resolved by store + ASIN in SQL). */
  id: number | null;
  store: NamedRef;
  asin: string;
}

export interface PricingValue {
  ownerName: string | null;
  priceCents: number | null;
  sellers: number | null;
  ourPriceCents: number | null;
}

/** A fact to write; `curAsOf` = as_of of the current latest fact (the new one must not sort before it). */
type FactItem<T> = ListingRef & { value: T; old: T | null; curAsOf: string | null };

export interface SyncPlan {
  counts: SheetSyncCounts;
  confirmations: SheetSyncConfirmations;
  needsConfirmation: boolean;
  types: {
    add: Array<{ name: string; position: number }>;
    remove: Array<{ id: number; name: string }>;
    /** Kept types whose name spelling or position changed. */
    update: Array<{ id: number; name: string; position: number; oldName: string; oldPosition: number }>;
  };
  stores: { create: string[]; deactivate: Array<{ id: number; name: string }>; reactivate: Array<{ id: number; name: string }> };
  brands: string[];
  asinsCreate: Array<{ asin: string; description: string; brand: NamedRef }>;
  asinsUpdate: Array<{ id: number; asin: string; description: string; brand: NamedRef; old: { description: string; brand: string } }>;
  listingsCreate: Array<{ store: NamedRef; asin: string; notes: string }>;
  listingsRemove: Array<{ id: number; store: string; asin: string }>;
  status: Array<FactItem<string | null>>;
  va: Array<FactItem<string>>;
  campaigns: Array<FactItem<{ active: number | null; counts: string }>>;
  inventory: Array<FactItem<number | null>>;
  /** Notes of existing listings that changed (new listings get theirs at insert). */
  notes: Array<ListingRef & { value: string; old: string }>;
  pricing: Array<{
    asin: string;
    value: PricingValue;
    old: PricingValue | null;
    curAsOf: string | null;
    /** The Buy Box owner as one of our stores (existing id or created name); null = free text. */
    ownerStore: NamedRef | null;
  }>;
}

/** Campaign counts as stored: `{"<type>": n | null}` in sheet order. */
export function countsJson(types: string[], counts: (number | null)[]): string {
  const o: Record<string, number | null> = {};
  types.forEach((t, i) => (o[t] = counts[i] ?? null));
  return JSON.stringify(o);
}

/** Stored counts JSON `{"<type>": n}` -> array aligned with `types` (names matched by nameKey). */
export function alignCounts(countsJson: unknown, types: string[]): (number | null)[] {
  const byKey = new Map(Object.entries(countsObject(countsJson)).map(([k, n]) => [nameKey(k), n]));
  return types.map((t) => {
    const n = byKey.get(nameKey(t));
    return typeof n === 'number' ? n : null;
  });
}

function countsObject(text: unknown): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(String(text ?? '{}'));
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* unreadable: empty */
  }
  return {};
}

/**
 * Comparable form of a campaign-counts fact: active + entries keyed by nameKey, sorted. A case-only rename of a type
 * ("A" -> "a") compares equal; a type added or removed does not.
 */
function campaignsKey(active: number | null, countsText: string): string {
  const entries = Object.entries(countsObject(countsText)).map(([k, v]) => [nameKey(k), typeof v === 'number' ? v : null] as const);
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return JSON.stringify([active, entries]);
}

const sameOwner = (a: string | null, b: string | null) => (a === null ? '' : nameKey(a)) === (b === null ? '' : nameKey(b));
const pricingEqual = (a: PricingValue, b: PricingValue) =>
  sameOwner(a.ownerName, b.ownerName) && a.priceCents === b.priceCents && a.sellers === b.sellers && a.ourPriceCents === b.ourPriceCents;
const isEmptyPricing = (p: PricingValue) => p.ownerName === null && p.priceCents === null && p.sellers === null && p.ourPriceCents === null;

/** nameKey -> first row by id (stable when two old rows share a key). */
function byKey<T extends { id: number; name: string }>(rows: T[]): Map<string, T> {
  const m = new Map<string, T>();
  for (const r of [...rows].sort((a, b) => a.id - b.id)) if (!m.has(nameKey(r.name))) m.set(nameKey(r.name), r);
  return m;
}

export function planSync(state: SyncState, snap: SheetSnapshot): SyncPlan {
  // Campaign types (identity: nameKey).
  const currentTypes = byKey(state.types);
  const sheetTypeKeys = new Set(snap.campaignTypes.map(nameKey));
  const types: SyncPlan['types'] = { add: [], remove: [], update: [] };
  snap.campaignTypes.forEach((nm, position) => {
    const t = currentTypes.get(nameKey(nm));
    if (!t) types.add.push({ name: nm, position });
    else if (t.name !== nm || t.position !== position) {
      types.update.push({ id: t.id, name: nm, position, oldName: t.name, oldPosition: t.position });
    }
  });
  for (const t of state.types) if (!sheetTypeKeys.has(nameKey(t.name))) types.remove.push({ id: t.id, name: t.name });

  // Stores: existing ones by id; new ones are created with the first spelling in the sheet.
  const storesByKey = byKey(state.stores);
  const sheetStores = new Map<string, string>();
  for (const l of snap.listings) if (!sheetStores.has(nameKey(l.store))) sheetStores.set(nameKey(l.store), l.store);
  const stores: SyncPlan['stores'] = { create: [], deactivate: [], reactivate: [] };
  for (const [key, nm] of sheetStores) {
    const s = storesByKey.get(key);
    if (!s) stores.create.push(nm);
    else if (s.inactiveAt !== null) stores.reactivate.push({ id: s.id, name: s.name });
  }
  for (const s of state.stores) {
    if (s.inactiveAt === null && !sheetStores.has(nameKey(s.name))) stores.deactivate.push({ id: s.id, name: s.name });
  }
  const storeRef = (nm: string): NamedRef => {
    const s = storesByKey.get(nameKey(nm));
    return s ? { id: s.id, name: s.name } : { id: null, name: sheetStores.get(nameKey(nm)) ?? nm };
  };

  // Brands and ASINs (one brand / description per ASIN: the snapshot is consistent, see checkSnapshot).
  const brandsByKey = byKey(state.brands);
  const newBrands = new Map<string, string>();
  const asinSheet = new Map<string, { description: string; brand: string }>();
  for (const l of snap.listings) {
    const cur = asinSheet.get(l.asin);
    if (!cur) asinSheet.set(l.asin, { description: l.description, brand: l.brand });
    else if (!cur.description && l.description) cur.description = l.description;
    const k = nameKey(l.brand);
    if (!brandsByKey.has(k) && !newBrands.has(k)) newBrands.set(k, l.brand);
  }
  const brandRef = (nm: string): NamedRef => {
    const b = brandsByKey.get(nameKey(nm));
    return b ? { id: b.id, name: b.name } : { id: null, name: newBrands.get(nameKey(nm)) ?? nm };
  };
  const asinsDb = new Map(state.asins.map((a) => [a.asin, a]));
  const asinsCreate: SyncPlan['asinsCreate'] = [];
  const asinsUpdate: SyncPlan['asinsUpdate'] = [];
  for (const [code, v] of asinSheet) {
    const a = asinsDb.get(code);
    if (!a) asinsCreate.push({ asin: code, description: v.description, brand: brandRef(v.brand) });
    else if (a.description !== v.description || nameKey(a.brandName) !== nameKey(v.brand)) {
      asinsUpdate.push({ id: a.id, asin: code, description: v.description, brand: brandRef(v.brand), old: { description: a.description, brand: a.brandName } });
    }
  }

  // Listings and their facts.
  const listingsDb = new Map(state.listings.map((l) => [`${nameKey(l.storeName)}|${l.asin}`, l]));
  const sheetPairs = new Set<string>();
  const plan: Pick<SyncPlan, 'listingsCreate' | 'status' | 'va' | 'campaigns' | 'inventory' | 'notes'> = {
    listingsCreate: [],
    status: [],
    va: [],
    campaigns: [],
    inventory: [],
    notes: [],
  };
  let listingsChanged = 0;
  for (const l of snap.listings) {
    const key = `${nameKey(l.store)}|${l.asin}`;
    sheetPairs.add(key);
    const cur = listingsDb.get(key);
    const ref: ListingRef = { id: cur?.id ?? null, store: storeRef(l.store), asin: l.asin };
    if (!cur) plan.listingsCreate.push({ store: ref.store, asin: l.asin, notes: l.notes });
    let changed = false;

    const st = cur?.status;
    if (st === undefined ? l.status !== null : st.value !== l.status) {
      plan.status.push({ ...ref, value: l.status, old: st?.value ?? null, curAsOf: st?.asOf ?? null });
      changed = true;
    }
    const va = cur?.va;
    if (va === undefined || va.value !== l.ppcVa) {
      plan.va.push({ ...ref, value: l.ppcVa, old: va?.value ?? null, curAsOf: va?.asOf ?? null });
      changed = true;
    }
    const counts = countsJson(snap.campaignTypes, l.campaignCounts);
    const allNull = l.activeCampaigns === null && l.campaignCounts.every((c) => c === null);
    const camp = cur?.campaigns;
    if (camp === undefined ? !allNull : campaignsKey(camp.value.active, camp.value.counts) !== campaignsKey(l.activeCampaigns, counts)) {
      plan.campaigns.push({ ...ref, value: { active: l.activeCampaigns, counts }, old: camp?.value ?? null, curAsOf: camp?.asOf ?? null });
      changed = true;
    }
    const inv = cur?.inventory;
    if (inv === undefined ? l.inventory !== null : inv.value !== l.inventory) {
      plan.inventory.push({ ...ref, value: l.inventory, old: inv?.value ?? null, curAsOf: inv?.asOf ?? null });
      changed = true;
    }
    if (cur && cur.notes !== l.notes) {
      plan.notes.push({ ...ref, value: l.notes, old: cur.notes });
      changed = true;
    }
    if (cur && changed) listingsChanged++;
  }
  const listingsRemove = state.listings
    .filter((l) => !sheetPairs.has(`${nameKey(l.storeName)}|${l.asin}`))
    .map((l) => ({ id: l.id, store: l.storeName, asin: l.asin }));

  // Pricing per listed ASIN (no pricing row = no values). The owner is one of our stores when its name matches
  // (existing or created now), else free text.
  const sheetPricing = new Map(snap.pricing.map((p) => [p.asin, p]));
  const pricing: SyncPlan['pricing'] = [];
  for (const code of asinSheet.keys()) {
    const p = sheetPricing.get(code);
    const value: PricingValue = {
      ownerName: p?.buyBoxOwner ?? null,
      priceCents: p?.buyBoxPriceCents ?? null,
      sellers: p?.sellers ?? null,
      ourPriceCents: p?.ourPriceCents ?? null,
    };
    const cur = state.pricing.get(code);
    const old: PricingValue | null = cur
      ? { ownerName: cur.ownerName, priceCents: cur.priceCents, sellers: cur.sellers, ourPriceCents: cur.ourPriceCents }
      : null;
    if (old ? pricingEqual(old, value) : isEmptyPricing(value)) continue;
    let ownerStore: NamedRef | null = null;
    if (value.ownerName !== null) {
      const k = nameKey(value.ownerName);
      const s = storesByKey.get(k);
      if (s) ownerStore = { id: s.id, name: s.name };
      else if (sheetStores.has(k)) ownerStore = { id: null, name: sheetStores.get(k)! };
    }
    pricing.push({ asin: code, value, old, curAsOf: cur?.asOf ?? null, ownerStore });
  }

  const confirmations: SheetSyncConfirmations = {
    storesAdded: [...stores.create, ...stores.reactivate.map((s) => s.name)],
    storesRemoved: stores.deactivate.map((s) => s.name),
    campaignTypesAdded: types.add.map((t) => t.name),
    campaignTypesRemoved: types.remove.map((t) => t.name),
    listingsRemoved: listingRemovalNeedsConfirmation(listingsRemove.length, state.listings.length)
      ? listingsRemove.map((l) => ({ store: l.store, asin: l.asin }))
      : [],
  };
  const brands = [...newBrands.values()];
  const counts: SheetSyncCounts = {
    storesCreated: stores.create.length,
    storesDeactivated: stores.deactivate.length,
    storesReactivated: stores.reactivate.length,
    brandsCreated: brands.length,
    asinsCreated: asinsCreate.length,
    asinsUpdated: asinsUpdate.length,
    listingsCreated: plan.listingsCreate.length,
    listingsRemoved: listingsRemove.length,
    listingsChanged,
    pricingChanged: pricing.length,
    campaignTypesAdded: types.add.length,
    campaignTypesRemoved: types.remove.length,
  };
  const needsConfirmation = state.lastSyncId === null || Object.values(confirmations).some((list) => list.length > 0);
  return {
    counts,
    confirmations,
    needsConfirmation,
    types,
    stores,
    brands,
    asinsCreate,
    asinsUpdate,
    listingsRemove,
    pricing,
    ...plan,
  };
}

// ---------------------------------------------------------------- statements

const j = (k: string) => `json_extract(value, '$.${k}')`;
/**
 * A store created earlier in this batch, by the exact name it was inserted with. `lower()` on both sides only to use
 * the unique index: an older store whose lower(name) matched would also have matched by nameKey and been reused.
 */
const STORE_BY = (expr: string) => `(SELECT id FROM accounts WHERE lower(name) = lower(${expr}) AND deleted_at IS NULL ORDER BY id LIMIT 1)`;
const BRAND_BY = (expr: string) => `(SELECT id FROM brands WHERE lower(name) = lower(${expr}) AND deleted_at IS NULL ORDER BY id LIMIT 1)`;
const ASIN_BY = (expr: string) => `(SELECT id FROM asins WHERE asin = ${expr} AND deleted_at IS NULL ORDER BY id LIMIT 1)`;
/** Store id from JSON: `sid` (existing) or `s` (created in this batch). */
const STORE_REF = `COALESCE(${j('sid')}, ${STORE_BY(j('s'))})`;
/** A listing: `id` when known, else by store + ASIN (created earlier in the batch). */
const LISTING_REF = `COALESCE(${j('id')}, (SELECT id FROM listings WHERE deleted_at IS NULL
  AND account_id = ${STORE_REF} AND asin_id = ${ASIN_BY(j('a'))} ORDER BY id LIMIT 1))`;

/** JSON fields of a store reference (`sid` or `s`). */
const storeJson = (r: NamedRef) => (r.id !== null ? { sid: r.id } : { s: r.name });
/** JSON fields of a listing reference: `id`, or store + ASIN `a` for a listing created by this sync. */
const listingJson = (r: ListingRef) => (r.id !== null ? { id: r.id } : { ...storeJson(r.store), a: r.asin });

/** Chunk sizes. Bound JSON parameters can be large (D1 limits SQL text to 100 KB, a value to ~2 MB). */
export interface ChunkLimits {
  maxBytes: number;
  maxItems: number;
}
export const BOUND_CHUNKS: ChunkLimits = { maxBytes: 900_000, maxItems: 20_000 };
/** For SQL with the JSON inlined (the local seed): each statement must stay under the 100 KB text limit. */
export const INLINE_CHUNKS: ChunkLimits = { maxBytes: 60_000, maxItems: 500 };

/** Split items into JSON arrays within `limits` (one bound parameter each). */
export function jsonChunks(items: unknown[], limits: ChunkLimits = BOUND_CHUNKS): string[] {
  if (items.length <= limits.maxItems) {
    // Usual case: one native stringify of the whole list.
    const whole = JSON.stringify(items);
    if (whole.length <= limits.maxBytes) return [whole];
  }
  const out: string[] = [];
  let cur: string[] = [];
  let size = 2;
  for (const it of items) {
    const s = JSON.stringify(it);
    if (cur.length > 0 && (size + s.length + 1 > limits.maxBytes || cur.length >= limits.maxItems)) {
      out.push(`[${cur.join(',')}]`);
      cur = [];
      size = 2;
    }
    cur.push(s);
    size += s.length + 1;
  }
  if (cur.length > 0) out.push(`[${cur.join(',')}]`);
  return out;
}

/** Marker of the guard statement: it inserts a NULL source, so the NOT NULL constraint aborts the batch. */
const SYNC_GUARD_ERROR = /NOT NULL constraint failed: sheet_syncs\.source/i;

export function isSyncGuardError(e: unknown): boolean {
  let cur: unknown = e;
  for (let i = 0; i < 5 && cur; i++) {
    if (SYNC_GUARD_ERROR.test(cur instanceof Error ? cur.message : String(cur))) return true;
    cur = cur instanceof Error ? (cur as { cause?: unknown }).cause : undefined;
  }
  return false;
}

/** Index of the `INSERT INTO sheet_syncs` statement in `syncStatements` (its meta.last_row_id is the new sync id). */
export const SYNC_INSERT_INDEX = 1;

interface AuditItem {
  a: 'create' | 'update' | 'delete';
  e: string;
  /** How to find entity_id: a known id (`id`), or a natural key resolved in SQL after the writes. */
  k: 'id' | 'account' | 'brand' | 'asin' | 'listing' | 'campaign_type' | 'sheet_sync';
  id?: number | null;
  /** Created store / brand / campaign type name (exact spelling). */
  s?: string;
  sid?: number;
  a2?: string;
  f?: string | null;
  o?: string | null;
  n?: string | null;
}

const js = (v: unknown) => (v === undefined || v === null ? null : typeof v === 'string' ? v : JSON.stringify(v));
/** Notes in audit values: the full text is in listing_note_log; the audit keeps a short excerpt. */
const excerpt = (s: string) => (s.length > 80 ? `${s.slice(0, 79)}…` : s);

export interface SyncContext {
  userId: number;
  /** ISO timestamp of the sync. */
  at: string;
  source: SheetSyncSource;
  filename: string | null;
  stats: SheetSnapshot['stats'];
  /** Last applied sync id read with the state: the guard aborts the batch when it changed. */
  lastSyncId: number | null;
  /** Default BOUND_CHUNKS; the seed (JSON inlined into SQL text) passes INLINE_CHUNKS. */
  chunks?: ChunkLimits;
}

/**
 * Every statement of a sync, in order; run them with ONE `d1.batch`. Statement `SYNC_INSERT_INDEX` inserts the
 * sheet_syncs row.
 *
 * Audit: one row per entity per sync. A created listing gets one `create` row (store + ASIN; its first facts are the
 * fact rows themselves, author + source 'sheet'); a changed listing gets one `update` row whose old / new values list
 * only the changed fields (notes as an excerpt: the full text is in listing_note_log).
 */
export function syncStatements<S>(d1: StatementMaker<S>, plan: SyncPlan, ctx: SyncContext): S[] {
  const syncDate = ctx.at.slice(0, 10);
  const me = ctx.userId;
  const limits = ctx.chunks ?? BOUND_CHUNKS;
  const out: S[] = [];
  const audit: AuditItem[] = [];
  /** One statement per JSON chunk; `?` placeholders: `params` first, then the JSON (last). */
  const each = (sqlText: string, params: unknown[], items: unknown[]) => {
    if (items.length) out.push(...jsonChunks(items, limits).map((json) => d1.prepare(sqlText).bind(...params, json)));
  };
  /** as_of of a new fact: the sync date, or the current latest as_of when that is later (so the new fact is latest). */
  const factDate = (curAsOf: string | null) => (curAsOf !== null && curAsOf > syncDate ? curAsOf : undefined);

  // Guard: nothing happens when another sync was applied since the read.
  out.push(
    d1
      .prepare(`INSERT INTO sheet_syncs (source) SELECT NULL WHERE COALESCE((SELECT max(id) FROM sheet_syncs), 0) <> ?`)
      .bind(ctx.lastSyncId ?? 0),
  );
  out.push(
    d1
      .prepare(`INSERT INTO sheet_syncs (at, user_id, source, filename, counts, stats) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(ctx.at, me, ctx.source, ctx.filename, JSON.stringify(plan.counts), JSON.stringify(ctx.stats)),
  );
  audit.push({ a: 'create', e: 'sheet_sync', k: 'sheet_sync', n: JSON.stringify({ source: ctx.source, filename: ctx.filename, counts: plan.counts }) });

  // Campaign types.
  each(`UPDATE campaign_types SET removed_at = ? WHERE removed_at IS NULL AND id IN (SELECT value FROM json_each(?))`, [ctx.at], plan.types.remove.map((t) => t.id));
  for (const t of plan.types.remove) audit.push({ a: 'delete', e: 'campaign_type', k: 'id', id: t.id, o: t.name });
  each(
    `UPDATE campaign_types SET
       name = (SELECT ${j('name')} FROM json_each(?1) WHERE ${j('id')} = campaign_types.id),
       position = (SELECT ${j('position')} FROM json_each(?1) WHERE ${j('id')} = campaign_types.id)
     WHERE id IN (SELECT ${j('id')} FROM json_each(?1))`,
    [],
    plan.types.update.map((t) => ({ id: t.id, name: t.name, position: t.position })),
  );
  for (const t of plan.types.update) {
    audit.push({ a: 'update', e: 'campaign_type', k: 'id', id: t.id, o: JSON.stringify({ name: t.oldName, position: t.oldPosition }), n: JSON.stringify({ name: t.name, position: t.position }) });
  }
  each(`INSERT INTO campaign_types (name, position) SELECT ${j('name')}, ${j('position')} FROM json_each(?)`, [], plan.types.add);
  for (const t of plan.types.add) audit.push({ a: 'create', e: 'campaign_type', k: 'campaign_type', s: t.name, n: JSON.stringify(t) });

  // Stores.
  each(`INSERT INTO accounts (name, marketplace, created_by) SELECT value, 'US', ? FROM json_each(?)`, [me], plan.stores.create);
  for (const nm of plan.stores.create) audit.push({ a: 'create', e: 'account', k: 'account', s: nm, n: nm });
  each(`UPDATE accounts SET inactive_at = ? WHERE id IN (SELECT value FROM json_each(?))`, [ctx.at], plan.stores.deactivate.map((s) => s.id));
  for (const s of plan.stores.deactivate) audit.push({ a: 'update', e: 'account', k: 'id', id: s.id, f: 'inactiveAt', o: null, n: ctx.at });
  each(`UPDATE accounts SET inactive_at = NULL WHERE id IN (SELECT value FROM json_each(?))`, [], plan.stores.reactivate.map((s) => s.id));
  for (const s of plan.stores.reactivate) audit.push({ a: 'update', e: 'account', k: 'id', id: s.id, f: 'inactiveAt', o: 'inactive', n: null });

  // Brands.
  each(`INSERT INTO brands (name, created_by) SELECT value, ? FROM json_each(?)`, [me], plan.brands);
  for (const nm of plan.brands) audit.push({ a: 'create', e: 'brand', k: 'brand', s: nm, n: nm });

  // ASINs. Brand: `bid` (existing) or `b` (created above).
  const brandJson = (r: NamedRef) => (r.id !== null ? { bid: r.id } : { b: r.name });
  const BRAND_REF = `COALESCE(${j('bid')}, ${BRAND_BY(j('b'))})`;
  each(
    `INSERT INTO asins (asin, description, brand_id, created_by) SELECT ${j('asin')}, ${j('d')}, ${BRAND_REF}, ? FROM json_each(?)`,
    [me],
    plan.asinsCreate.map((a) => ({ asin: a.asin, d: a.description, ...brandJson(a.brand) })),
  );
  for (const a of plan.asinsCreate) audit.push({ a: 'create', e: 'asin', k: 'asin', a2: a.asin, n: JSON.stringify({ description: a.description, brand: a.brand.name }) });
  each(
    `UPDATE asins SET
       description = (SELECT ${j('d')} FROM json_each(?1) WHERE ${j('id')} = asins.id),
       brand_id = (SELECT ${BRAND_REF} FROM json_each(?1) WHERE ${j('id')} = asins.id)
     WHERE id IN (SELECT ${j('id')} FROM json_each(?1))`,
    [],
    plan.asinsUpdate.map((a) => ({ id: a.id, d: a.description, ...brandJson(a.brand) })),
  );
  for (const a of plan.asinsUpdate) {
    if (a.old.description !== a.description) audit.push({ a: 'update', e: 'asin', k: 'id', id: a.id, f: 'description', o: a.old.description, n: a.description });
    if (nameKey(a.old.brand) !== nameKey(a.brand.name)) audit.push({ a: 'update', e: 'asin', k: 'id', id: a.id, f: 'brand', o: a.old.brand, n: a.brand.name });
  }

  // Campaign listings. New listings carry created_at = the sync time: their note log rows are read back by it.
  each(`UPDATE listings SET deleted_at = ?, deleted_by = ? WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))`, [ctx.at, me], plan.listingsRemove.map((l) => l.id));
  for (const l of plan.listingsRemove) audit.push({ a: 'delete', e: 'listing', k: 'id', id: l.id, o: JSON.stringify({ account: l.store, asin: l.asin }) });
  each(
    `INSERT INTO listings (account_id, asin_id, notes, notes_updated_at, notes_updated_by, created_at, created_by)
     SELECT ${STORE_REF}, ${ASIN_BY(j('a'))}, ${j('n')},
       CASE WHEN ${j('n')} <> '' THEN ?1 END, CASE WHEN ${j('n')} <> '' THEN ?2 END, ?1, ?2
     FROM json_each(?3)`,
    [ctx.at, me],
    plan.listingsCreate.map((l) => ({ ...storeJson(l.store), a: l.asin, n: l.notes })),
  );
  for (const l of plan.listingsCreate) {
    audit.push({ a: 'create', e: 'listing', k: 'listing', ...storeJson(l.store), a2: l.asin, n: JSON.stringify({ account: l.store.name, asin: l.asin }) });
  }

  // Facts (append-only): as_of = the sync date, or `d` when the latest fact is dated later.
  const factInsert = (table: string, cols: string, exprs: string, items: unknown[]) =>
    each(
      `INSERT INTO ${table} (listing_id, as_of, author_id, source, ${cols})
       SELECT ${LISTING_REF}, COALESCE(${j('d')}, ?), ?, 'sheet', ${exprs} FROM json_each(?)`,
      [syncDate, me],
      items,
    );
  const fact = <T>(f: FactItem<T>, v: unknown) => ({ ...listingJson(f), v, d: factDate(f.curAsOf) });
  factInsert('listing_status', 'status', j('v'), plan.status.map((f) => fact(f, f.value)));
  factInsert('listing_va', 'name', j('v'), plan.va.map((f) => fact(f, f.value)));
  factInsert(
    'listing_campaign_counts',
    'active, counts',
    `${j('v.active')}, ${j('v.counts')}`,
    plan.campaigns.map((f) => fact(f, f.value)),
  );
  factInsert('listing_inventory', 'quantity', j('v'), plan.inventory.map((f) => fact(f, f.value)));

  // Notes: existing listings are updated; new listings got theirs at insert. Every change is logged.
  each(
    `UPDATE listings SET notes = (SELECT ${j('v')} FROM json_each(?3) WHERE ${j('id')} = listings.id),
       notes_updated_at = ?1, notes_updated_by = ?2
     WHERE id IN (SELECT ${j('id')} FROM json_each(?3))`,
    [ctx.at, me],
    plan.notes.map((n) => ({ id: n.id, v: n.value })),
  );
  each(
    `INSERT INTO listing_note_log (listing_id, old_text, new_text, author_id, at) SELECT ${j('id')}, ${j('o')}, ${j('v')}, ?, ? FROM json_each(?)`,
    [me, ctx.at],
    plan.notes.map((n) => ({ id: n.id, o: n.old, v: n.value })),
  );
  if (plan.listingsCreate.some((l) => l.notes !== '')) {
    out.push(
      d1
        .prepare(
          `INSERT INTO listing_note_log (listing_id, old_text, new_text, author_id, at)
           SELECT id, '', notes, ?2, ?1 FROM listings WHERE created_at = ?1 AND created_by = ?2 AND deleted_at IS NULL AND notes <> ''`,
        )
        .bind(ctx.at, me),
    );
  }

  // One audit row per changed existing listing: only the changed fields.
  const changes = new Map<number, { ref: ListingRef; o: Record<string, unknown>; n: Record<string, unknown> }>();
  const change = (r: ListingRef, field: string, o: unknown, n: unknown) => {
    if (r.id === null) return;
    let c = changes.get(r.id);
    if (!c) changes.set(r.id, (c = { ref: r, o: {}, n: {} }));
    c.o[field] = o;
    c.n[field] = n;
  };
  for (const f of plan.status) change(f, 'status', f.old, f.value);
  for (const f of plan.va) change(f, 'ppcVa', f.old, f.value);
  for (const f of plan.campaigns) change(f, 'campaigns', f.old && campaignsAudit(f.old), campaignsAudit(f.value));
  for (const f of plan.inventory) change(f, 'inventory', f.old, f.value);
  for (const f of plan.notes) change(f, 'notes', excerpt(f.old), excerpt(f.value));
  for (const [id, c] of changes) {
    audit.push({ a: 'update', e: 'listing', k: 'id', id, o: JSON.stringify({ account: c.ref.store.name, asin: c.ref.asin, ...c.o }), n: JSON.stringify(c.n) });
  }

  // Pricing per ASIN. Owner: `oid` (existing store), `os` (store created above) or free text `ot`.
  each(
    `INSERT INTO asin_buybox (asin_id, as_of, author_id, source, owner_account_id, owner_text, price_cents, sellers, our_price_cents)
     SELECT ${ASIN_BY(j('asin'))}, COALESCE(${j('d')}, ?), ?, 'sheet', COALESCE(${j('oid')}, ${STORE_BY(j('os'))}), ${j('ot')},
       ${j('price')}, ${j('sellers')}, ${j('ours')}
     FROM json_each(?)`,
    [syncDate, me],
    plan.pricing.map((p) => ({
      asin: p.asin,
      ...(p.ownerStore === null ? { ot: p.value.ownerName } : p.ownerStore.id !== null ? { oid: p.ownerStore.id } : { os: p.ownerStore.name }),
      price: p.value.priceCents,
      sellers: p.value.sellers,
      ours: p.value.ourPriceCents,
      d: factDate(p.curAsOf),
    })),
  );
  for (const p of plan.pricing) audit.push({ a: 'create', e: 'asin_buybox', k: 'asin', a2: p.asin, o: js(p.old), n: js(p.value) });

  // Audit rows (same batch). entity_id resolved after the writes above.
  each(
    `INSERT INTO audit_log (at, user_id, action, entity, entity_id, field, old_value, new_value)
     SELECT ?, ?, ${j('a')}, ${j('e')},
       CASE ${j('k')}
         WHEN 'id' THEN CAST(${j('id')} AS TEXT)
         WHEN 'account' THEN CAST(${STORE_BY(j('s'))} AS TEXT)
         WHEN 'brand' THEN CAST(${BRAND_BY(j('s'))} AS TEXT)
         WHEN 'asin' THEN CAST(${ASIN_BY(j('a2'))} AS TEXT)
         WHEN 'listing' THEN (SELECT CAST(id AS TEXT) FROM listings WHERE deleted_at IS NULL
           AND account_id = ${STORE_REF} AND asin_id = ${ASIN_BY(j('a2'))} ORDER BY id LIMIT 1)
         WHEN 'campaign_type' THEN (SELECT CAST(id AS TEXT) FROM campaign_types WHERE lower(name) = lower(${j('s')}) AND removed_at IS NULL ORDER BY id LIMIT 1)
         WHEN 'sheet_sync' THEN (SELECT CAST(max(id) AS TEXT) FROM sheet_syncs)
       END,
       ${j('f')}, ${j('o')}, ${j('n')}
     FROM json_each(?)`,
    [ctx.at, me],
    audit,
  );
  return out;
}

/** Campaign counts for an audit value: `{active, counts: {...}}`. */
function campaignsAudit(v: { active: number | null; counts: string }): unknown {
  return { active: v.active, counts: countsObject(v.counts) };
}
