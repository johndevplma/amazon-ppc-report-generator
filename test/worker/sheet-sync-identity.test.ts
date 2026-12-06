/**
 * Sheet sync review fixes: name identity (nameKey vs SQL), future-dated facts, case-only campaign-type renames,
 * the applied sync id, the token. Synthetic data only. The D1 database is shared by the tests of this file.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { SheetSyncPreview } from '../../src/shared/sheet-sync';
import { loadSyncState, planSync, SYNC_INSERT_INDEX, syncStatements } from '../../src/worker/lib/sheet-sync';
import { signedIn } from './helpers';
import { snapshotOf, sync, type Row } from './sync-helpers';

const all = async <T = Record<string, unknown>>(q: string, ...args: unknown[]) =>
  (await env.DB.prepare(q).bind(...args).all<T>()).results;
const one = async <T = Record<string, unknown>>(q: string, ...args: unknown[]) => (await all<T>(q, ...args))[0];
const today = () => new Date().toISOString().slice(0, 10);
const factCount = async () =>
  (await one<{ n: number }>(
    `SELECT (SELECT count(*) FROM listing_status) + (SELECT count(*) FROM listing_va) + (SELECT count(*) FROM listing_campaign_counts)
      + (SELECT count(*) FROM listing_inventory) + (SELECT count(*) FROM asin_buybox) + (SELECT count(*) FROM listing_note_log) AS n`,
  ))!.n;

describe('identity: existing names that differ only in spacing / case', () => {
  it('reuses "Acme  Store" / "Acme  Brand" (double space) for the sheet\'s "Acme Store" / "Acme Brand", also as Buy Box owner', async () => {
    const { api } = await signedIn();
    const store = await env.DB.prepare("INSERT INTO accounts (name, marketplace) VALUES ('Acme  Store', 'US') RETURNING id").first<{ id: number }>();
    const brand = await env.DB.prepare("INSERT INTO brands (name) VALUES ('ACME  Brand') RETURNING id").first<{ id: number }>();
    // An existing ASIN whose brand is about to change to the double-spaced brand.
    const other = await env.DB.prepare("INSERT INTO brands (name) VALUES ('Other Brand') RETURNING id").first<{ id: number }>();
    await env.DB.prepare("INSERT INTO asins (asin, description, brand_id) VALUES ('B0IDENT003', 'Desc B0IDENT003', ?)").bind(other!.id).run();

    const rows: Row[] = [
      { store: 'Acme Store', asin: 'B0IDENT001', brand: 'Acme Brand' },
      { store: 'acme store', asin: 'B0IDENT002', brand: 'acme brand' },
      { store: 'Acme Store', asin: 'B0IDENT003', brand: 'Acme Brand' },
      // A new store spelled two ways in the sheet: created once, with the first spelling.
      { store: 'Nova Shop', asin: 'B0IDENT001', brand: 'Acme Brand' },
      { store: 'NOVA SHOP', asin: 'B0IDENT002', brand: 'Acme Brand' },
    ];
    const res = await sync(api, snapshotOf(rows, [
      { asin: 'B0IDENT001', owner: 'acme   store' },
      { asin: 'B0IDENT002', owner: 'nova shop' },
      { asin: 'B0IDENT003', owner: 'Someone Else' },
    ]));
    expect(res.preview.counts).toMatchObject({ storesCreated: 1, brandsCreated: 0, asinsCreated: 2, asinsUpdated: 1, listingsCreated: 5 });
    expect(res.preview.confirmations.storesAdded).toEqual(['Nova Shop']);

    expect(await all('SELECT name FROM accounts ORDER BY id')).toEqual([{ name: 'Acme  Store' }, { name: 'Nova Shop' }]);
    const nova = (await one<{ id: number }>("SELECT id FROM accounts WHERE name = 'Nova Shop'"))!.id;
    expect(await all('SELECT a.asin, l.account_id FROM listings l JOIN asins a ON a.id = l.asin_id WHERE l.deleted_at IS NULL ORDER BY l.account_id, a.asin')).toEqual([
      { asin: 'B0IDENT001', account_id: store!.id },
      { asin: 'B0IDENT002', account_id: store!.id },
      { asin: 'B0IDENT003', account_id: store!.id },
      { asin: 'B0IDENT001', account_id: nova },
      { asin: 'B0IDENT002', account_id: nova },
    ]);
    expect(await all('SELECT asin, brand_id FROM asins ORDER BY asin')).toEqual([
      { asin: 'B0IDENT001', brand_id: brand!.id },
      { asin: 'B0IDENT002', brand_id: brand!.id },
      { asin: 'B0IDENT003', brand_id: brand!.id },
    ]);
    expect(await all('SELECT a.asin, b.owner_account_id, b.owner_text FROM asin_buybox b JOIN asins a ON a.id = b.asin_id ORDER BY a.asin')).toEqual([
      { asin: 'B0IDENT001', owner_account_id: store!.id, owner_text: null },
      { asin: 'B0IDENT002', owner_account_id: nova, owner_text: null },
      { asin: 'B0IDENT003', owner_account_id: null, owner_text: 'Someone Else' },
    ]);
    // Every fact of the new listings found its listing.
    expect(await one('SELECT count(*) AS n FROM listing_va WHERE listing_id IS NULL')).toEqual({ n: 0 });
    expect(await one('SELECT count(*) AS n FROM listing_va')).toEqual({ n: 5 });
    expect(await one("SELECT count(*) AS n FROM audit_log WHERE entity_id IS NULL")).toEqual({ n: 0 });

    // The same sheet again changes nothing.
    const again = await sync(api, snapshotOf(rows, [
      { asin: 'B0IDENT001', owner: 'acme   store' },
      { asin: 'B0IDENT002', owner: 'nova shop' },
      { asin: 'B0IDENT003', owner: 'Someone Else' },
    ]));
    expect(Object.values(again.preview.counts).every((n) => n === 0)).toBe(true);
  });
});

describe('future-dated facts', () => {
  it('a fact dated after the sync is superseded with the same as_of, then left alone', async () => {
    const { api } = await signedIn();
    const rows: Row[] = [{ store: 'Acme Store', asin: 'B0IDENT001', brand: 'Acme Brand', status: 'Active', inventory: '10' }];
    const prices = [{ asin: 'B0IDENT001', owner: 'Rival', bb: '$10.00' }];
    await sync(api, snapshotOf(rows, prices));
    const listing = (await one<{ id: number }>(
      "SELECT l.id FROM listings l JOIN asins a ON a.id = l.asin_id WHERE a.asin = 'B0IDENT001' AND l.account_id = (SELECT id FROM accounts WHERE name = 'Acme  Store') AND l.deleted_at IS NULL",
    ))!.id;
    const asinId = (await one<{ id: number }>("SELECT id FROM asins WHERE asin = 'B0IDENT001'"))!.id;
    // Someone entered future-dated values (as the old manual forms allowed).
    await env.DB.batch([
      env.DB.prepare("INSERT INTO listing_status (listing_id, as_of, source, status) VALUES (?, '2099-01-01', 'manual', 'Paused')").bind(listing),
      env.DB.prepare("INSERT INTO asin_buybox (asin_id, as_of, source, owner_text, price_cents) VALUES (?, '2099-01-01', 'manual', 'Rival', 999)").bind(asinId),
    ]);

    const before = await factCount();
    const res = await sync(api, snapshotOf(rows, prices));
    expect(res.preview.counts).toMatchObject({ listingsChanged: 1, pricingChanged: 1 });
    expect(await factCount()).toBe(before + 2);
    // The sheet's value is now the latest: same as_of as the future fact, higher id.
    expect(await all('SELECT as_of, status FROM listing_status WHERE listing_id = ? ORDER BY as_of DESC, id DESC LIMIT 1', listing)).toEqual([
      { as_of: '2099-01-01', status: 'Active' },
    ]);
    expect(await all('SELECT as_of, price_cents FROM asin_buybox WHERE asin_id = ? ORDER BY as_of DESC, id DESC LIMIT 1', asinId)).toEqual([
      { as_of: '2099-01-01', price_cents: 1000 },
    ]);
    // Facts that were not future-dated keep the sync date.
    expect(await one("SELECT max(as_of) AS d FROM listing_inventory WHERE listing_id = ?", listing)).toEqual({ d: today() });

    const again = await sync(api, snapshotOf(rows, prices));
    expect(Object.values(again.preview.counts).every((n) => n === 0)).toBe(true);
    expect(await factCount()).toBe(before + 2);
  });
});

describe('campaign types: case-only rename', () => {
  it('"All Auto" -> "all auto" renames the type and writes no counts; a real add / remove still does', async () => {
    const { api } = await signedIn();
    const rows: Row[] = [
      { store: 'Acme Store', asin: 'B0IDENT001', brand: 'Acme Brand', counts: ['1', '2', '3'] },
      { store: 'Acme Store', asin: 'B0IDENT002', brand: 'Acme Brand', counts: ['4', '5', '6'] },
    ];
    await sync(api, snapshotOf(rows));
    const counts = async () => (await one<{ n: number }>('SELECT count(*) AS n FROM listing_campaign_counts'))!.n;
    const before = await counts();

    const renamed = await sync(api, snapshotOf(rows, [], ['all auto', 'BR', 'SKW']));
    expect(renamed.preview.counts).toMatchObject({ listingsChanged: 0, campaignTypesAdded: 0, campaignTypesRemoved: 0 });
    expect(renamed.preview.needsConfirmation).toBe(false);
    expect(await counts()).toBe(before);
    expect(await all('SELECT name FROM campaign_types WHERE removed_at IS NULL ORDER BY position')).toEqual([
      { name: 'all auto' },
      { name: 'BR' },
      { name: 'SKW' },
    ]);
    const list = await api.get<{ items: Array<{ asin: string; campaigns: { counts: number[] } | null }>; campaignTypes: string[] }>('/api/listings');
    expect(list.body.campaignTypes).toEqual(['all auto', 'BR', 'SKW']);
    expect(list.body.items.find((l) => l.asin === 'B0IDENT001')!.campaigns!.counts).toEqual([1, 2, 3]);

    // A type added (blank counts) is a change for every listing.
    const added = await sync(api, snapshotOf(rows.map((r) => ({ ...r, counts: [...r.counts!, ''] })), [], ['all auto', 'BR', 'SKW', 'SB']));
    expect(added.preview.counts).toMatchObject({ campaignTypesAdded: 1, listingsChanged: 2 });
    expect(await counts()).toBe(before + 2);
  });
});

describe('apply result and token', () => {
  it('the batch result gives the inserted sheet_syncs id; the response returns that sync', async () => {
    const { api, user } = await signedIn();
    const state = await loadSyncState(env.DB);
    const plan = planSync(state, snapshotOf([{ store: 'Acme Store', asin: 'B0IDENT001', brand: 'Acme Brand' }]));
    const results = await env.DB.batch(
      syncStatements(env.DB, plan, {
        userId: user.id,
        at: new Date().toISOString(),
        source: 'google',
        filename: null,
        stats: { monitoringRows: 1, skippedNoPpcVa: 0, pricingRows: 0 },
        lastSyncId: state.lastSyncId,
      }),
    );
    const id = Number(results[SYNC_INSERT_INDEX]!.meta.last_row_id);
    expect(await one('SELECT source FROM sheet_syncs WHERE id = ?', id)).toEqual({ source: 'google' });
    expect(await one('SELECT max(id) AS id FROM sheet_syncs')).toEqual({ id });

    const res = await sync(api, snapshotOf([{ store: 'Acme Store', asin: 'B0IDENT001', brand: 'Acme Brand' }]), { filename: 'mine.xlsx' });
    const last = await one<{ id: number; filename: string }>('SELECT id, filename FROM sheet_syncs ORDER BY id DESC LIMIT 1');
    expect(res.apply.sync).toMatchObject({ id: last!.id, filename: 'mine.xlsx' });
  });

  it('the token is bound to the snapshot as sent: another snapshot, or the same one after a sync, is stale', async () => {
    const { api } = await signedIn();
    const snapshot = snapshotOf([{ store: 'Acme Store', asin: 'B0IDENT001', brand: 'Acme Brand', notes: 'one' }]);
    const req = { snapshot, source: 'upload' as const };
    const p1 = await api.post<SheetSyncPreview>('/api/sheet-sync/preview', req);
    const p2 = await api.post<SheetSyncPreview>('/api/sheet-sync/preview', req);
    expect(p1.body.token).toBe(p2.body.token);
    const changed = { ...snapshot, listings: [{ ...snapshot.listings[0]!, notes: 'two' }] };
    const r = await api.post('/api/sheet-sync/apply', { snapshot: changed, source: 'upload', token: p1.body.token, confirmed: true });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('stale');
    expect((await api.post('/api/sheet-sync/apply', { ...req, token: p1.body.token, confirmed: true })).status).toBe(200);
    expect((await api.post('/api/sheet-sync/apply', { ...req, token: p1.body.token, confirmed: true })).status).toBe(409);
  });

  it('rejects a malformed snapshot with the problems listed (400)', async () => {
    const { api } = await signedIn();
    const snapshot = snapshotOf([{ store: 'Acme Store', asin: 'B0IDENT001', brand: 'Acme Brand' }]);
    const bad = { ...snapshot, listings: [{ ...snapshot.listings[0]!, store: '   ', inventory: -1, ppcVa: '' }] };
    const r = await api.post('/api/sheet-sync/preview', { snapshot: bad, source: 'upload' });
    expect(r.status).toBe(400);
    expect(r.body.error.details.snapshot).toEqual([
      'listings[0].store: must not be blank',
      'listings[0].ppcVa: must not be blank',
      'listings[0].inventory: expected a whole number from 0 to 1000000000',
    ]);
    expect((await api.post('/api/sheet-sync/preview', { source: 'upload' })).status).toBe(400);
    expect((await api.post('/api/sheet-sync/preview', { snapshot: { ...snapshot, campaignTypes: [] }, source: 'upload' })).status).toBe(400);
  });
});
