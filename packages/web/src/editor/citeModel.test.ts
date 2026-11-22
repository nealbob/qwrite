import { describe, expect, it } from 'vitest';
import { buildCitations, citeMarkdown, citeNodeData, keyRef, nextStyle, parseBracketCitation, parseCite, type CiteModel } from './citeModel';

// Pandoc 3's JSON for some citations (citationNoteNum / hash zeroed).
const c = (id: string, mode: string, prefix: unknown[] = [], suffix: unknown[] = []) => ({
  citationId: id,
  citationPrefix: prefix,
  citationSuffix: suffix,
  citationMode: { t: mode },
  citationNoteNum: 0,
  citationHash: 0,
});
const S = (s: string) => ({ t: 'Str', c: s });
const SP = { t: 'Space' };

const inText = [[c('a', 'AuthorInText', [], [S('p. 30')])], [S('@a'), SP, S('[p.'), SP, S('30]')]];
const paren = [
  [c('a', 'NormalCitation', [S('see')], [S(','), SP, S('p. 3')]), c('b', 'NormalCitation', [S('also')])],
  [S('[see'), SP, S('@a,'), SP, S('p.'), SP, S('3;'), SP, S('also'), SP, S('@b]')],
];
const year = [[c('a', 'SuppressAuthor')], [S('[-@a]')]];

describe('parseCite', () => {
  it('reads the style and the prefix / suffix text', () => {
    expect(parseCite(inText)).toMatchObject({ style: 'intext', items: [{ key: 'a', prefix: '', suffix: 'p. 30' }] });
    expect(parseCite(paren)).toMatchObject({
      style: 'paren',
      items: [
        { key: 'a', prefix: 'see', suffix: 'p. 3' },
        { key: 'b', prefix: 'also', suffix: '' },
      ],
    });
    expect(parseCite(year).style).toBe('year');
  });
});

describe('citeMarkdown', () => {
  it('writes each style as Pandoc does', () => {
    expect(citeMarkdown(parseCite(inText))).toBe('@a [p. 30]');
    expect(citeMarkdown(parseCite(paren))).toBe('[see @a, p. 3; also @b]');
    expect(citeMarkdown(parseCite(year))).toBe('[-@a]');
  });

  it('switches style, dropping the prefix an in-text reference cannot have', () => {
    const m = parseCite(paren);
    expect(citeMarkdown({ ...m, style: 'intext' })).toBe('@a [p. 3; also @b]');
    expect(citeMarkdown({ ...m, style: 'year' })).toBe('[see -@a, p. 3; also -@b]');
    expect(citeMarkdown({ ...parseCite(inText), style: 'paren' })).toBe('[@a, p. 30]');
  });

  it('accepts a suffix typed with its comma, and braces odd keys', () => {
    const m: CiteModel = { style: 'paren', items: [{ key: 'smith2020', prefix: '', suffix: ', pp. 3-4' }] };
    expect(citeMarkdown(m)).toBe('[@smith2020, pp. 3-4]');
    expect(keyRef('doi.org/x.')).toBe('@{doi.org/x.}');
    expect(keyRef('a:b-c')).toBe('@a:b-c');
  });
});

describe('buildCitations', () => {
  it('sets the modes and keeps original inlines when the text is unchanged', () => {
    const orig = parseCite(paren);
    const built = buildCitations(orig);
    expect(built.map((x) => x.citationMode.t)).toEqual(['NormalCitation', 'NormalCitation']);
    expect(built[0].citationSuffix).toBe(orig.items[0].orig!.suffix);
    const intext = buildCitations({ ...orig, style: 'intext' });
    expect(intext.map((x) => x.citationMode.t)).toEqual(['AuthorInText', 'NormalCitation']);
    expect(intext[0].citationPrefix).toEqual([]);
    expect(intext[0].citationSuffix).toEqual([S('p.'), SP, S('3')]);
  });

  it('keeps formatting in an unchanged suffix', () => {
    const suffix = [S(','), SP, { t: 'Emph', c: [S('passim')] }];
    const m = parseCite([[c('a', 'NormalCitation', [], suffix)], [S('[@a,'), SP, S('*passim*]')]]);
    expect(m.items[0].suffix).toBe('passim');
    expect(buildCitations(m)[0].citationSuffix).toBe(suffix);
  });

  it('makes node data with the source text', () => {
    const [cs, inl] = citeNodeData({ style: 'year', items: [{ key: 'a', prefix: '', suffix: 'p. 2' }] });
    expect(cs[0].citationMode.t).toBe('SuppressAuthor');
    expect(inl).toEqual([S('[-@a,'), SP, S('p.'), SP, S('2]')]);
  });
});

describe('parseBracketCitation', () => {
  it('reads prefixes, keys and suffixes', () => {
    expect(parseBracketCitation('see @a, p. 3; also @b')).toEqual({
      style: 'paren',
      items: [
        { key: 'a', prefix: 'see', suffix: 'p. 3' },
        { key: 'b', prefix: 'also', suffix: '' },
      ],
    });
    expect(parseBracketCitation('-@a; -@{odd key}')).toMatchObject({ style: 'year', items: [{ key: 'a' }, { key: 'odd key' }] });
  });
  it('round-trips through citeMarkdown', () => {
    for (const s of ['[see @a, p. 3; also @b]', '[-@a, chap. 2]', '[@fig-one; @tbl-two]']) expect(citeMarkdown(parseBracketCitation(s.slice(1, -1))!)).toBe(s);
  });
  it('rejects text that is not a citation', () => {
    for (const s of ['just a note', 'mail me@x.com', '@a @b', '@a;', '-@a; @b', '']) expect(parseBracketCitation(s)).toBeNull();
  });
});

describe('nextStyle', () => {
  it('cycles', () => {
    expect([nextStyle('paren'), nextStyle('intext'), nextStyle('year')]).toEqual(['intext', 'year', 'paren']);
  });
});
