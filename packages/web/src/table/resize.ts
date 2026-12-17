/**
 * Dragging a table's column borders. Replaces prosemirror-tables' own column resizing.
 *
 *  - Dragging the border between columns i and i+1 moves exactly that border under the pointer:
 *    only those two columns change and the table keeps its width (see ./widths.ts).
 *  - While dragging, only the DOM changes. The document is changed once, on mouse-up (one undo
 *    step); saving and page layout wait until then (`tableStore.resizing`).
 *  - The grab area is 12px wide, the cursor is col-resize, and a guide line shows the border.
 *  - Double-click on a border fits the column to its content.
 */
import { Plugin } from '@tiptap/pm/state';
import type { Transaction } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { TableMap } from '@tiptap/pm/tables';
import { columnPx, layoutTable } from './pandoc';
import { tableStore } from './store';
import { MIN_COL, commitWidths, dragBorder, fitBorder, scaleTo } from './widths';

/** Half the grab area on each side of a border (px). */
const HIT = 6;
/** Pointer travel before a press becomes a drag (px). */
const SLOP = 2;

const isCell = (n: PMNode) => n.type.name === 'tableCell' || n.type.name === 'tableHeader';

interface Hit {
  /** Border between column `border` and `border + 1`. */
  border: number;
  /** Position of the `table` node. */
  tablePos: number;
  /** Client x of the border. */
  x: number;
}

/** Which column border is under the pointer, if any. */
function hitAt(view: EditorView, e: MouseEvent): Hit | null {
  if (!view.editable) return null;
  const target = e.target as HTMLElement | null;
  const cell = target?.closest?.('td, th') as HTMLElement | null;
  if (!cell || !view.dom.contains(cell)) return null;
  let pos: number;
  try {
    pos = view.posAtDOM(cell, 0);
  } catch {
    return null;
  }
  const $p = view.state.doc.resolve(pos);
  let d = $p.depth;
  while (d > 0 && !isCell($p.node(d))) d--;
  if (d < 3) return null;
  const table = $p.node(d - 2);
  if (table.type.name !== 'table') return null;
  const tablePos = $p.before(d - 2);
  const map = TableMap.get(table);
  const colStart = map.colCount($p.before(d) - $p.start(d - 2));
  const colEnd = colStart + (($p.node(d).attrs.colspan as number) || 1);
  const r = cell.getBoundingClientRect();
  if (r.right - e.clientX <= HIT && colEnd < map.width) return { border: colEnd - 1, tablePos, x: r.right };
  if (e.clientX - r.left <= HIT && colStart > 0) return { border: colStart - 1, tablePos, x: r.left };
  return null;
}

function tableEl(view: EditorView, tablePos: number): HTMLTableElement | null {
  const dom = view.nodeDOM(tablePos) as HTMLElement | null;
  return (dom?.querySelector?.('table') as HTMLTableElement | null) ?? (dom instanceof HTMLTableElement ? dom : null);
}

/** Rendered column widths (layout px) of a table. */
function measure(view: EditorView, tablePos: number, table: PMNode): number[] {
  const map = TableMap.get(table);
  const start = tablePos + 1;
  const out: number[] = [];
  for (let c = 0; c < map.width; c++) {
    let w = 0;
    for (let r = 0; r < map.height && !w; r++) {
      const off = map.map[r * map.width + c];
      const cell = table.nodeAt(off);
      if (!cell || cell.attrs.colspan !== 1) continue;
      const dom = view.nodeDOM(start + off) as HTMLElement | null;
      if (dom?.offsetWidth) w = dom.offsetWidth;
    }
    if (!w) {
      // only covered by spanning cells: share their width
      for (let r = 0; r < map.height && !w; r++) {
        const off = map.map[r * map.width + c];
        const cell = table.nodeAt(off);
        const dom = view.nodeDOM(start + off) as HTMLElement | null;
        if (cell && dom?.offsetWidth) w = dom.offsetWidth / (cell.attrs.colspan as number);
      }
    }
    out.push(w || 80);
  }
  return out;
}

