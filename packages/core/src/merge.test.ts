import { describe, expect, it } from 'vitest';
import { applyConflictChoices, mergeQmd3 } from './merge.js';

describe('mergeQmd3', () => {
  it('merges edits on different lines cleanly', () => {
    const base = '# Title\n\nFirst paragraph.\n\nSecond paragraph.\n';
    const ours = '# Title\n\nFirst paragraph edited.\n\nSecond paragraph.\n';
    const theirs = '# Title\n\nFirst paragraph.\n\nSecond paragraph updated.\n';
    const res = mergeQmd3(base, ours, theirs);
    expect(res.conflicts).toEqual([]);
    expect(res.text).toBe('# Title\n\nFirst paragraph edited.\n\nSecond paragraph updated.\n');
  });

  it('merges edits to different sentences in the same paragraph with zero conflicts', () => {
    const base = 'The quick brown fox jumps over the lazy dog. Meanwhile, the cat sleeps on the warm mat.\n';
    const ours = 'The swift brown fox jumps over the lazy dog. Meanwhile, the cat sleeps on the warm mat.\n';
    const theirs = 'The quick brown fox jumps over the lazy dog. Meanwhile, the cat naps on the warm rug.\n';
    const res = mergeQmd3(base, ours, theirs);
    expect(res.conflicts).toEqual([]);
    expect(res.text).toBe('The swift brown fox jumps over the lazy dog. Meanwhile, the cat naps on the warm rug.\n');
  });

  it('reports a word-level conflict when both authors edit the same word and applies choices', () => {
    const base = 'The cat sat on the mat.\n';
    const ours = 'The big cat sat on the mat.\n';
    const theirs = 'The small cat sat on the mat.\n';
    const res = mergeQmd3(base, ours, theirs);
    expect(res.conflicts).toHaveLength(1);
    const c = res.conflicts[0];
    expect(c.ours).toBe('big ');
    expect(c.theirs).toBe('small ');
    expect(c.blockKind).toBe('paragraph');
    expect(res.text).toBe(ours);

    expect(applyConflictChoices(res.text, res.conflicts, { [c.id]: 'ours' })).toBe(ours);
    expect(applyConflictChoices(res.text, res.conflicts, { [c.id]: 'theirs' })).toBe(theirs);
  });

  it('merges non-conflicting words in the same paragraph while isolating a single conflicting word', () => {
    const base = 'The cat sat on the old mat near the door.\n';
    const ours = 'The big cat sat on the old mat near the window.\n';
    const theirs = 'The small cat sat on the new mat near the door.\n';
    const res = mergeQmd3(base, ours, theirs);
    expect(res.conflicts).toHaveLength(1);
    const c = res.conflicts[0];
    expect(c.ours).toBe('big ');
    expect(c.theirs).toBe('small ');
    // Both non-conflicting edits ("new mat" from theirs, "window" from ours) are already merged!
    expect(res.text).toBe('The big cat sat on the new mat near the window.\n');
    expect(applyConflictChoices(res.text, res.conflicts, { [c.id]: 'theirs' })).toBe(
      'The small cat sat on the new mat near the window.\n',
    );
  });

  it('keeps YAML front matter conflicts at block/line level instead of word-merging', () => {
    const base = '---\ntitle: "Draft Report"\nauthor: Neal\n---\n\nBody text.\n';
    const ours = '---\ntitle: "Final Report"\nauthor: Neal\n---\n\nBody text.\n';
    const theirs = '---\ntitle: "Draft Paper"\nauthor: Neal\n---\n\nBody text.\n';
    const res = mergeQmd3(base, ours, theirs);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0].blockKind).toBe('yaml');
    expect(res.conflicts[0].ours).toContain('Final Report');
    expect(res.conflicts[0].theirs).toContain('Draft Paper');
    expect(applyConflictChoices(res.text, res.conflicts, { [res.conflicts[0].id]: 'theirs' })).toBe(theirs);
  });

  it('keeps fenced code chunk conflicts at line/block level', () => {
    const base = '```python\nx = a + b\n```\n';
    const ours = '```python\nx = a * b\n```\n';
    const theirs = '```python\nx = a - c\n```\n';
    const res = mergeQmd3(base, ours, theirs);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0].blockKind).toBe('code');
    expect(applyConflictChoices(res.text, res.conflicts, { [res.conflicts[0].id]: 'theirs' })).toBe(theirs);
  });

  it('handles identical edits on both sides without conflict', () => {
    const base = 'Hello world.\n';
    const same = 'Hello QWrite.\n';
    const res = mergeQmd3(base, same, same);
    expect(res.conflicts).toEqual([]);
    expect(res.text).toBe(same);
  });
});
