/**
 * Who made an edit: outside edits (the file watcher), commits made by others,
 * the outsideEditAuthor setting, re-attribution overrides and author colours.
 * Real git, real document and review services.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hashText, type ServerEvent } from '@qwrite/core';
import { DocService } from '../src/doc.js';
import { ReviewService } from '../src/review.js';
import { git, makeRepo, rmDir, lastVersion, tipRef, setMode, MODES } from './helpers.js';

const DOC = `---
title: "draft"
---

Alpha one.

Beta two.

Gamma three.
`;

const open: DocService[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function setup(opts: { trackHuman?: boolean; outsideEditAuthor?: string } = {}) {
  const r = await makeRepo({ doc: DOC, bib: null });
  dirs.push(r.dir);
  await setMode(r.dir, MODE);
  git(r.dir, 'add', 'paper.qmd');
  git(r.dir, 'commit', '-q', '-m', 'initial');
  const svc = await DocService.open(r.docPath, { watch: false });
  open.push(svc);
  const review = new ReviewService(svc);
  const events: ServerEvent[] = [];
  svc.onEvent((e) => events.push(e));
  if (opts.trackHuman !== undefined) await review.patchSettings({ trackHuman: opts.trackHuman });
  if (opts.outsideEditAuthor !== undefined) await review.patchSettings({ outsideEditAuthor: opts.outsideEditAuthor });
  const text = () => svc.currentText();
  /** Edit the file the way another editor would, and let the watcher notice. */
  const outside = async (fn: (t: string) => string) => {
    await fs.writeFile(r.docPath, fn(await fs.readFile(r.docPath, 'utf8')), 'utf8');
    expect(await svc.checkExternal()).toBe(true);
  };
  const ai = (name: string, fn: (t: string) => string, message = 'AI edit') =>
    text().then((t) => svc.writeAs(fn(t), { actor: svc.aiActor(name), message, source: 'mcp' }));
  const save = async (fn: (t: string) => string) => svc.saveText({ baseVersion: hashText(await text()), text: fn(await text()) });
  const head = () => git(r.dir, 'rev-parse', tipRef(r.dir)).trim();
  const pending = async () => (await review.changes()).changes.map((c) => [c.author, c.authorKind, c.inserted.trim()]);
  return { ...r, svc, review, events, text, outside, ai, save, head, pending };
}

let MODE: (typeof MODES)[number] = 'side';

