/**
 * Pandoc `Table` <-> qwTable node, losslessly.
 *
 * Pandoc 3 Table: [attr, [short, captionBlocks], colspecs, [headAttr, headRows],
 *   bodies: [[attr, rowHeadColumns, intermediateHeadRows, rows]], [footAttr, footRows]]
 * Row: [attr, cells]; Cell: [attr, alignment, rowspan, colspan, blocks].
 *
 * Mapping
 * - Caption: one Plain/Para block (or none). Its trailing Quarto attribute
 *   (` {#tbl-x tbl-colwidths="[30,70]"}`) is cut off into `capTail` so the caption
 *   node shows only the text; it is re-attached verbatim on the way back.
 * - Column specs live on the cells (`colspec`: one [alignment, width] per column
 *   covered), so they follow rows/columns through every prosemirror-tables
 *   operation; a column's spec is read from its first single-column cell.
 * - Column widths shown and resized in the editor are the cells' `colwidth` (px):
 *   from `tbl-colwidths` when present, else from non-default ColSpec widths. If the
 *   px widths still match what was loaded, ColSpecs and capTail are emitted
 *   unchanged; a resize writes `tbl-colwidths` (integer percentages summing to
 *   100) into the caption attribute and keeps the ColSpecs; clearing every width
 *   ("Auto widths") removes `tbl-colwidths` and sets ColWidthDefault.
 * - Head rows are header cells; body rows and foot rows (`foot` attr) are normal
 *   cells. Row, cell, head, body and foot attrs, cell alignment and
 *   rowHeadColumns are kept in attrs.
 * A table the editor cannot hold exactly (several bodies, intermediate head
 * rows, ragged or overlapping spans, a caption that is not one Plain/Para, an
 * empty Plain in a cell...) returns null: the caller shows it read-only.
 */
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import type { PandocAttr, PandocBlock, PandocInline } from '@qwrite/core/types';

type Align = 'AlignLeft' | 'AlignRight' | 'AlignCenter' | 'AlignDefault';
export type ColSpecCell = [string, number | null];

/** Nominal table width (px) used to turn relative widths into column widths in the editor. */
export const TABLE_PX = 640;
export const MIN_COL_PX = 32;

// ---------------------------------------------------------------------------
// Caption attribute ({#tbl-x key="value"})

export interface CapAttrItem {
  kind: 'id' | 'class' | 'kv';
  raw: string;
  key?: string;
  value?: string;
}

