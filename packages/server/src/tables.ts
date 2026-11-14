/**
 * Writing Pandoc tables as markdown, with minimal diffs.
 *
 * Pandoc 3.6's markdown writer prefers simple tables, drops row and column
 * spans, and wraps grid cells mid-word when column widths are narrow. So
 * qwrite writes tables itself:
 *
 * - **Pipe tables** when the table allows it (one header row or none, no spans,
 *   every cell empty or a single Plain without line breaks, no foot).
 * - **Grid tables** otherwise (spans, several header rows, a foot, block content).
 *
 * Cell contents are rendered by Pandoc (one call per batch, sentinel-separated),
 * so escaping is Pandoc's. When the table was loaded from a pipe or grid table
 * (`orig`), rows and columns are matched with the original (LCS on content, then
 * equal-sized gaps paired positionally) and every unchanged cell keeps its exact
 * original bytes: editing one cell of a pipe table rewrites one line; editing one
 * cell of a grid table rewrites that row's lines (plus column widening when the
 * new text does not fit). Changed cells are three-way reconciled with their
 * original text where possible. Captions are written in Quarto's form after the
 * table (`: Caption {#tbl-x}`), keeping the original caption bytes when unchanged.
 *
 * Every result is verified by the caller (parse again, compare ASTs; see
 * verify.ts and doc.ts) and falls back to a fresh rendering when it does not match.
 */
import { reconcile, hashText, spansToComments, type CommentThread, type PandocBlock, type PandocInline } from '@qwrite/core';
import type { PandocService } from './pandoc.js';
import { canonJson } from './verify.js';

// ---------------------------------------------------------------------------
// Table model

export interface TCell {
  row: number;
  col: number;
  rs: number;
  cs: number;
  blocks: PandocBlock[];
  sig: string;
}

export interface TModel {
  ncols: number;
  aligns: string[];
  widths: Array<number | null>;
  rows: TCell[][];
  nhead: number;
  nfoot: number;
  caption: PandocBlock[];
  capSig: string;
}

export function tableModel(t: PandocBlock): TModel {
  const [, [, capBlocks], colspecs, [, headRows], bodies, [, footRows]] = t.c as any[];
  const raw: any[] = [...headRows];
  for (const b of bodies) raw.push(...b[2], ...b[3]);
  raw.push(...footRows);
  const ncols = colspecs.length;
  const occ: boolean[][] = raw.map(() => []);
  const rows: TCell[][] = raw.map((r: any, ri: number) => {
    let col = 0;
    return (r[1] as any[]).map((c) => {
      while (occ[ri][col]) col++;
      const rs = c[2] as number;
      const cs = c[3] as number;
      for (let dr = 0; dr < rs && ri + dr < raw.length; dr++) for (let dc = 0; dc < cs; dc++) occ[ri + dr][col + dc] = true;
      const cell: TCell = { row: ri, col, rs, cs, blocks: c[4], sig: `${rs}x${cs}:${canonJson(c[4])}` };
      col += cs;
      return cell;
    });
  });
  return {
    ncols,
    aligns: colspecs.map((cs: any) => cs[0].t),
    widths: colspecs.map((cs: any) => (cs[1].t === 'ColWidth' ? cs[1].c : null)),
    rows,
    nhead: headRows.length,
    nfoot: footRows.length,
    caption: capBlocks,
    capSig: canonJson(capBlocks),
  };
}

function hasLineBreak(x: unknown): boolean {
  return JSON.stringify(x).includes('"LineBreak"');
}

/** Can this table be written as a pipe table? */
export function isPipeable(t: PandocBlock): boolean {
  const [attr, , , [, headRows], bodies, [, footRows]] = t.c as any[];
  if (attr[0] || attr[1].length || attr[2].length) return false;
  if (headRows.length > 1 || footRows.length || bodies.length !== 1 || bodies[0][2].length) return false;
  const rows = [...headRows, ...bodies[0][3]];
  for (const r of rows) {
    if (r[0][0] || r[0][1].length || r[0][2].length) return false;
    for (const c of r[1]) {
      if (c[2] !== 1 || c[3] !== 1 || c[1].t !== 'AlignDefault') return false;
      if (c[0][0] || c[0][1].length || c[0][2].length) return false;
      const bl = c[4] as PandocBlock[];
      if (bl.length > 1 || (bl.length === 1 && (bl[0].t !== 'Plain' || !bl[0].c.length))) return false;
      if (hasLineBreak(bl)) return false;
    }
  }
  return rows.every((r: any) => r[1].length === t.c[2].length);
}

// ---------------------------------------------------------------------------
// Sequence matching

/** For each b index, the matched a index or -1: LCS, then equal-sized gaps paired in order. */
export function matchSeq(a: string[], b: string[]): number[] {
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = new Array<number>(m).fill(-1);
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      out[j] = i;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  const bounds: Array<[number, number]> = [[-1, -1], ...pairs, [n, m]];
  for (let k = 0; k + 1 < bounds.length; k++) {
    const [i0, j0] = bounds[k];
    const [i1, j1] = bounds[k + 1];
    if (i1 - i0 === j1 - j0) for (let d = 1; d < i1 - i0; d++) out[j0 + d] = i0 + d;
  }
  return out;
}

