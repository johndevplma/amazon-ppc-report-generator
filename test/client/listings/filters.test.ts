import type { ListingRow } from '@shared/api-types';
import { describe, expect, it } from 'vitest';
import {
  filterListings,
  NONE,
  optionsOf,
  statusValue,
  storeValue,
  vaValue,
  type ListingFilters,
} from '../../../src/client/features/listings/filters';

let id = 0;
function row(p: {
  store: string;
  storeId: number;
  brand: string;
  brandId: number;
  asin: string;
  description?: string;
  va?: string | null;
  status?: string | null;
}): ListingRow {
  id++;
  return {
    id,
    accountId: p.storeId,
    accountName: p.store,
    accountInactive: false,
    asinId: id,
    asin: p.asin,
    description: p.description ?? '',
    brandId: p.brandId,
    brandName: p.brand,
    status:
      p.status === undefined ? { value: 'Active', asOf: '2026-12-07' } : p.status === null ? null : { value: p.status, asOf: '2026-12-07' },
    ppcVa: p.va === null ? null : { name: p.va ?? 'Ana', asOf: '2026-12-07' },
    campaigns: null,
    inventory: null,
    notes: '',
    notesUpdatedAt: null,
    createdAt: '2026-12-07',
    deletedAt: null,
  };
}

const rows = [
  row({
    store: 'North Shop',
    storeId: 1,
    brand: 'Lumen Basics',
    brandId: 10,
    asin: 'B0AAAAAAA1',
    description: 'DM Collagen Cream',
    va: 'Ana',
    status: 'Active',
  }),
  row({
    store: 'North Shop',
    storeId: 1,
    brand: 'Granite Peak',
    brandId: 11,
    asin: 'B0AAAAAAA2',
    description: 'Work Gloves',
    va: 'N/A',
    status: 'On Hold',
  }),
  row({
    store: 'South Mart',
    storeId: 2,
    brand: 'Lumen Basics',
    brandId: 10,
    asin: 'B0AAAAAAA3',
    description: 'Retinol Pack',
    va: 'ben',
    status: 'OOS',
  }),
  row({
    store: 'East Goods',
    storeId: 3,
    brand: 'Granite Peak',
    brandId: 11,
    asin: 'B0AAAAAAA4',
    description: 'Driver Gloves',
    va: 'Ben',
    status: null,
  }),
];
const none: ListingFilters = {
  q: '',
  brands: [],
  stores: [],
  vas: [],
  statuses: [],
};
const asins = (f: Partial<ListingFilters>) => filterListings(rows, { ...none, ...f }).map((r) => r.asin.slice(-1));

describe('filterListings: search', () => {
  it('matches brand, store, PPC VA and status as well as ASIN and description (case-insensitive)', () => {
    expect(asins({ q: 'lumen' })).toEqual(['1', '3']);
    expect(asins({ q: 'north' })).toEqual(['1', '2']);
    expect(asins({ q: 'BEN' })).toEqual(['3', '4']);
    expect(asins({ q: 'on hold' })).toEqual(['2']);
    expect(asins({ q: 'aaaa4' })).toEqual(['4']);
    expect(asins({ q: 'gloves' })).toEqual(['2', '4']);
    expect(asins({ q: '  ' })).toEqual(['1', '2', '3', '4']);
  });
});

describe('filterListings: multi-value filters', () => {
  it('ORs values within a filter and ANDs across filters', () => {
    expect(asins({ stores: ['1', '3'] })).toEqual(['1', '2', '4']);
    expect(asins({ stores: ['1', '3'], brands: ['11'] })).toEqual(['2', '4']);
    expect(asins({ statuses: ['active', 'oos'] })).toEqual(['1', '3']);
    expect(asins({ statuses: [NONE] })).toEqual(['4']);
    expect(asins({ vas: ['ben'] })).toEqual(['3', '4']);
    expect(asins({ vas: ['ben'], q: 'retinol' })).toEqual(['3']);
  });
});

describe('optionsOf', () => {
  it('lists each value once with its count, sorted, the none option last; text values group case-insensitively', () => {
    expect(optionsOf(rows, vaValue, (r) => r.ppcVa?.name, 'No PPC VA')).toEqual([
      { value: 'ana', label: 'Ana', count: 1 },
      { value: 'ben', label: 'ben', count: 2 },
      { value: 'n/a', label: 'N/A', count: 1 },
    ]);
    expect(optionsOf(rows, statusValue, (r) => r.status?.value, 'No status').map((o) => [o.label, o.count])).toEqual([
      ['Active', 1],
      ['On Hold', 1],
      ['OOS', 1],
      ['No status', 1],
    ]);
    expect(optionsOf(rows, storeValue, (r) => r.accountName, 'No store').map((o) => o.label)).toEqual([
      'East Goods',
      'North Shop',
      'South Mart',
    ]);
  });
});
