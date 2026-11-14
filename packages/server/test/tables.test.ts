import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocBlock, DocPayload, PandocBlock, SaveItem } from '@qwrite/core';
import { DocService } from '../src/doc.js';
import { PandocService } from '../src/pandoc.js';
import { CellRenderer, TableWriter, findTableRegions, isPipeable, matchSeq, parseGrid, splitPipeRow } from '../src/tables.js';
import { astEquivalent, tablesIn } from '../src/verify.js';
import { makeRepo, rmDir } from './helpers.js';

const FIXTURES = path.join(__dirname, '../../../fixtures');
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const str = (s: string): PandocBlock[] => [{ t: 'Plain', c: [{ t: 'Str', c: s }] }];

/** Lines that differ between a and b: [first changed line, last changed line in a, count in a, count in b]. */
function lineDiff(a: string, b: string) {
  const la = a.split('\n');
  const lb = b.split('\n');
  let p = 0;
  while (p < la.length && p < lb.length && la[p] === lb[p]) p++;
  let s = 0;
  while (s < la.length - p && s < lb.length - p && la[la.length - 1 - s] === lb[lb.length - 1 - s]) s++;
  return { from: p, removed: la.slice(p, la.length - s), added: lb.slice(p, lb.length - s) };
}

/** Body rows of the first body. */
const bodyRows = (t: PandocBlock): any[] => t.c[4][0][3];

function setCell(t: PandocBlock, row: number, col: number, blocks: PandocBlock[]): PandocBlock {
  const x = clone(t);
  bodyRows(x)[row][1][col][4] = blocks;
  return x;
}

let dir: string;
let svc: DocService;
let pandoc: PandocService;

async function reopen(text: string) {
  await fs.writeFile(svc.docPath, text);
  await svc.close();
  svc = await DocService.open(svc.docPath, { watch: false });
}

beforeAll(async () => {
  const text = await fs.readFile(path.join(FIXTURES, 'report-tables.qmd'), 'utf8');
  const r = await makeRepo({ doc: text });
  dir = r.dir;
  await fs.copyFile(path.join(FIXTURES, 'refs.bib'), path.join(dir, 'refs.bib'));
  svc = await DocService.open(r.docPath, { watch: false });
  pandoc = new PandocService();
}, 60000);

afterAll(async () => {
  await svc?.close();
  if (dir) await rmDir(dir);
});

/** Save with one block replaced; returns before/after text and the block. */
async function saveWith(doc: DocPayload, block: DocBlock, ast: PandocBlock[]) {
  const items: SaveItem[] = doc.blocks.map((b) => (b.id === block.id ? { ast, origin: b.id } : { keep: b.id }));
  const res = await svc.saveBlocks({ baseVersion: doc.version, items });
  return { before: doc.text, after: res.doc.text, res };
}

/** The new block's source after a save, found at the same start offset. */
function blockAfter(after: DocPayload, start: number): DocBlock {
  return after.blocks.find((b) => b.start === start)!;
}

describe('table writer: one-cell edits in every fixture table', () => {
  it('confines the diff to the edited row and re-parses to the intended table', async () => {
    const original = await fs.readFile(svc.docPath, 'utf8');
    const doc0 = await svc.load();
    const tableBlocks = doc0.blocks.filter((b) => b.ast && tablesIn(b.ast).length);
    expect(tableBlocks.length).toBeGreaterThanOrEqual(13);
    const report: string[] = [];
    for (const b0 of tableBlocks) {
      await reopen(original);
      const doc = await svc.load();
      const b = doc.blocks.find((x) => x.start === b0.start)!;
      const ast = clone(b.ast!);
      // Edit the first body row's last cell (the nested table for containers).
      const t = tablesIn(ast)[0];
      const row = bodyRows(t)[0][1];
      const last = row[row.length - 1];
      last[4] = str('EDITED');
      const before = svc.verifyStats.reconcileFailed;
      const { after, res } = await saveWith(doc, b, ast);
      const d = lineDiff(doc.text, after);
      // Inside the block.
      const blockLines = [doc.text.slice(0, b.start).split('\n').length - 1, doc.text.slice(0, b.end).split('\n').length - 1];
      expect(d.from).toBeGreaterThanOrEqual(blockLines[0]);
      expect(d.from + d.removed.length).toBeLessThanOrEqual(blockLines[1] + 1);
      // Valid: the saved block parses to the intended AST.
      const nb = blockAfter(res.doc, b.start);
      expect(astEquivalent(nb.ast!, ast), nb.source).toBe(true);
      expect(svc.verifyStats.reconcileFailed - before, `verification fallback for ${b.source.slice(0, 40)}`).toBe(0);
      report.push(`${b.source.split('\n').find((l) => l.trim())!.slice(0, 30)} -> -${d.removed.length} +${d.added.length}`);
      const pipe = splitTableSourceKind(b.source);
      if (pipe === 'pipe') expect(d.removed.length).toBe(1);
    }
    console.log(report.join('\n'));
    await reopen(original);
  }, 300000);
});

