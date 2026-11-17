import { describe, expect, it } from 'vitest';
import { EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { DocBlock, PandocBlock } from '@qwrite/core/types';
import { blockToPM, pmToBlocks, ONE_LINE_REFS_RE } from '../pandoc/blocks';
import { buildBookkeeping, fromPM, toPM } from '../pandoc/doc';
import { normalize, pandoc, schema } from '../pandoc/testutil';
import { computeDerived } from './derived';
import { closeRefsDivTr, findRefs, insertRefsTr } from './refs';

function block(id: string, md: string, index: number): DocBlock {
  return { id, index, start: 0, end: 0, source: md, kind: 'paragraph', ast: pandoc(md) };
}

describe('reference list div (::: {#refs})', () => {
  it('an empty refs div is a refsBlock atom that converts back to the same Div', () => {
    for (const md of ['::: {#refs}\n:::\n', '::: {#refs .small key="v"}\n:::\n', ':::{#refs}\n:::\n']) {
      const [b] = pandoc(md);
      expect(b.t).toBe('Div');
      const n = blockToPM(b, schema);
      expect(n.type.name).toBe('refsBlock');
      expect(n.isAtom).toBe(true);
      expect(normalize(pmToBlocks(n))).toEqual([normalize(b)]);
    }
  });

  it('a refs div with content stays an editable div, content kept', () => {
    const [b] = pandoc('::: {#refs}\nSome text.\n:::\n');
    const n = blockToPM(b, schema);
    expect(n.type.name).toBe('div');
    expect(normalize(pmToBlocks(n))).toEqual([normalize(b)]);
  });

  it('an untouched refs div is saved as keep, and is found by derived data', () => {
    const blocks = [block('a', '# References\n', 0), block('r', '::: {#refs}\n:::\n', 1), block('c', '# Appendix\n', 2)];
    const doc = toPM(blocks, schema);
    expect(doc.child(1).type.name).toBe('refsBlock');
    const bk = buildBookkeeping(doc, blocks);
    expect(fromPM(doc, bk)).toEqual([{ keep: 'a' }, { keep: 'r' }, { keep: 'c' }]);
    expect(computeDerived(doc).refsPos).toBe(doc.child(0).nodeSize);
    expect(findRefs(doc)).toBe(doc.child(0).nodeSize);
  });

  it('Insert > Reference list here adds one after the current block, or selects the existing one', () => {
    const blocks = [block('a', 'Alpha text.\n', 0), block('b', 'Beta text.\n', 1)];
    const doc = toPM(blocks, schema);
    let state = EditorState.create({ doc, selection: TextSelection.create(doc, 3) });
    state = state.apply(insertRefsTr(state)!);
    expect(state.doc.childCount).toBe(3);
    expect(state.doc.child(1).type.name).toBe('refsBlock');
    expect(state.doc.child(0).textContent).toBe('Alpha text.'); // not split
    expect(state.selection).toBeInstanceOf(NodeSelection);
    expect(state.selection.from).toBe(state.doc.child(0).nodeSize);
    const ast = fromPM(state.doc, buildBookkeeping(doc, blocks));
    expect(ast).toEqual([{ keep: 'a' }, { ast: [{ t: 'Div', c: [['refs', [], []], []] }] }, { keep: 'b' }]);
    // A second time: no new div, the existing one is selected.
    const moved = state.apply(state.tr.setSelection(TextSelection.create(state.doc, state.doc.content.size - 2)));
    const again = moved.apply(insertRefsTr(moved)!);
    expect(again.doc.childCount).toBe(3);
    expect(again.selection.from).toBe(state.doc.child(0).nodeSize);
  });

  it('an empty paragraph is replaced by the new refs div', () => {
    const doc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, schema.text('x')), schema.nodes.paragraph.create()]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 4) });
    const next = state.apply(insertRefsTr(state)!);
    expect(next.doc.childCount).toBe(2);
    expect(next.doc.child(1).type.name).toBe('refsBlock');
  });

  it('recognises the one-line :::{#refs}::: form, which opens a div running to the end', () => {
    expect(ONE_LINE_REFS_RE.test(':::{#refs}:::')).toBe(true);
    expect(ONE_LINE_REFS_RE.test('::: {#refs} :::')).toBe(true);
    expect(ONE_LINE_REFS_RE.test('::: {#refs}')).toBe(false);
    expect(ONE_LINE_REFS_RE.test(':::{#refsx}:::')).toBe(false);
    // What Pandoc makes of it: an unclosed div that swallows what follows.
    const ast = pandoc('# References\n\n:::{#refs}:::\n\n# Appendix\n\nText.\n');
    expect(ast.map((b) => b.t)).toEqual(['Header', 'Div']);
    expect((ast[1].c as [unknown, PandocBlock[]])[1].map((b) => b.t)).toEqual(['Header', 'Para']);
  });

  it('"Put the references here" closes a refs div that holds content, as one edit of its block', () => {
    const md = ':::{#refs}:::\n\n# Appendix\n\nText.\n';
    const blocks = [block('h', '# References\n', 0), { ...block('r', md, 1), kind: 'div' as const }];
    const doc = toPM(blocks, schema);
    expect(doc.child(1).type.name).toBe('div');
    const state = EditorState.create({ doc });
    const pos = doc.child(0).nodeSize;
    const next = state.apply(closeRefsDivTr(state, pos)!);
    expect([0, 1, 2, 3].map((i) => next.doc.child(i).type.name)).toEqual(['heading', 'refsBlock', 'heading', 'paragraph']);
    expect(next.selection.from).toBe(pos);
    const items = fromPM(next.doc, buildBookkeeping(doc, blocks));
    expect(items).toEqual([
      { keep: 'h' },
      { origin: 'r', ast: pandoc('::: {#refs}\n:::\n\n# Appendix\n\nText.\n') },
    ]);
    expect(closeRefsDivTr(next, pos)).toBeNull();
  });
});
