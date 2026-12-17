import { describe, expect, it } from 'vitest';
import { EditorState, Selection, TextSelection } from '@tiptap/pm/state';
import { schema } from '../pandoc/testutil';
import { jumpDocEdge } from './docNav';

function makeEditor(initialPos: number, singleSlide = false) {
  const doc = schema.nodes.doc.create(null, [
    schema.nodes.paragraph.create(null, schema.text('First paragraph')),
    schema.nodes.tocBlock.create(),
    schema.nodes.paragraph.create(null, schema.text('Middle paragraph')),
    schema.nodes.refsBlock.create(),
    schema.nodes.paragraph.create(null, schema.text('Last paragraph')),
  ]);
  let state = EditorState.create({ doc, selection: TextSelection.create(doc, initialPos) });
  const desk = {
    scrollTop: 500,
    scrollHeight: 2400,
    classList: { contains: (cls: string) => singleSlide && cls === 'is-single-slide' },
  };
  const editor = {
    get state() {
      return state;
    },
    view: {
      dom: { closest: (sel: string) => (sel === '.qw-desk' ? desk : null) },
      dispatch(tr: any) {
        state = state.apply(tr);
      },
    },
  };
  return { editor, desk, doc };
}

describe('jumpDocEdge (Ctrl+Home / Ctrl+End)', () => {
  it('jumps to the very start and very end of the document and scrolls the desk', () => {
    const { editor, desk, doc } = makeEditor(25);
    expect(jumpDocEdge(editor, 'start', false)).toBe(true);
    expect(editor.state.selection.from).toBe(Selection.atStart(doc).from);
    expect(editor.state.selection.empty).toBe(true);
    expect(desk.scrollTop).toBe(0);

    expect(jumpDocEdge(editor, 'end', false)).toBe(true);
    expect(editor.state.selection.from).toBe(Selection.atEnd(doc).from);
    expect(editor.state.selection.empty).toBe(true);
    expect(desk.scrollTop).toBe(desk.scrollHeight);
  });

  it('extends selection with Shift to start or end of the document', () => {
    const { editor, doc } = makeEditor(25);
    expect(jumpDocEdge(editor, 'start', true)).toBe(true);
    expect(editor.state.selection.anchor).toBe(25);
    expect(editor.state.selection.head).toBe(Selection.atStart(doc).head);

    expect(jumpDocEdge(editor, 'end', true)).toBe(true);
    expect(editor.state.selection.anchor).toBe(25);
    expect(editor.state.selection.head).toBe(Selection.atEnd(doc).head);
  });

  it('leaves desk.scrollTop alone in single-slide mode', () => {
    const { editor, desk } = makeEditor(25, true);
    expect(jumpDocEdge(editor, 'start', false)).toBe(true);
    expect(desk.scrollTop).toBe(500);
  });
});
