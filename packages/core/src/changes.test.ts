import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { acceptAll, acceptChange, acceptChanges, computeChanges, rejectAll, rejectChange } from './changes.js';
import type { Change, ChangeSet, Version } from './types.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../fixtures');

const H = (text: string, message?: string): Version => ({ text, author: 'Neal', authorKind: 'human', message });
const A = (text: string, message?: string): Version => ({ text, author: 'Claude', authorKind: 'ai', message });

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function checkSet(set: ReturnType<typeof computeChanges>) {
  for (const c of set.changes) {
    expect(set.baseText.slice(c.baseStart, c.baseEnd)).toBe(c.deleted);
    expect(set.curText.slice(c.curStart, c.curEnd)).toBe(c.inserted);
    expect(c.kind).toBe(c.deleted && c.inserted ? 'replace' : c.inserted ? 'insert' : 'delete');
  }
  // non-overlapping, ordered
  for (let i = 1; i < set.changes.length; i++) {
    expect(set.changes[i].baseStart).toBeGreaterThanOrEqual(set.changes[i - 1].baseEnd);
    expect(set.changes[i].curStart).toBeGreaterThanOrEqual(set.changes[i - 1].curEnd);
  }
  expect(new Set(set.changes.map((c) => c.id)).size).toBe(set.changes.length);
  // authorship tiles current text
  let pos = 0;
  for (const r of set.authorship) {
    expect(r.start).toBe(pos);
    expect(r.end).toBeGreaterThan(r.start);
    pos = r.end;
  }
  expect(pos).toBe(set.curText.length);
}

const sig = (c: Change) => `${c.deleted}=>${c.inserted}`;

describe('computeChanges basics', () => {
  it('no changes for identical texts', () => {
    const s = computeChanges([H('abc def'), A('abc def')]);
    expect(s.changes).toEqual([]);
    expect(s.authorship).toEqual([{ start: 0, end: 7, author: 'Neal', authorKind: 'human' }]);
  });

  it('handles empty version lists and single versions', () => {
    expect(computeChanges([]).changes).toEqual([]);
    const s = computeChanges([H('x')]);
    expect(s.changes).toEqual([]);
    expect(s.curText).toBe('x');
  });

  it('a one-word replacement is a single replace with exact offsets', () => {
    const base = 'The quick brown fox jumps.';
    const cur = 'The slow brown fox jumps.';
    const s = computeChanges([H(base), A(cur, 'tone it down')]);
    checkSet(s);
    expect(s.changes).toHaveLength(1);
    expect(s.changes[0]).toMatchObject({
      kind: 'replace',
      author: 'Claude',
      authorKind: 'ai',
      message: 'tone it down',
      deleted: 'quick',
      inserted: 'slow',
      baseStart: 4,
      baseEnd: 9,
      curStart: 4,
      curEnd: 8,
    });
    expect(s.authorship).toEqual([
      { start: 0, end: 4, author: 'Neal', authorKind: 'human' },
      { start: 4, end: 8, author: 'Claude', authorKind: 'ai' },
      { start: 8, end: cur.length, author: 'Neal', authorKind: 'human' },
    ]);
  });

  it('groups a multi-word rewrite by the same author into one change', () => {
    const s = computeChanges([H('a quick brown fox'), A('a slow red fox')]);
    checkSet(s);
    expect(s.changes.map(sig)).toEqual(['quick brown=>slow red']);
  });

  it('pure insert and pure delete', () => {
    const s = computeChanges([H('one two three'), H('one three four')]);
    checkSet(s);
    expect(s.changes.map((c) => c.kind)).toEqual(['delete', 'insert']);
    expect(s.changes.map(sig)).toEqual(['two =>', '=> four']);
  });

  it('ids are deterministic', () => {
    const v = [H('alpha beta gamma'), A('alpha BETA gamma delta')];
    expect(computeChanges(v).changes.map((c) => c.id)).toEqual(computeChanges(v).changes.map((c) => c.id));
  });
});

