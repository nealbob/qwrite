/** File > Move to its own folder, File > Apply template, and pictures, through the app's routes. */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { git, makeRepo, rmDir, tmpDir } from './helpers.js';

const apps: QwriteApp[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function start(doc: string) {
  const home = await tmpDir('qwrite-home-');
  const r = await makeRepo({ doc });
  dirs.push(home, r.dir);
  const outside = await tmpDir('qwrite-pics-');
  dirs.push(outside);
  await fs.writeFile(path.join(r.dir, 'other.qmd'), 'Another document.\n');
  const qw = await createQwriteApp(r.docPath, { watch: false, webDist: path.join(r.dir, 'no-dist'), home });
  apps.push(qw);
  const port = await qw.listen(0);
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = (await res.json()) as any;
    return { status: res.status, json };
  };
  return { ...r, outside, qw, call };
}

const read = (...p: string[]) => fs.readFile(path.join(...p), 'utf8');

describe('move to its own folder', () => {
  it('takes the pictures, and the history with what is pending', async () => {
    const t = await start('---\ntitle: T\nbibliography: refs.bib\n---\n\nFirst paragraph.\n\n![Map](../PICS/map.png)\n');
    const rel = path.relative(t.dir, path.join(t.outside, 'map.png')).replace(/\\/g, '/');
    await fs.writeFile(path.join(t.outside, 'map.png'), 'PNG');
    await fs.writeFile(t.docPath, (await read(t.docPath)).replace('../PICS/map.png', rel));
    await t.qw.ctx.doc.checkExternal();
    await t.qw.ctx.doc.git.writeBaseline(await t.qw.ctx.doc.currentText(), await t.qw.ctx.doc.git.tipSha());
    // An AI edit, left pending.
    await fs.writeFile(t.docPath, (await read(t.docPath)).replace('First paragraph.', 'First new paragraph.'));
    await t.call('PATCH', '/api/settings', { outsideEditAuthor: 'Claude' });
    await t.qw.ctx.doc.checkExternal();
    const before = (await t.call('GET', '/api/changes')).json;
    expect(before.changes.length).toBeGreaterThan(0);

    const r = await t.call('POST', '/api/fs/own-folder', {});
    expect(r.json).toMatchObject({ path: path.join(t.dir, 'paper', 'paper.qmd') });
    expect(fsSync.existsSync(t.docPath)).toBe(false);
    const text = await read(t.dir, 'paper', 'paper.qmd');
    expect(text).toContain('![Map](assets/map.png)');
    expect(await read(t.dir, 'paper', 'assets', 'map.png')).toBe('PNG');
    expect(fsSync.existsSync(path.join(t.dir, 'paper', 'refs.bib'))).toBe(true);
    // Its neighbours keep theirs.
    expect(fsSync.existsSync(path.join(t.dir, 'refs.bib'))).toBe(true);

    const after = (await t.call('GET', '/api/changes')).json;
    const brief = (x: any) => x.changes.map((c: any) => [c.author, c.authorKind, c.oldText, c.newText]);
    expect(brief(after)).toEqual(brief(before));
    const top = path.join(t.dir, 'paper');
    expect(fsSync.existsSync(path.join(top, '.git'))).toBe(true);
    const ref = git(top, 'for-each-ref', '--format=%(refname)', 'refs/qwrite/work').trim();
    expect(Number(git(top, 'rev-list', '--count', ref))).toBe(3);
  });
});

