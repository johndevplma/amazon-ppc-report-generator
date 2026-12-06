/**
 * Renders the v2 brand and v2 store PDFs in node and checks the extracted text.
 * Set PDF_OUT_DIR to also write the PDFs there for a visual check.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { renderToBuffer } from '@react-pdf/renderer';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { V2ReportDocument } from '@/features/reports/pdf/V2ReportDocument';
import { registerPdfFonts, type FontSources } from '@/features/reports/pdf/theme';
import { V2_DISCLAIMER, computeReport, reportFileName, type ReportInputs, type V2Content } from '@shared/reports';
import { changeDisplay } from '@shared/metrics';
import { COMPARE, sampleContent, sampleInputs } from './pdf-fixtures';
import { expectCards, imagesPerPage, paintEvents } from './pdf-test-utils';

const require = createRequire(import.meta.url);
const fontDir = join(dirname(require.resolve('@fontsource/roboto/package.json')), 'files');
const styles = ['400-normal', '400-italic', '700-normal', '700-italic'] as const;
const subset = (s: string) => Object.fromEntries(styles.map((st) => [st, join(fontDir, `roboto-${s}-${st}.woff`)])) as FontSources['latin'];

beforeAll(() => {
  registerPdfFonts({ latin: subset('latin'), 'latin-ext': subset('latin-ext'), symbols: subset('symbols') });
});

async function render(inputs: ReportInputs, content: V2Content) {
  const model = computeReport(inputs);
  const buf = await renderToBuffer(<V2ReportDocument model={model} content={content} />);
  const name = reportFileName(model.type, model.scope.name, model.period.start, model.period.end);
  if (process.env.PDF_OUT_DIR) {
    mkdirSync(process.env.PDF_OUT_DIR, { recursive: true });
    writeFileSync(join(process.env.PDF_OUT_DIR, name), buf);
  }
  const doc = await getDocument({ data: new Uint8Array(buf), useSystemFonts: false }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    pages.push(tc.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join(''));
  }
  return { buf, model, name, pages, text: pages.join('\n'), numPages: doc.numPages };
}

/** Positions of `needles` in `text`, asserting each exists and they appear in order. */
function expectInOrder(text: string, needles: string[]) {
  let at = -1;
  for (const n of needles) {
    const i = text.indexOf(n, at + 1);
    expect(i, `"${n}" after position ${at}`).toBeGreaterThan(at);
    at = i;
  }
}

const flat = (s: string) => s.replace(/\s+/g, ' ');

const HEADINGS = [
  'PERFORMANCE REVIEW',
  'AREAS TO ADDRESS',
  'ADDITIONAL NOTES',
  'ASINs with corresponding running campaigns and sales data:',
  'Key highlights',
  'Overall Assessment',
  'Immediate Focus Moving Forward',
];
/** No page ends with a heading (its content always starts on the same page). */
function expectNoOrphanHeadings(pages: string[]) {
  for (const p of pages) {
    const body = flat(p).trim();
    for (const h of HEADINGS) expect(body.endsWith(h), `page ends with "${h}"`).toBe(false);
  }
}

