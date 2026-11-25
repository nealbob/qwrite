/**
 * Up/Down out of a line that holds `[text]{.right}`.
 *
 * The right-aligned span is a float, and the line also ends in a widget (the label chip). Chrome's
 * own caret movement cannot leave such a line: ArrowDown parks the caret at the start of the span
 * and stays there. So on the first/last line of a textblock with a right span, the editor moves
 * the caret itself: to the neighbouring textblock, at the same horizontal position when that line
 * is on screen, else at its near end. Shift extends the selection.
 */
import { Plugin, Selection, TextSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import type { PandocAttr } from '@qwrite/core/types';

/** Whether a textblock holds a `{.right}` span. */
export function hasRightSpan(block: PMNode): boolean {
  let found = false;
  block.forEach((child) => {
    if (found) return;
    for (const m of child.marks) {
      const classes = (m.attrs.pattr as PandocAttr | undefined)?.[1];
      if (m.type.name === 'span' && classes?.includes('right')) found = true;
    }
  });
  return found;
}

function moveVertically(view: EditorView, dir: 1 | -1, extend: boolean): boolean {
  const { state } = view;
  const sel = state.selection;
  if (!(sel instanceof TextSelection)) return false;
  const $head = sel.$head;
  if (!$head.parent.isTextblock || !hasRightSpan($head.parent)) return false;
  // Within the block (a heading that wraps, say) the browser still does better.
  if (!view.endOfTextblock(dir > 0 ? 'down' : 'up')) return false;
  const $edge = state.doc.resolve(dir > 0 ? $head.after() : $head.before());
  const found = Selection.findFrom($edge, dir, true);
  if (!found) return true; // first/last block: nowhere to go, and the browser would not move either
  let target = found.$head.pos;
  // Same column on the neighbouring line, when it is on screen (posAtCoords needs the viewport).
  const x = view.coordsAtPos(sel.head).left;
  const line = view.coordsAtPos(target, dir);
  const hit = view.posAtCoords({ left: x, top: (line.top + line.bottom) / 2 });
  if (hit) {
    const $hit = state.doc.resolve(hit.pos);
    if ($hit.parent.isTextblock && $hit.start() === found.$head.start()) target = hit.pos;
  }
  const next = extend ? TextSelection.create(state.doc, sel.anchor, target) : TextSelection.create(state.doc, target);
  view.dispatch(state.tr.setSelection(next).scrollIntoView());
  return true;
}

export function rightNavPlugin(): Plugin {
  return new Plugin({
    props: {
      handleKeyDown(view, e) {
        if (e.altKey || e.ctrlKey || e.metaKey) return false;
        if (e.key === 'ArrowDown') return moveVertically(view, 1, e.shiftKey);
        if (e.key === 'ArrowUp') return moveVertically(view, -1, e.shiftKey);
        return false;
      },
    },
  });
}
