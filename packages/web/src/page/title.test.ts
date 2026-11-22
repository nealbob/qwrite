import { describe, expect, it } from 'vitest';
import { cleanTitle, titlePatch } from './title';

describe('title field', () => {
  it('sets a changed title, and ignores no-ops and an emptied field (restored, not removed)', () => {
    expect(titlePatch('Old', 'New title')).toEqual({ set: { title: 'New title' }, unset: [] });
    expect(titlePatch('Old', '  Old ')).toBeNull();
    expect(titlePatch('Old', '   ')).toBeNull();
    expect(titlePatch('', '')).toBeNull();
    expect(titlePatch(null, '')).toBeNull();
    expect(titlePatch(null, 'A *new* one')).toEqual({ set: { title: 'A *new* one' }, unset: [] });
  });
  it('keeps the title on one line', () => {
    expect(cleanTitle('Two\nlines here ')).toBe('Two lines here');
    expect(cleanTitle('Two\nlines here ')).toBe('Two lines here');
  });
});
