import { describe, expect, it } from 'vitest';
import type { RichText } from '@shared/reports';
import { docToRichText, richTextEqual, richTextToDoc } from '@/features/reports/richtext';

describe('richTextToDoc', () => {
  it('gives an empty editor one empty paragraph', () => {
    expect(richTextToDoc([])).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
  });

  it('groups consecutive bullets into one list and keeps bold marks', () => {
    const rt: RichText = [
      { type: 'p', runs: [{ text: 'Intro ' }, { text: 'bold', bold: true }] },
      { type: 'bullet', runs: [{ text: 'one' }] },
      { type: 'bullet', runs: [{ text: 'two', bold: true }] },
      { type: 'p', runs: [{ text: 'after' }] },
      { type: 'bullet', runs: [{ text: 'three' }] },
    ];
    const doc = richTextToDoc(rt);
    expect(doc.content!.map((n) => n.type)).toEqual(['paragraph', 'bulletList', 'paragraph', 'bulletList']);
    expect(doc.content![1]!.content).toHaveLength(2);
    expect(doc.content![0]!.content![1]).toEqual({ type: 'text', text: 'bold', marks: [{ type: 'bold' }] });
  });
});

describe('docToRichText', () => {
  it('round-trips through the editor shape', () => {
    const rt: RichText = [
      { type: 'p', runs: [{ text: 'Sales ' }, { text: 'up 12%', bold: true }, { text: ' on the period.' }] },
      { type: 'bullet', runs: [{ text: 'Spend down' }] },
      { type: 'bullet', runs: [{ text: 'ACoS', bold: true }, { text: ' better' }] },
      { type: 'p', runs: [{ text: 'End.' }] },
    ];
    expect(docToRichText(richTextToDoc(rt))).toEqual(rt);
  });

  it('turns an empty document into []', () => {
    expect(docToRichText({ type: 'doc', content: [{ type: 'paragraph' }] })).toEqual([]);
    expect(docToRichText(null)).toEqual([]);
  });

  it('trims leading and trailing empty blocks but keeps inner ones', () => {
    const rt = docToRichText({
      type: 'doc',
      content: [
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: 'a' }] },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '  ' }] },
      ],
    });
    expect(rt).toEqual([
      { type: 'p', runs: [{ text: 'a' }] },
      { type: 'p', runs: [] },
      { type: 'p', runs: [{ text: 'b' }] },
    ]);
  });

  it('merges adjacent runs of the same weight and drops other marks', () => {
    const rt = docToRichText({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a', marks: [{ type: 'italic' }] },
            { type: 'text', text: 'b' },
            { type: 'text', text: 'c', marks: [{ type: 'bold' }, { type: 'italic' }] },
            { type: 'text', text: 'd', marks: [{ type: 'bold' }] },
          ],
        },
      ],
    });
    expect(rt).toEqual([{ type: 'p', runs: [{ text: 'ab' }, { text: 'cd', bold: true }] }]);
  });

  it('flattens nested lists and multi-paragraph items into one bullet per paragraph', () => {
    const rt = docToRichText({
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'one' }] },
                { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'nested' }] }] }] },
              ],
            },
          ],
        },
      ],
    });
    expect(rt).toEqual([
      { type: 'bullet', runs: [{ text: 'one' }] },
      { type: 'bullet', runs: [{ text: 'nested' }] },
    ]);
  });

  it('reads headings and ordered lists as plain paragraphs and bullets', () => {
    const rt = docToRichText({
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'Title' }] },
        { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }] },
      ],
    });
    expect(rt).toEqual([
      { type: 'p', runs: [{ text: 'Title' }] },
      { type: 'bullet', runs: [{ text: 'x' }] },
      { type: 'p', runs: [{ text: 'a b' }] },
    ]);
  });
});

describe('richTextEqual', () => {
  it('compares structure, text and weight', () => {
    const a: RichText = [{ type: 'p', runs: [{ text: 'x', bold: true }] }];
    expect(richTextEqual(a, [{ type: 'p', runs: [{ text: 'x', bold: true }] }])).toBe(true);
    expect(richTextEqual(a, [{ type: 'p', runs: [{ text: 'x' }] }])).toBe(false);
    expect(richTextEqual(a, [{ type: 'bullet', runs: [{ text: 'x', bold: true }] }])).toBe(false);
    expect(richTextEqual(a, [])).toBe(false);
  });
});
