import { describe, expect, it } from 'vitest';
import type { Change } from '@qwrite/core/types';
import { AuthorBook } from './authors';
import { metaFieldSegments } from './metaChanges';

function makePayload(yaml: string) {
  return {
    text: yaml + '\nBody paragraph.\n',
    blocks: [{ id: 'b0', index: 0, kind: 'yaml' as const, start: 0, end: yaml.length, source: yaml, ast: [] }],
  };
}

function makeChange(partial: Partial<Change> & Pick<Change, 'curStart' | 'curEnd' | 'deleted' | 'inserted'>): Change {
  return {
    id: 'c1',
    kind: partial.deleted && partial.inserted ? 'replace' : partial.deleted ? 'delete' : 'insert',
    author: 'You',
    authorKind: 'human',
    date: '2026-12-16T00:00:00Z',
    baseStart: 0,
    baseEnd: 0,
    shas: ['abc'],
    ...partial,
  };
}

describe('metaFieldSegments', () => {
  const book = new AuthorBook([{ name: 'You', handle: 'you', kind: 'human', color: 'human' }]);

  it('shows inline deletion and insertion for an edited quoted title', () => {
    const yaml = '---\ntitle: "QWrite User Manual"\n---\n';
    const payload = makePayload(yaml);
    const manualStart = yaml.indexOf('Manual');
    const c = makeChange({
      curStart: manualStart,
      curEnd: manualStart + 'Manual'.length,
      deleted: 'Guide',
      inserted: 'Manual',
    });
    const segs = metaFieldSegments(payload, 'title', [c], 'all', book);
    expect(segs).toEqual([
      { kind: 'text', text: 'QWrite User ' },
      { kind: 'del', text: 'Guide', changeId: 'c1', author: 'You', cls: book.cls('You', 'human') },
      { kind: 'ins', text: 'Manual', changeId: 'c1', author: 'You', cls: book.cls('You', 'human') },
    ]);
  });

  it('shows pure deletion inside an unquoted title', () => {
    const yaml = '---\ntitle: QWrite Guide\n---\n';
    const payload = makePayload(yaml);
    const at = yaml.indexOf('Guide');
    const c = makeChange({ curStart: at, curEnd: at, deleted: 'User ', inserted: '' });
    const segs = metaFieldSegments(payload, 'title', [c], 'all', book);
    expect(segs).toEqual([
      { kind: 'text', text: 'QWrite ' },
      { kind: 'del', text: 'User ', changeId: 'c1', author: 'You', cls: book.cls('You', 'human') },
      { kind: 'text', text: 'Guide' },
    ]);
  });

  it('strips YAML quote delimiters when a change touches quotes', () => {
    const yaml = '---\ntitle: "Hello: World"\n---\n';
    const payload = makePayload(yaml);
    const quoteStart = yaml.indexOf('"');
    const quoteEnd = yaml.lastIndexOf('"') + 1;
    const c = makeChange({
      curStart: quoteStart,
      curEnd: quoteEnd,
      deleted: 'Hello World',
      inserted: '"Hello: World"',
    });
    const segs = metaFieldSegments(payload, 'title', [c], 'all', book);
    expect(segs).toEqual([
      { kind: 'del', text: 'Hello World', changeId: 'c1', author: 'You', cls: book.cls('You', 'human') },
      { kind: 'ins', text: 'Hello: World', changeId: 'c1', author: 'You', cls: book.cls('You', 'human') },
    ]);
  });

  it('returns null when changes are on a different YAML key', () => {
    const yaml = '---\ntitle: "My Doc"\nsubtitle: "Updated"\n---\n';
    const payload = makePayload(yaml);
    const start = yaml.indexOf('Updated');
    const c = makeChange({ curStart: start, curEnd: start + 7, deleted: 'Old', inserted: 'Updated' });
    expect(metaFieldSegments(payload, 'title', [c], 'all', book)).toBeNull();
  });
});
