import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { Mapping } from '@tiptap/pm/transform';
import type { DocBlock, PandocBlock } from '@qwrite/core/types';
import { eqIgnoringOrigin, toPM } from './doc';
import { syncWithServer } from './sync';
import { pandoc, schema } from './testutil';

const TABLE = `| Variance parameter                 | Estimate  | Profile SE | Lower 95% | Upper 95% |
|------------------------------------|-----------|------------|-----------|-----------|
| a: log SD at 2005                  | 3.571764  | 0.008485   | 3.555134  | 3.588394  |
| b: annual log-SD trend             | -0.006607 | 0.000706   | -0.007991 | -0.005222 |
| c: additional 2020 log-SD effect   | -0.162351 | 0.060784   | -0.281488 | -0.043214 |
`;

function blocks(table: PandocBlock[]): DocBlock[] {
  const mk = (id: string, ast: PandocBlock[], i: number): DocBlock => ({ id, index: i, start: 0, end: 0, source: '', kind: 'paragraph', ast });
  const after = Array.from({ length: 6 }, (_x, i) => mk(`p${i}`, pandoc(`Paragraph ${i} after the table.\n`), i + 2));
  return [mk('h', pandoc('Before the table.\n'), 0), mk('t', table, 1), ...after];
}

/** Position inside the text of the table cell whose text is `text`. */
function cellPos(doc: ReturnType<typeof toPM>, text: string): number {
  let at = -1;
  doc.descendants((n, pos) => {
    if (at < 0 && n.isText && n.text === text) at = pos + 2;
    return at < 0;
  });
  return at;
}

describe('sync after a save: tables re-parsed with other column widths', () => {
  it('keeps the cursor in the same table cell', () => {
    const sent = pandoc(TABLE);
    expect(sent[0].t).toBe('Table');
    // The server writes the table and parses it again; Pandoc derives ColSpec widths from the
    // dash counts, so they come back different (verification ignores widths).
    const back: PandocBlock[] = JSON.parse(JSON.stringify(sent));
    (back[0].c as any[])[2] = (back[0].c as any[])[2].map((cs: any, i: number) => [cs[0], { t: 'ColWidth', c: [0.4, 0.15, 0.15, 0.15, 0.15][i] }]);
    const sentDoc = toPM(blocks(sent), schema);
    expect(sentDoc.child(1).type.name).toBe('qwTable');
    const pos = cellPos(sentDoc, '0.060784');
    expect(pos).toBeGreaterThan(0);
    const state = EditorState.create({ doc: sentDoc, selection: TextSelection.create(sentDoc, pos) });
    const tr = state.tr;
    const r = syncWithServer(tr, sentDoc, new Mapping(), blocks(back), schema);
    expect(r.differs).toBe(true);
    const next = state.apply(tr);
    const $h = next.selection.$head;
    expect($h.parent.textContent).toBe('0.060784');
    expect(next.selection.head).toBe(pos);
    expect(eqIgnoringOrigin(next.doc, toPM(blocks(back), schema))).toBe(true);
  });

  it('patches only the cell whose text changed, cursor elsewhere in the table untouched', () => {
    const sent = pandoc(TABLE);
    const back = pandoc(TABLE.replace('3.571764', '3.5718'));
    (back[0].c as any[])[2] = (back[0].c as any[])[2].map((cs: any) => [cs[0], { t: 'ColWidthDefault' }]);
    const sentDoc = toPM(blocks(sent), schema);
    const pos = cellPos(sentDoc, '-0.043214');
    const state = EditorState.create({ doc: sentDoc, selection: TextSelection.create(sentDoc, pos) });
    const tr = state.tr;
    syncWithServer(tr, sentDoc, new Mapping(), blocks(back), schema);
    const next = state.apply(tr);
    expect(next.selection.$head.parent.textContent).toBe('-0.043214');
    expect(eqIgnoringOrigin(next.doc, toPM(blocks(back), schema))).toBe(true);
  });
});
