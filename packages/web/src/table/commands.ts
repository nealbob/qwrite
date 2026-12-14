/**
 * Table operations for menus, the context menu and keyboard. Each is a
 * ProseMirror command on the editor state (undoable like any edit).
 */
import type { Editor } from '@tiptap/core';
import { Fragment, Slice, type Node as PMNode, type Schema } from '@tiptap/pm/model';
import { Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { isTableNoteNode, TABLE_NOTE_ATTR } from '../editor/paraStyle';
import {
  CellSelection,
  TableMap,
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  isInTable,
  mergeCells,
  moveTableColumn,
  moveTableRow,
  selectedRect,
  splitCell,
  __clipCells,
  __insertCells,
  __pastedCells,
} from '@tiptap/pm/tables';
import type { PandocInline } from '@qwrite/core/types';
import { columnSpecs, itemsToTail, layoutTable, qwTableClasses, replaceTailClass, setTailClass, setTailId, type ColSpecCell } from './pandoc';

export type Cmd = (state: EditorState, dispatch?: (tr: Transaction) => void) => boolean;

/** The innermost qwTable around the selection (or the NodeSelection itself when the whole table is selected). */
export function findQwTable(state: EditorState): { node: PMNode; pos: number } | null {
  const sel = state.selection as { node?: PMNode; from: number; $from: EditorState['selection']['$from'] };
  if (sel.node?.type.name === 'qwTable') return { node: sel.node, pos: sel.from };
  const $f = state.selection.$from;
  for (let d = $f.depth; d > 0; d--) {
    const n = $f.node(d);
    if (n.type.name === 'qwTable') return { node: n, pos: $f.before(d) };
  }
  if (state.selection instanceof CellSelection) {
    const $c = state.selection.$anchorCell;
    for (let d = $c.depth; d > 0; d--) if ($c.node(d).type.name === 'qwTable') return { node: $c.node(d), pos: $c.before(d) };
  }
  return null;
}

export const inTable = (state: EditorState) => isInTable(state);

// ---------------------------------------------------------------------------
// Creating tables

export interface NewTable {
  rows: number;
  cols: number;
  header: boolean;
  caption?: string;
  label?: string;
  /** Optional cell texts (rows x cols), e.g. from pasted data. */
  data?: string[][];
  aligns?: string[];
}

export function normalizeLabel(label: string): string {
  const l = label.trim().replace(/^#/, '').replace(/\s+/g, '-');
  if (!l) return '';
  return l.startsWith('tbl-') ? l : `tbl-${l}`;
}

const textInlines = (schema: Schema, s: string) => (s ? [schema.text(s)] : []);

export function buildTable(schema: Schema, o: NewTable): PMNode {
  const N = schema.nodes;
  const rows: PMNode[] = [];
  for (let r = 0; r < o.rows; r++) {
    const cells: PMNode[] = [];
    for (let c = 0; c < o.cols; c++) {
      const isHead = o.header && r === 0;
      const type = isHead ? N.tableHeader : N.tableCell;
      // Pandoc drops an all-empty header row when parsing markdown back (treating the table as headless).
      // Pre-fill header placeholders (matching source mode) so the header row survives autosave if left blank.
      const text = o.data ? (o.data[r]?.[c] ?? '') : isHead ? `Column ${c + 1}` : '';
      cells.push(type.create({ colspec: [[o.aligns?.[c] ?? 'AlignDefault', null]] }, N.paragraph.create({ plain: true }, textInlines(schema, text))));
    }
    rows.push(N.tableRow.create(null, cells));
  }
  const label = normalizeLabel(o.label ?? '');
  const capTail: PandocInline[] = label ? itemsToTail([{ kind: 'id', raw: `#${label}` }]) : [];
  return N.qwTable.create({ capTail }, [N.tableCaption.create(null, textInlines(schema, o.caption ?? '')), N.table.create(null, rows)]);
}

/** Insert a table at the cursor (after the current table when inside one); cursor in the first cell. */
export function insertTable(editor: Editor, o: NewTable): void {
  const node = buildTable(editor.schema, o);
  const { state } = editor;
  const tr = state.tr;
  const around = findQwTable(state);
  let at: number;
  if (around) {
    at = around.pos + around.node.nodeSize;
    tr.insert(at, node);
  } else {
    const $f = state.selection.$from;
    // Replace an empty paragraph, else insert after the current top-level-ish block.
    if ($f.parent.type.name === 'paragraph' && $f.parent.childCount === 0 && $f.depth >= 1) {
      at = $f.before();
      tr.replaceWith(at, $f.after(), node);
    } else {
      at = $f.depth >= 1 ? $f.after(1) : $f.pos;
      tr.insert(at, node);
    }
  }
  // First body (or header) cell: qwTable > caption > table > row > cell > paragraph
  const capSize = node.child(0).nodeSize;
  const cellText = at + 1 + capSize + 1 + 1 + 1 + 1;
  const firstCell = node.child(1).firstChild?.firstChild;
  const firstPara = firstCell?.firstChild;
  if (o.header && !o.data && firstPara && firstPara.content.size > 0) {
    // Select the placeholder ("Column 1") so typing replaces it right away.
    tr.setSelection(TextSelection.create(tr.doc, cellText, cellText + firstPara.content.size));
  } else {
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(cellText, tr.doc.content.size))));
  }
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
}

