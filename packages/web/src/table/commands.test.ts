import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state';
import { CellSelection, mergeCells, addColumnAfter, addRowAfter } from '@tiptap/pm/tables';
import { undo, history } from '@tiptap/pm/history';
import { EditorState as CMState } from '@codemirror/state';
import { pmToBlocks } from '../pandoc/blocks';
import { pandoc, schema } from '../pandoc/testutil';
import { buildTable, currentTableAlign, currentTableBorder, guessHeader, isTableStriped, numericAligns, parseTsv, setColumnAlign, setTableAlign, setTableBorder, toggleHeaderColumn, toggleHeaderRow, toggleTableStriped, pasteCellsInTable, moveRow } from './commands';
import { inserts } from '../source/commands';

function stateWith(node = buildTable(schema, { rows: 3, cols: 3, header: true, caption: 'Prices', label: 'prices' })) {
  const doc = schema.nodes.doc.create(null, [node]);
  // cursor in the first body cell, column 0
  let pos = -1;
  doc.descendants((n, p) => {
    if (pos < 0 && n.type.name === 'tableCell') pos = p + 2;
    return pos < 0;
  });
  return EditorState.create({ doc, selection: TextSelection.create(doc, pos), plugins: [history()] });
}

const run = (s: EditorState, cmd: (st: EditorState, d?: (tr: Transaction) => void) => boolean) => {
  let out = s;
  expect(cmd(s, (tr) => (out = s.apply(tr)))).toBe(true);
  return out;
};
const tableOf = (s: EditorState) => pmToBlocks(s.doc.child(0))[0];

describe('table commands', () => {
  it('a new table maps to a Pandoc table with caption and label', () => {
    const t = tableOf(stateWith());
    expect(t.c[3][1]).toHaveLength(1); // header row
    expect(t.c[4][0][3]).toHaveLength(2);
    expect(JSON.stringify(t.c[1][1])).toContain('{#tbl-prices}');
  });

  it('aligns columns, toggles header rows and bolds the stub column', () => {
    let s = stateWith();
    s = run(s, setColumnAlign('AlignRight'));
    expect(tableOf(s).c[2][0][0].t).toBe('AlignRight');
    s = run(s, toggleHeaderRow); // first body row joins the header
    expect(tableOf(s).c[3][1]).toHaveLength(2);
    s = run(s, toggleHeaderRow); // and leaves it again
    expect(tableOf(s).c[3][1]).toHaveLength(1);
    s = run(s, (st, d) => pasteCellsInTable(st, d!, [['North', '1'], ['South', '2']]));
    s = run(s, toggleHeaderColumn);
    expect(JSON.stringify(tableOf(s).c[4][0][3][0][1][0][4])).toContain('Strong');
  });

  it('merging cells gives a span; new rows and columns get the column spec; undo restores', () => {
    let s = stateWith();
    s = run(s, setColumnAlign('AlignRight'));
    const before = tableOf(s);
    // select first body row, columns 0-1
    let cells: number[] = [];
    s.doc.descendants((n, p) => {
      if (n.type.name === 'tableCell') cells.push(p);
      return true;
    });
    s = s.apply(s.tr.setSelection(CellSelection.create(s.doc, cells[0], cells[1])));
    s = run(s, mergeCells);
    expect(tableOf(s).c[4][0][3][0][1][0][3]).toBe(2);
    s = run(s, addRowAfter);
    s = run(s, addColumnAfter);
    expect(tableOf(s).c[2]).toHaveLength(4);
    let u = s;
    while (undo(u, (tr) => (u = u.apply(tr))));
    expect(tableOf(u)).toEqual(tableOf(stateWith()));
    void before;
    cells = [];
  });

  it('pre-fills header placeholders so empty headers survive markdown round-trip', () => {
    const t = tableOf(stateWith());
    const headText = JSON.stringify(t.c[3][1][0]);
    expect(headText).toContain('Column');
    expect(headText).toContain('1');
  });

  it('sets per-table border styles, striped rows, and horizontal page alignment', () => {
    let s = stateWith();
    expect(currentTableBorder(s)).toBe('default');
    expect(isTableStriped(s)).toBe(false);
    expect(currentTableAlign(s)).toBe('center');

    s = run(s, setTableBorder('bordered'));
    expect(currentTableBorder(s)).toBe('bordered');
    expect(JSON.stringify(tableOf(s).c[1][1])).toContain('.bordered');

    s = run(s, toggleTableStriped);
    expect(isTableStriped(s)).toBe(true);
    expect(JSON.stringify(tableOf(s).c[1][1])).toContain('.striped');

    s = run(s, setTableAlign('left'));
    expect(currentTableAlign(s)).toBe('left');
    expect(JSON.stringify(tableOf(s).c[1][1])).toContain('.tbl-align-left');

    s = run(s, setTableAlign('center'));
    expect(currentTableAlign(s)).toBe('center');
    expect(JSON.stringify(tableOf(s).c[1][1])).not.toContain('tbl-align-');

    s = run(s, setTableBorder('default'));
    expect(currentTableBorder(s)).toBe('default');
    expect(JSON.stringify(tableOf(s).c[1][1])).not.toContain('.bordered');
  });

  it('moves rows', () => {
    let s = stateWith();
    s = run(s, (st, d) => pasteCellsInTable(st, d!, [['a'], ['b']]));
    s = s.apply(s.tr.setSelection(stateWith().selection.map(s.doc, s.tr.mapping)));
    s = run(s, moveRow(1));
    const rows = tableOf(s).c[4][0][3];
    expect(JSON.stringify(rows[0])).toContain('"b"');
  });
});

describe('pasting spreadsheet data', () => {
  it('parses TSV and right-aligns numeric columns', () => {
    const rows = parseTsv('Crop\tArea\tShare\r\nWheat\t12,480\t41%\r\nBarley\t4,310\t13%\r\n')!;
    expect(rows).toHaveLength(3);
    expect(guessHeader(rows)).toBe(true);
    expect(numericAligns(rows, true)).toEqual(['AlignDefault', 'AlignRight', 'AlignRight']);
    expect(parseTsv('no tabs here')).toBeNull();
  });
});

describe('source mode insert', () => {
  it('inserts a pipe table skeleton that pandoc reads with its caption', () => {
    const st = CMState.create({ doc: 'Text.\n\n' });
    const next = st.update(inserts.table({ rows: 3, cols: 2, caption: 'Cap', label: 'x' })(st)!).state;
    const md = next.doc.toString();
    const t = pandoc(md).find((b) => b.t === 'Table')!;
    expect(t).toBeTruthy();
    expect(t.t).toBe('Table');
    expect(JSON.stringify(t.c[1])).toContain('{#tbl-x}');
    expect(t.c[4][0][3]).toHaveLength(2);
  });
});
