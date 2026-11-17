/**
 * The paragraph-style dropdown in visual mode: Normal, Heading 1-6 (optionally `.unnumbered`) and
 * "Table note" (`::: {.table-note}` div). Style ids are strings so the `<select>` can use them as
 * values: '0' Normal, '2' Heading 2, '2u' Heading 2 (unnumbered), 'note', and 'title' (shown while
 * the page's title field has focus; never applied). Pure ProseMirror; no DOM.
 */
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { findWrapping } from '@tiptap/pm/transform';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { PandocAttr } from '@qwrite/core/types';

export const TABLE_NOTE_CLASS = 'table-note';
export const TABLE_NOTE_ATTR: PandocAttr = ['', [TABLE_NOTE_CLASS], []];

export type ParsedStyle = { kind: 'normal' } | { kind: 'heading'; level: number; unnumbered: boolean } | { kind: 'note' } | { kind: 'title' };

export function headingStyleId(level: number, unnumbered: boolean): string {
  return level <= 0 ? '0' : `${level}${unnumbered ? 'u' : ''}`;
}

export function parseStyleId(id: string): ParsedStyle {
  if (id === 'note') return { kind: 'note' };
  if (id === 'title') return { kind: 'title' };
  const m = /^([1-6])(u?)$/.exec(id);
  return m ? { kind: 'heading', level: Number(m[1]), unnumbered: !!m[2] } : { kind: 'normal' };
}

/** Label of a style id for the dropdown (e.g. levels 5-6 that are not listed). */
export function styleLabel(id: string): string {
  const s = parseStyleId(id);
  if (s.kind === 'note') return 'Table note';
  if (s.kind === 'title') return 'Title';
  if (s.kind === 'normal') return 'Normal';
  return `Heading ${s.level}${s.unnumbered ? ' (unnumbered)' : ''}`;
}

export function isTableNoteAttr(a: PandocAttr | null | undefined): boolean {
  return !!a?.[1]?.includes(TABLE_NOTE_CLASS);
}

export function isTableNoteNode(n: PMNode | null | undefined): boolean {
  return !!n && n.type.name === 'div' && isTableNoteAttr(n.attrs.pattr as PandocAttr);
}

/** `.unnumbered`, or Pandoc's `{-}` shorthand (normally already read as `unnumbered`). */
export function isUnnumberedAttr(a: PandocAttr | null | undefined): boolean {
  return !!a?.[1]?.some((c) => c === 'unnumbered' || c === '-');
}

/** The attr with `unnumbered` added or removed; id, other classes and key-values are kept. */
export function withUnnumbered(a: PandocAttr, on: boolean): PandocAttr {
  if (on && isUnnumberedAttr(a)) return a;
  const cls = a[1].filter((c) => c !== 'unnumbered' && c !== '-');
  return [a[0], on ? [...cls, 'unnumbered'] : cls, a[2]];
}

/** Depth of the nearest `.table-note` div around the selection head, or -1. */
export function tableNoteDepth(state: EditorState): number {
  const $h = state.selection.$from;
  for (let d = $h.depth; d > 0; d--) if (isTableNoteNode($h.node(d))) return d;
  return -1;
}

/** The style id at the cursor. */
export function currentStyle(state: EditorState): string {
  const parent = state.selection.$from.parent;
  if (parent.type.name === 'heading') return headingStyleId(parent.attrs.level, isUnnumberedAttr(parent.attrs.pattr));
  if (tableNoteDepth(state) > 0) return 'note';
  return '0';
}

/** Textblocks (paragraphs and headings) touched by the selection. */
function textblocks(state: EditorState): Array<{ node: PMNode; pos: number }> {
  const { from, to } = state.selection;
  const out: Array<{ node: PMNode; pos: number }> = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === 'paragraph' || node.type.name === 'heading') {
      out.push({ node, pos });
      return false;
    }
    return !node.isTextblock;
  });
  return out;
}

