import { describe, expect, it } from 'vitest';
import {
  analyzeFile,
  findReplacements,
  noAdsMarkerReplaces,
  planBatch,
  type ExistingImport,
  type FileAnalysis,
} from '@shared/imports';
import { aprXlsx, ctx, fixture, textBuffer, type AprRowInput } from './helpers';

const row = (date: string, asin = 'B0TEST0001', spend = 1, totalSales = 2): AprRowInput => ({
  date, asin, impressions: 10, clicks: 1, spend, totalSales,
});
const fullApr = (asins = ['B0TEST0001', 'B0TEST0002']) =>
  aprXlsx([row('2026-11-14', asins[0]), ...asins.map((a) => row('2026-11-20', a)), row('2026-11-27', asins[0])]);
const apr = (rows: AprRowInput[], filename = 'apr.xlsx') => ({ data: aprXlsx(rows), filename });
const br = (name: string) => ({ data: fixture(name), filename: name });

describe('analyzeFile: type detection', () => {
  it('blocks an unknown file and names the missing columns', () => {
    const a = analyzeFile(br('unknown.csv'), ctx());
    expect(a.status).toBe('blocked');
    expect(a.kind).toBeNull();
    expect(a.blockReason).toMatch(/^Not an APR or BR export: missing Advertised ASIN, Spend, 7 Day Total Sales, \(Child\) ASIN/);
  });

  it('blocks unreadable bytes without throwing', () => {
    const a = analyzeFile({ data: new Uint8Array([0x50, 0x4b, 1, 2, 3]).buffer, filename: 'x.xlsx' }, ctx());
    expect(a.status).toBe('blocked');
  });

  it('ignores the filename (BR content named like an APR)', () => {
    const a = analyzeFile({ data: fixture('br_min.csv'), filename: 'APR_2026-11-14_to_2026-11-27_Store.xlsx' }, ctx());
    expect(a.kind).toBe('br');
  });
});

describe('analyzeFile: APR dates', () => {
  it('accepts a file covering exactly the period', () => {
    const a = analyzeFile({ data: fullApr(), filename: 'a.xlsx' }, ctx());
    expect(a.status).toBe('ok');
    expect([a.coveredStart, a.coveredEnd]).toEqual(['2026-11-14', '2026-11-27']);
    expect(a.warnings).toEqual([]);
  });

  it('blocks a file with any row outside the period and names covered dates and period', () => {
    const a = analyzeFile(apr([row('2026-11-01'), row('2026-11-20')]), ctx({ periodStart: '2026-11-01', periodEnd: '2026-11-15' }));
    expect(a.status).toBe('blocked');
    expect(a.blockReason).toBe(
      'This file covers Nov 1, 2026 - Nov 20, 2026, but the period is Nov 1, 2026 - Nov 15, 2026. Download the APR again for Nov 1, 2026 - Nov 15, 2026.',
    );
    expect(a.totals).toEqual(expect.any(Array));
    expect(a.replaces).toEqual([]);
  });

  it('blocks a row before the period start', () => {
    const a = analyzeFile(apr([row('2026-11-13'), row('2026-11-20')]), ctx());
    expect(a.status).toBe('blocked');
    expect(a.blockReason).toContain('This file covers Nov 13, 2026 - Nov 20, 2026');
  });

  it('warns (does not block) when the file covers less than the period', () => {
    const a = analyzeFile(apr([row('2026-11-16'), row('2026-11-20')]), ctx());
    expect(a.status).toBe('warning');
    expect(a.warnings[0]).toContain('This file covers Nov 16, 2026 - Nov 20, 2026, which is shorter than the period Nov 14, 2026 - Nov 27, 2026');
    expect(a.totals).toHaveLength(1);
  });

  it('falls back to Start Date / End Date columns', () => {
    const csv = 'Start Date,End Date,Advertised ASIN,Spend,7 Day Total Sales,Clicks,Impressions\n' +
      '"Nov 14, 2026","Nov 27, 2026",B0TEST0001,$1.00,$2.00,1,10';
    const ok = analyzeFile({ data: textBuffer(csv), filename: 'a.csv' }, ctx());
    expect(ok.status).toBe('ok');
    expect([ok.coveredStart, ok.coveredEnd]).toEqual(['2026-11-14', '2026-11-27']);
    const out = analyzeFile({ data: textBuffer(csv), filename: 'a.csv' }, ctx({ periodEnd: '2026-11-20' }));
    expect(out.status).toBe('blocked');
  });

  it('blocks an APR without any date information', () => {
    const csv = 'Advertised ASIN,Spend,7 Day Total Sales,Clicks,Impressions\nB0TEST0001,$1.00,$2.00,1,10';
    const a = analyzeFile({ data: textBuffer(csv), filename: 'a.csv' }, ctx());
    expect(a.status).toBe('blocked');
    expect(a.blockReason).toContain('This APR has no dates');
  });

  it('blocks an APR with unreadable dates', () => {
    const csv = 'Date,Advertised ASIN,Spend,7 Day Total Sales\n2026-11-14,B0TEST0001,1,2\nsoon,B0TEST0001,1,2';
    const a = analyzeFile({ data: textBuffer(csv), filename: 'a.csv' }, ctx());
    expect(a.status).toBe('blocked');
    expect(a.blockReason).toContain("1 row in this APR has a date that can't be read");
  });
});

