/**
 * HTML comments (`<!-- ... -->`) arrive as raw html nodes. They stay in the document (and are
 * saved verbatim) but are hidden in visual mode unless "Show HTML comments" is on.
 */
import { Extension } from '@tiptap/core';
import { NodeSelection, Plugin, Selection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

export function isHtmlComment(format: unknown, text: unknown): boolean {
  return format === 'html' && typeof text === 'string' && /^<!--[\s\S]*-->$/.test(text.trim());
}

/**
 * Arrow keys select a selectable atom; for a hidden comment that would leave the caret "stuck"
 * on something invisible, so such a selection is moved on in the direction of travel.
 */
export const HtmlCommentSkip = Extension.create({
  name: 'qwHtmlCommentSkip',
  addProseMirrorPlugins() {
    let view: EditorView | null = null;
    return [
      new Plugin({
        view(v) {
          view = v;
          return {};
        },
        appendTransaction(trs, oldState, state) {
          const sel = state.selection;
          if (!view || !trs.some((t) => t.selectionSet) || !(sel instanceof NodeSelection)) return null;
          const n = sel.node;
          if ((n.type.name !== 'rawBlock' && n.type.name !== 'rawInline') || !isHtmlComment(n.attrs.format, n.attrs.text)) return null;
          const dom = view.nodeDOM(sel.from) as HTMLElement | null;
          if (!dom || dom.nodeType !== 1 || dom.getClientRects().length > 0) return null; // visible: normal selection
          const forward = sel.from >= oldState.selection.from;
          const next = Selection.near(state.doc.resolve(forward ? sel.to : sel.from), forward ? 1 : -1);
          return next.eq(sel) ? null : state.tr.setSelection(next);
        },
      }),
    ];
  },
});
