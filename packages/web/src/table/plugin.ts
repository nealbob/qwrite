/**
 * Table behaviour in the editor: keyboard (Enter in cells), keeping cell attrs
 * consistent after prosemirror-tables operations, pasting spreadsheet/HTML data,
 * the context menu, hover handles at row/column edges, column-width capture for
 * resizing, and the "table note" styling of a Note:/Source: paragraph after a table.
 */
import { Extension } from '@tiptap/core';
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { CellSelection, TableMap, __pastedCells, __insertCells, __clipCells, addRowAfter, addColumnAfter, isInTable, selectedRect } from '@tiptap/pm/tables';
import { columnSpecs, columnPx, layoutTable, type ColSpecCell } from './pandoc';
import { alignPastedTable, exitTrailingTable, findQwTable, guessHeader, insertTable, numericAligns, parseTsv, pasteCellsInTable, selectLine } from './commands';
import { tableStore } from './store';
import { columnResizePlugin } from './resize';

const isCell = (n: PMNode) => n.type.name === 'tableCell' || n.type.name === 'tableHeader';

/** Every cell holds one paragraph and nothing spans: a pipe-table-like grid. */
function isSimple(table: PMNode): boolean {
  let simple = true;
  table.descendants((n) => {
    if (!simple) return false;
    if (isCell(n)) {
      if (n.attrs.colspan > 1 || n.attrs.rowspan > 1 || n.childCount > 1 || n.firstChild?.type.name !== 'paragraph') simple = false;
      return false;
    }
    return true;
  });
  return simple;
}

/** Enter in a cell of a simple table: move to the cell below (adding a row at the end). */
function enterDown(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  if (!isInTable(state) || state.selection instanceof CellSelection) return false;
  const rect = selectedRect(state);
  if (!isSimple(rect.table)) return false;
  if (!dispatch) return true;
  let tr = state.tr;
  let table = rect.table;
  let map = rect.map;
  if (rect.bottom >= map.height) {
    let added: Transaction | null = null;
    addRowAfter(state, (t) => (added = t));
    if (!added) return false;
    tr = added;
    table = tr.doc.nodeAt(rect.tableStart - 1)!;
    map = TableMap.get(table);
  }
  const off = map.map[Math.min(rect.bottom, map.height - 1) * map.width + rect.left];
  const cell = table.nodeAt(off)!;
  const end = rect.tableStart + off + cell.nodeSize - 2;
  tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1));
  dispatch(tr.scrollIntoView());
  return true;
}

// ---------------------------------------------------------------------------
// Consistency of cell attrs

function fixTables(state: EditorState): Transaction | null {
  const tr = state.tr;
  const captions: number[] = [];
  state.doc.descendants((n, pos) => {
    if (n.isTextblock) return false;
    if (n.type.name !== 'qwTable') return true;
    if (n.firstChild?.type.name !== 'tableCaption') captions.push(pos + 1);
    n.forEach((ch, off) => {
      if (ch.type.name !== 'table') return;
      const tpos = pos + 1 + off;
      const layout = layoutTable(ch);
      const specs = columnSpecs(ch, layout);
      let rpos = tpos + 1;
      ch.forEach((row, _ro, ri) => {
        let cpos = rpos + 1;
        row.forEach((cell, _co, ci) => {
          const col = layout.cells[ri][ci].col;
          const cs = cell.attrs.colspan as number;
          const cur = cell.attrs.colspec as ColSpecCell[] | null;
          let attrs: Record<string, unknown> | null = null;
          if (!cur || cur.length !== cs) attrs = { ...cell.attrs, colspec: specs.slice(col, col + cs) };
          if (attrs) tr.setNodeMarkup(cpos, undefined, attrs);
          cpos += cell.nodeSize;
        });
        rpos += row.nodeSize;
      });
    });
    return false;
  });
  for (const p of captions.reverse()) tr.insert(p, state.schema.nodes.tableCaption.create());
  return tr.docChanged ? tr.setMeta('addToHistory', true) : null;
}

