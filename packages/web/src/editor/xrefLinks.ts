/**
 * Internal links to headings, `[Appendix B](#sec-appendixB)`: how a reference to an unnumbered
 * section is written (Quarto cannot number it). In visual mode they look like cross-references.
 * The wrong forms `(sec:x)` and `(sec-x)` resolve to `#sec-x` when such a heading exists; this is
 * display only, the file is not rewritten.
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { DocController } from './controller';
import { secHrefLabel } from './derived';
import { labelOf } from './labels';

export const xrefLinksKey = new PluginKey<DecorationSet>('qwXrefLinks');

export interface InternalLink {
  from: number;
  to: number;
  /** The heading label the link points at (`sec-x`). */
  label: string;
  /** The href is not the canonical `#sec-x`. */
  repaired: boolean;
}

/** Link-marked text that points at a heading of this document (single pass). */
export function internalLinks(doc: PMNode): InternalLink[] {
  const labels = new Map<string, number>();
  const candidates: Array<{ from: number; to: number; href: string }> = [];
  doc.descendants((node, pos) => {
    if (node.isText) {
      const mark = node.marks.find((m) => m.type.name === 'link');
      const href = mark?.attrs.href as string | undefined;
      if (href) candidates.push({ from: pos, to: pos + node.nodeSize, href });
      return false;
    }
    if (node.type.name === 'heading') {
      const l = labelOf(node);
      if (l && !labels.has(l)) labels.set(l, pos);
    }
    return node.type.name !== 'codeBlock' && !node.isAtom;
  });
  if (!labels.size || !candidates.length) return [];
  const out: InternalLink[] = [];
  for (const c of candidates) {
    const label = secHrefLabel(c.href, labels);
    if (label) out.push({ from: c.from, to: c.to, label, repaired: c.href !== `#${label}` });
  }
  return out;
}

/** Position of the heading with this label, or null. */
export function headingPos(doc: PMNode, label: string): number | null {
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type.name === 'heading' && labelOf(node) === label) found = pos;
    return found === null && !node.isTextblock;
  });
  return found;
}

/** True when `tr` only edits plain non-link text inside a non-heading textblock. */
function isPlainTextEdit(tr: Transaction, oldDoc: PMNode): boolean {
  if (!tr.steps.length) return true;
  const hasLink = (n: PMNode) => n.marks.some((m) => m.type.name === 'link');
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i];
    if (!(step instanceof ReplaceStep)) return false;
    const slice = step.slice;
    if (slice.openStart !== 0 || slice.openEnd !== 0) return false;
    for (let j = 0; j < slice.content.childCount; j++) {
      const ch = slice.content.child(j);
      if (!ch.isInline || hasLink(ch)) return false;
    }
    const docBefore = tr.docs[i] ?? oldDoc;
    const $from = docBefore.resolve(step.from);
    const $to = docBefore.resolve(step.to);
    if (!$from.sameParent($to) || !$from.parent.isTextblock || $from.parent.type.name === 'heading') return false;
    let touchedLink = false;
    docBefore.nodesBetween(Math.max($from.start(), step.from - 1), Math.min($from.end(), step.to + 1), (n) => {
      if (n.isText && hasLink(n)) touchedLink = true;
      return !touchedLink;
    });
    if (touchedLink) return false;
  }
  return true;
}

/** Resolve a `#sec-` link at `pos` without scanning every text node in the document. */
function linkLabelAt(doc: PMNode, pos: number): string | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  const href =
    $pos.marks().find((m) => m.type.name === 'link')?.attrs.href ??
    $pos.nodeAfter?.marks.find((m) => m.type.name === 'link')?.attrs.href ??
    $pos.nodeBefore?.marks.find((m) => m.type.name === 'link')?.attrs.href;
  if (typeof href !== 'string' || !href) return null;
  const labels = new Set<string>();
  doc.descendants((node) => {
    if (node.type.name === 'heading') {
      const l = labelOf(node);
      if (l) labels.add(l);
    }
    return !node.isTextblock;
  });
  return secHrefLabel(href, labels);
}

export function xrefLinksPlugin(c: DocController): Plugin {
  const build = (doc: PMNode) =>
    DecorationSet.create(
      doc,
      internalLinks(doc).map((l) =>
        Decoration.inline(l.from, l.to, {
          class: 'qw-xref-link',
          title: l.repaired ? `Link to #${l.label} (written differently in the file). Ctrl+click to go there.` : `Cross-reference to #${l.label}. Ctrl+click to go there.`,
        }),
      ),
    );
  return new Plugin<DecorationSet>({
    key: xrefLinksKey,
    state: {
      init: (_cfg, state) => build(state.doc),
      apply: (tr, prev, old) => {
        if (!tr.docChanged) return prev;
        if (isPlainTextEdit(tr, old.doc)) return prev.map(tr.mapping, tr.doc);
        return build(tr.doc);
      },
    },
    props: {
      decorations: (state) => xrefLinksKey.getState(state),
      handleClick: (view, pos, event) => {
        if (!(event.ctrlKey || event.metaKey)) return false;
        const label = linkLabelAt(view.state.doc, pos);
        const at = label ? headingPos(view.state.doc, label) : null;
        if (at === null) return false;
        c.scrollToPos(at);
        return true;
      },
    },
  });
}