const ITEM_RE = /\s*(#[^\s{}]+|\.[^\s{}]+|([A-Za-z_][\w.:-]*)=("(?:[^"\\]|\\.)*"|'[^']*'|[^\s"'{}]+))/y;

/** Parse `{#id .class key="v"}`; null if it is not a valid attribute block. */
export function parseAttrText(text: string): CapAttrItem[] | null {
  const m = /^\{([\s\S]*)\}$/.exec(text.trim());
  if (!m) return null;
  const inner = m[1];
  const items: CapAttrItem[] = [];
  ITEM_RE.lastIndex = 0;
  let pos = 0;
  while (pos < inner.length) {
    if (/^\s*$/.test(inner.slice(pos))) break;
    ITEM_RE.lastIndex = pos;
    const r = ITEM_RE.exec(inner);
    if (!r) return null;
    pos = ITEM_RE.lastIndex;
    const raw = r[1];
    if (raw[0] === '#') items.push({ kind: 'id', raw });
    else if (raw[0] === '.') items.push({ kind: 'class', raw });
    else {
      let v = r[3];
      if (v.startsWith('"')) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
      else if (v.startsWith("'")) v = v.slice(1, -1);
      items.push({ kind: 'kv', raw, key: r[2], value: v });
    }
  }
  return items.length ? items : null;
}

function inlineText(xs: PandocInline[]): string {
  return xs.map((x) => (x.t === 'Str' ? x.c : ' ')).join('');
}

/** Split caption inlines into the visible text and the trailing attribute tail. */
export function splitCaption(inl: PandocInline[]): { text: PandocInline[]; tail: PandocInline[] } {
  const n = inl.length;
  const last = inl[n - 1];
  if (!last || last.t !== 'Str' || !last.c.endsWith('}')) return { text: inl, tail: [] };
  let s = n - 1;
  while (s >= 0) {
    const x = inl[s];
    if (x.t === 'Str') {
      if (x.c.startsWith('{')) break;
    } else if (x.t !== 'Space' && x.t !== 'SoftBreak') return { text: inl, tail: [] };
    s--;
  }
  if (s < 0) return { text: inl, tail: [] };
  if (!parseAttrText(inlineText(inl.slice(s)))) return { text: inl, tail: [] };
  let t = s;
  while (t > 0 && (inl[t - 1].t === 'Space' || inl[t - 1].t === 'SoftBreak')) t--;
  return { text: inl.slice(0, t), tail: inl.slice(t) };
}

/** Attribute items of a caption tail (empty if none). */
export function tailItems(tail: PandocInline[]): CapAttrItem[] {
  const s = tail.findIndex((x) => x.t === 'Str');
  if (s < 0) return [];
  return parseAttrText(inlineText(tail.slice(s))) ?? [];
}

/** Build a caption tail from attribute items ([] when there are none). */
export function itemsToTail(items: CapAttrItem[]): PandocInline[] {
  if (!items.length) return [];
  const text = `{${items.map((i) => i.raw).join(' ')}}`;
  const out: PandocInline[] = [{ t: 'Space' }];
  text.split(/ +/).forEach((p, i) => {
    if (i) out.push({ t: 'Space' });
    out.push({ t: 'Str', c: p });
  });
  return out;
}

const quoteVal = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** Set (value string) or remove (null) a key in a caption tail; other bytes kept. */
export function setTailKv(tail: PandocInline[], key: string, value: string | null): PandocInline[] {
  const items = tailItems(tail);
  const i = items.findIndex((x) => x.kind === 'kv' && x.key === key);
  if (value === null) {
    if (i < 0) return tail;
    items.splice(i, 1);
  } else {
    const item: CapAttrItem = { kind: 'kv', raw: `${key}=${quoteVal(value)}`, key, value };
    if (i >= 0) {
      if (items[i].value === value) return tail;
      items[i] = item;
    } else items.push(item);
  }
  return itemsToTail(items);
}

/** Set or remove (empty) the `#id` of a caption tail. */
export function setTailId(tail: PandocInline[], id: string): PandocInline[] {
  const items = tailItems(tail);
  const i = items.findIndex((x) => x.kind === 'id');
  if (!id) {
    if (i < 0) return tail;
    items.splice(i, 1);
  } else {
    const item: CapAttrItem = { kind: 'id', raw: `#${id}` };
    if (i >= 0) {
      if (items[i].raw === item.raw) return tail;
      items[i] = item;
    } else items.unshift(item);
  }
  return itemsToTail(items);
}

export function tailId(tail: PandocInline[]): string {
  const it = tailItems(tail).find((x) => x.kind === 'id');
  return it ? it.raw.slice(1) : '';
}

/** Class names (without leading `.`) in a caption tail. */
export function tailClasses(tail: PandocInline[]): string[] {
  return tailItems(tail)
    .filter((x) => x.kind === 'class')
    .map((x) => x.raw.slice(1));
}

/** Add or remove a single `.class` in a caption tail. */
export function setTailClass(tail: PandocInline[], cls: string, on: boolean): PandocInline[] {
  const items = tailItems(tail);
  const raw = `.${cls}`;
  const i = items.findIndex((x) => x.kind === 'class' && x.raw === raw);
  if (on) {
    if (i >= 0) return tail;
    items.push({ kind: 'class', raw });
  } else {
    if (i < 0) return tail;
    items.splice(i, 1);
  }
  return itemsToTail(items);
}

/** Replace any class from `group` in a caption tail with `cls` (or remove all when null). */
export function replaceTailClass(tail: PandocInline[], group: readonly string[], cls: string | null): PandocInline[] {
  const drop = new Set(group.map((c) => `.${c}`));
  const items = tailItems(tail).filter((x) => !(x.kind === 'class' && drop.has(x.raw)));
  if (cls) items.push({ kind: 'class', raw: `.${cls}` });
  return itemsToTail(items);
}

/** `tbl-colwidths` of a caption tail as numbers, or null. */
export function tailColWidths(tail: PandocInline[]): number[] | null {
  const v = tailItems(tail).find((x) => x.kind === 'kv' && x.key === 'tbl-colwidths')?.value;
  if (!v) return null;
  const m = /^\s*\[([\d.\s,]+)\]\s*$/.exec(v);
  if (!m) return null;
  const nums = m[1].split(',').map((s) => Number(s.trim()));
  return nums.every((x) => Number.isFinite(x) && x > 0) ? nums : null;
}

/** Integer percentages (sum 100) for relative widths. */
export function toPercents(fr: number[]): number[] {
  const sum = fr.reduce((a, b) => a + b, 0) || 1;
  const raw = fr.map((x) => (x / sum) * 100);
  const out = raw.map((x) => Math.max(1, Math.floor(x)));
  let rest = 100 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; rest > 0 && order.length; k = (k + 1) % order.length, rest--) out[order[k][1]]++;
  while (rest < 0) {
    const i = out.indexOf(Math.max(...out));
    out[i]--;
    rest++;
  }
  return out;
}