// ---------------------------------------------------------------------------
// Paste

function mapFragment(f: Fragment, fn: (n: PMNode) => PMNode): Fragment {
  const out: PMNode[] = [];
  f.forEach((n) => {
    const m = fn(n);
    out.push(m === n && !n.isLeaf ? n.copy(mapFragment(n.content, fn)) : m);
  });
  return Fragment.from(out);
}

function firstTable(slice: Slice): PMNode | null {
  let t: PMNode | null = null;
  slice.content.descendants((n) => {
    if (t) return false;
    if (n.type.name === 'table') {
      t = n;
      return false;
    }
    return true;
  });
  return t;
}

function handlePaste(view: EditorView, event: ClipboardEvent, slice: Slice): boolean {
  const text = event.clipboardData?.getData('text/plain') ?? '';
  const html = event.clipboardData?.getData('text/html') ?? '';
  const state = view.state;
  if (/<table[\s>]/i.test(html)) {
    if (!isInTable(state)) return false; // parsed into a qwTable; aligned in transformPasted
    const t = firstTable(slice);
    if (!t) return false;
    let cells = __pastedCells(new Slice(Fragment.from(t), 0, 0));
    if (!cells) return false;
    const rect = selectedRect(state);
    if (state.selection instanceof CellSelection) {
      cells = __clipCells(cells, rect.right - rect.left, rect.bottom - rect.top);
      __insertCells(state, view.dispatch, rect.tableStart, rect, cells);
    } else __insertCells(state, view.dispatch, rect.tableStart, { left: rect.left, top: rect.top, right: rect.left + 1, bottom: rect.top + 1 }, cells);
    return true;
  }
  const data = parseTsv(text);
  if (!data) return false;
  if (isInTable(state)) return pasteCellsInTable(state, view.dispatch, data);
  const header = guessHeader(data);
  const editor = (view.dom as any).editor;
  if (!editor) return false;
  insertTable(editor, { rows: data.length, cols: data[0].length, header, data, aligns: numericAligns(data, header) });
  return true;
}

function transformPasted(slice: Slice): Slice {
  let has = false;
  slice.content.descendants((n) => {
    if (n.type.name === 'table') has = true;
    return !has;
  });
  if (!has) return slice;
  return new Slice(mapFragment(slice.content, (n) => (n.type.name === 'table' ? alignPastedTable(n) : n)), slice.openStart, slice.openEnd);
}

// ---------------------------------------------------------------------------
// Notes under tables

const NOTE_RE = /^(Notes?|Sources?)\s*:/;

function noteDecorations(doc: PMNode): DecorationSet {
  const decos: Decoration[] = [];
  const scan = (n: PMNode, base: number) => {
    let prevTable = false;
    let prevNote = false;
    n.forEach((ch, off) => {
      const p = base + off;
      const isNote = ch.type.name === 'paragraph' && (prevTable || prevNote) && NOTE_RE.test(ch.textContent);
      if (isNote) decos.push(Decoration.node(p, p + ch.nodeSize, { class: 'qw-table-note' }));
      prevNote = isNote;
      prevTable = ch.type.name === 'qwTable';
    });
  };
  scan(doc, 0);
  doc.descendants((n, pos) => {
    if (n.isTextblock || n.type.name === 'qwTable') return false;
    if (n.type.name === 'callout' || n.type.name === 'div' || n.type.name === 'blockquote') scan(n, pos + 1);
    return true;
  });
  return DecorationSet.create(doc, decos);
}

// ---------------------------------------------------------------------------
// Hover handles

