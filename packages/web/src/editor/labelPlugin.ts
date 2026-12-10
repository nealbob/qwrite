/**
 * Label chips. Everything that can carry a cross-reference label (headings, figures, tables,
 * display equations, divs with an id) is marked `qw-labelable`; the label itself is a small
 * chip that is hidden until the pointer is over the item or the cursor is in it. Clicking the
 * chip opens the label popover (ui/Popovers.tsx). Headings get their chip as a widget
 * decoration; the other items render <LabelChip> in their node views.
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { DocController } from './controller';
import { labelKind, labelOf, offersLabel } from './labels';

interface LabelState {
  deco: DecorationSet;
  active: number;
}

export const labelKey = new PluginKey<LabelState>('qwLabels');

export function chipText(label: string): string {
  return label ? `#${label}` : '+ label';
}

/** Position of the innermost labelable node around the selection, or -1. */
function activeLabelPos(state: EditorState): number {
  const sel = state.selection;
  const nodeSel = (sel as { node?: PMNode }).node;
  if (nodeSel && labelKind(nodeSel)) return sel.from;
  const $f = sel.$from;
  for (let d = $f.depth; d > 0; d--) {
    if (labelKind($f.node(d))) return $f.before(d);
  }
  return -1;
}

/** True when `tr` only edits text inside a single non-labelable textblock (the common typing path). */
function isPlainInlineEdit(tr: Transaction, oldDoc: PMNode): boolean {
  if (!tr.steps.length) return true;
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i];
    if (!(step instanceof ReplaceStep)) return false;
    const slice = step.slice;
    if (slice.openStart !== 0 || slice.openEnd !== 0) return false;
    for (let j = 0; j < slice.content.childCount; j++) {
      if (!slice.content.child(j).isInline) return false;
    }
    const docBefore = tr.docs[i] ?? oldDoc;
    const $from = docBefore.resolve(step.from);
    const $to = docBefore.resolve(step.to);
    if (!$from.sameParent($to) || !$from.parent.isTextblock || labelKind($from.parent)) return false;
  }
  return true;
}

function build(state: EditorState, c: DocController, active = activeLabelPos(state)): LabelState {
  const decos: Decoration[] = [];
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
  return { deco: DecorationSet.create(state.doc, decos), active };
}

export function labelPlugin(c: DocController): Plugin {
  return new Plugin<LabelState>({
    key: labelKey,
    state: {
      init: (_cfg, state) => build(state, c),
      apply: (tr, prev, old, state) => {
        if (!tr.docChanged) {
          if (!tr.selectionSet) return prev;
          const active = activeLabelPos(state);
          return active === prev.active ? prev : build(state, c, active);
        }
        const active = activeLabelPos(state);
        if (isPlainInlineEdit(tr, old.doc)) {
          const mappedActive = prev.active >= 0 ? tr.mapping.map(prev.active) : -1;
          if (active === mappedActive) return { deco: prev.deco.map(tr.mapping, state.doc), active };
        }
        return build(state, c, active);
      },
    },
    props: { decorations: (state) => labelKey.getState(state)?.deco },
  });
}
