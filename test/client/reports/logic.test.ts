import { describe, expect, it } from 'vitest';
import type { PeriodListItem } from '@shared/imports-api';
import { computeReport, emptyContent, type ReportInputs, type ReportListing } from '@shared/reports';
import {
  V1_TEXT_SECTIONS,
  checklistHref,
  coverageRows,
  masterDataSource,
  patchV1Asin,
  previousPeriod,
  sectionsToWarn,
  v1AsinStatus,
} from '@/features/reports/logic';

const period = (id: number, startDate: string, endDate: string): PeriodListItem => ({
  id,
  startDate,
  endDate,
  createdAt: '2026-12-01T00:00:00Z',
  storesDone: 0,
  storesTotal: 0,
  importCount: 0,
});

describe('previousPeriod', () => {
  const list = [period(3, '2026-11-28', '2026-12-11'), period(2, '2026-11-14', '2026-11-27'), period(1, '2026-10-31', '2026-11-13')];
  it('picks the latest period that ends before the chosen one starts', () => {
    expect(previousPeriod(list, list[0])?.id).toBe(2);
    expect(previousPeriod(list, list[1])?.id).toBe(1);
  });
  it('is null for the oldest period or none chosen', () => {
    expect(previousPeriod(list, list[2])).toBeNull();
    expect(previousPeriod(list, undefined)).toBeNull();
  });
  it('skips overlapping periods', () => {
    const overlap = [...list, period(4, '2026-11-20', '2026-11-30')];
    expect(previousPeriod(overlap, list[0])?.id).toBe(2);
  });
});

const listing = (accountId: number, accountName: string, asin: string): ReportListing => ({
  listingId: accountId * 100 + asin.length,
  accountId,
  accountName,
  asin,
  description: 'Synthetic',
  brandName: 'Brand',
  status: 'Active',
  inventory: 1,
  campaigns: null,
});

function inputs(over: Partial<ReportInputs> = {}): ReportInputs {
  return {
    version: 2,
    type: 'v2_brand',
    scope: { kind: 'brand', id: 1, name: 'Brand' },
    period: { id: 2, start: '2026-11-14', end: '2026-11-27' },
    compare: null,
    generatedAt: '2026-12-06T00:00:00Z',
    campaignTypes: ['All Auto', 'BR'],
    listings: [listing(1, 'Zeta Store', 'B0TEST0001'), listing(2, 'Alpha Store', 'B0TEST0002'), listing(3, 'Mid Store', 'B0TEST0003')],
    buyBox: {},
    totals: { current: [], previous: [] },
    coverage: {
      current: [
        { accountId: 1, accountName: 'Zeta Store', apr: 'done', br: 'done', files: [] },
        {
          accountId: 2,
          accountName: 'Alpha Store',
          apr: 'no_ads',
          br: 'done',
          files: [{ type: 'br', filename: 'br.csv', excludedAsins: ['B0OTHER001'], wrongStore: false, warnings: [] }],
        },
      ],
      previous: [],
    },
    ...over,
  };
}

describe('coverageRows', () => {
  it('adds in-scope accounts missing from coverage as all-missing, incomplete first', () => {
    const rows = coverageRows(inputs(), 'current');
    expect(rows.map((r) => [r.accountName, r.apr, r.br, r.complete, r.flagged])).toEqual([
      ['Mid Store', 'missing', 'missing', false, false],
      ['Alpha Store', 'no_ads', 'done', true, true],
      ['Zeta Store', 'done', 'done', true, false],
    ]);
  });
  it('treats every store as missing for a comparison period with no coverage', () => {
    const rows = coverageRows(inputs({ compare: { id: 1, start: '2026-10-31', end: '2026-11-13' } }), 'previous');
    expect(rows.every((r) => !r.complete && r.apr === 'missing')).toBe(true);
    expect(rows).toHaveLength(3);
  });
});

