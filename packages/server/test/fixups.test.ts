import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PandocBlock, SaveItem, ServerEvent } from '@qwrite/core';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { DocService } from '../src/doc.js';
import { BibService, uniqueKey } from '../src/bib.js';
import { makeRepo, rmDir, BIB } from './helpers.js';

const open: DocService[] = [];
const apps: QwriteApp[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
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

const keep = (id: string): SaveItem => ({ keep: id });

describe('comment ids', () => {
  const DOC =
    '# T\n\nFirst {==one==}{>>@alice (2026-01-01T10:00): note a<<} para.\n\nSecond {==two==}{>>@bob (2026-01-01T10:05): note b<<} para.\n\nThird {>>@carol (2026-01-01T10:10): note c<<} para.\n';

  it('assigns unique ids across blocks and uses them in the block spans', async () => {
    const { svc } = await setup(DOC);
    const doc = await svc.load();
    const ids = Object.keys(doc.threads);
    expect(ids.length).toBe(3);
    expect(new Set(ids).size).toBe(3);
    const cids: string[] = [];
    const walk = (n: any) => {
      if (Array.isArray(n)) n.forEach(walk);
      else if (n && typeof n === 'object') {
        if (n.t === 'Span' && n.c[0][1].includes('qw-comment')) cids.push(n.c[0][2].find((kv: string[]) => kv[0] === 'cid')[1]);
        Object.values(n).forEach(walk);
      }
    };
    doc.blocks.forEach((b) => walk(b.ast));
    expect(cids.sort()).toEqual([...ids].sort());
    expect(doc.threads[cids[0]]).toBeDefined();
  });

  it('reply and resolve by id work for id-less threads and the reply writes the id', async () => {
    const { svc, docPath } = await setup(DOC);
    const doc = await svc.load();
    const second = Object.values(doc.threads).find((t) => t.anchor === 'two')!;
    await svc.replyComment(second.id, 'thanks', svc.aiActor('Claude'));
    const text = await fs.readFile(docPath, 'utf8');
    expect(text).toContain(`{>>@bob (2026-01-01T10:05) #${second.id}: note b<<}{>>@claude`);
    expect(text).toContain('{>>@alice (2026-01-01T10:00): note a<<}'); // other threads untouched
    const doc2 = await svc.load();
    expect(doc2.threads[second.id].entries.length).toBe(2);
    await svc.resolveComment(Object.values(doc2.threads).find((t) => t.anchor === 'one')!.id, svc.humanActor());
    const text2 = await fs.readFile(docPath, 'utf8');
    expect(text2).toContain('First one para.');
    expect(Object.keys((await svc.load()).threads).length).toBe(2);
  });
});

describe('saveBlocks ordering', () => {
  it('emits kept blocks at their new positions with blank-line separation', async () => {
    const { svc, docPath } = await setup('# H\n\nAlpha.\n\nBeta.\n\nGamma.\n');
    const doc = await svc.load();
    const [h, a, b, g] = doc.blocks;
    await svc.saveBlocks({ baseVersion: doc.version, items: [keep(h.id), keep(b.id), keep(g.id), keep(a.id)] });
    expect(await fs.readFile(docPath, 'utf8')).toBe('# H\n\nBeta.\n\nGamma.\n\nAlpha.\n');
    const doc2 = await svc.load();
    // and back again: the last block (no trailing blank line) moves to the middle
    const [h2, b2, g2, a2] = doc2.blocks;
    await svc.saveBlocks({ baseVersion: doc2.version, items: [keep(h2.id), keep(a2.id), keep(b2.id), keep(g2.id)] });
    expect(await fs.readFile(docPath, 'utf8')).toBe('# H\n\nAlpha.\n\nBeta.\n\nGamma.\n');
  });

  it('keeps a missing final newline missing when the last block moves', async () => {
    const { svc, docPath } = await setup('Aa.\n\nBb.\n\nCc.');
    const doc = await svc.load();
    const [a, b, c] = doc.blocks;
    await svc.saveBlocks({ baseVersion: doc.version, items: [keep(c.id), keep(a.id), keep(b.id)] });
    expect(await fs.readFile(docPath, 'utf8')).toBe('Cc.\n\nAa.\n\nBb.');
  });

  it('writes a RawBlock of format markdown verbatim', async () => {
    const { svc, docPath } = await setup('# H\n\nAlpha.\n');
    const doc = await svc.load();
    const raw: PandocBlock = { t: 'RawBlock', c: ['markdown', '{{< include _x.qmd >}}\n\n  odd   *spacing*  \n| a | b |'] };
    await svc.saveBlocks({ baseVersion: doc.version, items: [...doc.blocks.map((b) => keep(b.id)), { ast: [raw] }] });
    expect(await fs.readFile(docPath, 'utf8')).toBe('# H\n\nAlpha.\n\n{{< include _x.qmd >}}\n\n  odd   *spacing*  \n| a | b |\n');
  });
});

describe('bibliography watching', () => {
  const waitFor = (qw: QwriteApp, ms = 8000) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        off();
        reject(new Error('no bib-changed'));
      }, ms);
      const off = qw.ctx.doc.onEvent((e: ServerEvent) => {
        if (e.type === 'bib-changed') {
          clearTimeout(t);
          off();
          resolve();
        }
      });
    });

  it('broadcasts bib-changed for outside edits and follows front matter changes', async () => {
    const r = await makeRepo({ doc: '---\ntitle: x\nbibliography: refs.bib\n---\n\nHello [@smith2020].\n', bib: BIB });
    dirs.push(r.dir);
    await fs.writeFile(path.join(r.dir, 'other.bib'), BIB.replace('smith2020', 'other2020'));
    const qw = await createQwriteApp(r.docPath, { watch: true, webDist: path.join(r.dir, 'no-dist') });
    apps.push(qw);
    await new Promise((res) => setTimeout(res, 500));
    // cache is warm
    await qw.ctx.bib.renderCitations({ cites: ['[@smith2020]'] });
    let p = waitFor(qw);
    await fs.appendFile(path.join(r.dir, 'refs.bib'), '\n@book{new2021,\n  author = {New, Ann},\n  title = {T},\n  year = {2021}\n}\n');
    await p;
    expect((await qw.ctx.bib.entries()).some((e) => e.id === 'new2021')).toBe(true);

    // an internal write does not echo twice but still broadcasts once (immediately)
    // switch the bibliography in front matter, then edit the new file
    const doc = await qw.ctx.doc.load();
    await qw.ctx.doc.patchFrontMatter({ baseVersion: doc.version, set: { bibliography: 'other.bib' } });
    await new Promise((res) => setTimeout(res, 800));
    p = waitFor(qw);
    await fs.appendFile(path.join(r.dir, 'other.bib'), '\n@book{another2022,\n  author = {An, Other},\n  title = {T},\n  year = {2022}\n}\n');
    await p;
    expect((await qw.ctx.bib.entries()).some((e) => e.id === 'another2022')).toBe(true);
  });
});

