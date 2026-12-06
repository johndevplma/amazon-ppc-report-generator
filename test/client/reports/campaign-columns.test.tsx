/**
 * Dynamic campaign-type columns in the PDF tables: widths always fill the template's table width, and the tables fit
 * the page with 7 and 10 types (every text item inside the table's x range, header words never split).
 * Set PDF_OUT_DIR to also write the PDFs for a visual check.
 */
import { renderToBuffer } from '@react-pdf/renderer';
import { computeReport, type ReportInputs } from '@shared/reports';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  campaignTableFontSize,
  campaignTableWidths,
  headerFontSizeFor,
  headerTextFor,
  type CampaignTableLayout,
} from '@/features/reports/pdf/columns';
import { V1ReportDocument, V1_TABLE_LAYOUT, v1Columns } from '@/features/reports/pdf/V1ReportDocument';
import { V2ReportDocument, V2_TABLE_LAYOUT, v2Columns } from '@/features/reports/pdf/V2ReportDocument';
import { CAMPAIGN_TYPES, sampleContent, sampleInputs, withCampaignTypes } from './pdf-fixtures';
import { registerNodeFonts } from './pdf-test-utils';
import { v1Content } from './v1-pdf-fixtures';

const TEN = [...CAMPAIGN_TYPES, 'SP Video', 'SB Video', 'SD Views'];
/** Worst case: every type name has a long word. */
const LONG = Array.from({ length: 10 }, (_, i) => `Sponsored Retargeting ${i + 1}`);
/** Seven types plus three longer real-world names. */
const LEGACY_PLUS = [...CAMPAIGN_TYPES, 'Branded', 'Competitor', 'Category'];
const FIFTEEN = Array.from({ length: 15 }, (_, i) => `Type ${i + 1}`);

beforeAll(() => registerNodeFonts());

const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

describe.each([
  ['v1', V1_TABLE_LAYOUT],
  ['v2', V2_TABLE_LAYOUT],
] as const)('%s table widths never break a fixed column minimum', (_name, layout: CampaignTableLayout) => {
  const mins = [...layout.lead, ...layout.trail].map(([, m]) => m);
  const lead = layout.lead.length;
  it.each([
    ['long-word names', LONG],
    ['10 realistic names', TEN],
    ['7 + Branded, Competitor, Category', LEGACY_PLUS],
    ['15 types', FIFTEEN],
    ['no types', []],
  ])('%s', (_case, types) => {
    const w = campaignTableWidths(layout, types);
    expect(w).toHaveLength(mins.length + types.length);
    expect(sum(w)).toBe(layout.total);
    const fixed = [...w.slice(0, lead), ...w.slice(lead + types.length)];
    fixed.forEach((x, i) => expect(x, `fixed column ${i}`).toBeGreaterThanOrEqual(mins[i]!));
    const typeWidths = w.slice(lead, lead + types.length);
    const room = layout.total - sum(mins);
    for (const x of typeWidths) {
      expect(x).toBeGreaterThan(0);
      // typeMin holds whenever the types can have it at all.
      if (types.length * layout.typeMin <= room) expect(x).toBeGreaterThanOrEqual(layout.typeMin - 0.01);
    }
  });
});

describe('headerTextFor', () => {
  it('keeps headers whose words fit, and breaks only a word no width can hold', () => {
    expect(headerTextFor('Catch All Auto', 20, 6)).toBe('Catch All Auto');
    const broken = headerTextFor('Sponsored Retargeting', 16, 5);
    expect(broken.replace(/ /g, '')).toBe('SponsoredRetargeting');
    expect(broken.split(' ').length).toBeGreaterThan(2);
  });
});

