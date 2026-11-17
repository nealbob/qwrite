/**
 * The reference list placed with a `::: {#refs}` div (Pandoc/Quarto put the bibliography there).
 * An empty refs div is the `refsBlock` atom; a refs div with content stays an editable `div` and
 * the list is drawn after its content, as citeproc does. Pure editor transforms; no DOM.
 */
import { NodeSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { PandocAttr } from '@qwrite/core/types';
import { newRefsDiv } from '../pandoc/blocks';

/** Position of the first reference-list div (empty or not), or null. */
export function findRefs(doc: PMNode): number | null {
  let found: number | null = null;
  doc.descendants((n, pos) => {
    if (found !== null) return false;
    if (n.type.name === 'refsBlock' || (n.type.name === 'div' && n.attrs.pattr?.[0] === 'refs')) {
      found = pos;
      return false;
    }
    return !n.isTextblock;
  });
  return found;
}

/**
 * Insert an empty `::: {#refs}` div after the top-level block holding the selection (replacing
 * it if it is an empty paragraph) and select it. If the document already has a refs div, just
 * select that one. Returns null if nothing can be done.
 */
export function insertRefsTr(state: EditorState): Transaction | null {
  const existing = findRefs(state.doc);
  if (existing !== null) return state.tr.setSelection(NodeSelection.create(state.doc, existing)).scrollIntoView();
  const type = state.schema.nodes.refsBlock;
  const node = type.create({ json: newRefsDiv() });
  const { $from } = state.selection;
  const tr = state.tr;
  let at: number;
  if ($from.depth === 0) {
    // A node selection of a top-level block (or a gap cursor): after it.
    at = state.selection instanceof NodeSelection ? state.selection.to : $from.pos;
    tr.insert(at, node);
  } else {
    const top = $from.node(1);
    const start = $from.before(1);
    if (top.type.name === 'paragraph' && top.content.size === 0) {
      at = start;
      tr.replaceWith(start, start + top.nodeSize, node);
    } else {
      at = $from.after(1);
      tr.insert(at, node);
    }
  }
  return tr.setSelection(NodeSelection.create(tr.doc, at)).scrollIntoView();
}

/**
 * Turn the refs div at `pos` (one with content) into an empty refs div followed by its former
 * content: "put the references here". At the top level the lifted blocks keep the div's origin,
 * so the save is one edit of that source block (reconciled against its text, not rewritten).
 */
export function closeRefsDivTr(state: EditorState, pos: number): Transaction | null {
  const node = state.doc.nodeAt(pos);
  if (!node || node.type.name !== 'div' || node.attrs.pattr?.[0] !== 'refs') return null;
  const top = state.doc.resolve(pos).depth === 0;
  const origin = top ? ((node.attrs.origin as string | null) ?? null) : null;
  const tag = (n: PMNode) => (top && 'origin' in n.attrs ? n.type.create({ ...n.attrs, origin }, n.content, n.marks) : n);
  const refs = tag(state.schema.nodes.refsBlock.create({ json: { t: 'Div', c: [node.attrs.pattr as PandocAttr, []] } }));
  const kids: PMNode[] = [];
  node.forEach((ch) => {
    // An empty filler paragraph (a div is never empty in the editor) is not content.
    if (!(ch.type.name === 'paragraph' && ch.content.size === 0)) kids.push(tag(ch));
  });
  const tr = state.tr.replaceWith(pos, pos + node.nodeSize, [refs, ...kids]);
  return tr.setSelection(NodeSelection.create(tr.doc, pos)).scrollIntoView();
}
