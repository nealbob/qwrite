/** A slide's speaker notes (`::: notes`) as the notes pane edits them: plain text, paragraphs at blank lines. Pure. */
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import type { DeckSlide } from './deck';

const isNotes = (n: PMNode) => n.type.name === 'div' && ((n.attrs.pattr?.[1] ?? []) as string[]).includes('notes');
const blockText = (n: PMNode) => n.textBetween(0, n.content.size, '\n', (leaf) => (leaf.type.name === 'hardBreak' ? '\n' : ''));

/** The notes div in a slide: [position, node], or null. */
export function notesOf(doc: PMNode, s: DeckSlide): [number, PMNode] | null {
  let out: [number, PMNode] | null = null;
  doc.nodesBetween(s.from, s.to, (n, pos) => {
    if (out) return false;
    if (pos >= s.from && isNotes(n)) out = [pos, n];
    return false;
  });
  return out;
}

/** The notes as text: one paragraph per block, blank lines between. */
export function notesText(div: PMNode | null): string {
  if (!div) return '';
  const parts: string[] = [];
  div.forEach((b) => parts.push(blockText(b)));
  return parts.join('\n\n');
}

/** The notes div's blocks for `text`: blocks whose text did not change are kept as they were. */
export function notesBlocks(schema: Schema, old: PMNode | null, text: string): PMNode[] {
  const { paragraph, hardBreak } = schema.nodes;
  const olds: PMNode[] = [];
  old?.forEach((b) => olds.push(b));
  return text
    .replace(/\r/g, '')
    .split(/\n[ \t]*\n+/)
    .map((chunk, i) => {
      const was = olds[i];
      if (was && blockText(was) === chunk) return was;
      const lines = chunk.split('\n');
      const content: PMNode[] = [];
      lines.forEach((l, k) => {
        if (k > 0) content.push(hardBreak.create());
        if (l) content.push(schema.text(l));
      });
      return paragraph.create(null, content);
    })
    .filter((b) => b.content.size > 0);
}

