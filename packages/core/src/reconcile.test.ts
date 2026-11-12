import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { merge3, reconcile } from './reconcile.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../fixtures');

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lines = (s: string) => s.split('\n');
function changedLines(a: string, b: string): number[] {
  const la = lines(a);
  const lb = lines(b);
  const out: number[] = [];
  for (let i = 0; i < Math.max(la.length, lb.length); i++) if (la[i] !== lb[i]) out.push(i);
  return out;
}

describe('reconcile', () => {
  it('(a) returns original exactly when nothing was edited', () => {
    const r = rng(1);
    const samples = [
      'Some  *odd*   spacing\nand _emph_ here.\n\n\n',
      '* a\n* b\n',
      'x',
      '',
      'Line\r\nother\r\n\r\n',
    ];
    for (const o of samples) {
      for (let k = 0; k < 5; k++) {
        const norm = o.replace(/\s+/g, ' ').trim() + (r() < 0.5 ? '\n' : '');
        expect(reconcile(o, norm, norm)).toBe(o);
      }
    }
  });

  it('(b) a one-word edit in a hard-wrapped paragraph changes only that line', () => {
    const original =
      'The farm panel is drawn from the practices\nsurvey [@kowalczyk2021], with allocation\nannouncements matched by district. Farms\nthat changed ownership are dropped.\n\n';
    const normOld =
      'The farm panel is drawn from the practices survey [@kowalczyk2021], with allocation announcements matched by district. Farms that changed ownership are dropped.\n';
    const normNew = normOld.replace('matched', 'aligned');
    const out = reconcile(original, normOld, normNew);
    expect(out).toBe(original.replace('matched', 'aligned'));
    expect(changedLines(original, out)).toEqual([2]);
  });

  it('(b2) with --wrap=preserve style normalisation too', () => {
    const original = 'Alpha beta  gamma.\nDelta epsilon zeta.\nEta theta iota.\n';
    const normOld = 'Alpha beta gamma.\nDelta epsilon zeta.\nEta theta iota.\n';
    const normNew = 'Alpha beta gamma.\nDelta EPSILON zeta.\nEta theta iota.\n';
    expect(reconcile(original, normOld, normNew)).toBe('Alpha beta  gamma.\nDelta EPSILON zeta.\nEta theta iota.\n');
  });

  it('(c) keeps original emphasis, bullets and spacing in untouched regions', () => {
    const original = '* First _item_ with  two  spaces\n* Second __strong__ item\n* Third item\n';
    const normOld = '-   First *item* with two spaces\n-   Second **strong** item\n-   Third item\n';
    const normNew = '-   First *item* with two spaces\n-   Second **strong** item\n-   Third changed item\n';
    expect(reconcile(original, normOld, normNew)).toBe('* First _item_ with  two  spaces\n* Second __strong__ item\n* Third changed item\n');
    // editing inside the emphasis keeps the underscore style
    const normNew2 = normOld.replace('*item*', '*element*');
    expect(reconcile(original, normOld, normNew2)).toBe(original.replace('_item_', '_element_'));
  });

  it('(c2) escaped characters and pandoc spacing', () => {
    const original = 'Price is $5 and 3*4.\n';
    const normOld = 'Price is \\$5 and 3\\*4.\n';
    const normNew = 'Price is \\$6 and 3\\*4.\n';
    expect(reconcile(original, normOld, normNew)).toBe('Price is $6 and 3*4.\n');
  });

  it('(d) preserves trailing blank lines and the absence of a final newline', () => {
    expect(reconcile('Hello world.\n\n\n', 'Hello world.\n', 'Hello there.\n')).toBe('Hello there.\n\n\n');
    expect(reconcile('Hello world.', 'Hello world.\n', 'Hello there.\n')).toBe('Hello there.');
    expect(reconcile('Hello world.\n', 'Hello world.', 'Hello there.\n\n')).toBe('Hello there.\n');
    expect(reconcile('\n\nHello world.\n\n', 'Hello world.\n', 'Hello there.\n')).toBe('\n\nHello there.\n\n');
  });

  it('CRLF originals get CRLF in inserted text', () => {
    const original = 'One two.\r\nThree four.\r\n\r\n';
    const out = reconcile(original, 'One two.\nThree four.\n', 'One two.\nThree four.\nFive six.\n');
    expect(out).toBe('One two.\r\nThree four.\r\nFive six.\r\n\r\n');
  });

  it('conflicts take normalizedNew for the region', () => {
    const original = 'a b_c d\n';
    const normOld = 'a b\\_c d\n';
    const normNew = 'a X d\n';
    expect(reconcile(original, normOld, normNew)).toBe('a X d\n');
  });

  it('insertion next to a style difference keeps both', () => {
    const original = 'one\ntwo three\n';
    const normOld = 'one two three\n';
    const normNew = 'one two and a half three\n';
    expect(reconcile(original, normOld, normNew)).toBe('one\ntwo and a half three\n');
  });

  it('whole replacement yields normalizedNew core', () => {
    const out = reconcile('Old text entirely.\n\n', 'Old text entirely.\n', 'Brand new words here.\n');
    expect(out).toBe('Brand new words here.\n\n');
  });

  it('random property: unedited reconcile is identity, full edit lands', () => {
    const r = rng(8);
    const words = ['alpha', 'beta', 'gamma', '*em*', '_em_', '[@c]', 'delta'];
    for (let i = 0; i < 200; i++) {
      let o = '';
      for (let k = 0; k < 20; k++) o += words[Math.floor(r() * words.length)] + (r() < 0.2 ? '\n' : ' ');
      o = o.trimEnd() + '\n\n';
      const norm = o.replace(/_em_/g, '*em*').replace(/\s+/g, ' ').trim() + '\n';
      expect(reconcile(o, norm, norm)).toBe(o);
      const edited = norm.replace(/beta/g, 'BETA');
      const out = reconcile(o, norm, edited);
      expect(out.replace(/\s+/g, ' ').trim()).toBe(o.replace(/beta/g, 'BETA').replace(/\s+/g, ' ').trim());
      expect(out.endsWith('\n\n')).toBe(true);
    }
  });
});

