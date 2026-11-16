/**
 * Review robustness while autosaves continue, and the "track my changes"
 * setting (trackHuman). Real git, real document service.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hashText, stripComments, type Change, type ChangesResponse } from '@qwrite/core';
import { DocService } from '../src/doc.js';
import { ReviewService } from '../src/review.js';
import { git, makeRepo, rmDir, setMode, tipRef, versionCount, baselineRefOf, MODES } from './helpers.js';

const DOC = `---
title: "draft"
---

`;

const open: DocService[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function setup(opts: { trackHuman?: boolean; doc?: string } = {}) {
  const r = await makeRepo({ doc: opts.doc ?? DOC, bib: null });
  dirs.push(r.dir);
  await setMode(r.dir, MODE);
  const svc = await DocService.open(r.docPath, { watch: false });
  open.push(svc);
  const review = new ReviewService(svc);
  if (opts.trackHuman !== undefined) await review.patchSettings({ trackHuman: opts.trackHuman });
  const text = () => svc.currentText();
  /** A visual/source-mode autosave by the human. */
  const save = async (next: string) => svc.saveText({ baseVersion: hashText(await text()), text: next });
  const edit = async (fn: (t: string) => string) => save(fn(await text()));
  const ai = (next: string, message = 'AI edit') => svc.writeAs(next, { actor: svc.aiActor('Claude'), message, source: 'mcp' });
  const commits = () => versionCount(r.dir);
  return { ...r, svc, review, text, save, edit, ai, commits };
}

/** The invariants the web client relies on to use a response. */
async function checkResponse(svc: DocService, res: ChangesResponse) {
  const t = await svc.currentText();
  expect(res.version).toBe(hashText(t));
  expect(res.authorship.at(-1)?.end ?? 0).toBe(t.length);
  // (a range may begin or end inside comment markup; check the ones that do not)
  for (const c of res.changes) if (!/[{}]/.test(t.slice(c.curStart, c.curEnd))) expect(t.slice(c.curStart, c.curEnd)).toBe(c.inserted);
}

const hint = (res: ChangesResponse, c: Change) => ({ change: c, baseline: res.baseline });

let MODE: (typeof MODES)[number] = 'side';

