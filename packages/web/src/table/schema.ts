/**
 * Editable tables: schema nodes. Built on Tiptap's MIT table extension
 * (prosemirror-tables underneath: cell selection, merge/split). Column resizing is our own
 * (./resize.ts), not prosemirror-tables'.
 *
 *   qwTable          one Pandoc Table (top-level or nested in any block container)
 *     tableCaption?  the caption's inlines, shown above the table ("Table N: ...")
 *     table          prosemirror-tables table (group `qwTableInner`: never stands alone)
 *       tableRow       pattr (row Attr), foot (row belongs to the TableFoot)
 *         tableHeader / tableCell
 *                      colspan, rowspan, colwidth (px, column resizing),
 *                      pattr (cell Attr), calign (cell Alignment), colspec
 *                      ([alignment, width|null] of every column the cell covers)
 *
 * Head rows are the leading rows made only of header cells. Everything Pandoc
 * carries that the editor does not show is kept in attrs (see ./pandoc.ts), so an
 * untouched table converts back to the identical AST. No React, no DOM at import.
 */
import { Node, mergeAttributes } from '@tiptap/core';
import { Table, TableCell, TableHeader, TableRow, TableView } from '@tiptap/extension-table';
import type { PandocAttr, PandocInline } from '@qwrite/core/types';
import { tailClasses } from './pandoc';

const EMPTY: PandocAttr = ['', [], []];

/** Attribute kept only in the document (never rendered or parsed from HTML). */
function hidden(def: unknown) {
  return { default: def, rendered: false, keepOnSplit: false };
}

const ALIGN_CSS: Record<string, string> = { AlignLeft: 'left', AlignRight: 'right', AlignCenter: 'center' };

/** The effective alignment of a cell: its own override, else its first column's. */
export function cellAlign(attrs: Record<string, any>): string | null {
  const own = attrs.calign as string | undefined;
  if (own && own !== 'AlignDefault') return ALIGN_CSS[own] ?? null;
  const spec = attrs.colspec as Array<[string, number | null]> | null;
  return spec?.[0] ? (ALIGN_CSS[spec[0][0]] ?? null) : null;
}

function cellAttributes(parent: Record<string, any> | undefined) {
  const { align: _drop, ...rest } = parent ?? {};
  return {
    ...rest,
    pattr: hidden(EMPTY),
    calign: hidden('AlignDefault'),
    colspec: {
      default: null,
      keepOnSplit: false,
      parseHTML: () => null,
      renderHTML: (attrs: Record<string, any>) => {
        const a = cellAlign(attrs);
        return a ? { style: `text-align: ${a}` } : {};
      },
    },
  };
}

export const QTableCell = TableCell.extend({
  addAttributes() {
    return cellAttributes(this.parent?.());
  },
});

export const QTableHeader = TableHeader.extend({
  addAttributes() {
    return cellAttributes(this.parent?.());
  },
});

export const QTableRow = TableRow.extend({
  addAttributes() {
    return { pattr: hidden(EMPTY), foot: hidden(false) };
  },
});

/**
 * Tiptap's table view, but a table with explicit column widths fills the
 * text width: the px widths become percentages (they are relative widths in
 * the document anyway, see ./pandoc.ts).
 */
class QTableView extends TableView {
  constructor(node: ConstructorParameters<typeof TableView>[0], cellMinWidth: number, view: ConstructorParameters<typeof TableView>[2], attrs?: Record<string, unknown>) {
    super(node, cellMinWidth, view, attrs);
    this.fit();
  }
  update(node: Parameters<TableView['update']>[0]): boolean {
    const ok = super.update(node);
    if (ok) this.fit();
    return ok;
  }
  private fit() {
    const total = parseFloat(this.table.style.width);
    if (!total || this.table.style.width.endsWith('%')) return;
    for (const col of Array.from(this.colgroup.children) as HTMLElement[]) {
      const w = parseFloat(col.style.width);
      if (w) col.style.width = `${(w / total) * 100}%`;
    }
    this.table.style.width = '100%';
  }
}

/** The grid itself. Only allowed inside a qwTable. */
export const QTableGrid = Table.extend({
  group: 'qwTableInner',
}).configure({ resizable: false, cellMinWidth: 32, allowTableNodeSelection: false, View: QTableView });

export const TableCaption = Node.create({
  name: 'tableCaption',
  content: 'inline*',
  defining: true,
  isolating: true,
  parseHTML() {
    return [{ tag: 'div[data-qw="table-caption"]' }, { tag: 'caption' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-qw': 'table-caption', class: 'qw-tcap' }), 0];
  },
});

/**
 * One Pandoc Table. Attrs hold the parts of the AST that are not cells:
 * pattr (Table Attr), short (short caption), capTail (the trailing Quarto
 * attribute inlines of the caption, e.g. ` {#tbl-x tbl-colwidths="[30,70]"}`),
 * capType (Plain/Para of the caption block), capEmptyBlock (caption was a block
 * with no inlines), headAttr / bodyAttr / footAttr, rowHeadColumns.
 */
export const QwTable = Node.create({
  name: 'qwTable',
  group: 'block',
  content: 'tableCaption? table',
  defining: true,
  isolating: true,
  addAttributes() {
    return {
      pattr: hidden(EMPTY),
      short: hidden(null),
      capTail: hidden([]),
      capType: hidden(null),
      capEmptyBlock: hidden(false),
      headAttr: hidden(EMPTY),
      bodyAttr: hidden(EMPTY),
      footAttr: hidden(EMPTY),
      rowHeadColumns: hidden(0),
      /** Loaded from a table that needed a grid table (see pmToTable widths). */
      wasGrid: hidden(false),
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-qw="qwtable"]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const cls = [...((node.attrs.pattr as PandocAttr | undefined)?.[1] ?? []), ...tailClasses((node.attrs.capTail as PandocInline[]) ?? [])];
    const extra: string[] = ['qw-tbl'];
    if (cls.includes('borderless')) extra.push('qw-tbl-borderless');
    else if (cls.includes('bordered') || cls.includes('grid')) extra.push('qw-tbl-bordered');
    else if (cls.includes('horizontal')) extra.push('qw-tbl-horizontal');
    if (cls.includes('striped')) extra.push('qw-tbl-striped');
    if (cls.includes('tbl-align-left')) extra.push('qw-tbl-align-left');
    else if (cls.includes('tbl-align-right')) extra.push('qw-tbl-align-right');
    else if (cls.includes('tbl-align-center')) extra.push('qw-tbl-align-center');
    return ['div', mergeAttributes(HTMLAttributes, { 'data-qw': 'qwtable', class: extra.join(' ') }), 0];
  },
});

export const tableSchemaExtensions = [QwTable, TableCaption, QTableGrid, QTableRow, QTableHeader, QTableCell];
