/**
 * Column widths for the PDF tables whose campaign-type columns come from the sheet (any count, designed for up to 10).
 *
 * The fixed columns keep the template's widths; the campaign-type columns share the template's budget for them,
 * weighted by header length (short codes like "BR" stay narrow, "Catch All Auto" gets more). With many types each
 * type column has a floor and the fixed columns shrink proportionally; with few types the fixed columns absorb the
 * spare room. The widths always add up to `total`, so the table spans the same page width.
 */
export interface CampaignTableLayout {
  /** Table width in pt. */
  total: number;
  /** Fixed columns before the campaign types: template width and the narrowest it may get. */
  lead: readonly (readonly [width: number, min: number])[];
  /** Fixed columns after the campaign types. */
  trail: readonly (readonly [width: number, min: number])[];
  /** A type column never gets narrower than this (pt), nor narrower than its longest header word needs at 6pt. */
  typeMin: number;
  /** ... nor wider than this. */
  typeMax: number;
}

/** Longest word of a header (headers wrap between words, never inside one). */
export const longestWord = (header: string) => Math.max(1, ...header.trim().split(/\s+/).map((w) => w.length));

/** Width weight: driven by the longest word, so "Catch All Auto" (5) is close to "PAT" and "Retargeting" is wide. */
const weight = (header: string) => 10 + 2 * Math.min(longestWord(header), 12);

const CELL_PAD = 2.5;

/** Approximate Roboto Bold width of a word in em: capitals and digits ~0.66, other letters ~0.55. */
export function wordEm(word: string): number {
  let em = 0;
  for (const c of word) em += /[A-Z0-9MW]/.test(c) ? 0.66 : /[mw]/.test(c) ? 0.8 : 0.55;
  return em;
}

/** Width in em of a header's widest word (headers wrap between words, never inside one). */
const widestWordEm = (header: string) => Math.max(0.6, ...header.trim().split(/\s+/).map(wordEm));

/**
 * Header font size that keeps `header`'s longest word on one line in a `width`pt column: the table's size when it fits,
 * else smaller, down to 5pt.
 */
export function headerFontSizeFor(header: string, width: number, base: number): number {
  const fit = (width - CELL_PAD) / widestWordEm(header);
  return Math.max(5, Math.min(base, Math.floor(fit * 4) / 4));
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * Widths that fill the table:
 * 1. Each type column gets its share of the template's type budget by weight, between its floor (typeMin, or its
 *    longest header word at 6pt) and typeMax.
 * 2. When that leaves the fixed columns less than their minimums, the type columns give way instead: first down to
 *    their floors, then the floors drop toward typeMin, and only when even typeMin does not fit do they share what is
 *    left evenly (their headers then shrink and, as a last resort, break inside words: `headerTextFor`).
 * 3. The fixed columns take the rest, scaled from their template widths and never below their minimums.
 */
export function campaignTableWidths(layout: CampaignTableLayout, types: readonly string[]): number[] {
  const { total, lead, trail, typeMin, typeMax } = layout;
  const fixed = [...lead, ...trail];
  const fixedSum = sum(fixed.map(([w]) => w));
  const fixedMin = sum(fixed.map(([, m]) => m));
  const budget = Math.max(0, total - fixedSum);

  const weights = types.map(weight);
  const wSum = sum(weights);
  const floors = types.map((t) => Math.min(typeMax, Math.max(typeMin, widestWordEm(t) * 6 + CELL_PAD)));
  let typeWidths = types.map((_, i) => Math.max(floors[i]!, Math.min(typeMax, (budget * weights[i]!) / wSum)));

  const avail = Math.max(0, total - fixedMin);
  const ideal = sum(typeWidths);
  if (ideal > avail) typeWidths = squeezeTypes(typeWidths, floors, typeMin, avail);

  const fixedWidths = fillFixed(fixed, total - sum(typeWidths));
  const widths = [...fixedWidths.slice(0, lead.length), ...typeWidths, ...fixedWidths.slice(lead.length)].map(
    (w) => Math.floor(w * 100) / 100,
  );
  // Rounding (always down, so at most +0.01 per column) goes to the widest column, which is never at a minimum.
  if (widths.length) {
    const drift = Math.round((total - sum(widths)) * 100) / 100;
    const widest = widths.indexOf(Math.max(...widths));
    widths[widest] = Math.round((widths[widest]! + drift) * 100) / 100;
  }
  return widths;
}

/** Shrinks type widths so they add up to `avail` (less than their current sum). */
function squeezeTypes(widths: number[], floors: number[], typeMin: number, avail: number): number[] {
  const n = widths.length;
  const current = sum(widths);
  const floorSum = sum(floors);
  if (floorSum <= avail) {
    // Down toward the floors, each in proportion to its room above its floor.
    const s = current > floorSum ? (avail - floorSum) / (current - floorSum) : 0;
    return widths.map((w, i) => floors[i]! + (w - floors[i]!) * s);
  }
  if (n * typeMin <= avail) {
    // Floors drop toward typeMin, the wide-word ones keeping more.
    const t = floorSum > n * typeMin ? (avail - n * typeMin) / (floorSum - n * typeMin) : 0;
    return floors.map((f) => typeMin + (f - typeMin) * t);
  }
  return widths.map(() => avail / n);
}

/** Fixed columns filling `room`, scaled from their template widths, each at least its minimum. */
function fillFixed(fixed: readonly (readonly [number, number])[], room: number): number[] {
  const out: (number | null)[] = fixed.map(() => null);
  // Water-fill: pin columns that would fall below their minimum, scale the rest over what remains.
  for (let pass = 0; pass <= fixed.length; pass++) {
    const free = fixed.map((f, i) => (out[i] === null ? f[0] : 0));
    const freeSum = sum(free);
    const left = room - sum(out.map((w) => w ?? 0));
    if (freeSum === 0) break;
    const scale = left / freeSum;
    let pinned = false;
    fixed.forEach(([w, min], i) => {
      if (out[i] === null && w * scale < min) {
        out[i] = min;
        pinned = true;
      }
    });
    if (!pinned) {
      fixed.forEach(([w], i) => {
        if (out[i] === null) out[i] = w * scale;
      });
      break;
    }
  }
  return out.map((w, i) => w ?? fixed[i]![1]);
}

/**
 * Header text for a column: unchanged when every word fits at `fontSize`; otherwise a word too wide is split into
 * pieces that fit (a space between them, so the piece wraps). Only for type names no width can hold whole.
 */
export function headerTextFor(header: string, width: number, fontSize: number): string {
  const room = (width - CELL_PAD) / fontSize;
  return header
    .trim()
    .split(/\s+/)
    .map((word) => {
      if (wordEm(word) <= room) return word;
      const pieces: string[] = [];
      let piece = '';
      for (const c of word) {
        if (piece && wordEm(piece + c) > room) {
          pieces.push(piece);
          piece = '';
        }
        piece += c;
      }
      if (piece) pieces.push(piece);
      return pieces.join(' ');
    })
    .join(' ');
}

/** Table font size: the template's size up to 7 types, a step smaller for 8-10 (and more). */
export function campaignTableFontSize(base: number, typeCount: number): number {
  if (typeCount <= 7) return base;
  if (typeCount <= 10) return base - 0.5;
  return base - 1;
}