describe('computeChanges over a chain', () => {
  it('credits each change to the version that made it', () => {
    const v = [
      H('Alpha beta gamma delta epsilon.'),
      A('Alpha BETA gamma delta epsilon.', 'capitalise beta'),
      H('Alpha BETA gamma delta epsilon zeta.', 'add zeta'),
    ];
    const s = computeChanges(v);
    checkSet(s);
    expect(s.changes.map((c) => [sig(c), c.author, c.message])).toEqual([
      ['beta=>BETA', 'Claude', 'capitalise beta'],
      ['=> zeta', 'Neal', 'add zeta'],
    ]);
  });

  it('tokens inserted and later removed disappear', () => {
    const v = [H('one two'), A('one TEMP two'), H('one two')];
    const s = computeChanges(v);
    expect(s.changes).toEqual([]);
    expect(s.authorship.every((r) => r.author === 'Neal')).toBe(true);
  });

  it('a deletion is credited to the version that removed the text', () => {
    const v = [H('keep remove keep'), A('keep remove keep more'), H('keep keep more')];
    const s = computeChanges(v);
    checkSet(s);
    const del = s.changes.find((c) => c.kind === 'delete')!;
    expect(del.deleted).toBe('remove ');
    expect(del.author).toBe('Neal');
    const ins = s.changes.find((c) => c.kind === 'insert')!;
    expect(ins.inserted).toBe(' more');
    expect(ins.author).toBe('Claude');
  });

  it('different authors on adjacent text give separate changes', () => {
    const v = [H('aaa bbb ccc'), A('aaa XXX ccc'), H('aaa XXX ccc YYY')];
    const s = computeChanges(v);
    checkSet(s);
    expect(s.changes.map((c) => c.author)).toEqual(['Claude', 'Neal']);
    const v2 = [H('w1 w2'), A('x1 w2'), H('x1 x2')];
    const s2 = computeChanges(v2);
    checkSet(s2);
    expect(s2.changes.map((c) => [sig(c), c.author])).toEqual([
      ['w1=>x1', 'Claude'],
      ['w2=>x2', 'Neal'],
    ]);
  });

  it('later edits of an AI insertion are attributed to the later author', () => {
    const v = [H('Start. End.'), A('Start. Middle sentence here. End.'), H('Start. Middle sentence there. End.')];
    const s = computeChanges(v);
    checkSet(s);
    const authors = s.authorship.map((r) => [s.curText.slice(r.start, r.end), r.author]);
    expect(authors).toContainEqual(['there', 'Neal']);
    expect(s.changes.map((c) => c.author)).toContain('Claude');
  });

  it('baseAuthorship credits the surviving baseline text to whoever wrote it; changes are unaffected', () => {
    const base = 'Old words here. Mine too.';
    const pre = { start: 0, end: 15, author: 'Pre-existing', authorKind: 'human' as const, self: false };
    const v = [H(base), A('Old words here and there. Mine too.'), H('Old text here and there. Mine too.')];
    const plain = computeChanges(v);
    const s = computeChanges(v, { baseAuthorship: [pre] });
    checkSet(s);
    expect(s.changes).toEqual(plain.changes);
    const who = (w: string) => s.authorship.find((r) => r.start <= s.curText.indexOf(w) && s.curText.indexOf(w) < r.end)!.author;
    expect(who('Old')).toBe('Pre-existing');
    expect(who('here')).toBe('Pre-existing');
    expect(who('text')).toBe('Neal');
    expect(who('there')).toBe('Claude');
    expect(who('Mine')).toBe('Neal'); // outside the ranges: versions[0]
  });

  it('merges messages of several commits by the same author into one change', () => {
    const v = [H('a b c'), A('a B c', 'first'), A('a BB c', 'second')];
    const s = computeChanges(v);
    expect(s.changes).toHaveLength(1);
    expect(s.changes[0].message).toBe('first\nsecond'); // 'b' was deleted by the first commit
    const v2 = [H('a b c'), A('a B c', 'first'), A('a B C', 'second')];
    const s2 = computeChanges(v2);
    expect(s2.changes).toHaveLength(1);
    expect(s2.changes[0].message).toBe('first\nsecond');
  });
});