/** Relative display widths of a table (fractions summing to 1), or null for automatic. */
export function displayFractions(colspecs: ColSpecCell[], tail: PandocInline[]): number[] | null {
  const n = colspecs.length;
  const cw = tailColWidths(tail);
  if (cw && cw.length === n) {
    const s = cw.reduce((a, b) => a + b, 0);
    return cw.map((x) => x / s);
  }
  if (n && colspecs.every((c) => c[1] !== null && c[1]! > 0)) {
    const s = colspecs.reduce((a, c) => a + (c[1] as number), 0);
    return colspecs.map((c) => (c[1] as number) / s);
  }
  return null;
}

export const fractionsToPx = (fr: number[]) => fr.map((f) => Math.max(MIN_COL_PX, Math.round(f * TABLE_PX)));

// ---------------------------------------------------------------------------
// Pandoc -> PM

export interface Converters {
  blockToPM(b: PandocBlock, schema: Schema): PMNode;
  inlinesToPM(inl: PandocInline[], schema: Schema): PMNode[];
  /** PM block -> Pandoc blocks; `tight` = paragraphs without a known kind are Plain. */
  pmToBlocks(n: PMNode, tight: boolean): PandocBlock[];
  pmToInlines(n: PMNode): PandocInline[];
}

interface RowIn {
  attr: PandocAttr;
  cells: any[];
  section: 'head' | 'body' | 'foot';
}

const isEmptyText = (b: PandocBlock) => (b.t === 'Plain' || b.t === 'Para') && b.c.length === 0;

/** Pandoc Table -> qwTable node, or null if it cannot be edited exactly. */
export function tableToPM(b: PandocBlock, schema: Schema, cv: Converters): PMNode | null {
  if (!schema.nodes.qwTable) return null;
  try {
    return convert(b, schema, cv);
  } catch {
    return null;
  }
}

