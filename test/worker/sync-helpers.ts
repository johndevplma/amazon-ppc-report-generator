/** Synthetic sheet grids for sheet-sync tests (no client data), parsed with the same shared parser as the browser. */
import { expect } from 'vitest';
import { parseSheet, type SheetSnapshot } from '../../src/shared/sheet-sync';
import type { ApiResult } from './helpers';

export interface Row {
  store: string;
  asin: string;
  description?: string;
  brand?: string;
  status?: string;
  va?: string;
  active?: string;
  counts?: string[];
  inventory?: string;
  notes?: string;
}

export interface Price {
  asin: string;
  sellers?: string;
  owner?: string;
  bb?: string;
  ours?: string;
}

export const DEFAULT_TYPES = ['All Auto', 'BR', 'SKW'];

export function snapshotOf(rows: Row[], prices: Price[] = [], types: string[] = DEFAULT_TYPES): SheetSnapshot {
  const header = ['Account', 'ASIN', 'Description', 'Brand', 'Status', 'PPC VA', 'No. of active Campaigns', ...types, 'Total Inventory', 'Notes'];
  const monitoring = [
    header,
    ...rows.map((r) => [
      r.store,
      r.asin,
      r.description ?? `Desc ${r.asin}`,
      r.brand ?? 'Brand One',
      r.status ?? 'Active',
      r.va ?? 'Maria',
      r.active ?? '2',
      ...(r.counts ?? types.map(() => '1')),
      r.inventory ?? '10',
      r.notes ?? '',
    ]),
    ['TOTAL'],
  ];
  const pricing = [
    ['ASIN', 'No. of Sellers', 'Current BB Owner', 'Buy Box Price', 'Our Price'],
    ...prices.map((p) => [p.asin, p.sellers ?? '1', p.owner ?? '', p.bb ?? '$10.00', p.ours ?? '$11.00']),
  ];
  const res = parseSheet({ monitoring, pricing });
  if (!res.ok) throw new Error(JSON.stringify(res.errors));
  return res.snapshot;
}

type Api = {
  post: <T = any>(p: string, d?: unknown) => Promise<ApiResult<T>>;
};

/** Preview + apply (confirmed). Returns the preview and the apply result. */
export async function sync(api: Api, snapshot: SheetSnapshot, opts: { source?: 'google' | 'upload'; filename?: string } = {}) {
  const req = { snapshot, source: opts.source ?? 'upload', filename: opts.filename ?? 'sheet.xlsx' };
  const preview = await api.post('/api/sheet-sync/preview', req);
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  const apply = await api.post('/api/sheet-sync/apply', { ...req, token: preview.body.token, confirmed: true });
  expect(apply.status, JSON.stringify(apply.body)).toBe(200);
  return { preview: preview.body, apply: apply.body };
}