describe('analyzeFile: listed ASINs', () => {
  it('excludes unlisted ASINs with a warning; totals only listed ASINs, sorted', () => {
    const a = analyzeFile(
      apr([row('2026-11-14', 'B0TEST0002'), row('2026-11-27', 'B0TEST0001'), row('2026-11-20', 'B0OTHER001')]),
      ctx(),
    );
    expect(a.status).toBe('warning');
    expect(a.excludedAsins).toEqual(['B0OTHER001']);
    expect(a.warnings).toContain("1 ASIN in this file isn't listed under this store and was left out: B0OTHER001.");
    expect(a.wrongStoreSuspected).toBe(false);
    expect(a.totals.map((t) => t.asin)).toEqual(['B0TEST0001', 'B0TEST0002']);
    expect(a.rowCount).toBe(3);
    expect(a.usedRowCount).toBe(2);
    expect(a.distinctAsins).toBe(3);
  });

  it('suspects the wrong store when more than half the ASINs are unlisted', () => {
    const a = analyzeFile(
      apr([row('2026-11-14', 'B0TEST0001'), row('2026-11-20', 'B0OTHER001'), row('2026-11-27', 'B0OTHER002')]),
      ctx(),
    );
    expect(a.wrongStoreSuspected).toBe(true);
    expect(a.warnings).toContain("Wrong store's file? 2 of 3 ASINs in this file aren't listed under this store.");
  });

  it('does not suspect the wrong store at exactly half', () => {
    const a = analyzeFile(apr([row('2026-11-14', 'B0TEST0001'), row('2026-11-27', 'B0OTHER001')]), ctx());
    expect(a.wrongStoreSuspected).toBe(false);
    expect(a.warnings.some((w) => w.startsWith("Wrong store's file?"))).toBe(false);
  });

  it('blocks when no ASIN is listed under the store', () => {
    const a = analyzeFile(br('br_min.csv'), ctx({ listedAsins: ['B0ZZZZ0001'] }));
    expect(a.status).toBe('blocked');
    expect(a.wrongStoreSuspected).toBe(true);
    expect(a.blockReason).toContain("Wrong store's file?");
  });

  it('reports listed ASINs absent from the APR as no-ads ASINs', () => {
    const a = analyzeFile({ data: fullApr(['B0TEST0001']), filename: 'a.xlsx' }, ctx());
    expect(a.noAdsAsins).toEqual(['B0TEST0002', 'B0TEST0003']);
    expect(a.totals).toEqual([{ asin: 'B0TEST0001', spendCents: 300, adSalesCents: 600, clicks: 3, impressions: 30 }]);
  });

  it('matches listed ASINs case-insensitively', () => {
    const a = analyzeFile(br('br_min.csv'), ctx({ listedAsins: [' b0test0001', 'B0TEST0002'] }));
    expect(a.excludedAsins).toEqual([]);
  });
});

