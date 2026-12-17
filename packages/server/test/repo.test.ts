/**
 * Sync, publish, review-state sync and clone against LOCAL bare repositories only (temp folders,
 * file-path remotes). Real git, real services.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hashText } from '@qwrite/core';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { DocService } from '../src/doc.js';
import { ReviewService } from '../src/review.js';
import { RepoService, checkCloneUrl, classifyNetError, cloneName, cloneRepo } from '../src/repo.js';
import { git, makeRepo, rmDir, tmpDir } from './helpers.js';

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

function config(dir: string, name: string, email: string) {
  git(dir, 'config', 'user.name', name);
  git(dir, 'config', 'user.email', email);
  git(dir, 'config', 'commit.gpgsign', 'false');
}

/** A bare "remote", the user's clone `a` (pushed, with upstream) and a collaborator's clone `b` (Bob). */
async function remoteSetup() {
  const root = await tmpDir('qwrite-sync-');
  dirs.push(root);
  const bare = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', bare);
  const a = path.join(root, 'a');
  await fs.mkdir(a);
  git(a, 'init', '-q');
  config(a, 'Tester', 'tester@example.com');
  await fs.writeFile(path.join(a, 'paper.qmd'), DOC);
  await fs.writeFile(path.join(a, 'other.txt'), 'other\n');
  git(a, 'add', '.');
  git(a, 'commit', '-q', '-m', 'initial');
  git(a, 'remote', 'add', 'origin', bare);
  git(a, 'push', '-q', '-u', 'origin', 'HEAD');
  const branch = git(a, 'symbolic-ref', '--short', 'HEAD').trim();
  git(bare, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`);
  git(root, 'clone', '-q', bare, 'b');
  const b = path.join(root, 'b');
  config(b, 'Bob', 'bob@example.com');
  /** Bob edits the document (or another file), commits and pushes. */
  const bob = async (fn: (t: string) => string, msg = 'Bob edit', file = 'paper.qmd') => {
    git(b, 'pull', '-q', '--no-rebase');
    const p = path.join(b, file);
    await fs.writeFile(p, fn(await fs.readFile(p, 'utf8')));
    git(b, 'commit', '-q', '-am', msg);
    git(b, 'push', '-q');
  };
  return { root, bare, a, b, branch, bob };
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

describe('sync', () => {
  it('refuses with uncommitted changes, pushes after a commit, fast-forwards a collaborator\'s edits as their changes', async () => {
    const { a, bare, bob, branch } = await remoteSetup();
    const d = await openDoc(path.join(a, 'paper.qmd'));
    await d.ai((t) => t.replace('Beta two.', 'Beta two, sharper.'));
    let r = await d.repo.sync();
    expect(r).toMatchObject({ ok: false, code: 'uncommitted' });
    await d.repo.commit('Sharper beta');
    r = await d.repo.sync();
    expect(r).toMatchObject({ ok: true, pushed: true, integrated: 'none' });
    expect(git(bare, 'log', '-1', '--format=%s', branch).trim()).toBe('Sharper beta');
    expect(r.status).toMatchObject({ ahead: 0, behind: 0, doc: 'committed', upstream: `origin/${branch}` });

    await bob((t) => t.replace('Alpha one.', 'Alpha one, from Bob.'), 'Bob: alpha');
    expect((await d.repo.status()).behind).toBe(0); // only known after a fetch
    expect((await d.repo.fetch()).status.behind).toBe(1);
    r = await d.repo.sync();
    expect(r).toMatchObject({ ok: true, integrated: 'fast-forward', incoming: 1, pushed: false });
    expect(await d.text()).toContain('Alpha one, from Bob.');
    expect(await d.pending()).toEqual([
      ['Bob', 'human', false, ', from Bob'],
      ['Claude', 'ai', false, ', sharper'],
    ]);
    const ch = (await d.review.changes()).changes.find((c) => c.author === 'Bob')!;
    expect(ch.message).toBe('Bob: alpha');
    expect(git(a, 'rev-parse', 'HEAD').trim()).toBe(git(bare, 'rev-parse', branch).trim());
    expect(r.status.doc).toBe('committed');
  });

  it('merges non-conflicting edits (merge commit, no rebase) and pushes the result', async () => {
    const { a, bare, bob, branch } = await remoteSetup();
    const d = await openDoc(path.join(a, 'paper.qmd'));
    await d.save((t) => t.replace('Gamma three.', 'Gamma three, mine.'));
    await d.repo.commit('Mine');
    await bob((t) => t.replace('Alpha one.', 'Alpha one, from Bob.'));
    const r = await d.repo.sync();
    expect(r).toMatchObject({ ok: true, integrated: 'merge', pushed: true });
    expect(git(a, 'log', '-1', '--format=%P', 'HEAD').trim().split(' ')).toHaveLength(2);
    expect(git(bare, 'rev-parse', branch).trim()).toBe(git(a, 'rev-parse', 'HEAD').trim());
    const t = await d.text();
    expect(t).toContain('Alpha one, from Bob.');
    expect(t).toContain('Gamma three, mine.');
    expect(await d.pending()).toEqual([['Bob', 'human', false, ', from Bob']]);
  });

  it('an overlapping-word conflict is saved for in-app resolution without touching HEAD or disk, then resolves cleanly', async () => {
    const { a, bare, bob, branch } = await remoteSetup();
    const d = await openDoc(path.join(a, 'paper.qmd'));
    await d.save((t) => t.replace('Beta two.', 'Beta two, my way.'));
    await d.repo.commit('Mine');
    await bob((t) => t.replace('Beta two.', 'Beta two, Bob way.'));
    const head = git(a, 'rev-parse', 'HEAD').trim();
    const before = git(a, 'status', '--porcelain');
    const disk = await fs.readFile(path.join(a, 'paper.qmd'), 'utf8');
    const r = await d.repo.sync();
    expect(r).toMatchObject({ ok: false, code: 'conflict' });
    expect(r.message).toMatch(/Changes pane/i);
    expect(git(a, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(git(a, 'status', '--porcelain')).toBe(before);
    await expect(fs.access(path.join(a, '.git', 'MERGE_HEAD'))).rejects.toThrow();
    expect(await fs.readFile(path.join(a, 'paper.qmd'), 'utf8')).toBe(disk);
    expect(r.status.pendingConflict?.theirsAuthor).toBe('Bob');
    expect(r.status.pendingConflict?.spans).toHaveLength(1);
    const span = r.status.pendingConflict!.spans[0];
    expect(span.ours).toContain('my');
    expect(span.theirs).toContain('Bob');

    // Resolve by choosing Bob's version: merges, pushes, clears conflict.
    const resolved = await d.repo.resolveConflict({ [span.id]: 'theirs' });
    expect(resolved).toMatchObject({ ok: true, integrated: 'merge', pushed: true });
    expect(resolved.status.pendingConflict).toBeNull();
    expect(await d.text()).toContain('Beta two, Bob way.');
    expect(git(bare, 'rev-parse', branch).trim()).toBe(git(a, 'rev-parse', 'HEAD').trim());
  });

  it('merges different sentences edited in the same paragraph automatically at the word level', async () => {
    const { a, bare, bob, branch } = await remoteSetup();
    const d = await openDoc(path.join(a, 'paper.qmd'));
    await d.save((t) => t.replace('Beta two.', 'First sentence of beta. Second sentence of beta.'));
    await d.repo.commit('Expand beta');
    expect((await d.repo.sync()).ok).toBe(true);

    // Local edits sentence 1; Bob edits sentence 2 of the SAME paragraph line.
    await d.save((t) => t.replace('First sentence of beta.', 'Opening sentence of beta.'));
    await d.repo.commit('Edit sentence 1');
    await bob((t) => t.replace('Second sentence of beta.', 'Closing sentence of beta.'), 'Bob sentence 2');

    const r = await d.repo.sync();
    expect(r).toMatchObject({ ok: true, integrated: 'merge', pushed: true });
    expect(r.status.pendingConflict).toBeNull();
    const merged = await d.text();
    expect(merged).toContain('Opening sentence of beta. Closing sentence of beta.');
    expect(git(bare, 'rev-parse', branch).trim()).toBe(git(a, 'rev-parse', 'HEAD').trim());
    expect((await d.pending()).some(([author]) => author === 'Bob')).toBe(true);
  });

  it('auto-sync commits and syncs automatically, and pauses cleanly on word conflicts', async () => {
    const { a, bare, bob, branch } = await remoteSetup();
    const d = await openDoc(path.join(a, 'paper.qmd'));
    await d.review.patchSettings({ autoSync: true });
    await d.save((t) => t.replace('Gamma three.', 'Gamma three, auto-synced.'));
    await bob((t) => t.replace('Alpha one.', 'Alpha one, from Bob.'));

    const res = await d.repo.autoSyncNow();
    expect(res).toMatchObject({ ok: true, integrated: 'merge', pushed: true });
    expect(res!.status.autoSync).toBe(true);
    expect(res!.status.autoSyncState).toBe('idle');
    expect(await d.text()).toContain('Gamma three, auto-synced.');
    expect(await d.text()).toContain('Alpha one, from Bob.');
    expect(git(bare, 'rev-parse', branch).trim()).toBe(git(a, 'rev-parse', 'HEAD').trim());

    // Now create an overlapping-word conflict: auto-sync pauses without touching HEAD.
    await d.save((t) => t.replace('Beta two.', 'Beta two, mine.'));
    await bob((t) => t.replace('Beta two.', 'Beta two, theirs.'));
    const conf = await d.repo.autoSyncNow();
    expect(conf).toMatchObject({ ok: false, code: 'conflict' });
    expect(conf!.status.autoSyncState).toBe('paused-conflict');
    expect(conf!.status.pendingConflict?.spans).toHaveLength(1);
  });

  it('non-document file conflicts tell the user to merge outside qwrite', async () => {
    const { a, bob } = await remoteSetup();
    const d = await openDoc(path.join(a, 'paper.qmd'));
    await fs.writeFile(path.join(a, 'other.txt'), 'local other\n');
    git(a, 'commit', '-q', '-am', 'local other');
    await bob(() => 'bob other\n', 'Bob other', 'other.txt');
    const r = await d.repo.sync();
    expect(r).toMatchObject({ ok: false, code: 'conflict' });
    expect(r.message).toMatch(/merge outside qwrite/i);
  });

  it('other uncommitted changes in the way stop the sync without changing anything', async () => {
    const { a, bob } = await remoteSetup();
    const d = await openDoc(path.join(a, 'paper.qmd'));
    await bob((t) => t + 'bob\n', 'Bob other', 'other.txt');
    await fs.writeFile(path.join(a, 'other.txt'), 'other\nlocal work\n');
    const head = git(a, 'rev-parse', 'HEAD').trim();
    const r = await d.repo.sync();
    expect(r).toMatchObject({ ok: false, code: 'dirty' });
    expect(git(a, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(await fs.readFile(path.join(a, 'other.txt'), 'utf8')).toBe('other\nlocal work\n');
  });

  it('a branch without upstream is published; no remote at all is explained', async () => {
    const { a, bare } = await remoteSetup();
    git(a, 'checkout', '-q', '-b', 'feature');
    const d = await openDoc(path.join(a, 'paper.qmd'));
    let r = await d.repo.sync();
    expect(r).toMatchObject({ ok: false, code: 'no-upstream' });
    r = await d.repo.publish();
    expect(r).toMatchObject({ ok: true, pushed: true });
    expect(r.status.upstream).toBe('origin/feature');
    expect(git(bare, 'rev-parse', 'feature').trim()).toBe(git(a, 'rev-parse', 'HEAD').trim());
    expect((await d.repo.sync())).toMatchObject({ ok: true, message: 'Already up to date.' });

    const lone = await makeRepo({ doc: DOC, bib: null });
    dirs.push(lone.dir);
    git(lone.dir, 'add', '.');
    git(lone.dir, 'commit', '-q', '-m', 'init');
    const l = await openDoc(lone.docPath);
    r = await l.repo.sync();
    expect(r).toMatchObject({ ok: false, code: 'no-remote' });
    expect(r.status.remotes).toEqual([]);
    expect((await l.repo.publish())).toMatchObject({ ok: false, code: 'no-remote' });
  });

  it('review logs appended on both sides merge without a conflict (local union merge)', async () => {
    const { a, bob } = await remoteSetup();
    await fs.mkdir(path.join(a, '.qwrite'));
    await fs.writeFile(path.join(a, '.qwrite', 'review-log.jsonl'), '{"n":0}\n');
    git(a, 'add', '.qwrite/review-log.jsonl');
    git(a, 'commit', '-q', '-m', 'log');
    git(a, 'push', '-q');
    const d = await openDoc(path.join(a, 'paper.qmd'));
    await d.ai((t) => t.replace('Beta two.', 'Beta two, sharper.'));
    await d.review.acceptAll(); // appends to the review log
    await d.save((t) => t.replace('Gamma three.', 'Gamma three, mine.'));
    await d.repo.commit('Mine');
    await bob((t) => t + '{"n":"bob"}\n', 'Bob review', '.qwrite/review-log.jsonl');
    const r = await d.repo.sync();
    expect(r).toMatchObject({ ok: true, integrated: 'merge', pushed: true });
    const log = await fs.readFile(path.join(a, '.qwrite', 'review-log.jsonl'), 'utf8');
    expect(log).toContain('"n":"bob"');
    expect(log).toContain('"action":"accept"');
    expect(await fs.readFile(path.join(a, '.git', 'info', 'attributes'), 'utf8')).toContain('/.qwrite/review-log.jsonl merge=union');
  });

  it('an unreachable remote fails fast with a readable message', async () => {
    const { a, root } = await remoteSetup();
    git(a, 'remote', 'set-url', 'origin', path.join(root, 'gone.git'));
    const d = await openDoc(path.join(a, 'paper.qmd'));
    const r = await d.repo.sync();
    expect(r.ok).toBe(false);
    expect(['network', 'git']).toContain(r.code);
    expect(r.message).toMatch(/remote|git/i);
  });

  it('review state travels between two clones when enabled', async () => {
    const { a, b, bare, branch } = await remoteSetup();
    const da = await openDoc(path.join(a, 'paper.qmd'));
    await da.review.patchSettings({ syncReviewState: true });
    await da.ai((t) => t.replace('Beta two.', 'Beta two, sharper.'), 'Sharpen beta');
    await da.repo.commit('Sharper');
    let r = await da.repo.sync();
    expect(r).toMatchObject({ ok: true, pushed: true, warnings: [] });
    expect(git(bare, 'show-ref')).toContain(`refs/qwrite/work/paper.qmd/${branch}`);
    expect(git(bare, 'show-ref')).toContain(`refs/qwrite/base/paper.qmd/${branch}`);

    // Bob pulls with plain git (the committed .qwrite/settings.json brings syncReviewState along), then opens qwrite.
    git(b, 'pull', '-q', '--no-rebase');
    const db = await openDoc(path.join(b, 'paper.qmd'));
    expect((await db.review.getSettings()).syncReviewState).toBe(true);
    expect((await db.review.changes()).changes).toEqual([]); // nothing recorded on this machine yet
    r = await db.repo.sync();
    expect(r).toMatchObject({ ok: true, warnings: [] });
    expect(await db.text()).toContain('Beta two, sharper.');
    expect(await db.pending()).toEqual([['Claude', 'ai', false, ', sharper']]);
    expect((await db.review.changes()).changes[0].message).toBe('Sharpen beta');
    // accepted on B, the new baseline goes back to A
    await db.review.acceptAll();
    await db.repo.commit('Review'); // the review log is a companion file
    r = await db.repo.sync();
    expect(r).toMatchObject({ ok: true, warnings: [] });
    r = await da.repo.sync();
    expect(r).toMatchObject({ ok: true, warnings: [] });
    expect(await da.pending()).toEqual([]);
  });
});

describe('clone', () => {
  it('clones a local bare repository into a new folder and refuses non-empty targets', async () => {
    const { bare } = await remoteSetup();
    const parent = await tmpDir('qwrite-clone-');
    dirs.push(parent);
    const res = await cloneRepo({ url: bare, parent });
    expect(res.path).toBe(path.join(parent, 'remote'));
    expect((await fs.readFile(path.join(res.path, 'paper.qmd'), 'utf8')).replace(/\r\n/g, '\n')).toBe(DOC);
    await expect(cloneRepo({ url: bare, parent })).rejects.toMatchObject({ status: 409 });
    await expect(cloneRepo({ url: bare, parent, name: '../x' })).rejects.toMatchObject({ status: 400 });
    await expect(cloneRepo({ url: 'ftp://example.com/x.git', parent })).rejects.toMatchObject({ status: 400 });
    await expect(cloneRepo({ url: bare, parent: 'relative' })).rejects.toMatchObject({ status: 400 });
    const empty = path.join(parent, 'empty');
    await fs.mkdir(empty);
    expect((await cloneRepo({ url: bare, parent, name: 'empty' })).path).toBe(empty);
  });

  it('validates URL shapes and names the folder after the repository', async () => {
    for (const ok of ['https://github.com/me/paper.git', 'ssh://git@host.example/me/paper.git', 'git@github.com:me/paper.git', 'file:///srv/git/paper.git'])
      expect(await checkCloneUrl(ok)).toBe(ok);
    for (const bad of ['', '-uhoh', 'http://example.com/x.git', 'ext::sh -c touch% /tmp/x', 'not a url', 'C:\\no\\such\\folder'])
      await expect(checkCloneUrl(bad)).rejects.toMatchObject({ status: 400 });
    expect(cloneName('https://github.com/me/paper.git')).toBe('paper');
    expect(cloneName('git@github.com:me/thesis')).toBe('thesis');
    expect(cloneName('C:\\repos\\notes.git\\')).toBe('notes');
  });
});

describe('network errors', () => {
  const res = (stderr: string, timedOut = false) => ({ code: 128, stdout: Buffer.from(''), stderr, timedOut });
  it('are classified so the user knows what to do', () => {
    expect(classifyNetError(res('fatal: could not read Username for \'https://github.com\': terminal prompts disabled'), '/r').code).toBe('auth');
    expect(classifyNetError(res('git@github.com: Permission denied (publickey).'), '/r')).toMatchObject({ code: 'auth', message: expect.stringContaining('git push') });
    expect(classifyNetError(res('fatal: unable to access \'https://x/\': Could not resolve host: x'), '/r').code).toBe('network');
    expect(classifyNetError(res('', true), '/r').code).toBe('timeout');
  });
});

describe('HTTP routes', () => {
  it('status, commit draft, commit and sync over HTTP', async () => {
    const r = await makeRepo({ doc: DOC, bib: null });
    dirs.push(r.dir);
    git(r.dir, 'add', '.');
    git(r.dir, 'commit', '-q', '-m', 'init');
    const qw: QwriteApp = await createQwriteApp(r.docPath, { watch: false, webDist: path.join(r.dir, 'no-dist'), home: path.join(r.dir, 'home') });
    open.push(qw);
    const port = await qw.listen(0);
    const call = async (method: string, url: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}${url}`, {
        method,
        headers: body !== undefined ? { 'content-type': 'application/json' } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: (await res.json()) as any };
    };
    let st = await call('GET', '/api/git/status');
    expect(st.json).toMatchObject({ doc: 'committed', historyMode: 'side', remotes: [], docPath: 'paper.qmd' });
    const doc = (await call('GET', '/api/doc')).json;
    await call('PUT', '/api/doc/text', { baseVersion: doc.version, text: doc.text + '\nNew.\n' });
    st = await call('GET', '/api/git/status');
    expect(st.json.doc).toBe('uncommitted');
    expect(st.json).toMatchObject({ linesAdded: 2, linesRemoved: 0 });
    expect((await call('GET', '/api/git/commit-draft')).json.message).toBe('Update paper.qmd');
    expect((await call('POST', '/api/git/commit', {})).status).toBe(400);
    const c = await call('POST', '/api/git/commit', { message: 'Add a line' });
    expect(c.status).toBe(200);
    expect(c.json.files).toEqual(['paper.qmd']);
    expect(git(r.dir, 'log', '-1', '--format=%s').trim()).toBe('Add a line');
    expect((await call('GET', '/api/git/status')).json).toMatchObject({ changedFiles: [], linesAdded: 0, linesRemoved: 0 });
    expect((await call('POST', '/api/git/sync')).json).toMatchObject({ ok: false, code: 'no-remote' });
    expect((await call('GET', '/api/git/settings')).json.historyMode).toBe('side');
    expect((await call('GET', '/api/git/identities')).json[0]).toMatchObject({ name: 'Tester', self: true });
    expect((await call('POST', '/api/git/clone', { url: 'nope', parent: r.dir })).status).toBe(400);

    // Project writing memory travels with "Commit to branch"; pending proposals do not.
    const p = await qw.ctx.memory.propose({ scope: 'project', name: 'terms', text: 'Say "allocation", not "quota".' }, 'Claude');
    await qw.ctx.memory.propose({ scope: 'project', name: 'pending', text: 'Not decided yet.' }, 'Claude');
    await qw.ctx.memory.accept(p.id);
    st = await call('GET', '/api/git/status');
    expect(st.json.changedFiles).toEqual(['.qwrite/memory/memory-log.jsonl', '.qwrite/memory/terms.md']);
    expect((await call('POST', '/api/git/commit', { message: 'Memory' })).json.files).toEqual(['.qwrite/memory/memory-log.jsonl', '.qwrite/memory/terms.md']);
    await qw.ctx.memory.remove('project', 'terms');
    st = await call('GET', '/api/git/status');
    expect(st.json.changedFiles).toEqual(['.qwrite/memory/memory-log.jsonl', '.qwrite/memory/terms.md']);
  });
});