/**
 * Put the cursor in a new paragraph after a table that ends the document (e.g. clicking below or to the
 * right of a trailing table). Returns false when the document does not end with a qwTable.
 */
export function exitTrailingTable(view: EditorView): boolean {
  const { state } = view;
  if (state.doc.lastChild?.type.name !== 'qwTable') return false;
  const para = state.schema.nodes.paragraph;
  if (!para) return false;
  const tr = state.tr.insert(state.doc.content.size, para.create());
  tr.setSelection(Selection.atEnd(tr.doc));
  view.dispatch(tr.scrollIntoView());
  view.focus();
  return true;
}

// ---------------------------------------------------------------------------
// Rows / columns

export const cmds = {
  addRowBefore: addRowBefore as Cmd,
  addRowAfter: addRowAfter as Cmd,
  addColumnBefore: addColumnBefore as Cmd,
  addColumnAfter: addColumnAfter as Cmd,
  deleteRow: deleteRow as Cmd,
  deleteColumn: deleteColumn as Cmd,
  mergeCells: mergeCells as Cmd,
  splitCell: splitCell as Cmd,
};

export const deleteTable: Cmd = (state, dispatch) => {
  const t = findQwTable(state);
  if (!t) return false;
  if (dispatch) {
    const tr = state.tr.delete(t.pos, t.pos + t.node.nodeSize);
    if (tr.doc.childCount === 0) tr.insert(0, state.schema.nodes.paragraph.create());
    dispatch(tr.scrollIntoView());
  }
  return true;
};

export function moveRow(dir: -1 | 1): Cmd {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const rect = selectedRect(state);
    const from = dir < 0 ? rect.top : rect.bottom - 1;
    const to = from + dir;
    if (to < 0 || to >= rect.map.height) return false;
    return moveTableRow({ from, to })(state, dispatch);
  };
}

export function moveColumn(dir: -1 | 1): Cmd {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const rect = selectedRect(state);
    const from = dir < 0 ? rect.left : rect.right - 1;
    const to = from + dir;
    if (to < 0 || to >= rect.map.width) return false;
    return moveTableColumn({ from, to })(state, dispatch);
  };
}

