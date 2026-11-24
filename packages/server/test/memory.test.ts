import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryService, parseMemory, serializeMemory } from '../src/memory.js';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { makeRepo, rmDir, tmpDir } from './helpers.js';

const dirs: string[] = [];
const apps: QwriteApp[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

const DOC = `---
title: Water
format:
  jqas-docx: default
qwrite:
  audience: Economists
---

Text.
`;

async function setup(meta: Record<string, unknown> | null = { format: { 'jqas-docx': 'default' }, qwrite: { audience: 'Economists' } }) {
  const root = await tmpDir();
  dirs.push(root);
  const docDir = path.join(root, 'paper');
  const ext = path.join(docDir, '_extensions', 'jqas');
  await fs.mkdir(ext, { recursive: true });
  await fs.writeFile(path.join(docDir, '.git'), '');
  await fs.writeFile(path.join(ext, 'qwrite-template.yml'), 'name: jqas\nmemory:\n  genre: journal-article\n  venue: JQAS\n');
  let events = 0;
  const svc = new MemoryService(path.join(root, 'home', '.qwrite'), async () => (meta ? { dir: docDir, meta } : null), () => events++);
  return { root, docDir, ext, svc, events: () => events };
}

describe('memory files', () => {
  it('round-trips front matter and body', () => {
    const src = serializeMemory({ kind: 'voice', appliesTo: { genre: ['op-ed'], venue: [], audience: [] }, evidence: ['sample:a'], text: 'Claim first.\n\n> "Prices rose."' });
    expect(src).toContain('applies_to:\n  genre: [op-ed]');
    const e = parseMemory(src, { scope: 'user', name: 'claim-first' });
    expect(e).toMatchObject({ kind: 'voice', appliesTo: { genre: ['op-ed'] }, evidence: ['sample:a'], text: 'Claim first.\n\n> "Prices rose."' });
    expect(parseMemory('No front matter', { scope: 'user', name: 'x' })).toMatchObject({ kind: 'other', text: 'No front matter' });
  });
});

describe('MemoryService', () => {
  it('derives document tags from the template and front matter', async () => {
    const { svc, ext } = await setup();
    const { stores, docTags } = await svc.stores();
    expect(docTags).toEqual({ genre: ['journal-article'], venue: ['jqas'], audience: ['economists'] });
    expect(stores.map((s) => s.scope)).toEqual(['user', 'template', 'project']);
    expect(stores[1]).toMatchObject({ template: 'jqas', dir: path.join(ext, 'memory') });
  });

  it('proposes, accepts with an edit, logs, and reports what applies', async () => {
    const { svc, root, events } = await setup();
    const p = await svc.propose({ scope: 'user', name: 'claim-first', kind: 'voice', text: 'Claim, then evidence.', appliesTo: { genre: ['journal-article'] }, rationale: 'Seen in 4 papers', evidence: ['sample:afl'] }, 'Claude');
    await svc.propose({ scope: 'user', name: 'op-ed-short', text: 'Short paragraphs.', appliesTo: { genre: ['op-ed'] } }, 'Claude');
    let m = await svc.list();
    expect(m.entries).toEqual([]);
    expect(m.proposals.map((x) => x.entry.name)).toEqual(['claim-first', 'op-ed-short']);

    const saved = await svc.accept(p.id, { text: 'Claim first, then evidence.', reviewer: 'Neal' });
    expect(saved?.text).toBe('Claim first, then evidence.');
    await svc.accept(m.proposals[1].id);
    m = await svc.list();
    expect(m.entries.map((e) => e.name)).toEqual(['claim-first', 'op-ed-short']);
    expect(m.applies).toEqual({ 'user/claim-first': true, 'user/op-ed-short': false });
    expect(m.proposals).toEqual([]);

    const user = path.join(root, 'home', '.qwrite', 'memory');
    expect(await fs.readFile(path.join(user, 'README.md'), 'utf8')).toContain('# Writing memory');
    const log = (await fs.readFile(path.join(user, 'memory-log.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    expect(log[0]).toMatchObject({ action: 'accept', name: 'claim-first', proposedBy: 'Claude', reviewer: 'Neal', proposed: 'Claim, then evidence.', edited: 'Claim first, then evidence.' });
    expect(events()).toBe(4);
  });

  it('replaces a pending proposal for the same memory, rejects, deletes', async () => {
    const { svc, ext } = await setup();
    await svc.propose({ scope: 'template', name: 'word-limit', text: '8000 words.' }, 'A');
    const p2 = await svc.propose({ scope: 'template', name: 'word-limit', text: '7000 words.' }, 'B');
    let m = await svc.list();
    expect(m.proposals).toHaveLength(1);
    expect(m.proposals[0]).toMatchObject({ id: p2.id, proposedBy: 'B' });
    await svc.accept(p2.id);
    expect(await fs.readFile(path.join(ext, 'memory', 'word-limit.md'), 'utf8')).toContain('7000 words.');

    const del = await svc.propose({ scope: 'template', name: 'word-limit', action: 'delete' }, 'A');
    expect(del.current?.text).toBe('7000 words.');
    await svc.reject(del.id, { reason: 'still true' });
    m = await svc.list();
    expect(m.entries.map((e) => e.name)).toEqual(['word-limit']);
    expect(m.applies['template:jqas/word-limit']).toBe(true);

    await svc.remove('template', 'word-limit');
    expect((await svc.list()).entries).toEqual([]);
    const log = await fs.readFile(path.join(ext, 'memory', 'memory-log.jsonl'), 'utf8');
    expect(log).toContain('"reason":"still true"');
    expect(log).toContain('"action":"delete"');
  });

  it('refuses bad input and scopes that need a document', async () => {
    const { svc } = await setup(null);
    await expect(svc.propose({ scope: 'user', name: 'Bad Name', text: 'x' }, 'A')).rejects.toThrow(/slug/);
    await expect(svc.propose({ scope: 'user', name: 'x', text: '' }, 'A')).rejects.toThrow(/text/);
    await expect(svc.propose({ scope: 'project', name: 'x', text: 'y' }, 'A')).rejects.toThrow(/open document/);
    await expect(svc.propose({ scope: 'user', name: 'x', action: 'delete' }, 'A')).rejects.toThrow(/no user memory/);
    await expect(svc.accept('user/nope')).rejects.toThrow(/no memory proposal/);
    expect((await svc.list()).docTags).toBeNull();
  });

  it('records writing samples by id', async () => {
    const { svc } = await setup();
    await svc.recordSamples([{ id: 'afl-2024', title: 'AFL', genre: 'Journal article', authorship: 'sole', stage: 'published' }]);
    await svc.recordSamples([{ id: 'abares-wm', venue: ['ABARES'], stage: 'cleared', pair: 'abares-wm-draft' }, { id: 'afl-2024', title: 'AFL paper', authorship: 'sole' }]);
    expect(await svc.samples()).toEqual([
      { id: 'afl-2024', title: 'AFL paper', authorship: 'sole' },
      { id: 'abares-wm', stage: 'cleared', pair: 'abares-wm-draft', venue: ['abares'] },
    ]);
    await expect(svc.recordSamples([{ id: 'Bad id' }])).rejects.toThrow(/slug/);
  });
});

describe('memory over MCP and HTTP', () => {
  it('proposes through MCP, accepts through the API, then get_memory returns it', async () => {
    const r = await makeRepo({ doc: DOC });
    dirs.push(r.dir);
    const ext = path.join(r.dir, '_extensions', 'jqas');
    await fs.mkdir(ext, { recursive: true });
    await fs.writeFile(path.join(ext, 'qwrite-template.yml'), 'name: jqas\nmemory:\n  genre: journal-article\n  venue: jqas\n');
    const qw = await createQwriteApp(r.docPath, { watch: false, webDist: path.join(r.dir, 'no-dist'), home: path.join(r.dir, 'home') });
    apps.push(qw);
    const base = `http://127.0.0.1:${await qw.listen(0)}`;
    const tool = async (name: string, args: unknown) => {
      const res = await fetch(`${base}/mcp?author=Claude`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      const j = (await res.json()) as any;
      return j.result.content.map((c: any) => c.text).join('\n');
    };
    const api = async (url: string, body?: unknown) =>
      (await fetch(base + url, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;

    const out = JSON.parse(await tool('propose_memory_update', { scope: 'template', name: 'abstract-length', kind: 'structure', text: 'Abstracts under 150 words.', rationale: 'JQAS guide' }));
    expect(out.proposed).toMatch(/^template:jqas\/abstract-length-/);
    let m = await api('/api/memory');
    expect(m.docTags).toMatchObject({ genre: ['journal-article'], venue: ['jqas'] });
    expect(m.proposals[0]).toMatchObject({ proposedBy: 'Claude', rationale: 'JQAS guide' });
    expect(await tool('get_document', {})).toContain('1 proposed update(s) await the author');

    await api('/api/memory/accept', { id: out.proposed });
    const got = JSON.parse(await tool('get_memory', {}));
    expect(got.memories).toEqual([expect.objectContaining({ scope: 'template', template: 'jqas', name: 'abstract-length', text: 'Abstracts under 150 words.' })]);
    expect(await tool('get_document', {})).toContain('Writing memory: 1 memory applies');

    expect(JSON.parse(await tool('record_writing_samples', { samples: [{ id: 'afl-2024', authorship: 'sole' }] }))).toEqual({ samples: 1 });
    expect(JSON.parse(await tool('get_memory', { samples: true })).samples).toEqual([{ id: 'afl-2024', authorship: 'sole' }]);
    m = await api('/api/memory');
    expect(m.proposals).toEqual([]);
  });
});