function splitTableSourceKind(src: string): string {
  const first = src.split('\n').find((l) => l.trim() && !/^(?:[Tt]able:|:)/.test(l)) ?? '';
  return first.startsWith('|') ? 'pipe' : first.startsWith('+') ? 'grid' : 'other';
}

describe('table writer: structural edits', () => {
  let original = '';
  beforeAll(async () => {
    original = await fs.readFile(path.join(FIXTURES, 'report-tables.qmd'), 'utf8');
  });

  async function edit(needle: string, f: (t: PandocBlock) => PandocBlock) {
    await reopen(original);
    const doc = await svc.load();
    const b = doc.blocks.find((x) => x.source.includes(needle))!;
    const ast = clone(b.ast!);
    const t = tablesIn(ast)[0];
    const nt = f(t);
    const out = JSON.parse(JSON.stringify(ast).replace(JSON.stringify(t), JSON.stringify(nt)));
    const failedBefore = svc.verifyStats.reconcileFailed;
    const { after, res } = await saveWith(doc, b, out);
    const nb = blockAfter(res.doc, b.start);
    expect(astEquivalent(nb.ast!, out), nb.source).toBe(true);
    return { d: lineDiff(doc.text, after), src: nb.source, failed: svc.verifyStats.reconcileFailed - failedBefore };
  }

  it('adds a row to a pipe table as one new line', async () => {
    const { d, failed } = await edit('| Barley       |', (t) => {
      const x = clone(t);
      bodyRows(x).splice(2, 0, clone(bodyRows(x)[1]));
      bodyRows(x)[2][1][0][4] = str('Sorghum');
      return x;
    });
    expect(d.removed).toEqual([]);
    expect(d.added).toHaveLength(1);
    expect(d.added[0]).toMatch(/^\| Sorghum +\|/);
    expect(failed).toBe(0);
  }, 60000);

  it('adds a column to a pipe table (every row changes, existing cells kept)', async () => {
    const { d, src, failed } = await edit('| Region | Share |', (t) => {
      const x = clone(t);
      x.c[2].push([{ t: 'AlignRight' }, { t: 'ColWidthDefault' }]);
      x.c[3][1][0][1].push([['', [], []], { t: 'AlignDefault' }, 1, 1, str('Change')]);
      for (const r of bodyRows(x)) r[1].push([['', [], []], { t: 'AlignDefault' }, 1, 1, str('+1%')]);
      return x;
    });
    expect(d.removed).toHaveLength(4);
    expect(src).toContain('| North | 41% |');
    expect(failed).toBe(0);
  }, 60000);

  it('merging cells in a pipe table writes a valid grid table', async () => {
    const { src } = await edit('| Region | Share |', (t) => {
      const x = clone(t);
      const r = bodyRows(x)[0][1];
      r[0][3] = 2;
      r[0][4] = str('North (all)');
      r.splice(1, 1);
      return x;
    });
    expect(src.split('\n')[0]).toMatch(/^\+-+\+-+\+$/);
  }, 60000);

  it('changing alignment rewrites only the separator line', async () => {
    const { d } = await edit('| Code | Description', (t) => {
      const x = clone(t);
      x.c[2][2][0] = { t: 'AlignRight' };
      return x;
    });
    expect(d.removed).toHaveLength(1);
    expect(d.added[0]).toMatch(/^\|[-:|]+\|$/);
    expect(d.added[0]).toMatch(/-:\|$/);
  }, 60000);

  it('changing caption, label and widths rewrites only the caption line', async () => {
    const { d } = await edit('| Code | Description', (t) => {
      const x = clone(t);
      const cap = x.c[1][1][0].c as any[];
      cap.splice(cap.length - 1, 1, { t: 'Str', c: '{#tbl-codes2' }, { t: 'Space' }, { t: 'Str', c: 'tbl-colwidths="[20,60,20]"}' });
      cap[0] = { t: 'Str', c: 'Abbreviations' };
      return x;
    });
    expect(d.removed).toEqual([': Codes used in the dataset {#tbl-codes}']);
    expect(d.added).toEqual([': Abbreviations used in the dataset {#tbl-codes2 tbl-colwidths="[20,60,20]"}']);
  }, 60000);

  it('editing a grid cell with a list keeps other rows byte-identical', async () => {
    const { d, failed } = await edit('| Canola         | November to', (t) => {
      const x = clone(t);
      bodyRows(x)[1][1][0][4] = str('Rapeseed');
      return x;
    });
    expect(d.removed.length).toBeLessThanOrEqual(2);
    expect(d.added[0]).toContain('Rapeseed');
    expect(failed).toBe(0);
  }, 60000);

  it('editing a merged-cell grid table keeps the spans', async () => {
    const { d, src, failed } = await edit('Temperature', (t) => setCell(t, 1, 0, str('avg')));
    expect(src).toContain('| Temperature +');
    expect(d.removed.length).toBeLessThanOrEqual(2);
    expect(failed).toBe(0);
  }, 60000);
});

