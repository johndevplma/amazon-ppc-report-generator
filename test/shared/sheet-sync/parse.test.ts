/** parseSheet with synthetic grids (no client data). Rules: .progress/sheet-sync-design.md section 2. */
import { describe, expect, it } from 'vitest';
import {
  columnLetter,
  parseCount,
  parseDollars,
  parseSheet,
  toGrid,
  type ParseSheetResult,
  type SheetGrids,
  type SheetIssue,
} from '@shared/sheet-sync';

const TYPES = ['All Auto', 'Auto CL', 'BR'];
const MON_HEADER = [
  'Account',
  'ASIN',
  'Description',
  'Brand',
  'Status',
  'PPC VA',
  'BSR',
  'No. of active Campaigns',
  ...TYPES,
  'Total Inventory',
  'Notes',
];
const PRI_HEADER = ['ASIN', 'Brand', 'No. of Sellers', 'Current BB Owner', 'Buy Box Price', 'Our Price', 'Remarks'];

interface MonRow {
  account?: string;
  asin?: string;
  description?: string;
  brand?: string;
  status?: string;
  va?: string;
  active?: string;
  types?: string[];
  inventory?: string;
  notes?: string;
}

function monRow(r: MonRow = {}): string[] {
  return [
    r.account ?? 'Harbor Goods',
    r.asin ?? 'B0TEST0001',
    r.description ?? 'Steel Bowl',
    r.brand ?? 'Northwind',
    r.status ?? 'Active',
    r.va ?? 'Maria',
    '1,234',
    r.active ?? '3',
    ...(r.types ?? ['1', '2', '-']),
    r.inventory ?? '1,759',
    r.notes ?? '',
  ];
}

function priRow(asin: string, rest: Partial<{ sellers: string; owner: string; bb: string; ours: string }> = {}): string[] {
  return [asin, 'Northwind', rest.sellers ?? '2', rest.owner ?? 'Harbor Goods', rest.bb ?? '$18.99', rest.ours ?? '$19.99', ''];
}

function grids(mon: string[][], pri: string[][] = [], monHeader = MON_HEADER, priHeader = PRI_HEADER): SheetGrids {
  return { monitoring: [monHeader, ...mon], pricing: [priHeader, ...pri] };
}

function ok(res: ParseSheetResult) {
  if (!res.ok) throw new Error(`expected ok, got ${JSON.stringify(res.errors, null, 2)}`);
  return res;
}
function errs(res: ParseSheetResult): SheetIssue[] {
  if (res.ok) throw new Error('expected errors');
  return res.errors;
}

