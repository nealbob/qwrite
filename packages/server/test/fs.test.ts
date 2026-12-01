import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { makeRepo, rmDir, tmpDir, SAMPLE } from './helpers.js';

const apps: QwriteApp[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function start(withDoc = true) {
  const home = await tmpDir('qwrite-home-');
  dirs.push(home);
  const r = await makeRepo();
  dirs.push(r.dir);
  const qw = await createQwriteApp(withDoc ? r.docPath : null, { watch: false, webDist: path.join(r.dir, 'no-dist'), home });
  apps.push(qw);
  const port = await qw.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, json };
  };
  const mcp = async (method: string, params: unknown = {}) => {
    const res = await fetch(base + '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return (await res.json()) as any;
  };
  return { ...r, home, qw, base, port, call, mcp };
}

describe('file dialog API', () => {
  it('lists folders and .qmd/.md files only, with parent and places', async () => {
    const { call, dir, docPath } = await start();
    await fs.mkdir(path.join(dir, 'sub'));
    await fs.mkdir(path.join(dir, '.hidden'));
    await fs.writeFile(path.join(dir, 'notes.md'), '# n');
    await fs.writeFile(path.join(dir, 'data.csv'), 'a,b');
    const r = await call('GET', `/api/fs/list?dir=${encodeURIComponent(dir)}`);
    expect(r.status).toBe(200);
    expect(r.json.dir).toBe(dir);
    expect(r.json.parent).toBe(path.dirname(dir));
    expect(r.json.entries.map((e: any) => `${e.kind}:${e.name}`)).toEqual(['dir:sub', 'file:notes.md', 'file:paper.qmd']);
    expect(r.json.places[0]).toEqual({ name: 'Current document folder', path: path.dirname(docPath) });
    expect((await call('GET', '/api/fs/list?dir=relative/path')).status).toBe(400);
    expect((await call('GET', `/api/fs/list?dir=${encodeURIComponent(docPath)}`)).status).toBe(400);
    expect((await call('GET', `/api/fs/list?dir=${encodeURIComponent(path.join(dir, 'nope'))}`)).status).toBe(404);
    const roots = await call('GET', '/api/fs/list');
    expect(roots.json.dir).toBe('');
    expect(roots.json.entries.length).toBeGreaterThan(0);
    expect(roots.json.entries.every((e: any) => e.kind === 'dir')).toBe(true);
  });

  it('opens, creates and refuses', async () => {
    const { call, dir, docPath } = await start();
    const other = path.join(dir, 'other.qmd');
    await fs.writeFile(other, '---\ntitle: Other\n---\n\nOther text.\n');
    expect((await call('POST', '/api/fs/open', { path: path.join(dir, 'x.txt') })).status).toBe(400);
    expect((await call('POST', '/api/fs/open', { path: path.join(dir, 'missing.qmd') })).status).toBe(404);
    expect((await call('POST', '/api/fs/open', { path: 'other.qmd' })).status).toBe(400);
    expect((await call('POST', '/api/fs/open', { path: dir })).status).toBe(400);
    expect((await call('POST', '/api/fs/open', { path: other })).status).toBe(200);
    expect((await call('GET', '/api/doc')).json.name).toBe('other.qmd');

    const fresh = path.join(dir, 'fresh');
    let r = await call('POST', '/api/fs/new', { path: fresh, title: 'Fresh doc' });
    expect(r.status).toBe(200);
    expect(r.json.path).toBe(fresh + '.qmd');
    expect(await fs.readFile(fresh + '.qmd', 'utf8')).toBe('---\ntitle: "Fresh doc"\n---\n\n');
    expect((await call('GET', '/api/doc')).json.meta.title).toBe('Fresh doc');
    // never overwrites
    r = await call('POST', '/api/fs/new', { path: docPath });
    expect(r.status).toBe(409);
    expect(await fs.readFile(docPath, 'utf8')).toBe(SAMPLE);
    expect((await call('POST', '/api/fs/new', { path: path.join(dir, 'a.txt') })).status).toBe(400);
    expect((await call('POST', '/api/fs/new', { path: path.join(dir, 'nodir', 'a.qmd') })).status).toBe(400);
  });

  it('save-as copies, switches, and refuses to overwrite unless asked', async () => {
    const { call, dir, docPath } = await start();
    const copy = path.join(dir, 'copy.qmd');
    let r = await call('POST', '/api/fs/save-as', { path: copy });
    expect(r.status).toBe(200);
    expect(await fs.readFile(copy, 'utf8')).toBe(SAMPLE);
    expect((await call('GET', '/api/doc')).json.path).toBe(copy);
    // original untouched; now copy.qmd is current: copying onto paper.qmd needs overwrite
    r = await call('POST', '/api/fs/save-as', { path: docPath });
    expect(r.status).toBe(409);
    r = await call('POST', '/api/fs/save-as', { path: docPath, overwrite: true });
    expect(r.status).toBe(200);
    expect((await call('POST', '/api/fs/save-as', { path: docPath, overwrite: true })).status).toBe(400);
  });

  it('keeps a recent list per user', async () => {
    const { call, dir, home, docPath } = await start();
    const other = path.join(dir, 'other.qmd');
    await fs.writeFile(other, 'Hi\n');
    await call('POST', '/api/fs/open', { path: other });
    const r = await call('GET', '/api/fs/recent');
    expect(r.json.current).toBe(other);
    expect(r.json.recent.map((x: any) => x.path)).toEqual([other, docPath]);
    const file = JSON.parse(await fs.readFile(path.join(home, '.qwrite', 'recent.json'), 'utf8'));
    expect(file[0].path).toBe(other);
    await fs.rm(other);
    expect((await call('GET', '/api/fs/recent')).json.recent.map((x: any) => x.path)).toEqual([docPath]);
  });

  it('serves the new document (changes, comments) after a switch and broadcasts doc-switched', async () => {
    const { call, dir, qw, port } = await start();
    const other = path.join(dir, 'other.qmd');
    await fs.writeFile(other, 'Alpha beta {==gamma==}{>>[@neal] check this<<} delta.\n');
    const events: any[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise((res) => ws.once('open', res));
    ws.on('message', (m) => events.push(JSON.parse(String(m))));
    await call('POST', '/api/fs/open', { path: other });
    await new Promise((r) => setTimeout(r, 100));
    ws.close();
    expect(events).toContainEqual({ type: 'doc-switched', path: other });
    const doc = (await call('GET', '/api/doc')).json;
    expect(doc.path).toBe(other);
    expect(Object.values<any>(doc.threads)[0].anchor).toBe('gamma');
    expect((await call('GET', '/api/changes')).json.changes).toEqual([]);
    // edit the new document externally: its own git/review service sees it
    await fs.writeFile(other, 'Alpha beta {==gamma==}{>>[@neal] check this<<} omega.\n');
    await qw.ctx.doc.checkExternal();
    const ch = (await call('GET', '/api/changes')).json;
    expect(ch.changes.length).toBeGreaterThan(0);
    expect(ch.baseText).toContain('delta');
    expect((await call('GET', '/api/bib')).status).toBe(200);
  });

  it('starts with no document, errors clearly, then opens one', async () => {
    const { call, mcp, docPath } = await start(false);
    const r = await call('GET', '/api/doc');
    expect(r.status).toBe(409);
    expect(r.json.error).toMatch(/No document is open/);
    expect((await call('GET', '/api/changes')).status).toBe(409);
    expect((await call('GET', '/api/fs/recent')).json.current).toBeNull();
    const tool = await mcp('tools/call', { name: 'get_document', arguments: {} });
    expect(tool.result.isError).toBe(true);
    expect(tool.result.content[0].text).toMatch(/No document is open/);
    expect((await mcp('tools/list')).result.tools.length).toBeGreaterThan(5);
    expect((await call('POST', '/api/fs/open', { path: docPath })).status).toBe(200);
    expect((await call('GET', '/api/doc')).status).toBe(200);
    expect((await call('POST', '/api/fs/close')).status).toBe(200);
    expect((await call('GET', '/api/doc')).status).toBe(409);
    expect((await call('POST', '/api/fs/save-as', { path: docPath })).status).toBe(409);
  });
});

describe('new documents and text that predates the history', () => {
  const CV = '---\ntitle: "Curriculum vitae"\n---\n\n# Experience\n\nLed the data science team for five years, building forecasting models used across the agency and mentoring junior analysts.\n';

  it('create_document starts an empty history and credits the draft to the AI', async () => {
    const { call, mcp, dir } = await start(false);
    const file = path.join(dir, 'cv.qmd');
    const r = await mcp('tools/call', { name: 'create_document', arguments: { path: file, text: CV, rationale: 'First draft of the CV', author: 'Claude' } });
    expect(r.result.isError).toBeFalsy();
    expect(await fs.readFile(file, 'utf8')).toBe(CV);
    const origin = await call('GET', '/api/origin');
    expect(origin.json.words).toBe(0); // nothing predates the history
    const stats = await call('GET', '/api/stats');
    const claude = stats.json.authors.find((a: any) => a.name === 'Claude');
    expect(claude.kind).toBe('ai');
    expect(claude.finalWords).toBeGreaterThan(15);
    expect(stats.json.authors.some((a: any) => a.unknown)).toBe(false);
    // the draft is a tracked change for the human to review
    expect((await call('GET', '/api/changes')).json.changes.length).toBeGreaterThan(0);
    // refuses an existing file
    const again = await mcp('tools/call', { name: 'create_document', arguments: { path: file, text: CV, rationale: 'again' } });
    expect(again.result.isError).toBe(true);
    expect(again.result.content[0].text).toMatch(/already exists/);
  });

  it('New from template credits the starter text to the template, so nobody is asked who wrote it', async () => {
    const { call, dir } = await start(false);
    const file = path.join(dir, 'annual.qmd');
    const r = await call('POST', '/api/fs/new', { path: file, template: 'report' });
    expect(r.status).toBe(200);
    const origin = (await call('GET', '/api/origin')).json;
    expect(origin).toMatchObject({ author: 'Template: Report', authorKind: 'human' });
    const stats = (await call('GET', '/api/stats')).json;
    // Neither the user nor an AI.
    expect(stats.authors).toEqual([expect.objectContaining({ name: 'Template: Report', kind: 'human', self: false })]);
    // The start screen's gallery knows it: title, template, its picture.
    const cards = (await call('GET', '/api/fs/recent-cards')).json.cards;
    expect(cards.find((x: any) => x.path === file)).toMatchObject({ title: 'The State of the Fields', author: 'Example Institute', template: 'report', templateTitle: 'Report', thumb: true });
  });

  it('create_document can start from a template: the starter, the template installed, its pictures copied', async () => {
    const { mcp, dir } = await start(false);
    const file = path.join(dir, 'annual.qmd');
    const r = await mcp('tools/call', { name: 'create_document', arguments: { path: file, template: 'report', rationale: 'A report from the template', author: 'Claude' } });
    expect(r.result.isError, r.result.content?.[0]?.text).toBeFalsy();
    expect(r.result.content[0].text).toContain('from template "report"');
    const text = await fs.readFile(file, 'utf8');
    expect(text).toContain('report-docx: default');
    expect(text).toContain('::: {.cover}');
    expect(fsSync.existsSync(path.join(dir, 'assets', 'cover.png'))).toBe(true);
    expect(fsSync.existsSync(path.join(dir, '_extensions', 'report', 'qwrite-template.yml'))).toBe(true);
    // Neither text nor template: refused.
    const none = await mcp('tools/call', { name: 'create_document', arguments: { path: path.join(dir, 'x.qmd'), rationale: 'nothing' } });
    expect(none.result.isError).toBe(true);
  });

  it('a file written to disk first: its text is "Before QWrite" until someone says who wrote it', async () => {
    const { call, dir } = await start(false);
    const file = path.join(dir, 'cv.qmd');
    await fs.writeFile(file, CV, 'utf8');
    await call('POST', '/api/fs/open', { path: file });
    const origin = (await call('GET', '/api/origin')).json;
    expect(origin.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(origin.words).toBeGreaterThan(15);
    expect(origin.author).toBeNull();
    let stats = (await call('GET', '/api/stats')).json;
    expect(stats.authors.map((a: any) => [a.name, !!a.unknown])).toEqual([['Before QWrite', true]]);
    const r = await call('POST', '/api/attribute', { shas: [origin.sha], author: 'Claude', authorKind: 'ai' });
    expect(r.status).toBe(200);
    expect(r.json.changes).toEqual([]); // nothing becomes pending
    expect((await call('GET', '/api/origin')).json.author).toBe('Claude');
    stats = (await call('GET', '/api/stats')).json;
    expect(stats.authors.map((a: any) => [a.name, a.kind])).toEqual([['Claude', 'ai']]);
  });
});

describe('saving the statistics report', () => {
  it('writes .html next to the document, refuses to overwrite unless asked, lists .html files', async () => {
    const { call, dir } = await start();
    const file = path.join(dir, 'paper-statistics-2026-11-26.html');
    const html = '<!DOCTYPE html><html><body>report</body></html>';
    expect((await call('POST', '/api/stats/save', { path: file, html })).json.path).toBe(file);
    expect(await fs.readFile(file, 'utf8')).toBe(html);
    expect((await call('POST', '/api/stats/save', { path: file, html })).status).toBe(409);
    expect((await call('POST', '/api/stats/save', { path: file, html: html + ' ', overwrite: true })).status).toBe(200);
    expect((await call('POST', '/api/stats/save', { path: file, html: 'not html', overwrite: true })).status).toBe(400);
    const list = await call('GET', `/api/fs/list?dir=${encodeURIComponent(dir)}&filter=html`);
    expect(list.json.entries.map((e: any) => e.name)).toContain('paper-statistics-2026-11-26.html');
  });
});