describe.each(MODES)('%s history', (mode) => {
beforeAll(() => {
  MODE = mode;
});

describe('outside edits', () => {
  it('are credited to "Outside edit", not to an AI, and the clients are asked who it was', async () => {
    const { outside, pending, events, head, dir } = await setup();
    await outside((t) => t.replace('Beta two.', 'Beta two, edited elsewhere.'));
    expect(lastVersion(dir, '%an|%ae|%s').trim()).toBe('Outside edit|outside-edit@qwrite.local|External edit');
    expect(await pending()).toEqual([['Outside edit', 'ai', ', edited elsewhere']]);
    const ask = events.find((e) => e.type === 'outside-edit');
    expect(ask).toMatchObject({ type: 'outside-edit', sha: head(), author: 'Outside edit' });
  });

  it('keep the author of a commit that already holds the new text (an agent, or the user, committed it)', async () => {
    const { outside, pending, events, dir, docPath, review } = await setup();
    // Another identity edits the file and commits it before qwrite looks.
    await fs.writeFile(docPath, DOC.replace('Alpha one.', 'Alpha one, by the agent.'), 'utf8');
    git(dir, '-c', 'user.name=Codex', '-c', 'user.email=codex@openai.example', 'commit', '-q', '-am', 'Agent rewrite');
    await outside((t) => t); // nothing new on disk for the test helper, but the watcher's view is stale
    // Another git identity is a human collaborator (not 'ai', not me).
    expect(await pending()).toEqual([['Codex', 'human', ', by the agent']]);
    expect((await review.changes()).changes[0].self).toBe(false);
    expect(events.some((e) => e.type === 'outside-edit')).toBe(false);
    expect(lastVersion(dir, '%an').trim()).toBe('Codex'); // no extra commit
    // The user committing with their own identity is the human.
    await fs.writeFile(docPath, (await fs.readFile(docPath, 'utf8')).replace('Gamma three.', 'Gamma three, mine.'), 'utf8');
    git(dir, 'commit', '-q', '-am', 'my own commit');
    await review.patchSettings({ trackHuman: true });
    await outside((t) => t);
    expect(await pending()).toEqual([
      ['Codex', 'human', ', by the agent'],
      ['Tester', 'human', ', mine'],
    ]);
  });

  it('git pull race: the file is written while git holds the index lock, HEAD moves a moment later', async () => {
    const { pending, events, dir, docPath, svc } = await setup();
    const lock = path.join(svc.git.gitDir, 'index.lock');
    await fs.writeFile(lock, '');
    await fs.writeFile(docPath, DOC.replace('Alpha one.', 'Alpha one, pulled.'), 'utf8');
    const seen = svc.checkExternal(); // the watcher fires before git updates the ref
    await new Promise((r) => setTimeout(r, 300));
    await fs.rm(lock); // git releases the index, then moves the ref
    await new Promise((r) => setTimeout(r, 30));
    git(dir, '-c', 'user.name=Remote Pal', '-c', 'user.email=pal@example.com', 'commit', '-q', '-am', 'From the remote');
    expect(await seen).toBe(true);
    expect(await pending()).toEqual([['Remote Pal', 'human', ', pulled']]);
    expect(events.some((e) => e.type === 'outside-edit')).toBe(false);
    expect(lastVersion(dir, '%an').trim()).toBe('Remote Pal');
  });

  it("outsideEditAuthor 'me' with tracking off: folded into the baseline like the human's own edits", async () => {
    const { outside, pending, events, dir, review } = await setup({ outsideEditAuthor: 'me' });
    await outside((t) => t.replace('Beta two.', 'Beta two, typed in vim.'));
    expect(lastVersion(dir, '%an').trim()).toBe('Tester');
    expect(await pending()).toEqual([]);
    expect(events.some((e) => e.type === 'outside-edit')).toBe(false);
    expect((await review.changes()).baseText).toContain('typed in vim');
  });

  it("outsideEditAuthor 'me' with tracking on: tracked as the human", async () => {
    const { outside, pending } = await setup({ outsideEditAuthor: 'me', trackHuman: true });
    await outside((t) => t.replace('Beta two.', 'Beta two, typed in vim.'));
    expect(await pending()).toEqual([['Tester', 'human', ', typed in vim']]);
  });

  it('outsideEditAuthor naming an AI credits that AI', async () => {
    const { outside, pending, review } = await setup({ outsideEditAuthor: 'Cursor' });
    expect((await review.getSettings()).outsideEditAuthor).toBe('Cursor');
    await outside((t) => t.replace('Beta two.', 'Beta two, from Cursor.'));
    expect(await pending()).toEqual([['Cursor', 'ai', ', from Cursor']]);
    await expect(review.patchSettings({ outsideEditAuthor: '  ' })).rejects.toMatchObject({ status: 400 });
    await expect(review.patchSettings({ authorColors: { x: 1 } })).rejects.toMatchObject({ status: 400 });
  });
});

describe('re-attribution', () => {
  it('stores overrides by sha, changes the changes and the authorship, and survives a restart', async () => {
    const { outside, pending, review, head, dir, docPath, svc } = await setup();
    await outside((t) => t.replace('Beta two.', 'Beta two, edited elsewhere.'));
    const sha = head();
    const res = await review.attribute(null, { shas: [sha], author: 'Claude Code' });
    expect(res.changes.map((c) => c.author)).toEqual(['Claude Code']);
    expect(res.authorship.some((a) => a.author === 'Claude Code')).toBe(true);
    expect(res.authorship.some((a) => a.author === 'Outside edit')).toBe(false);
    const file = JSON.parse(await fs.readFile(path.join(dir, '.qwrite', 'attribution.json'), 'utf8'));
    expect(file).toEqual({ [sha]: { author: 'Claude Code', authorKind: 'ai' } });
    expect(lastVersion(dir, '%an').trim()).toBe('Outside edit'); // history untouched
    // reopen: a new service reads the override
    await svc.close();
    open.splice(open.indexOf(svc), 1);
    const svc2 = await DocService.open(docPath, { watch: false });
    open.push(svc2);
    expect((await new ReviewService(svc2).changes()).changes.map((c) => c.author)).toEqual(['Claude Code']);
    void pending;
  });

  it('by change id applies to every commit of the change; validates input', async () => {
    const { ai, review, dir } = await setup();
    await ai('Claude', (t) => t.replace('Alpha one.', 'Alpha one more'));
    await ai('Claude', (t) => t.replace('Alpha one more', 'Alpha one more and more.'));
    const c = (await review.changes()).changes;
    expect(c).toHaveLength(1);
    expect(c[0].shas).toHaveLength(2);
    const res = await review.attribute(c[0].id, { author: 'Cursor', change: c[0] });
    expect(res.changes.map((x) => x.author)).toEqual(['Cursor']);
    const file = JSON.parse(await fs.readFile(path.join(dir, '.qwrite', 'attribution.json'), 'utf8'));
    expect(Object.keys(file).sort()).toEqual([...c[0].shas!].sort());
    await expect(review.attribute(null, { shas: ['nope'], author: 'X' })).rejects.toMatchObject({ status: 400 });
    await expect(review.attribute(null, { shas: ['a'.repeat(40)], author: 'X' })).rejects.toMatchObject({ status: 404 });
    await expect(review.attribute(c[0].id, { author: '' })).rejects.toMatchObject({ status: 400 });
    await expect(review.attribute('ch-nope', { author: 'X' })).rejects.toMatchObject({ status: 404 });
  });

  it('to the human with tracking off: folded into the baseline (no longer pending); other changes stay', async () => {
    const { outside, ai, review, head, pending } = await setup();
    await ai('Claude', (t) => t.replace('Alpha one.', 'Alpha one, by Claude.'));
    await outside((t) => t.replace('Gamma three.', 'Gamma three, mine after all.'));
    const res = await review.attribute(null, { shas: [head()], authorKind: 'human', always: true });
    expect(res.changes.map((c) => [c.author, c.inserted.trim()])).toEqual([['Claude', ', by Claude']]);
    expect(res.baseText).toContain('mine after all');
    expect((await review.getSettings()).outsideEditAuthor).toBe('me');
    // "always": the next outside edit is the human's straight away
    await outside((t) => t.replace('Beta two.', 'Beta two, also mine.'));
    expect(await pending()).toEqual([['Claude', 'ai', ', by Claude']]);
  });

  it('to the human with tracking on: a human change', async () => {
    const { outside, review, head } = await setup({ trackHuman: true });
    await outside((t) => t.replace('Gamma three.', 'Gamma three, mine.'));
    const res = await review.attribute(null, { shas: [head()], authorKind: 'human' });
    expect(res.changes.map((c) => [c.author, c.authorKind])).toEqual([['Tester', 'human']]);
  });

  it('a re-attributed autosave keeps its sha (the next autosave is not squashed into it)', async () => {
    const { save, review, head, dir } = await setup({ trackHuman: true });
    await save((t) => t.replace('Alpha one.', 'Alpha one, typed.'));
    const sha = head();
    await review.attribute(null, { shas: [sha], author: 'Claude' });
    await save((t) => t.replace('Beta two.', 'Beta two, typed.'));
    expect(git(dir, 'cat-file', '-t', sha).trim()).toBe('commit');
    expect(git(dir, 'rev-parse', `${tipRef(dir)}~1`).trim()).toBe(sha);
    const res = await review.changes();
    expect(res.changes.map((c) => [c.author, c.inserted.trim()])).toEqual([
      ['Claude', ', typed'],
      ['Tester', ', typed'],
    ]);
  });
});

describe('author colours', () => {
  it('are assigned by first appearance, persisted, and never shuffle', async () => {
    const { ai, outside, review, dir, svc } = await setup();
    await ai('Cursor', (t) => t.replace('Alpha one.', 'Alpha one, Cursor.'));
    await ai('Claude Code', (t) => t.replace('Beta two.', 'Beta two, Claude Code.'));
    await outside((t) => t.replace('Gamma three.', 'Gamma three, someone.'));
    let res = await review.changes();
    const col = (r: typeof res) => Object.fromEntries(r.authors!.map((a) => [a.name, a.color]));
    // Side history: the text that was in the file when QWrite started is "Pre-existing", a neutral grey outside the palette.
    const pre = mode === 'side' ? { 'Pre-existing': 'prehistory' } : {};
    expect(col(res)).toEqual({ Tester: 'human', 'Outside edit': 'outside', ...pre, Cursor: 'c0', 'Claude Code': 'c1' });
    // Everything accepted: the authors are gone from the changes but keep their colours; a new one gets the next slot.
    await review.acceptAll();
    await svc.addComment({ anchorText: 'Gamma', body: 'hi', actor: svc.aiActor('Gemini') });
    await ai('Claude Code', (t) => t.replace('someone.', 'someone else.'));
    res = await review.changes();
    expect(col(res)).toEqual({ Tester: 'human', ...pre, Cursor: 'c0', 'Claude Code': 'c1', Gemini: 'c2' });
    // colour slots are kept on this machine (inside the git dir), not in the committed settings file
    const local = JSON.parse(await fs.readFile(path.join(dir, '.git', 'qwrite', 'paper.qmd.local.json'), 'utf8'));
    expect(local.authorColors).toEqual({ Cursor: 0, 'Claude Code': 1, Gemini: 2 });
    const file = JSON.parse(await fs.readFile(path.join(dir, '.qwrite', 'settings.json'), 'utf8').catch(() => '{}'));
    expect(file.documents?.['paper.qmd']?.authorColors).toBeUndefined();
    // a comment by a handle nobody committed as is its own author
    await svc.applyText((t) => t.replace('Alpha', '{==Alpha==}{>>@rosemary (2026-01-01T10:00): note<<}'), {
      actor: svc.humanActor(),
      message: 'paste a comment',
      source: 'editor',
    });
    res = await review.changes();
    expect(col(res).rosemary).toBe('c3');
    expect(res.authors!.find((a) => a.name === 'Gemini')!.handle).toBe('gemini');
  });
});
});
