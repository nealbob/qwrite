import { describe, expect, it } from 'vitest';
import { authorNamePatch, cleanMultiline, cleanTitle, editableAuthorName, metaFieldPatch, titlePatch } from './title';

describe('title field', () => {
  it('sets a changed title, and ignores no-ops and an emptied field (restored, not removed)', () => {
    expect(titlePatch('Old', 'New title')).toEqual({ set: { title: 'New title' }, unset: [] });
    expect(titlePatch('Old', '  Old ')).toBeNull();
    expect(titlePatch('Old', '   ')).toBeNull();
    expect(titlePatch('', '')).toBeNull();
    expect(titlePatch(null, '')).toBeNull();
    expect(titlePatch(null, 'A *new* one')).toEqual({ set: { title: 'A *new* one' }, unset: [] });
  });
  it('patches other plain fields the same way; multi-line ones keep their lines', () => {
    expect(metaFieldPatch('subtitle', null, ' A sub ')).toEqual({ set: { subtitle: 'A sub' }, unset: [] });
    expect(metaFieldPatch('date', 'today', 'today')).toBeNull();
    expect(metaFieldPatch('abstract', 'Old', 'Para one.  \n\nPara two.\n\n', true)).toEqual({ set: { abstract: 'Para one.\n\nPara two.' }, unset: [] });
    expect(metaFieldPatch('abstract', 'Old', '\n \n', true)).toBeNull();
    expect(metaFieldPatch('abstract', 'One\nTwo\n', 'One\nTwo', true)).toBeNull();
    expect(metaFieldPatch('abstract', 'One\n', 'One\nTwo ', true)).toEqual({ set: { abstract: 'One\nTwo\n' }, unset: [] });
    expect(cleanMultiline('a\r\nb ')).toBe('a\nb');
  });
  it('renames an author, keeping the rest of a structured entry', () => {
    expect(authorNamePatch('Ann', 0, 'Anne')).toEqual({ set: { author: 'Anne' }, unset: [] });
    expect(authorNamePatch(['Ann', 'Bob'], 1, 'Rob')).toEqual({ set: { author: ['Ann', 'Rob'] }, unset: [] });
    const structured = [{ name: 'Ann', affiliations: ['U'] }, 'Bob'];
    expect(authorNamePatch(structured, 0, 'Anne')).toEqual({ set: { author: [{ name: 'Anne', affiliations: ['U'] }, 'Bob'] }, unset: [] });
    expect(authorNamePatch(structured, 0, 'Ann')).toBeNull();
    expect(authorNamePatch(structured, 0, '  ')).toBeNull();
    expect(authorNamePatch([{ name: { given: 'A', family: 'B' } }], 0, 'X')).toBeNull();
    expect(editableAuthorName({ name: { given: 'A' } })).toBeNull();
    expect(editableAuthorName({ name: 'A', email: 'e' })).toBe('A');
  });
  it('keeps the title on one line', () => {
    expect(cleanTitle('Two\nlines here ')).toBe('Two lines here');
    expect(cleanTitle('Two\nlines here ')).toBe('Two lines here');
  });
});
