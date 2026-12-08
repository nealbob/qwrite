/**
 * Columns (`:::: columns` holding `::: {.column width="50%"}` divs) in the visual editor:
 *  - a paragraph is kept after columns that end the document, so the text can go on below them;
 *  - `setColumnWidths` saves the widths a drag of the line between two columns gives (BlockViews DivView).
 */
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';

type PandocAttr = [string, string[], Array<[string, string]>];

const classesOf = (n: PMNode | null | undefined): string[] => ((n?.attrs.pattr as PandocAttr | undefined)?.[1] ?? []);
export const isColumns = (n: PMNode | null | undefined) => n?.type.name === 'div' && classesOf(n).includes('columns');
export const isColumn = (n: PMNode | null | undefined) => n?.type.name === 'div' && classesOf(n).includes('column');

/** The paragraph to add after columns that end the document (null: none needed). */
export function trailingParagraphTr(state: EditorState): Transaction | null {
  const last = state.doc.lastChild;
  const para = state.schema.nodes.paragraph;
  if (!isColumns(last) || !para) return null;
  return state.tr.insert(state.doc.content.size, para.create()).setMeta('addToHistory', false);
}

/**
 * Put the cursor after columns that end the document, adding the paragraph there if need be (a click
 * below the text, or Down / Right at its very end). False: the document does not end with columns.
 */
export function exitTrailingColumns(view: EditorView): boolean {
  if (!isColumns(view.state.doc.lastChild)) return false;
  let tr = view.state.tr;
  if (isColumns(tr.doc.lastChild)) tr = trailingParagraphTr(view.state) ?? tr;
  tr.setSelection(Selection.atEnd(tr.doc));
  view.dispatch(tr.scrollIntoView());
  view.focus();
  return true;
}

export function columnsPlugin(): Plugin {
  return new Plugin({
    key: new PluginKey('qwColumns'),
    appendTransaction: (trs, _old, state) => (trs.some((t) => t.docChanged) ? trailingParagraphTr(state) : null),
    props: {
      handleKeyDown(view, e) {
        if ((e.key !== 'ArrowDown' && e.key !== 'ArrowRight') || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
        const { state } = view;
        if (!state.selection.empty || state.selection.from !== Selection.atEnd(state.doc).from || !isColumns(state.doc.lastChild)) return false;
        return exitTrailingColumns(view);
      },
    },
  });
}

/**
 * Set the `width` of the columns in the `:::: columns` div at `pos`: `widths[i]` (a percentage) for its
 * i-th column, null to leave that one as it is. One undo step.
 */
export function setColumnWidths(view: EditorView, pos: number, widths: Array<number | null>): void {
  const cols = view.state.doc.nodeAt(pos);
  if (!isColumns(cols)) return;
  const tr = view.state.tr;
  let i = 0;
  cols!.forEach((child, offset) => {
    const w = widths[i++];
    if (w == null || !isColumn(child)) return;
    const [id, classes, kv] = child.attrs.pattr as PandocAttr;
    const pct = `${Math.round(w)}%`;
    const rest = kv.filter(([k]) => k !== 'width');
    tr.setNodeMarkup(pos + 1 + offset, undefined, { ...child.attrs, pattr: [id, classes, [['width', pct], ...rest]] });
  });
  if (tr.docChanged) view.dispatch(tr);
}
