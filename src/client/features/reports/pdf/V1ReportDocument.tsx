/**
 * v1 brand report PDF (agency template "Ads Performance Report - BRAND").
 *
 * Order: title block + overall summary, overall cards, comparison note, separator; then one block
 * per ASIN (model order): "{asin} - {description}", summary, the ASIN's 10 cards, comparison note,
 * PERFORMANCE OVERVIEW (Sales / Advertising / Advertising Efficiency / Traffic Performance),
 * "Client Account Performance Summary for {asin}" + account table + the fixed sentence,
 * Key Takeaways, Overall Assessment, Immediate Focus Moving Forward, separator. No disclaimer.
 *
 * Parts the user hid (`content.asins[asin].hidden`) and empty sections are omitted with their
 * headings. A block's heading, summary and cards stay together, so a block that does not fit
 * starts on the next page.
 */
import { Text, View } from '@react-pdf/renderer';
import {
  PERFORMANCE_OVERVIEW_GROUPS,
  accountTableCells,
  emptyV1Asin,
  type AsinBlock,
  type ReportModel,
  type V1AsinContent,
  type V1Content,
} from '@shared/reports';
import type { ReactElement } from 'react';
import { campaignTableFontSize, campaignTableWidths, headerFontSizeFor, headerTextFor } from './columns';
import { MetricCardsPdf } from './MetricCardsPdf';
import { RichTextPdf, bodyText, cleanRichText, hasRichText } from './RichTextPdf';
import { TablePdf, type TableColumn } from './TablePdf';
import { ComparisonNote, Heading, ReportShell, type PdfDocOptions, Section, Separator, TitleBlock, base, stripPlaceholders } from './common';
import { COLORS, SIZES } from './theme';

/**
 * Column widths in pt (sum 516, spanning x 48-564): Client Account, Inventory, Active Campaigns | campaign types (sheet
 * order) | Total Revenue, Organic Revenue, Ad Revenue. The template's 7 types share 208pt; with more types the fixed
 * columns shrink toward their minimums and the type headers step down in size.
 */
export const V1_TABLE_LAYOUT = {
  total: 516,
  lead: [[57, 50], [48, 40], [53, 48]],
  trail: [[50, 46], [50, 46], [50, 46]],
  typeMin: 17,
  typeMax: 40,
} as const;
const ACCOUNT_TABLE_LEFT = 48;

export function v1Columns(campaignTypes: readonly string[]): TableColumn[] {
  const n = campaignTypes.length;
  const headerFill = (i: number): string => {
    if (i === 0) return COLORS.acctAccountHeader;
    if (i <= 2 + n) return COLORS.acctCampaignHeader;
    if (i === 3 + n) return COLORS.acctTotalRevenueHeader;
    if (i === 4 + n) return COLORS.acctOrganicHeader;
    return COLORS.acctAdRevenueHeader;
  };
  const base = campaignTableFontSize(SIZES.accountTable, n);
  return campaignTableWidths(V1_TABLE_LAYOUT, campaignTypes).map((width, i) => {
    const type = i >= 3 && i < 3 + n ? campaignTypes[i - 3]! : null;
    const headerFontSize = type ? headerFontSizeFor(type, width, base) : undefined;
    return {
      width,
      headerFontSize,
      headerText: type && headerFontSize ? headerTextFor(type, width, headerFontSize) : undefined,
      fill: { header: headerFill(i), total: COLORS.acctTotalRow },
    };
  });
}

function AsinHeading({ block }: { block: AsinBlock }) {
  const desc = stripPlaceholders(block.description);
  return (
    <Text style={{ ...base, fontSize: SIZES.asinHeading, lineHeight: 1.25, color: COLORS.body, marginTop: 14, marginBottom: 8 }}>
      {desc ? `${block.asin} - ${desc}` : block.asin}
    </Text>
  );
}