describe('table writer: new tables', () => {
  it('writes pipe and grid tables with a Quarto caption', async () => {
    const r = new CellRenderer(pandoc, {});
    const w = new TableWriter(r);
    const [t] = await pandoc.parse('| A | B |\n|:--|--:|\n| x | 1 |\n\n: Cap {#tbl-new}\n');
    const md = await w.write(t, null, { mode: 'fresh' });
    expect(md).toBe('| A   |   B |\n|:----|----:|\n| x   |   1 |\n\n: Cap {#tbl-new}');
    const g = clone(t);
    g.c[3][1].unshift([['', [], []], [[['', [], []], { t: 'AlignDefault' }, 1, 2, str('2023-24')]]]);
    expect(isPipeable(g)).toBe(false);
    const gmd = await w.write(g, null, { mode: 'fresh' });
    const [back] = await pandoc.parse(gmd);
    expect(astEquivalent([back], [g]), gmd).toBe(true);
  });
});

describe('table helpers', () => {
  it('splits pipe rows with escapes and code spans', () => {
    expect(splitPipeRow('| A\\|B | `a|b` | c |')!.segs).toEqual([' A\\|B ', ' `a|b` ', ' c ']);
  });
  it('matches sequences with gap pairing', () => {
    expect(matchSeq(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual([0, 1, 2]);
    expect(matchSeq(['a', 'b', 'c'], ['a', 'b', 'n', 'c'])).toEqual([0, 1, -1, 2]);
  });
  it('traces grid tables with spans', () => {
    const g = parseGrid(['+---+---+', '| a     |', '+---+---+', '| b | c |', '+---+---+'])!;
    expect(g.cells.size).toBe(3);
  });
  it('finds table regions in a callout', () => {
    const src = '::: {.callout-note}\nText.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n: Cap {#tbl-x}\n\nMore.\n:::\n';
    const [r] = findTableRegions(src);
    expect(src.slice(r.start, r.end)).toBe('| a | b |\n|---|---|\n| 1 | 2 |\n\n: Cap {#tbl-x}');
  });
});