function convert(b: PandocBlock, schema: Schema, cv: Converters): PMNode | null {
  const N = schema.nodes;
  const [attr, [short, capBlocks], colspecsRaw, [headAttr, headRows], bodies, [footAttr, footRows]] = b.c as any[];
  if (capBlocks.length > 1) return null;
  if (capBlocks.length === 1 && capBlocks[0].t !== 'Plain' && capBlocks[0].t !== 'Para') return null;
  if (bodies.length !== 1) return null;
  const [bodyAttr, rowHeadColumns, interHead, bodyRows] = bodies[0];
  if (interHead.length) return null;
  const ncols = colspecsRaw.length;
  if (!ncols) return null;
  const colspecs: ColSpecCell[] = colspecsRaw.map((cs: any) => [cs[0].t, cs[1].t === 'ColWidth' ? cs[1].c : null]);

  const rows: RowIn[] = [
    ...headRows.map((r: any) => ({ attr: r[0], cells: r[1], section: 'head' as const })),
    ...bodyRows.map((r: any) => ({ attr: r[0], cells: r[1], section: 'body' as const })),
    ...footRows.map((r: any) => ({ attr: r[0], cells: r[1], section: 'foot' as const })),
  ];
  if (!rows.length) return null;

  // Lay the cells out on a grid; reject anything prosemirror-tables would "fix".
  const occ: boolean[][] = rows.map(() => new Array(ncols).fill(false));
  const starts: number[][] = [];
  rows.forEach((r, ri) => {
    const st: number[] = [];
    let col = 0;
    for (const c of r.cells) {
      const rs = c[2] as number;
      const cs = c[3] as number;
      while (col < ncols && occ[ri][col]) col++;
      if (rs < 1 || cs < 1 || col + cs > ncols || ri + rs > rows.length) throw new Error('ragged');
      for (let k = ri + 1; k < ri + rs; k++) if (rows[k].section !== r.section) throw new Error('span crosses section');
      for (let dr = 0; dr < rs; dr++)
        for (let dc = 0; dc < cs; dc++) {
          if (occ[ri + dr][col + dc]) throw new Error('overlap');
          occ[ri + dr][col + dc] = true;
        }
      st.push(col);
      col += cs;
    }
    starts.push(st);
  });
  if (!occ.every((r) => r.every(Boolean))) return null;

  // Widths shown in the editor.
  const capInl: PandocInline[] = capBlocks.length ? capBlocks[0].c : [];
  const { text: capText, tail } = splitCaption(capInl);
  const fr = displayFractions(colspecs, tail);
  const px = fr ? fractionsToPx(fr) : null;

  const pmRows = rows.map((r, ri) => {
    const cells = r.cells.map((c: any, ci: number) => {
      const [cattr, calign, rs, cs, blocks] = c as [PandocAttr, { t: Align }, number, number, PandocBlock[]];
      if (blocks.some(isEmptyText)) throw new Error('empty text block');
      const col = starts[ri][ci];
      const content = blocks.length ? blocks.map((x) => cv.blockToPM(x, schema)) : [N.paragraph.create({ plain: null })];
      const type = r.section === 'head' ? N.tableHeader : N.tableCell;
      return type.create(
        {
          colspan: cs,
          rowspan: rs,
          colwidth: px ? px.slice(col, col + cs) : null,
          pattr: cattr,
          calign: calign.t,
          colspec: colspecs.slice(col, col + cs),
        },
        content,
      );
    });
    // A head row whose cells are all covered by row spans would be indistinguishable
    // from a body row: not editable.
    if (r.section === 'head' && cells.length === 0) throw new Error('empty head row');
    return N.tableRow.create({ pattr: r.attr, foot: r.section === 'foot' }, cells);
  });
  const caption = N.tableCaption.create(null, cv.inlinesToPM(capText, schema));
  const table = N.table.create(null, pmRows);
  const node = N.qwTable.create(
    {
      pattr: attr,
      short,
      capTail: tail,
      capType: capBlocks.length ? capBlocks[0].t : null,
      capEmptyBlock: capBlocks.length === 1 && capInl.length === 0,
      headAttr,
      bodyAttr,
      footAttr,
      rowHeadColumns,
      wasGrid: needsGrid(table),
    },
    [caption, table],
  );
  node.check();
  // Must convert back exactly; otherwise show it read-only.
  if (softJson(pmToTable(node, cv)) !== softJson(b)) return null;
  return node;
}

/** JSON with SoftBreak as Space (the editor shows soft line breaks as spaces everywhere). */
const softJson = (x: unknown) => JSON.stringify(x).replace(/{"t":"SoftBreak"}/g, '{"t":"Space"}');

// ---------------------------------------------------------------------------
// PM -> Pandoc

export interface CellAt {
  node: PMNode;
  row: number;
  col: number;
}