describe('campaignTableWidths', () => {
  const layout = {
    total: 535,
    lead: [[58, 52], [40, 34], [46, 42]],
    trail: [[27, 24], [52, 46], [30, 26], [57, 46], [38, 36], [36, 36]],
    typeMin: 15,
    typeMax: 34,
  } as const;

  it('always spans the table width, for 0 to 14 types', () => {
    for (let n = 0; n <= 14; n++) {
      const types = Array.from({ length: n }, (_, i) => `Type ${i + 1}`);
      const w = campaignTableWidths(layout, types);
      expect(w).toHaveLength(9 + n);
      expect(sum(w)).toBe(535);
      for (const x of w) expect(x).toBeGreaterThan(0);
    }
  });

  it('keeps the template widths for the 7 sheet types, weighted by the longest header word', () => {
    const w = campaignTableWidths(layout, CAMPAIGN_TYPES);
    const types = w.slice(3, 10);
    expect(sum(types)).toBeCloseTo(151, 0);
    // "Catch All Auto" gets more room than "BR".
    expect(types[2]!).toBeGreaterThan(types[3]!);
    expect(w.slice(10)).toEqual([27, 52, 30, 57, 38, 36]);
  });

  it('gives 10 types at least the minimum and shrinks the fixed columns, never below their minimums', () => {
    const w = campaignTableWidths(layout, TEN);
    for (const x of w.slice(3, 13)) expect(x).toBeGreaterThanOrEqual(15);
    expect(w[0]!).toBeLessThan(58);
    const mins = [...layout.lead, ...layout.trail].map(([, m]) => m);
    const fixed = [...w.slice(0, 3), ...w.slice(13)];
    fixed.forEach((x, i) => expect(x).toBeGreaterThanOrEqual(mins[i]! - 0.01));
  });

  it('shrinks a header font only when its longest word would not fit', () => {
    expect(headerFontSizeFor('BR', 18, 8)).toBe(8);
    expect(headerFontSizeFor('Catch All Auto', 18, 8)).toBeLessThan(8);
    expect(headerFontSizeFor('Retargeting', 10, 8)).toBe(5);
  });

  it('caps a single type and gives the spare room to the fixed columns', () => {
    const w = campaignTableWidths(layout, ['All Auto']);
    expect(w[3]).toBe(34);
    expect(w[0]!).toBeGreaterThan(58);
  });

  it('steps the font down for more than 7 types', () => {
    expect(campaignTableFontSize(8, 7)).toBe(8);
    expect(campaignTableFontSize(8, 10)).toBe(7.5);
    expect(campaignTableFontSize(8, 12)).toBe(7);
  });

  it('colours the right columns whatever the type count', () => {
    const v2 = v2Columns(TEN);
    expect(v2).toHaveLength(19);
    // Units Sold and Total Revenue (after the 10 types) are the green columns.
    expect(v2[13]!.fill.body).toBeDefined();
    expect(v2[14]!.fill.body).toBeDefined();
    expect(v2.filter((c) => c.fill.body).length).toBe(2);
    const v1 = v1Columns(TEN);
    expect(v1).toHaveLength(16);
    expect(new Set(v1.slice(1, 13).map((c) => c.fill.header)).size).toBe(1);
    expect(new Set(v1.slice(13).map((c) => c.fill.header)).size).toBe(3);
  });
});

interface Item {
  str: string;
  x: number;
  y: number;
  w: number;
  page: number;
}

async function renderItems(element: Parameters<typeof renderToBuffer>[0], name: string) {
  const buf = await renderToBuffer(element);
  if (process.env.PDF_OUT_DIR) {
    mkdirSync(process.env.PDF_OUT_DIR, { recursive: true });
    writeFileSync(join(process.env.PDF_OUT_DIR, name), buf);
  }
  const doc = await getDocument({ data: new Uint8Array(buf), useSystemFonts: false }).promise;
  const items: Item[] = [];
  let text = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    for (const it of tc.items) {
      if (!('str' in it) || !it.str.trim()) continue;
      items.push({ str: it.str, x: it.transform[4] as number, y: it.transform[5] as number, w: it.width, page: i });
      text += `${it.str} `;
    }
  }
  return { items, text: text.replace(/\s+/g, ' ') };
}

function expectFits(items: Item[], left: number, right: number) {
  for (const it of items) {
    expect(it.x, `"${it.str}" starts inside the page`).toBeGreaterThanOrEqual(left - 0.5);
    expect(it.x + it.w, `"${it.str}" ends inside the page`).toBeLessThanOrEqual(right + 0.5);
  }
}

