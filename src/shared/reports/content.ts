/**
 * Insight text of a report (stored as JSON in `reports.content`). Rich text is bold + bullets only.
 *
 * - `emptyContent(type, compare)` is a fresh draft: every text empty (no "[bullet points]"-style
 *   placeholders are ever stored), the comparison note pre-filled.
 * - `normalizeContent(type, raw, compare)` coerces stored/untrusted JSON into a valid shape, keeping
 *   whatever is valid and filling the rest from `emptyContent`.
 * - `emptySections(type, content, model)` lists the visible sections that are still empty, so the
 *   PDF step can warn before generating. Template placeholders ("[bullet points]", "{{asin}}", ...)
 *   count as empty, so they can never leak into a PDF unnoticed.
 */
import { formatPeriod } from '../format';
import type { ReportModel } from './compute';
import type { ReportPeriodRef, ReportType } from './inputs';

export interface RichRun {
  text: string;
  bold?: boolean;
}
export interface RichBlock {
  type: 'p' | 'bullet';
  runs: RichRun[];
}
export type RichText = RichBlock[];

/** Template hints from the old Docs templates, plus any leftover {{placeholder}}. */
export const PLACEHOLDER_RE =
  /\[(?:bullet points?|insert overall assessment|overall summary|summary|additional notes)\]|\{\{[^}]*\}\}/gi;

/** Plain text of a rich text (blocks joined by newlines). */
export function richTextToPlain(rt: RichText): string {
  return rt.map((b) => b.runs.map((r) => r.text).join('')).join('\n');
}

/** True when there is no visible text (whitespace and template placeholders do not count). */
export function isRichTextEmpty(rt: RichText | null | undefined): boolean {
  if (!rt) return true;
  return richTextToPlain(rt).replace(PLACEHOLDER_RE, '').trim() === '';
}

/** True when the text still contains a template placeholder such as "[bullet points]". */
export function hasPlaceholder(rt: RichText | null | undefined): boolean {
  if (!rt) return false;
  return new RegExp(PLACEHOLDER_RE.source, 'i').test(richTextToPlain(rt));
}

/** Fixed v2 disclaimer body, rendered after a bold red (#FF0000) "Disclaimer:" label. */
export const DISCLAIMER_LABEL = 'Disclaimer:';
export const V2_DISCLAIMER =
  'This assessment is based on the current marketplace conditions and Buy Box status observed during the reporting period. Advertising performance is also influenced by factors such as keyword competitiveness, bidding strategy, listing quality, customer reviews, inventory availability, and overall market demand.';

/** Default comparison note (note the space before the colon). Empty when compare is None. */
export function defaultComparisonNote(compare: Pick<ReportPeriodRef, 'start' | 'end'> | null | undefined): string {
  return compare ? `Note : Current data is compared against the previous report period: ${formatPeriod(compare.start, compare.end)}` : '';
}

export interface AdditionalNote {
  id: string;
  heading: string;
  body: RichText;
}

/** v2 brand and v2 store content. */
export interface V2Content {
  kind: 'v2';
  overallSummary: RichText;
  /** Editable; rendered under the cards. Empty string = no note. */
  comparisonNote: string;
  performanceReview: RichText;
  areasToAddress: RichText;
  keyHighlights: RichText;
  additionalNotes: AdditionalNote[];
  overallAssessment: RichText;
  immediateFocus: RichText;
}

/** Sub-sections of a v1 ASIN block the user can hide. */
export interface V1Hidden {
  metrics: boolean;
  performanceOverview: boolean;
  accountTable: boolean;
  keyTakeaways: boolean;
  overallAssessment: boolean;
  immediateFocus: boolean;
}
export const V1_HIDDEN_KEYS = [
  'metrics',
  'performanceOverview',
  'accountTable',
  'keyTakeaways',
  'overallAssessment',
  'immediateFocus',
] as const satisfies ReadonlyArray<keyof V1Hidden>;

