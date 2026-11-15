/**
 * Labels (Pandoc ids) of the things that can be cross-referenced: headings, figures,
 * tables, display equations, and fenced divs / callouts that carry an id. Pure helpers on
 * ProseMirror nodes: reading, validating, setting and renaming, and rewriting the
 * `@label` references that point at a label.
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import type { PandocAttr } from '@qwrite/core/types';
import { qwTableLabel, setTailId } from '../table/pandoc';
import { xrefKind } from './derived';

export type LabelKind = 'heading' | 'figure' | 'table' | 'equation' | 'div';

/** Node types that can carry a label, and the kind of label they take. */
export function labelKind(node: PMNode | null | undefined): LabelKind | null {
  switch (node?.type.name) {
    case 'heading':
      return 'heading';
    case 'figure':
      return 'figure';
    case 'qwTable':
      return 'table';
    case 'equation':
      return 'equation';
    case 'div':
    case 'callout':
      return 'div';
    default:
      return null;
  }
}

/** Does the chip show on this node when it has no label? (Divs only show it when they have an id.) */
export function offersLabel(node: PMNode): boolean {
  const k = labelKind(node);
  if (!k) return false;
  return k !== 'div' || !!labelOf(node);
}

export const KIND_PREFIX: Record<LabelKind, string> = { heading: 'sec', figure: 'fig', table: 'tbl', equation: 'eq', div: '' };
export const KIND_NAME: Record<LabelKind, string> = { heading: 'Heading', figure: 'Figure', table: 'Table', equation: 'Equation', div: 'Block' };

/** The explicit label of a node ('' if none; a heading's automatic id is not a label). */
export function labelOf(node: PMNode): string {
  switch (labelKind(node)) {
    case 'heading':
      return node.attrs.autoId ? '' : ((node.attrs.pattr as PandocAttr)?.[0] ?? '');
    case 'figure':
    case 'div':
      return (node.attrs.pattr as PandocAttr)?.[0] ?? '';
    case 'table':
      return qwTableLabel(node) ?? '';
    case 'equation':
      return node.attrs.label ?? '';
    default:
      return '';
  }
}

/** Every explicit label in the document, with the position of its node. */
export function collectLabels(doc: PMNode): Array<{ label: string; pos: number }> {
  const out: Array<{ label: string; pos: number }> = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock && node.type.name !== 'heading' && node.type.name !== 'figure') return false;
    const l = labelOf(node);
    if (l) out.push({ label: l, pos });
    if (node.type.name === 'codeBlock') {
      const id = (node.attrs.pattr as PandocAttr)?.[0];
      if (id) out.push({ label: id, pos });
    }
    return true;
  });
  return out;
}

/** Allowed in a Quarto label: letters, digits, `-`, `_`, `.`, `:`. */
const LABEL_RE = /^[A-Za-z][A-Za-z0-9_.:-]*$/;

/** Put the kind's prefix in front unless the text already starts with a cross-reference prefix. */
export function withPrefix(raw: string, kind: LabelKind): string {
  const t = raw.trim().replace(/^#/, '');
  if (!t) return '';
  const prefix = KIND_PREFIX[kind];
  if (!prefix) return t;
  return xrefKind(t) === prefix || t.startsWith(`${prefix}-`) ? t : `${prefix}-${t}`;
}

/**
 * Why `label` cannot be used for the node at `pos` (null when fine). An empty label is fine
 * (it removes the label).
 */
export function validateLabel(label: string, kind: LabelKind, others: Array<{ label: string; pos: number }>, pos: number): string | null {
  if (!label) return null;
  if (!LABEL_RE.test(label)) return 'Use letters, digits, - _ . : and start with a letter.';
  const prefix = KIND_PREFIX[kind];
  if (prefix && label === `${prefix}-`) return `Add a name after "${prefix}-".`;
  if (prefix && !label.startsWith(`${prefix}-`)) return `A ${KIND_NAME[kind].toLowerCase()} label starts with "${prefix}-" to be cross-referenced.`;
  if (others.some((o) => o.label === label && o.pos !== pos)) return 'Another item already uses this label.';
  return null;
}

/** Write a label (or remove it with '') on the node at `pos`. Marks only that node as edited. */
export function setLabelOn(tr: Transaction, pos: number, label: string): boolean {
  const node = tr.doc.nodeAt(pos);
  const kind = labelKind(node);
  if (!node || !kind) return false;
  const attrs = node.attrs;
  switch (kind) {
    case 'heading': {
      const pattr = attrs.pattr as PandocAttr;
      // No label: the automatic identifier is recomputed from the text on save.
      tr.setNodeMarkup(pos, undefined, { ...attrs, pattr: [label, pattr[1], pattr[2]], autoId: label === '' });
      return true;
    }
    case 'figure':
    case 'div': {
      const pattr = attrs.pattr as PandocAttr;
      tr.setNodeMarkup(pos, undefined, { ...attrs, pattr: [label, pattr[1], pattr[2]] });
      return true;
    }
    case 'equation':
      tr.setNodeMarkup(pos, undefined, { ...attrs, label: label || null });
      return true;
    case 'table': {
      const pattr = attrs.pattr as PandocAttr;
      if (pattr?.[0]) tr.setNodeMarkup(pos, undefined, { ...attrs, pattr: [label, pattr[1], pattr[2]] });
      else tr.setNodeMarkup(pos, undefined, { ...attrs, capTail: setTailId(attrs.capTail ?? [], label) });
      return true;
    }
  }
}

// ---------------------------------------------------------------------------
// References

function renameInStr(s: string, from: string, to: string): string {
  const esc = from.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  // `@key` not followed by more key characters (a trailing `.` or `:` is punctuation).
  return s.replace(new RegExp(`@${esc}(?![A-Za-z0-9_-]|[.:#$%&+?<>~/][A-Za-z0-9_])`, 'g'), `@${to}`);
}

function renameInlines(inl: any[], from: string, to: string): any[] {
  return inl.map((x) => (x?.t === 'Str' && typeof x.c === 'string' ? { ...x, c: renameInStr(x.c, from, to) } : x));
}

/** Positions of the cite nodes that cite `label`. */
export function referencesTo(doc: PMNode, label: string): number[] {
  const out: number[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'cite') {
      const cites = (node.attrs.data?.[0] ?? []) as Array<{ citationId: string }>;
      if (cites.some((c) => c.citationId === label)) out.push(pos);
      return false;
    }
    return true;
  });
  return out;
}

/** Point every `@old` cross-reference at `to`; returns how many references changed. */
export function renameReferences(tr: Transaction, from: string, to: string): number {
  const positions = referencesTo(tr.doc, from);
  for (const pos of positions) {
    const node = tr.doc.nodeAt(pos)!;
    const [cites, inlines] = node.attrs.data as [any[], any[]];
    const data = [
      cites.map((c) => (c.citationId === from ? { ...c, citationId: to } : c)),
      renameInlines(inlines, from, to),
    ];
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, data }, node.marks);
  }
  return positions.length;
}
