/**
 * Internal links to headings, `[Appendix B](#sec-appendixB)`: how a reference to an unnumbered
 * section is written (Quarto cannot number it). In visual mode they look like cross-references.
 * The wrong forms `(sec:x)` and `(sec-x)` resolve to `#sec-x` when such a heading exists; this is
 * display only, the file is not rewritten.
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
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

/** Link-marked text that points at a heading of this document. */
export function internalLinks(doc: PMNode): InternalLink[] {
  const labels = new Map<string, number>();
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      const l = labelOf(node);
      if (l && !labels.has(l)) labels.set(l, pos);
    }
    return !node.isTextblock;
  });
  if (!labels.size) return [];
  const out: InternalLink[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return true;
    const mark = node.marks.find((m) => m.type.name === 'link');
    const href = mark?.attrs.href as string | undefined;
    if (!href) return false;
    const label = secHrefLabel(href, labels);
    if (label) out.push({ from: pos, to: pos + node.nodeSize, label, repaired: href !== `#${label}` });
    return false;
  });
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
      apply: (tr, prev) => (tr.docChanged ? build(tr.doc) : prev),
    },
    props: {
      decorations: (state) => xrefLinksKey.getState(state),
      handleClick: (view, pos, event) => {
        if (!(event.ctrlKey || event.metaKey)) return false;
        const hit = internalLinks(view.state.doc).find((l) => pos >= l.from && pos <= l.to);
        const at = hit ? headingPos(view.state.doc, hit.label) : null;
        if (at === null) return false;
        c.scrollToPos(at);
        return true;
      },
    },
  });
}