describe('v2 brand PDF', () => {
  it('renders every section in template order, without placeholders or bad values', async () => {
    const r = await render(sampleInputs(), sampleContent());
    expect(r.buf.subarray(0, 5).toString()).toBe('%PDF-');
    // Roboto subsets are embedded (no standard Helvetica fallback).
    const raw = r.buf.toString('latin1');
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+Roboto/);
    expect(raw).not.toContain('/BaseFont /Helvetica');
    expect(r.name).toBe('v2 Ads Performance Report - Acme Outdoor (Oct 16, 2026 - Oct 29, 2026).pdf');
    const text = flat(r.text);
    expectInOrder(text, [
      'Acme Outdoor',
      'Ads Performance Report',
      'Oct 16, 2026 - Oct 29, 2026',
      'Acme Outdoor generated $12,495.32',
      'TOTAL REVENUE',
      'UNITS SOLD',
      'ORGANIC REV.',
      'TACoS',
      'ACoS',
      'AD SPEND',
      'AD REVENUE',
      'ROAS',
      'CPC',
      'IMPRESSIONS',
      'Note : Current data is compared against the previous report period: Oct 2, 2026 - Oct 15, 2026',
      'PERFORMANCE REVIEW',
      'Sales Performance',
      'AREAS TO ADDRESS',
      'ADDITIONAL NOTES',
      'ASINs with corresponding running campaigns and sales data:',
      'ASIN',
      'Current Buy Box Owner',
      'B0LONGDSC2',
      'B0SHARED01',
      'TOTAL',
      'Key highlights',
      'B0LONGDSC2 led the brand',
      'Inventory is healthy',
      'Overall Assessment',
      'Disclaimer:',
    ]);
    expect(text).toContain(flat(V2_DISCLAIMER));
    expect(text).toContain('prev. report');
    expect(text).toContain('Żółw Handel Łódź'); // latin-ext glyphs via the RobotoExt fallback
    expect(text).toContain('refinement'); // no ligature glyphs in extracted text
    expect(text).toContain('$12,495.32'); // overall total revenue
    expect(text).not.toContain('—');
    expect(text).not.toMatch(/\[bullet|\[additional notes\]|\{\{/i);
    expect(text).not.toMatch(/NaN|Infinity|#VALUE!|undefined|null/);
    // Empty sections print no heading.
    expect(text).not.toContain('Immediate Focus Moving Forward');
    expect(text).not.toContain('Pricing');
    expectNoOrphanHeadings(r.pages);
    // The neutral letterhead: plain bands with the agency name on every page (tests always use the default branding).
    expect(await imagesPerPage(r.buf)).toEqual(Array.from({ length: r.numPages }, () => 0));
    for (const p of r.pages) expect(p.startsWith('Your Agency'), 'agency name on every page').toBe(true);
  });

  it('draws the branding banner images on every page', async () => {
    // 1x1 PNG; drawn 612pt wide at the given aspect ratio.
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const branding = {
      agencyName: 'Acme Agency',
      pdfHeader: { src: png, width: 1131, height: 183 },
      pdfFooter: { src: png, width: 940, height: 119 },
    };
    const model = computeReport(sampleInputs());
    const buf = await renderToBuffer(<V2ReportDocument model={model} content={sampleContent()} branding={branding} />);
    const images = await imagesPerPage(buf);
    expect(images.length).toBeGreaterThan(1);
    expect(images).toEqual(images.map(() => 2));
    const meta = await (await getDocument({ data: new Uint8Array(buf), useSystemFonts: false }).promise).getMetadata();
    expect((meta.info as { Author?: string }).Author).toBe('Acme Agency');
  });
});

describe('v2 store PDF', () => {
  it('titles with the store name; compare None omits the note', async () => {
    const content = sampleContent(null);
    content.areasToAddress = [];
    content.immediateFocus = [
      { type: 'bullet', runs: [{ text: 'Review non-converting search terms', bold: true }, { text: ' and product targets.' }] },
      { type: 'bullet', runs: [{ text: 'Harvest proven search terms', bold: true }, { text: ' into exact campaigns.' }] },
    ];
    const r = await render(
      sampleInputs({
        type: 'v2_store',
        scope: { kind: 'store', id: 1, name: 'Northwind Goods' },
        compare: null,
        totals: { current: sampleInputs().totals.current, previous: [] },
        coverage: { current: sampleInputs().coverage.current, previous: [] },
      }),
      content,
    );
    expect(r.name).toBe('v2 Ads Performance Report - Northwind Goods (Oct 16, 2026 - Oct 29, 2026).pdf');
    const text = flat(r.text);
    expect(text.replace(/^Your Agency /, '').startsWith('Northwind Goods Ads Performance Report')).toBe(true);
    expect(text).not.toContain('Note');
    expect(text).not.toContain('AREAS TO ADDRESS');
    expectInOrder(text, [
      'PERFORMANCE REVIEW',
      'ADDITIONAL NOTES',
      'TOTAL',
      'Overall Assessment',
      'Immediate Focus Moving Forward',
      'Disclaimer:',
    ]);
    expect(text).not.toContain('—');
    expect(text).not.toMatch(/NaN|#VALUE!/);
    expectNoOrphanHeadings(r.pages);
  });

  it('a compare period with the default note keeps its exact text', async () => {
    const r = await render(sampleInputs(), sampleContent(COMPARE));
    expect(flat(r.text)).toContain('Note : Current data is compared against the previous report period: Oct 2, 2026 - Oct 15, 2026');
  });
});

describe('v2 PDF with a long ASIN table', () => {
  it('runs the table over several pages, repeating its header', async () => {
    const base = sampleInputs();
    const proto = base.listings[0]!;
    const listings = Array.from({ length: 60 }, (_, i) => ({
      ...proto,
      listingId: 1000 + i,
      asin: `B0BULK${String(i).padStart(4, '0')}`,
      accountId: (i % 2) + 1,
      accountName: i % 2 ? 'Harbor Lane Supply' : 'Northwind Goods',
    }));
    const r = await render(
      { ...base, scope: { kind: 'brand', id: 2, name: 'Bulk Brand' }, listings, buyBox: {}, totals: { current: [], previous: [] } },
      sampleContent(),
    );
    const tablePages = r.pages.filter((p) => /B0BULK\d{4}/.test(p));
    expect(tablePages.length).toBeGreaterThan(1);
    for (const p of tablePages) expect(flat(p)).toContain('Current Buy Box Owner');
    expect(flat(r.text)).toContain('B0BULK0059');
    expectNoOrphanHeadings(r.pages);
  });
});

describe('v2 PDF metric cards', () => {
  it('paints current, previous, change % and the tone colour of every card', async () => {
    const r = await render(sampleInputs(), sampleContent());
    expectCards(await paintEvents(r.buf), r.model.overall);
    // Inverted (TACoS / ACoS / Ad Spend / CPC): up is red. Normal: up is green.
    expect(changeDisplay('adSpend', r.model.overall.adSpend.change)).toMatchObject({ arrow: '↑', tone: 'bad' });
    expect(changeDisplay('impressions', r.model.overall.impressions.change)).toMatchObject({ arrow: '↑', tone: 'good' });
  });

  it('previous 0 shows "-" as the change, in black and without an arrow', async () => {
    const base = sampleInputs();
    const previous = base.totals.previous.map((t) => ({ ...t, impressions: 0, clicks: 0 }));
    const r = await render({ ...base, totals: { current: base.totals.current, previous } }, sampleContent());
    expect(r.model.overall.impressions.previous).toBe(0);
    expect(r.model.overall.impressions.change).toBeNull();
    expectCards(await paintEvents(r.buf), r.model.overall);
  });

  it('a final report re-downloads as the same bytes; a draft gets the current time', async () => {
    const model = computeReport(sampleInputs());
    const at = '2026-11-02T10:11:12.000Z';
    const a = await renderToBuffer(<V2ReportDocument model={model} content={sampleContent()} finalizedAt={at} />);
    await new Promise((res) => setTimeout(res, 1100)); // the PDF date has 1 s resolution
    const b = await renderToBuffer(<V2ReportDocument model={model} content={sampleContent()} finalizedAt={at} />);
    expect(Buffer.compare(a, b)).toBe(0);
    const draft = await renderToBuffer(<V2ReportDocument model={model} content={sampleContent()} />);
    expect(draft.toString('latin1')).not.toContain('(D:20261102101112Z)');
    expect(a.toString('latin1')).toContain('(D:20261102101112Z)');
  });
});
