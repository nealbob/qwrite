/**
 * Side history (the default): versions are recorded on refs/qwrite/work/<doc>/<branch>, never on
 * the checked-out branch; "Commit to branch"; branch switches; migration from direct mode;
 * companion files; collaborator classification. Real git.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hashText } from '@qwrite/core';
import { DocService } from '../src/doc.js';
import { ReviewService } from '../src/review.js';
import { RepoService } from '../src/repo.js';
import { git, makeRepo, rmDir, setMode, tipRef } from './helpers.js';

const DOC = `---
title: "draft"
---

Alpha one.

Beta two.

Gamma three.
`;

const open: Array<{ close(): Promise<void> }> = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

/** A "code repo": the document plus other files, one staged, one modified, committed once. */
async function codeRepo(opts: { mode?: 'side' | 'direct'; commitDoc?: boolean } = {}) {
  const r = await makeRepo({ doc: DOC, bib: null });
  dirs.push(r.dir);
  await fs.writeFile(path.join(r.dir, 'main.py'), 'print(1)\n');
  await fs.writeFile(path.join(r.dir, 'util.py'), 'x = 1\n');
  git(r.dir, 'add', 'main.py', 'util.py', ...(opts.commitDoc === false ? [] : ['paper.qmd']));
  git(r.dir, 'commit', '-q', '-m', 'initial');
  await fs.writeFile(path.join(r.dir, 'main.py'), 'print(2)\n');
  git(r.dir, 'add', 'main.py'); // staged
  await fs.writeFile(path.join(r.dir, 'util.py'), 'x = 2\n'); // modified, not staged
  if (opts.mode) await setMode(r.dir, opts.mode);
  return r;
}

async function openDoc(docPath: string) {
  const svc = await DocService.open(docPath, { watch: false });
  const review = new ReviewService(svc);
  const repo = new RepoService(svc, review, { background: false });
  open.push({ close: async () => (await repo.close(), await svc.close()) });
  const text = () => svc.currentText();
  const save = async (fn: (t: string) => string) => svc.saveText({ baseVersion: hashText(await text()), text: fn(await text()) });
  const ai = async (fn: (t: string) => string, message = 'Sharper') => svc.writeAs(fn(await text()), { actor: svc.aiActor('Claude'), message, source: 'mcp' });
  const pending = async () => (await review.changes()).changes.map((c) => [c.author, c.authorKind, c.self, c.inserted.trim()]);
  return { svc, review, repo, text, save, ai, pending };
}

const status = (dir: string) => git(dir, 'status', '--porcelain=v1').split('\n').filter(Boolean).sort();

