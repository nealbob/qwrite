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
    // A folder with several documents and none named after it: choose one.
    const several = await call('POST', '/api/fs/open', { path: dir });
    expect(several.status).toBe(409);
    expect(several.json.error).toMatch(/several documents/);
    expect((await call('POST', '/api/fs/open', { path: other })).status).toBe(200);
    expect((await call('GET', '/api/doc')).json.name).toBe('other.qmd');

    const fresh = path.join(dir, 'fresh');
    let r = await call('POST', '/api/fs/new', { path: fresh, title: 'Fresh doc' });
    expect(r.status).toBe(200);
    // A folder of its own, with its own styles.
    const file = path.join(fresh, 'fresh.qmd');
    expect(r.json.path).toBe(file);
    expect(await fs.readFile(file, 'utf8')).toBe('---\ntitle: "Fresh doc"\nformat:\n  qwrite-docx: default\n  qwrite-typst: default\n  qwrite-html: default\n---\n\n');
    expect(fsSync.existsSync(path.join(fresh, '_extensions', 'qwrite', 'original.yml'))).toBe(true);
    expect((await call('GET', '/api/template')).json.used[0]).toMatchObject({ name: 'qwrite', basedOn: { name: 'article', title: 'Blank document', modified: false }, sharedWith: [] });
    // Another document in that folder: only the file, sharing the styles.
    r = await call('POST', '/api/fs/new', { path: path.join(fresh, 'appendix.qmd') });
    expect(r.json.path).toBe(path.join(fresh, 'appendix.qmd'));
    expect(await fs.readFile(r.json.path, 'utf8')).toContain('qwrite-docx: default');
    r = await call('POST', '/api/fs/open', { path: file });
    expect((await call('GET', '/api/doc')).json.meta.title).toBe('Fresh doc');
    // never overwrites
    r = await call('POST', '/api/fs/new', { path: docPath });
    expect(r.status).toBe(409);
    expect(await fs.readFile(docPath, 'utf8')).toBe(SAMPLE);
    expect((await call('POST', '/api/fs/new', { path: path.join(dir, 'a.txt') })).status).toBe(400);
    expect((await call('POST', '/api/fs/new', { path: path.join(dir, 'nodir', 'a.qmd') })).status).toBe(400);
  });

  it('a chosen folder is the document: the file takes its name, and a folder in use is refused', async () => {
    const { call, dir } = await start();
    const chosen = path.join(dir, 'Chosen');
    await fs.mkdir(chosen);
    const r = await call('POST', '/api/fs/new', { path: chosen, folder: true });
    expect(r.json.path).toBe(path.join(chosen, 'Chosen.qmd'));
    const copy = path.join(dir, 'Chosen copy');
    expect((await call('POST', '/api/fs/save-as', { path: copy, folder: true })).json.path).toBe(path.join(copy, 'Chosen copy.qmd'));
    expect((await call('POST', '/api/fs/new', { path: dir, folder: true })).status).toBe(409);
  });

  it('opens a document by its folder', async () => {
    const { call, dir } = await start();
    const report = path.join(dir, 'Report');
    expect((await call('POST', '/api/fs/new', { path: report })).status).toBe(200);
    await fs.writeFile(path.join(report, 'notes.qmd'), 'Notes\n');
    await call('POST', '/api/fs/close');
    // The file named after the folder, though another is there.
    let r = await call('POST', '/api/fs/open', { path: report });
    expect(r.status).toBe(200);
    expect(r.json.path).toBe(path.join(report, 'Report.qmd'));
    // The only .qmd in a folder (a README beside it does not count).
    const lone = path.join(dir, 'Lone');
    await fs.mkdir(lone);
    await fs.writeFile(path.join(lone, 'draft.qmd'), 'Draft\n');
    await fs.writeFile(path.join(lone, 'README.md'), 'Read me\n');
    expect((await call('POST', '/api/fs/open', { path: lone })).json.path).toBe(path.join(lone, 'draft.qmd'));
    // None: a clear error.
    const empty = path.join(dir, 'Empty');
    await fs.mkdir(empty);
    r = await call('POST', '/api/fs/open', { path: empty });
    expect(r.status).toBe(404);
    expect(r.json.error).toMatch(/no \.qmd file/);
    // Recent documents are listed by their own folder, with the folder that is in; one without, by its file.
    const recent = (await call('GET', '/api/fs/recent')).json.recent;
    expect(recent[0]).toMatchObject({ path: path.join(lone, 'draft.qmd'), label: 'draft.qmd', where: lone });
    expect(recent.find((x: any) => x.path === path.join(report, 'Report.qmd'))).toMatchObject({ label: 'Report', where: dir });
  });

  it('save-as copies the document with its files into a folder of its own, switches, and never overwrites', async () => {
    const { call, dir, docPath } = await start();
    let r = await call('POST', '/api/fs/save-as', { path: path.join(dir, 'copy.qmd') });
    expect(r.status).toBe(200);
    const copy = path.join(dir, 'copy', 'copy.qmd');
    expect(r.json.path).toBe(copy);
    expect(await fs.readFile(copy, 'utf8')).toBe(SAMPLE);
    expect(fsSync.existsSync(path.join(dir, 'copy', 'refs.bib'))).toBe(true);
    expect((await call('GET', '/api/doc')).json.path).toBe(copy);
    expect((await call('POST', '/api/fs/save-as', { path: docPath })).status).toBe(409);
    expect(await fs.readFile(docPath, 'utf8')).toBe(SAMPLE);
  });

  it('a copy of a document folder has its styles, pictures and settings but not its history', async () => {
    const { call, dir } = await start(false);
    const first = (await call('POST', '/api/fs/new', { path: path.join(dir, 'annual'), template: 'report' })).json.path;
    await call('PATCH', '/api/settings', { historyMode: 'side' });
    const r = await call('POST', '/api/fs/save-as', { path: path.join(dir, 'annual 2027') });
    expect(r.json.path).toBe(path.join(dir, 'annual 2027', 'annual 2027.qmd'));
    const at = (...p: string[]) => fsSync.existsSync(path.join(dir, 'annual 2027', ...p));
    expect(at('assets', 'cover.png') && at('_extensions', 'qwrite', 'qwrite-template.yml')).toBe(true);
    expect(at('annual.qmd')).toBe(false);
    expect(await fs.readFile(r.json.path, 'utf8')).toBe(await fs.readFile(first, 'utf8'));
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
    const made = path.join(dir, 'cv', 'cv.qmd');
    expect(r.result.content[0].text).toContain(made);
    expect(await fs.readFile(made, 'utf8')).toBe(CV);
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

  it('New from template credits the starter text to "Template", so nobody is asked who wrote it', async () => {
    const { call, dir } = await start(false);
    const file = path.join(dir, 'annual.qmd');
    const r = await call('POST', '/api/fs/new', { path: file, template: 'report' });
    expect(r.status).toBe(200);
    const origin = (await call('GET', '/api/origin')).json;
    expect(origin).toMatchObject({ author: 'Template', authorKind: 'human' });
    const stats = (await call('GET', '/api/stats')).json;
    // Neither the user nor an AI, in a neutral colour of its own.
    expect(stats.authors).toEqual([expect.objectContaining({ name: 'Template', kind: 'human', self: false, color: 'template' })]);
    // The authorship view says so too.
    const ch = (await call('GET', '/api/changes')).json;
    expect(ch.changes).toEqual([]);
    expect(ch.authorship.some((a: any) => a.author === 'Template' && a.self === false)).toBe(true);
    expect(ch.authors).toContainEqual(expect.objectContaining({ name: 'Template', self: false, color: 'template' }));
    // The start screen's gallery knows it: title, template, its picture.
    const cards = (await call('GET', '/api/fs/recent-cards')).json.cards;
    expect(cards.find((x: any) => x.path === r.json.path)).toMatchObject({ title: 'The State of the Fields', author: 'Example Institute', template: 'report', templateTitle: 'Report', thumb: 'template', thumbPending: false, place: expect.stringMatching(/annual$/) });
  });

  it('a blank new document: the title it was given is the user’s, nothing is "Pre-existing"', async () => {
    const { call, dir } = await start(false);
    const r = await call('POST', '/api/fs/new', { path: path.join(dir, 'notes.qmd'), title: 'Field notes' });
    expect(r.status).toBe(200);
    const ch = (await call('GET', '/api/changes')).json;
    expect(ch.authorship.every((a: any) => a.self !== false)).toBe(true);
    expect(ch.authors.map((a: any) => a.name)).not.toContain('Pre-existing');
  });

  it('create_document can start from a template: the starter, the template installed, its pictures copied', async () => {
    const { mcp, dir } = await start(false);
    const file = path.join(dir, 'annual.qmd');
    const r = await mcp('tools/call', { name: 'create_document', arguments: { path: file, template: 'report', rationale: 'A report from the template', author: 'Claude' } });
    expect(r.result.isError, r.result.content?.[0]?.text).toBeFalsy();
    expect(r.result.content[0].text).toContain('from template "report"');
    const text = await fs.readFile(path.join(dir, 'annual', 'annual.qmd'), 'utf8');
    expect(text).toContain('qwrite-docx: default');
    expect(text).toContain('::: {.cover}');
    expect(fsSync.existsSync(path.join(dir, 'annual', 'assets', 'cover.png'))).toBe(true);
    expect(fsSync.existsSync(path.join(dir, 'annual', '_extensions', 'qwrite', 'qwrite-template.yml'))).toBe(true);
    // Neither text nor template: refused.
    const none = await mcp('tools/call', { name: 'create_document', arguments: { path: path.join(dir, 'x.qmd'), rationale: 'nothing' } });
    expect(none.result.isError).toBe(true);
  });

  it('a file written to disk first: its text is "Pre-existing" in the statistics and the authorship view', async () => {
    const { call, dir } = await start(false);
    const file = path.join(dir, 'cv.qmd');
    await fs.writeFile(file, CV, 'utf8');
    await call('POST', '/api/fs/open', { path: file });
    const origin = (await call('GET', '/api/origin')).json;
    expect(origin.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(origin.words).toBeGreaterThan(15);
    expect(origin.author).toBeNull();
    const stats = (await call('GET', '/api/stats')).json;
    expect(stats.authors.map((a: any) => [a.name, !!a.unknown, a.color])).toEqual([['Pre-existing', true, 'prehistory']]);
    let ch = (await call('GET', '/api/changes')).json;
    expect(ch.authors).toContainEqual(expect.objectContaining({ name: 'Pre-existing', self: false, color: 'prehistory' }));
    const pre = (a: any) => a.author === 'Pre-existing' && a.self === false;
    expect(ch.authorship.filter(pre).map((a: any) => CV.slice(a.start, a.end)).join('')).toContain('Led the data science team');
    // The user edits it: the new words are theirs, the rest stays Pre-existing.
    const doc = (await call('GET', '/api/doc')).json;
    const text = doc.text.replace('five years', 'six years');
    expect((await call('PUT', '/api/doc/text', { baseVersion: doc.version, text })).status).toBe(200);
    ch = (await call('GET', '/api/changes')).json;
    const at = (w: string) => ch.authorship.find((a: any) => a.start <= text.indexOf(w) && text.indexOf(w) < a.end);
    expect(at('six')).toMatchObject({ self: true });
    expect(at('forecasting')).toMatchObject({ author: 'Pre-existing', self: false });
    // An older answer to "who wrote it?" still counts.
    const r = await call('POST', '/api/attribute', { shas: [origin.sha], author: 'Claude', authorKind: 'ai' });
    expect(r.status).toBe(200);
    expect((await call('GET', '/api/stats')).json.authors.map((a: any) => a.name)).toContain('Claude');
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
