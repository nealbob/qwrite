/**
 * Builds (`::: {.fragment}` / `::: {.incremental}`) are marked quietly: their bar, label and step numbers show
 * only on hover or while the cursor is inside. This plugin gives the build div holding the selection `is-sel-in`.
 */
import { Plugin } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

const BUILD = ['fragment', 'incremental', 'nonincremental'];

export function buildFocusPlugin(): Plugin {
  return new Plugin({
    props: {
      decorations(state) {
        const { $from } = state.selection;
        const decos: Decoration[] = [];
        for (let d = $from.depth; d > 0; d--) {
          const n = $from.node(d);
          const cls = (n.attrs.pattr?.[1] ?? []) as string[];
          if (n.type.name === 'div' && cls.some((c) => BUILD.includes(c))) {
            const pos = $from.before(d);
            decos.push(Decoration.node(pos, pos + n.nodeSize, { class: 'is-sel-in' }));
          }
        }
        return decos.length ? DecorationSet.create(state.doc, decos) : null;
      },
    },
  });
}