describe('side history', () => {
  it('saves and AI edits never move HEAD, never touch the index; the document is an ordinary modification', async () => {
    const { dir, docPath } = await codeRepo();
    const head = git(dir, 'rev-parse', 'HEAD').trim();
    const index = git(dir, 'ls-files', '-s');
    const before = status(dir);
    const { save, ai, pending, svc } = await openDoc(docPath);
    for (let i = 0; i < 4; i++) await save((t) => t.replace('Beta two.', `Beta two ${i}.`));
    await ai((t) => t.replace('Gamma three.', 'Gamma three, improved.'));
    expect(git(dir, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(git(dir, 'ls-files', '-s')).toBe(index);
    expect(git(dir, 'diff', '--cached', '--name-only').trim()).toBe('main.py');
    expect(status(dir)).toEqual([...before, ' M paper.qmd'].sort());
    // versions are on the work ref, with authors and trailers
    const ref = tipRef(dir);
    expect(ref).toMatch(/^refs\/qwrite\/work\/paper\.qmd\/(master|main)$/);
    expect(git(dir, 'log', '-1', '--format=%an|%s', ref).trim()).toBe('Claude|Sharper');
    expect(git(dir, 'log', '-1', '--format=%B', ref)).toContain('Qwrite-Author-Kind: ai');
    // autosaves squashed on the private ref: start, one human autosave, one AI version
    expect(Number(git(dir, 'rev-list', '--count', ref).trim())).toBe(3);
    // the work ref's trees hold only the document
    expect(git(dir, 'ls-tree', '-r', '--name-only', ref).trim()).toBe('paper.qmd');
    expect(await pending()).toEqual([['Claude', 'ai', false, ', improved']]);
    void svc;
  });

  it('Commit to branch: one commit with only the document (+ companion files), hooks run, pending changes stay', async () => {
    const { dir, docPath } = await codeRepo();
    const { save, ai, pending, repo, review } = await openDoc(docPath);
    await save((t) => t.replace('Alpha one.', 'Alpha one, mine.'));
    await ai((t) => t.replace('Gamma three.', 'Gamma three, improved.'), 'Clearer ending');
    await review.patchSettings({ trackHuman: false }); // writes .qwrite/settings.json
    // a pre-commit hook that leaves a marker
    const hooks = path.join(dir, '.git', 'hooks');
    await fs.writeFile(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho ran > "$(git rev-parse --show-toplevel)/hook-ran.txt"\nexit 0\n');
    await fs.chmod(path.join(hooks, 'pre-commit'), 0o755);
    git(dir, 'config', 'core.hooksPath', hooks.replace(/\\/g, '/'));

    let st = await repo.status();
    expect(st.doc).toBe('uncommitted');
    expect(st.changedFiles).toEqual(['paper.qmd', '.qwrite/settings.json']);
    const draft = await repo.draft();
    expect(draft.message).toContain('Clearer ending (Claude)');
    const head = git(dir, 'rev-parse', 'HEAD').trim();
    const res = await repo.commit('Write the ending');
    expect(git(dir, 'rev-parse', 'HEAD~1').trim()).toBe(head);
    expect(git(dir, 'show', '--name-only', '--format=%an|%s', 'HEAD').trim().split('\n')).toEqual(['Tester|Write the ending', '', '.qwrite/settings.json', 'paper.qmd']);
    expect(git(dir, 'show', 'HEAD:paper.qmd')).toContain('Gamma three, improved.');
    expect((await fs.readFile(path.join(dir, 'hook-ran.txt'), 'utf8')).trim()).toBe('ran');
    // other staged / modified files untouched
    expect(git(dir, 'diff', '--cached', '--name-only').trim()).toBe('main.py');
    expect(git(dir, 'diff', '--name-only').trim()).toBe('util.py');
    expect(res.status.doc).toBe('committed');
    st = await repo.status();
    expect(st.changedFiles).toEqual([]);
    // review state is independent: the AI change is still pending
    expect(await pending()).toEqual([['Claude', 'ai', false, ', improved']]);
    // (computing the changes gave Claude a colour slot: kept locally, so nothing is left to commit)
    expect((await repo.status()).changedFiles).toEqual([]);
    await expect(repo.commit('again')).rejects.toMatchObject({ status: 409 });
  });

  it('a rejecting hook fails the commit cleanly (nothing committed, index untouched)', async () => {
    const { dir, docPath } = await codeRepo();
    const { save, repo } = await openDoc(docPath);
    await save((t) => t.replace('Alpha one.', 'Alpha one, mine.'));
    const hooks = path.join(dir, 'myhooks');
    await fs.mkdir(hooks);
    await fs.writeFile(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho "lint failed: no trailing prose" >&2\nexit 1\n');
    await fs.chmod(path.join(hooks, 'pre-commit'), 0o755);
    git(dir, 'config', 'core.hooksPath', hooks.replace(/\\/g, '/'));
    const head = git(dir, 'rev-parse', 'HEAD').trim();
    const index = git(dir, 'ls-files', '-s');
    const err = await repo.commit('Try').catch((e) => e);
    expect(err.status).toBe(422);
    expect(err.message).toMatch(/hook refused/);
    expect(err.message).toContain('lint failed');
    expect(git(dir, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(git(dir, 'ls-files', '-s')).toBe(index);
    expect((await repo.status()).doc).toBe('uncommitted');
  });

  it('the user committing the document with plain git: committed, nothing new pending, next edits continue', async () => {
    const { dir, docPath } = await codeRepo();
    const { save, ai, pending, repo } = await openDoc(docPath);
    await ai((t) => t.replace('Beta two.', 'Beta two, sharper.'));
    git(dir, 'commit', '-q', '-m', 'by hand', '--', 'paper.qmd');
    expect((await repo.status()).doc).toBe('committed');
    expect(await pending()).toEqual([['Claude', 'ai', false, ', sharper']]);
    await save((t) => t.replace('Alpha one.', 'Alpha one, more.'));
    expect((await repo.status()).doc).toBe('uncommitted');
    // an agent that edits AND commits with git is a collaborator, credited with its own identity
    await fs.writeFile(docPath, (await fs.readFile(docPath, 'utf8')).replace('Gamma three.', 'Gamma three, by Codex.'));
    git(dir, '-c', 'user.name=Codex', '-c', 'user.email=codex@example.com', 'commit', '-q', '-m', 'agent', '--', 'paper.qmd');
    expect(await pending()).toEqual([
      ['Claude', 'ai', false, ', sharper'],
      ['Codex', 'human', false, ', by Codex'],
    ]);
    expect(git(dir, 'log', '-1', '--format=%B', tipRef(dir))).toMatch(/Qwrite-Branch-Commit: [0-9a-f]{40}/);
  });

  it('keeps per-branch history: a new branch starts fresh, switching back restores the pending changes', async () => {
    const { dir, docPath } = await codeRepo();
    const { ai, pending, repo, text } = await openDoc(docPath);
    await ai((t) => t.replace('Beta two.', 'Beta two, sharper.'));
    await repo.commit('doc');
    const main = git(dir, 'symbolic-ref', '--short', 'HEAD').trim();
    git(dir, 'stash', '-q'); // the other files are in the way of checkouts
    git(dir, 'checkout', '-q', '-b', 'feature');
    await fs.writeFile(docPath, (await fs.readFile(docPath, 'utf8')).replace('Alpha one.', 'Alpha one, feature work.'));
    git(dir, 'commit', '-q', '-am', 'feature work');
    // first seen: fresh baseline, nothing pending, no wall of redlines
    expect(await pending()).toEqual([]);
    expect(await text()).toContain('feature work');
    expect(tipRef(dir)).toBe('refs/qwrite/work/paper.qmd/feature');
    git(dir, 'checkout', '-q', main);
    expect(await pending()).toEqual([['Claude', 'ai', false, ', sharper']]);
    expect((await repo.status()).branch).toBe(main);
  });

  it('records an edit made while qwrite was closed when the document is opened again', async () => {
    const { docPath } = await codeRepo();
    let d = await openDoc(docPath);
    await d.ai((t) => t.replace('Beta two.', 'Beta two, sharper.'));
    await open.pop()!.close();
    await fs.writeFile(docPath, (await fs.readFile(docPath, 'utf8')).replace('Alpha one.', 'Alpha one, in vim.'));
    d = await openDoc(docPath);
    expect(await d.pending()).toEqual([
      ['Outside edit', 'ai', false, ', in vim'],
      ['Claude', 'ai', false, ', sharper'],
    ]);
  });
});

describe('migration from direct mode', () => {
  it('moves the pending chain (authors, rationales, overrides) to side history; nothing on the branch afterwards', async () => {
    const { dir, docPath } = await codeRepo({ mode: 'direct' });
    let d = await openDoc(docPath);
    await d.ai((t) => t.replace('Beta two.', 'Beta two, sharper.'), 'Sharpen');
    await d.svc.writeAs((await d.text()).replace('Gamma three.', 'Gamma three, by someone.'), { actor: d.svc.aiActor('Outside edit'), message: 'External edit', source: 'mcp' });
    const outsideSha = git(dir, 'rev-parse', 'HEAD').trim();
    await d.review.attribute(null, { shas: [outsideSha], author: 'Cursor' });
    const before = await d.pending();
    expect(before).toEqual([
      ['Claude', 'ai', false, ', sharper'],
      ['Cursor', 'ai', false, ', by someone'],
    ]);
    await open.pop()!.close();
    // the user upgrades: no historyMode stored -> the default, side
    await fs.rm(path.join(dir, '.qwrite', 'settings.json'));
    const head = git(dir, 'rev-parse', 'HEAD').trim();
    d = await openDoc(docPath);
    expect(await d.pending()).toEqual(before);
    expect((await d.review.changes()).changes[0].message).toBe('Sharpen');
    expect(git(dir, 'show-ref')).toContain('refs/qwrite/migrated/paper.qmd');
    expect(git(dir, 'show-ref')).not.toContain('refs/qwrite/reviewed/paper.qmd');
    await d.save((t) => t.replace('Alpha one.', 'Alpha one, after.'));
    expect(git(dir, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect((await d.repo.status()).historyMode).toBe('side');
  });

  it('switching at runtime: side -> direct needs nothing pending; direct -> side migrates', async () => {
    const { dir, docPath } = await codeRepo();
    const d = await openDoc(docPath);
    await d.ai((t) => t.replace('Beta two.', 'Beta two, sharper.'));
    await expect(d.review.patchSettings({ historyMode: 'direct' })).rejects.toMatchObject({ status: 409 });
    await d.review.acceptAll();
    const head = git(dir, 'rev-parse', 'HEAD').trim();
    await d.review.patchSettings({ historyMode: 'direct' });
    expect(git(dir, 'rev-parse', 'HEAD~1').trim()).toBe(head); // the document was committed to the branch
    await d.ai((t) => t.replace('Alpha one.', 'Alpha one, direct.'));
    expect(git(dir, 'log', '-1', '--format=%an', 'HEAD').trim()).toBe('Claude');
    await d.review.patchSettings({ historyMode: 'side' });
    expect(await d.pending()).toEqual([['Claude', 'ai', false, ', direct']]);
    const h2 = git(dir, 'rev-parse', 'HEAD').trim();
    await d.save((t) => t + '\nMore.\n');
    expect(git(dir, 'rev-parse', 'HEAD').trim()).toBe(h2);
  });
});

describe('companion files and collaborators', () => {
  it("'ignore' lists .qwrite/ in .git/info/exclude (and 'commit' takes it out)", async () => {
    const { dir, docPath } = await codeRepo();
    const d = await openDoc(docPath);
    await d.review.patchSettings({ trackHuman: true });
    expect(status(dir)).toContain('?? .qwrite/');
    await d.review.patchSettings({ companionFiles: 'ignore' });
    await new Promise((r) => setTimeout(r, 300)); // settings-changed is applied asynchronously
    await d.repo.applySettings(false);
    expect(await fs.readFile(path.join(dir, '.git', 'info', 'exclude'), 'utf8')).toContain('/.qwrite/');
    expect(status(dir).some((l) => l.includes('.qwrite'))).toBe(false);
    expect(await fs.readFile(path.join(dir, '.gitignore'), 'utf8').catch(() => '')).toBe('');
    await d.save((t) => t + '\nx\n');
    expect((await d.repo.status()).changedFiles).toEqual(['paper.qmd']);
    await d.review.patchSettings({ companionFiles: 'commit' });
    await d.repo.applySettings(false);
    expect(await fs.readFile(path.join(dir, '.git', 'info', 'exclude'), 'utf8')).not.toContain('/.qwrite/');
    expect((await d.repo.status()).changedFiles).toEqual(['paper.qmd', '.qwrite/settings.json']);
  });

  it('other identities are human collaborators; an override marks one as AI', async () => {
    const { dir, docPath } = await codeRepo();
    const d = await openDoc(docPath);
    await fs.writeFile(docPath, (await fs.readFile(docPath, 'utf8')).replace('Alpha one.', 'Alpha one, by Rosa.'));
    git(dir, '-c', 'user.name=Rosa', '-c', 'user.email=rosa@uni.example', 'commit', '-q', '-m', 'Rosa edit', '--', 'paper.qmd');
    let res = await d.review.changes();
    expect(res.changes.map((c) => [c.author, c.authorKind, c.self])).toEqual([['Rosa', 'human', false]]);
    const rosa = res.authors!.find((a) => a.name === 'Rosa')!;
    expect(rosa).toMatchObject({ kind: 'human', self: false, color: 'c0' });
    expect(res.authors![0]).toMatchObject({ name: 'Tester', self: true, color: 'human' });
    // the fold ("track my changes" off) only folds MY edits: Rosa's stays pending
    await d.save((t) => t.replace('Gamma three.', 'Gamma three, mine.'));
    expect((await d.review.changes()).changes.map((c) => c.author)).toEqual(['Rosa']);
    const ids = await d.repo.identities();
    expect(ids.map((i) => [i.name, i.kind, i.self])).toEqual(expect.arrayContaining([['Tester', 'human', true], ['Rosa', 'human', false]]));
    await d.review.patchSettings({ authorKinds: { 'rosa@uni.example': 'ai' } });
    res = await d.review.changes();
    expect(res.changes.map((c) => [c.author, c.authorKind, c.self])).toEqual([['Rosa', 'ai', false]]);
    expect((await d.repo.identities()).find((i) => i.name === 'Rosa')).toMatchObject({ kind: 'ai', override: 'ai' });
    await d.review.patchSettings({ authorKinds: { 'rosa@uni.example': null } as never });
    expect((await d.review.getSettings()).authorKinds).toEqual({});
  });
});