describe('value parsers', () => {
  it('parseCount', () => {
    expect(parseCount('0')).toBe(0);
    expect(parseCount(' 1,759 ')).toBe(1759);
    expect(parseCount('1,234,567')).toBe(1234567);
    expect(parseCount('')).toBeNull();
    expect(parseCount(' - ')).toBeNull();
    for (const bad of ['1.5', '-3', 'abc', '1,23', '12,3456', '1 000', '$5']) expect(parseCount(bad)).toBeUndefined();
  });

  it('parseDollars', () => {
    expect(parseDollars('$18.99')).toBe(1899);
    expect(parseDollars('18.99')).toBe(1899);
    expect(parseDollars('$1,234.50')).toBe(123450);
    expect(parseDollars('$0.00')).toBe(0);
    expect(parseDollars('$5')).toBe(500);
    expect(parseDollars('$5.5')).toBe(550);
    expect(parseDollars('-')).toBeNull();
    expect(parseDollars('')).toBeNull();
    for (const bad of ['Deleted', '-$1.00', '$1.999', '1,23.00', 'USD 5', '$']) expect(parseDollars(bad)).toBeUndefined();
  });

  it('parseDollars: Accounting-format zero ("$ -", any spacing) is 0 cents; counts accept only "-" as none', () => {
    for (const zero of ['$-', '$ -', '$ - ', ' $ -', '  $   -  ', '$\u00a0-']) expect(parseDollars(zero)).toBe(0);
    for (const bad of ['$--', '- $', '$ - 1', '$-0']) expect(parseDollars(bad)).toBeUndefined();
    expect(parseDollars(' - ')).toBeNull();
    for (const notCount of ['$-', '$ -', '$ - ']) expect(parseCount(notCount)).toBeUndefined();
    expect(parseCount('-')).toBeNull();
  });

  it('columnLetter and toGrid', () => {
    expect([0, 25, 26, 51, 52].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA']);
    expect(toGrid([[1, null, 'x', undefined], null])).toEqual([['1', '', 'x', ''], []]);
  });
});

describe('parseSheet: happy path', () => {
  it('reads listings, campaign types and pricing', () => {
    const res = ok(
      parseSheet(
        grids(
          [
            monRow({ notes: '  Line one\r\nLine two  ' }),
            monRow({ account: 'Blue  Fern', asin: 'b0test0002', status: '', types: ['0', '', '4'], inventory: '-' }),
          ],
          [priRow('B0TEST0001'), priRow('b0test0002', { sellers: '-', owner: '', bb: '-', ours: '$1,234.50' })],
        ),
      ),
    );
    const s = res.snapshot;
    expect(s.campaignTypes).toEqual(TYPES);
    expect(s.listings).toEqual([
      {
        row: 2,
        store: 'Harbor Goods',
        asin: 'B0TEST0001',
        description: 'Steel Bowl',
        brand: 'Northwind',
        status: 'Active',
        ppcVa: 'Maria',
        activeCampaigns: 3,
        campaignCounts: [1, 2, null],
        inventory: 1759,
        notes: 'Line one\nLine two',
      },
      expect.objectContaining({ row: 3, store: 'Blue Fern', asin: 'B0TEST0002', status: null, campaignCounts: [0, null, 4], inventory: null }),
    ]);
    expect(s.pricing).toEqual([
      { row: 2, asin: 'B0TEST0001', sellers: 2, buyBoxOwner: 'Harbor Goods', buyBoxPriceCents: 1899, ourPriceCents: 1999 },
      { row: 3, asin: 'B0TEST0002', sellers: null, buyBoxOwner: null, buyBoxPriceCents: null, ourPriceCents: 123450 },
    ]);
    expect(s.stats).toEqual({ monitoringRows: 2, skippedNoPpcVa: 0, pricingRows: 2 });
    expect(res.warnings).toEqual([]);
  });

  it('pricing in Accounting format: "$ -" is $0.00 (not blank)', () => {
    const s = ok(parseSheet(grids([monRow({})], [priRow('B0TEST0001', { bb: '$ - ', ours: '$-' })]))).snapshot;
    expect(s.pricing[0]).toMatchObject({ buyBoxPriceCents: 0, ourPriceCents: 0 });
  });

  it('finds columns by name in any order, ignoring case, extra spaces, newlines and unknown columns', () => {
    const header = ['Notes', 'as of Date', 'PPC  VA', 'account', 'asin', 'BRAND', 'Status', 'Description', '', 'No. of active\nCampaigns', 'SKW', 'PH', 'Total Inventory', 'Remarks'];
    const row = ['note', '12/1', 'Jun', 'Store A', 'B0TEST0009', 'Lumen', 'OOS', 'Lamp', 'x', '2', '1', '1', '5', ''];
    const s = ok(parseSheet({ monitoring: [header, row], pricing: [['Our Price', 'Buy Box Price', 'Current BB Owner', 'No. of Sellers', 'ASIN']] })).snapshot;
    expect(s.campaignTypes).toEqual(['SKW', 'PH']);
    expect(s.listings[0]).toMatchObject({ store: 'Store A', ppcVa: 'Jun', notes: 'note', campaignCounts: [1, 1], activeCampaigns: 2 });
  });

  it('stops at the TOTAL row and skips blank rows', () => {
    const s = ok(
      parseSheet(
        grids([monRow(), ['', '', '', '', '', '', '', '', '', '', '', '', ''], [], monRow({ asin: 'B0TEST0002' }), [' total ', '', '', '', '', '', '', '99'], monRow({ asin: 'BAD' })]),
      ),
    ).snapshot;
    expect(s.listings.map((l) => l.row)).toEqual([2, 5]);
    expect(s.stats.monitoringRows).toBe(2);
  });

  it('skips rows without a PPC VA silently and their pricing rows too', () => {
    const res = ok(
      parseSheet(
        grids(
          [monRow(), monRow({ asin: 'B0TEST0002', va: '  ', active: 'oops' })],
          [priRow('B0TEST0001'), priRow('B0TEST0002')],
        ),
      ),
    );
    expect(res.snapshot.listings.map((l) => l.asin)).toEqual(['B0TEST0001']);
    expect(res.snapshot.pricing.map((p) => p.asin)).toEqual(['B0TEST0001']);
    expect(res.snapshot.stats).toEqual({ monitoringRows: 2, skippedNoPpcVa: 1, pricingRows: 2 });
  });

  it('pads ragged rows', () => {
    const s = ok(parseSheet(grids([monRow().slice(0, 8)]))).snapshot;
    expect(s.listings[0]).toMatchObject({ campaignCounts: [null, null, null], inventory: null, notes: '' });
  });

  it('one spelling per store and brand, and the description text wins over a blank', () => {
    const s = ok(
      parseSheet(
        grids([
          monRow({ account: 'Harbor Goods', description: '' }),
          monRow({ account: 'HARBOR goods', asin: 'B0TEST0002', brand: 'NORTHWIND' }),
          monRow({ account: 'Blue Fern', brand: 'northwind' }),
        ]),
      ),
    ).snapshot;
    expect(s.listings.map((l) => [l.store, l.brand, l.description])).toEqual([
      ['Harbor Goods', 'Northwind', 'Steel Bowl'],
      ['Harbor Goods', 'Northwind', 'Steel Bowl'],
      ['Blue Fern', 'Northwind', 'Steel Bowl'],
    ]);
  });

  it('warns (does not fail) above 10 campaign types', () => {
    const types = Array.from({ length: 11 }, (_, i) => `T${i + 1}`);
    const header = ['Account', 'ASIN', 'Description', 'Brand', 'Status', 'PPC VA', 'No. of active Campaigns', ...types, 'Total Inventory', 'Notes'];
    const row = ['S', 'B0TEST0001', 'd', 'B', '', 'Kim', '0', ...types.map(() => '0'), '0', ''];
    const res = ok(parseSheet({ monitoring: [header, row], pricing: [PRI_HEADER] }));
    expect(res.snapshot.campaignTypes).toHaveLength(11);
    expect(res.warnings).toEqual(['11 campaign types: the PDF tables are designed for up to 10']);
  });
});

describe('parseSheet: header errors', () => {
  it('reports missing and duplicated required headers on both tabs', () => {
    const monHeader = MON_HEADER.filter((h) => h !== 'Notes' && h !== 'Status').concat('Brand');
    const priHeader = ['ASIN', 'No. of Sellers', 'Buy Box Price', 'Our Price'];
    const e = errs(parseSheet(grids([], [], monHeader, priHeader)));
    expect(e.map((x) => [x.tab, x.row, x.column])).toEqual([
      ['PL ASINs Monitoring', null, 'Brand'],
      ['PL ASINs Monitoring', null, 'Status'],
      ['PL ASINs Monitoring', null, 'Notes'],
      ['Pricing Position', null, 'Current BB Owner'],
    ]);
    expect(e[0]!.message).toContain('appears 2 times');
    expect(e[1]!.message).toBe('Required column "Status" is missing from row 1.');
  });

  it('an empty tab is an error', () => {
    const e = errs(parseSheet({ monitoring: [], pricing: [['', '']] }));
    expect(e.map((x) => x.tab)).toEqual(['PL ASINs Monitoring', 'Pricing Position']);
    expect(e[0]!.message).toContain('is empty');
  });

  it('Total Inventory must be right of No. of active Campaigns, with at least one type between', () => {
    const swapped = ['Account', 'ASIN', 'Description', 'Brand', 'Status', 'PPC VA', 'Total Inventory', 'X', 'No. of active Campaigns', 'Notes'];
    expect(errs(parseSheet(grids([], [], swapped)))[0]!.message).toContain('must be to the right');
    const none = ['Account', 'ASIN', 'Description', 'Brand', 'Status', 'PPC VA', 'No. of active Campaigns', 'Total Inventory', 'Notes'];
    expect(errs(parseSheet(grids([], [], none)))[0]!.message).toContain('No campaign-type columns');
  });

  it('blank and duplicate campaign-type headers are errors', () => {
    const header = ['Account', 'ASIN', 'Description', 'Brand', 'Status', 'PPC VA', 'No. of active Campaigns', 'BR', ' ', 'br ', 'Total Inventory', 'Notes'];
    const e = errs(parseSheet(grids([monRow()], [], header)));
    expect(e.map((x) => x.column)).toEqual(['Column I', 'br']);
    expect(e[1]!.message).toBe('Campaign type "br" appears twice (columns H and J).');
  });
});

describe('parseSheet: row errors (all reported)', () => {
  it('reports every bad cell of every row with row, column and value', () => {
    const e = errs(
      parseSheet(
        grids(
          [
            monRow({ account: '', asin: 'B0SHORT', brand: '' }),
            monRow({ asin: 'B0TEST0002', active: '1.5', types: ['x', '-1', ''], inventory: 'lots' }),
            monRow({ asin: 'B0TEST0003' }),
          ],
          [
            priRow('B0TEST0003', { sellers: 'two', bb: 'n/a', ours: 'Deleted' }),
            priRow('', { sellers: '1' }),
            priRow('B0NOTINPL1'),
          ],
        ),
      ),
    );
    expect(e.map((x) => [x.tab === 'PL ASINs Monitoring' ? 'PL' : 'PP', x.row, x.column, x.value])).toEqual([
      ['PL', 2, 'Account', ''],
      ['PL', 2, 'ASIN', 'B0SHORT'],
      ['PL', 2, 'Brand', ''],
      ['PL', 3, 'No. of active Campaigns', '1.5'],
      ['PL', 3, 'All Auto', 'x'],
      ['PL', 3, 'Auto CL', '-1'],
      ['PL', 3, 'Total Inventory', 'lots'],
      ['PP', 2, 'No. of Sellers', 'two'],
      ['PP', 2, 'Buy Box Price', 'n/a'],
      ['PP', 2, 'Our Price', 'Deleted'],
      ['PP', 3, 'ASIN', ''],
      ['PP', 4, 'ASIN', 'B0NOTINPL1'],
    ]);
    expect(e.find((x) => x.column === 'Our Price')!.message).toBe(
      'Our Price must be a dollar amount like $18.99, or blank / "-".',
    );
    expect(e.at(-1)!.message).toBe('B0NOTINPL1 is not in PL ASINs Monitoring.');
  });

  it('duplicate store + ASIN (case-insensitive store) names the first row', () => {
    const e = errs(parseSheet(grids([monRow(), monRow({ asin: 'B0TEST0002' }), monRow({ account: 'harbor  goods' })])));
    expect(e).toEqual([
      {
        tab: 'PL ASINs Monitoring',
        row: 4,
        column: 'ASIN',
        value: 'B0TEST0001',
        message: 'B0TEST0001 is listed twice for the store "harbor goods" (first on row 2).',
      },
    ]);
  });

  it('the same ASIN with another brand or another description is an error naming both rows', () => {
    const e = errs(
      parseSheet(
        grids([
          monRow(),
          monRow({ account: 'Blue Fern', brand: 'Lumen' }),
          monRow({ account: 'Atlas', description: 'Other text' }),
          monRow({ account: 'Kestrel', description: '' }),
        ]),
      ),
    );
    expect(e.map((x) => [x.row, x.column])).toEqual([
      [3, 'Brand'],
      [4, 'Description'],
    ]);
    expect(e[0]!.message).toContain('on row 2');
    expect(e[1]!.message).toContain('than on row 2');
  });

  it('duplicate pricing ASIN is an error', () => {
    const e = errs(parseSheet(grids([monRow()], [priRow('B0TEST0001'), priRow('b0test0001')])));
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ tab: 'Pricing Position', row: 3, message: 'B0TEST0001 is on the Pricing Position tab twice (first on row 2).' });
  });

  it('keeps the warnings when there are errors', () => {
    const types = Array.from({ length: 12 }, (_, i) => `T${i}`);
    const header = ['Account', 'ASIN', 'Description', 'Brand', 'Status', 'PPC VA', 'No. of active Campaigns', ...types, 'Total Inventory', 'Notes'];
    const res = parseSheet({ monitoring: [header, ['S', 'bad', '', 'B', '', 'Kim']], pricing: [PRI_HEADER] });
    expect(res.ok).toBe(false);
    expect(res.warnings).toHaveLength(1);
  });
});

describe('listingRemovalNeedsConfirmation', () => {
  it('asks at 10 or more removals, or at 10% or more of the current campaign listings', async () => {
    const { listingRemovalNeedsConfirmation: needs } = await import('../../../src/shared/sheet-sync');
    expect(needs(0, 0)).toBe(false);
    expect(needs(0, 150)).toBe(false);
    expect(needs(1, 150)).toBe(false);
    expect(needs(9, 150)).toBe(false);
    expect(needs(10, 150)).toBe(true);
    expect(needs(2, 20)).toBe(true);
    expect(needs(1, 20)).toBe(false);
    expect(needs(1, 3)).toBe(true);
  });
});