/** Store px widths on the cells (only the cells whose widths differ). */
function setCellWidths(tr: Transaction, tablePos: number, table: PMNode, px: number[]): Transaction {
  const layout = layoutTable(table);
  let rpos = tablePos + 1;
  table.forEach((row, _o, ri) => {
    let cpos = rpos + 1;
    row.forEach((cell, _co, ci) => {
      const col = layout.cells[ri][ci].col;
      const w = px.slice(col, col + (cell.attrs.colspan as number));
      if (JSON.stringify(w) !== JSON.stringify(cell.attrs.colwidth)) tr.setNodeMarkup(cpos, undefined, { ...cell.attrs, colwidth: w });
      cpos += cell.nodeSize;
    });
    rpos += row.nodeSize;
  });
  return tr;
}

/** Fixed widths while dragging, so the DOM is exactly what will be committed. */
function applyDom(el: HTMLTableElement, widths: number[]) {
  const cols = Array.from(el.querySelectorAll(':scope > colgroup > col')) as HTMLElement[];
  widths.forEach((w, k) => {
    if (cols[k]) {
      cols[k].style.width = `${w}px`;
      cols[k].style.minWidth = '';
    }
  });
}

interface Snapshot {
  table: string;
  cols: string[];
}

function snapshot(el: HTMLTableElement): Snapshot {
  return { table: el.style.cssText, cols: (Array.from(el.querySelectorAll(':scope > colgroup > col')) as HTMLElement[]).map((c) => c.style.cssText) };
}

function restore(el: HTMLTableElement, s: Snapshot) {
  el.style.cssText = s.table;
  (Array.from(el.querySelectorAll(':scope > colgroup > col')) as HTMLElement[]).forEach((c, k) => (c.style.cssText = s.cols[k] ?? ''));
}

export function columnResizePlugin(): Plugin {
  return new Plugin({
    view(view) {
      const guide = document.createElement('div');
      guide.className = 'qw-col-guide';
      guide.style.display = 'none';
      document.body.appendChild(guide);
      (view as any).__qwGuide = guide;
      return {
        destroy() {
          guide.remove();
          document.body.classList.remove('qw-col-resizing');
          tableStore.set({ resizing: false });
        },
      };
    },
    props: {
      handleDOMEvents: {
        mousemove(view, e) {
          if (e.buttons) return false;
          const guide = (view as any).__qwGuide as HTMLElement;
          const hit = hitAt(view, e);
          view.dom.classList.toggle('qw-col-hover', !!hit);
          if (!hit) {
            guide.style.display = 'none';
            return false;
          }
          const el = tableEl(view, hit.tablePos);
          if (!el) return false;
          const r = el.getBoundingClientRect();
          Object.assign(guide.style, { display: 'block', left: `${hit.x - 1}px`, top: `${r.top}px`, height: `${r.height}px` });
          guide.classList.remove('is-drag');
          return false;
        },
        mouseleave(view) {
          view.dom.classList.remove('qw-col-hover');
          ((view as any).__qwGuide as HTMLElement).style.display = 'none';
          return false;
        },
        mousedown(view, e) {
          if (e.button !== 0) return false;
          const hit = hitAt(view, e);
          if (!hit) return false;
          const table = view.state.doc.nodeAt(hit.tablePos);
          const el = tableEl(view, hit.tablePos);
          if (!table || !el) return false;
          e.preventDefault();
          startDrag(view, hit, el, table, e);
          return true;
        },
        dblclick(view, e) {
          const hit = hitAt(view, e);
          if (!hit) return false;
          const table = view.state.doc.nodeAt(hit.tablePos);
          const el = tableEl(view, hit.tablePos);
          if (!table || !el) return false;
          e.preventDefault();
          fitColumn(view, hit, el, table);
          return true;
        },
      },
    },
  });
}

/** Widths in drag space: measured, scaled so that the table fills the text width (as it will once committed). */
function dragSpace(view: EditorView, hit: Hit, el: HTMLTableElement, table: PMNode) {
  const measured = measure(view, hit.tablePos, table);
  const total = measured.reduce((s, x) => s + x, 0);
  const wrap = el.parentElement as HTMLElement | null;
  const target = Math.max(total, wrap?.clientWidth ?? total);
  return { measured, widths: scaleTo(measured, target), total: target };
}

