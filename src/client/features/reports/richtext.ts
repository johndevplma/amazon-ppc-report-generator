/**
 * Conversion between the tiptap editor document (paragraphs, bold, bullet lists only) and the shared
 * `RichText` shape stored in report content. Pure: no editor instance, no DOM.
 *
 * - Consecutive bullet blocks become one bulletList; a list item holding several paragraphs or a nested
 *   list is flattened into one bullet per paragraph (the PDF has one bullet level).
 * - Adjacent runs with the same weight are merged; empty runs are dropped.
 * - Leading and trailing empty blocks are trimmed, so an empty editor is `[]`.
 * - Marks other than bold and nodes other than paragraph / bulletList / listItem / text are ignored
 *   (their text is kept): the editor schema already refuses them, this is a second guard.
 */
import type { RichBlock, RichRun, RichText } from '@shared/reports';

/** The subset of tiptap's JSONContent this module reads and writes. */
export interface DocNode {
  type?: string;
  text?: string;
  marks?: Array<{ type: string }>;
  content?: DocNode[];
  attrs?: Record<string, unknown>;
}

function runsToInline(runs: RichRun[]): DocNode[] {
  return runs
    .filter((r) => r.text !== '')
    .map((r) => (r.bold ? { type: 'text', text: r.text, marks: [{ type: 'bold' }] } : { type: 'text', text: r.text }));
}

function paragraph(runs: RichRun[]): DocNode {
  const content = runsToInline(runs);
  return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
}

/** RichText -> tiptap document JSON. */
export function richTextToDoc(rt: RichText): DocNode {
  const content: DocNode[] = [];
  let list: DocNode | null = null;
  for (const b of rt) {
    if (b.type === 'bullet') {
      if (!list) {
        list = { type: 'bulletList', content: [] };
        content.push(list);
      }
      list.content!.push({ type: 'listItem', content: [paragraph(b.runs)] });
    } else {
      list = null;
      content.push(paragraph(b.runs));
    }
  }
  return { type: 'doc', content: content.length > 0 ? content : [{ type: 'paragraph' }] };
}

function mergeRuns(runs: RichRun[]): RichRun[] {
  const out: RichRun[] = [];
  for (const r of runs) {
    if (r.text === '') continue;
    const last = out[out.length - 1];
    if (last && !!last.bold === !!r.bold) last.text += r.text;
    else out.push(r.bold ? { text: r.text, bold: true } : { text: r.text });
  }
  return out;
}

/** Text runs of an inline container (paragraph). Hard breaks become a space. */
function inlineRuns(node: DocNode): RichRun[] {
  const runs: RichRun[] = [];
  const walk = (n: DocNode) => {
    if (n.type === 'text' && typeof n.text === 'string') {
      const bold = (n.marks ?? []).some((m) => m.type === 'bold');
      runs.push(bold ? { text: n.text, bold: true } : { text: n.text });
    } else if (n.type === 'hardBreak') {
      runs.push({ text: ' ' });
    } else {
      n.content?.forEach(walk);
    }
  };
  node.content?.forEach(walk);
  return mergeRuns(runs);
}

const isBlank = (b: RichBlock) => b.runs.every((r) => r.text.trim() === '');

/** tiptap document JSON -> RichText. */
export function docToRichText(doc: DocNode | null | undefined): RichText {
  const out: RichText = [];
  const block = (n: DocNode, inList: boolean) => {
    switch (n.type) {
      case 'bulletList':
      case 'orderedList':
        n.content?.forEach((item) => block(item, true));
        return;
      case 'listItem':
        n.content?.forEach((c) => block(c, true));
        return;
      case 'paragraph':
      case 'heading':
      case 'codeBlock':
        out.push({ type: inList ? 'bullet' : 'p', runs: inlineRuns(n) });
        return;
      default:
        if (n.content) n.content.forEach((c) => block(c, inList));
    }
  };
  doc?.content?.forEach((n) => block(n, false));
  let start = 0;
  let end = out.length;
  while (start < end && isBlank(out[start]!)) start++;
  while (end > start && isBlank(out[end - 1]!)) end--;
  return out.slice(start, end);
}

/** Structural equality of two rich texts (used to skip no-op updates). */
export function richTextEqual(a: RichText, b: RichText): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.type !== y.type || x.runs.length !== y.runs.length) return false;
    for (let j = 0; j < x.runs.length; j++) {
      if (x.runs[j]!.text !== y.runs[j]!.text || !!x.runs[j]!.bold !== !!y.runs[j]!.bold) return false;
    }
  }
  return true;
}