function cellAt(t: TModel, r: number, c: number): TCell | undefined {
  return t.rows[r]?.find((x) => x.col === c);
}

function columnSig(t: TModel, c: number, rows?: number[]): string {
  const rr = rows ?? t.rows.map((_r, i) => i);
  return t.aligns[c] + '|' + rr.map((r) => cellAt(t, r, c)?.sig ?? '-').join('|');
}

/** Match the columns of `nw` with those of `old`. */
export function matchColumns(old: TModel, nw: TModel): number[] {
  const a = Array.from({ length: old.ncols }, (_x, c) => columnSig(old, c));
  const b = Array.from({ length: nw.ncols }, (_x, c) => columnSig(nw, c));
  let m = matchSeq(a, b);
  if (old.ncols !== nw.ncols && m.filter((x) => x >= 0).length < Math.min(old.ncols, nw.ncols)) {
    // Rows changed too: try the header row alone.
    const ha = Array.from({ length: old.ncols }, (_x, c) => columnSig(old, c, [0]));
    const hb = Array.from({ length: nw.ncols }, (_x, c) => columnSig(nw, c, [0]));
    const m2 = matchSeq(ha, hb);
    if (m2.filter((x) => x >= 0).length > m.filter((x) => x >= 0).length) m = m2;
  }
  return m;
}

/** Match the rows of `nw` with those of `old`, comparing cells of matched columns. */
export function matchRows(old: TModel, nw: TModel, colMap: number[]): number[] {
  const sig = (t: TModel, r: number, cols: Array<number | null>) =>
    cols.map((c) => (c === null ? 'NEW' : (cellAt(t, r, c)?.sig ?? '-'))).join('\u0001');
  const oldCols = colMap.map((c) => (c >= 0 ? c : null));
  const newCols = colMap.map((c, j) => (c >= 0 ? j : null));
  const a = old.rows.map((_r, i) => sig(old, i, oldCols));
  const b = nw.rows.map((_r, i) => sig(nw, i, newCols));
  return matchSeq(a, b);
}

// ---------------------------------------------------------------------------
// Rendering cell contents with Pandoc

const SEP = (i: number) => `QWCELLSEP${i}QW`;
const NOTE = (i: number) => `QWNOTE${i}QW`;

export interface RenderedNote {
  label: string;
  def: string;
}

/** Renders block lists to markdown in batches; footnotes become `[^qwn<hash>]` with defs collected. */
export class CellRenderer {
  readonly notes = new Map<string, string>();
  constructor(
    private pandoc: PandocService,
    private threads: Record<string, CommentThread>,
  ) {}

  /** Markdown for each block list; `width` wraps paragraphs at that many columns (null = no wrapping). */
  async render(items: Array<{ blocks: PandocBlock[]; width: number | null }>): Promise<string[]> {
    const out = new Array<string>(items.length).fill('');
    const groups = new Map<number | null, number[]>();
    items.forEach((it, i) => {
      if (!it.blocks.length) return;
      const g = groups.get(it.width) ?? [];
      g.push(i);
      groups.set(it.width, g);
    });
    for (const [width, idx] of groups) {
      const noteBodies: PandocBlock[][] = [];
      const blocks: PandocBlock[] = [];
      idx.forEach((i, k) => {
        if (k) blocks.push({ t: 'Para', c: [{ t: 'Str', c: SEP(k) }] });
        blocks.push(...stripNotes(items[i].blocks, noteBodies));
      });
      const texts = await this.write(blocks, width);
      const parts = splitSentinels(texts, idx.length);
      // Note bodies, rendered without wrapping.
      let noteTexts: string[] = [];
      if (noteBodies.length) {
        const nb: PandocBlock[] = [];
        noteBodies.forEach((b, k) => {
          if (k) nb.push({ t: 'Para', c: [{ t: 'Str', c: SEP(k) }] });
          nb.push(...b);
        });
        noteTexts = splitSentinels(await this.write(nb, null), noteBodies.length);
      }
      const labels = noteTexts.map((body) => {
        const label = 'qwn' + hashText(body).slice(0, 10);
        this.notes.set(label, formatDef(label, body));
        return label;
      });
      idx.forEach((i, k) => {
        out[i] = parts[k].replace(/QWNOTE(\d+)QW/g, (_a, n: string) => `[^${labels[Number(n)]}]`);
      });
    }
    return out;
  }

  private async write(blocks: PandocBlock[], width: number | null): Promise<string> {
    const md = await this.pandoc.write(blocks, width === null ? undefined : { columns: Math.max(8, width) });
    return spansToComments(md, this.threads);
  }
}

function formatDef(label: string, body: string): string {
  const lines = body.replace(/\n+$/, '').split('\n');
  return [`[^${label}]: ${lines[0]}`, ...lines.slice(1).map((l) => (l ? '    ' + l : ''))].join('\n') + '\n';
}