/** Cells (pos, node, column) of the selected rectangle's columns or rows. */
function cellsIn(state: EditorState, rect: { left: number; right: number; top: number; bottom: number }, by: 'col' | 'row' | 'rect') {
  const { map, table, tableStart } = selectedRect(state);
  const seen = new Set<number>();
  const out: Array<{ pos: number; node: PMNode; col: number; row: number }> = [];
  for (let r = 0; r < map.height; r++)
    for (let c = 0; c < map.width; c++) {
      const inCols = c >= rect.left && c < rect.right;
      const inRows = r >= rect.top && r < rect.bottom;
      if ((by === 'col' && !inCols) || (by === 'row' && !inRows) || (by === 'rect' && !(inCols && inRows))) continue;
      const off = map.map[r * map.width + c];
      if (seen.has(off)) continue;
      seen.add(off);
      const cr = map.findCell(off);
      out.push({ pos: tableStart + off, node: table.nodeAt(off)!, col: cr.left, row: cr.top });
    }
  return out;
}

/** Set the alignment of the selected columns (Pandoc ColSpec alignment). */
export function setColumnAlign(align: string): Cmd {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const rect = selectedRect(state);
    if (dispatch) {
      const specs = columnSpecs(rect.table);
      const tr = state.tr;
      for (const { pos, node, col } of cellsIn(state, rect, 'col')) {
        const cs = node.attrs.colspan as number;
        const cur: ColSpecCell[] = (node.attrs.colspec as ColSpecCell[] | null)?.length === cs ? (node.attrs.colspec as ColSpecCell[]) : specs.slice(col, col + cs);
        const next = cur.map((s, k) => (col + k >= rect.left && col + k < rect.right ? [align, s[1]] : s)) as ColSpecCell[];
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, colspec: next });
      }
      dispatch(tr);
    }
    return true;
  };
}

/** The alignment of the column at the cursor. */
export function currentColumnAlign(state: EditorState): string | null {
  if (!isInTable(state)) return null;
  const rect = selectedRect(state);
  return columnSpecs(rect.table)[rect.left]?.[0] ?? null;
}

/** Is row `r` (and so every row above it) a header row? */
function rowIsHead(table: PMNode, r: number): boolean {
  const row = table.child(r);
  let all = row.childCount > 0;
  row.forEach((c) => {
    if (c.type.name !== 'tableHeader') all = false;
  });
  return all;
}

export function headerRowCount(table: PMNode): number {
  let n = 0;
  while (n < table.childCount && rowIsHead(table, n)) n++;
  return n;
}

/** Toggle header rows: rows 0..r become header rows, or rows r.. stop being header rows. */
export const toggleHeaderRow: Cmd = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  const { table, tableStart } = rect;
  const nh = headerRowCount(table);
  const r = rect.top;
  const makeHead = r >= nh;
  if (dispatch) {
    const S = state.schema.nodes;
    const tr = state.tr;
    let pos = tableStart;
    table.forEach((row, _o, ri) => {
      const target = makeHead ? (ri <= r ? S.tableHeader : null) : ri >= r && ri < nh ? S.tableCell : null;
      let cpos = pos + 1;
      row.forEach((cell) => {
        if (target && cell.type !== target) tr.setNodeMarkup(cpos, target, cell.attrs);
        cpos += cell.nodeSize;
      });
      pos += row.nodeSize;
    });
    dispatch(tr);
  }
  return true;
};

/** "Header column": the first column's body cells in bold (markdown has no row headers). */
export const toggleHeaderColumn: Cmd = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const { table, tableStart } = selectedRect(state);
  const bold = state.schema.marks.bold;
  const nh = headerRowCount(table);
  const layout = layoutTable(table);
  const ranges: Array<[number, number]> = [];
  let allBold = true;
  let pos = tableStart;
  table.forEach((row, _o, ri) => {
    let cpos = pos + 1;
    row.forEach((cell, _co, ci) => {
      if (ri >= nh && layout.cells[ri][ci].col === 0) {
        const from = cpos + 1;
        const to = cpos + cell.nodeSize - 1;
        ranges.push([from, to]);
        if (cell.textContent && !state.doc.rangeHasMark(from, to, bold)) allBold = false;
        let textBold = true;
        state.doc.nodesBetween(from, to, (n) => {
          if (n.isText && !bold.isInSet(n.marks)) textBold = false;
        });
        if (!textBold) allBold = false;
      }
      cpos += cell.nodeSize;
    });
    pos += row.nodeSize;
  });
  if (!ranges.length) return false;
  if (dispatch) {
    const tr = state.tr;
    for (const [f, t] of ranges) {
      if (allBold) tr.removeMark(f, t, bold);
      else tr.addMark(f, t, bold.create());
    }
    dispatch(tr);
  }
  return true;
};

