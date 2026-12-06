/**
 * Seed the LOCAL D1 database with small synthetic data for development.
 *
 *   npm run db:seed:local            # ~30 campaign listings
 *   npm run db:seed:local -- --large # ~170 campaign listings (table stress test)
 *   npm run db:seed:local -- --persist-to <dir>  # a scratch local database (after migrating it with the same flag)
 *
 * Wipes all app tables first. Refuses to touch staging/production: it only ever runs with --local.
 * All names, ASINs and numbers are invented; no client data.
 *
 * Master data goes through the same code as a real sheet sync: synthetic grids of the two tabs ("PL ASINs Monitoring",
 * "Pricing Position") -> `parseSheet` (src/shared/sheet-sync) -> `planSync` + `syncStatements`
 * (src/worker/lib/sheet-sync-plan.ts) against an empty database. The statements are rendered to SQL for
 * `wrangler d1 execute --local --file`, so local data looks exactly like one applied sync (7 campaign types).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MONITORING_TAB, PRICING_TAB, parseSheet, type SheetGrids } from '../src/shared/sheet-sync';
import { emptySyncState, INLINE_CHUNKS, planSync, syncStatements, type StatementMaker } from '../src/worker/lib/sheet-sync-plan';

const large = process.argv.includes('--large');
/** Optional `--persist-to <dir>`: seed a scratch local database instead of the default `.wrangler/state`. */
const persistAt = process.argv.indexOf('--persist-to');
const persistArgs = persistAt > 0 && process.argv[persistAt + 1] ? ['--persist-to', process.argv[persistAt + 1]!] : [];

/** SQL literal of a bound value. */
const lit = (v: unknown): string => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
};
const q = lit;

/** Records prepared statements and renders them with their parameters inlined (`?` and `?N` placeholders). */
const recorder: StatementMaker<string> = {
  prepare(query: string) {
    return {
      bind(...values: unknown[]) {
        let next = 0;
        return query.replace(/\?(\d+)?/g, (_m, n: string | undefined) => lit(values[n ? Number(n) - 1 : next++])).trim();
      },
    };
  },
};

// ---------------------------------------------------------------- synthetic sheet

const users = [
  ['sysad@example.com', 'Sam Sysad', 'sysad'],
  ['admin@example.com', 'Alex Admin', 'admin'],
  ['maria.va@example.com', 'Maria Santos', 'user'],
  ['jun.va@example.com', 'Jun Reyes', 'user'],
  ['kim.va@example.com', 'Kim Dela Cruz', 'user'],
  ['former@example.com', 'Former Staffer', 'user'],
] as const;

const brands = ['Northwind Pets', 'Lumen Home', 'Brightleaf Tea', 'Copperline Tools', 'Ocean Mist Beauty'];
const stores = [
  'Harbor Goods Co',
  'Blue Fern Trading',
  'Atlas Wholesale',
  'Kestrel Supply',
  'Maple & Pine Retail',
  'The Very Long Store Name Wholesale Distribution LLC',
  'Quartz Lane',
  'Summit Direct',
];
const campaignTypes = ['All Auto', 'Auto CL', 'Catch All Auto', 'BR', 'PH', 'PAT', 'SKW'];
const statuses = ['Active', 'Active', 'Active', 'Ongoing Offer', 'OOS', 'Paid by Client', 'Approved by Client', 'On Hold', 'No inventory sent', ''];
const vas = ['Maria', 'Jun', 'Kim', 'N/A'];
const products = [
  'Stainless Steel Pet Bowl, Non-Slip, 32 oz',
  'Linen Throw Pillow Cover 18x18, Oatmeal',
  'Organic Chamomile Loose Leaf Tea, 4 oz Resealable Pouch',
  'Ratcheting Screwdriver Set with 24 Bits and Magnetic Holder',
  'Hydrating Rose Facial Mist with Aloe and Hyaluronic Acid, 4 fl oz - Travel Size Bundle Pack of 2',
  'Cat Scratching Post, 26 inch, Sisal',
  'Ceramic Table Lamp with Linen Shade',
  'Earl Grey Black Tea Bags, 100 Count',
  'Cordless Drill Driver 20V',
  'Vitamin C Brightening Serum',
];

