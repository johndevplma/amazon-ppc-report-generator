/**
 * Rich text (paragraphs, "●" bullets, bold runs) for the report PDFs. Shared by v1 and v2.
 * Template placeholders ("[bullet points]", "{{asin}}", ...) and blank blocks are dropped, so a
 * section whose text is empty renders nothing (callers also skip its heading: `hasRichText`).
 */
import { Text, View } from '@react-pdf/renderer';
import { PLACEHOLDER_RE, isRichTextEmpty, type RichBlock, type RichText } from '@shared/reports';
import type { ReactElement } from 'react';
import { COLORS, FONT_FAMILY, SIZES, type PdfStyle } from './theme';

/** Blocks with visible text, placeholders removed from every run. */
export function cleanRichText(rt: RichText | null | undefined): RichBlock[] {
  if (!rt || isRichTextEmpty(rt)) return [];
  const out: RichBlock[] = [];
  for (const b of rt) {
    const runs = b.runs
      .map((r) => ({ ...r, text: r.text.replace(new RegExp(PLACEHOLDER_RE.source, 'gi'), '') }))
      .filter((r) => r.text !== '');
    if (runs.map((r) => r.text).join('').trim() === '') continue;
    out.push({ type: b.type, runs });
  }
  return out;
}

/** True when the text has something to print. */
export function hasRichText(rt: RichText | null | undefined): boolean {
  return cleanRichText(rt).length > 0;
}

export const bodyText: PdfStyle = {
  fontFamily: FONT_FAMILY,
  fontSize: SIZES.body,
  lineHeight: SIZES.bodyLineHeight,
  color: COLORS.body,
  textAlign: 'justify',
  fontFeatureSettings: { liga: false },
};

function Runs({ block }: { block: RichBlock }) {
  // Trim only the outer whitespace of the block; inner run boundaries keep their spaces.
  const last = block.runs.length - 1;
  return block.runs.map((r, i) => {
    let text = r.text;
    if (i === 0) text = text.replace(/^\s+/, '');
    if (i === last) text = text.replace(/\s+$/, '');
    return (
      <Text key={i} style={r.bold ? { fontWeight: 700 } : undefined}>
        {text}
      </Text>
    );
  });
}

const BULLET_SIZE = 5.4;

/**
 * "●" drawn as a round box (Roboto's latin subset has no U+25CF). Not an Svg: when a page break falls at a bullet
 * line, react-pdf can leave a 0pt-tall piece of it, and an Svg of height 0 makes the render throw ("unsupported
 * number: Infinity"); an empty box just draws nothing.
 */
export function BulletDot({ color = COLORS.body }: { color?: string }) {
  return <View style={{ width: BULLET_SIZE, height: BULLET_SIZE, borderRadius: BULLET_SIZE / 2, backgroundColor: color }} />;
}

/** One block: a paragraph or a bullet line. */
export function RichBlockPdf({ block, spaceAfter }: { block: RichBlock; spaceAfter: number }) {
  if (block.type === 'bullet') {
    return (
      <View style={{ flexDirection: 'row', marginBottom: spaceAfter }} wrap={false}>
        <View
          style={{
            width: SIZES.bulletTextIndent,
            paddingLeft: SIZES.bulletIndent - BULLET_SIZE / 2,
            paddingTop: (SIZES.body * SIZES.bodyLineHeight - BULLET_SIZE) / 2 + 0.3,
          }}
        >
          <BulletDot />
        </View>
        <Text style={[bodyText, { flex: 1 }]}>
          <Runs block={block} />
        </Text>
      </View>
    );
  }
  return (
    <Text style={[bodyText, { marginBottom: spaceAfter }]} orphans={2} widows={2}>
      <Runs block={block} />
    </Text>
  );
}

/** Space after a block: bullets sit tight, a paragraph leaves a blank line (as in the templates). */
function spacing(blocks: RichBlock[], i: number): number {
  const cur = blocks[i]!;
  const next = blocks[i + 1];
  if (!next) return 0;
  if (cur.type === 'bullet' && next.type === 'bullet') return 2;
  // A short bold-only paragraph followed by bullets reads as a sub-heading ("Sales Performance").
  if (cur.type === 'p' && next.type === 'bullet') return isLeadIn(cur) ? 3 : 6;
  return 10;
}

function isLeadIn(b: RichBlock): boolean {
  return b.runs.every((r) => r.bold || r.text.trim() === '');
}

/**
 * Renders the blocks. `keepFirstWith` is put in an unbreakable group with the first block, so a
 * heading never sits alone at the bottom of a page. Likewise a bold lead-in line ("Sales Performance")
 * always stays on the same page as the block after it.
 */
export function RichTextPdf({
  value,
  keepFirstWith,
}: {
  value: RichText | null | undefined;
  keepFirstWith?: ReactElement;
}) {
  const blocks = cleanRichText(value);
  if (blocks.length === 0) return null;
  const items = blocks.map((b, i) => <RichBlockPdf key={i} block={b} spaceAfter={spacing(blocks, i)} />);
  // Groups of block indexes that must not be split: a lead-in plus the block after it.
  const groups: number[][] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.type === 'p' && isLeadIn(b) && i + 1 < blocks.length) {
      groups.push([i, i + 1]);
      i++;
    } else groups.push([i]);
  }
  return (
    <View>
      {groups.map((g, k) => {
        const head = k === 0 && keepFirstWith ? keepFirstWith : null;
        if (!head && g.length === 1) return items[g[0]!];
        return (
          <View key={`g${g[0]}`} wrap={false}>
            {head}
            {g.map((i) => items[i])}
          </View>
        );
      })}
    </View>
  );
}
