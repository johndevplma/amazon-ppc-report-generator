/**
 * Sheet sync API: preview / apply diff, confirmations, stale guard, audit rows. Synthetic data only.
 * The D1 database is shared by the tests of this file (in order): later tests build on earlier syncs.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { ListingRow } from '../../src/shared/api-types';
import type { SheetSyncPreview, SheetSyncStatus } from '../../src/shared/sheet-sync';
import { isSyncGuardError, loadSyncState, planSync, syncStatements } from '../../src/worker/lib/sheet-sync';
import { auditFor, signedIn } from './helpers';
import { snapshotOf, sync, type Price, type Row } from './sync-helpers';

const all = async <T = Record<string, unknown>>(q: string, ...args: unknown[]) =>
  (await env.DB.prepare(q).bind(...args).all<T>()).results;
const one = async <T = Record<string, unknown>>(q: string, ...args: unknown[]) => (await all<T>(q, ...args))[0];
const today = () => new Date().toISOString().slice(0, 10);

const BASE_ROWS: Row[] = [
  { store: 'Harbor Goods', asin: 'B0SYNC0001', brand: 'Northwind', status: 'Active', va: 'Maria', counts: ['1', '0', '2'], inventory: '1,200', notes: 'Check BB' },
  { store: 'Harbor Goods', asin: 'B0SYNC0002', brand: 'Northwind', status: 'OOS', va: 'Jun', inventory: '-' },
  { store: 'Blue Fern', asin: 'B0SYNC0001', brand: 'Northwind', va: 'N/A' },
];
const BASE_PRICES: Price[] = [
  { asin: 'B0SYNC0001', sellers: '3', owner: 'harbor goods', bb: '$18.99', ours: '$19.99' },
  { asin: 'B0SYNC0002', sellers: '-', owner: 'Rival Co', bb: '-', ours: '$5.00' },
];

const factCount = async () =>
  (await one<{ n: number }>(
    `SELECT (SELECT count(*) FROM listing_status) + (SELECT count(*) FROM listing_va) + (SELECT count(*) FROM listing_campaign_counts)
      + (SELECT count(*) FROM listing_inventory) + (SELECT count(*) FROM asin_buybox) + (SELECT count(*) FROM listing_note_log) AS n`,
  ))!.n;

describe('sheet sync: status', () => {
  it('not configured in tests; no sync yet', async () => {
    const { api } = await signedIn();
    const r = await api.get<SheetSyncStatus>('/api/sheet-sync');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ googleConfigured: false, googleVia: null, serviceAccountEmail: null, lastSync: null, recent: [], campaignTypes: [] });
    const f = await api.post('/api/sheet-sync/fetch');
    expect(f.status).toBe(400);
    expect(f.body.error.code).toBe('not_configured');
  });
});

describe('sheet sync: first sync', () => {
  it('needs confirmation, then creates stores, brands, ASINs, listings, facts, pricing and types in one batch', async () => {
    const { api, user } = await signedIn();
    const snapshot = snapshotOf(BASE_ROWS, BASE_PRICES);
    const req = { snapshot, source: 'upload', filename: 'Campaign Tracker.xlsx' };
    const preview = await api.post<SheetSyncPreview>('/api/sheet-sync/preview', req);
    expect(preview.status).toBe(200);
    expect(preview.body.needsConfirmation).toBe(true);
    expect(preview.body.confirmations).toEqual({
      storesAdded: ['Harbor Goods', 'Blue Fern'],
      storesRemoved: [],
      campaignTypesAdded: ['All Auto', 'BR', 'SKW'],
      campaignTypesRemoved: [],
      listingsRemoved: [],
    });
    expect(preview.body.counts).toEqual({
      storesCreated: 2,
      storesDeactivated: 0,
      storesReactivated: 0,
      brandsCreated: 1,
      asinsCreated: 2,
      asinsUpdated: 0,
      listingsCreated: 3,
      listingsRemoved: 0,
      listingsChanged: 0,
      pricingChanged: 2,
      campaignTypesAdded: 3,
      campaignTypesRemoved: 0,
    });
    // Preview writes nothing.
    expect(await one('SELECT count(*) AS n FROM accounts')).toEqual({ n: 0 });

    const unconfirmed = await api.post('/api/sheet-sync/apply', { ...req, token: preview.body.token, confirmed: false });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.error.code).toBe('needs_confirmation');
    expect(unconfirmed.body.error.details.storesAdded).toEqual(['Harbor Goods', 'Blue Fern']);
    expect(await one('SELECT count(*) AS n FROM sheet_syncs')).toEqual({ n: 0 });

    const applied = await api.post('/api/sheet-sync/apply', { ...req, token: preview.body.token, confirmed: true });
    expect(applied.status).toBe(200);
    expect(applied.body.sync).toMatchObject({ source: 'upload', filename: 'Campaign Tracker.xlsx', by: { id: user.id }, counts: preview.body.counts });

    // Listings read API.
    const list = await api.get<{ items: ListingRow[]; campaignTypes: string[] }>('/api/listings');
    expect(list.body.campaignTypes).toEqual(['All Auto', 'BR', 'SKW']);
    expect(list.body.items.map((l) => [l.accountName, l.asin])).toEqual([
      ['Blue Fern', 'B0SYNC0001'],
      ['Harbor Goods', 'B0SYNC0001'],
      ['Harbor Goods', 'B0SYNC0002'],
    ]);
    const h1 = list.body.items[1]!;
    expect(h1).toMatchObject({
      accountInactive: false,
      brandName: 'Northwind',
      description: 'Desc B0SYNC0001',
      status: { value: 'Active', asOf: today() },
      ppcVa: { name: 'Maria', asOf: today() },
      campaigns: { active: 2, counts: [1, 0, 2], asOf: today() },
      inventory: { quantity: 1200, asOf: today() },
      notes: 'Check BB',
      deletedAt: null,
    });
    expect(h1.notesUpdatedAt).toBeTruthy();
    // '-' inventory on a new listing writes no fact.
    expect(list.body.items[2]!.inventory).toBeNull();

    // Facts: source 'sheet', author = the user, as_of = today.
    expect(await all("SELECT DISTINCT source, author_id, as_of FROM listing_status")).toEqual([{ source: 'sheet', author_id: user.id, as_of: today() }]);
    // Pricing: owner matched to a store (case-insensitive) or kept as text; Our Price per ASIN.
    const bb = await all<{ asin: string; owner_account_id: number | null; owner_text: string | null; price_cents: number | null; sellers: number | null; our_price_cents: number | null }>(
      `SELECT s.asin, b.owner_account_id, b.owner_text, b.price_cents, b.sellers, b.our_price_cents FROM asin_buybox b JOIN asins s ON s.id = b.asin_id ORDER BY s.asin`,
    );
    const harbor = await one<{ id: number }>("SELECT id FROM accounts WHERE name = 'Harbor Goods'");
    expect(bb).toEqual([
      { asin: 'B0SYNC0001', owner_account_id: harbor!.id, owner_text: null, price_cents: 1899, sellers: 3, our_price_cents: 1999 },
      { asin: 'B0SYNC0002', owner_account_id: null, owner_text: 'Rival Co', price_cents: null, sellers: null, our_price_cents: 500 },
    ]);
    const asins = await api.get('/api/asins');
    expect(asins.body.items[0].latestBuyBox).toMatchObject({ ownerName: 'Harbor Goods', priceCents: 1899, ourPriceCents: 1999, source: 'sheet' });
    expect(await all('SELECT name, position FROM campaign_types ORDER BY position')).toEqual([
      { name: 'All Auto', position: 0 },
      { name: 'BR', position: 1 },
      { name: 'SKW', position: 2 },
    ]);

    // Audit: one row per entity per sync, all with an entity id resolved inside the batch. A new listing's first facts
    // are not repeated in the audit (the fact rows carry author + source).
    const audit = await all<{ entity: string; action: string; entity_id: string | null }>('SELECT entity, action, entity_id FROM audit_log');
    expect(audit.every((a) => a.entity_id !== null)).toBe(true);
    const by = (e: string) => audit.filter((a) => a.entity === e).length;
    expect([by('sheet_sync'), by('account'), by('brand'), by('asin'), by('listing'), by('campaign_type'), by('asin_buybox')]).toEqual([1, 2, 1, 2, 3, 3, 2]);
    expect(audit).toHaveLength(14);
    expect((await auditFor('sheet_sync'))[0]).toMatchObject({ action: 'create', user_id: user.id, entity_id: String(applied.body.sync.id) });
    const listingAudit = (await auditFor('listing', h1.id))[0];
    expect(listingAudit).toMatchObject({ action: 'create', new_value: JSON.stringify({ account: 'Harbor Goods', asin: 'B0SYNC0001' }) });

    const status = await api.get<SheetSyncStatus>('/api/sheet-sync');
    expect(status.body.lastSync).toMatchObject({ id: applied.body.sync.id, source: 'upload' });
    expect(status.body.campaignTypes).toEqual(['All Auto', 'BR', 'SKW']);
  });
});

describe('sheet sync: later syncs', () => {
  it('an unchanged sheet writes no facts and needs no confirmation', async () => {
    const { api } = await signedIn();
    await sync(api, snapshotOf(BASE_ROWS, BASE_PRICES));
    const facts = await factCount();
    const syncs = (await one<{ n: number }>('SELECT count(*) AS n FROM sheet_syncs'))!.n;
    const audits = (await one<{ n: number }>('SELECT count(*) AS n FROM audit_log'))!.n;
    const again = await sync(api, snapshotOf(BASE_ROWS, BASE_PRICES), { source: 'google' });
    expect(again.preview.needsConfirmation).toBe(false);
    expect(Object.values(again.preview.counts).every((n) => n === 0)).toBe(true);
    expect(await factCount()).toBe(facts);
    // Only the sync's own audit row.
    expect((await one<{ n: number }>('SELECT count(*) AS n FROM audit_log'))!.n).toBe(audits + 1);
    expect(await one('SELECT count(*) AS n FROM sheet_syncs')).toEqual({ n: syncs + 1 });
  });

  it('writes only changed facts; blank after a value is a null fact; notes are logged; ASIN edits audited', async () => {
    const { api } = await signedIn();
    await sync(api, snapshotOf(BASE_ROWS, BASE_PRICES));
    const before = await factCount();
    const rows: Row[] = [
      { ...BASE_ROWS[0]!, status: '', inventory: '-', notes: 'New note', description: 'Better text', brand: 'Lumen' },
      BASE_ROWS[1]!,
      { ...BASE_ROWS[2]!, brand: 'Lumen', description: 'Better text', counts: ['1', '1', '1'], active: '3' },
    ];
    const res = await sync(api, snapshotOf(rows, [{ ...BASE_PRICES[0]!, ours: '$17.50' }, BASE_PRICES[1]!]));
    expect(res.preview.needsConfirmation).toBe(false);
    expect(res.preview.counts).toMatchObject({ brandsCreated: 1, asinsUpdated: 1, listingsChanged: 2, pricingChanged: 1, listingsCreated: 0 });
    // status null + inventory null + notes log (Harbor) + campaigns (Blue Fern) + pricing = 5 new rows.
    expect(await factCount()).toBe(before + 5);
    const list = (await api.get<{ items: ListingRow[] }>('/api/listings')).body.items;
    const h1 = list.find((l) => l.accountName === 'Harbor Goods' && l.asin === 'B0SYNC0001')!;
    expect(h1.status).toEqual({ value: null, asOf: today() });
    expect(h1.inventory).toEqual({ quantity: null, asOf: today() });
    expect(h1.notes).toBe('New note');
    expect(h1).toMatchObject({ brandName: 'Lumen', description: 'Better text' });
    expect(await all('SELECT old_text, new_text FROM listing_note_log ORDER BY id')).toEqual([
      { old_text: '', new_text: 'Check BB' },
      { old_text: 'Check BB', new_text: 'New note' },
    ]);
    const asinAudit = (await auditFor('asin')).filter((a) => a.action === 'update');
    expect(asinAudit.map((a) => [a.field, a.old_value, a.new_value])).toEqual([
      ['description', 'Desc B0SYNC0001', 'Better text'],
      ['brand', 'Northwind', 'Lumen'],
    ]);
    // One audit row for the changed listing, with only the changed fields (notes as an excerpt).
    const listingAudit = (await auditFor('listing', h1.id)).filter((a) => a.action === 'update');
    expect(listingAudit).toHaveLength(1);
    expect(JSON.parse(String(listingAudit[0]!.old_value))).toEqual({ account: 'Harbor Goods', asin: 'B0SYNC0001', status: 'Active', inventory: 1200, notes: 'Check BB' });
    expect(JSON.parse(String(listingAudit[0]!.new_value))).toEqual({ status: null, inventory: null, notes: 'New note' });
    const history = await api.get(`/api/listings/${h1.id}/history`);
    expect(history.status).toBe(200);
    expect(history.body.items.map((i: { kind: string }) => i.kind)).toContain('ppcVa');
    expect(history.body.items.find((i: { kind: string }) => i.kind === 'campaigns').data).toEqual({ active: 2, counts: { 'All Auto': 1, BR: 0, SKW: 2 }, source: 'sheet' });
  });

  it('removing many campaign listings needs confirmation even when no store or type changes', async () => {
    const { api } = await signedIn();
    await sync(api, snapshotOf(BASE_ROWS, BASE_PRICES));
    // Harbor's second ASIN loses its PPC VA: 1 of 3 listings removed (>= 10%), stores and types unchanged.
    const cleared = snapshotOf([BASE_ROWS[0]!, { ...BASE_ROWS[1]!, va: '' }, ...BASE_ROWS.slice(2)], BASE_PRICES);
    const p = await api.post<SheetSyncPreview>('/api/sheet-sync/preview', { snapshot: cleared, source: 'upload' });
    expect(p.status).toBe(200);
    expect(p.body.needsConfirmation).toBe(true);
    expect(p.body.confirmations.storesRemoved).toEqual([]);
    expect(p.body.confirmations.campaignTypesAdded).toEqual([]);
    expect(p.body.confirmations.listingsRemoved).toHaveLength(1);
    expect(p.body.counts.listingsRemoved).toBe(1);
    const unconfirmed = await api.post('/api/sheet-sync/apply', { snapshot: cleared, source: 'upload', token: p.body.token, confirmed: false });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.error.code).toBe('needs_confirmation');
  });

  it('removed pairs are soft-deleted (re-added = new listing); missing stores go inactive and come back; both need confirmation', async () => {
    const { api } = await signedIn();
    await sync(api, snapshotOf(BASE_ROWS, BASE_PRICES));
    const firstIds = (await api.get<{ items: ListingRow[] }>('/api/listings')).body.items.map((l) => l.id);

    // Blue Fern disappears; Harbor's second ASIN has no PPC VA any more (skipped -> removed).
    const without = snapshotOf([BASE_ROWS[0]!, { ...BASE_ROWS[1]!, va: '' }], [BASE_PRICES[0]!]);
    const p = await api.post<SheetSyncPreview>('/api/sheet-sync/preview', { snapshot: without, source: 'upload' });
    expect(p.body.needsConfirmation).toBe(true);
    expect(p.body.confirmations).toMatchObject({ storesAdded: [], storesRemoved: ['Blue Fern'], campaignTypesAdded: [], campaignTypesRemoved: [] });
    // 2 of 3 campaign listings removed: a large share, so they are listed for confirmation too.
    expect(p.body.confirmations.listingsRemoved).toHaveLength(2);
    expect(p.body.counts).toMatchObject({ storesDeactivated: 1, listingsRemoved: 2 });
    await sync(api, without);
    const accounts = (await api.get('/api/accounts')).body.items as Array<{ name: string; inactiveAt: string | null; listingCount: number }>;
    expect(accounts.map((a) => [a.name, a.inactiveAt !== null, a.listingCount])).toEqual([
      ['Blue Fern', true, 0],
      ['Harbor Goods', false, 1],
    ]);
    const deleted = await api.get<{ items: ListingRow[] }>('/api/listings/deleted');
    // Newest first (same time: highest id first).
    expect(deleted.body.items.map((l) => [l.accountName, l.asin, l.accountInactive])).toEqual([
      ['Blue Fern', 'B0SYNC0001', true],
      ['Harbor Goods', 'B0SYNC0002', false],
    ]);

    // Everything comes back: the store is reactivated, the pairs are NEW listings.
    const back = await sync(api, snapshotOf(BASE_ROWS, BASE_PRICES));
    expect(back.preview.confirmations.storesAdded).toEqual(['Blue Fern']);
    expect(back.preview.counts).toMatchObject({ storesReactivated: 1, storesCreated: 0, listingsCreated: 2 });
    const now = (await api.get<{ items: ListingRow[] }>('/api/listings')).body.items;
    expect(now).toHaveLength(3);
    expect(now.filter((l) => !firstIds.includes(l.id))).toHaveLength(2);
    expect(await one("SELECT inactive_at FROM accounts WHERE name = 'Blue Fern'")).toEqual({ inactive_at: null });
  });

  it('campaign types: added, removed and reordered (positions follow the sheet); counts realigned', async () => {
    const { api } = await signedIn();
    await sync(api, snapshotOf(BASE_ROWS, BASE_PRICES));
    const types = ['SKW', 'All Auto', 'SB Video'];
    const rows = BASE_ROWS.map((r) => ({ ...r, counts: ['5', '6', '7'] }));
    const res = await sync(api, snapshotOf(rows, BASE_PRICES, types));
    expect(res.preview.confirmations).toMatchObject({ campaignTypesAdded: ['SB Video'], campaignTypesRemoved: ['BR'] });
    expect(await all('SELECT name, position, removed_at IS NOT NULL AS removed FROM campaign_types ORDER BY removed, position')).toEqual([
      { name: 'SKW', position: 0, removed: 0 },
      { name: 'All Auto', position: 1, removed: 0 },
      { name: 'SB Video', position: 2, removed: 0 },
      { name: 'BR', position: 1, removed: 1 },
    ]);
    const list = await api.get<{ items: ListingRow[]; campaignTypes: string[] }>('/api/listings');
    expect(list.body.campaignTypes).toEqual(types);
    expect(list.body.items[0]!.campaigns!.counts).toEqual([5, 6, 7]);
  });
});

describe('sheet sync: guards', () => {
  it('a stale token (another sync applied since the preview) is refused with 409 stale', async () => {
    const { api } = await signedIn();
    const snapshot = snapshotOf(BASE_ROWS, BASE_PRICES);
    const p = await api.post('/api/sheet-sync/preview', { snapshot, source: 'upload' });
    await sync(api, snapshotOf(BASE_ROWS.slice(0, 1)));
    const r = await api.post('/api/sheet-sync/apply', { snapshot, source: 'upload', token: p.body.token, confirmed: true });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('stale');
    // A token for another snapshot is stale too.
    const p2 = await api.post('/api/sheet-sync/preview', { snapshot, source: 'upload' });
    const other = snapshotOf(BASE_ROWS.slice(0, 2));
    expect((await api.post('/api/sheet-sync/apply', { snapshot: other, source: 'upload', token: p2.body.token, confirmed: true })).status).toBe(409);
  });

  it('the batch guard aborts everything when another sync landed between the read and the batch', async () => {
    const { user } = await signedIn();
    const count = async () =>
      one('SELECT (SELECT count(*) FROM accounts) AS a, (SELECT count(*) FROM audit_log) AS l, (SELECT count(*) FROM campaign_types) AS t');
    const before = await count();
    const state = await loadSyncState(env.DB);
    const plan = planSync(state, snapshotOf([{ store: 'Guarded Store', asin: 'B0GUARD001', brand: 'Guard Brand' }], [], ['Guard Type']));
    expect(plan.stores.create).toEqual(['Guarded Store']);
    await env.DB.prepare("INSERT INTO sheet_syncs (source) VALUES ('google')").run();
    const statements = syncStatements(env.DB, plan, {
      userId: user.id,
      at: new Date().toISOString(),
      source: 'upload',
      filename: null,
      stats: { monitoringRows: 3, skippedNoPpcVa: 0, pricingRows: 2 },
      lastSyncId: state.lastSyncId,
    });
    const err = await env.DB.batch(statements).catch((e: unknown) => e);
    expect(isSyncGuardError(err)).toBe(true);
    expect(await count()).toEqual(before);
  });

  it('rejects an invalid or inconsistent snapshot (400)', async () => {
    const { api } = await signedIn();
    const snapshot = snapshotOf(BASE_ROWS, BASE_PRICES);
    const bad = { ...snapshot, listings: snapshot.listings.map((l, i) => (i === 0 ? { ...l, campaignCounts: [1] } : l)) };
    const r = await api.post('/api/sheet-sync/preview', { snapshot: bad, source: 'upload' });
    expect(r.status).toBe(400);
    expect(r.body.error.details.snapshot[0]).toContain('1 campaign counts for 3 campaign types');
    const dup = { ...snapshot, listings: [...snapshot.listings, { ...snapshot.listings[0]!, store: 'HARBOR GOODS' }] };
    expect((await api.post('/api/sheet-sync/preview', { snapshot: dup, source: 'upload' })).status).toBe(400);
    const badAsin = { ...snapshot, pricing: [{ ...snapshot.pricing[0]!, asin: 'nope' }] };
    expect((await api.post('/api/sheet-sync/preview', { snapshot: badAsin, source: 'upload' })).status).toBe(400);
    const strayPricing = { ...snapshot, pricing: [{ ...snapshot.pricing[0]!, asin: 'B0OTHER001' }] };
    expect((await api.post('/api/sheet-sync/preview', { snapshot: strayPricing, source: 'upload' })).status).toBe(400);
    expect((await api.post('/api/sheet-sync/preview', { snapshot, source: 'email' })).status).toBe(400);
  });

  it('master data is read-only: the old write endpoints are gone', async () => {
    const { api } = await signedIn();
    expect((await api.post('/api/accounts', { name: 'X' })).status).toBe(404);
    expect((await api.post('/api/brands', { name: 'X' })).status).toBe(404);
    expect((await api.post('/api/asins', { asin: 'B0XXXXXXXX' })).status).toBe(404);
    expect((await api.post('/api/listings', {})).status).toBe(404);
    expect((await api.put('/api/listings/1/notes', { notes: 'x' })).status).toBe(404);
    expect((await api.post('/api/asins/1/buybox', {})).status).toBe(404);
  });
});

describe('inactive stores and imports', () => {
  it('uploads to an inactive store are refused (409 store_inactive); the checklist keeps it only with imports', async () => {
    const { api } = await signedIn();
    await sync(api, snapshotOf(BASE_ROWS, BASE_PRICES));
    const period = (await api.post('/api/periods', { startDate: '2026-11-01', endDate: '2026-11-14' })).body as { id: number };
    const fern = (await one<{ id: number }>("SELECT id FROM accounts WHERE name = 'Blue Fern'"))!.id;
    const harbor = (await one<{ id: number }>("SELECT id FROM accounts WHERE name = 'Harbor Goods'"))!.id;
    expect((await api.post(`/api/periods/${period.id}/accounts/${fern}/no-ads`, { replaces: [] })).status).toBe(201);

    await sync(api, snapshotOf(BASE_ROWS.slice(0, 2), BASE_PRICES));
    const r = await api.post(`/api/periods/${period.id}/accounts/${fern}/no-ads`, { replaces: [] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('store_inactive');

    const checklist = await api.get(`/api/periods/${period.id}/checklist`);
    expect(checklist.body.rows.map((x: { accountId: number; inactive: boolean }) => [x.accountId, x.inactive])).toEqual([
      [fern, true],
      [harbor, false],
    ]);
    expect(checklist.body.storesTotal).toBe(2);
    // Without imports in another period, the inactive store is not listed.
    const other = (await api.post('/api/periods', { startDate: '2026-11-15', endDate: '2026-11-28' })).body as { id: number };
    const c2 = await api.get(`/api/periods/${other.id}/checklist`);
    expect(c2.body.rows.map((x: { accountId: number }) => x.accountId)).toEqual([harbor]);
    const periods = (await api.get('/api/periods')).body.items as Array<{ id: number; storesTotal: number }>;
    expect(periods.find((p) => p.id === other.id)!.storesTotal).toBe(1);
    expect(periods.find((p) => p.id === period.id)!.storesTotal).toBe(2);
    // Existing imports of the inactive store can still be deleted.
    expect((await api.del(`/api/periods/${period.id}/accounts/${fern}/imports`)).status).toBe(200);
  });
});