describe('whitespace handling', () => {
  const base =
    'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod\ntempor incididunt ut labore et dolore magna aliqua.\n\nNext paragraph.\n';
  const rewrapped =
    'Lorem ipsum dolor sit amet,\nconsectetur adipiscing elit, sed do\neiusmod tempor incididunt ut labore\net dolore magna aliqua.\n\nNext paragraph.\n';

  it('re-wrapping a paragraph produces no changes', () => {
    const s = computeChanges([H(base), A(rewrapped)]);
    expect(s.changes).toEqual([]);
    expect(acceptAll(s)).toBe(rewrapped);
    expect(rejectAll(s)).toBe(base);
  });

  it('re-wrap plus one word change gives one change, and accepting it absorbs the re-wrap', () => {
    const cur = rewrapped.replace('magna', 'great');
    const s = computeChanges([H(base), A(cur)]);
    checkSet(s);
    expect(s.changes.map(sig)).toEqual(['magna=>great']);
    expect(acceptChange(s, s.changes[0].id)).toBe(cur);
    expect(rejectChange(s, s.changes[0].id)).toBe(base);
  });

  it('paragraph breaks and indentation changes are visible', () => {
    const s = computeChanges([H('one two\nthree'), H('one two\n\nthree')]);
    expect(s.changes).toHaveLength(1);
    const s2 = computeChanges([H('def f():\n    return 1\n'), H('def f():\n  return 1\n')]);
    expect(s2.changes).toHaveLength(1);
    checkSet(s2);
  });
});

/** Repeatedly accept the first change (recomputing) until none remain. */
function acceptLoop(base: string, cur: string, pick: (n: number) => number): string {
  let b = base;
  for (let i = 0; i < 500; i++) {
    const s = computeChanges([H(b), A(cur)]);
    checkSet(s);
    if (s.changes.length === 0) return b;
    b = acceptChange(s, s.changes[pick(s.changes.length)].id);
  }
  throw new Error('accept loop did not converge');
}

function rejectLoop(base: string, cur: string, pick: (n: number) => number): string {
  let c = cur;
  for (let i = 0; i < 500; i++) {
    const s = computeChanges([H(base), A(c)]);
    checkSet(s);
    if (s.changes.length === 0) return c;
    c = rejectChange(s, s.changes[pick(s.changes.length)].id);
  }
  throw new Error('reject loop did not converge');
}

const DOC = `---
title: "Test"
---

# Introduction

The quick brown fox jumps over the lazy dog. It was a sunny day
and the fox was very happy about it.

- first item
- second item

\`\`\`{r}
x <- 1
\`\`\`

Final paragraph with *emphasis* and a [@cite].
`;

function editRandomly(text: string, r: () => number): string {
  const words = text.split(/(\s+)/);
  const n = 1 + Math.floor(r() * 6);
  for (let i = 0; i < n; i++) {
    const p = Math.floor(r() * words.length);
    const x = r();
    if (x < 0.3) words[p] = 'EDIT' + i;
    else if (x < 0.5) words.splice(p, 1);
    else if (x < 0.7) words.splice(p, 0, ' inserted' + i + ' ');
    else if (x < 0.8) words[p] = words[p] === ' ' ? '\n' : words[p];
    else words.splice(p, 0, '\n\nNew para ' + i + '.\n\n');
  }
  return words.join('');
}

