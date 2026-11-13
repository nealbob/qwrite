import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PandocBlock, SaveItem } from '@qwrite/core';
import { protectChunks, restoreChunks } from '../src/chunks.js';
import { DocService } from '../src/doc.js';
import { makeRepo, rmDir } from './helpers.js';

const FIXTURES = path.resolve(import.meta.dirname, '../../../fixtures');
const open: DocService[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function setup(doc: string) {
  const r = await makeRepo({ doc, bib: null });
  dirs.push(r.dir);
  const svc = await DocService.open(r.docPath, { watch: false });
  open.push(svc);
  return { ...r, svc };
}

function* walk(node: any): Generator<any> {
  if (Array.isArray(node)) for (const n of node) yield* walk(n);
  else if (node && typeof node === 'object') {
    yield node;
    for (const k of Object.keys(node)) yield* walk(node[k]);
  }
}

const codeBlocks = (blocks: PandocBlock[]): any[] => [...walk(blocks)].filter((n) => n.t === 'CodeBlock');
const isChunk = (cb: any): boolean => cb.c[0][1].includes('qw-chunk');

/** Replace text in CodeBlocks whose text contains `needle`. */
function editCode(node: any, needle: string, from: string, to: string): any {
  if (Array.isArray(node)) return node.map((n) => editCode(n, needle, from, to));
  if (node && typeof node === 'object') {
    if (node.t === 'CodeBlock' && node.c[1].includes(needle)) return { ...node, c: [node.c[0], node.c[1].replace(from, to)] };
    const out: any = {};
    for (const k of Object.keys(node)) out[k] = editCode(node[k], needle, from, to);
    return out;
  }
  return node;
}

async function readFixture(name: string): Promise<string> {
  return (await fs.readFile(path.join(FIXTURES, name), 'utf8')).replace(/\r\n/g, '\n');
}

describe('chunk fence protection', () => {
  it('rewrites only executable-chunk fences', () => {
    const src = [
      '```{r}',
      'x',
      '```',
      '```{r, echo=FALSE}',
      '```',
      '```{.python}',
      '```',
      '```python',
      '```',
      '```{=html}',
      '```',
      '~~~{python}',
      '~~~',
    ].join('\n');
    const out = protectChunks(src).split('\n');
    expect(out[0]).toBe('```{.r .qw-chunk qw-info="{r}"}');
    expect(out[3]).toBe('```{.r .qw-chunk qw-info="{r, echo=FALSE}"}');
    expect(out[5]).toBe('```{.python}');
    expect(out[7]).toBe('```python');
    expect(out[9]).toBe('```{=html}');
    expect(out[11]).toBe('~~~{.python .qw-chunk qw-info="{python}"}');
    expect(restoreChunks(protectChunks(src))).toBe(src);
  });

  it('leaves fence-like lines inside other fences alone', () => {
    const src = '````markdown\n```{r}\nx\n```\n````\n';
    expect(protectChunks(src)).toBe(src);
  });

  it('round-trips quotes and backslashes in the info string', () => {
    const src = '  ```{r, a="x\\y", b=\'q\'}\n  x\n  ```\n';
    expect(restoreChunks(protectChunks(src))).toBe(src);
  });
});

describe('Quarto chunks through Pandoc', () => {
  it('parses every chunk of report-code.qmd as a CodeBlock with qw-chunk, and all-keep is byte-identical', async () => {
    const text = await readFixture('report-code.qmd');
    const { svc, docPath } = await setup(text);
    const doc = await svc.load();
    const expected = text.split('\n').filter((l) => /^\s*(```|~~~)\{[A-Za-z]/.test(l)).length;
    expect(expected).toBeGreaterThan(10);
    const chunks = doc.blocks.flatMap((b) => (b.ast ? codeBlocks(b.ast) : [])).filter(isChunk);
    expect(chunks.length).toBe(expected);
    expect(doc.blocks.some((b) => b.ast === null)).toBe(false);
    expect(chunks[0].c[0][1]).toEqual(['r', 'qw-chunk']);
    expect(chunks[0].c[0][2]).toEqual([['qw-info', '{r}']]);
    const before = await fs.readFile(docPath);
    await svc.saveBlocks({ baseVersion: doc.version, items: doc.blocks.map((b) => ({ keep: b.id })) });
    expect(Buffer.compare(await fs.readFile(docPath), before)).toBe(0);
  });

  async function editOneLine(needle: string, from: string, to: string) {
    const text = await readFixture('report-code.qmd');
    const { svc, docPath } = await setup(text);
    const doc = await svc.load();
    const items = doc.blocks.map((b): SaveItem => {
      if (b.ast && b.source.includes(needle)) return { ast: editCode(b.ast, needle, from, to), origin: b.id };
      return { keep: b.id };
    });
    await svc.saveBlocks({ baseVersion: doc.version, items });
    const after = (await fs.readFile(docPath, 'utf8')).replace(/\r\n/g, '\n');
    const a = text.split('\n');
    const b = after.split('\n');
    expect(b.length).toBe(a.length);
    return a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y);
  }

  it('editing one line inside an {r} chunk changes only that line', async () => {
    const diff = await editOneLine('library(dplyr)', 'library(dplyr)', 'library(dplyr2)');
    expect(diff).toEqual([['library(dplyr)', 'library(dplyr2)']]);
  });

  it('editing a chunk nested in a callout div changes only that line', async () => {
    const diff = await editOneLine('sapply(split(yield$wheat', 'sapply(', 'vapply(');
    expect(diff).toEqual([['sapply(split(yield$wheat, yield$district), mean)', 'vapply(split(yield$wheat, yield$district), mean)']]);
  });

  it('editing a chunk in a tabset div keeps its fence', async () => {
    const diff = await editOneLine('statsmodels', 'statsmodels', 'statsmodels2');
    expect(diff).toEqual([['import statsmodels.formula.api as smf', 'import statsmodels2.formula.api as smf']]);
  });

  it('writes a new chunk sent as an AST as a proper fence', async () => {
    const { svc, docPath } = await setup('# T\n\nText.\n');
    const doc = await svc.load();
    const chunk: PandocBlock = { t: 'CodeBlock', c: [['', ['r', 'qw-chunk'], [['qw-info', '{r, echo=FALSE}']]], 'x <- 1\nprint(x)'] };
    const noInfo: PandocBlock = { t: 'CodeBlock', c: [['', ['python', 'qw-chunk'], []], 'y = 2'] };
    const items: SaveItem[] = [...doc.blocks.map((b): SaveItem => ({ keep: b.id })), { ast: [chunk] }, { ast: [noInfo] }];
    await svc.saveBlocks({ baseVersion: doc.version, items });
    expect(await fs.readFile(docPath, 'utf8')).toBe('# T\n\nText.\n\n```{r, echo=FALSE}\nx <- 1\nprint(x)\n```\n\n```{python}\ny = 2\n```\n');
  });

  it('handles chunks in lists, 4-backtick and tilde fences', async () => {
    const src = '- item\n\n  ```{r}\n  a <- 1\n  ```\n\n~~~{python}\nb = 1\n~~~\n\n````{r}\n```\nc <- 1\n```\n````\n';
    const { svc, docPath } = await setup(src);
    const doc = await svc.load();
    const cbs = doc.blocks.flatMap((b) => (b.ast ? codeBlocks(b.ast) : []));
    expect(cbs.filter(isChunk).length).toBe(3);
    const items: SaveItem[] = doc.blocks.map((b) => (b.ast ? { ast: b.ast, origin: b.id } : { keep: b.id }));
    await svc.saveBlocks({ baseVersion: doc.version, items });
    expect(await fs.readFile(docPath, 'utf8')).toBe(src);
    const md = await svc.pandoc.write(cbs);
    expect(md).toContain('```{r}');
    expect(md).toContain('```{python}');
  });
});
