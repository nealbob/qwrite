import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import type { DocBlock } from '@qwrite/core/types';
import { docToAst, toPM } from '../pandoc/doc';
import { pandoc, schema } from '../pandoc/testutil';
import { applyStyle, currentStyle, exitTableNoteOnEnter, styleLabel, withUnnumbered } from './paraStyle';
import { addNote } from '../table/commands';

function load(md: string) {
  const blocks: DocBlock[] = pandoc(md).map((b, i) => ({ id: `b${i}`, index: i, start: 0, end: 0, source: '', kind: 'other', ast: [b] }));
  return toPM(blocks, schema);
}

/** State with the cursor inside the first text node containing `needle` (after its first character). */
function stateAt(md: string, needle: string): EditorState {
  const doc = load(md);
  let pos = -1;
  doc.descendants((n, p) => {
    if (pos < 0 && n.isText && n.text!.includes(needle)) pos = p + n.text!.indexOf(needle) + 1;
    return pos < 0;
  });
  return EditorState.create({ doc, selection: TextSelection.create(doc, pos) });
}

const md = (s: EditorState) =>
  JSON.stringify(docToAst(s.doc));

describe('paragraph styles (visual)', () => {
  it('reports the style at the cursor', () => {
    expect(currentStyle(stateAt('# Intro {#sec-i}\n\nText.\n', 'Intro'))).toBe('1');
    expect(currentStyle(stateAt('## Abstract {.unnumbered}\n', 'Abstract'))).toBe('2u');
    expect(currentStyle(stateAt('##### Deep {-}\n', 'Deep'))).toBe('5u');
    expect(currentStyle(stateAt('::: {.table-note}\nNote: x.\n:::\n', 'Note'))).toBe('note');
    expect(currentStyle(stateAt('::: {.other}\nPlain.\n:::\n', 'Plain'))).toBe('0');
    expect(styleLabel('5u')).toBe('Heading 5 (unnumbered)');
  });

  it('adds and removes unnumbered, keeping id, classes and attributes', () => {
    const s = stateAt('# Methods {#sec-m .x key="v"}\n', 'Methods');
    const s2 = s.apply(applyStyle(s, '2u')!);
    expect(s2.doc.firstChild!.attrs.level).toBe(2);
    expect(s2.doc.firstChild!.attrs.pattr).toEqual(['sec-m', ['x', 'unnumbered'], [['key', 'v']]]);
    expect(currentStyle(s2)).toBe('2u');
    const s3 = s2.apply(applyStyle(s2, '2')!);
    expect(s3.doc.firstChild!.attrs.pattr).toEqual(['sec-m', ['x'], [['key', 'v']]]);
    expect(s3.doc.firstChild!.attrs.origin).toBe('b0');
    const p = stateAt('Abstract\n', 'Abstract');
    const p2 = p.apply(applyStyle(p, '1u')!);
    expect(md(p2)).toContain('"Header","c":[1,["abstract",["unnumbered"],[]]');
    expect(withUnnumbered(['', ['-'], []], true)).toEqual(['', ['-'], []]);
    expect(withUnnumbered(['', ['-'], []], false)).toEqual(['', [], []]);
    // Normal turns the heading back into a paragraph
    const n = p2.apply(applyStyle(p2, '0')!);
    expect(n.doc.firstChild!.type.name).toBe('paragraph');
  });

  it('wraps paragraphs in a table note and unwraps them with Normal', () => {
    const s = stateAt('| a |\n|---|\n| 1 |\n\nNote: made up.\n\nAfter.\n', 'made');
    const w = s.apply(applyStyle(s, 'note')!);
    const div = w.doc.child(1);
    expect(div.type.name).toBe('div');
    expect(div.attrs.pattr).toEqual(['', ['table-note'], []]);
    expect(div.attrs.origin).toBe('b1'); // an edit of the paragraph's block
    expect(div.firstChild!.attrs.origin).toBeNull();
    expect(currentStyle(w)).toBe('note');
    expect(applyStyle(w, 'note')).toBeNull();
    const u = w.apply(applyStyle(w, '0')!);
    expect(u.doc.child(1).type.name).toBe('paragraph');
    expect(u.doc.child(1).attrs.origin).toBe('b1');
    expect(u.selection.$from.parent.textContent).toBe('Note: made up.');
    expect(md(u)).toBe(md(s));
  });

  it('Enter in an empty last paragraph leaves the note', () => {
    const s = stateAt('::: {.table-note}\nNote: x.\n:::\n', 'Note');
    const end = s.selection.$from.end();
    const tr = s.tr.setSelection(TextSelection.create(s.doc, end)).split(end);
    const e = s.apply(tr);
    const out = e.apply(exitTableNoteOnEnter(e)!);
    expect(out.doc.childCount).toBe(2);
    expect(out.doc.child(0).childCount).toBe(1);
    expect(out.doc.child(1).type.name).toBe('paragraph');
    expect(out.selection.$from.parent).toBe(out.doc.child(1));
    expect(exitTableNoteOnEnter(s)).toBeNull();
  });

  it('Table > Add note puts the note in a .table-note div, and a source after it in the same div', () => {
    const s = stateAt('| a |\n|---|\n| 1 |\n\nAfter.\n', '1');
    let st = s;
    addNote('Note: ')(st, (tr) => (st = st.apply(tr)));
    expect(st.doc.child(1).type.name).toBe('div');
    expect(st.doc.child(1).attrs.pattr).toEqual(['', ['table-note'], []]);
    expect(st.selection.$from.parent.textContent).toBe('Note: ');
    st = EditorState.create({ doc: st.doc, selection: TextSelection.create(st.doc, s.selection.from) }); // back in the table
    addNote('Source: ')(st, (tr) => (st = st.apply(tr)));
    expect(st.doc.child(1).childCount).toBe(2);
    expect(st.doc.child(1).child(1).textContent).toBe('Source: ');
  });
});

