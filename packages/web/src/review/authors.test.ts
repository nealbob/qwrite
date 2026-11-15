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
