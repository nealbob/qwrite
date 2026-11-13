import { describe, expect, it } from 'vitest';
import { computeChanges, foldEdit } from './changes.js';
import type { Version } from './types.js';

const H = (text: string): Version => ({ text, author: 'Neal', authorKind: 'human' });
const A = (text: string, message = 'AI edit'): Version => ({ text, author: 'Claude', authorKind: 'ai', message });

describe('foldEdit', () => {
  it('returns the new text when nothing is pending', () => {
    expect(foldEdit('one two', 'one two', 'one two three')).toBe('one two three');
  });

  it('applies the edit away from pending AI changes and keeps them pending', () => {
    const base = 'The cat sat on the mat.\n\nSecond para here.\n';
    const ai = 'The cat sat on the big mat.\n\nSecond para here.\n';
    const human = 'The cat sat on the big mat.\n\nSecond paragraph here, edited.\n';
    const folded = foldEdit(base, ai, human);
    expect(folded).toBe('The cat sat on the mat.\n\nSecond paragraph here, edited.\n');
    const r = computeChanges([H(folded), A(human)]);
    expect(r.changes.map((c) => [c.authorKind, c.inserted])).toEqual([['ai', 'big ']]);
  });

  it('keeps a pending AI region pending when the human edits inside it', () => {
    const base = 'Results were good.';
    const ai = 'Results were very fast.';
    const human = 'Results were very quick.';
    const folded = foldEdit(base, ai, human);
    expect(folded).toBe(base);
  });

  it('places an edit touching a pending insertion next to it', () => {
    const base = 'A C';
    const ai = 'A B C';
    const human = 'A B D C';
    const folded = foldEdit(base, ai, human);
    // the human's "D" joins the baseline; the AI's "B" stays pending
    expect(computeChanges([H(folded), A(human)]).changes.map((c) => c.inserted.trim())).toEqual(['B']);
  });

  it('carries whitespace-only edits (indentation, blank lines)', () => {
    expect(foldEdit('z a\n  b', 'y a\n  b', 'y a\n    b')).toBe('z a\n    b');
    const b = 'one\n\nP2 text.\n';
    const p = 'one AI\n\nP2 text.\n';
    const n = 'one AI\n\nP2\n\ntext.\n';
    expect(foldEdit(b, p, n)).toBe('one\n\nP2\n\ntext.\n');
  });

  it('converges over a long random sequence of human edits with an AI change pending', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const words = ['alpha', 'beta', 'gamma', 'delta', 'eps', 'zeta'];
    let base = 'Intro text.\n\nMiddle MARKER part.\n\nEnd text.\n';
    let cur = base.replace('MARKER', 'MARKER inserted-by-ai');
    for (let i = 0; i < 60; i++) {
      // edit the first or last paragraph only (never the AI region)
      const paras = cur.split('\n\n');
      const k = rnd() < 0.5 ? 0 : paras.length - 1;
      const w = paras[k].split(' ');
      w.splice(Math.floor(rnd() * w.length), rnd() < 0.3 && w.length > 2 ? 1 : 0, words[Math.floor(rnd() * words.length)]);
      paras[k] = w.join(' ');
      const next = paras.join('\n\n');
      base = foldEdit(base, cur, next);
      cur = next;
      const ch = computeChanges([H(base), A(cur)]).changes;
      expect(ch.map((c) => c.inserted.trim())).toEqual(['inserted-by-ai']);
    }
  });
});

describe('computeChanges absorbHuman', () => {
  it('credits a human tweak inside an AI change to the AI change', () => {
    const v = [H('Results were good.'), A('Results were very fast.', 'Stronger'), H('Results were very quick.')];
    const plain = computeChanges(v);
    expect(new Set(plain.changes.map((c) => c.authorKind))).toEqual(new Set(['ai', 'human']));
    const r = computeChanges(v, { absorbHuman: true });
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]).toMatchObject({ authorKind: 'ai', kind: 'replace', deleted: 'good', inserted: 'very quick', message: 'Stronger' });
    // authorship still tells the truth
    expect(r.authorship.some((a) => a.authorKind === 'human' && 'Results were very quick.'.slice(a.start, a.end).includes('quick'))).toBe(true);
  });

  it('leaves human-only regions alone', () => {
    const r = computeChanges([H('a b c'), H('a b c d')], { absorbHuman: true });
    expect(r.changes[0].authorKind).toBe('human');
  });
});