/** Cells of a `table` node with their grid position; also the column count. */
export function layoutTable(table: PMNode): { cells: CellAt[][]; width: number; height: number } {
  const height = table.childCount;
  const occ: boolean[][] = [];
  for (let r = 0; r < height; r++) occ.push([]);
  const cells: CellAt[][] = [];
  let width = 0;
  table.forEach((row, _o, ri) => {
    const out: CellAt[] = [];
    let col = 0;
    row.forEach((cell) => {
      while (occ[ri][col]) col++;
      const { colspan, rowspan } = cell.attrs;
      for (let dr = 0; dr < rowspan && ri + dr < height; dr++) for (let dc = 0; dc < colspan; dc++) occ[ri + dr][col + dc] = true;
      out.push({ node: cell, row: ri, col });
      col += colspan;
      width = Math.max(width, col);
    });
    cells.push(out);
  });
  return { cells, width, height };
}

/** Column specs [alignment, width] of a table node, read from its cells. */
export function columnSpecs(table: PMNode, layout = layoutTable(table)): ColSpecCell[] {
  const out: Array<ColSpecCell | null> = new Array(layout.width).fill(null);
  const fallback: Array<ColSpecCell | null> = new Array(layout.width).fill(null);
  for (const row of layout.cells)
    for (const { node, col } of row) {
      const spec = node.attrs.colspec as ColSpecCell[] | null;
      const cs = node.attrs.colspan as number;
      if (!spec) continue;
      if (cs === 1 && spec.length === 1) {
        if (!out[col]) out[col] = spec[0];
      } else if (spec.length === cs) {
        for (let k = 0; k < cs; k++) if (!fallback[col + k]) fallback[col + k] = spec[k];
      }
    }
  return out.map((s, i) => s ?? fallback[i] ?? ['AlignDefault', null]);
}

/** Column widths in px from the cells (null where a column has none). */
export function columnPx(table: PMNode, layout = layoutTable(table)): Array<number | null> {
  const out: Array<number | null> = new Array(layout.width).fill(null);
  for (const row of layout.cells)
    for (const { node, col } of row) {
      const w = node.attrs.colwidth as number[] | null;
      if (!w) continue;
      for (let k = 0; k < w.length && col + k < out.length; k++) if (out[col + k] == null && w[k]) out[col + k] = w[k];
    }
  return out;
}

/** Does this table need a grid table (anything a pipe table cannot hold)? */
export function needsGrid(table: PMNode): boolean {
  let heads = 0;
  let grid = false;
  let foot = false;
  table.forEach((row) => {
    if (isHeadRow(row)) heads++;
    if (row.attrs.foot) foot = true;
    row.forEach((cell) => {
      if (cell.attrs.colspan > 1 || cell.attrs.rowspan > 1 || cell.childCount > 1) grid = true;
      const ch = cell.firstChild;
      if (ch && ch.type.name !== 'paragraph') grid = true;
      cell.descendants((n) => {
        if (n.type.name === 'hardBreak') grid = true;
        return !grid;
      });
    });
  });
  return grid || heads > 1 || foot;
}

function isHeadRow(row: PMNode): boolean {
  if (!row.childCount) return false;
  let all = true;
  row.forEach((c) => {
    if (c.type.name !== 'tableHeader') all = false;
  });
  return all;
}

function cellBlocks(cell: PMNode, cv: Converters): PandocBlock[] {
  const tight = cell.childCount <= 1;
  const out: PandocBlock[] = [];
  cell.forEach((ch) => out.push(...cv.pmToBlocks(ch, tight)));
  return out;
}

