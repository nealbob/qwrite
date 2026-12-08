import { describe, expect, it } from 'vitest';
import { addedValue, analyzeFrontMatter, editedValue, fieldText, newKeyError, snippetOf, yamlError, yamlInner } from './frontmatter';

const INNER = `title: T
draft: true
toc-depth: 2
lang: en  # comment
notes: |
  one
  two
keywords:
  - a
  - b
filters: [x.lua] # why
format:
  html:  # fmt
    toc: true   # inner
expr: !expr 1 + 1
base: &b
  k: 1
copy: *b
empty:
`;

describe('front matter fields', () => {
  it('finds the inside of the block', () => {
    expect(yamlInner('---\ntitle: a\n---\n')).toBe('title: a\n');
    expect(yamlInner('---\n---\n')).toBe('');
    expect(yamlInner('# no')).toBeNull();
  });

  it('classifies each top-level key', () => {
    const kinds = Object.fromEntries(analyzeFrontMatter(INNER).map((f) => [f.key, f.kind]));
    expect(kinds).toEqual({
      title: 'string',
      draft: 'boolean',
      'toc-depth': 'number',
      lang: 'string',
      notes: 'text',
      keywords: 'list',
      filters: 'yaml', // a list with a comment is edited as YAML so the comment survives
      format: 'yaml',
      expr: 'special',
      base: 'special',
      copy: 'special',
      empty: 'string',
    });
  });

  it('gives a YAML value as a dedented snippet with its comments', () => {
    const f = analyzeFrontMatter(INNER);
    const get = (k: string) => f.find((x) => x.key === k)!;
    expect(get('format').snippet).toBe('html:  # fmt\n  toc: true   # inner');
    expect(get('filters').snippet).toBe('[x.lua] # why');
    expect(get('notes').snippet).toBe('|\none\ntwo');
    expect(get('expr').snippet).toBe('!expr 1 + 1');
    expect(fieldText(get('keywords'))).toBe('a\nb');
    expect(fieldText(get('draft'))).toBe(true);
    expect(fieldText(get('empty'))).toBe('');
    expect(snippetOf(' \n    - a\n      b: 1\n    - c\n')).toBe('- a\n  b: 1\n- c');
  });

  it('turns edited text back into values', () => {
    const f = analyzeFrontMatter(INNER);
    const get = (k: string) => f.find((x) => x.key === k)!;
    expect(editedValue(get('toc-depth'), '3')).toEqual({ set: 3 });
    expect(editedValue(get('toc-depth'), 'x')).toEqual({ error: 'Not a number.' });
    expect(editedValue(get('keywords'), 'a\n\n c \n')).toEqual({ set: ['a', 'c'] });
    expect(editedValue(get('lang'), ' fr ')).toEqual({ set: 'fr' });
    expect(editedValue(get('format'), 'pdf: default # c')).toEqual({ raw: 'pdf: default # c' });
    expect(editedValue(get('format'), 'pdf: [')).toHaveProperty('error');
    expect(editedValue(get('expr'), 'x')).toHaveProperty('error');
  });

  it('reads added values as YAML only when they are not plain text', () => {
    expect(addedValue('en-GB')).toEqual({ set: 'en-GB' });
    expect(addedValue('Note: a colon')).toEqual({ set: 'Note: a colon' });
    expect(addedValue('true')).toEqual({ raw: 'true' });
    expect(addedValue('[a, b]')).toEqual({ raw: '[a, b]' });
    expect(addedValue('C# rocks #1')).toEqual({ set: 'C# rocks #1' });
    expect(addedValue('  ')).toHaveProperty('error');
  });

  it('checks new keys and YAML text', () => {
    expect(newKeyError('lang', ['title'])).toBeNull();
    expect(newKeyError('title', ['title'])).toMatch(/already/);
    expect(newKeyError('', [])).toMatch(/name/);
    expect(newKeyError('a: b', [])).toMatch(/letters/);
    expect(yamlError('a: 1')).toBeNull();
    expect(yamlError('a: [')).toBeTruthy();
    expect(yamlError('a: 1\n---')).toBeTruthy();
  });
});
