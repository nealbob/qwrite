/**
 * Paragraph alignment in visual mode: Left / Centre / Right on the selected blocks.
 *
 * Centre and Right wrap the blocks in a fenced div `::: {.center}` / `::: {.right}` (the export filter,
 * server/src/rightAlign.ts, turns it into each format's own alignment). Left removes the alignment:
 * the div goes, or just its class when it carries an id or other classes too. Picking Left or the other
 * alignment for some of the blocks in an aligned div splits it, so the rest keep theirs.
 *
 * Top-level blocks carry an `origin` (the source block they came from, see pandoc/doc.ts); only one
 * node of a split keeps it. Pure ProseMirror; no DOM.
 */
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { findWrapping, liftTarget } from '@tiptap/pm/transform';
import type { Node as PMNode, NodeRange } from '@tiptap/pm/model';
import type { PandocAttr } from '@qwrite/core/types';

export type Align = 'left' | 'center' | 'right';

const ALIGN_CLASSES = ['center', 'right'] as const;

/** Blocks a selection's range may sit directly in: whole paragraphs, not list items or table cells. */
const CONTAINERS = new Set(['doc', 'div', 'callout', 'blockquote']);

/** The alignment a div's attributes give (null when it has neither class). */
export function alignOfAttr(a: PandocAttr | null | undefined): Align | null {
  const cls = a?.[1] ?? [];
  return cls.includes('center') ? 'center' : cls.includes('right') ? 'right' : null;
}

export function isAlignNode(n: PMNode | null | undefined): boolean {
  return !!n && n.type.name === 'div' && alignOfAttr(n.attrs.pattr as PandocAttr) !== null;
}

/** The attributes with the alignment class set to `align` (removed for left); id and the rest kept. */
export function withAlign(a: PandocAttr, align: Align): PandocAttr {
  const cls = a[1].filter((c) => !(ALIGN_CLASSES as readonly string[]).includes(c));
  return [a[0], align === 'left' ? cls : [align, ...cls], a[2]];
}

const isEmptyAttr = (a: PandocAttr) => !a[0] && !a[1].length && !a[2].length;

/** Depth of the nearest aligned div that holds the whole selection, or -1. */
function alignDepth(state: EditorState): number {
  const { $from, $to } = state.selection;
  for (let d = Math.min($from.depth, $to.depth); d > 0; d--) {
    if (isAlignNode($from.node(d)) && $from.before(d) === $to.before(d)) return d;
  }
  return -1;
}

/** The alignment at the selection: that of the nearest aligned div around it, else left. */
export function currentAlign(state: EditorState): Align {
  const $f = state.selection.$from;
  for (let d = $f.depth; d > 0; d--) {
    const a = $f.node(d).type.name === 'div' ? alignOfAttr($f.node(d).attrs.pattr as PandocAttr) : null;
    if (a) return a;
  }
  return 'left';
}

/** Wrap `range` in a div with `pattr`; at the top level the div takes the first block's origin. */
export function wrapRangeInDiv(tr: Transaction, range: NodeRange, pattr: PandocAttr): boolean {
  const divType = tr.doc.type.schema.nodes.div;
  if (!findWrapping(range, divType, { pattr })) return false;
  const top = range.depth === 0;
  const firstOrigin = top ? (range.parent.child(range.startIndex).attrs.origin ?? null) : null;
  tr.wrap(range, [{ type: divType, attrs: { pattr, ...(top ? { origin: firstOrigin } : {}) } }]);
  if (top) {
    // The wrapped blocks are no longer top level: only the div carries the origin.
    const divPos = range.start;
    tr.doc.nodeAt(divPos)!.forEach((ch, off) => {
      if (ch.attrs.origin) tr.setNodeAttribute(divPos + 1 + off, 'origin', null);
    });
  }
  return true;
}

/** Replace the div at `pos` by its blocks (at the top level the first takes the div's origin). */
export function unwrapDivAt(tr: Transaction, pos: number): void {
  const div = tr.doc.nodeAt(pos)!;
  const top = tr.doc.resolve(pos).depth === 0;
  const kids: PMNode[] = [];
  div.forEach((ch, _o, i) => kids.push(i === 0 && top ? ch.type.create({ ...ch.attrs, origin: div.attrs.origin ?? null }, ch.content, ch.marks) : ch));
  tr.replaceWith(pos, pos + div.nodeSize, kids);
}

/** After a split at the top level, keep the origin on the first node of [from, to) only. */
function dropSplitOrigins(tr: Transaction, from: number, to: number): void {
  let first = true;
  tr.doc.forEach((n, off) => {
    if (off < from || off >= to) return;
    if (!first && n.attrs.origin) tr.setNodeAttribute(off, 'origin', null);
    first = false;
  });
}

/** The block range of the selection, sitting directly in a container (not inside a list or a cell). */
function selectionRange(state: EditorState): NodeRange | null {
  const { $from, $to } = state.selection;
  return $from.blockRange($to, (n) => CONTAINERS.has(n.type.name));
}

/**
 * Align the blocks at the selection; null when nothing changes (Left where nothing is aligned, the
 * alignment they already have, or nothing that can be wrapped).
 */
export function setAlign(state: EditorState, align: Align): Transaction | null {
  const d = alignDepth(state);
  if (d < 0) {
    if (align === 'left') return null;
    const range = selectionRange(state);
    if (!range) return null;
    const tr = state.tr;
    return wrapRangeInDiv(tr, range, ['', [align], []]) ? tr.scrollIntoView() : null;
  }

  const { $from, $to, from, to } = state.selection;
  const div = $from.node(d);
  const divPos = $from.before(d);
  if (alignOfAttr(div.attrs.pattr as PandocAttr) === align) return null;
  const tr = state.tr;
  const whole = $from.index(d) === 0 && $to.index(d) === div.childCount - 1;
  if (whole) {
    const pattr = withAlign(div.attrs.pattr as PandocAttr, align);
    if (align === 'left' && isEmptyAttr(pattr)) {
      unwrapDivAt(tr, divPos);
      // Everything inside moved one position left (the div's opening token is gone).
      const clamp = (p: number) => Math.max(0, Math.min(tr.doc.content.size, p - 1));
      tr.setSelection(TextSelection.create(tr.doc, clamp(from), clamp(to)));
    } else tr.setNodeMarkup(divPos, undefined, { ...div.attrs, pattr });
    return tr.scrollIntoView();
  }

  // Some of the div's blocks: lift them out (ProseMirror splits the div around them).
  const range = $from.blockRange($to, (n) => n === div);
  if (!range) return null;
  const target = liftTarget(range);
  if (target == null) return null;
  const end = divPos + div.nodeSize;
  tr.lift(range, target);
  if (d === 1) dropSplitOrigins(tr, tr.mapping.map(divPos, -1), tr.mapping.map(end, 1));
  if (align !== 'left') {
    const $a = tr.doc.resolve(tr.mapping.map(from));
    const $b = tr.doc.resolve(tr.mapping.map(to));
    const again = $a.blockRange($b, (n) => CONTAINERS.has(n.type.name));
    if (again) wrapRangeInDiv(tr, again, ['', [align], []]);
  }
  return tr.scrollIntoView();
}