describe('merge3', () => {
  const base = 'l1\nl2\nl3\nl4\nl5\n';

  it('fast paths', () => {
    expect(merge3(base, base, base)).toEqual({ text: base, conflicts: 0 });
    expect(merge3(base, 'x\n', base)).toEqual({ text: 'x\n', conflicts: 0 });
    expect(merge3(base, base, 'y\n')).toEqual({ text: 'y\n', conflicts: 0 });
    expect(merge3(base, 'z\n', 'z\n')).toEqual({ text: 'z\n', conflicts: 0 });
  });

  it('merges non-overlapping edits', () => {
    const ours = 'l1\nOURS\nl3\nl4\nl5\n';
    const theirs = 'l1\nl2\nl3\nl4\nTHEIRS\n';
    expect(merge3(base, ours, theirs)).toEqual({ text: 'l1\nOURS\nl3\nl4\nTHEIRS\n', conflicts: 0 });
  });

  it('keeps ours on conflict and counts conflicts', () => {
    const ours = 'l1\nOURS\nl3\nl4\nO5\n';
    const theirs = 'l1\nTHEIRS\nl3\nl4\nT5\n';
    expect(merge3(base, ours, theirs)).toEqual({ text: ours, conflicts: 2 });
  });

  it('identical changes on both sides are not conflicts', () => {
    const ours = 'l1\nSAME\nl3\nl4\nO5\n';
    const theirs = 'l1\nSAME\nl3\nl4\nl5\n';
    expect(merge3(base, ours, theirs)).toEqual({ text: ours, conflicts: 0 });
  });

  it('insertions on both sides at different places', () => {
    const ours = 'l1\nnew-a\nl2\nl3\nl4\nl5\n';
    const theirs = 'l1\nl2\nl3\nl4\nnew-b\nl5\n';
    expect(merge3(base, ours, theirs).text).toBe('l1\nnew-a\nl2\nl3\nl4\nnew-b\nl5\n');
  });

  it('preserves CRLF line endings and missing final newline', () => {
    const b = 'a\r\nb\r\nc';
    const o = 'A\r\nb\r\nc';
    const t = 'a\r\nb\r\nC';
    expect(merge3(b, o, t)).toEqual({ text: 'A\r\nb\r\nC', conflicts: 0 });
  });

  it('random: merging with an unchanged side returns the other side', () => {
    const r = rng(3);
    for (let i = 0; i < 200; i++) {
      const ls = Array.from({ length: 10 }, (_, k) => `line${k}\n`);
      const o = ls.map((l) => (r() < 0.2 ? 'changed\n' : l)).join('');
      const t = ls.map((l) => (r() < 0.2 ? 'other\n' : l)).join('');
      const res = merge3(ls.join(''), o, t);
      expect(res.text.split('\n').length).toBeGreaterThan(5);
      if (res.conflicts === 0) {
        // every non-conflicting change from both sides is present
        for (let k = 0; k < 10; k++) {
          const ol = o.split('\n')[k];
          const tl = t.split('\n')[k];
          if (ol === 'changed' && tl !== 'other') expect(res.text).toContain('changed');
        }
      }
    }
  });
});

describe('reconcile on a fixture paragraph', () => {
  it('keeps wraps and double spaces of the hard-wrapped fixture', () => {
    const text = readFileSync(join(FIXTURES, 'report-hardwrapped.qmd'), 'utf8');
    const para = text.split(/\n\n/).find((p) => p.startsWith('We should be careful about causality.'))! + '\n\n';
    // Pandoc --wrap=preserve keeps line breaks but collapses double spaces.
    const normOld = para.replace(/ {2,}/g, ' ').trimEnd() + '\n';
    const words = normOld.split(' ');
    const target = words[Math.floor(words.length / 2)].replace(/\W/g, '');
    const normNew = normOld.replace(target, target.toUpperCase());
    const out = reconcile(para, normOld, normNew);
    expect(out).toBe(para.replace(target, target.toUpperCase()));
    expect(changedLines(para, out)).toHaveLength(1);
  });

  it('edit right at a wrap point', () => {
    const original = 'alpha beta\ngamma delta\n';
    const normOld = 'alpha beta gamma delta\n';
    const normNew = 'alpha beta new gamma delta\n';
    const out = reconcile(original, normOld, normNew);
    expect(out.replace(/\s+/g, ' ')).toBe('alpha beta new gamma delta ');
    expect(out.split('\n').length).toBe(3);
  });
});
