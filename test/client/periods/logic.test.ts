import { describe, expect, it } from 'vitest';
import type { FileAnalysis } from '@shared/imports';
import type { ChecklistRow, ImportSummary } from '@shared/imports-api';
import {
  addDays,
  filterCounts,
  filterRows,
  importLabel,
  noAdsForItem,
  parseFilter,
  planReview,
  rangeDays,
  saveLabel,
  shortRange,
  toExisting,
  toSaveRequest,
} from '@/features/periods/logic';

function analysis(over: Partial<FileAnalysis> = {}): FileAnalysis {
  return {
    filename: 'file.xlsx',
    kind: 'apr',
    status: 'ok',
    warnings: [],
    coveredStart: '2026-11-14',
    coveredEnd: '2026-11-27',
    rowCount: 3,
    usedRowCount: 3,
    distinctAsins: 2,
    excludedAsins: [],
    wrongStoreSuspected: false,
    noAdsAsins: [],
    duplicateAsins: [],
    totals: [
      { asin: 'B0TEST0001', spendCents: 100, adSalesCents: 200, clicks: 3, impressions: 40 },
      { asin: 'B0TEST0002', spendCents: 0, adSalesCents: 0, clicks: 0, impressions: 5 },
    ],
    replaces: [],
    ...over,
  };
}

function summary(over: Partial<ImportSummary> = {}): ImportSummary {
  return {
    id: 1,
    type: 'apr',
    filename: 'a.xlsx',
    uploadedBy: null,
    uploadedAt: '2026-12-01T10:00:00Z',
    coveredStart: '2026-11-14',
    coveredEnd: '2026-11-20',
    rowCount: 1,
    usedRowCount: 1,
    warnings: [],
    excludedAsins: [],
    ...over,
  };
}

function row(over: Partial<ChecklistRow> = {}): ChecklistRow {
  return { accountId: 1, accountName: 'Acme', inactive: false, listedAsins: [], apr: [], br: null, noAds: null, status: 'missing', ...over };
}

