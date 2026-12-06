/**
 * v2 brand / v2 store report PDF (agency template "v2 Ads Performance Report"). Both layouts are
 * identical except the title, which is the scope name (brand or store).
 *
 * Order: title block + overall summary, 10 cards, comparison note, orange separator,
 * PERFORMANCE REVIEW, AREAS TO ADDRESS, ADDITIONAL NOTES + ASIN table, Key highlights, additional
 * note groups, Overall Assessment, Immediate Focus Moving Forward, disclaimer.
 * Empty sections (and their headings) are skipped; placeholders never print.
 */
import { Text, View } from '@react-pdf/renderer';
import { DISCLAIMER_LABEL, V2_DISCLAIMER, asinTableCells, type ReportModel, type V2Content } from '@shared/reports';
import type { ReactElement } from 'react';
import { campaignTableFontSize, campaignTableWidths, headerFontSizeFor, headerTextFor } from './columns';
import { MetricCardsPdf } from './MetricCardsPdf';
import { RichTextPdf, bodyText, hasRichText } from './RichTextPdf';
import { TablePdf, type TableColumn } from './TablePdf';
import { ComparisonNote, Heading, ReportShell, type PdfDocOptions, Section, Separator, TitleBlock, stripPlaceholders } from './common';
import { COLORS, PAGE, SIZES } from './theme';

/**
 * Column widths in pt (sum 535, spanning x 40-575): ASIN, Inventory, Active Campaigns | campaign types (sheet order) |
 * Units Sold, Total Revenue, No. of Sellers, Current Buy Box Owner, Buy Box Price, Our Price.
 * The template's 7 types share 151pt; with more types the fixed columns shrink toward their minimums (each keeps its
 * longest value on one line) and the type headers step down in size.
 */
export const V2_TABLE_LAYOUT = {
  total: 535,
  lead: [[58, 52], [40, 34], [46, 42]],
  trail: [[27, 24], [52, 46], [30, 26], [57, 46], [38, 36], [36, 36]],
  typeMin: 15,
  typeMax: 34,
} as const;

export function v2Columns(campaignTypes: readonly string[]): TableColumn[] {
  const n = campaignTypes.length;
  const base = campaignTableFontSize(SIZES.table, n);
  // Units Sold and Total Revenue get the green fills.
  const sales = new Set([3 + n, 4 + n]);
  return campaignTableWidths(V2_TABLE_LAYOUT, campaignTypes).map((width, i): TableColumn => {
    const type = i >= 3 && i < 3 + n ? campaignTypes[i - 3]! : null;
    const headerFontSize = type ? headerFontSizeFor(type, width, base) : undefined;
    const headerText = type && headerFontSize ? headerTextFor(type, width, headerFontSize) : undefined;
    return sales.has(i)
      ? { width, fill: { header: COLORS.tableSalesHeader, body: COLORS.tableSalesBody, total: COLORS.tableSalesHeader } }
      : { width, headerFontSize, headerText, fill: { header: COLORS.tableHeader, total: COLORS.tableTotal } };
  });
}

function AdditionalNotes({ model }: { model: ReportModel }) {
  const t = asinTableCells(model);
  return (
    <>
      {/* Heading + intro move to the next page unless the table header and a first row fit below
          (a fragment, so minPresenceAhead sees the page's earlier children). */}
      <View wrap={false} minPresenceAhead={90}>
        <Heading>ADDITIONAL NOTES</Heading>
        <Text style={bodyText}>ASINs with corresponding running campaigns and sales data:</Text>
      </View>
      <TablePdf
        columns={v2Columns(model.campaignTypes)}
        header={t.header}
        rows={t.rows}
        total={t.total}
        fontSize={campaignTableFontSize(SIZES.table, model.campaignTypes.length)}
        left={PAGE.tableLeft}
      />
    </>
  );
}

function Disclaimer() {
  return (
    <Text style={{ ...bodyText, fontSize: SIZES.disclaimer, lineHeight: 1.35, marginTop: 28 }} wrap={false}>
      <Text style={{ color: COLORS.disclaimer, fontWeight: 700 }}>{DISCLAIMER_LABEL}</Text> {V2_DISCLAIMER}
    </Text>
  );
}

export function V2ReportDocument({
  model,
  content,
  finalizedAt,
  branding,
}: { model: ReportModel; content: V2Content } & PdfDocOptions): ReactElement {
  return (
    <ReportShell model={model} finalizedAt={finalizedAt} branding={branding}>
      <TitleBlock model={model} summary={content.overallSummary} />
      <View style={{ marginTop: 18 }}>
        <MetricCardsPdf metrics={model.overall} />
      </View>
      <ComparisonNote text={content.comparisonNote} />
      <Separator />

      <Section title="PERFORMANCE REVIEW" value={content.performanceReview} />
      <Section title="AREAS TO ADDRESS" value={content.areasToAddress} />
      <AdditionalNotes model={model} />
      <View style={{ height: 8 }} />
      <Section title="Key highlights" value={content.keyHighlights} sub />
      {content.additionalNotes.map((n) =>
        stripPlaceholders(n.heading) ? (
          <Section key={n.id} title={stripPlaceholders(n.heading)} value={n.body} sub />
        ) : hasRichText(n.body) ? (
          <View key={n.id} style={{ marginTop: 12 }}>
            <RichTextPdf value={n.body} />
          </View>
        ) : null,
      )}
      <Section title="Overall Assessment" value={content.overallAssessment} />
      <Section title="Immediate Focus Moving Forward" value={content.immediateFocus} />
      <Disclaimer />
    </ReportShell>
  );
}