class Handles {
  private col: HTMLElement;
  private row: HTMLElement;
  /** Top-left corner: select the whole table (caption included). */
  private corner: HTMLElement;
  private cellPos = -1;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private view: EditorView) {
    const mk = (kind: 'col' | 'row') => {
      const el = document.createElement('div');
      el.className = `qw-tbl-handle qw-tbl-handle-${kind}`;
      el.contentEditable = 'false';
      const bar = document.createElement('button');
      bar.className = 'qw-tbl-handle-bar';
      bar.title = kind === 'col' ? 'Select column' : 'Select row';
      bar.tabIndex = -1;
      const plus = document.createElement('button');
      plus.className = 'qw-tbl-handle-plus';
      plus.textContent = '+';
      plus.title = kind === 'col' ? 'Insert column to the right' : 'Insert row below';
      plus.tabIndex = -1;
      el.append(bar, plus);
      bar.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.select(kind);
      });
      plus.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.add(kind);
      });
      el.addEventListener('mouseenter', () => clearTimeout(this.hideTimer));
      el.addEventListener('mouseleave', () => this.hideSoon());
      document.body.appendChild(el);
      return el;
    };
    this.col = mk('col');
    this.row = mk('row');
    this.corner = document.createElement('button');
    this.corner.className = 'qw-tbl-handle qw-tbl-handle-corner';
    this.corner.title = 'Select table';
    this.corner.tabIndex = -1;
    this.corner.contentEditable = 'false';
    this.corner.addEventListener('mousedown', (e) => {
      e.preventDefault();
      this.selectTable();
    });
    this.corner.addEventListener('mouseenter', () => clearTimeout(this.hideTimer));
    this.corner.addEventListener('mouseleave', () => this.hideSoon());
    document.body.appendChild(this.corner);
    view.dom.addEventListener('mousemove', this.onMove);
    view.dom.addEventListener('mouseleave', this.onLeave);
    window.addEventListener('scroll', this.hide, true);
    this.hide();
  }

  private onMove = (e: MouseEvent) => {
    const cell = (e.target as HTMLElement).closest?.('td, th') as HTMLElement | null;
    if (!cell || !this.view.dom.contains(cell) || !this.view.editable) return;
    const table = cell.closest('table')!;
    let pos: number;
    try {
      pos = this.view.posAtDOM(cell, 0);
    } catch {
      return;
    }
    const $p = this.view.state.doc.resolve(pos);
    let d = $p.depth;
    while (d > 0 && !isCell($p.node(d))) d--;
    if (d <= 0) return;
    this.cellPos = $p.before(d);
    clearTimeout(this.hideTimer);
    const tr = table.getBoundingClientRect();
    const cr = cell.getBoundingClientRect();
    Object.assign(this.col.style, { display: 'flex', left: `${cr.left}px`, top: `${tr.top - 12}px`, width: `${cr.width}px` });
    Object.assign(this.row.style, { display: 'flex', left: `${tr.left - 12}px`, top: `${cr.top}px`, height: `${cr.height}px` });
    Object.assign(this.corner.style, { display: 'block', left: `${tr.left - 14}px`, top: `${tr.top - 14}px` });
  };

  private onLeave = (e: MouseEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to && (this.col.contains(to) || this.row.contains(to) || this.corner.contains(to))) return;
    this.hideSoon();
  };

  private hideSoon() {
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(this.hide, 400);
  }

  hide = () => {
    this.col.style.display = 'none';
    this.row.style.display = 'none';
    this.corner.style.display = 'none';
  };

  private selectTable() {
    if (this.cellPos < 0) return;
    const $p = this.view.state.doc.resolve(this.cellPos);
    for (let d = $p.depth; d > 0; d--) {
      if ($p.node(d).type.name !== 'qwTable') continue;
      this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, $p.before(d))));
      break;
    }
    this.view.focus();
  }

  private select(kind: 'col' | 'row') {
    if (this.cellPos < 0) return;
    const tr = selectLine(this.view.state, this.cellPos, kind);
    if (tr) this.view.dispatch(tr);
    this.view.focus();
  }

  private add(kind: 'col' | 'row') {
    if (this.cellPos < 0) return;
    const state = this.view.state;
    const sel = TextSelection.near(state.doc.resolve(this.cellPos + 1));
    const st = state.apply(state.tr.setSelection(sel));
    const run = kind === 'col' ? addColumnAfter : addRowAfter;
    let out: Transaction | null = null;
    run(st, (t) => (out = t));
    if (out) {
      // Re-base onto the real state: same steps after the selection change.
      const tr = state.tr.setSelection(sel);
      for (const step of (out as Transaction).steps) tr.step(step);
      this.view.dispatch(tr);
    }
    this.view.focus();
    this.hide();
  }

  update() {}

  destroy() {
    this.view.dom.removeEventListener('mousemove', this.onMove);
    this.view.dom.removeEventListener('mouseleave', this.onLeave);
    window.removeEventListener('scroll', this.hide, true);
    this.col.remove();
    this.row.remove();
    this.corner.remove();
  }
}

