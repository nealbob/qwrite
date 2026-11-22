import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseComments, stripComments } from '@qwrite/core';
import { DocService } from '../src/doc.js';
import { buildTrackedMarkdown } from '../src/export.js';
import { ReviewService } from '../src/review.js';
import { git, makeRepo, rmDir, setMode, tipRef, baselineRefOf, MODES } from './helpers.js';

const DOC = `# Title

The quick brown fox jumps over the lazy dog today.

Second paragraph stays here.
`;

const open: DocService[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function setup(doc = DOC) {
  const r = await makeRepo({ doc, bib: null });
  dirs.push(r.dir);
  await setMode(r.dir, MODE);
  const svc = await DocService.open(r.docPath, { watch: false });
  open.push(svc);
  const review = new ReviewService(svc);
  const read = () => fs.readFile(r.docPath, 'utf8');
  const ai = (text: string, message = 'edit') => svc.writeAs(text, { actor: svc.aiActor('Claude'), message, source: 'mcp' });
  return { ...r, svc, review, read, ai };
}

function expectAuthorshipValid(a: Array<{ start: number; end: number }>, len: number) {
  let prev = 0;
  for (const r of a) {
    expect(r.start).toBeGreaterThanOrEqual(prev);
    expect(r.end).toBeGreaterThan(r.start);
    prev = r.end;
  }
  expect(prev).toBeLessThanOrEqual(len);
}

let MODE: (typeof MODES)[number] = 'side';

describe.each(MODES)('%s history', (mode) => {
beforeAll(() => {
  MODE = mode;
});

describe('comments are not tracked changes', () => {
  it('adding, replying to and resolving a comment yield no changes', async () => {
    const { svc, review, read } = await setup();
    await svc.addComment({ anchorText: 'quick brown fox', body: 'tighten', to: 'ai', actor: svc.humanActor() });
    expect(await read()).toContain('{==quick brown fox==}');
    let ch = await review.changes();
    expect(ch.changes).toEqual([]);
    expect(ch.baseText).toBe(DOC);
    await svc.addComment({ anchorText: 'Second', body: 'another', actor: svc.aiActor('Claude') });
    await svc.replyComment('c1', 'done', svc.aiActor('Claude'));
    ch = await review.changes();
    expect(ch.changes).toEqual([]);
    await svc.resolveComment('c1', svc.humanActor());
    await svc.resolveComment('c2', svc.humanActor());
    expect(await read()).toBe(DOC);
    expect((await review.changes()).changes).toEqual([]);
  });

  it('an AI edit inside an anchored span is one change with real-file offsets; reject keeps the comment', async () => {
    const { svc, review, read, ai } = await setup();
    await svc.addComment({ anchorText: 'quick brown fox', body: 'tighten', actor: svc.humanActor() });
    const before = await read();
    await ai(before.replace('brown', 'red'), 'colour');
    const text = await read();
    const ch = await review.changes();
    expect(ch.changes).toHaveLength(1);
    const c = ch.changes[0];
    expect(c.kind).toBe('replace');
    expect(c.authorKind).toBe('ai');
    expect(text.slice(c.curStart, c.curEnd)).toBe('red');
    expect(ch.baseText.slice(c.baseStart, c.baseEnd)).toBe('brown');
    expect(ch.baseText).toBe(DOC);
    // wholly inside the anchor
    expect(c.curStart).toBeGreaterThan(text.indexOf('{==') + 2);
    expect(c.curEnd).toBeLessThan(text.indexOf('==}') + 1);
    expectAuthorshipValid(ch.authorship, text.length);
    expect(ch.authorship[ch.authorship.length - 1].end).toBe(text.length);
    expect(ch.authorship.some((a) => a.authorKind === 'ai' && text.slice(a.start, a.end).includes('red'))).toBe(true);

    const rej = await review.reject(c.id);
    expect(await read()).toBe(before);
    expect(rej.changes.changes).toEqual([]);
    expect(Object.keys(rej.doc.threads)).toEqual(['c1']);
  });

  it('an edit adjacent to a comment does not touch the markup', async () => {
    const { svc, review, read, ai } = await setup();
    await svc.addComment({ anchorText: 'quick brown fox', body: 'tighten', actor: svc.humanActor() });
    const before = await read();
    // inserted right after the thread, and right before it
    await ai(before.replace('<<} jumps', '<<} sometimes jumps').replace('The {==', 'The very {=='));
    const text = await read();
    const ch = await review.changes();
    expect(ch.changes).toHaveLength(2);
    for (const c of ch.changes) {
      const real = text.slice(c.curStart, c.curEnd);
      expect(real).not.toMatch(/[{}<>=]/);
      expect(real.trim()).toBe(c.inserted.trim());
    }
    const md = buildTrackedMarkdown(text, { baseText: ch.baseText, curText: text, changes: ch.changes });
    expect(md).toContain('.insertion');
    expect(md).toContain('.comment-start');
    await review.reject(ch.changes[0].id);
    await review.reject((await review.changes()).changes[0].id);
    expect(await read()).toBe(before);
  });

  it('reject-all restores the prose and keeps comments, including ones cut by a change', async () => {
    const { svc, review, read, ai } = await setup();
    await svc.addComment({ anchorText: 'quick brown fox', body: 'tighten', actor: svc.humanActor() });
    await svc.addComment({ anchorText: 'lazy dog', body: 'second', actor: svc.humanActor() });
    const before = await read();
    let t = before.replace('brown', 'red');
    t = t.replace('fox==}{>>', 'cat==}{>>');
    t = t.replace('lazy', 'sleepy').replace('today', 'tonight');
    t = t.replace('Second paragraph', 'Another paragraph');
    await ai(t, 'many');
    const ch = await review.changes();
    expect(ch.changes.length).toBeGreaterThanOrEqual(3);
    const out = await review.rejectAll();
    expect(out.changes.changes).toEqual([]);
    expect(out.doc.text).toBe(before);
    expect(Object.keys(out.doc.threads).sort()).toEqual(['c1', 'c2']);
  });

  it('rejecting a change that spans an anchor boundary keeps the comment thread', async () => {
    const { svc, review, read, ai } = await setup();
    await svc.addComment({ anchorText: 'quick brown fox', body: 'tighten', actor: svc.humanActor() });
    const before = await read();
    // "brown fox" + thread end + " jumps": one change in the stripped view that crosses the closing markup
    const after = before.replace('brown fox==}{>>', 'grey wolf==}{>>').replace(' jumps', ' runs');
    await ai(after);
    const ch = await review.changes();
    expect(ch.changes.length).toBeGreaterThan(0);
    const t0 = await read();
    expect(ch.changes.some((c) => t0.slice(c.curStart, c.curEnd).includes('==}'))).toBe(true);
    while ((await review.changes()).changes.length) await review.reject((await review.changes()).changes[0].id);
    const text = await read();
    expect(stripComments(text)).toBe(DOC);
    expect(parseComments(text)).toHaveLength(1);
    expect(parseComments(text)[0].id).toBe('c1');
  });

  it('reject-all keeps threads that a change swallows whole', async () => {
    const { svc, review, read, ai } = await setup();
    await svc.addComment({ anchorText: 'brown', body: 'a', actor: svc.humanActor() });
    const before = await read();
    // the AI rewrites the whole sentence, comment markup left embedded in the new text
    await ai(before.replace('The quick {==brown==}', 'A slow {==brown==}').replace('jumps over the lazy dog today', 'sleeps all day'));
    expect((await review.changes()).changes.length).toBeGreaterThan(0);
    const out = await review.rejectAll();
    expect(stripComments(out.doc.text)).toBe(DOC);
    expect(parseComments(out.doc.text)).toHaveLength(1);
  });

  it('accept then further edits compute correctly', async () => {
    const { svc, review, read, ai } = await setup();
    await svc.addComment({ anchorText: 'quick brown fox', body: 'tighten', actor: svc.humanActor() });
    const before = await read();
    await ai(before.replace('brown', 'red'), 'one');
    const first = (await review.changes()).changes[0];
    let ch = await review.accept(first.id);
    expect(ch.changes).toEqual([]);
    expect(ch.baseText).toBe(DOC.replace('brown', 'red'));
    expect(ch.baseText).not.toContain('{==');
    await ai((await read()).replace('lazy', 'sleepy'), 'two');
    const text = await read();
    ch = await review.changes();
    expect(ch.changes).toHaveLength(1);
    expect(text.slice(ch.changes[0].curStart, ch.changes[0].curEnd)).toBe('sleepy');
    expect(ch.baseText.slice(ch.changes[0].baseStart, ch.changes[0].baseEnd)).toBe('lazy');
    await review.reject(ch.changes[0].id);
    expect(await read()).toBe(before.replace('brown', 'red'));
    await ai((await read()).replace('Second', '2nd'), 'three');
    ch = await review.acceptAll();
    expect(ch.changes).toEqual([]);
    expect(ch.baseText).toBe(stripComments(await read()));
  });

  it('accepts and rejects a selected group of changes, leaving the rest pending', async () => {
    const { svc, review, read, ai } = await setup();
    await svc.addComment({ anchorText: 'lazy dog', body: 'keep me', actor: svc.humanActor() });
    const before = await read();
    await ai(before.replace('quick', 'slow').replace('jumps', 'leaps').replace('lazy', 'sleepy').replace('Second', 'Other'), 'many');
    let ch = await review.changes();
    const by = (w: string) => ch.changes.find((c) => c.inserted.includes(w))!;
    ch = await review.acceptMany({ changes: [by('slow'), by('Other')], baseline: ch.baseline });
    expect(ch.baseText).toBe(DOC.replace('quick', 'slow').replace('Second', 'Other'));
    expect(ch.changes.map((c) => c.inserted.trim()).sort()).toEqual(['leaps', 'sleepy']);
    const out = await review.rejectMany({ changes: ch.changes, baseline: ch.baseline });
    expect(out.changes.changes).toEqual([]);
    expect(stripComments(out.doc.text)).toBe(DOC.replace('quick', 'slow').replace('Second', 'Other'));
    expect(parseComments(out.doc.text)).toHaveLength(1);
    await expect(review.acceptMany({ changes: [] })).rejects.toThrow();
  });

  it('copes with an old baseline that still contains comment markup', async () => {
    const withComment = DOC.replace('quick brown fox', '{==quick brown fox==}{>>@Tester #c1: old<<}');
    const { dir, svc, review, read, ai } = await setup(withComment);
    const head = git(dir, 'rev-parse', tipRef(dir)).trim();
    const env = { ...process.env, GIT_AUTHOR_NAME: 'Q', GIT_AUTHOR_EMAIL: 'q@q', GIT_COMMITTER_NAME: 'Q', GIT_COMMITTER_EMAIL: 'q@q' };
    const sh = (input: string, ...args: string[]) => {
      const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', input, env });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    const blob = sh(withComment, 'hash-object', '-w', '--stdin');
    const tree = sh(`100644 blob ${blob}\tpaper.qmd\n`, 'mktree');
    const commit = sh(`Old baseline\n\nQwrite-Head: ${head}\n`, 'commit-tree', tree, '-F', '-');
    sh('', 'update-ref', baselineRefOf(dir), commit);
    expect(sh('', 'cat-file', 'blob', `${commit}:paper.qmd`)).toContain('{==');

    let ch = await review.changes();
    expect(ch.changes).toEqual([]);
    expect(ch.baseText).toBe(DOC);
    await svc.replyComment('c1', 'reply', svc.aiActor('Claude'));
    await ai((await read()).replace('Second', 'Third'));
    ch = await review.changes();
    expect(ch.changes).toHaveLength(1);
    const text = await read();
    expect(text.slice(ch.changes[0].curStart, ch.changes[0].curEnd)).toBe('Third');
    await review.accept(ch.changes[0].id);
    const base = await svc.git.readBaseline();
    expect(base!.text).toBe(DOC.replace('Second', 'Third'));
    expect(sh('', 'cat-file', 'blob', `${base!.sha}:paper.qmd`)).not.toContain('{==');
  });
});
});
