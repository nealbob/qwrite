import { describe, expect, it } from 'vitest';
import type { AuthorInfo, Change } from '@qwrite/core/types';
import { AuthorBook, byFilter, countsByAuthor, matchesFilter } from './authors';

const authors: AuthorInfo[] = [
  { name: 'Neal', kind: 'human', handle: 'neal', color: 'human' },
  { name: 'Outside edit', kind: 'ai', handle: 'outside-edit', color: 'outside' },
  { name: 'Claude Code', kind: 'ai', handle: 'claude-code', color: 'c0' },
  { name: 'Cursor', kind: 'ai', handle: 'cursor', color: 'c1' },
  { name: 'Seventh', kind: 'ai', handle: 'seventh', color: 'c7' },
];

const ch = (author: string, authorKind: 'human' | 'ai' = 'ai') => ({ author, authorKind }) as Change;

describe('author colours', () => {
  const book = new AuthorBook(authors, 'Neal');
  it('gives the human blue and every other author its own slot (wrapping the palette)', () => {
    expect(book.cls('Neal', 'human')).toBe('qw-by-human');
    expect(book.cls('Claude Code', 'ai')).toBe('qw-by-ai qw-col-c0');
    expect(book.cls('Cursor', 'ai')).toBe('qw-by-ai qw-col-c1');
    expect(book.cls('Seventh', 'ai')).toBe('qw-by-ai qw-col-c1');
    expect(book.cls('Outside edit', 'ai')).toBe('qw-by-ai qw-col-outside');
    expect(book.cls('Unknown', 'ai')).toBe('qw-by-ai qw-col-c0');
  });

  it('gives Pre-existing and Template text neutral colours of their own, never "me"', () => {
    const b = new AuthorBook(
      [...authors, { name: 'Pre-existing', kind: 'human', self: false, handle: 'pre-existing', color: 'prehistory' }, { name: 'Template', kind: 'human', self: false, handle: 'template', color: 'template' }],
      'Neal',
    );
    expect(b.cls('Pre-existing', 'human')).toBe('qw-by-ai qw-col-prehistory');
    expect(b.cls('Template', 'human')).toBe('qw-by-ai qw-col-template');
    // By name alone (an older server's list) and the "Template: <title>" credit of earlier documents.
    expect(book.cls('Pre-existing', 'ai')).toBe('qw-by-ai qw-col-prehistory');
    expect(book.cls('Template: Report', 'ai')).toBe('qw-by-ai qw-col-template');
    expect(b.aiAuthors().map((a) => a.name)).not.toContain('Template');
  });

  it('resolves comment handles to authors', () => {
    expect(book.handle('neal')).toEqual({ name: 'Neal', human: true, cls: 'qw-by-human' });
    expect(book.handle('cursor')).toEqual({ name: 'Cursor', human: false, cls: 'qw-by-ai qw-col-c1' });
    expect(book.handle('claude-code').name).toBe('Claude Code');
    expect(book.isAi('cursor')).toBe(true);
    expect(book.isAi('claude')).toBe(true);
    expect(book.isAi('neal')).toBe(false);
    expect(book.aiAuthors().map((a) => a.name)).toEqual(['Claude Code', 'Cursor', 'Seventh']);
  });

  it('filters and counts per author', () => {
    expect(matchesFilter(ch('Cursor'), byFilter('Cursor'))).toBe(true);
    expect(matchesFilter(ch('Claude Code'), byFilter('Cursor'))).toBe(false);
    expect(matchesFilter(ch('Neal', 'human'), 'human')).toBe(true);
    expect(matchesFilter(ch('Neal', 'human'), 'ai')).toBe(false);
    const list = [ch('Cursor'), ch('Claude Code'), ch('Cursor'), ch('Neal', 'human')];
    expect(countsByAuthor(list, book).map((x) => [x.name, x.n])).toEqual([
      ['Claude Code', 1],
      ['Cursor', 2],
    ]);
  });
});

describe('human collaborators', () => {
  const people: AuthorInfo[] = [
    { name: 'Neal', kind: 'human', self: true, handle: 'neal', color: 'human' },
    { name: 'Rosa', kind: 'human', self: false, handle: 'rosa', color: 'c0' },
    { name: 'Claude', kind: 'ai', self: false, handle: 'claude', color: 'c1' },
  ];
  const book = new AuthorBook(people, 'Neal');
  const rosa = { author: 'Rosa', authorKind: 'human', self: false } as Change;
  const mine = { author: 'Neal', authorKind: 'human', self: true } as Change;
  it('are coloured from the palette, are not "mine", and count with the others', () => {
    expect(book.cls('Rosa', 'human')).toBe('qw-by-ai qw-col-c0');
    expect(book.cls('Neal', 'human')).toBe('qw-by-human');
    expect(book.handle('rosa')).toEqual({ name: 'Rosa', human: false, cls: 'qw-by-ai qw-col-c0' });
    expect(book.isAi('rosa')).toBe(false);
    expect(matchesFilter(rosa, 'human')).toBe(false);
    expect(matchesFilter(mine, 'human')).toBe(true);
    expect(matchesFilter(rosa, byFilter('Rosa'))).toBe(true);
    expect(countsByAuthor([rosa, mine], book).map((x) => [x.name, x.n])).toEqual([['Rosa', 1]]);
    // only AI authors are offered when re-attributing ("Who made this?")
    expect(book.aiAuthors().map((a) => a.name)).toEqual(['Claude']);
  });
});
