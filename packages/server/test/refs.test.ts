import fs from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import type { DocPayload, SaveItem } from '@qwrite/core';
import { DocService } from '../src/doc.js';
import { makeRepo, rmDir } from './helpers.js';

const open: DocService[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

const DOC = `---
title: "Refs"
bibliography: refs.bib
---

# Results

Smith found things [@smith2020].

# References

::: {#refs}
:::

# Appendix A {.unnumbered}

Appendix text.
`;

async function setup(doc: string) {
  const r = await makeRepo({ doc });
  dirs.push(r.dir);
  const svc = await DocService.open(r.docPath, { watch: false });
  open.push(svc);
  return { ...r, svc };
}

const refsDiv = { t: 'Div', c: [['refs', [], []], []] };

describe('reference list div (::: {#refs})', () => {
  it('loads as its own empty Div block and is kept byte-identical when other blocks change', async () => {
    const { svc, docPath } = await setup(DOC);
    const doc = await svc.load();
    const refs = doc.blocks.find((b) => b.source.startsWith('::: {#refs}'))!;
    expect(refs.ast).toEqual([refsDiv]);
    const items: SaveItem[] = doc.blocks.map((b) =>
      b.source.startsWith('Appendix text') ? { ast: [{ t: 'Para', c: [{ t: 'Str', c: 'Changed.' }] }], origin: b.id } : { keep: b.id },
    );
    await svc.saveBlocks({ baseVersion: doc.version, items });
    expect(await fs.readFile(docPath, 'utf8')).toBe(DOC.replace('Appendix text.', 'Changed.'));
  });

  it('writes a new refs div (inserted in the editor) as two fence lines', async () => {
    const src = DOC.replace('::: {#refs}\n:::\n\n', '');
    const { svc, docPath } = await setup(src);
    const doc = await svc.load();
    const items: SaveItem[] = [];
    for (const b of doc.blocks) {
      items.push({ keep: b.id });
      if (b.source.startsWith('# References')) items.push({ ast: [refsDiv] });
    }
    const res = await svc.saveBlocks({ baseVersion: doc.version, items });
    expect(await fs.readFile(docPath, 'utf8')).toBe(DOC);
    expect(res.doc.blocks.some((b) => JSON.stringify(b.ast) === JSON.stringify([refsDiv]))).toBe(true);
  });

  it('"Put the references here" on a one-line :::{#refs}::: div closes it and keeps what followed', async () => {
    const src = DOC.replace('::: {#refs}\n:::\n', ':::{#refs}:::\n');
    const { svc, docPath } = await setup(src);
    const doc: DocPayload = await svc.load();
    const div = doc.blocks.find((b) => b.source.startsWith(':::{#refs}:::'))!;
    expect(div.ast!.length).toBe(1);
    expect(div.ast![0].t).toBe('Div');
    const inner = (div.ast![0].c as [unknown, any[]])[1];
    expect(inner.length).toBeGreaterThan(0); // the appendix is inside the div
    // What the editor sends: an empty refs div, then the former content, as one edit of that block.
    const items: SaveItem[] = doc.blocks.map((b) => (b.id === div.id ? { ast: [refsDiv, ...inner], origin: b.id } : { keep: b.id }));
    const res = await svc.saveBlocks({ baseVersion: doc.version, items });
    // Minimal diff: the user's fence line stays and a closing fence is added after it.
    expect(await fs.readFile(docPath, 'utf8')).toBe(DOC.replace('::: {#refs}\n:::\n', ':::{#refs}:::\n\n:::\n'));
    const asts = res.doc.blocks.flatMap((b) => b.ast ?? []);
    expect(asts.some((b) => JSON.stringify(b) === JSON.stringify(refsDiv))).toBe(true);
    expect(asts.filter((b) => b.t === 'Header').length).toBe(3); // the appendix heading is outside the div again
  });
});