function stripNotes(blocks: PandocBlock[], bodies: PandocBlock[][]): PandocBlock[] {
  const walk = (x: any): any => {
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object') {
      if (x.t === 'Note') {
        bodies.push(x.c);
        return { t: 'Str', c: NOTE(bodies.length - 1) };
      }
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(x)) o[k] = walk(x[k]);
      return o;
    }
    return x;
  };
  return walk(blocks);
}

function splitSentinels(md: string, n: number): string[] {
  const parts = md.split(/\n*QWCELLSEP\d+QW\n*/);
  const out = parts.map((p) => p.replace(/^\n+/, '').replace(/\s+$/, ''));
  while (out.length < n) out.push('');
  return out.slice(0, n);
}

// ---------------------------------------------------------------------------
// Source regions

const CAPTION_RE = /^(?:[Tt]able:|:)(?=\s|$)/;
const PIPE_SEP_RE = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const GRID_BORDER_RE = /^\+[-=:+]+\+\s*$/;

export interface TableSource {
  kind: 'pipe' | 'grid' | 'other';
  /** Table lines (no caption). */
  table: string[];
  caption: { lines: string[]; before: boolean } | null;
}

/** Split a table region (table plus optional caption paragraph) into its parts. */
export function splitTableSource(region: string): TableSource | null {
  const paras: string[][] = [];
  let cur: string[] = [];
  for (const l of region.replace(/\s+$/, '').split('\n')) {
    if (l.trim() === '') {
      if (cur.length) paras.push(cur);
      cur = [];
    } else cur.push(l);
  }
  if (cur.length) paras.push(cur);
  let caption: TableSource['caption'] = null;
  let table: string[];
  if (paras.length === 1) table = paras[0];
  else if (paras.length === 2 && CAPTION_RE.test(paras[1][0])) {
    table = paras[0];
    caption = { lines: paras[1], before: false };
  } else if (paras.length === 2 && CAPTION_RE.test(paras[0][0])) {
    table = paras[1];
    caption = { lines: paras[0], before: true };
  } else {
    // Multiline tables may contain blank lines: treat everything but a caption as the table.
    const capAt = paras.findIndex((p, i) => i > 0 && CAPTION_RE.test(p[0]));
    if (capAt !== paras.length - 1) return { kind: 'other', table: region.replace(/\s+$/, '').split('\n'), caption: null };
    table = paras.slice(0, -1).flatMap((p, i) => (i ? ['', ...p] : p));
    caption = { lines: paras[paras.length - 1], before: false };
  }
  let kind: TableSource['kind'] = 'other';
  if (GRID_BORDER_RE.test(table[0]) && table.every((l) => /^[+|]/.test(l))) kind = 'grid';
  else if (table.length >= 2 && PIPE_SEP_RE.test(table[1]) && table[1].includes('|') && table.every((l) => l.includes('|'))) kind = 'pipe';
  return { kind, table, caption };
}

export interface Region {
  start: number;
  end: number;
}

/**
 * Pipe and grid table regions (with an adjacent caption paragraph) at the start
 * of lines with no prefix, in order. Used for tables nested in other blocks.
 */
export function findTableRegions(src: string): Region[] {
  const lines = src.split('\n');
  const offs: number[] = [];
  let o = 0;
  for (const l of lines) {
    offs.push(o);
    o += l.length + 1;
  }
  const out: Region[] = [];
  let i = 0;
  const lineEnd = (k: number) => offs[k] + lines[k].length;
  while (i < lines.length) {
    const l = lines[i];
    const isGrid = GRID_BORDER_RE.test(l);
    const isPipe = l.startsWith('|') && i + 1 < lines.length && PIPE_SEP_RE.test(lines[i + 1]) && lines[i + 1].includes('|');
    if (!isGrid && !isPipe) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < lines.length && (isGrid ? /^[+|]/.test(lines[j + 1]) : lines[j + 1].startsWith('|'))) j++;
    let s = i;
    let e = j;
    // caption after
    if (j + 2 < lines.length && lines[j + 1].trim() === '' && CAPTION_RE.test(lines[j + 2])) {
      e = j + 2;
      while (e + 1 < lines.length && lines[e + 1].trim() !== '') e++;
    } else if (i >= 2 && lines[i - 1].trim() === '') {
      // caption before
      let k = i - 2;
      while (k > 0 && lines[k - 1].trim() !== '') k--;
      if (CAPTION_RE.test(lines[k]) && (out.length === 0 || offs[k] >= out[out.length - 1].end)) s = k;
    }
    out.push({ start: offs[s], end: lineEnd(e) });
    i = e + 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pipe tables

interface PipeRow {
  indent: string;
  lead: boolean;
  trail: boolean;
  segs: string[];
}

/** Split a pipe-table line into cell segments (escapes and code spans respected). */
export function splitPipeRow(line: string): PipeRow | null {
  const m = /^( {0,3})(.*)$/.exec(line)!;
  const indent = m[1];
  let s = m[2];
  const lead = s.startsWith('|');
  if (lead) s = s.slice(1);
  const segs: string[] = [];
  let buf = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length) {
      buf += s.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '`') {
      let n = 0;
      while (s[i + n] === '`') n++;
      const run = '`'.repeat(n);
      const close = s.indexOf(run, i + n);
      let k = close;
      while (k >= 0 && (s[k + n] === '`' || (k > 0 && s[k - 1] === '`' && k !== i + n))) k = s.indexOf(run, k + 1);
      if (k >= 0) {
        buf += s.slice(i, k + n);
        i = k + n;
        continue;
      }
      buf += run;
      i += n;
      continue;
    }
    if (ch === '|') {
      segs.push(buf);
      buf = '';
      i++;
      continue;
    }
    buf += ch;
    i++;
  }
  let trail = false;
  if (buf.trim() === '' && segs.length && s.trimEnd().endsWith('|')) trail = true;
  else segs.push(buf);
  if (trail && buf !== '') {
    // trailing spaces after the last pipe: keep them by appending to nothing (dropped)
  }
  return { indent, lead, trail, segs };
}