describe('analyzeFile: BR', () => {
  it('sums duplicate children and returns cents/units', () => {
    const a = analyzeFile(br('br_full.csv'), ctx());
    expect(a.status).toBe('ok');
    expect(a.kind).toBe('br');
    expect(a.coveredStart).toBeNull();
    expect(a.duplicateAsins).toEqual(['B0TEST0001']);
    expect(a.noAdsAsins).toEqual([]);
    expect(a.totals).toEqual([
      { asin: 'B0TEST0001', salesCents: 123275, units: 12 },
      { asin: 'B0TEST0002', salesCents: 0, units: 0 },
      { asin: 'B0TEST0003', salesCents: 1234567, units: 1001 },
    ]);
  });

  it('sums cents without float drift', () => {
    const lines = ['(Child) ASIN,Ordered Product Sales,Units Ordered'];
    for (let i = 0; i < 10; i++) lines.push(`B0TEST0001,${i % 2 ? '$0.20' : '$0.10'},1`);
    const a = analyzeFile({ data: textBuffer(lines.join('\n')), filename: 'b.csv' }, ctx());
    expect(a.totals[0]).toEqual({ asin: 'B0TEST0001', salesCents: 150, units: 10 });
  });
});

describe('replacements', () => {
  const existing: ExistingImport[] = [
    { id: 1, type: 'apr', filename: 'first.xlsx', coveredStart: '2026-11-14', coveredEnd: '2026-11-20' },
    { id: 2, type: 'br', filename: 'br.csv', coveredStart: null, coveredEnd: null },
  ];

  it('an APR overlapping an existing APR replaces it', () => {
    const a = analyzeFile(apr([row('2026-11-18'), row('2026-11-25')]), ctx({ existing }));
    expect(a.replaces).toEqual([1]);
  });

  it('a non-overlapping APR is added alongside', () => {
    const a = analyzeFile(apr([row('2026-11-21'), row('2026-11-27')]), ctx({ existing }));
    expect(a.replaces).toEqual([]);
  });

  it('a BR replaces the existing BR', () => {
    expect(analyzeFile(br('br_min.csv'), ctx({ existing })).replaces).toEqual([2]);
  });

  it('an APR replaces a no-ads marker, and a marker replaces APRs', () => {
    const withMarker: ExistingImport[] = [{ id: 9, type: 'no_ads', filename: null, coveredStart: null, coveredEnd: null }, existing[1]!];
    expect(analyzeFile(apr([row('2026-11-21')]), ctx({ existing: withMarker })).replaces).toEqual([9]);
    expect(noAdsMarkerReplaces(existing)).toEqual([1]);
  });

  it('treats an existing APR with unknown dates as overlapping', () => {
    expect(findReplacements('apr', '2026-11-21', '2026-11-27', [{ id: 3, type: 'apr', filename: null, coveredStart: null, coveredEnd: null }])).toEqual([3]);
  });
});

describe('planBatch', () => {
  const analyze = (input: { data: ArrayBuffer; filename: string }, existing: ExistingImport[] = []) =>
    analyzeFile(input, ctx({ existing }));

  it('adds two non-overlapping APRs and one BR', () => {
    const files: FileAnalysis[] = [
      analyze(apr([row('2026-11-14'), row('2026-11-20')], 'week1.xlsx')),
      analyze(apr([row('2026-11-21'), row('2026-11-27')], 'week2.xlsx')),
      analyze(br('br_full.csv')),
    ];
    const plan = planBatch(files, []);
    expect(plan.items.map((i) => i.action)).toEqual(['add', 'add', 'add']);
    expect(plan.toImport).toHaveLength(3);
    expect(plan.needsConfirmation).toBe(false);
    expect(plan.warnings).toEqual([]);
  });

  it('skips the later of two APRs that overlap each other', () => {
    const files = [
      analyze(apr([row('2026-11-14'), row('2026-11-20')], 'a.xlsx')),
      analyze(apr([row('2026-11-18'), row('2026-11-27')], 'b.xlsx')),
    ];
    const plan = planBatch(files, []);
    expect(plan.items.map((i) => i.action)).toEqual(['add', 'skip']);
    expect(plan.items[1]!.skipReason).toContain('overlap a.xlsx');
    expect(plan.warnings).toEqual(['b.xlsx overlaps a.xlsx and was skipped.']);
  });

  it('keeps only the last of two BRs', () => {
    const plan = planBatch([analyze(br('br_min.csv')), analyze(br('br_full.csv'))], []);
    expect(plan.items.map((i) => i.action)).toEqual(['skip', 'add']);
    expect(plan.toImport.map((a) => a.filename)).toEqual(['br_full.csv']);
    expect(plan.warnings[0]).toContain('only the last one (br_full.csv) is used');
  });

  it('skips blocked files and collects replacements needing confirmation', () => {
    const existing: ExistingImport[] = [
      { id: 1, type: 'apr', filename: 'old.xlsx', coveredStart: '2026-11-14', coveredEnd: '2026-11-27' },
      { id: 2, type: 'br', filename: 'old.csv', coveredStart: null, coveredEnd: null },
      { id: 3, type: 'no_ads', filename: null, coveredStart: null, coveredEnd: null },
    ];
    const files = [
      analyze(apr([row('2026-11-14'), row('2026-11-27')], 'new.xlsx'), existing),
      analyze(br('unknown.csv'), existing),
      analyze(br('br_min.csv'), existing),
    ];
    const plan = planBatch(files, existing);
    expect(plan.items.map((i) => i.action)).toEqual(['replace', 'skip', 'replace']);
    expect(plan.items[0]!.replaces).toEqual([1, 3]);
    expect(plan.items[1]!.skipReason).toMatch(/^Not an APR or BR export/);
    expect(plan.replaces).toEqual([1, 2, 3]);
    expect(plan.needsConfirmation).toBe(true);
  });

  it('a blocked APR does not cause a later overlapping APR to be skipped', () => {
    const files = [
      analyze(apr([row('2026-11-01'), row('2026-11-20')], 'bad.xlsx')),
      analyze(apr([row('2026-11-14'), row('2026-11-20')], 'good.xlsx')),
    ];
    expect(planBatch(files, []).items.map((i) => i.action)).toEqual(['skip', 'add']);
  });
});