describe('sectionsToWarn', () => {
  it('never lists the comparison note', () => {
    const i = inputs();
    const model = computeReport(i);
    const content = emptyContent('v2_brand', null);
    const all = sectionsToWarn('v2_brand', content, model);
    expect(all).not.toContain('Comparison note');
    expect(all).toContain('Overall summary');
    expect(all).toContain('Immediate Focus Moving Forward');
  });
});

it('checklistHref links to the period checklist for one store', () => {
  expect(checklistHref(2, 7)).toBe('/periods/2?account=7');
});

describe('v1 per-ASIN helpers', () => {
  const text = [{ type: 'p' as const, runs: [{ text: 'x' }] }];

  it('counts a missing entry as 8 empty sections', () => {
    expect(v1AsinStatus(undefined)).toEqual({ filled: 0, empty: 8, hidden: 0 });
  });

  it('does not count hidden sections as empty', () => {
    const c = patchV1Asin(emptyContent('v1_brand', null), 'B0TEST0001', {
      summary: text,
      sales: text,
      hidden: { performanceOverview: true, accountTable: true },
    });
    // Summary filled; the 4 overview groups are hidden (sales text is kept but not counted); 3 sections empty.
    expect(v1AsinStatus(c.asins.B0TEST0001)).toEqual({ filled: 1, empty: 3, hidden: 2 });
    expect(c.asins.B0TEST0001!.sales).toEqual(text);
  });

  it('creates the entry on first edit and merges hidden flags', () => {
    const base = emptyContent('v1_brand', null);
    const a = patchV1Asin(base, 'B0TEST0001', { hidden: { metrics: true } });
    expect(base.asins).toEqual({});
    expect(a.asins.B0TEST0001!.hidden).toMatchObject({ metrics: true, keyTakeaways: false });
    const b = patchV1Asin(a, 'B0TEST0001', { hidden: { keyTakeaways: true } });
    expect(b.asins.B0TEST0001!.hidden).toMatchObject({ metrics: true, keyTakeaways: true });
  });

  it('keeps hidden sections out of the PDF empty-section warning', () => {
    const i = inputs({ type: 'v1_brand', listings: [listing(1, 'Zeta Store', 'B0TEST0001')] });
    const model = computeReport(i);
    const c = patchV1Asin(emptyContent('v1_brand', null), 'B0TEST0001', {
      hidden: { performanceOverview: true, keyTakeaways: true, overallAssessment: true, immediateFocus: true },
    });
    expect(sectionsToWarn('v1_brand', c, model)).toEqual(['Overall summary', 'B0TEST0001: Summary']);
  });

  it('lists sections in document order', () => {
    expect(V1_TEXT_SECTIONS.map((s) => s.title)).toEqual([
      'Summary',
      'Sales Performance',
      'Advertising Performance',
      'Advertising Efficiency',
      'Traffic Performance',
      'Key Takeaways',
      'Overall Assessment',
      'Immediate Focus Moving Forward',
    ]);
  });
});

describe('masterDataSource', () => {
  const created = '2026-12-01T10:00:00.000Z';
  const latest = '2026-12-07T08:00:00.000Z';
  it('finalized: the sync recorded with the report, or pre-sync when there is none', () => {
    expect(masterDataSource(true, created, latest)).toEqual({ kind: 'sync', at: created, latest: false });
    expect(masterDataSource(true, null, latest)).toEqual({ kind: 'pre_sync' });
  });
  it('draft: the latest sync, never the pre-sync note', () => {
    expect(masterDataSource(false, created, latest)).toEqual({ kind: 'sync', at: latest, latest: true });
    // Created before stage 6, synced since: reads synced data.
    expect(masterDataSource(false, null, latest)).toEqual({ kind: 'sync', at: latest, latest: true });
    // Status still loading: the sync recorded at creation.
    expect(masterDataSource(false, created, null)).toEqual({ kind: 'sync', at: created, latest: true });
    expect(masterDataSource(false, null, null)).toEqual({ kind: 'never' });
  });
});
