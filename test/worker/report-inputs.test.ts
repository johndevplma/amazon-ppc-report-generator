import { env } from 'cloudflare:test';
import { drizzle } from 'drizzle-orm/d1';
import { describe, expect, it } from 'vitest';
import { computeReport } from '../../src/shared/reports';
import * as schema from '../../src/worker/db/schema';
import { buildReportInputs } from '../../src/worker/lib/report-inputs';

const db = drizzle(env.DB, { schema });

let seq = 0;
async function insert(q: string, ...args: unknown[]): Promise<number> {
  const r = await env.DB.prepare(`${q} RETURNING id`).bind(...args).first<{ id: number }>();
  return r!.id;
}
const asinCode = (n: number) => `B0RI${String(n).padStart(6, '0')}`;

/**
 * Brand X: ASINs a1, a2, a3, a4 (a4 soft-deleted). Brand Y: y1.
 * s1 lists a1, a2, y1. s2 lists a1 (status OOS). s3 lists a3 through a DELETED listing only.
 * s4 is a deleted account listing a2.
 * Period cur: s1 APR (a1, a2, y1) + BR (a1, a2, y1); s2 no-ads + BR (a1) with a wrong-store warning; s3 nothing.
 * Period prev: s1 BR only.
 */
async function seed() {
  const s = ++seq;
  const brandX = await insert('INSERT INTO brands (name) VALUES (?)', `Brand X ${s}`);
  const brandY = await insert('INSERT INTO brands (name) VALUES (?)', `Brand Y ${s}`);
  const s1 = await insert('INSERT INTO accounts (name) VALUES (?)', `A store ${s}`);
  const s2 = await insert('INSERT INTO accounts (name) VALUES (?)', `B store ${s}`);
  const s3 = await insert('INSERT INTO accounts (name) VALUES (?)', `C store ${s}`);
  const s4 = await insert("INSERT INTO accounts (name, deleted_at) VALUES (?, '2026-01-01')", `D store ${s}`);
  const code = (i: number) => asinCode(s * 100 + i);
  const a1 = { id: await insert('INSERT INTO asins (asin, brand_id, description) VALUES (?, ?, ?)', code(1), brandX, 'Widget one'), asin: code(1) };
  const a2 = { id: await insert('INSERT INTO asins (asin, brand_id) VALUES (?, ?)', code(2), brandX), asin: code(2) };
  const a3 = { id: await insert('INSERT INTO asins (asin, brand_id) VALUES (?, ?)', code(3), brandX), asin: code(3) };
  const a4 = { id: await insert("INSERT INTO asins (asin, brand_id, deleted_at) VALUES (?, ?, '2026-01-01')", code(4), brandX), asin: code(4) };
  const y1 = { id: await insert('INSERT INTO asins (asin, brand_id) VALUES (?, ?)', code(5), brandY), asin: code(5) };
  const listing = (acc: number, asinId: number, deleted = false) =>
    insert(`INSERT INTO listings (account_id, asin_id, deleted_at) VALUES (?, ?, ${deleted ? "'2026-01-01'" : 'NULL'})`, acc, asinId);
  const l = {
    s1a1: await listing(s1, a1.id),
    s1a2: await listing(s1, a2.id),
    s1y1: await listing(s1, y1.id),
    s2a1: await listing(s2, a1.id),
    s3a3: await listing(s3, a3.id, true),
    s4a2: await listing(s4, a2.id),
    s1a4: await listing(s1, a4.id),
  };

  // Master facts: latest = max(as_of), then max(id).
  await insert("INSERT INTO listing_inventory (listing_id, as_of, quantity) VALUES (?, '2026-02-01', 50)", l.s1a1);
  await insert("INSERT INTO listing_inventory (listing_id, as_of, quantity) VALUES (?, '2026-03-01', 10)", l.s1a1);
  await insert("INSERT INTO listing_inventory (listing_id, as_of, quantity) VALUES (?, '2026-03-01', 12)", l.s1a1);
  await insert("INSERT INTO listing_inventory (listing_id, as_of, quantity) VALUES (?, '2026-01-01', 99)", l.s1a1);
  await insert("INSERT INTO listing_inventory (listing_id, as_of, quantity) VALUES (?, '2026-03-01', 7)", l.s2a1);
  await insert("INSERT INTO listing_status (listing_id, as_of, status) VALUES (?, '2026-02-01', 'Active')", l.s2a1);
  await insert("INSERT INTO listing_status (listing_id, as_of, status) VALUES (?, '2026-03-01', 'OOS')", l.s2a1);
  await insert("INSERT INTO listing_status (listing_id, as_of, status) VALUES (?, '2026-03-01', 'Active')", l.s1a2);
  await insert("INSERT INTO listing_status (listing_id, as_of, status) VALUES (?, '2026-03-02', NULL)", l.s1a2);
  // Campaign types (current = not removed, sheet order by position); counts JSON by type name.
  await env.DB.prepare('DELETE FROM campaign_types').run();
  await insert("INSERT INTO campaign_types (name, position, removed_at) VALUES ('Old Type', 0, '2026-01-01')");
  await insert("INSERT INTO campaign_types (name, position) VALUES ('SB Video', 1)");
  await insert("INSERT INTO campaign_types (name, position) VALUES ('SP Auto', 0)");
  await insert(
    `INSERT INTO listing_campaign_counts (listing_id, as_of, active, counts) VALUES (?, '2026-02-01', 9, '{"SP Auto":9,"SB Video":9}')`,
    l.s1a1,
  );
  await insert(
    `INSERT INTO listing_campaign_counts (listing_id, as_of, active, counts) VALUES (?, '2026-03-01', 3, '{"sp auto":2,"Old Type":5}')`,
    l.s1a1,
  );
  // Pricing: a1 owned by s2 (account name), a2 by a competitor (text), y1 never observed.
  await insert("INSERT INTO asin_buybox (asin_id, as_of, owner_text, sellers, our_price_cents) VALUES (?, '2026-01-01', 'Old owner', 9, 2999)", a1.id);
  await insert("INSERT INTO asin_buybox (asin_id, as_of, owner_account_id, price_cents, sellers, our_price_cents) VALUES (?, '2026-03-02', ?, 1899, 4, 1999)", a1.id, s2);
  await insert("INSERT INTO asin_buybox (asin_id, as_of, owner_text, sellers) VALUES (?, '2026-03-02', 'Competitor Co', 2)", a2.id);

  const y = 2200 + s;
  const cur = { id: await insert('INSERT INTO periods (start_date, end_date) VALUES (?, ?)', `${y}-03-01`, `${y}-03-14`), start: `${y}-03-01`, end: `${y}-03-14` };
  const prev = { id: await insert('INSERT INTO periods (start_date, end_date) VALUES (?, ?)', `${y}-02-15`, `${y}-02-28`), start: `${y}-02-15`, end: `${y}-02-28` };

  const imp = (periodId: number, accountId: number, type: string, extra: { warnings?: string[]; excluded?: string[] } = {}) =>
    insert(
      'INSERT INTO imports (period_id, account_id, type, filename, warnings, excluded_asins) VALUES (?, ?, ?, ?, ?, ?)',
      periodId,
      accountId,
      type,
      type === 'no_ads' ? null : `${type}.file`,
      JSON.stringify(extra.warnings ?? []),
      JSON.stringify(extra.excluded ?? []),
    );
  const apr = (importId: number, asin: string, spend: number, adSales: number, clicks: number, impressions: number) =>
    insert(
      'INSERT INTO import_totals (import_id, asin, spend_cents, ad_sales_cents, clicks, impressions) VALUES (?, ?, ?, ?, ?, ?)',
      importId,
      asin,
      spend,
      adSales,
      clicks,
      impressions,
    );
  const br = (importId: number, asin: string, sales: number, units: number) =>
    insert('INSERT INTO import_totals (import_id, asin, sales_cents, units) VALUES (?, ?, ?, ?)', importId, asin, sales, units);

  const s1Apr = await imp(cur.id, s1, 'apr', { excluded: ['B0EXCLUDE1'] });
  await apr(s1Apr, a1.asin, 1000, 4000, 20, 2000);
  await apr(s1Apr, a2.asin, 500, 1000, 10, 1000);
  await apr(s1Apr, y1.asin, 9999, 9999, 99, 9999);
  const s1Br = await imp(cur.id, s1, 'br');
  await br(s1Br, a1.asin, 10000, 10);
  await br(s1Br, a2.asin, 5000, 5);
  await br(s1Br, y1.asin, 77777, 7);
  await imp(cur.id, s2, 'no_ads');
  const s2Br = await imp(cur.id, s2, 'br', {
    warnings: ["Wrong store's file? 1 of 2 ASINs in this file aren't listed under this store."],
    excluded: ['B0OTHERSTR'],
  });
  await br(s2Br, a1.asin, 5000, 4);
  const pBr = await imp(prev.id, s1, 'br');
  await br(pBr, a1.asin, 8000, 8);

  return { brandX, brandY, s1, s2, s3, s4, a1, a2, a3, a4, y1, l, cur, prev, names: { brandX: `Brand X ${s}`, s1: `A store ${s}`, s2: `B store ${s}` } };
}