describe('listSome', () => {
  it('caps long ASIN lists in warnings', async () => {
    const { listSome } = await import('../../../src/shared/imports/analyze');
    const many = Array.from({ length: 120 }, (_, i) => `B0X${String(i).padStart(7, '0')}`);
    const text = listSome(many);
    expect(text.endsWith('and 100 more')).toBe(true);
    expect(text.length).toBeLessThan(400);
    expect(listSome(['A', 'B'])).toBe('A, B');
  });
});

describe('analyzeFile: short coverage at the end of the period', () => {
  it('warns when the file starts on the period start but ends 3 days early', () => {
    const a = analyzeFile(apr([row('2026-11-14'), row('2026-11-24')]), ctx());
    expect(a.status).toBe('warning');
    expect([a.coveredStart, a.coveredEnd]).toEqual(['2026-11-14', '2026-11-24']);
    expect(a.warnings.join(' ')).toContain('which is shorter than the period');
  });
});

describe('overlap boundary: sharing one day counts as overlapping', () => {
  const existing: ExistingImport[] = [
    { id: 41, type: 'apr', filename: 'first-half.xlsx', coveredStart: '2026-03-01', coveredEnd: '2026-03-15' },
  ];

  it('findReplacements replaces an APR that ends on the new file\'s first day', () => {
    expect(findReplacements('apr', '2026-03-15', '2026-03-31', existing)).toEqual([41]);
    expect(findReplacements('apr', '2026-03-16', '2026-03-31', existing)).toEqual([]);
  });

  it('planBatch marks it as a replace', () => {
    const a = analyzeFile(apr([row('2026-03-15'), row('2026-03-31')]), ctx({ periodStart: '2026-03-01', periodEnd: '2026-03-31', existing }));
    expect(a.replaces).toEqual([41]);
    const plan = planBatch([a], existing);
    expect(plan.items[0]).toMatchObject({ action: 'replace', replaces: [41] });
    expect(plan.replaces).toEqual([41]);
    expect(plan.needsConfirmation).toBe(true);
  });
});

describe('analyzeFile: APR warnings and blocks from small fixtures', () => {
  it('a footer row without an ASIN is skipped with a warning', () => {
    const a = analyzeFile(br('apr_footer.csv'), ctx());
    expect(a.kind).toBe('apr');
    expect(a.status).toBe('warning');
    expect(a.warnings).toContain('1 row without an ASIN was skipped.');
    expect(a.rowCount).toBe(2);
  });

  it('an APR without Clicks and Impressions warns that they count as 0', () => {
    const a = analyzeFile(br('apr_no_clicks.csv'), ctx());
    expect(a.status).toBe('warning');
    expect(a.warnings).toContain('This APR has no Clicks or Impressions column; clicks and impressions count as 0.');
    expect(a.totals.every((t) => t.clicks === 0 && t.impressions === 0)).toBe(true);
  });

  it('a range-date APR with an unreadable date is blocked', () => {
    const a = analyzeFile(br('apr_range_bad_date.csv'), ctx());
    expect(a.status).toBe('blocked');
    expect(a.blockReason).toBe("1 row in this APR has a date that can't be read. Download the APR again for Nov 14, 2026 - Nov 27, 2026.");
  });
});

