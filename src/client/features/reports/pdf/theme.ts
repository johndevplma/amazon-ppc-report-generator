/**
 * Report PDF look (agency templates, see DESIGN.md "Reports (PDF)") and font registration.
 *
 * Fonts: Roboto from @fontsource/roboto (WOFF; react-pdf cannot read WOFF2). Fontsource splits
 * Roboto into unicode subsets, so each style registers three families used as a fallback chain:
 * latin, latin-ext (names like "Łódź"), symbols. Roboto has no arrows (↑ ↓): the change arrows are
 * drawn as SVG (see MetricCardsPdf), and the bullet "●" is drawn as an SVG circle (RichTextPdf).
 */
import { Font, type Styles } from '@react-pdf/renderer';

export type PdfStyle = Styles[string];

export const COLORS = {
  title: '#0D4DB0',
  period: '#666666',
  body: '#2D2C25',
  black: '#000000',
  heading: '#F7931E',
  separator: '#FF9900',
  disclaimer: '#FF0000',
  cardGreen: '#D9EAD3',
  cardPurple: '#D9D2E9',
  tableHeader: '#D0E0E3',
  tableSalesHeader: '#B6D7A8',
  tableSalesBody: '#D9EAD3',
  tableTotal: '#FFF2CC',
  border: '#000000',
  /** v1 account table fills. */
  acctAccountHeader: '#FFF2CC',
  acctCampaignHeader: '#FCE5CD',
  acctTotalRevenueHeader: '#FFF2CC',
  acctOrganicHeader: '#D9D2E9',
  acctAdRevenueHeader: '#F9CB9C',
  acctTotalRow: '#CFE2F3',
} as const;

/**
 * US Letter 612x792pt, 1in side margins like the templates. The agency letterhead runs edge to edge at the top and
 * bottom of every page (see `letterhead` in common.tsx); the text starts and stops clear of it.
 */
export const PAGE = {
  size: 'LETTER' as const,
  marginX: 72,
  /** Space between the header band and the text, and between the text and the footer band. */
  gapTop: 45,
  gapBottom: 35,
  width: 612,
  /** The v2 ASIN table spans ~40-575pt, wider than the text column (72-540pt). */
  tableLeft: 40,
  tableRight: 575,
};

export const SIZES = {
  title: 26,
  subtitle: 14,
  period: 11,
  body: 11,
  bodyLineHeight: 15 / 11,
  heading: 12,
  note: 9.5,
  disclaimer: 10,
  table: 8,
  /** v1 account table (13 columns, fewer than v2's 16). */
  accountTable: 9,
  /** v1 per-ASIN heading "{asin} - {description}" (regular weight in the template). */
  asinHeading: 20,
  /** Bullet glyph centre at x=90, text at x=108 (page coordinates). */
  bulletIndent: 18,
  bulletTextIndent: 36,
};

/** Font family chain: latin, then latin-ext, then symbols. */
export const FONT_FAMILY: string[] = ['Roboto', 'RobotoExt', 'RobotoSymbols'];

type Style = '400-normal' | '400-italic' | '700-normal' | '700-italic';
type Subset = 'latin' | 'latin-ext' | 'symbols';
export type FontSources = Record<Subset, Record<Style, string>>;

const FAMILY: Record<Subset, string> = { latin: 'Roboto', 'latin-ext': 'RobotoExt', symbols: 'RobotoSymbols' };

let registered = false;

/** Registers the Roboto subsets (once) and disables hyphenation. `sources` are URLs or file paths. */
export function registerPdfFonts(sources: FontSources): void {
  if (registered) return;
  registered = true;
  for (const subset of Object.keys(FAMILY) as Subset[]) {
    const s = sources[subset];
    Font.register({
      family: FAMILY[subset],
      fonts: [
        { src: s['400-normal'], fontWeight: 400, fontStyle: 'normal' },
        { src: s['400-italic'], fontWeight: 400, fontStyle: 'italic' },
        { src: s['700-normal'], fontWeight: 700, fontStyle: 'normal' },
        { src: s['700-italic'], fontWeight: 700, fontStyle: 'italic' },
      ],
    });
  }
  Font.registerHyphenationCallback(hyphenationCallback);
}

/**
 * No hyphenation: words stay whole. Only a word too long for any narrow table cell (e.g. a Buy Box
 * owner name without spaces) gets break points, so it wraps instead of overflowing the cell.
 */
export function hyphenationCallback(word: string): string[] {
  if (word.length <= 14) return [word];
  const parts: string[] = [];
  for (let i = 0; i < word.length; i += 8) parts.push(word.slice(i, i + 8));
  return parts;
}