describe.each(MODES)('%s history', (mode) => {
beforeAll(() => {
  MODE = mode;
});

describe('accept / reject while autosaves continue (trackHuman on)', () => {
  it('accepts a change whose id went stale because the user kept typing', async () => {
    const { review, edit, text } = await setup({ trackHuman: true });
    await edit((t) => t + 'The alpha beta\n');
    const seen = await review.changes();
    expect(seen.changes).toHaveLength(1);
    const c = seen.changes[0];
    // more typing: the change grows, its id changes
    await edit((t) => t.replace('alpha beta', 'alpha beta gamma delta'));
    const now = await review.changes();
    expect(now.changes[0].id).not.toBe(c.id);
    const res = await review.accept(c.id, hint(seen, c));
    // what was seen is accepted, what was typed after it stays pending
    expect(res.changes.map((x) => x.inserted.trim())).toEqual(['gamma delta']);
    expect(res.baseText).toContain('The alpha beta');
    expect(await text()).toContain('alpha beta gamma delta');
  });

  it('finds a moved change by content (an edit before it shifted its position)', async () => {
    const { review, edit, ai } = await setup({ trackHuman: true, doc: 'Intro words here.\n\nThe cat sat.\n' });
    await ai('Intro words here.\n\nThe big cat sat.\n');
    const seen = await review.changes();
    const c = seen.changes.find((x) => x.authorKind === 'ai')!;
    await edit((t) => t.replace('Intro', 'An intro with more'));
    const res = await review.accept(c.id, hint(seen, c));
    expect(res.changes.every((x) => x.authorKind === 'human')).toBe(true);
    expect(res.baseText).toContain('The big cat sat.');
  });

  it('rejects the seen part of a grown insertion and keeps the rest', async () => {
    const { svc, review, edit, text } = await setup({ trackHuman: true });
    await edit((t) => t + 'First part.\n');
    const seen = await review.changes();
    const c = seen.changes[0];
    await edit((t) => t.replace('First part.', 'First part. Second part.'));
    const res = await review.reject(c.id, hint(seen, c));
    expect(await text()).toContain('Second part.');
    expect(await text()).not.toContain('First part.');
    await checkResponse(svc, res.changes);
    expect(res.changes.changes.map((x) => x.inserted.trim())).toEqual(['Second part.']);
  });

  it('says not found only when the change really is gone', async () => {
    const { review, edit } = await setup({ trackHuman: true });
    await edit((t) => t + 'Temporary words.\n');
    const seen = await review.changes();
    const c = seen.changes[0];
    await edit((t) => t.replace('Temporary words.\n', 'Other.\n'));
    await expect(review.accept(c.id, hint(seen, c))).rejects.toMatchObject({ status: 404 });
    await expect(review.accept('chnope', {})).rejects.toMatchObject({ status: 404 });
  });

  it('a comment inside a pending change keeps the response usable (version, offsets)', async () => {
    const { svc, review, edit } = await setup({ trackHuman: true });
    await edit((t) => t + 'A brand new sentence about cats and dogs.\n');
    await svc.addComment({ anchorText: 'cats', body: 'hm', actor: svc.humanActor() });
    const res = await review.changes();
    await checkResponse(svc, res);
    expect(res.changes).toHaveLength(1);
    expect(res.changes[0].inserted).toContain('cats and dogs');
    // and it can still be accepted
    expect((await review.accept(res.changes[0].id)).changes).toEqual([]);
  });

  it('survives a long run of squashed autosaves interleaved with accepts, rejects, front matter and comments', async () => {
    const { svc, review, edit, text, dir } = await setup({ trackHuman: true });
    const words = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta'];
    let accepted = 0;
    let rejected = 0;
    for (let round = 0; round < 9; round++) {
      // type a paragraph over several autosaves (each squashes into HEAD)
      await edit((t) => t + `Paragraph ${round}`);
      for (const w of words.slice(0, 3)) await edit((t) => t.replace(new RegExp(`Paragraph ${round}[^\\n]*$`), (m) => `${m} ${w}`));
      await edit((t) => t + '.\n\n');
      if (round % 4 === 1) {
        const r = await svc.patchFrontMatter({ baseVersion: hashText(await text()), set: { subtitle: `Sub ${round}` } });
        expect(r.doc.text).toContain(`Sub ${round}`);
      }
      if (round === 5) await svc.addComment({ anchorText: 'Paragraph 5', body: 'note', actor: svc.humanActor() });
      const res = await review.changes();
      await checkResponse(svc, res);
      expect((await review.compute()).fellBack).toBe(false);
      expect(res.changes.length).toBeGreaterThan(0);
      // the latest typing is always visible as a pending change
      const cur = await text();
      expect(res.changes.some((c) => c.inserted.includes(`${round}`) || cur.slice(c.curStart, c.curEnd).includes(`${round}`))).toBe(true);
      if (round % 3 === 0) {
        // accept the user saw earlier, then typed more before the click landed
        const target = res.changes[res.changes.length - 1];
        await edit((t) => t + 'x');
        const after = await review.accept(target.id, hint(res, target));
        await checkResponse(svc, after);
        accepted++;
      } else if (round % 3 === 1) {
        const target = res.changes[0];
        const r = await review.reject(target.id, hint(res, target));
        await checkResponse(svc, r.changes);
        rejected++;
      }
      // the baseline's Qwrite-Head is always an ancestor of HEAD
      const head = git(dir, 'rev-parse', tipRef(dir)).trim();
      const baseMsg = git(dir, 'log', '-1', '--format=%B', baselineRefOf(dir));
      const qh = /Qwrite-Head:\s*(\w+)/.exec(baseMsg)![1];
      git(dir, 'merge-base', '--is-ancestor', qh, head);
    }
    expect(accepted).toBe(3);
    expect(rejected).toBe(3);
    const all = await review.acceptAll();
    expect(all.changes).toEqual([]);
    expect(all.baseText).toBe(stripComments(await text()));
  }, 300_000);
});

describe('trackHuman setting', () => {
  it('defaults to off, persists per document in .qwrite/settings.json and validates', async () => {
    const { review, dir } = await setup();
    const defaults = { trackHuman: false, outsideEditAuthor: 'ask', authorColors: {}, historyMode: mode, companionFiles: 'commit', syncReviewState: false, backgroundFetch: false, authorKinds: {} };
    expect(await review.getSettings()).toEqual(defaults);
    expect(await review.patchSettings({ trackHuman: true })).toEqual({ ...defaults, trackHuman: true });
    const file = JSON.parse(await fs.readFile(path.join(dir, '.qwrite', 'settings.json'), 'utf8'));
    const { authorColors: _colours, ...shared } = defaults; // colours are kept locally, not in the shared file
    expect(file.documents['paper.qmd']).toEqual({ ...shared, trackHuman: true });
    await expect(review.patchSettings({ trackHuman: 'yes' as unknown as boolean })).rejects.toMatchObject({ status: 400 });
    await expect(review.patchSettings({ other: 1 } as never)).rejects.toMatchObject({ status: 400 });
  });

  it('off: human edits are committed but never pending; autosaves still squash', async () => {
    const { svc, review, edit, commits, dir } = await setup();
    const before = commits();
    for (let i = 0; i < 15; i++) await edit((t) => t + `Line ${i} words.\n\n`);
    await svc.patchFrontMatter({ baseVersion: hashText(await svc.currentText()), set: { subtitle: 'S' } });
    await svc.addComment({ anchorText: 'Line 3', body: 'c', actor: svc.humanActor() });
    const res = await review.changes();
    expect(res.changes).toEqual([]);
    await checkResponse(svc, res);
    // all in git, as one squashed autosave commit
    expect(commits()).toBe(before + 1);
    expect(git(dir, 'show', `${tipRef(dir)}:paper.qmd`)).toContain('Line 14 words.');
    // the version chain stays short
    const chain = await svc.git.versionChain(await svc.currentText());
    expect(chain.versions.length).toBeLessThanOrEqual(3);
  });

  it('off: AI changes stay pending while the human edits elsewhere', async () => {
    const { review, edit, ai, text } = await setup({ doc: 'One two three.\n\nFour five six.\n\nSeven eight.\n' });
    await ai('One two three.\n\nFour FIVE six.\n\nSeven eight.\n', 'Shout');
    for (let i = 0; i < 6; i++) await edit((t) => t.replace('Seven eight', `Seven eight ${i}`).replace('One', `One ${i}`));
    const res = await review.changes();
    expect(res.changes.map((c) => [c.authorKind, c.deleted, c.inserted])).toEqual([['ai', 'five', 'FIVE']]);
    expect(res.changes[0].message).toBe('Shout');
    expect(await text()).toContain('Seven eight 5');
  });

  it('off: a human edit inside a pending AI change keeps it pending, as one AI change', async () => {
    const { review, edit, ai, text } = await setup({ doc: 'Results were good.\n' });
    await ai('Results were very fast.\n', 'Stronger');
    await edit((t) => t.replace('fast', 'quick'));
    let res = await review.changes();
    expect(res.changes).toHaveLength(1);
    expect(res.changes[0]).toMatchObject({ authorKind: 'ai', deleted: 'good', inserted: 'very quick', message: 'Stronger' });
    // reject restores the reviewed text (the human's tweak to the AI's text goes with it)
    const r = await review.reject(res.changes[0].id);
    expect(await text()).toBe('Results were good.\n');
    expect(r.changes.changes).toEqual([]);
    // the same with accept
    await ai('Results were very fast.\n', 'Stronger');
    await edit((t) => t.replace('fast', 'quick'));
    res = await review.changes();
    expect((await review.accept(res.changes[0].id)).changes).toEqual([]);
  });

  it('on -> off leaves pending human changes pending; off -> on tracks from then on', async () => {
    const { review, edit } = await setup({ trackHuman: true, doc: 'Alpha.\n\nBeta.\n' });
    await edit((t) => t.replace('Alpha.', 'Alpha tracked.'));
    expect((await review.changes()).changes.map((c) => c.inserted.trim())).toEqual(['tracked']);
    await review.patchSettings({ trackHuman: false });
    await edit((t) => t.replace('Beta.', 'Beta untracked.'));
    expect((await review.changes()).changes.map((c) => c.inserted.trim())).toEqual(['tracked']);
    await review.patchSettings({ trackHuman: true });
    await edit((t) => t + '\nGamma.\n');
    const res = await review.changes();
    expect(res.changes.map((c) => c.inserted)).toEqual([' tracked', expect.stringContaining('Gamma')]);
  });

  it('off: external edits (the AI editing the file) are still tracked', async () => {
    const { svc, review, docPath } = await setup({ doc: 'Plain text.\n' });
    await fs.writeFile(docPath, 'Plain edited text.\n', 'utf8');
    expect(await svc.checkExternal()).toBe(true);
    const res = await review.changes();
    expect(res.changes.map((c) => [c.authorKind, c.inserted.trim()])).toEqual([['ai', 'edited']]);
  });
});
});
