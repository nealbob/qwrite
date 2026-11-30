import type { Node as PMNode } from '@tiptap/pm/model';

/**
 * The range of `word` in the text block around `pos` (the occurrence that covers it, or the nearest),
 * for replacing a misspelling the spell checker reported.
 */
export function wordRange(doc: PMNode, pos: number, word: string): { from: number; to: number } | null {
  if (!word) return null;
  const $pos = doc.resolve(pos);
  const block = $pos.parent;
  if (!block.isTextblock) return null;
  // One character per leaf, so string offsets are document offsets within the block.
  const text = block.textBetween(0, block.content.size, undefined, '￼');
  const at = $pos.parentOffset;
  let best: number | null = null;
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) {
    const d = at < i ? i - at : at > i + word.length ? at - i - word.length : 0;
    if (best === null || d < Math.abs(best - at)) best = i;
    if (d === 0) {
      best = i;
      break;
    }
  }
  return best === null ? null : { from: $pos.start() + best, to: $pos.start() + best + word.length };
}
