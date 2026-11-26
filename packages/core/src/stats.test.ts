import { describe, expect, it } from 'vitest';
import { countWords, documentStats, historyStats, splitSentences, syllables, type StatsBlock } from './stats.js';
import type { Version } from './types.js';

const H = (text: string, date?: string): Version => ({ text, author: 'Neal', authorKind: 'human', self: true, date });
const A = (text: string, date?: string): Version => ({ text, author: 'Claude', authorKind: 'ai', self: false, date });

const str = (s: string) => s.split(/( )/).filter(Boolean).map((w) => (w === ' ' ? { t: 'Space' } : { t: 'Str', c: w }));
const para = (s: string) => ({ t: 'Para', c: str(s) });
const head = (lvl: number, s: string) => ({ t: 'Header', c: [lvl, ['', [], []], str(s)] });
const block = (start: number, end: number, ast: any[], kind = 'paragraph'): StatsBlock => ({ start, end, kind, ast });

describe('text measures', () => {
  it('counts words like the status bar', () => {
    expect(countWords("It's a well-known fact, 42 times.")).toBe(6);
  });
  it('splits sentences, keeping abbreviations and initials', () => {
    expect(splitSentences('See Fig. 2 for details. J. Smith et al. agree, e.g. here. Done!')).toEqual([
      'See Fig. 2 for details.',
      'J. Smith et al. agree, e.g. here.',
      'Done!',
    ]);
  });
  it('estimates syllables', () => {
    expect(syllables('cat')).toBe(1);
    expect(syllables('water')).toBe(2);
    expect(syllables('irrigation')).toBe(4);
  });
});

describe('documentStats', () => {
  it('counts prose, not citations, math or code, and splits sections', () => {
    const cite = { t: 'Cite', c: [[{ citationId: 'smith2020' }, { citationId: 'fig-map' }], []] };
    const blocks: StatsBlock[] = [
      block(0, 10, [head(1, 'Introduction')], 'heading'),
      block(10, 60, [{ t: 'Para', c: [...str('Water is scarce. Prices rise'), { t: 'Space' }, cite, { t: 'Str', c: '.' }] }]),
      block(60, 70, [{ t: 'CodeBlock', c: [['', [], []], 'x <- 1'] }], 'code'),
      block(70, 80, [head(1, 'Results')], 'heading'),
      block(80, 120, [para('The model was estimated by least squares.'), { t: 'Para', c: [{ t: 'Math', c: [{ t: 'DisplayMath' }, 'x'] }] }]),
    ];
    const s = documentStats(blocks, { abstract: 'A short abstract here.' });
    expect(s.wordsIn.body).toBe(12);
    expect(s.wordsIn.headings).toBe(2);
    expect(s.words).toBe(14);
    expect(s.citations).toBe(1);
    expect(s.crossRefs).toBe(1);
    expect(s.equations).toBe(1);
    expect(s.codeBlocks).toBe(1);
    expect(s.sentences).toBe(3);
    expect(s.wordsIn.abstract).toBe(4);
    expect(s.sections.map((x) => [x.title, x.words, x.start, x.end])).toEqual([
      ['Introduction', 6, 0, 70],
      ['Results', 8, 70, 120],
    ]);
    expect(s.passiveShare).toBeCloseTo(1 / 3, 2);
  });
});

describe('historyStats', () => {
  it('credits final words, drafts and effort separately', () => {
    const v0 = H('', '2026-01-01T10:00:00Z');
    const v1 = H('The river runs dry in summer. Farmers sell water to towns.\n', '2026-01-01T11:00:00Z');
    // Claude polishes one word in each sentence.
    const v2 = A('The river runs low in summer. Farmers sell water to cities.\n', '2026-01-02T09:00:00Z');
    // Claude adds a sentence; Neal deletes one of Claude's words.
    const v3 = A('The river runs low in summer. Farmers sell water to cities. Prices then rise sharply.\n', '2026-01-02T10:00:00Z');
    const v4 = H('The river runs low in summer. Farmers sell water to cities. Prices then rise.\n', '2026-01-03T10:00:00Z');
    const h = historyStats([v0, v1, v2, v3, v4]);
    const neal = h.authors.find((a) => a.name === 'Neal')!;
    const claude = h.authors.find((a) => a.name === 'Claude')!;
    expect(neal.finalWords + claude.finalWords).toBe(14);
    expect(claude.finalWords).toBe(5); // low, cities, Prices then rise
    expect(neal.finalWords).toBe(9);
    // Sentence credit: Neal drafted the first two (polished by Claude), Claude the third.
    expect(neal.draftedWords).toBe(11);
    expect(claude.draftedWords).toBe(3);
    expect(neal.sentencesEdited).toBe(2);
    expect(claude.sentencesSolo).toBe(1);
    expect(claude.editingWords).toBe(2);
    expect(claude.draftingWords).toBe(3);
    // Effort over history.
    expect(neal.insertedWords).toBe(11);
    expect(claude.insertedWords).toBe(6);
    expect(claude.deletedWords).toBe(2);
    expect(neal.deletedWords).toBe(1);
    expect(h.deletions[0][1]).toBe(1); // Neal deleted one of Claude's words
    expect(claude.kept).toBeCloseTo(5 / 6, 2);
    expect(h.sentences).toBe(3);
    expect(h.timeline.map((p) => p.words.reduce((a, b) => a + b, 0))).toEqual([0, 11, 11, 15, 14]);
    expect(h.activity.map((d) => d.day)).toEqual(['2026-01-01', '2026-01-02', '2026-01-03']);
    expect(h.wordPos.length).toBe(14);
  });

  it('does not count code as words', () => {
    const h = historyStats([H(''), A('Some text.\n\n```r\nx <- mean(y)\n```\n')]);
    expect(h.authors.find((a) => a.name === 'Claude')!.finalWords).toBe(2);
  });

  it('reports text that predates the history', () => {
    const h = historyStats([H('Old text here.'), A('Old text here. New.')]);
    expect(h.preHistoryWords).toBe(3);
  });

  it('coarsens long histories', () => {
    const vs: Version[] = [H('')];
    for (let i = 1; i <= 50; i++) vs.push(i % 10 === 0 ? A('w '.repeat(i)) : H('w '.repeat(i)));
    const h = historyStats(vs, { maxVersions: 20 });
    expect(h.coarsened).toBe(true);
    expect(h.authors.reduce((n, a) => n + a.finalWords, 0)).toBe(50);
  });
});

describe('historyStats word filter', () => {
  it('skips front matter, attributes, link targets, citation keys, inline code and math', () => {
    const text = '---\ntitle: "T"\nformat: html\n---\n\n# Intro {#sec-intro}\n\nSee [the site](https://example.com/page) and @smith2020, with `code here` and $x + y$ too.\n';
    const h = historyStats([H(''), H(text)]);
    // Intro, See, the, site, and, with, and, too
    expect(h.authors[0].finalWords).toBe(8);
  });
});