/** Clear every column width (Quarto chooses widths). */
export const autoWidths: Cmd = (state, dispatch) => {
  const t = findQwTable(state);
  if (!t) return false;
  if (dispatch) {
    const tr = state.tr;
    t.node.descendants((n, p) => {
      if ((n.type.name === 'tableCell' || n.type.name === 'tableHeader') && n.attrs.colwidth) tr.setNodeMarkup(t.pos + 1 + p, undefined, { ...n.attrs, colwidth: null });
      return n.type.name !== 'tableCell' && n.type.name !== 'tableHeader';
    });
    dispatch(tr);
  }
  return true;
};

/** Equal column widths (written as tbl-colwidths). */
export const equalWidths: Cmd = (state, dispatch) => {
  const t = findQwTable(state);
  if (!t) return false;
  if (dispatch) {
    let table: PMNode | null = null;
    let tpos = 0;
    t.node.forEach((ch, off) => {
      if (ch.type.name === 'table') {
        table = ch;
        tpos = t.pos + 1 + off;
      }
    });
    if (!table) return false;
    const map = TableMap.get(table);
    const w = Math.round(640 / map.width);
    const tr = state.tr;
    (table as PMNode).descendants((n, p) => {
      if (n.type.name === 'tableCell' || n.type.name === 'tableHeader') {
        tr.setNodeMarkup(tpos + 1 + p, undefined, { ...n.attrs, colwidth: new Array(n.attrs.colspan).fill(w) });
        return false;
      }
      return true;
    });
    dispatch(tr);
  }
  return true;
};

/** Set the table's label (Quarto `{#tbl-x}` in the caption). */
export function setLabel(label: string): Cmd {
  return (state, dispatch) => {
    const t = findQwTable(state);
    if (!t) return false;
    if (dispatch) {
      const l = normalizeLabel(label);
      const pattr = t.node.attrs.pattr;
      const tr = state.tr;
      if (pattr?.[0]) tr.setNodeAttribute(t.pos, 'pattr', [l, pattr[1], pattr[2]]);
      else tr.setNodeAttribute(t.pos, 'capTail', setTailId(t.node.attrs.capTail ?? [], l));
      dispatch(tr);
    }
    return true;
  };
}

// ---------------------------------------------------------------------------
// Per-table border styles & page alignment (Quarto caption attribute classes)

export type TableBorderStyle = 'default' | 'bordered' | 'horizontal' | 'borderless';
export type TablePageAlign = 'left' | 'center' | 'right';

const BORDER_CLASSES = ['bordered', 'grid', 'horizontal', 'borderless'] as const;
const ALIGN_CLASSES = ['tbl-align-left', 'tbl-align-center', 'tbl-align-right'] as const;

export function currentTableBorder(state: EditorState): TableBorderStyle | null {
  const t = findQwTable(state);
  if (!t) return null;
  const cls = qwTableClasses(t.node);
  if (cls.includes('borderless')) return 'borderless';
  if (cls.includes('bordered') || cls.includes('grid')) return 'bordered';
  if (cls.includes('horizontal')) return 'horizontal';
  return 'default';
}

export function setTableBorder(style: TableBorderStyle): Cmd {
  return (state, dispatch) => {
    const t = findQwTable(state);
    if (!t) return false;
    if (dispatch) {
      const next = replaceTailClass(t.node.attrs.capTail ?? [], BORDER_CLASSES, style === 'default' ? null : style);
      dispatch(state.tr.setNodeAttribute(t.pos, 'capTail', next));
    }
    return true;
  };
}