function commit(view: EditorView, hit: Hit, table: PMNode, widths: number[], after: number[]) {
  const node = view.state.doc.nodeAt(hit.tablePos);
  if (!node || node.type.name !== 'table') return;
  const layout = layoutTable(node);
  const attrPx = columnPx(node, layout);
  const px = commitWidths(attrPx, widths, hit.border, [after[hit.border], after[hit.border + 1]]);
  const tr = setCellWidths(view.state.tr, hit.tablePos, node, px);
  if (tr.docChanged) view.dispatch(tr.setMeta('qwColumnResize', true));
}

function startDrag(view: EditorView, hit: Hit, el: HTMLTableElement, table: PMNode, down: MouseEvent) {
  const guide = (view as any).__qwGuide as HTMLElement;
  const zoom = el.getBoundingClientRect().width / (el.offsetWidth || 1) || 1;
  let started = false;
  let snap: Snapshot | null = null;
  let space: ReturnType<typeof dragSpace> | null = null;
  let current: number[] = [];
  tableStore.set({ resizing: true });

  const begin = () => {
    started = true;
    snap = snapshot(el);
    space = dragSpace(view, hit, el, table);
    current = space.widths;
    el.style.width = `${space.total}px`;
    el.style.minWidth = '';
    el.style.tableLayout = 'fixed';
    applyDom(el, space.widths);
    document.body.classList.add('qw-col-resizing');
    guide.classList.add('is-drag');
    const r = el.getBoundingClientRect();
    Object.assign(guide.style, { display: 'block', top: `${r.top}px`, height: `${r.height}px` });
  };

  const move = (ev: MouseEvent) => {
    if (!started) {
      if (Math.abs(ev.clientX - down.clientX) < SLOP) return;
      begin();
    }
    const dx = (ev.clientX - down.clientX) / zoom;
    current = dragBorder(space!.widths, hit.border, dx, MIN_COL);
    applyDom(el, current);
    // the guide stays on the border: its x follows the left column's change
    guide.style.left = `${hit.x - 1 + (current[hit.border] - space!.widths[hit.border]) * zoom}px`;
  };

  const finish = (apply: boolean) => {
    window.removeEventListener('mousemove', move, true);
    window.removeEventListener('mouseup', up, true);
    window.removeEventListener('keydown', key, true);
    document.body.classList.remove('qw-col-resizing');
    guide.style.display = 'none';
    guide.classList.remove('is-drag');
    if (started && snap && space) {
      const changed = current.some((w, k) => Math.abs(w - space!.widths[k]) > 0.01);
      if (apply && changed) commit(view, hit, table, space.widths, current);
      else restore(el, snap);
      // after a commit the node view recomputes its own widths; make sure nothing of ours lingers
      if (apply && changed) requestAnimationFrame(() => el.style.removeProperty('table-layout'));
    }
    tableStore.set({ resizing: false });
    view.dom.focus({ preventScroll: true });
  };
  const up = () => finish(true);
  const key = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      finish(false);
    }
  };
  window.addEventListener('mousemove', move, true);
  window.addEventListener('mouseup', up, true);
  window.addEventListener('keydown', key, true);
}

/** Double-click on a border: the column on its left takes the width its content needs. */
function fitColumn(view: EditorView, hit: Hit, el: HTMLTableElement, table: PMNode) {
  const { widths } = dragSpace(view, hit, el, table);
  const snap = snapshot(el);
  // natural widths: let the browser size the table to its content
  el.style.tableLayout = 'auto';
  el.style.width = 'max-content';
  el.style.minWidth = '';
  (Array.from(el.querySelectorAll(':scope > colgroup > col')) as HTMLElement[]).forEach((c) => (c.style.width = ''));
  const natural = measure(view, hit.tablePos, table);
  restore(el, snap);
  const next = fitBorder(widths, hit.border, natural[hit.border], MIN_COL);
  if (next.some((w, k) => Math.abs(w - widths[k]) > 0.5)) commit(view, hit, table, widths, next);
}