/** Heading, summary, cards and note in one unbreakable group (the summary's later paragraphs may flow). */
function BlockIntro({ block, ac, note }: { block: AsinBlock; ac: V1AsinContent; note: string }) {
  const summary = cleanRichText(ac.summary);
  if (ac.hidden.metrics) {
    // No cards: keep the heading with the summary's first block only.
    return summary.length > 0 ? (
      <RichTextPdf value={summary} keepFirstWith={<AsinHeading block={block} />} />
    ) : (
      <AsinHeading block={block} />
    );
  }
  return (
    <View wrap={false}>
      <AsinHeading block={block} />
      {summary.length > 0 ? <RichTextPdf value={summary} /> : null}
      <View style={{ marginTop: summary.length > 0 ? 14 : 4 }}>
        <MetricCardsPdf metrics={block.metrics} />
      </View>
      <ComparisonNote text={note} />
    </View>
  );
}

function PerformanceOverview({ ac }: { ac: V1AsinContent }) {
  if (ac.hidden.performanceOverview) return null;
  const groups = PERFORMANCE_OVERVIEW_GROUPS.filter((g) => hasRichText(ac[g.key]));
  if (groups.length === 0) return null;
  const [first, ...rest] = groups;
  return (
    <View>
      <RichTextPdf
        value={ac[first!.key]}
        keepFirstWith={
          <View>
            <Heading>PERFORMANCE OVERVIEW</Heading>
            <Heading sub tight>
              {first!.heading}
            </Heading>
          </View>
        }
      />
      {rest.map((g) => (
        <Section key={g.key} title={g.heading} value={ac[g.key]} sub />
      ))}
    </View>
  );
}

function AccountTable({ block, periodLabel, campaignTypes }: { block: AsinBlock; periodLabel: string; campaignTypes: readonly string[] }) {
  const t = accountTableCells({ campaignTypes: [...campaignTypes] }, block.accounts);
  return (
    <>
      {/* A fragment, so minPresenceAhead sees the page's earlier children and the heading moves
          with the table header and first row. */}
      <View wrap={false} minPresenceAhead={70}>
        <Heading>{`Client Account Performance Summary for ${block.asin}`}</Heading>
      </View>
      <TablePdf
        columns={v1Columns(campaignTypes)}
        header={t.header}
        rows={t.rows}
        total={t.total}
        fontSize={campaignTableFontSize(SIZES.accountTable, campaignTypes.length)}
        left={ACCOUNT_TABLE_LEFT}
      />
      <Text style={{ ...bodyText, marginTop: 12 }}>
        {`The table above shows the campaign summary and sales data for ${block.asin} for the ${periodLabel} reporting period across all accounts with active advertising campaigns.`}
      </Text>
    </>
  );
}

/** One ASIN block; a fragment so its parts are page-level siblings (needed for page-break hints). */
function AsinBlockPdf({ block, ac, model, note }: { block: AsinBlock; ac: V1AsinContent; model: ReportModel; note: string }) {
  return (
    <>
      <BlockIntro block={block} ac={ac} note={note} />
      <PerformanceOverview ac={ac} />
      {ac.hidden.accountTable ? null : <AccountTable block={block} periodLabel={model.periodLabel} campaignTypes={model.campaignTypes} />}
      {ac.hidden.keyTakeaways ? null : <Section title="Key Takeaways" value={ac.keyTakeaways} />}
      {ac.hidden.overallAssessment ? null : <Section title="Overall Assessment" value={ac.overallAssessment} />}
      {ac.hidden.immediateFocus ? null : <Section title="Immediate Focus Moving Forward" value={ac.immediateFocus} />}
      <Separator />
    </>
  );
}

export function V1ReportDocument({
  model,
  content,
  finalizedAt,
  branding,
}: { model: ReportModel; content: V1Content } & PdfDocOptions): ReactElement {
  return (
    <ReportShell model={model} finalizedAt={finalizedAt} branding={branding}>
      <TitleBlock model={model} summary={content.overallSummary} />
      <View style={{ marginTop: 18 }}>
        <MetricCardsPdf metrics={model.overall} />
      </View>
      <ComparisonNote text={content.comparisonNote} />
      <Separator />
      {model.asins.map((block) => (
        <AsinBlockPdf
          key={block.asin}
          block={block}
          ac={content.asins[block.asin] ?? emptyV1Asin()}
          model={model}
          note={content.comparisonNote}
        />
      ))}
    </ReportShell>
  );
}