function expectWholeWords(text: string, types: string[]) {
  for (const t of types) for (const word of t.split(' ')) expect(text, `header word "${word}"`).toMatch(new RegExp(`(^| )${word}( |$)`));
}

/**
 * Every text item of the first table header row lies inside its own column (pdf.js reports a clipped word's full width,
 * so a word wider than its cell fails here). The header row is found from its first cell's text. pdf.js merges
 * neighbouring cells on one line into one item ("PAT SKW"); only single-word items are checked.
 */
function expectHeaderInColumns(items: Item[], firstHeader: string, left: number, widths: number[]) {
  const first = items.find((it) => it.str === firstHeader);
  expect(first, firstHeader).toBeDefined();
  const header = items.filter((it) => it.page === first!.page && Math.abs(it.y - first!.y) < 14);
  const edges = widths.reduce<number[]>((acc, w) => [...acc, acc[acc.length - 1]! + w], [left]);
  expect(header.length).toBeGreaterThan(widths.length - 1);
  for (const it of header.filter((h) => !/\s/.test(h.str.trim()))) {
    const mid = it.x + it.w / 2;
    const col = edges.findIndex((e, i) => i < widths.length && mid >= e && mid < edges[i + 1]!);
    expect(col, `"${it.str}" sits in a column`).toBeGreaterThanOrEqual(0);
    expect(it.x, `"${it.str}" starts inside column ${col}`).toBeGreaterThanOrEqual(edges[col]! - 0.2);
    expect(it.x + it.w, `"${it.str}" ends inside column ${col}`).toBeLessThanOrEqual(edges[col + 1]! + 0.2);
  }
}

describe.each([
  ['7', CAMPAIGN_TYPES],
  ['10', TEN],
])('PDF tables with %s campaign types', (n, types) => {
  const inputs = (type: ReportInputs['type']) => withCampaignTypes(sampleInputs({ type }), types);

  it('v2: the ASIN table fits between x 40 and 575 and keeps every header word whole', async () => {
    const model = computeReport(inputs('v2_brand'));
    expect(model.campaignTypes).toEqual(types);
    const r = await renderItems(<V2ReportDocument model={model} content={sampleContent()} />, `v2-${n}-types.pdf`);
    expectFits(r.items, 40, 575);
    expectWholeWords(r.text, types);
    expectHeaderInColumns(r.items, 'ASIN', 40, v2Columns(types).map((c) => c.width));
  });

  it('v1: the account table fits between x 48 and 564 and keeps every header word whole', async () => {
    const model = computeReport(inputs('v1_brand'));
    const r = await renderItems(<V1ReportDocument model={model} content={v1Content()} />, `v1-${n}-types.pdf`);
    // The table spans 48-564; body text stays in the 72-540 column, so everything is inside 48-564.
    expectFits(r.items, 48, 564);
    expectWholeWords(r.text, types);
    expectHeaderInColumns(r.items, 'Client', 48, v1Columns(types).map((c) => c.width));
  });
});

describe('PDF tables with 10 long-word campaign types', () => {
  const inputs = (type: ReportInputs['type']) => withCampaignTypes(sampleInputs({ type }), LONG);

  it('v2: every cell stays inside its column and the page', async () => {
    const model = computeReport(inputs('v2_brand'));
    const r = await renderItems(<V2ReportDocument model={model} content={sampleContent()} />, 'v2-long-types.pdf');
    expectFits(r.items, 40, 575);
    expectHeaderInColumns(r.items, 'ASIN', 40, v2Columns(LONG).map((c) => c.width));
  });

  it('v1: every cell stays inside its column and the page', async () => {
    const model = computeReport(inputs('v1_brand'));
    const r = await renderItems(<V1ReportDocument model={model} content={v1Content()} />, 'v1-long-types.pdf');
    expectFits(r.items, 48, 564);
    expectHeaderInColumns(r.items, 'Client', 48, v1Columns(LONG).map((c) => c.width));
  });
});