/** Unwrap the `.table-note` div around the cursor: its blocks take its place (the first keeps its origin). */
export function unwrapTableNote(state: EditorState, tr: Transaction = state.tr): Transaction | null {
  const d = tableNoteDepth(state);
  if (d < 0) return null;
  const $f = state.selection.$from;
  const div = $f.node(d);
  const start = $f.before(d);
  const kids: PMNode[] = [];
  div.forEach((ch, _o, i) => kids.push(i === 0 && d === 1 ? ch.type.create({ ...ch.attrs, origin: div.attrs.origin ?? null }, ch.content, ch.marks) : ch));
  const { from, to } = state.selection;
  tr.replaceWith(start, start + div.nodeSize, kids);
  // Everything inside moved one position left (the div's opening token is gone).
  const clamp = (p: number) => Math.max(0, Math.min(tr.doc.content.size, p - 1));
  if (from > start && to < start + div.nodeSize) tr.setSelection(TextSelection.create(tr.doc, clamp(from), clamp(to)));
  return tr;
}

/** Wrap the paragraph(s) at the selection in a `::: {.table-note}` div (null if already in one or impossible). */
export function wrapTableNote(state: EditorState): Transaction | null {
  if (tableNoteDepth(state) > 0) return null;
  const divType = state.schema.nodes.div;
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to);
  if (!range) return null;
  const wrapping = findWrapping(range, divType, { pattr: TABLE_NOTE_ATTR });
  if (!wrapping) return null;
  const top = range.depth === 0;
  const firstOrigin = top ? (range.parent.child(range.startIndex).attrs.origin ?? null) : null;
  const tr = state.tr;
  tr.wrap(range, [{ type: divType, attrs: { pattr: TABLE_NOTE_ATTR, ...(top ? { origin: firstOrigin } : {}) } }]);
  if (top) {
    // The wrapped blocks are no longer top level: only the div carries the origin (an edit of that block).
    const divPos = range.start;
    const div = tr.doc.nodeAt(divPos)!;
    div.forEach((ch, off) => {
      if (ch.attrs.origin) tr.setNodeAttribute(divPos + 1 + off, 'origin', null);
    });
  }
  return tr;
}

/**
 * Apply a style id at the selection. Headings keep their id, classes and attributes (only
 * `unnumbered` is added or removed). Normal turns headings into paragraphs, or, on a paragraph
 * inside a table note, unwraps the note.
 */
export function applyStyle(state: EditorState, id: string): Transaction | null {
  const s = parseStyleId(id);
  if (s.kind === 'title') return null;
  if (s.kind === 'note') return wrapTableNote(state);
  const blocks = textblocks(state);
  const N = state.schema.nodes;
  if (s.kind === 'normal') {
    const heads = blocks.filter((b) => b.node.type.name === 'heading');
    if (!heads.length) return unwrapTableNote(state);
    const tr = state.tr;
    for (const b of heads) tr.setNodeMarkup(b.pos, N.paragraph, { plain: null, origin: b.node.attrs.origin ?? null });
    return tr;
  }
  if (!blocks.length) return null;
  const tr = state.tr;
  for (const b of blocks) {
    const a = b.node.attrs;
    const isHead = b.node.type.name === 'heading';
    const pattr = withUnnumbered(isHead ? (a.pattr as PandocAttr) : ['', [], []], s.unnumbered);
    tr.setNodeMarkup(b.pos, N.heading, { ...(isHead ? a : { autoId: true }), level: s.level, pattr, origin: a.origin ?? null });
  }
  return tr;
}

/**
 * Enter in an empty last paragraph of a table note leaves the note: the empty paragraph moves after
 * the div (a note holding only that empty paragraph becomes a plain empty paragraph).
 */
export function exitTableNoteOnEnter(state: EditorState): Transaction | null {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type.name !== 'paragraph' || $from.parent.content.size !== 0) return null;
  const d = $from.depth - 1;
  if (d < 1 || !isTableNoteNode($from.node(d))) return null;
  const div = $from.node(d);
  if ($from.index(d) !== div.childCount - 1) return null;
  const divStart = $from.before(d);
  const tr = state.tr;
  const para = state.schema.nodes.paragraph.create();
  if (div.childCount === 1) {
    tr.replaceWith(divStart, divStart + div.nodeSize, para);
    tr.setSelection(TextSelection.create(tr.doc, divStart + 1));
    return tr.scrollIntoView();
  }
  tr.delete($from.before(), $from.after());
  const after = tr.mapping.map(divStart + div.nodeSize);
  tr.insert(after, para);
  tr.setSelection(TextSelection.create(tr.doc, after + 1));
  return tr.scrollIntoView();
}
