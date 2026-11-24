import { describe, expect, it } from 'vitest';
import { isMemoryName, memoryApplies, mergeMemoryTags, normalizeMemoryTags, slugTag, sortMemories } from './memory.js';

describe('memory tags', () => {
  it('normalises strings, lists and case', () => {
    expect(normalizeMemoryTags({ genre: 'Journal article', venue: ['ABARES', 'abares', 'JQAS'], audience: 'economists, policy makers', other: 1 })).toEqual({
      genre: ['journal-article'],
      venue: ['abares', 'jqas'],
      audience: ['economists', 'policy-makers'],
    });
    expect(normalizeMemoryTags(null)).toEqual({ genre: [], venue: [], audience: [] });
    expect(slugTag('  Op-ed ')).toBe('op-ed');
  });

  it('merges without duplicates', () => {
    expect(mergeMemoryTags(normalizeMemoryTags({ genre: 'report' }), normalizeMemoryTags({ genre: 'report', venue: 'abares' }), null)).toEqual({
      genre: ['report'],
      venue: ['abares'],
      audience: [],
    });
  });

  it('applies when every named dimension shares a tag', () => {
    const doc = normalizeMemoryTags({ genre: 'journal-article', venue: 'jqas' });
    const e = (t: object) => ({ appliesTo: normalizeMemoryTags(t) });
    expect(memoryApplies(e({}), doc)).toBe(true);
    expect(memoryApplies(e({ genre: ['report', 'journal-article'] }), doc)).toBe(true);
    expect(memoryApplies(e({ genre: 'journal-article', venue: 'abares' }), doc)).toBe(false);
    expect(memoryApplies(e({ audience: 'economists' }), doc)).toBe(false);
    expect(memoryApplies(e({ genre: 'op-ed' }), normalizeMemoryTags({}))).toBe(false);
  });

  it('sorts by precedence then name', () => {
    const s = sortMemories([
      { scope: 'user' as const, name: 'a' },
      { scope: 'project' as const, name: 'z' },
      { scope: 'template' as const, name: 'b' },
      { scope: 'project' as const, name: 'c' },
    ]);
    expect(s.map((x) => `${x.scope}/${x.name}`)).toEqual(['project/c', 'project/z', 'template/b', 'user/a']);
  });

  it('checks names', () => {
    expect(isMemoryName('claim-first-paragraphs')).toBe(true);
    expect(isMemoryName('Claim')).toBe(false);
    expect(isMemoryName('../x')).toBe(false);
    expect(isMemoryName('')).toBe(false);
  });
});