describe('apply template', () => {
  it('styles only, then with its front; the YAML stays and the old text is kept', async () => {
    const t = await start('---\ntitle: My title\nauthor: Ann\n---\n\n# Intro\n\nMy text.\n');
    await t.call('POST', '/api/fs/own-folder', {});
    const dir = path.join(t.dir, 'paper');
    const styles = await t.call('POST', '/api/template/apply', { name: 'article', mode: 'styles' });
    expect(styles.json).toMatchObject({ backup: null });
    expect(await read(dir, 'paper.qmd')).toMatch(/qwrite-docx/);
    const text0 = await read(dir, 'paper.qmd');

    const r = await t.call('POST', '/api/template/apply', { name: 'report', mode: 'front' });
    expect(r.status).toBe(200);
    const text = await read(dir, 'paper.qmd');
    const meta = YAML.parse(text.split('---')[1]);
    expect(meta).toMatchObject({ title: 'My title', author: 'Ann' });
    expect(text).toMatch(/\.cover\b/);
    expect(text).toContain('# Intro\n\nMy text.');
    expect(text.match(/My text\./g)).toHaveLength(1);
    expect(await read(dir, 'paper (before template).qmd')).toBe(text0);

    // The saved text is not another document using the styles.
    expect((await t.call('GET', '/api/template')).json.used[0].sharedWith).toEqual([]);
    expect((await t.call('POST', '/api/fs/own-folder', {})).status).toBe(400);

    // Again: the cover is replaced, not doubled.
    await t.call('POST', '/api/template/apply', { name: 'report', mode: 'front' });
    expect((await read(dir, 'paper.qmd')).match(/^:{3,} *\{[^}]*\.cover\b(?!-)/gm)).toHaveLength(1);

    await t.call('POST', '/api/template/apply', { name: 'report', mode: 'all' });
    const all = await read(dir, 'paper.qmd');
    expect(all).not.toContain('My text.');
    expect(YAML.parse(all.split('---')[1]).title).toBe('My title');
  });

  it('Reset to template gives back the styles it came with', async () => {
    const t = await start('---\ntitle: T\n---\n\nText.\n');
    await t.call('POST', '/api/fs/own-folder', {});
    await t.call('POST', '/api/template/apply', { name: 'report', mode: 'styles' });
    const based = async () => (await t.call('GET', '/api/template')).json.used[0];
    const u = await based();
    expect(u.basedOn).toMatchObject({ modified: false });
    const f = (await t.call('GET', '/api/template/spec?name=qwrite')).json;
    await t.call('PUT', '/api/template/spec', { name: 'qwrite', dir: u.dir, spec: { ...f.raw, sizes: { ...f.raw.sizes, title: 50 } } });
    expect(await based()).toMatchObject({ basedOn: { modified: true }, spec: { sizes: { title: 50 } } });
    expect((await t.call('PUT', '/api/template/spec', { name: 'qwrite', dir: t.dir, spec: f.raw })).status).toBe(409);
    await t.call('POST', '/api/template/reset', { name: 'qwrite' });
    expect((await based()).spec.sizes.title).toBe(u.spec.sizes.title);
    expect((await based()).basedOn.modified).toBe(false);
  });
});

describe('pictures', () => {
  it('are copied in; one in the folder is used where it is; pasted data becomes a file', async () => {
    const t = await start('Text.\n');
    const a = path.join(t.outside, 'a.png');
    await fs.writeFile(a, '1');
    await fs.writeFile(path.join(t.dir, 'here.png'), 'x');
    const add = async (b: unknown) => (await t.call('POST', '/api/picture', b)).json;
    expect(await add({ path: 'here.png' })).toEqual({ src: 'here.png' });
    expect(await add({ path: a })).toEqual({ src: 'assets/a.png' });
    expect(await add({ name: '../image.png', data: Buffer.from('p').toString('base64') })).toEqual({ src: 'assets/image.png' });
    expect(await add({ name: 'image.png', data: Buffer.from('q').toString('base64') })).toEqual({ src: 'assets/image-2.png' });
    expect((await t.call('POST', '/api/picture', { path: path.join(t.outside, 'no.png') })).status).toBe(404);
    expect((await t.call('POST', '/api/picture', { name: 'x.exe', data: 'AA==' })).status).toBe(400);
  });

  it('a linked copy follows its original, unless it was edited by hand', async () => {
    const t = await start('Text.\n');
    const a = path.join(t.outside, 'a.png');
    const copy = path.join(t.dir, 'assets', 'a.png');
    await fs.writeFile(a, '1');
    await t.call('POST', '/api/picture', { path: a, keep: true });
    const conflicts = async () => (await t.call('GET', '/api/picture/conflicts')).json.conflicts;
    await fs.writeFile(a, '2');
    expect(await conflicts()).toEqual([]);
    expect(await read(copy)).toBe('2');
    // Outside the repository: nothing about it is committed.
    expect(fsSync.existsSync(path.join(t.dir, '.qwrite', 'links.json'))).toBe(false);

    await fs.writeFile(copy, 'mine');
    await fs.writeFile(a, '3');
    expect(await conflicts()).toEqual([{ path: 'assets/a.png', original: a }]);
    await t.call('POST', '/api/picture/resolve', { path: 'assets/a.png', use: 'copy' });
    expect(await conflicts()).toEqual([]);
    expect(await read(copy)).toBe('mine');
    await fs.writeFile(a, '4');
    await t.call('POST', '/api/picture/resolve', { path: 'assets/a.png', use: 'original' });
    expect(await read(copy)).toBe('4');
    await fs.rm(a);
    expect(await conflicts()).toEqual([]);
    expect(await read(copy)).toBe('4');
  });
});