describe('BibTeX keys', () => {
  it('uniqueKey adds a, b, c suffixes against existing keys', () => {
    expect(uniqueKey('smith2020', new Set())).toBe('smith2020');
    expect(uniqueKey('smith2020', new Set(['smith2020']))).toBe('smith2020a');
    expect(uniqueKey('smith2020', new Set(['smith2020', 'smith2020a']))).toBe('smith2020b');
  });
  it('BibService is exported', () => expect(typeof BibService).toBe('function'));
});

describe('restoreShortcodes', () => {
  it('undoes Pandoc escaping inside Quarto shortcodes only', async () => {
    const { restoreShortcodes } = await import('../src/pandoc.js');
    expect(restoreShortcodes('a {{\< include \_x.qmd \>}} b \< c \> d {{\< var a\*b \>}}')).toBe('a {{< include _x.qmd >}} b \< c \> d {{< var a*b >}}');
  });
});

describe('plain code blocks', () => {
  it('are written as ``` fences, not indented code; a list item opening with code gets ~~~', async () => {
    const { PandocService } = await import('../src/pandoc.js');
    const p = new PandocService();
    const code = (t: string, classes: string[] = []): PandocBlock => ({ t: 'CodeBlock', c: [['', classes, []], t] });
    const x: PandocBlock = { t: 'Para', c: [{ t: 'Str', c: 'x' }] };
    const blocks: PandocBlock[] = [
      code('x = 1\n```\ny'),
      code('print(1)', ['python']),
      { t: 'BulletList', c: [[code('a')], [code('f()', ['r'])], [x, code('b')]] },
    ];
    const md = await p.write(blocks);
    expect(md).toBe(
      '````\nx = 1\n```\ny\n````\n\n``` python\nprint(1)\n```\n\n' +
        '-   ~~~\n    a\n    ~~~\n\n-   ~~~ r\n    f()\n    ~~~\n\n-   x\n\n    ```\n    b\n    ```\n',
    );
    expect(await p.parse(md)).toEqual(blocks);
  });
});