describe('accept/reject algebra', () => {
  it('accepting every change one at a time converges on curText', () => {
    const r = rng(1);
    for (let it = 0; it < 150; it++) {
      const cur = editRandomly(DOC, r);
      const pickR = rng(it);
      const end = acceptLoop(DOC, cur, (n) => Math.floor(pickR() * n));
      const s0 = computeChanges([H(DOC), A(cur)]);
      if (s0.changes.length > 0) expect(end).toBe(cur);
    }
  });

  it('rejecting every change one at a time converges on baseText', () => {
    const r = rng(2);
    for (let it = 0; it < 150; it++) {
      const cur = editRandomly(DOC, r);
      const pickR = rng(it + 1000);
      const end = rejectLoop(DOC, cur, (n) => Math.floor(pickR() * n));
      const s0 = computeChanges([H(DOC), A(cur)]);
      if (s0.changes.length > 0) expect(end).toBe(DOC);
    }
  });

  it('accept then recompute leaves the other changes intact', () => {
    const cur = DOC.replace('quick', 'slow').replace('lazy dog', 'sleepy cat').replace('second item', '2nd item').replace('x <- 1', 'x <- 2');
    const s = computeChanges([H(DOC), A(cur)]);
    expect(s.changes.map(sig)).toEqual(['quick=>slow', 'lazy dog=>sleepy cat', 'second=>2nd', '1=>2']);
    for (const c of s.changes) {
      const nb = acceptChange(s, c.id);
      const s2 = computeChanges([H(nb), A(cur)]);
      expect(s2.changes.map(sig)).toEqual(s.changes.filter((x) => x !== c).map(sig));
      const nc = rejectChange(s, c.id);
      const s3 = computeChanges([H(DOC), A(nc)]);
      expect(s3.changes.map(sig)).toEqual(s.changes.filter((x) => x !== c).map(sig));
    }
  });

  it('acceptAll/rejectAll return exact texts', () => {
    const r = rng(9);
    for (let i = 0; i < 50; i++) {
      const cur = editRandomly(DOC, r);
      const s = computeChanges([H(DOC), A(DOC.replace('fox', 'cat')), H(cur)]);
      checkSet(s);
      expect(acceptAll(s)).toBe(s.curText);
      expect(rejectAll(s)).toBe(DOC);
    }
  });

  it('applying every change to the base reproduces the current text modulo hidden whitespace', () => {
    const r = rng(4);
    for (let i = 0; i < 100; i++) {
      const cur = editRandomly(DOC, r);
      const s: ChangeSet = computeChanges([H(DOC), A(cur)]);
      let out = '';
      let pos = 0;
      for (const c of s.changes) {
        out += s.baseText.slice(pos, c.baseStart) + c.inserted;
        pos = c.baseEnd;
      }
      out += s.baseText.slice(pos);
      expect(out.replace(/[ \t\r\n]+/g, ' ').trim()).toBe(cur.replace(/[ \t\r\n]+/g, ' ').trim());
    }
  });

  it('unknown ids throw', () => {
    const s = computeChanges([H('a'), H('b')]);
    expect(() => acceptChange(s, 'nope')).toThrow();
    expect(() => rejectChange(s, 'nope')).toThrow();
  });

  it('works with CRLF text', () => {
    const base = 'Line one here.\r\nLine two here.\r\n';
    const cur = 'Line one there.\r\nLine two here.\r\n';
    const s = computeChanges([H(base), A(cur)]);
    checkSet(s);
    expect(s.changes.map(sig)).toEqual(['here=>there']);
  });
});

describe('computeChanges on fixtures', () => {
  const hard = readFileSync(join(FIXTURES, 'report-hardwrapped.qmd'), 'utf8');

  it('unwrapping every paragraph of a hard-wrapped document gives no changes', () => {
    // join soft-wrapped lines of plain paragraphs (lines starting with a letter)
    const unwrapped = hard.replace(/([A-Za-z,.])\n(?=[A-Za-z])/g, '$1 ');
    expect(unwrapped).not.toBe(hard);
    const s = computeChanges([H(hard), A(unwrapped)]);
    expect(s.changes).toEqual([]);
    expect(acceptAll(s)).toBe(unwrapped);
  });

  it('a long chain on a real document stays consistent and fast', () => {
    const r = rng(77);
    const versions: Version[] = [H(hard)];
    let t = hard;
    for (let i = 0; i < 12; i++) {
      t = editRandomly(t, r);
      versions.push(i % 2 ? H(t, 'human ' + i) : A(t, 'ai ' + i));
    }
    const t0 = Date.now();
    const s = computeChanges(versions);
    expect(Date.now() - t0).toBeLessThan(3000);
    checkSet(s);
    expect(s.changes.length).toBeGreaterThan(0);
    expect(new Set(s.changes.map((c) => c.author))).toEqual(new Set(['Neal', 'Claude']));
    for (const c of s.changes) expect(c.message).toBeTruthy();
  });
});

describe('acceptChanges (a group)', () => {
  it('applies just the picked changes, in any order, and all of them gives the current text', () => {
    const base = 'one two three four five six seven';
    const cur = 'ONE two THREE four FIVE six SEVEN';
    const s = computeChanges([H(base), A(cur)]);
    expect(s.changes).toHaveLength(4);
    const [a, , c, d] = s.changes;
    const nb = acceptChanges(s, [d.id, a.id, c.id]);
    expect(nb).toBe('ONE two three four FIVE six SEVEN');
    // the rest is still pending, and equals accepting one at a time
    let one = acceptChange(s, a.id);
    for (const x of [c, d]) {
      const s2 = computeChanges([H(one), A(cur)]);
      one = acceptChange(s2, s2.changes.find((y) => y.inserted === x.inserted)!.id);
    }
    expect(one).toBe(nb);
    expect(computeChanges([H(nb), A(cur)]).changes).toHaveLength(1);
    expect(acceptChanges(s, s.changes.map((x) => x.id))).toBe(cur);
    expect(() => acceptChanges(s, ['nope'])).toThrow();
  });
});
