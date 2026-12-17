import { Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';

export interface ScrollDesk {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly classList: { contains(cls: string): boolean };
}

export interface DocNavEditor {
  state: EditorState;
  view: {
    dom?: { closest?: (selector: string) => ScrollDesk | null } | null;
    dispatch: (tr: Transaction) => void;
  };
}

/** Jump (or extend the selection) to the very start or end of the document, scrolling the page desk to that edge. */
export function jumpDocEdge(editor: DocNavEditor, edge: 'start' | 'end', extend: boolean): boolean {
  const { state, view } = editor;
  const target = edge === 'start' ? Selection.atStart(state.doc) : Selection.atEnd(state.doc);
  const next = extend ? TextSelection.between(state.doc.resolve(state.selection.anchor), target.$head) : target;
  view.dispatch(state.tr.setSelection(next).scrollIntoView());
  const desk = view.dom?.closest?.('.qw-desk');
  if (desk && !desk.classList.contains('is-single-slide')) {
    desk.scrollTop = edge === 'start' ? 0 : desk.scrollHeight;
  }
  return true;
}