export interface V1AsinContent {
  summary: RichText;
  /** Performance Overview groups. */
  sales: RichText;
  advertising: RichText;
  efficiency: RichText;
  traffic: RichText;
  keyTakeaways: RichText;
  overallAssessment: RichText;
  immediateFocus: RichText;
  hidden: V1Hidden;
}

/** The four Performance Overview groups, in order, with their exact sub-headings. */
export const PERFORMANCE_OVERVIEW_GROUPS = [
  { key: 'sales', heading: 'Sales Performance' },
  { key: 'advertising', heading: 'Advertising Performance' },
  { key: 'efficiency', heading: 'Advertising Efficiency' },
  { key: 'traffic', heading: 'Traffic Performance' },
] as const satisfies ReadonlyArray<{ key: keyof V1AsinContent; heading: string }>;

export interface V1Content {
  kind: 'v1';
  overallSummary: RichText;
  /** Editable; rendered under the overall cards and under each ASIN's cards. */
  comparisonNote: string;
  /** Keyed by uppercase ASIN. A missing key reads as `emptyV1Asin()`. */
  asins: Record<string, V1AsinContent>;
}

export type ReportContent = V1Content | V2Content;
export type ContentFor<T extends ReportType> = T extends 'v1_brand' ? V1Content : V2Content;

export function emptyV1Hidden(): V1Hidden {
  return {
    metrics: false,
    performanceOverview: false,
    accountTable: false,
    keyTakeaways: false,
    overallAssessment: false,
    immediateFocus: false,
  };
}

export function emptyV1Asin(): V1AsinContent {
  return {
    summary: [],
    sales: [],
    advertising: [],
    efficiency: [],
    traffic: [],
    keyTakeaways: [],
    overallAssessment: [],
    immediateFocus: [],
    hidden: emptyV1Hidden(),
  };
}

export function emptyContent<T extends ReportType>(
  type: T,
  compare?: Pick<ReportPeriodRef, 'start' | 'end'> | null,
): ContentFor<T>;
export function emptyContent(type: ReportType, compare?: Pick<ReportPeriodRef, 'start' | 'end'> | null): ReportContent {
  const comparisonNote = defaultComparisonNote(compare);
  if (type === 'v1_brand') return { kind: 'v1', overallSummary: [], comparisonNote, asins: {} };
  return {
    kind: 'v2',
    overallSummary: [],
    comparisonNote,
    performanceReview: [],
    areasToAddress: [],
    keyHighlights: [],
    additionalNotes: [],
    overallAssessment: [],
    immediateFocus: [],
  };
}

// ---------------------------------------------------------------- normalize

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Coerce anything into RichText: a plain string becomes paragraphs; invalid parts are dropped. */
export function normalizeRichText(v: unknown): RichText {
  if (typeof v === 'string') {
    return v
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => ({ type: 'p', runs: [{ text: line }] }));
  }
  if (!Array.isArray(v)) return [];
  const out: RichText = [];
  for (const b of v) {
    if (!isObj(b) || !Array.isArray(b.runs)) continue;
    const runs: RichRun[] = [];
    for (const r of b.runs) {
      if (!isObj(r) || typeof r.text !== 'string') continue;
      runs.push(r.bold === true ? { text: r.text, bold: true } : { text: r.text });
    }
    out.push({ type: b.type === 'bullet' ? 'bullet' : 'p', runs });
  }
  return out;
}

function normalizeV1Asin(v: unknown): V1AsinContent {
  const out = emptyV1Asin();
  if (!isObj(v)) return out;
  for (const k of [
    'summary',
    'sales',
    'advertising',
    'efficiency',
    'traffic',
    'keyTakeaways',
    'overallAssessment',
    'immediateFocus',
  ] as const) {
    out[k] = normalizeRichText(v[k]);
  }
  const hidden = isObj(v.hidden) ? v.hidden : {};
  for (const k of V1_HIDDEN_KEYS) out.hidden[k] = hidden[k] === true;
  return out;
}

