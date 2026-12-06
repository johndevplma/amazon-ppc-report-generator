/**
 * Renders the v1 brand PDF in node and checks the extracted text.
 * Set PDF_OUT_DIR to also write the PDF there for a visual check.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { V1ReportDocument } from '@/features/reports/pdf/V1ReportDocument';
import { computeReport, reportFileName, type ReportInputs, type V1Content } from '@shared/reports';
import { changeDisplay, METRIC_CARDS } from '@shared/metrics';
import { renderToBuffer } from '@react-pdf/renderer';
import {
  expectCards,
  expectInOrder,
  expectNoOrphanHeadings,
  expectRobotoEmbedded,
  paintEvents,
  renderPdf,
} from './pdf-test-utils';
import { v1Content, v1Inputs } from './v1-pdf-fixtures';

beforeAll(async () => {
  const { registerNodeFonts } = await import('./pdf-test-utils');
  registerNodeFonts();
});

async function render(inputs: ReportInputs, content: V1Content, name?: string) {
  const model = computeReport(inputs);
  const file = name ?? reportFileName(model.type, model.scope.name, model.period.start, model.period.end);
  return { model, file, ...(await renderPdf(<V1ReportDocument model={model} content={content} />, file)) };
}

const SENTENCE = (asin: string) =>
  `The table above shows the campaign summary and sales data for ${asin} for the Oct 16, 2026 - Oct 29, 2026 reporting period across all accounts with active advertising campaigns.`;

const HEADINGS = [
  'PERFORMANCE OVERVIEW',
  'Sales Performance',
  'Advertising Performance',
  'Advertising Efficiency',
  'Traffic Performance',
  'Key Takeaways',
  'Overall Assessment',
  'Immediate Focus Moving Forward',
];

describe('v1 brand PDF', () => {
  it('renders the overall part, then one block per ASIN in order', async () => {
    const r = await render(v1Inputs(), v1Content());
    expect(r.file).toBe('Ads Performance Report - Acme Outdoor (Oct 16, 2026 - Oct 29, 2026).pdf');
    expectRobotoEmbedded(r.buf);
    const t = r.text;
    expectInOrder(t, [
      'Acme Outdoor',
      'Ads Performance Report',
      'Oct 16, 2026 - Oct 29, 2026',
      'Acme Outdoor generated $12,495.32',
      'TOTAL REVENUE',
      'IMPRESSIONS',
      'Note : Current data is compared against the previous report period: Oct 2, 2026 - Oct 15, 2026',
      'B0LONGDSC2 - Extra-large insulated',
      'B0LONGOWN6 - Sample product B0LONGOWN6',
      'B0NEGORG03 - Sample product B0NEGORG03',
      'B0NOADS004 - Sample product B0NOADS004',
      'B0NOMASTR5 - Sample product B0NOMASTR5',
      'B0SHARED01 - Sample product B0SHARED01',
    ]);

    // Full block (B0SHARED01, two accounts): every part in template order, table totals.
    const shared = t.slice(t.indexOf('B0SHARED01 - Sample product'));
    expectInOrder(shared, [
      'B0SHARED01 grew revenue and units',
      'TOTAL REVENUE',
      'prev. report',
      'Note : Current data is compared',
      'PERFORMANCE OVERVIEW',
      'Sales Performance',
      'Advertising Performance',
      'Advertising Efficiency',
      'Traffic Performance',
      'Client Account Performance Summary for B0SHARED01',
      'Client Account',
      'Ad Revenue',
      // Campaign types in the sheet's order: All Auto, Auto CL, Catch All Auto, BR, PH, PAT, SKW.
      'Harbor Lane Supply 12 3 1 1 0 0 1 0 0 $39.90 $19.95 $19.95',
      'Northwind Goods 93 5 2 0 0 1 0 1 1 $79.80 $39.90 $39.90',
      'Total 105 8 3 1 0 1 1 1 1 $119.70 $59.85 $59.85',
      SENTENCE('B0SHARED01'),
      'Key Takeaways',
      'Overall Assessment',
      'Immediate Focus Moving Forward',
    ]);
    expect(shared).not.toContain('Disclaimer');

    // Negative organic is shown as is (cards and account table).
    const neg = t.slice(t.indexOf('B0NEGORG03 - Sample'), t.indexOf('B0NOADS004 - Sample'));
    expect(neg).toContain('-$26.99');
    expect(neg).not.toContain('Immediate Focus Moving Forward'); // empty section

    // Everything hidden: only the heading (and its summary) remain.
    const hidden = t.slice(t.indexOf('B0LONGDSC2 - Extra-large'), t.indexOf('B0LONGOWN6 - Sample'));
    expect(hidden).toContain('B0LONGDSC2 grew revenue and units');
    for (const h of [...HEADINGS, 'TOTAL REVENUE', 'Client Account Performance Summary', 'The table above']) {
      expect(hidden, h).not.toContain(h);
    }

    // Partial content: placeholders dropped, empty groups omitted, table always shown.
    const partial = t.slice(t.indexOf('B0LONGOWN6 - Sample'), t.indexOf('B0NEGORG03 - Sample'));
    expectInOrder(partial, ['TOTAL REVENUE', 'PERFORMANCE OVERVIEW', 'Traffic Performance', 'Client Account Performance Summary for B0LONGOWN6']);
    for (const h of ['Sales Performance', 'Key Takeaways', 'Overall Assessment']) expect(partial, h).not.toContain(h);

    // Hidden Performance Overview only.
    const noAds = t.slice(t.indexOf('B0NOADS004 - Sample'), t.indexOf('B0NOMASTR5 - Sample'));
    expect(noAds).not.toContain('PERFORMANCE OVERVIEW');
    expectInOrder(noAds, ['AD SPEND', '$0.00', 'Client Account Performance Summary for B0NOADS004', 'Key Takeaways']);

    // No content entry: numbers and table only.
    const none = t.slice(t.indexOf('B0NOMASTR5 - Sample'), t.indexOf('B0SHARED01 - Sample'));
    expectInOrder(none, ['TOTAL REVENUE', 'Client Account Performance Summary for B0NOMASTR5', 'Harbor Lane Supply - - -', SENTENCE('B0NOMASTR5')]);
    expect(none).not.toContain('PERFORMANCE OVERVIEW');

    expect(t).not.toContain('—');
    expect(t).not.toMatch(/\[bullet|\[summary\]|\{\{/i);
    expect(t).not.toMatch(/NaN|Infinity|#VALUE!|undefined|null/);
    expect(t).not.toContain('Disclaimer');
    expectNoOrphanHeadings(r.pages, [...HEADINGS, 'Client Account Performance Summary for B0SHARED01']);
  });

  it('compare None omits every comparison note', async () => {
    const base = v1Inputs();
    const r = await render(
      v1Inputs({ compare: null, totals: { current: base.totals.current, previous: [] }, coverage: { current: base.coverage.current, previous: [] } }),
      v1Content(false),
      'v1-no-compare.pdf',
    );
    expect(r.text).not.toContain('Note');
    expect(r.text).not.toContain('—');
  });

  it('paints every card: current, previous, change %, arrow and tone colour (overall, then each shown ASIN)', async () => {
    const r = await render(v1Inputs(), v1Content(), 'v1-cards.pdf');
    const events = await paintEvents(r.buf);
    let at = expectCards(events, r.model.overall);
    // Per-ASIN cards, in block order; B0LONGDSC2 hides its cards.
    const shown = r.model.asins.filter((a) => a.asin !== 'B0LONGDSC2');
    for (const a of shown) at = expectCards(events, a.metrics, at);
    // The fixture exercises every case: an inverted metric going up (red), a normal one going up (green), "-".
    const tones = [r.model.overall, ...shown.map((a) => a.metrics)].flatMap((m) =>
      METRIC_CARDS.map((c) => ({ key: c.key, inverted: c.inverted, d: changeDisplay(c.key, m[c.key].change) })),
    );
    expect(tones.some((t) => t.inverted && t.d.arrow === '↑' && t.d.tone === 'bad')).toBe(true);
    expect(tones.some((t) => !t.inverted && t.d.arrow === '↑' && t.d.tone === 'good')).toBe(true);
    // Previous 0 (B0LONGOWN6 had no rows in the comparison period): the change is "-".
    const own = r.model.asins.find((a) => a.asin === 'B0LONGOWN6')!;
    expect(own.metrics.adSpend.previous).toBe(0);
    expect(changeDisplay('adSpend', own.metrics.adSpend.change).text).toBe('-');
  });

  it('a final report re-downloads as the same bytes (creation date = finalizedAt)', async () => {
    const model = computeReport(v1Inputs());
    const finalizedAt = '2026-11-02T10:11:12.000Z';
    const a = await renderToBuffer(<V1ReportDocument model={model} content={v1Content()} finalizedAt={finalizedAt} />);
    await new Promise((res) => setTimeout(res, 1100)); // a second later: the PDF date has 1 s resolution
    const b = await renderToBuffer(<V1ReportDocument model={model} content={v1Content()} finalizedAt={finalizedAt} />);
    expect(Buffer.compare(a, b)).toBe(0);
    expect(a.toString('latin1')).toContain('(D:20261102101112Z)');
  });
});

