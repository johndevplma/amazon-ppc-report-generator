/**
 * Pieces shared by the v1 and v2 report PDFs: page shell with the agency letterhead, headings, sections, title block,
 * comparison note and the orange separator.
 */
import { Document, Image, Page, Text, View } from '@react-pdf/renderer';
import { PLACEHOLDER_RE, type ReportModel, type RichText } from '@shared/reports';
import type { ReactElement, ReactNode } from 'react';
import { RichTextPdf, hasRichText } from './RichTextPdf';
import { branding as defaultBranding } from '@branding';
import type { BrandImage, Branding } from '@/branding/types';
import { COLORS, FONT_FAMILY, PAGE, SIZES, type PdfStyle } from './theme';

/** No ligatures, so text copied or searched in the PDF reads "efficiency", not "efciency". */
export const base: PdfStyle = { fontFamily: FONT_FAMILY, color: COLORS.body, fontFeatureSettings: { liga: false } };

const headingStyle: PdfStyle = {
  ...base,
  fontSize: SIZES.heading,
  fontWeight: 700,
  color: COLORS.heading,
  marginTop: 16,
  marginBottom: 6,
};
/** Dark sub-headings ("Key highlights", note groups, Performance Overview groups), as in the templates. */
const subHeadingStyle: PdfStyle = { ...headingStyle, color: COLORS.body };

/** `tight`: directly under another heading (no extra space above). */
export function Heading({ children, sub, tight }: { children: string; sub?: boolean; tight?: boolean }) {
  const style = sub ? subHeadingStyle : headingStyle;
  return <Text style={tight ? { ...style, marginTop: 4 } : style}>{children}</Text>;
}

/** A heading and its rich text; nothing at all when the text is empty. */
export function Section({ title, value, sub }: { title: string; value: RichText; sub?: boolean }) {
  if (!hasRichText(value)) return null;
  return <RichTextPdf value={value} keepFirstWith={<Heading sub={sub}>{title}</Heading>} />;
}

/** Text without template placeholders ("[additional notes]", "{{asin}}"). */
export function stripPlaceholders(s: string): string {
  return s.replace(new RegExp(PLACEHOLDER_RE.source, 'gi'), '').trim();
}

export function TitleBlock({ model, summary }: { model: ReportModel; summary: RichText }) {
  return (
    <View>
      <Text style={{ ...base, fontSize: SIZES.title, fontWeight: 700, color: COLORS.title, lineHeight: 1.2 }}>
        {model.scope.name.trim() || '-'}
      </Text>
      <Text style={{ ...base, fontSize: SIZES.subtitle, color: COLORS.black, marginTop: 2 }}>Ads Performance Report</Text>
      <Text style={{ ...base, fontSize: SIZES.period, color: COLORS.period, marginTop: 2 }}>{model.periodLabel}</Text>
      {hasRichText(summary) ? (
        <View style={{ marginTop: 18 }}>
          <RichTextPdf value={summary} />
        </View>
      ) : null}
    </View>
  );
}

/** "Note : ..." in italics, with a bold-italic "Note" like the template. Nothing when empty. */
export function ComparisonNote({ text }: { text: string }) {
  const note = text.trim();
  if (!note) return null;
  const m = /^(note)(\s*:[\s\S]*)$/i.exec(note);
  const style: PdfStyle = { ...base, fontSize: SIZES.note, fontStyle: 'italic', marginTop: 9 };
  return (
    <Text style={style}>
      {m ? (
        <>
          <Text style={{ fontWeight: 700 }}>{m[1]}</Text>
          {m[2]}
        </>
      ) : (
        note
      )}
    </Text>
  );
}

export function Separator() {
  return <View style={{ borderBottomWidth: 1.2, borderColor: COLORS.separator, marginTop: 9, marginBottom: 6 }} />;
}

/** Plain letterhead bands when the branding has no images. */
const PLAIN = { header: 56, footer: 30, band: '#2A2D3E', accent: COLORS.heading } as const;

const imageHeight = (img: BrandImage) => (PAGE.width * img.height) / img.width;

/** Letterhead heights for `b` and the page padding that keeps the text clear of it. */
export function letterhead(b: Branding) {
  const header = b.pdfHeader ? imageHeight(b.pdfHeader) : PLAIN.header;
  const footer = b.pdfFooter ? imageHeight(b.pdfFooter) : PLAIN.footer;
  return { header, footer, paddingTop: header + PAGE.gapTop, paddingBottom: footer + PAGE.gapBottom };
}

/** The agency letterhead on every page, edge to edge: the branding's banner images, or plain bands with its name. */
function Letterhead({ branding: b }: { branding: Branding }) {
  const { header, footer } = letterhead(b);
  const top: PdfStyle = { position: 'absolute', top: 0, left: 0, width: PAGE.width, height: header };
  const bottom: PdfStyle = { position: 'absolute', bottom: 0, left: 0, width: PAGE.width, height: footer };
  return (
    <>
      {b.pdfHeader ? (
        <Image fixed src={b.pdfHeader.src} style={top} />
      ) : (
        <View
          fixed
          style={{
            ...top,
            backgroundColor: PLAIN.band,
            borderBottomWidth: 4,
            borderColor: PLAIN.accent,
            justifyContent: 'center',
            paddingHorizontal: PAGE.marginX,
          }}
        >
          <Text style={{ ...base, color: '#FFFFFF', fontSize: 16, fontWeight: 700 }}>{b.agencyName}</Text>
        </View>
      )}
      {b.pdfFooter ? (
        <Image fixed src={b.pdfFooter.src} style={bottom} />
      ) : (
        <View fixed style={{ ...bottom, backgroundColor: PLAIN.band, borderTopWidth: 4, borderColor: PLAIN.accent }} />
      )}
    </>
  );
}

export interface PdfDocOptions {
  /**
   * Final reports: the finalize timestamp. It becomes the PDF creation and modification date (which also seeds the
   * file ID), so re-downloading a final report gives a byte-identical file. Drafts: omit (react-pdf uses now).
   */
  finalizedAt?: string | null;
  /** Defaults to the app's branding (`@branding`). */
  branding?: Branding;
}

/** The fixed creation date of a final report's PDF; undefined for drafts or an unparsable value. */
export function pdfDate(finalizedAt: string | null | undefined): Date | undefined {
  if (!finalizedAt) return undefined;
  const d = new Date(finalizedAt);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** Document + one flowing US Letter page with the agency letterhead on every page. */
export function ReportShell({
  model,
  finalizedAt,
  branding = defaultBranding,
  children,
}: { model: ReportModel; children: ReactNode } & PdfDocOptions): ReactElement {
  const lh = letterhead(branding);
  const title = `${model.scope.name.trim()} - Ads Performance Report (${model.periodLabel})`;
  const date = pdfDate(finalizedAt);
  return (
    <Document
      title={title}
      author={branding.agencyName}
      creator="PPC Report Generator"
      producer="PPC Report Generator"
      language="en-US"
      {...(date ? { creationDate: date, modificationDate: date } : {})}
    >
      <Page
        size={PAGE.size}
        style={{ ...base, paddingTop: lh.paddingTop, paddingBottom: lh.paddingBottom, paddingHorizontal: PAGE.marginX }}
      >
        <Letterhead branding={branding} />
        {children}
      </Page>
    </Document>
  );
}