describe('buildReportInputs', () => {
  it('brand scope: every ASIN of the brand across all accounts, any status, no deleted listings / ASINs / accounts', async () => {
    const d = await seed();
    const inputs = await buildReportInputs(db, {
      type: 'v2_brand',
      scope: { kind: 'brand', id: d.brandX, name: d.names.brandX },
      period: d.cur,
      compare: d.prev,
      generatedAt: '2026-12-06T00:00:00.000Z',
    });
    expect(inputs.version).toBe(2);
    expect(inputs.campaignTypes).toEqual(['SP Auto', 'SB Video']);
    expect(inputs.listings.map((l) => [l.accountId, l.asin])).toEqual([
      [d.s1, d.a1.asin],
      [d.s1, d.a2.asin],
      [d.s2, d.a1.asin],
    ]);
    const s2a1 = inputs.listings.find((l) => l.listingId === d.l.s2a1)!;
    expect(s2a1.status).toBe('OOS');
    // A blank status after a value is a fact with status NULL.
    expect(inputs.listings.find((l) => l.listingId === d.l.s1a2)!.status).toBeNull();
    expect(s2a1.accountName).toBe(d.names.s2);

    // Latest master values: max as_of, then max id.
    const s1a1 = inputs.listings.find((l) => l.listingId === d.l.s1a1)!;
    expect(s1a1).toMatchObject({
      inventory: 12,
      status: null,
      description: 'Widget one',
      brandName: d.names.brandX,
      // Aligned with campaignTypes; names matched case-insensitively; a removed type's count is dropped.
      campaigns: { active: 3, counts: [2, null] },
    });
    expect(inputs.listings.find((l) => l.listingId === d.l.s1a2)).toMatchObject({ inventory: null, campaigns: null });

    // Buy Box: latest observation, owner = account name or competitor text.
    expect(inputs.buyBox).toEqual({
      [d.a1.asin]: { ownerName: d.names.s2, priceCents: 1899, sellers: 4, ourPriceCents: 1999 },
      [d.a2.asin]: { ownerName: 'Competitor Co', priceCents: null, sellers: 2, ourPriceCents: null },
    });

    // Totals restricted to in-scope pairs (s1 y1 is brand Y: dropped).
    expect(inputs.totals.current).toEqual([
      { accountId: d.s1, asin: d.a1.asin, spendCents: 1000, adSalesCents: 4000, clicks: 20, impressions: 2000, salesCents: 10000, units: 10 },
      { accountId: d.s1, asin: d.a2.asin, spendCents: 500, adSalesCents: 1000, clicks: 10, impressions: 1000, salesCents: 5000, units: 5 },
      { accountId: d.s2, asin: d.a1.asin, spendCents: null, adSalesCents: null, clicks: null, impressions: null, salesCents: 5000, units: 4 },
    ]);
    expect(inputs.totals.previous).toEqual([
      { accountId: d.s1, asin: d.a1.asin, spendCents: null, adSalesCents: null, clicks: null, impressions: null, salesCents: 8000, units: 8 },
    ]);

    // Coverage per in-scope store and period.
    expect(inputs.coverage.current).toEqual([
      {
        accountId: d.s1,
        accountName: d.names.s1,
        apr: 'done',
        br: 'done',
        files: [
          { type: 'apr', filename: 'apr.file', excludedAsins: ['B0EXCLUDE1'], wrongStore: false, warnings: [] },
          { type: 'br', filename: 'br.file', excludedAsins: [], wrongStore: false, warnings: [] },
        ],
      },
      {
        accountId: d.s2,
        accountName: d.names.s2,
        apr: 'no_ads',
        br: 'done',
        files: [
          {
            type: 'br',
            filename: 'br.file',
            excludedAsins: ['B0OTHERSTR'],
            wrongStore: true,
            warnings: ["Wrong store's file? 1 of 2 ASINs in this file aren't listed under this store."],
          },
        ],
      },
    ]);
    expect(inputs.coverage.previous.map((c) => [c.accountId, c.apr, c.br])).toEqual([
      [d.s1, 'missing', 'done'],
      [d.s2, 'missing', 'missing'],
    ]);
  });

  it('store scope: every ASIN listed in the store, across brands', async () => {
    const d = await seed();
    const inputs = await buildReportInputs(db, {
      type: 'v2_store',
      scope: { kind: 'store', id: d.s1, name: d.names.s1 },
      period: d.cur,
      compare: null,
    });
    expect(inputs.listings.map((l) => l.asin)).toEqual([d.a1.asin, d.a2.asin, d.y1.asin]);
    expect(inputs.buyBox[d.y1.asin]).toBeNull();
    expect(inputs.totals.current.map((r) => [r.accountId, r.asin])).toEqual([
      [d.s1, d.a1.asin],
      [d.s1, d.a2.asin],
      [d.s1, d.y1.asin],
    ]);
    expect(inputs.totals.previous).toEqual([]);
    expect(inputs.coverage.current.map((c) => c.accountId)).toEqual([d.s1]);
    expect(inputs.coverage.previous).toEqual([]);
  });

  it('a store with no listings still has its coverage row; a deleted period gives empty totals and all-missing', async () => {
    const d = await seed();
    const inputs = await buildReportInputs(db, {
      type: 'v2_store',
      scope: { kind: 'store', id: d.s3, name: 'C' },
      period: { id: null, start: d.cur.start, end: d.cur.end },
      compare: { id: null, start: d.prev.start, end: d.prev.end },
    });
    expect(inputs.listings).toEqual([]);
    expect(inputs.totals).toEqual({ current: [], previous: [] });
    expect(inputs.coverage.current).toEqual([{ accountId: d.s3, accountName: 'C', apr: 'missing', br: 'missing', files: [] }]);
    expect(inputs.coverage.previous).toEqual([{ accountId: d.s3, accountName: 'C', apr: 'missing', br: 'missing', files: [] }]);

    const brand = await buildReportInputs(db, {
      type: 'v1_brand',
      scope: { kind: 'brand', id: d.brandX, name: 'X' },
      period: { id: null, start: d.cur.start, end: d.cur.end },
      compare: null,
    });
    expect(brand.listings).toHaveLength(3);
    expect(brand.totals.current).toEqual([]);
    expect(brand.coverage.current.every((c) => c.apr === 'missing' && c.br === 'missing' && c.files.length === 0)).toBe(true);
  });

  it('end to end with computeReport: overall numbers from sums', async () => {
    const d = await seed();
    const inputs = await buildReportInputs(db, {
      type: 'v2_brand',
      scope: { kind: 'brand', id: d.brandX, name: d.names.brandX },
      period: d.cur,
      compare: d.prev,
    });
    const model = computeReport(JSON.parse(JSON.stringify(inputs)));
    // Sales: s1 a1 10000 + s1 a2 5000 + s2 a1 5000 = 20000. Spend: 1000 + 500 + 0 (s2 no ads) = 1500.
    expect(model.overall.totalRevenue.current).toBe(20000);
    expect(model.overall.adSpend.current).toBe(1500);
    expect(model.overall.tacos.current).toBeCloseTo(1500 / 20000, 10);
    expect(model.overall.acos.current).toBeCloseTo(1500 / 5000, 10);
    expect(model.overall.roas.current).toBeCloseTo(5000 / 1500, 10);
    // Previous: only s1 BR (8000), APR missing everywhere -> spend unknown.
    expect(model.overall.totalRevenue.previous).toBe(8000);
    expect(model.overall.adSpend.previous).toBeNull();
    expect(model.overall.totalRevenue.change).toBeCloseTo((20000 - 8000) / 8000, 10);
    const a1Row = model.asinTable.rows.find((r) => r.asin === d.a1.asin)!;
    expect(a1Row).toMatchObject({ inventory: 19, units: 14, totalRevenueCents: 15000, buyBoxOwner: d.names.s2, ourPriceCents: 1999 });
  });

  it("brand reports drop excluded ASINs that are another brand's catalog ASINs; unknown ones stay", async () => {
    const d = await seed();
    const y = 2600 + seq;
    const p = await insert('INSERT INTO periods (start_date, end_date) VALUES (?, ?)', `${y}-01-01`, `${y}-01-14`);
    await insert(
      "INSERT INTO imports (period_id, account_id, type, filename, warnings, excluded_asins) VALUES (?, ?, 'apr', 'x.csv', '[]', ?)",
      p,
      d.s2,
      JSON.stringify([d.y1.asin, 'B0UNKNOWN9', d.a4.asin]),
    );
    const period = { id: p, start: `${y}-01-01`, end: `${y}-01-14` };
    const excludedOf = async (scope: { kind: 'brand' | 'store'; id: number; name: string }) => {
      const inputs = await buildReportInputs(db, { type: scope.kind === 'brand' ? 'v2_brand' : 'v2_store', scope, period, compare: null });
      return inputs.coverage.current.find((c) => c.accountId === d.s2)!.files.flatMap((f) => f.excludedAsins);
    };
    // Brand X: y1 belongs to brand Y -> dropped. a4 is brand X's own (soft-deleted, so not a catalog ASIN anyway) -> kept.
    expect(await excludedOf({ kind: 'brand', id: d.brandX, name: 'X' })).toEqual(['B0UNKNOWN9', d.a4.asin]);
    // Store report: unchanged.
    expect(await excludedOf({ kind: 'store', id: d.s2, name: 'S2' })).toEqual([d.y1.asin, 'B0UNKNOWN9', d.a4.asin]);
  });
});