// ---------------------------------------------------------------------------

const notesKey = new PluginKey<DecorationSet>('qwTableNotes');

export const TableBehaviour = Extension.create({
  name: 'qwTableBehaviour',
  priority: 200,
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state } = this.editor;
        const $f = state.selection.$from;
        if ($f.parent.type.name === 'tableCaption') {
          // Enter in the caption: go to the first cell.
          const t = findQwTable(state);
          if (!t) return false;
          const cap = t.node.firstChild!;
          const sel = TextSelection.near(state.doc.resolve(t.pos + 1 + cap.nodeSize + 3));
          this.editor.view.dispatch(state.tr.setSelection(sel));
          return true;
        }
        return enterDown(state, this.editor.view.dispatch);
      },
      'Shift-Enter': () => {
        if (!isInTable(this.editor.state)) return false;
        // A new paragraph inside the cell (the table is then written as a grid table).
        return this.editor.commands.splitBlock();
      },
    };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (trs, _old, state) => (trs.some((t) => t.docChanged) ? fixTables(state) : null),
        props: {
          handlePaste,
          transformPasted,
          handleDOMEvents: {
            mousedown: (view, e) => {
              if (e.button !== 0 || view.state.doc.lastChild?.type.name !== 'qwTable') return false;
              const target = e.target as HTMLElement | null;
              if (!target || target.closest('td, th, .qw-tcap, button, input')) return false;
              const lastPos = view.state.doc.content.size - view.state.doc.lastChild.nodeSize;
              const dom = view.nodeDOM(lastPos) as HTMLElement | null;
              const tbl = dom?.querySelector('table');
              if (!dom || !tbl) return false;
              const tr = tbl.getBoundingClientRect();
              // Click below the trailing table, or to its right inside its wrapper: create a paragraph below it.
              if (e.clientY > tr.bottom || (dom.contains(target) && e.clientX > tr.right)) {
                e.preventDefault();
                return exitTrailingTable(view);
              }
              return false;
            },
            contextmenu: (view, e) => {
              const cell = (e.target as HTMLElement).closest?.('td, th, .qw-tcap');
              if (!cell || !view.dom.contains(cell)) return false;
              const sel = view.state.selection;
              if (!(sel instanceof CellSelection)) {
                const at = view.posAtCoords({ left: e.clientX, top: e.clientY });
                if (at) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at.pos))));
              }
              e.preventDefault();
              tableStore.set({ menu: { x: e.clientX, y: e.clientY } });
              return true;
            },
          },
        },
        view: (view) => new Handles(view),
      }),
      columnResizePlugin(),
      new Plugin<DecorationSet>({
        key: notesKey,
        state: {
          init: (_c, state) => noteDecorations(state.doc),
          apply: (tr, prev) => (tr.docChanged ? noteDecorations(tr.doc) : prev),
        },
        props: { decorations: (state) => notesKey.getState(state) },
      }),
    ];
  },
});
