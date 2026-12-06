/** Synthetic v1 brand content (no real client data); inputs reuse the v2 sample with type v1_brand. */
import type { ReportInputs, RichText, V1AsinContent, V1Content } from '@shared/reports';
import { defaultComparisonNote, emptyV1Asin, emptyV1Hidden } from '@shared/reports';
import { COMPARE, sampleInputs } from './pdf-fixtures';

/**
 * ASINs: B0LONGDSC2 (everything hidden), B0LONGOWN6 (partial content), B0NEGORG03 (negative
 * organic), B0NOADS004 (no ads), B0NOMASTR5 (no content entry), B0SHARED01 (2 accounts, full).
 */
export function v1Inputs(over: Partial<ReportInputs> = {}): ReportInputs {
  return sampleInputs({ type: 'v1_brand', ...over });
}

const p = (...runs: Array<string | [string]>): RichText[number] => ({
  type: 'p',
  runs: runs.map((r) => (typeof r === 'string' ? { text: r } : { text: r[0], bold: true })),
});
const b = (...runs: Array<string | [string]>): RichText[number] => ({ ...p(...runs), type: 'bullet' });

function full(asin: string): V1AsinContent {
  return {
    summary: [p(`${asin} grew `, ['revenue and units'], ' while ad efficiency softened; campaign structure needs refinement.')],
    sales: [b(['Revenue'], ' rose on stronger organic demand.'), b(['Units Sold'], ' increased versus the previous period.'), b('[bullet points]')],
    advertising: [b(['Ad Spend'], ' increased as reach expanded.'), b(['Ad Revenue'], ' held steady.')],
    efficiency: [b(['ACoS'], ' moved above target.'), b(['ROAS'], ' declined slightly.')],
    traffic: [b(['Impressions'], ' grew strongly.'), b(['CPC'], ' rose modestly.')],
    keyTakeaways: [b('Both accounts contribute revenue; the first carries most ad spend.'), b('Inventory is healthy at the first account.')],
    overallAssessment: [p('Performance improved overall. The next step is to ', ['concentrate spend on proven search terms'], ' and trim overlap between accounts.')],
    immediateFocus: [b(['Harvest proven search terms'], ' into exact campaigns.'), b(['Review non-converting targets'], ' weekly.')],
    hidden: emptyV1Hidden(),
  };
}

export function v1Content(withCompare = true): V1Content {
  const allHidden: V1AsinContent = {
    ...full('B0LONGDSC2'),
    hidden: { metrics: true, performanceOverview: true, accountTable: true, keyTakeaways: true, overallAssessment: true, immediateFocus: true },
  };
  const partial: V1AsinContent = {
    ...emptyV1Asin(),
    summary: [p('[summary]')],
    traffic: [b(['Impressions'], ' were steady while no sales were recorded.')],
    keyTakeaways: [b('[bullet points]')],
  };
  return {
    kind: 'v1',
    overallSummary: [p(['Acme Outdoor generated $12,495.32'], ' in total revenue across six ASINs and two accounts.')],
    comparisonNote: withCompare ? defaultComparisonNote(COMPARE) : '',
    asins: {
      B0LONGDSC2: allHidden,
      B0LONGOWN6: partial,
      B0NEGORG03: { ...full('B0NEGORG03'), immediateFocus: [] },
      B0NOADS004: { ...full('B0NOADS004'), hidden: { ...emptyV1Hidden(), performanceOverview: true } },
      B0SHARED01: full('B0SHARED01'),
    },
  };
}
