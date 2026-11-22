import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { CompletionContext } from '@codemirror/autocomplete';
import { citeCompletions, citeExtensions, findKeys } from './cite';
import { sourceLanguage } from './language';

const bib = [
  { id: 'smith2020', type: 'book', title: 'Water Markets', author: [{ family: 'Smith' }], issued: { 'date-parts': [[2020]] } },
  { id: 'jones2019', type: 'article', title: 'Footy Ratings', author: [{ family: 'Jones' }], issued: { 'date-parts': [[2019]] } },
];

function complete(doc: string, pos = doc.length, library?: (q: string) => Promise<any[]>) {
  const state = EditorState.create({ doc, extensions: [sourceLanguage(), citeExtensions({ bib, xrefs: {}, loaded: true, searchLibrary: library })] });
  return citeCompletions(new CompletionContext(state, pos, false));
}

describe('findKeys', () => {
  it('finds @key, -@key and @{key}, not e-mail addresses', () => {
    const ks = findKeys('See [@smith2020, p. 3; -@jones2019] and @{odd key.} but not me@example.com.');
    expect(ks.map((k) => k.key)).toEqual(['smith2020', 'jones2019', 'odd key.']);
    expect(ks[0]).toMatchObject({ from: 5, to: 15 });
  });
  it('drops sentence punctuation after a key', () => {
    expect(findKeys('as @smith2020.').map((k) => k.key)).toEqual(['smith2020']);
  });
});

describe('citeCompletions', () => {
  it('offers matching keys after @', async () => {
    const r = await complete('As shown by @smi');
    expect(r?.from).toBe(12);
    expect(r?.options.map((o) => o.label)).toEqual(['@smith2020']);
  });
  it('matches author and title words too, and keeps a leading - outside the replaced range', async () => {
    const r = await complete('[-@footy');
    expect(r?.from).toBe(2);
    expect(r?.options[0].apply).toBe('@jones2019');
  });
  it('offers everything on a bare @', async () => {
    expect((await complete('text @'))?.options).toHaveLength(2);
  });
  it('stays quiet in e-mail addresses and code', async () => {
    expect(await complete('mail me@smi')).toBeNull();
    expect(await complete('```\n@smi\n```', 8)).toBeNull();
  });
  it('adds Zotero items not yet in the bibliography, after the references', async () => {
    const hits = [
      { id: 'users/1/items/AAAA', library: 'My Library', title: 'Water Markets', authors: 'Smith', year: '2020', container: '', doc: '', doi: '', inBib: 'smith2020' },
      { id: 'users/1/items/BBBB', library: 'My Library', title: 'Water Rights', authors: 'Lee', year: '2018', container: '', doi: '' },
    ];
    const r = await complete('see @wat', undefined, async () => hits);
    expect(r?.options.map((o) => [o.label, typeof o.section === 'object' ? o.section.name : o.section])).toEqual([
      ['@smith2020', 'References'],
      ['Lee 2018', 'From Zotero'],
    ]);
  });
});
