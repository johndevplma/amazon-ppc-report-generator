/** Node helpers for the PDF tests: font registration, rendering and text extraction. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { renderToBuffer, type DocumentProps } from '@react-pdf/renderer';
import { METRIC_CARDS, TONE_COLORS, metricCell, type MetricSet } from '@shared/metrics';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { ReactElement } from 'react';
import { expect } from 'vitest';
import { registerPdfFonts, type FontSources } from '@/features/reports/pdf/theme';

const require = createRequire(import.meta.url);
const fontDir = join(dirname(require.resolve('@fontsource/roboto/package.json')), 'files');
const styles = ['400-normal', '400-italic', '700-normal', '700-italic'] as const;
const subset = (s: string) =>
  Object.fromEntries(styles.map((st) => [st, join(fontDir, `roboto-${s}-${st}.woff`)])) as FontSources['latin'];

export function registerNodeFonts() {
  registerPdfFonts({ latin: subset('latin'), 'latin-ext': subset('latin-ext'), symbols: subset('symbols') });
}

/** Renders, optionally writes to $PDF_OUT_DIR/<name>, and extracts per-page text (items joined by spaces). */
export async function renderPdf(element: ReactElement<DocumentProps>, name: string) {
  const buf = await renderToBuffer(element);
  if (process.env.PDF_OUT_DIR) {
    mkdirSync(process.env.PDF_OUT_DIR, { recursive: true });
    writeFileSync(join(process.env.PDF_OUT_DIR, name), buf);
  }
  const doc = await getDocument({ data: new Uint8Array(buf), useSystemFonts: false }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    pages.push(flat(tc.items.map((it) => ('str' in it ? it.str : '')).join(' ')));
  }
  return { buf, pages, text: pages.join(' '), numPages: doc.numPages };
}

export const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Asserts each needle exists after the previous one. */
export function expectInOrder(text: string, needles: string[]) {
  let at = -1;
  for (const n of needles) {
    const i = text.indexOf(n, at + 1);
    expect(i, `"${n}" after position ${at}`).toBeGreaterThan(at);
    at = i;
  }
}

/** Roboto subsets embedded, no standard-font fallback. */
export function expectRobotoEmbedded(buf: Buffer) {
  const raw = buf.toString('latin1');
  expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+Roboto/);
  expect(raw).not.toContain('/BaseFont /Helvetica');
}

/** No page ends with one of `headings` (its content always follows on the same page). */
export function expectNoOrphanHeadings(pages: string[], headings: string[]) {
  for (const p of pages) {
    const body = p.trim();
    for (const h of headings) expect(body.endsWith(h), `page ends with "${h}"`).toBe(false);
  }
}

/** Images painted on each page (pdf.js paintImageXObject operations). */
export async function imagesPerPage(buf: Buffer): Promise<number[]> {
  const doc = await getDocument({ data: new Uint8Array(buf), useSystemFonts: false }).promise;
  const out: number[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const ops = await (await doc.getPage(i)).getOperatorList();
    out.push(ops.fnArray.filter((fn) => fn === OPS.paintImageXObject).length);
  }
  return out;
}

/** What the PDF paints, in order: text runs and filled paths, each with its fill colour ("#rrggbb"). */
export type PaintEvent = { kind: 'text'; text: string; color: string } | { kind: 'path'; color: string };

const FILL_OPS = new Set<number>([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke]);

/** Paint events of every page, in document order (from the pdf.js operator list). */
export async function paintEvents(buf: Buffer): Promise<PaintEvent[]> {
  const doc = await getDocument({ data: new Uint8Array(buf), useSystemFonts: false }).promise;
  const out: PaintEvent[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const ops = await (await doc.getPage(i)).getOperatorList();
    // The fill colour is graphics state: save/restore push and pop it.
    const stack: string[] = [];
    let color = '#000000';
    for (let k = 0; k < ops.fnArray.length; k++) {
      const fn = ops.fnArray[k]!;
      const args = ops.argsArray[k] as unknown[];
      if (fn === OPS.save) stack.push(color);
      else if (fn === OPS.restore) color = stack.pop() ?? color;
      else if (fn === OPS.setFillRGBColor) color = String(args[0]).toLowerCase();
      else if (fn === OPS.showText) {
        const text = (args[0] as Array<{ unicode?: string } | number | null>)
          .map((g) => (g && typeof g === 'object' ? (g.unicode ?? '') : ''))
          .join('');
        out.push({ kind: 'text', text, color });
      } else if (fn === OPS.constructPath && FILL_OPS.has(args[0] as number)) out.push({ kind: 'path', color });
    }
  }
  return out;
}

/**
 * Asserts the 10 metric cards of `metrics` are painted in order from `from`: label, current value, "prev. report",
 * previous value, then (when there is a change) the arrow path and the change percent in the tone colour
 * (inverted metrics: up is red); "-" in black when there is no change. Returns the index after the last card.
 */
export function expectCards(events: PaintEvent[], metrics: MetricSet, from = 0): number {
  let at = from;
  const nextText = () => {
    while (at < events.length && events[at]!.kind !== 'text') at++;
    return events[at++] as Extract<PaintEvent, { kind: 'text' }> | undefined;
  };
  for (const card of METRIC_CARDS) {
    const cell = metricCell(card.key, metrics[card.key]);
    while (at < events.length && !(events[at]!.kind === 'text' && (events[at] as { text: string }).text === card.label)) at++;
    expect(at, `card ${card.label} found`).toBeLessThan(events.length);
    at++;
    expect(nextText()?.text, `${card.label} current`).toBe(cell.current);
    expect(nextText()?.text, `${card.label} label`).toBe('prev. report');
    expect(nextText()?.text, `${card.label} previous`).toBe(cell.previous);
    const tone = TONE_COLORS[cell.change.tone] ?? '#000000';
    const pctStart = at;
    const pct = nextText();
    const pctText = cell.change.arrow ? cell.change.text.replace(/^[↑↓]\s*/, '') : cell.change.text;
    expect(pct?.text, `${card.label} change`).toBe(pctText);
    expect(pct?.color, `${card.label} change colour`).toBe(tone.toLowerCase());
    const arrows = events.slice(pctStart, at - 1).filter((e) => e.kind === 'path');
    if (cell.change.arrow) {
      expect(arrows.map((e) => e.color), `${card.label} arrow colour`).toEqual([tone.toLowerCase()]);
    } else expect(arrows, `${card.label} has no arrow`).toEqual([]);
  }
  return at;
}
