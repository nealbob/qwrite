import fs from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import type { DocPayload, PandocBlock, SaveItem } from '@qwrite/core';
import { DocService } from '../src/doc.js';
import { ReviewService } from '../src/review.js';
import { git, makeRepo, rmDir, SAMPLE, lastVersion, versionCount, tipRef } from './helpers.js';

const open: DocService[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function setup(doc = SAMPLE) {
  const r = await makeRepo({ doc });
  dirs.push(r.dir);
  const svc = await DocService.open(r.docPath, { watch: false });
  open.push(svc);
  return { ...r, svc, review: new ReviewService(svc) };
}

function mapStr(node: any, from: string, to: string): any {
  if (Array.isArray(node)) return node.map((n) => mapStr(n, from, to));
  if (node && typeof node === 'object') {
    if (node.t === 'Str' && node.c === from) return { ...node, c: to };
    const out: any = {};
    for (const k of Object.keys(node)) out[k] = mapStr(node[k], from, to);
    return out;
  }
  return node;
}

const keepAll = (doc: DocPayload): SaveItem[] => doc.blocks.map((b) => ({ keep: b.id }));

function editBlock(doc: DocPayload, needle: string, from: string, to: string): SaveItem[] {
  return doc.blocks.map((b): SaveItem => {
    if (b.source.includes(needle) && b.ast) return { ast: mapStr(b.ast, from, to) as PandocBlock[], origin: b.id };
    return { keep: b.id };
  });
}

describe('document service', () => {
  it('loads blocks with ASTs, meta and threads', async () => {
    const { svc, docPath } = await setup();
    const doc = await svc.load();
    expect(doc.path).toBe(docPath);
    expect(doc.blocks.map((b) => b.source).join('')).toBe(SAMPLE);
    expect(doc.meta.title).toBe('Test doc');
    expect(doc.bibliography[0]).toMatch(/refs\.bib$/);
    expect(doc.user).toBe('Tester');
    const para = doc.blocks.find((b) => b.source.startsWith('First paragraph'))!;
    expect(para.ast![0].t).toBe('Para');
    const def = doc.blocks.find((b) => b.kind === 'footnote-def')!;
    expect(def.ast).toEqual([]);
    const second = doc.blocks.find((b) => b.source.startsWith('Second paragraph'))!;
    expect(JSON.stringify(second.ast)).toContain('"Note"');
    expect(doc.blocks.every((b) => b.ast !== null)).toBe(true);
  });

  it('save of all-keep items is byte-identical (LF)', async () => {
    const { svc, docPath, dir } = await setup();
    const before = await fs.readFile(docPath);
    const commits = String(versionCount(dir));
    const doc = await svc.load();
    const res = await svc.saveBlocks({ baseVersion: doc.version, items: keepAll(doc) });
    expect(res.merged).toBe(false);
    expect(Buffer.compare(await fs.readFile(docPath), before)).toBe(0);
    expect(String(versionCount(dir))).toBe(commits);
  });

  it('save of all-keep items is byte-identical (CRLF) and CRLF survives an edit', async () => {
    const crlf = SAMPLE.replace(/\n/g, '\r\n');
    const { svc, docPath } = await setup(crlf);
    const before = await fs.readFile(docPath);
    const doc = await svc.load();
    expect(doc.text).not.toContain('\r');
    await svc.saveBlocks({ baseVersion: doc.version, items: keepAll(doc) });
    expect(Buffer.compare(await fs.readFile(docPath), before)).toBe(0);
    await svc.saveBlocks({ baseVersion: doc.version, items: editBlock(doc, 'Last paragraph', 'Last', 'Final') });
    const after = await fs.readFile(docPath, 'utf8');
    expect(after).toBe(crlf.replace('Last paragraph', 'Final paragraph'));
  });

  it('editing one paragraph changes only that paragraph', async () => {
    const { svc, docPath, dir } = await setup();
    const doc = await svc.load();
    const res = await svc.saveBlocks({ baseVersion: doc.version, items: editBlock(doc, 'Last paragraph', 'Last', 'Final') });
    const after = await fs.readFile(docPath, 'utf8');
    expect(after).toBe(SAMPLE.replace('Last paragraph', 'Final paragraph'));
    expect(res.doc.text).toBe(after);
    expect(res.doc.version).not.toBe(doc.version);
    expect(lastVersion(dir, '%an')).toContain('Tester');

    // A wrapped paragraph with emphasis and a citation keeps its wrapping and markup.
    const doc2 = await svc.load();
    await svc.saveBlocks({ baseVersion: doc2.version, items: editBlock(doc2, 'First paragraph', 'wraps', 'flows') });
    expect(await fs.readFile(docPath, 'utf8')).toBe(
      SAMPLE.replace('Last paragraph', 'Final paragraph').replace('It wraps over', 'It flows over'),
    );
  });

  it('adds a new block', async () => {
    const { svc, docPath } = await setup();
    const doc = await svc.load();
    const para: PandocBlock = { t: 'Para', c: [{ t: 'Str', c: 'Brand' }, { t: 'Space' }, { t: 'Str', c: 'new.' }] };
    await svc.saveBlocks({ baseVersion: doc.version, items: [...keepAll(doc), { ast: [para] }] });
    expect(await fs.readFile(docPath, 'utf8')).toBe(SAMPLE + '\nBrand new.\n');
  });

  it('drops footnote definitions whose reference was removed', async () => {
    const { svc, docPath } = await setup();
    const doc = await svc.load();
    const items = doc.blocks.map((b): SaveItem => {
      if (b.source.startsWith('Second paragraph')) {
        return { ast: [{ t: 'Para', c: [{ t: 'Str', c: 'Second' }, { t: 'Space' }, { t: 'Str', c: 'paragraph.' }] }], origin: b.id };
      }
      return { keep: b.id };
    });
    await svc.saveBlocks({ baseVersion: doc.version, items });
    const after = await fs.readFile(docPath, 'utf8');
    expect(after).not.toContain('[^1]');
    expect(after).toContain('Second paragraph.\n');
    expect(after).toContain('- item one');
  });

  it('saveText replaces the whole text', async () => {
    const { svc, docPath } = await setup();
    const doc = await svc.load();
    const res = await svc.saveText({ baseVersion: doc.version, text: SAMPLE.replace('Intro', 'Introduction') });
    expect(await fs.readFile(docPath, 'utf8')).toContain('# Introduction');
    expect(res.doc.blocks.some((b) => b.source.startsWith('# Introduction'))).toBe(true);
  });

  it('three-way merges when baseVersion is stale', async () => {
    const { svc, docPath } = await setup();
    const doc = await svc.load();
    await fs.writeFile(docPath, SAMPLE.replace('Last paragraph here.', 'Last paragraph here, edited elsewhere.'));
    const res = await svc.saveBlocks({ baseVersion: doc.version, items: editBlock(doc, 'First paragraph', 'wraps', 'flows') });
    expect(res.merged).toBe(true);
    expect(res.conflicts).toBe(0);
    const after = await fs.readFile(docPath, 'utf8');
    expect(after).toContain('It flows over two lines.');
    expect(after).toContain('edited elsewhere.');
  });

  it('patches front matter keeping other keys byte-for-byte', async () => {
    const { svc, docPath } = await setup();
    const doc = await svc.load();
    const res = await svc.patchFrontMatter({ baseVersion: doc.version, set: { title: 'New title', subtitle: 'Sub' } });
    const after = await fs.readFile(docPath, 'utf8');
    expect(after).toContain('author: Me   # keep this comment');
    expect(after).toContain('bibliography: refs.bib\nformat:\n  html:\n    toc: true\nsubtitle: Sub\n---');
    expect(after).toContain('title: New title');
    expect(after).toContain('subtitle: Sub');
    expect(after.slice(after.indexOf('# Intro'))).toBe(SAMPLE.slice(SAMPLE.indexOf('# Intro')));
    expect(res.doc.meta.title).toBe('New title');

    const res2 = await svc.patchFrontMatter({ baseVersion: res.doc.version, unset: ['subtitle', 'title'] });
    expect(res2.doc.meta.title).toBeUndefined();
    expect(await fs.readFile(docPath, 'utf8')).toBe(SAMPLE.replace('title: "Test doc"\n', ''));
  });

  it('keeps a .table-note div byte-for-byte, and edits inside it touch one line', async () => {
    const text =
      '# T\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n: Cap {#tbl-x}\n\n::: {.table-note}\n*Note:* the first\nnote line.\n\n*Source:* data.\n:::\n\nLast paragraph here.\n';
    const { svc, docPath } = await setup(text);
    const doc = await svc.load();
    const note = doc.blocks.find((b) => b.source.startsWith('::: {.table-note}'))!;
    expect(note.ast![0].t).toBe('Div');
    expect(note.ast![0].c[0]).toEqual(['', ['table-note'], []]);
    await svc.saveBlocks({ baseVersion: doc.version, items: editBlock(doc, 'Last paragraph', 'Last', 'Final') });
    expect(await fs.readFile(docPath, 'utf8')).toBe(text.replace('Last paragraph', 'Final paragraph'));
    const doc2 = await svc.load();
    await svc.saveBlocks({ baseVersion: doc2.version, items: editBlock(doc2, '::: {.table-note}', 'data.', 'survey.') });
    expect(await fs.readFile(docPath, 'utf8')).toBe(text.replace('Last paragraph', 'Final paragraph').replace('data.', 'survey.'));
  });

  it('wrapping a paragraph in a table note writes a ::: {.table-note} fence', async () => {
    const text = '# T\n\nNote: made up\nnumbers.\n\nLast.\n';
    const { svc, docPath } = await setup(text);
    const doc = await svc.load();
    const items = doc.blocks.map((b): SaveItem =>
      b.source.startsWith('Note:') ? { ast: [{ t: 'Div', c: [['', ['table-note'], []], b.ast!] }], origin: b.id } : { keep: b.id },
    );
    await svc.saveBlocks({ baseVersion: doc.version, items });
    expect(await fs.readFile(docPath, 'utf8')).toBe('# T\n\n::: {.table-note}\nNote: made up\nnumbers.\n:::\n\nLast.\n');
  });

  it('replacing a block list value in the front matter keeps the next key on its own line', async () => {
    const { svc, docPath } = await setup('---\nfilters:\n  - a.lua\nauthor: Me\n---\n\nText.\n');
    await svc.patchFrontMatter({ set: { filters: ['a.lua', 'b.lua'] } });
    expect(await fs.readFile(docPath, 'utf8')).toBe('---\nfilters:\n  - a.lua\n  - b.lua\nauthor: Me\n---\n\nText.\n');
  });

  it('creates front matter when there is none', async () => {
    const { svc, docPath } = await setup('Just text.\n');
    await svc.patchFrontMatter({ set: { title: 'Hi' } });
    expect(await fs.readFile(docPath, 'utf8')).toBe('---\ntitle: Hi\n---\n\nJust text.\n');
  });

  it('adds, replies to and resolves comments', async () => {
    const { svc, docPath, dir } = await setup();
    let res = await svc.addComment({ anchorText: 'Second paragraph', body: 'Tighten this', to: 'ai', actor: svc.humanActor() });
    let text = await fs.readFile(docPath, 'utf8');
    expect(text).toContain('{==Second paragraph==}{>>@tester to @ai');
    const id = Object.keys(res.doc.threads)[0];
    expect(res.doc.threads[id].entries[0].body).toBe('Tighten this');
    const blk = res.doc.blocks.find((b) => b.source.includes('Second paragraph'))!;
    expect(JSON.stringify(blk.ast)).toContain('qw-comment');

    res = await svc.replyComment(id, 'Done', svc.aiActor('Claude'));
    expect(res.doc.threads[id].entries.map((e) => e.author)).toEqual(['tester', 'claude']);
    expect(lastVersion(dir, '%an')).toContain('Claude');

    res = await svc.resolveComment(id, svc.humanActor());
    text = await fs.readFile(docPath, 'utf8');
    expect(text).toBe(SAMPLE);
    expect(Object.keys(res.doc.threads)).toHaveLength(0);
    const hist = await svc.resolvedComments();
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ id, anchor: 'Second paragraph', resolvedBy: 'tester' });
    expect(hist[0].entries.map((e) => e.body)).toEqual(['Tighten this', 'Done']);
    await expect(svc.resolveComment('c99', svc.humanActor())).rejects.toThrow(/not found/);
    await expect(svc.addComment({ anchorText: 'no such text', body: 'x', actor: svc.humanActor() })).rejects.toThrow();
  });

  it('commits an outside edit as the neutral "Outside edit" author and shows it as a tracked change', async () => {
    const { svc, docPath, dir, review } = await setup();
    expect((await review.changes()).changes).toHaveLength(0);
    await fs.writeFile(docPath, SAMPLE.replace('Last paragraph here.', 'Final paragraph, rewritten here.'));
    expect(await svc.checkExternal()).toBe(true);
    expect(lastVersion(dir, '%an|%ae|%s')).toBe('Outside edit|outside-edit@qwrite.local|External edit\n');
    const ch = await review.changes();
    expect(ch.changes.length).toBeGreaterThan(0);
    expect(ch.changes.every((c) => c.authorKind === 'ai' && c.author === 'Outside edit')).toBe(true);
    expect(ch.baseText).toBe(SAMPLE);
    expect(await svc.checkExternal()).toBe(false);
  });

  it('accept moves the baseline, reject restores text and both are logged', async () => {
    const { svc, docPath, dir, review } = await setup();
    const v1 = SAMPLE.replace('# Intro', '# Introduction');
    const v2 = v1.replace('Last paragraph', 'Closing paragraph');
    await svc.writeAs(v1, { actor: svc.aiActor('Claude'), message: 'longer title', source: 'mcp' });
    await svc.writeAs(v2, { actor: svc.aiActor('Claude'), message: 'rename last', source: 'mcp' });
    let ch = await review.changes();
    expect(ch.changes.length).toBe(2);
    const first = ch.changes.find((c) => c.message === 'longer title')!;
    const second = ch.changes.find((c) => c.message === 'rename last')!;
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();

    ch = await review.accept(first.id);
    expect(ch.baseText).toContain('Introduction');
    expect(ch.changes).toHaveLength(1);
    expect(await fs.readFile(docPath, 'utf8')).toBe(v2); // accept does not touch the working file

    const rej = await review.reject(ch.changes[0].id);
    expect(rej.changes.changes).toHaveLength(0);
    expect(await fs.readFile(docPath, 'utf8')).toBe(v1);
    expect(lastVersion(dir, '%an|%s')).toMatch(/^Tester\|Reject: /);

    const log = (await fs.readFile(review.logPath, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    expect(log.map((l) => l.action)).toEqual(['accept', 'reject']);
    expect(log[0].rationale).toBe('longer title');
    expect(log[0].author).toBe('Claude');
    expect(log[1].rationale).toBe('rename last');

    await svc.writeAs(v1 + 'extra\n', { actor: svc.aiActor('Claude'), message: 'more', source: 'mcp' });
    expect((await review.changes()).changes.length).toBeGreaterThan(0);
    const out = await review.rejectAll();
    expect(out.changes.changes).toHaveLength(0);
    expect(out.doc.text).toBe(v1);
    await svc.writeAs(v1 + 'extra\n', { actor: svc.aiActor('Claude'), message: 'more', source: 'mcp' });
    const acc = await review.acceptAll();
    expect(acc.changes).toHaveLength(0);
    expect(acc.baseText).toBe(v1 + 'extra\n');
  });
});
