import { describe, expect, it } from 'vitest';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { DocBlock } from '@qwrite/core/types';
import { toPM } from '../pandoc/doc';
import { pandoc, schema } from '../pandoc/testutil';
import { deckSlides } from './deck';
import { notesBlocks, notesOf, notesText } from './notes';

function load(md: string): PMNode {
  const blocks: DocBlock[] = pandoc(md).map((b, i) => ({ id: `b${i}`, index: i, start: 0, end: 0, source: '', kind: 'other', ast: [b] }));
  return toPM(blocks, schema);
}

const DECK = `## First

Words.

::: notes
Say **this** first.

Then that.
:::

## Second

More words.
`;

describe('speaker notes as text', () => {
  const doc = load(DECK);
  const slides = deckSlides(doc, 2);
  it('finds a slide’s notes and reads them as paragraphs', () => {
    const n = notesOf(doc, slides[0]);
    expect(n).not.toBeNull();
    expect(notesText(n![1])).toBe('Say this first.\n\nThen that.');
    expect(notesOf(doc, slides[1])).toBeNull();
  });
  it('keeps paragraphs that did not change (with their formatting)', () => {
    const old = notesOf(doc, slides[0])![1];
    const blocks = notesBlocks(schema, old, 'Say this first.\n\nThen something else.\nOn a new line.');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toBe(old.child(0));
    expect(blocks[1].childCount).toBe(3);
    expect(blocks[1].child(1).type.name).toBe('hardBreak');
  });
  it('drops empty paragraphs', () => {
    expect(notesBlocks(schema, null, 'One\n\n\n\nTwo\n\n')).toHaveLength(2);
  });
});
