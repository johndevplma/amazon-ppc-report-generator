import { describe, expect, it } from 'vitest';
import {
  V2_DISCLAIMER,
  computeReport,
  emptyContent,
  emptySections,
  isRichTextEmpty,
  normalizeContent,
  type RichText,
} from '@shared/reports';
import { COMPARE, inputs, listing } from './helpers';

const text = (s: string): RichText => [{ type: 'bullet', runs: [{ text: s }] }];

describe('rich text', () => {
  it('treats whitespace and template placeholders as empty', () => {
    expect(isRichTextEmpty([])).toBe(true);
    expect(isRichTextEmpty([{ type: 'p', runs: [{ text: '  ' }] }])).toBe(true);
    expect(isRichTextEmpty(text('[bullet points]'))).toBe(true);
    expect(isRichTextEmpty(text('{{asin}}'))).toBe(true);
    expect(isRichTextEmpty(text('Sales grew'))).toBe(false);
  });
});

describe('emptyContent / normalizeContent', () => {
  it('pre-fills the comparison note (space before the colon) or leaves it empty for None', () => {
    expect(emptyContent('v2_brand', COMPARE).comparisonNote).toBe(
      'Note : Current data is compared against the previous report period: Oct 2, 2026 - Oct 15, 2026',
    );
    expect(emptyContent('v2_store', null).comparisonNote).toBe('');
    expect(emptyContent('v1_brand').kind).toBe('v1');
  });

  it('coerces untrusted JSON', () => {
    expect(normalizeContent('v2_brand', null)).toEqual(emptyContent('v2_brand'));
    expect(normalizeContent('v2_brand', 'garbage', COMPARE).comparisonNote).toContain('Oct 2, 2026');
    const c = normalizeContent('v2_store', {
      overallSummary: [{ type: 'weird', runs: [{ text: 'Hi', bold: 'yes' }, { nope: 1 }] }, 5],
      performanceReview: 'line 1\n\nline 2',
      additionalNotes: [{ heading: 'A', body: [] }, { id: 'x', heading: 3 }, 'bad'],
      comparisonNote: 'Custom',
    });
    expect(c.overallSummary).toEqual([{ type: 'p', runs: [{ text: 'Hi' }] }]);
    expect(c.performanceReview).toHaveLength(2);
    expect(c.additionalNotes).toEqual([
      { id: 'note-1', heading: 'A', body: [] },
      { id: 'x', heading: '', body: [] },
    ]);
    expect(c.comparisonNote).toBe('Custom');
    const v1 = normalizeContent('v1_brand', { asins: { b0a: { summary: [], hidden: { metrics: true, bogus: true } } } });
    expect(v1.asins.B0A!.hidden).toEqual({
      metrics: true,
      performanceOverview: false,
      accountTable: false,
      keyTakeaways: false,
      overallAssessment: false,
      immediateFocus: false,
    });
  });
});

describe('emptySections', () => {
  it('v2 lists every empty section in order', () => {
    const model = computeReport(inputs({ listings: [listing({ accountId: 1, asin: 'B0A' })] }));
    const c = emptyContent('v2_brand', COMPARE);
    expect(emptySections('v2_brand', c, model)).toEqual([
      'Overall summary',
      'Performance Review',
      'Areas to Address',
      'Key highlights',
      'Overall Assessment',
      'Immediate Focus Moving Forward',
    ]);
    c.overallSummary = text('Done');
    c.performanceReview = text('[bullet points]');
    c.additionalNotes = [{ id: 'n1', heading: '', body: text('x') }];
    c.comparisonNote = '';
    const s = emptySections('v2_brand', c, model);
    expect(s).toContain('Performance Review');
    expect(s).toContain('Comparison note');
    expect(s).toContain('Additional note 1: heading');
    expect(s).not.toContain('Overall summary');
  });

  it('v1 skips hidden sub-sections', () => {
    const model = computeReport(inputs({ type: 'v1_brand', listings: [listing({ accountId: 1, asin: 'B0A' })] }));
    const c = emptyContent('v1_brand', COMPARE);
    expect(emptySections('v1_brand', c, model)).toEqual([
      'Overall summary',
      'B0A: Summary',
      'B0A: Sales Performance',
      'B0A: Advertising Performance',
      'B0A: Advertising Efficiency',
      'B0A: Traffic Performance',
      'B0A: Key Takeaways',
      'B0A: Overall Assessment',
      'B0A: Immediate Focus Moving Forward',
    ]);
    c.overallSummary = text('ok');
    c.asins.B0A = {
      ...normalizeContent('v1_brand', {}).asins.B0A!,
      summary: text('s'),
      sales: [],
      advertising: [],
      efficiency: [],
      traffic: [],
      keyTakeaways: text('k'),
      overallAssessment: [],
      immediateFocus: text('f'),
      hidden: { metrics: false, performanceOverview: true, accountTable: false, keyTakeaways: false, overallAssessment: true, immediateFocus: false },
    };
    expect(emptySections('v1_brand', c, model)).toEqual([]);
  });
});

it('disclaimer text is exact', () => {
  expect(V2_DISCLAIMER).toBe(
    'This assessment is based on the current marketplace conditions and Buy Box status observed during the reporting period. Advertising performance is also influenced by factors such as keyword competitiveness, bidding strategy, listing quality, customer reviews, inventory availability, and overall market demand.',
  );
});