function joinPipeRow(r: PipeRow, segs: string[]): string {
  return r.indent + (r.lead ? '|' : '') + segs.join('|') + (r.trail ? '|' : '');
}

function dashes(n: number, align: string): string {
  n = Math.max(n, 3);
  if (align === 'AlignLeft') return ':' + '-'.repeat(n - 1);
  if (align === 'AlignRight') return '-'.repeat(n - 1) + ':';
  if (align === 'AlignCenter') return ':' + '-'.repeat(n - 2) + ':';
  return '-'.repeat(n);
}

function padCell(text: string, w: number, align: string): string {
  const len = [...text].length;
  if (len + 2 > w) return ` ${text} `;
  const space = w - 2 - len;
  if (align === 'AlignRight') return ' ' + ' '.repeat(space) + text + ' ';
  if (align === 'AlignCenter') {
    const l = Math.floor(space / 2);
    return ' ' + ' '.repeat(l) + text + ' '.repeat(space - l) + ' ';
  }
  return ' ' + text + ' '.repeat(space) + ' ';
}

/** Escape `|` outside code spans (pipe-table cells). */
export function escapePipes(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length) {
      out += s.slice(i, i + 2);
      i += 2;
    } else if (ch === '`') {
      let n = 0;
      while (s[i + n] === '`') n++;
      const run = '`'.repeat(n);
      const k = s.indexOf(run, i + n);
      if (k >= 0) {
        out += s.slice(i, k + n);
        i = k + n;
      } else {
        out += run;
        i += n;
      }
    } else if (ch === '|') {
      out += '\\|';
      i++;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ');

interface PipeOrig {
  rows: PipeRow[];
  sep: PipeRow;
}

function parsePipeOrig(lines: string[], old: TModel): PipeOrig | null {
  if (lines.length < 2) return null;
  const parsed = lines.map(splitPipeRow);
  if (parsed.some((p) => !p)) return null;
  const rows = [parsed[0]!, ...parsed.slice(2)] as PipeRow[];
  const sep = parsed[1]!;
  const n = old.ncols;
  if (sep.segs.length !== n || rows.some((r) => r.segs.length !== n)) return null;
  // Old model rows: head (0 or 1) + body; with no head row the first line is an empty header.
  const oldRows = old.nhead === 1 ? old.rows.length : old.rows.length + 1;
  if (oldRows !== rows.length) return null;
  return { rows, sep };
}

// ---------------------------------------------------------------------------
// Grid tables

interface GridCellSrc {
  top: number;
  left: number;
  bottom: number;
  right: number;
  /** Interior strings (between the borders), one per canvas line. */
  interior: string[];
}

interface GridOrig {
  /** Column boundaries (x) and row boundaries (y). */
  xs: number[];
  ys: number[];
  cells: Map<string, GridCellSrc>;
}

/** Parse a grid table into cell rectangles. Null if it does not trace cleanly. */
export function parseGrid(lines: string[]): GridOrig | null {
  const width = Math.max(...lines.map((l) => l.length));
  const cv = lines.map((l) => l.padEnd(width, ' '));
  const H = cv.length;
  const at = (y: number, x: number) => (y >= 0 && y < H && x >= 0 && x < width ? cv[y][x] : ' ');
  const isH = (c: string) => c === '-' || c === '=' || c === ':' || c === '+';
  const isV = (c: string) => c === '|' || c === '+';
  const cells: GridCellSrc[] = [];
  const seen = new Set<string>();
  const queue: Array<[number, number]> = [[0, 0]];
  if (at(0, 0) !== '+') return null;
  while (queue.length) {
    const [y, x] = queue.shift()!;
    const key = `${y},${x}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (y >= H - 1) continue;
    if (!isV(at(y + 1, x))) continue;
    let found: GridCellSrc | null = null;
    for (let x2 = x + 1; x2 < width && isH(at(y, x2)) && !found; x2++) {
      if (at(y, x2) !== '+' || !isV(at(y + 1, x2))) continue;
      for (let y2 = y + 1; y2 < H && isV(at(y2, x2)); y2++) {
        if (at(y2, x2) !== '+') continue;
        let ok = at(y2, x) === '+';
        for (let k = x + 1; ok && k < x2; k++) if (!isH(at(y2, k))) ok = false;
        for (let k = y + 1; ok && k < y2; k++) if (!isV(at(k, x))) ok = false;
        if (!ok) continue;
        const interior: string[] = [];
        for (let k = y + 1; k < y2; k++) interior.push(cv[k].slice(x + 1, x2));
        found = { top: y, left: x, bottom: y2, right: x2, interior };
        break;
      }
    }
    if (!found) continue;
    cells.push(found);
    queue.push([found.top, found.right], [found.bottom, found.left]);
  }
  if (!cells.length) return null;
  const xs = [...new Set([...cells.map((c) => c.left), ...cells.map((c) => c.right)])].sort((a, b) => a - b);
  const ys = [...new Set([...cells.map((c) => c.top), ...cells.map((c) => c.bottom)])].sort((a, b) => a - b);
  const map = new Map<string, GridCellSrc>();
  for (const c of cells) map.set(`${ys.indexOf(c.top)},${xs.indexOf(c.left)}`, c);
  return { xs, ys, cells: map };
}

interface OutCell {
  row: number;
  col: number;
  rs: number;
  cs: number;
  /** Interior strings, each exactly interior-width wide (padded later). */
  interior: string[];
}

/** Lay out a grid table. `w` are column content widths (between `| ` and ` |`). */
export function drawGrid(w: number[], nrows: number, cells: OutCell[], nhead: number, nfoot: number, aligns: string[], minH?: number[]): string[] {
  const ncols = w.length;
  const xs = [0];
  for (let c = 0; c < ncols; c++) xs.push(xs[c] + w[c] + 3);
  const iw = (c: OutCell) => xs[c.col + c.cs] - xs[c.col] - 1;
  // Widen columns until every interior fits.
  for (const c of cells) {
    // Content plus one space of right padding.
    const need = Math.max(...c.interior.map((s) => (s.trim() ? [...s.replace(/\s+$/, '')].length + 1 : 0)), 0);
    const have = iw(c);
    if (need > have) {
      w[c.col + c.cs - 1] += need - have;
      for (let k = c.col + c.cs; k <= ncols; k++) xs[k] = xs[k - 1] + w[k - 1] + 3;
      xs.length = 0;
      xs.push(0);
      for (let k = 0; k < ncols; k++) xs.push(xs[k] + w[k] + 3);
    }
  }
  const h = new Array<number>(nrows).fill(1);
  if (minH) for (let r = 0; r < nrows; r++) h[r] = Math.max(h[r], minH[r] ?? 1);
  for (const c of cells) if (c.rs === 1) h[c.row] = Math.max(h[c.row], c.interior.length);
  for (const c of [...cells].filter((x) => x.rs > 1).sort((a, b) => a.rs - b.rs)) {
    let avail = c.rs - 1;
    for (let r = c.row; r < c.row + c.rs; r++) avail += h[r];
    if (c.interior.length > avail) h[c.row + c.rs - 1] += c.interior.length - avail;
  }
  const ys = [0];
  for (let r = 0; r < nrows; r++) ys.push(ys[r] + h[r] + 1);
  const W = xs[ncols] + 1;
  const cv: string[][] = [];
  for (let y = 0; y <= ys[nrows]; y++) cv.push(new Array<string>(W).fill(' '));
  const headSep = nhead > 0 ? ys[nhead] : -1;
  const footSep = nfoot > 0 ? ys[nrows - nfoot] : -1;
  const hch = (y: number) => (y === headSep || y === footSep ? '=' : '-');
  const corners: Array<[number, number]> = [];
  for (const c of cells) {
    const top = ys[c.row];
    const bottom = ys[c.row + c.rs];
    const left = xs[c.col];
    const right = xs[c.col + c.cs];
    for (let x = left + 1; x < right; x++) {
      cv[top][x] = hch(top);
      cv[bottom][x] = hch(bottom);
    }
    for (let y = top + 1; y < bottom; y++) {
      cv[y][left] = '|';
      cv[y][right] = '|';
    }
    corners.push([top, left], [top, right], [bottom, left], [bottom, right]);
    const width = right - left - 1;
    for (let k = 0; k < bottom - top - 1; k++) {
      const s = (c.interior[k] ?? '').replace(/\s+$/, '');
      const chars = [...s.padEnd(width, ' ')].slice(0, width);
      for (let i = 0; i < width; i++) cv[top + 1 + k][left + 1 + i] = chars[i];
    }
  }
  for (const [y, x] of corners) cv[y][x] = '+';
  // Alignment colons on the header separator (or the top border without a header).
  const ay = nhead > 0 ? headSep : 0;
  for (let c = 0; c < ncols; c++) {
    const a = aligns[c];
    if (a === 'AlignDefault') continue;
    const l = xs[c];
    const r = xs[c + 1];
    cv[ay][l] = '+';
    cv[ay][r] = '+';
    if (a === 'AlignLeft' || a === 'AlignCenter') cv[ay][l + 1] = ':';
    if (a === 'AlignRight' || a === 'AlignCenter') cv[ay][r - 1] = ':';
  }
  return cv.map((row) => row.join('').replace(/\s+$/, ''));
}

// ---------------------------------------------------------------------------
// The writer

export interface TableOrig {
  /** The table's source region (table lines plus an adjacent caption). */
  source: string;
  ast: PandocBlock;
}

export interface WriteOptions {
  /** 'minimal': reuse the original bytes where possible; 'fresh': write from scratch. */
  mode: 'minimal' | 'fresh';
}

const textOf = (bl: PandocBlock[]) => bl;

function contentLines(s: string): string[] {
  return s === '' ? [] : s.split('\n');
}

/** Unescape `\[`/`\]` inside the trailing Quarto attribute of a caption line. */
export function cleanCaptionAttr(md: string): string {
  return md.replace(/\{[^{}]*\}\s*$/, (attr) => attr.replace(/\\([[\]])/g, '$1'));
}

export class TableWriter {
  constructor(private renderer: CellRenderer) {}

  async write(t: PandocBlock, orig: TableOrig | null, opts: WriteOptions): Promise<string> {
    const nw = tableModel(t);
    const src = orig ? splitTableSource(orig.source) : null;
    const old = orig ? tableModel(orig.ast) : null;
    const pipe = isPipeable(t);
    let format: 'pipe' | 'grid' = pipe ? 'pipe' : 'grid';
    if (src?.kind === 'grid') format = 'grid';
    let body: string[] | null = null;
    if (opts.mode === 'minimal' && src && old) {
      if (format === 'pipe' && src.kind === 'pipe' && isPipeable(orig!.ast)) body = await this.pipeMinimal(nw, old, src.table);
      else if (format === 'grid' && src.kind === 'grid') body = await this.gridMinimal(nw, old, src.table);
    }
    if (!body) body = format === 'pipe' ? await this.pipeFresh(nw) : await this.gridFresh(nw);
    const caption = await this.caption(nw, old, src, opts);
    if (!caption) return body.join('\n');
    return caption.before ? `${caption.text}\n\n${body.join('\n')}` : `${body.join('\n')}\n\n${caption.text}`;
  }

  private async caption(nw: TModel, old: TModel | null, src: TableSource | null, opts: WriteOptions): Promise<{ text: string; before: boolean } | null> {
    const origCap = src?.caption ?? null;
    if (!nw.caption.length || !nw.caption[0].c?.length) return null;
    if (opts.mode === 'minimal' && origCap && old && old.capSig === nw.capSig) return { text: origCap.lines.join('\n'), before: origCap.before };
    const items = [{ blocks: [{ t: 'Plain', c: nw.caption[0].c }], width: null }];
    if (old?.caption.length && old.caption[0].c?.length) items.push({ blocks: [{ t: 'Plain', c: old.caption[0].c }], width: null });
    const [nmd, omd] = await this.renderer.render(items);
    const fresh = cleanCaptionAttr(': ' + oneLine(nmd));
    if (opts.mode === 'minimal' && origCap && omd !== undefined) {
      const origText = origCap.lines.join('\n');
      const prefix = /^(?:[Tt]able:|:)\s*/.exec(origText)![0];
      const merged = reconcile(origText, prefix + oneLine(omd), prefix + oneLine(cleanCaptionAttr(nmd)));
      return { text: cleanCaptionAttr(merged.replace(/\s+$/, '')), before: origCap.before };
    }
    return { text: fresh, before: origCap?.before ?? false };
  }

  // ----- pipe

  private pipeCells(t: TModel): Array<{ blocks: PandocBlock[]; width: null }> {
    const items: Array<{ blocks: PandocBlock[]; width: null }> = [];
    const all = t.nhead ? t.rows : [[], ...t.rows];
    for (const r of all) for (let c = 0; c < t.ncols; c++) items.push({ blocks: textOf(r.find((x) => x.col === c)?.blocks ?? []), width: null });
    return items;
  }

  private async pipeTexts(t: TModel): Promise<string[][]> {
    const flat = await this.renderer.render(this.pipeCells(t));
    const rows = t.nhead ? t.rows.length : t.rows.length + 1;
    const out: string[][] = [];
    for (let r = 0; r < rows; r++) out.push(flat.slice(r * t.ncols, (r + 1) * t.ncols).map((s) => escapePipes(oneLine(s))));
    return out;
  }

  private async pipeFresh(t: TModel): Promise<string[]> {
    const texts = await this.pipeTexts(t);
    const w = Array.from({ length: t.ncols }, (_x, c) => Math.max(3, ...texts.map((r) => [...r[c]].length)));
    const line = (r: string[]) => '|' + r.map((s, c) => padCell(s, w[c] + 2, t.aligns[c])).join('|') + '|';
    return [line(texts[0]), '|' + w.map((x, c) => dashes(x + 2, t.aligns[c])).join('|') + '|', ...texts.slice(1).map(line)];
  }

  private async pipeMinimal(nw: TModel, old: TModel, lines: string[]): Promise<string[] | null> {
    const orig = parsePipeOrig(lines, old);
    if (!orig) return null;
    // Headless tables get an empty header row in both models for matching.
    const norm = (t: TModel): TModel => (t.nhead ? t : { ...t, nhead: 1, rows: [Array.from({ length: t.ncols }, (_x, c) => ({ row: 0, col: c, rs: 1, cs: 1, blocks: [], sig: '1x1:[]' })), ...t.rows] });
    const o = norm(old);
    const n = norm(nw);
    const colMap = matchColumns(o, n);
    const rowMap = matchRows(o, n, colMap);
    const [oldTexts, newTexts] = await Promise.all([this.pipeTexts(old), this.pipeTexts(nw)]);
    const sameCols = colMap.length === o.ncols && colMap.every((c, j) => c === j);
    const out: string[] = [];
    const colWidth = (j: number, or: number) => {
      const oc = colMap[j];
      if (oc >= 0) return (or >= 0 ? orig.rows[or].segs[oc] : orig.sep.segs[oc]).length;
      return Math.max(3, ...newTexts.map((r) => [...r[j]].length)) + 2;
    };
    const rowLine = (r: number): string => {
      const or = rowMap[r];
      const ocells = or >= 0 ? o.rows[or] : null;
      const ncells = n.rows[r];
      const eq = (j: number) => {
        const oc = colMap[j];
        if (!ocells || oc < 0) return false;
        return ocells.find((x) => x.col === oc)?.sig === ncells.find((x) => x.col === j)?.sig;
      };
      if (or >= 0 && sameCols && colMap.every((_c, j) => eq(j))) return lines[or === 0 ? 0 : or + 1];
      const tmpl = or >= 0 ? orig.rows[or] : orig.rows[0];
      const segs = colMap.map((oc, j) => {
        if (or >= 0 && oc >= 0 && eq(j)) return orig.rows[or].segs[oc];
        let text = newTexts[r][j];
        if (or >= 0 && oc >= 0) {
          const merged = reconcile(orig.rows[or].segs[oc].trim(), oldTexts[or][oc], text);
          if (!merged.includes('\n')) text = merged.trim();
        }
        return padCell(text, colWidth(j, or), n.aligns[j]);
      });
      return joinPipeRow(tmpl, segs);
    };
    for (let r = 0; r < n.rows.length; r++) {
      out.push(rowLine(r));
      if (r === 0) {
        const sameAlign = sameCols && n.aligns.every((a, j) => a === o.aligns[j]);
        if (sameAlign) out.push(lines[1]);
        else {
          const spaced = /^\s/.test(orig.sep.segs[0] ?? '');
          const segs = colMap.map((oc, j) => {
            if (oc >= 0 && o.aligns[oc] === n.aligns[j]) return orig.sep.segs[oc];
            const w = colWidth(j, -1);
            return spaced ? ' ' + dashes(w - 2, n.aligns[j]) + ' ' : dashes(w, n.aligns[j]);
          });
          out.push(joinPipeRow(orig.sep, segs));
        }
      }
    }
    return out;
  }

  // ----- grid

  private async gridFresh(t: TModel): Promise<string[]> {
    // Natural widths from unwrapped renderings, capped; ColWidths give targets.
    const cells = t.rows.flat();
    const unwrapped = await this.renderer.render(cells.map((c) => ({ blocks: c.blocks, width: null })));
    const w = new Array<number>(t.ncols).fill(3);
    cells.forEach((c, i) => {
      if (c.cs !== 1) return;
      const longest = Math.max(0, ...contentLines(unwrapped[i]).map((l) => [...l].length));
      w[c.col] = Math.max(w[c.col], Math.min(longest, 40));
    });
    if (t.widths.every((f) => f)) {
      // Explicit relative widths: the grid's column widths carry them (72-column page, as Pandoc).
      t.widths.forEach((f, c) => (w[c] = Math.max(3, Math.round(f! * 72) - 3)));
    } else
      t.widths.forEach((f, c) => {
        if (f) w[c] = Math.max(w[c], Math.min(60, Math.round(f * 72) - 3));
      });
    const spanW = (c: TCell) => {
      let s = 0;
      for (let k = c.col; k < c.col + c.cs; k++) s += w[k];
      return s + 3 * (c.cs - 1);
    };
    const wrapped = await this.renderer.render(cells.map((c) => ({ blocks: c.blocks, width: spanW(c) })));
    const out: OutCell[] = cells.map((c, i) => ({ row: c.row, col: c.col, rs: c.rs, cs: c.cs, interior: contentLines(wrapped[i]).map((l) => ' ' + l) }));
    return drawGrid(w, t.rows.length, out, t.nhead, t.nfoot, t.aligns);
  }

  private async gridMinimal(nw: TModel, old: TModel, lines: string[]): Promise<string[] | null> {
    const g = parseGrid(lines);
    if (!g || g.xs.length - 1 !== old.ncols || g.ys.length - 1 !== old.rows.length) return null;
    // Every old cell must have a traced rectangle with the same spans.
    for (const c of old.rows.flat()) {
      const s = g.cells.get(`${c.row},${c.col}`);
      if (!s || g.ys.indexOf(s.bottom) - c.row !== c.rs || g.xs.indexOf(s.right) - c.col !== c.cs) return null;
    }
    if (g.cells.size !== old.rows.flat().length) return null;
    // New explicit widths: lay the table out again.
    if (old.ncols === nw.ncols && nw.widths.some((f, c) => (f ?? 0).toFixed(4) !== (old.widths[c] ?? 0).toFixed(4))) return null;
    const colMap = matchColumns(old, nw);
    const rowMap = matchRows(old, nw, colMap);
    const origW = g.xs.slice(1).map((x, i) => x - g.xs[i] - 3);
    const w = colMap.map((oc) => (oc >= 0 ? origW[oc] : 3));
    const minH = rowMap.map((or) => (or >= 0 ? g.ys[or + 1] - g.ys[or] - 1 : 1));
    const cells = nw.rows.flat();
    // Which new cells keep their original interior?
    const reuse: Array<GridCellSrc | null> = cells.map((c) => {
      const or = rowMap[c.row];
      const oc = colMap[c.col];
      if (or < 0 || oc < 0) return null;
      for (let k = 1; k < c.cs; k++) if (colMap[c.col + k] !== oc + k) return null;
      for (let k = 1; k < c.rs; k++) if (rowMap[c.row + k] !== or + k) return null;
      const oldCell = old.rows[or]?.find((x) => x.col === oc);
      if (!oldCell || oldCell.sig !== c.sig) return null;
      return g.cells.get(`${or},${oc}`) ?? null;
    });
    // Columns with new cells get a width from their content.
    const changed = cells.map((_c, i) => i).filter((i) => !reuse[i]);
    const unwrapped = await this.renderer.render(changed.map((i) => ({ blocks: cells[i].blocks, width: null })));
    changed.forEach((i, k) => {
      const c = cells[i];
      if (c.cs === 1 && colMap[c.col] < 0) w[c.col] = Math.max(w[c.col], Math.min(40, ...[Math.max(3, ...contentLines(unwrapped[k]).map((l) => [...l].length))]));
    });
    const spanW = (c: TCell) => {
      let s = 0;
      for (let k = c.col; k < c.col + c.cs; k++) s += w[k];
      return s + 3 * (c.cs - 1);
    };
    const wrapped = await this.renderer.render(changed.map((i) => ({ blocks: cells[i].blocks, width: spanW(cells[i]) })));
    // Changed cells that had an original: reconcile with the original text when it still fits.
    const oldIdx: Array<{ i: number; blocks: PandocBlock[] }> = [];
    changed.forEach((i) => {
      const c = cells[i];
      const or = rowMap[c.row];
      const oc = colMap[c.col];
      const oldCell = or >= 0 && oc >= 0 ? old.rows[or]?.find((x) => x.col === oc) : undefined;
      if (oldCell && oldCell.cs === c.cs && oldCell.rs === c.rs) oldIdx.push({ i, blocks: oldCell.blocks });
    });
    const oldWrapped = await this.renderer.render(oldIdx.map((x) => ({ blocks: x.blocks, width: spanW(cells[x.i]) })));
    const merged = new Map<number, string[]>();
    oldIdx.forEach(({ i }, k) => {
      const c = cells[i];
      const src = g.cells.get(`${rowMap[c.row]},${colMap[c.col]}`);
      if (!src) return;
      const origText = src.interior
        .map((s) => s.replace(/^ /, '').replace(/\s+$/, ''))
        .join('\n')
        .replace(/\n+$/, '');
      const newText = wrapped[changed.indexOf(i)];
      const m = reconcile(origText, oldWrapped[k], newText);
      const ls = contentLines(m.replace(/\n+$/, ''));
      if (ls.every((l) => [...l].length <= spanW(c))) merged.set(i, ls);
    });
    const out: OutCell[] = cells.map((c, i) => {
      const r = reuse[i];
      if (r) return { row: c.row, col: c.col, rs: c.rs, cs: c.cs, interior: r.interior.slice() };
      const ls = merged.get(i) ?? contentLines(wrapped[changed.indexOf(i)]);
      return { row: c.row, col: c.col, rs: c.rs, cs: c.cs, interior: ls.map((l) => ' ' + l) };
    });
    // Reused rowspan cells carry text over separator lines; trailing blank interior lines are fine.
    return drawGrid(w, nw.rows.length, out, nw.nhead, nw.nfoot, nw.aligns, minH);
  }
}
