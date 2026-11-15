/**
 * Label chips. Everything that can carry a cross-reference label (headings, figures, tables,
 * display equations, divs with an id) is marked `qw-labelable`; the label itself is a small
 * chip that is hidden until the pointer is over the item or the cursor is in it. Clicking the
 * chip opens the label popover (ui/Popovers.tsx). Headings get their chip as a widget
 * decoration; the other items render <LabelChip> in their node views.
 */
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { DocController } from './controller';
import { labelKind, labelOf, offersLabel } from './labels';

export const labelKey = new PluginKey<DecorationSet>('qwLabels');

export function chipText(label: string): string {
  return label ? `#${label}` : '+ label';
}

function build(state: EditorState, c: DocController): DecorationSet {
  const decos: Decoration[] = [];
  const sel = state.selection;
  // The innermost labelable node around the selection shows its chip.
  let active = -1;
  const $f = sel.$from;
  const nodeSel = (sel as any).node;
  if (nodeSel && labelKind(nodeSel)) active = sel.from;
  else
    for (let d = $f.depth; d > 0; d--) {
      if (labelKind($f.node(d))) {
        active = $f.before(d);
        break;
      }
    }
  state.doc.descendants((node, pos) => {
    const kind = labelKind(node);
    if (kind && offersLabel(node)) {
      const label = labelOf(node);
      const cls = ['qw-labelable', label ? 'qw-has-label' : 'qw-no-label', pos === active ? 'qw-label-active' : ''].filter(Boolean).join(' ');
      decos.push(Decoration.node(pos, pos + node.nodeSize, { class: cls }));
      if (kind === 'heading') {
        decos.push(
          Decoration.widget(
            pos + node.nodeSize - 1,
            (view, getPos) => {
              const b = document.createElement('button');
              b.className = 'qw-label-chip';
              b.type = 'button';
              b.contentEditable = 'false';
              b.tabIndex = -1;
              b.textContent = chipText(label);
              b.title = label ? `Label @${label}: click to rename or remove` : 'Click to add a label for cross-references';
              b.addEventListener('mousedown', (e) => e.preventDefault());
              b.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const at = getPos();
                if (typeof at !== 'number') return;
                const $p = view.state.doc.resolve(at);
                const r = b.getBoundingClientRect();
                c.openPopover({ kind: 'label', pos: $p.before($p.depth), rect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right } });
              });
              return b;
            },
            { side: 1, key: `lbl:${label}`, ignoreSelection: true, stopEvent: () => true },
          ),
        );
      }
    }
    return !node.isTextblock && kind !== 'table' && node.type.name !== 'table';
  });
  return DecorationSet.create(state.doc, decos);
}

export function labelPlugin(c: DocController): Plugin {
  return new Plugin<DecorationSet>({
    key: labelKey,
    state: {
      init: (_cfg, state) => build(state, c),
      apply: (tr, prev, _old, state) => (tr.docChanged || tr.selectionSet ? build(state, c) : prev),
    },
    props: { decorations: (state) => labelKey.getState(state) },
  });
}