export function normalizeContent<T extends ReportType>(
  type: T,
  raw: unknown,
  compare?: Pick<ReportPeriodRef, 'start' | 'end'> | null,
): ContentFor<T>;
export function normalizeContent(
  type: ReportType,
  raw: unknown,
  compare?: Pick<ReportPeriodRef, 'start' | 'end'> | null,
): ReportContent {
  const obj = isObj(raw) ? raw : {};
  const note = typeof obj.comparisonNote === 'string' ? obj.comparisonNote : defaultComparisonNote(compare);
  if (type === 'v1_brand') {
    const asins: Record<string, V1AsinContent> = {};
    if (isObj(obj.asins)) {
      for (const [asin, v] of Object.entries(obj.asins)) asins[asin.trim().toUpperCase()] = normalizeV1Asin(v);
    }
    return { kind: 'v1', overallSummary: normalizeRichText(obj.overallSummary), comparisonNote: note, asins };
  }
  const notes: AdditionalNote[] = [];
  if (Array.isArray(obj.additionalNotes)) {
    const seen = new Set<string>();
    obj.additionalNotes.forEach((n, i) => {
      if (!isObj(n)) return;
      let id = typeof n.id === 'string' && n.id ? n.id : `note-${i + 1}`;
      while (seen.has(id)) id = `${id}-${i + 1}`;
      seen.add(id);
      notes.push({ id, heading: typeof n.heading === 'string' ? n.heading : '', body: normalizeRichText(n.body) });
    });
  }
  return {
    kind: 'v2',
    overallSummary: normalizeRichText(obj.overallSummary),
    comparisonNote: note,
    performanceReview: normalizeRichText(obj.performanceReview),
    areasToAddress: normalizeRichText(obj.areasToAddress),
    keyHighlights: normalizeRichText(obj.keyHighlights),
    additionalNotes: notes,
    overallAssessment: normalizeRichText(obj.overallAssessment),
    immediateFocus: normalizeRichText(obj.immediateFocus),
  };
}

// ---------------------------------------------------------------- empty sections

/**
 * Human names of visible sections that are still empty (or hold only template placeholders), in
 * document order. An empty comparison note is listed too ("Comparison note"), since it renders nothing.
 */
export function emptySections(type: ReportType, content: ReportContent, model: ReportModel): string[] {
  const out: string[] = [];
  const check = (name: string, rt: RichText) => {
    if (isRichTextEmpty(rt)) out.push(name);
  };
  const c = normalizeContent(type, content);
  check('Overall summary', c.overallSummary);
  if (c.comparisonNote.trim() === '') out.push('Comparison note');

  if (c.kind === 'v2') {
    check('Performance Review', c.performanceReview);
    check('Areas to Address', c.areasToAddress);
    check('Key highlights', c.keyHighlights);
    c.additionalNotes.forEach((n, i) => {
      const name = n.heading.trim() ? `Additional note "${n.heading.trim()}"` : `Additional note ${i + 1}`;
      if (!n.heading.trim()) out.push(`${name}: heading`);
      check(name, n.body);
    });
    check('Overall Assessment', c.overallAssessment);
    check('Immediate Focus Moving Forward', c.immediateFocus);
    return out;
  }

  for (const a of model.asins) {
    const ac = c.asins[a.asin] ?? emptyV1Asin();
    check(`${a.asin}: Summary`, ac.summary);
    if (!ac.hidden.performanceOverview) {
      for (const g of PERFORMANCE_OVERVIEW_GROUPS) check(`${a.asin}: ${g.heading}`, ac[g.key]);
    }
    if (!ac.hidden.keyTakeaways) check(`${a.asin}: Key Takeaways`, ac.keyTakeaways);
    if (!ac.hidden.overallAssessment) check(`${a.asin}: Overall Assessment`, ac.overallAssessment);
    if (!ac.hidden.immediateFocus) check(`${a.asin}: Immediate Focus Moving Forward`, ac.immediateFocus);
  }
  return out;
}