export function isTableStriped(state: EditorState): boolean {
  const t = findQwTable(state);
  return !!t && qwTableClasses(t.node).includes('striped');
}

export const toggleTableStriped: Cmd = (state, dispatch) => {
  const t = findQwTable(state);
  if (!t) return false;
  if (dispatch) {
    const on = !qwTableClasses(t.node).includes('striped');
    const next = setTailClass(t.node.attrs.capTail ?? [], 'striped', on);
    dispatch(state.tr.setNodeAttribute(t.pos, 'capTail', next));
  }
  return true;
};

export function currentTableAlign(state: EditorState): TablePageAlign | null {
  const t = findQwTable(state);
  if (!t) return null;
  const cls = qwTableClasses(t.node);
  if (cls.includes('tbl-align-left')) return 'left';
  if (cls.includes('tbl-align-right')) return 'right';
  return 'center';
}

export function setTableAlign(align: TablePageAlign): Cmd {
  return (state, dispatch) => {
    const t = findQwTable(state);
    if (!t) return false;
    if (dispatch) {
      // Centre is the default across preview, PDF and Word, so omit the class for centre unless needed.
      const cls = align === 'center' ? null : `tbl-align-${align}`;
      const next = replaceTailClass(t.node.attrs.capTail ?? [], ALIGN_CLASSES, cls);
      dispatch(state.tr.setNodeAttribute(t.pos, 'capTail', next));
    }
    return true;
  };
};