let rng = 42;
const rand = () => (rng = (rng * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const thousands = (n: number) => n.toLocaleString('en-US');
const dollars = (cents: number) => `$${thousands(Math.floor(cents / 100))}.${String(cents % 100).padStart(2, '0')}`;

const storeCount = large ? stores.length + 30 : stores.length;
const storeName = (i: number) => stores[i] ?? `Synthetic Store ${String(i + 1).padStart(2, '0')}`;
const asinCount = large ? 90 : 14;
const asinOf = (i: number) => `B0TEST${String(i + 1).padStart(4, '0')}`;
const target = large ? 170 : 30;

const monitoring: string[][] = [
  ['Account', 'ASIN', 'Description', 'Brand', 'Status', 'PPC VA', 'BSR', 'No. of active Campaigns', ...campaignTypes, 'Total Inventory', 'as of Date', 'Notes'],
];
const pairs = new Set<string>();
let rows = 0;
while (rows < target) {
  const store = int(0, storeCount - 1);
  const asin = rows < asinCount ? rows : int(0, asinCount - 1);
  const key = `${store}:${asin}`;
  if (pairs.has(key)) continue;
  pairs.add(key);
  rows++;
  const empty = rows % 11 === 0; // a few rows with no values yet ("-" / blank)
  const counts = campaignTypes.map(() => int(0, 3));
  const notes =
    rows % 8 === 0 ? 'Re-order evaluation pending.\nClient approved new price on 11/30.' : rows % 4 === 0 ? 'Check Buy Box daily.' : '';
  monitoring.push([
    storeName(store),
    asinOf(asin),
    products[asin % products.length]!,
    brands[asin % brands.length]!,
    empty ? '' : statuses[rows % statuses.length]!,
    vas[rows % vas.length]!,
    thousands(int(100, 90000)),
    empty ? '-' : String(counts.reduce((a, b) => a + b, 0)),
    ...counts.map((c) => (empty ? '-' : String(c))),
    empty ? '-' : thousands(int(0, 2400)),
    '12/02/2026',
    notes,
  ]);
}
// Rows without a PPC VA are skipped by the sync.
for (let i = 0; i < 3; i++) {
  monitoring.push([storeName(i), `B0SKIP${String(i + 1).padStart(4, '0')}`, 'Not managed yet', brands[0]!, 'On Hold', '', '', '', ...campaignTypes.map(() => ''), '', '', '']);
}
monitoring.push(['TOTAL', '', '', '', '', '', '', '999', ...campaignTypes.map(() => '99'), '99,999', '', '']);

const pricing: string[][] = [['ASIN', 'Brand', 'No. of Sellers', 'Current BB Owner', 'Buy Box Price', 'Our Price', 'Remarks']];
for (let i = 0; i < asinCount; i++) {
  if (i % 5 === 4) continue; // no pricing row yet
  const owner = i % 3 === 0 ? `Competitor Seller ${i}` : i % 7 === 0 ? '' : storeName(int(0, storeCount - 1));
  const bb = int(899, 4999);
  pricing.push([asinOf(i), brands[i % brands.length]!, String(int(1, 9)), owner, i % 7 === 0 ? '-' : dollars(bb), dollars(bb + int(-200, 300)), i % 7 === 0 ? 'No BB - OOS' : '']);
}

const grids: SheetGrids = { monitoring, pricing };
const parsed = parseSheet(grids);
if (!parsed.ok) {
  console.error(`Synthetic sheet did not parse:\n${parsed.errors.map((e) => `${e.tab} row ${e.row}: ${e.message}`).join('\n')}`);
  process.exit(1);
}
const plan = planSync(emptySyncState(), parsed.snapshot);

// ---------------------------------------------------------------- SQL

const sql: string[] = [];
for (const t of [
  'audit_log', 'sessions', 'reports', 'import_totals', 'imports', 'periods', 'listing_note_log', 'listing_ppc_va',
  'listing_va', 'listing_status', 'listing_price', 'listing_campaigns', 'listing_campaign_counts', 'listing_inventory',
  'asin_buybox', 'listings', 'asins', 'brands', 'accounts', 'campaign_types', 'sheet_syncs', 'users',
]) sql.push(`DELETE FROM ${t};`);
sql.push(`DELETE FROM sqlite_sequence;`);

users.forEach(([email, name, role], i) =>
  sql.push(`INSERT INTO users (id, email, name, role, active) VALUES (${i + 1}, ${q(email)}, ${q(name)}, ${q(role)}, ${email.startsWith('former') ? 0 : 1});`),
);

const at = new Date().toISOString();
for (const s of syncStatements(recorder, plan, {
  userId: 1,
  at,
  source: 'upload',
  filename: 'Synthetic Campaign Tracker.xlsx',
  stats: parsed.snapshot.stats,
  lastSyncId: null,
  // The JSON is inlined into the SQL text, which D1 caps at 100 KB per statement.
  chunks: INLINE_CHUNKS,
})) {
  sql.push(`${s};`);
}
sql.push(`INSERT INTO periods (id, start_date, end_date, created_by) VALUES (1, '2026-11-14', '2026-11-27', 1), (2, '2026-10-31', '2026-11-13', 1);`);

const dir = mkdtempSync(join(tmpdir(), 'ppc-seed-'));
const file = join(dir, 'seed.sql');
writeFileSync(file, sql.join('\n'));
const c = plan.counts;
console.log(
  `Seeding local D1 through the sheet sync ("${MONITORING_TAB}" + "${PRICING_TAB}"): ${users.length} users, ` +
    `${c.storesCreated} stores, ${c.brandsCreated} brands, ${c.asinsCreated} ASINs, ${c.listingsCreated} campaign listings, ` +
    `${campaignTypes.length} campaign types, ${c.pricingChanged} pricing rows (${parsed.snapshot.stats.skippedNoPpcVa} rows without PPC VA skipped)…`,
);
execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', ...persistArgs, '--file', file], { stdio: 'inherit' });
console.log('Done. Sign in locally with the dev sign-in (DEV_LOGIN=1 in .dev.vars).');