describe('Title / Subtitle styles', () => {
  const ast = (s: EditorState) => ({ blocks: docToAst(s.doc) as unknown as Array<{ t: string; c: any }> });
  it('wraps a plain paragraph in a title block as a .tb-title span', () => {
    const s = stateAt('My Report\n\nBody.\n', 'My');
    const s2 = s.apply(applyStyle(s, 'tb-title')!);
    const [div, body] = ast(s2).blocks;
    expect(div.t).toBe('Div');
    expect(div.c[0][1]).toEqual(['title-block']);
    const span = div.c[1][0].c[0];
    expect(span.t).toBe('Span');
    expect(span.c[0][1]).toEqual(['tb-title']);
    expect(body.t).toBe('Para');
    expect(currentStyle(s2)).toBe('tb-title');
  });
  it('turns a heading into a subtitle, and back to Normal drops the span', () => {
    const s = stateAt('::: {.title-block}\n[Big]{.tb-title}\n\n## Smaller\n:::\n', 'Smaller');
    const s2 = s.apply(applyStyle(s, 'tb-subtitle')!);
    const div = ast(s2).blocks[0];
    expect(div.c[1]).toHaveLength(2);
    expect(div.c[1][1].t).toBe('Para');
    expect(div.c[1][1].c[0].c[0][1]).toEqual(['tb-subtitle']);
    expect(currentStyle(s2)).toBe('tb-subtitle');
    const s3 = s2.apply(applyStyle(s2, '0')!);
    expect(currentStyle(s3)).toBe('0');
  });
  it('uses the cover classes on the cover, without a title block', () => {
    const s = stateAt('::: {.cover}\nCover words\n:::\n', 'Cover');
    const s2 = s.apply(applyStyle(s, 'tb-title')!);
    const div = ast(s2).blocks[0];
    expect(div.c[0][1]).toEqual(['cover']);
    expect(div.c[1][0].c[0].c[0][1]).toEqual(['cover-title']);
  });
});