/** Put the cursor in the caption (adding the caption node when missing). */
export const editCaption: Cmd = (state, dispatch) => {
  const t = findQwTable(state);
  if (!t) return false;
  if (dispatch) {
    const tr = state.tr;
    if (t.node.firstChild?.type.name !== 'tableCaption') tr.insert(t.pos + 1, state.schema.nodes.tableCaption.create());
    const cap = tr.doc.nodeAt(t.pos + 1)!;
    tr.setSelection(TextSelection.create(tr.doc, t.pos + 1 + cap.nodeSize - 1));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/**
 * A note paragraph right below the table ("*Note:* ..."), cursor at its end, inside a
 * `::: {.table-note}` div: a new div, or the one already right after the table (a source after a note).
 */
export function addNote(prefix = 'Note: '): Cmd {
  return (state, dispatch) => {
    const t = findQwTable(state);
    if (!t) return false;
    if (dispatch) {
      const end = t.pos + t.node.nodeSize;
      // Only the word is italic: an emphasis ending in a space is not valid markdown.
      const word = prefix.trimEnd();
      const p = state.schema.nodes.paragraph.create({ plain: false }, [
        state.schema.text(word, [state.schema.marks.italic.create()]),
        state.schema.text(prefix.slice(word.length) || ' '),
      ]);
      const next = state.doc.resolve(end).nodeAfter;
      const tr = state.tr;
      let at: number;
      if (isTableNoteNode(next)) {
        at = end + next!.nodeSize - 1; // end of the existing note's content
        tr.insert(at, p);
      } else {
        tr.insert(end, state.schema.nodes.div.create({ pattr: TABLE_NOTE_ATTR }, p));
        at = end + 1;
      }
      tr.setSelection(TextSelection.create(tr.doc, at + 1 + prefix.length)).setStoredMarks([]);
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/** Select whole rows or columns of the table at `cellPos`. */
export function selectLine(state: EditorState, cellPos: number, kind: 'row' | 'col'): Transaction | null {
  const $cell = state.doc.resolve(cellPos);
  const sel = kind === 'row' ? CellSelection.rowSelection($cell) : CellSelection.colSelection($cell);
  return state.tr.setSelection(sel);
}

// ---------------------------------------------------------------------------
// Pasting

const NUM_RE = /^\s*[-+−(]?\s*[$€£¥]?\s*\d[\d,.  ]*(%|[a-zA-Z]{0,2})?\)?\s*$/;
export const looksNumeric = (s: string) => NUM_RE.test(s) && /\d/.test(s);

/** Tab-separated text (spreadsheet copy) -> rows of cells, or null if not tabular. */
export function parseTsv(text: string): string[][] | null {
  const t = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (!t.includes('\t')) return null;
  const rows = t.split('\n').map((l) => l.split('\t'));
  const w = Math.max(...rows.map((r) => r.length));
  if (w < 2 && rows.length < 2) return null;
  return rows.map((r) => [...r.map((c) => c.trim()), ...new Array(w - r.length).fill('')]);
}

/** Right-align columns whose body cells are all numeric (blank cells ignored). */
export function numericAligns(rows: string[][], header: boolean): string[] {
  const w = rows[0]?.length ?? 0;
  const body = header ? rows.slice(1) : rows;
  return Array.from({ length: w }, (_x, c) => {
    const vals = body.map((r) => r[c] ?? '').filter((v) => v.trim() !== '');
    return vals.length && vals.every(looksNumeric) ? 'AlignRight' : 'AlignDefault';
  });
}

/** Header heuristic for pasted data: the first row is text over numeric columns. */
export function guessHeader(rows: string[][]): boolean {
  if (rows.length < 2) return false;
  const aligns = numericAligns(rows, true);
  return aligns.some((a) => a === 'AlignRight') && rows[0].every((v) => !looksNumeric(v));
}

/** Paste a grid of texts into the current table at the selection (filling and extending it). */
export function pasteCellsInTable(state: EditorState, dispatch: (tr: Transaction) => void, data: string[][]): boolean {
  if (!isInTable(state)) return false;
  const S = state.schema.nodes;
  const rows = data.map((r) => S.tableRow.create(null, r.map((v) => S.tableCell.create(null, S.paragraph.create({ plain: true }, v ? [state.schema.text(v)] : [])))));
  const slice = new Slice(Fragment.from(S.table.create(null, rows)), 0, 0);
  let cells = __pastedCells(slice);
  if (!cells) return false;
  const sel = state.selection;
  const rect = selectedRect(state);
  if (sel instanceof CellSelection) {
    cells = __clipCells(cells, rect.right - rect.left, rect.bottom - rect.top);
    __insertCells(state, dispatch, rect.tableStart, rect, cells);
  } else {
    __insertCells(state, dispatch, rect.tableStart, { left: rect.left, top: rect.top, right: rect.left + 1, bottom: rect.top + 1 }, cells);
  }
  return true;
}

/** Right-align numeric columns of a freshly pasted (HTML) table node. */
export function alignPastedTable(table: PMNode): PMNode {
  const layout = layoutTable(table);
  const texts: string[][] = layout.cells.map((row) => {
    const out = new Array<string>(layout.width).fill('');
    for (const c of row) out[c.col] = c.node.textContent;
    return out;
  });
  let header = headerRowCount(table) > 0;
  const makeHeader = !header && guessHeader(texts);
  if (makeHeader) header = true;
  const aligns = numericAligns(texts, header);
  const S = table.type.schema.nodes;
  const rows: PMNode[] = [];
  table.forEach((row, _o, ri) => {
    const cells: PMNode[] = [];
    row.forEach((cell, _co, ci) => {
      const col = layout.cells[ri][ci].col;
      const cs = cell.attrs.colspan as number;
      const colspec = Array.from({ length: cs }, (_x, k) => [aligns[col + k] ?? 'AlignDefault', null]);
      const type = makeHeader && ri === 0 ? S.tableHeader : cell.type;
      cells.push(type.create({ ...cell.attrs, colspec, colwidth: null }, cell.content));
    });
    rows.push(row.type.create(row.attrs, cells));
  });
  return table.type.create(table.attrs, rows);
}