describe('analyzeFile: unreadable numbers block the file', () => {
  it('a pound-sterling BR is blocked, naming the column and an example', () => {
    const a = analyzeFile(br('br_gbp.csv'), ctx());
    expect(a.status).toBe('blocked');
    expect(a.blockReason).toBe(`Ordered Product Sales has values this app can't read, e.g. "£30.00". Only US-dollar exports are supported.`);
    expect(a.replaces).toEqual([]);
  });

  it('European "1.140,00" is blocked, not read as 114 cents', () => {
    const a = analyzeFile(br('br_european.csv'), ctx());
    expect(a.status).toBe('blocked');
    expect(a.blockReason).toContain('"1.140,00"');
  });

  it.each([['£12.00'], ['€12,50'], ['CA$5.00'], ['MX$5.00']])('APR spend %j is blocked', (spend) => {
    const csv = `Date,Advertised ASIN,Impressions,Clicks,Spend,7 Day Total Sales \n"Nov 14, 2026",B0TEST0001,1,1,"${spend}",$1.00\n"Nov 27, 2026",B0TEST0002,1,1,$1.00,$1.00\n`;
    const a = analyzeFile({ data: textBuffer(csv), filename: 'apr.csv' }, ctx());
    expect(a.status).toBe('blocked');
    expect(a.blockReason).toBe(`Spend has values this app can't read, e.g. "${spend}". Only US-dollar exports are supported.`);
  });

  it('an unreadable count column names US-format exports', () => {
    const csv = `(Child) ASIN,Units Ordered,Ordered Product Sales\nB0TEST0001,"1.140",$1.00\n`;
    const a = analyzeFile({ data: textBuffer(csv), filename: 'br.csv' }, ctx());
    expect(a.blockReason).toBe(`Units Ordered has values this app can't read, e.g. "1.140". Only US-format exports are supported.`);
  });

  it('several unreadable columns are all named', () => {
    const csv = `(Child) ASIN,Units Ordered,Ordered Product Sales\nB0TEST0001,"1.140","£1.00"\n`;
    const a = analyzeFile({ data: textBuffer(csv), filename: 'br.csv' }, ctx());
    expect(a.blockReason).toBe(`Ordered Product Sales and Units Ordered have values this app can't read, e.g. "£1.00" in Ordered Product Sales. Only US-dollar exports are supported.`);
  });

  it('blank and "-" cells still count as 0', () => {
    const csv = `(Child) ASIN,Units Ordered,Ordered Product Sales\nB0TEST0001,-,\nB0TEST0002,2,$3.00\n`;
    const a = analyzeFile({ data: textBuffer(csv), filename: 'br.csv' }, ctx());
    expect(a.status).toBe('ok');
    expect(a.totals).toEqual([
      { asin: 'B0TEST0001', salesCents: 0, units: 0 },
      { asin: 'B0TEST0002', salesCents: 300, units: 2 },
    ]);
  });
});

describe('analyzeFile: negative totals block the file', () => {
  it('negative ad sales on a listed ASIN', () => {
    const a = analyzeFile(apr([row('2026-11-14'), row('2026-11-27', 'B0TEST0002', 1, -10)]), ctx());
    expect(a.status).toBe('blocked');
    expect(a.blockReason).toBe('This APR has negative ad sales for B0TEST0002. Only exports with zero or positive values can be imported.');
  });

  it('negative BR sales in text form', () => {
    const csv = `(Child) ASIN,Units Ordered,Ordered Product Sales\nB0TEST0001,1,-$10.00\n`;
    const a = analyzeFile({ data: textBuffer(csv), filename: 'br.csv' }, ctx());
    expect(a.blockReason).toBe('This BR has negative sales for B0TEST0001. Only exports with zero or positive values can be imported.');
  });

  it('a negative row on an unlisted ASIN does not block (it is excluded anyway)', () => {
    const a = analyzeFile(apr([row('2026-11-14'), row('2026-11-27'), row('2026-11-20', 'B0NOTLISTD', -5, 0)]), ctx());
    expect(a.status).not.toBe('blocked');
  });
});