describe('labels and dates', () => {
  it('formats compact ranges', () => {
    expect(shortRange('2026-11-14', '2026-11-27')).toBe('Nov 14 - 27');
    expect(shortRange('2026-10-31', '2026-11-13')).toBe('Oct 31 - Nov 13');
    expect(shortRange('2026-12-28', '2027-01-03')).toBe('Dec 28, 2026 - Jan 3, 2027');
    expect(shortRange('2026-11-14', '2026-11-14')).toBe('Nov 14');
    expect(shortRange('2026-11-14', '2026-11-27', true)).toBe('Nov 14 - 27, 2026');
    expect(shortRange(null, '2026-11-27')).toBe('-');
  });

  it('labels imports without filenames', () => {
    expect(importLabel(summary())).toBe('APR · Nov 14 - 20');
    expect(importLabel(summary({ type: 'br', coveredStart: null, coveredEnd: null }))).toBe('BR');
    expect(importLabel(summary({ type: 'no_ads' }))).toBe('No ads this period');
  });

  it('counts days and adds days', () => {
    expect(rangeDays('2026-11-14', '2026-11-27')).toBe(14);
    expect(addDays('2026-11-27', 1)).toBe('2026-11-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('checklist filters', () => {
  const rows = [
    row({ accountId: 1, accountName: 'Alpha', status: 'missing' }),
    row({ accountId: 2, accountName: 'Beta', status: 'partial' }),
    row({ accountId: 3, accountName: 'Gamma', status: 'done' }),
    row({ accountId: 4, accountName: 'Delta', status: 'warning', apr: [summary({ warnings: ['short'] })] }),
  ];

  it('counts each filter', () => {
    expect(filterCounts(rows)).toEqual({ all: 4, missing: 2, warnings: 1, done: 2 });
  });

  it('filters by status and name, keeping the linked row', () => {
    expect(filterRows(rows, 'done', '').map((r) => r.accountId)).toEqual([3, 4]);
    expect(filterRows(rows, 'all', 'ta').map((r) => r.accountId)).toEqual([2, 4]);
    expect(filterRows(rows, 'done', '', 1).map((r) => r.accountId)).toEqual([1, 3, 4]);
  });

  it('parses unknown filters as all', () => {
    expect(parseFilter('nope')).toBe('all');
    expect(parseFilter('warnings')).toBe('warnings');
  });

  it('maps a row to existing imports', () => {
    const r = row({ apr: [summary({ id: 5 })], br: summary({ id: 6, type: 'br' }), noAds: null });
    expect(toExisting(r).map((e) => [e.id, e.type])).toEqual([
      [5, 'apr'],
      [6, 'br'],
    ]);
  });
});

describe('review plan and payload', () => {
  it('blocks files over the per-file ASIN limit', () => {
    const totals = Array.from({ length: 501 }, (_, i) => ({ asin: `B0X${i}`, salesCents: 1, units: 1 }));
    const plan = planReview([analysis({ kind: 'br', totals, coveredStart: null, coveredEnd: null })], []);
    expect(plan.toImport).toHaveLength(0);
    expect(plan.items[0]!.skipReason).toMatch(/at most 500/);
  });

  it('sends only totals, with the user-confirmed replacements', () => {
    const plan = planReview(
      [analysis(), analysis({ filename: 'br.csv', kind: 'br', coveredStart: null, coveredEnd: null, totals: [{ asin: 'B0TEST0001', salesCents: 5, units: 1 }] })],
      [{ id: 9, type: 'apr', filename: 'old', coveredStart: '2026-11-20', coveredEnd: '2026-11-22' }],
    );
    expect(plan.replaces).toEqual([9]);
    expect(saveLabel(plan, plan.needsConfirmation)).toBe('Replace and save');
    const req = toSaveRequest(plan);
    expect(req.replaces).toEqual([9]);
    expect(req.files[0]).toEqual({
      type: 'apr',
      filename: 'file.xlsx',
      rowCount: 3,
      usedRowCount: 3,
      warnings: [],
      excludedAsins: [],
      coveredStart: '2026-11-14',
      coveredEnd: '2026-11-27',
      totals: [
        { asin: 'B0TEST0001', spendCents: 100, adSalesCents: 200, clicks: 3, impressions: 40 },
        { asin: 'B0TEST0002', spendCents: 0, adSalesCents: 0, clicks: 0, impressions: 5 },
      ],
    });
    expect(req.files[1]).toEqual({
      type: 'br',
      filename: 'br.csv',
      rowCount: 3,
      usedRowCount: 3,
      warnings: [],
      excludedAsins: [],
      totals: [{ asin: 'B0TEST0001', salesCents: 5, units: 1 }],
    });
  });

  it('clips over-long warnings to the server limit', () => {
    const plan = planReview([analysis({ status: 'warning', warnings: ['x'.repeat(5000)] })], []);
    expect(toSaveRequest(plan).files[0]!.warnings[0]).toHaveLength(1000);
  });

  it('labels the save button by file count', () => {
    expect(saveLabel(planReview([analysis()], []), false)).toBe('Save 1 file');
    expect(saveLabel(planReview([analysis({ status: 'blocked', blockReason: 'x' })], []), false)).toBe('Nothing to save');
  });

  it('shows no-ads ASINs only when no other APR in the drop covers them', () => {
    const a = analysis({ coveredStart: '2026-11-14', coveredEnd: '2026-11-20', noAdsAsins: ['B0TEST0003', 'B0TEST0004'] });
    const b = analysis({
      filename: 'b.xlsx',
      coveredStart: '2026-11-21',
      coveredEnd: '2026-11-27',
      totals: [{ asin: 'B0TEST0003', spendCents: 1, adSalesCents: 0, clicks: 0, impressions: 1 }],
    });
    const plan = planReview([a, b], []);
    expect(noAdsForItem(plan, 0)).toEqual(['B0TEST0004']);
  });
});