/** qwTable node -> Pandoc Table. */
export function pmToTable(n: PMNode, cv: Converters): PandocBlock {
  const a = n.attrs;
  let caption: PMNode | null = null;
  let table: PMNode | null = null;
  n.forEach((ch) => {
    if (ch.type.name === 'tableCaption') caption = ch;
    else if (ch.type.name === 'table') table = ch;
  });
  const t = table as unknown as PMNode;
  const layout = layoutTable(t);
  const specs = columnSpecs(t, layout);
  const ncols = layout.width;

  // Widths.
  let tail = (a.capTail as PandocInline[]) ?? [];
  let colspecs = specs.map((s) => [{ t: s[0] }, s[1] === null ? { t: 'ColWidthDefault' } : { t: 'ColWidth', c: s[1] }]);
  const px = columnPx(t, layout);
  const loaded = displayFractions(specs, tail);
  // A table that needs a grid table (spans, several header rows, block cells): Quarto's
  // `tbl-colwidths` handling flattens such tables (drops spans and extra header rows), so
  // their widths are written as ColSpec widths, i.e. the grid table's column widths.
  const grid = needsGrid(t);
  if (px.every((x) => x == null)) {
    if (loaded) {
      // Auto widths requested.
      tail = setTailKv(tail, 'tbl-colwidths', null);
      colspecs = specs.map((s) => [{ t: s[0] }, { t: 'ColWidthDefault' }]);
    }
  } else {
    const known = px.filter((x): x is number => x != null);
    const avg = known.reduce((s, x) => s + x, 0) / known.length;
    const full = px.map((x) => x ?? avg);
    const sum = full.reduce((s, x) => s + x, 0);
    const cur = full.map((x) => x / sum);
    const same = !!loaded && loaded.length === cur.length && loaded.every((f, i) => Math.abs(f - cur[i]) < 0.004);
    const hasTailWidths = !!tailColWidths(tail);
    if (grid && (!same || (hasTailWidths && !a.wasGrid))) {
      tail = setTailKv(tail, 'tbl-colwidths', null);
      const pct = toPercents(cur);
      colspecs = specs.map((s, i) => [{ t: s[0] }, { t: 'ColWidth', c: pct[i] / 100 }]);
    } else if (!same) tail = setTailKv(tail, 'tbl-colwidths', `[${toPercents(cur).join(',')}]`);
  }

  // Caption.
  const text = caption ? cv.pmToInlines(caption) : [];
  let capInl: PandocInline[];
  if (text.length) capInl = [...text, ...tail];
  else {
    let k = 0;
    while (k < tail.length && (tail[k].t === 'Space' || tail[k].t === 'SoftBreak')) k++;
    capInl = tail.slice(k);
  }
  const capType = (a.capType as string | null) ?? 'Plain';
  const capBlocks = capInl.length ? [{ t: capType, c: capInl }] : a.capEmptyBlock ? [{ t: capType, c: [] }] : [];

  // Rows by section.
  const rows: PMNode[] = [];
  t.forEach((r) => rows.push(r));
  let nh = 0;
  while (nh < rows.length && isHeadRow(rows[nh])) nh++;
  let nf = 0;
  while (nf < rows.length - nh && rows[rows.length - 1 - nf].attrs.foot) nf++;
  const sectionEnd = (ri: number) => (ri < nh ? nh : ri < rows.length - nf ? rows.length - nf : rows.length);
  const toRow = (r: PMNode, ri: number) => {
    const cells: unknown[] = [];
    r.forEach((c) => {
      const rs = Math.min(c.attrs.rowspan as number, sectionEnd(ri) - ri);
      cells.push([c.attrs.pattr, { t: c.attrs.calign ?? 'AlignDefault' }, rs, c.attrs.colspan, cellBlocks(c, cv)]);
    });
    return [r.attrs.pattr, cells];
  };
  const head = rows.slice(0, nh).map((r, i) => toRow(r, i));
  const body = rows.slice(nh, rows.length - nf).map((r, i) => toRow(r, nh + i));
  const foot = rows.slice(rows.length - nf).map((r, i) => toRow(r, rows.length - nf + i));
  return {
    t: 'Table',
    c: [
      a.pattr,
      [a.short ?? null, capBlocks],
      colspecs,
      [a.headAttr, head],
      [[a.bodyAttr, Math.min(a.rowHeadColumns ?? 0, ncols), [], body]],
      [a.footAttr, foot],
    ],
  };
}

/** The label of a qwTable: its id, else the caption tail's #id. */
export function qwTableLabel(n: PMNode): string | null {
  const id = (n.attrs.pattr as PandocAttr)?.[0];
  if (id) return id;
  return tailId(n.attrs.capTail ?? []) || null;
}

/** Effective classes of a qwTable (from its Table attr and caption tail). */
export function qwTableClasses(n: PMNode): string[] {
  const own = ((n.attrs.pattr as PandocAttr | undefined)?.[1] ?? []) as string[];
  const tail = tailClasses((n.attrs.capTail as PandocInline[]) ?? []);
  return [...new Set([...own, ...tail])];
}
