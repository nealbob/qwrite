import { describe, expect, it } from 'vitest';
import { documentStats, historyStats, type StatsAuthor, type StatsResponse } from '@qwrite/core';
import { disclosureStatement, renderReport, roleOf, textSummary } from './report';

function sample(): StatsResponse {
  const h = historyStats([
    { text: '', author: 'Neal', authorKind: 'human', self: true, date: '2026-01-01T10:00:00Z' },
    { text: 'The river runs dry in summer. Farmers sell <water> to towns.\n', author: 'Neal', authorKind: 'human', self: true, date: '2026-01-01T11:00:00Z' },
    { text: 'The river runs low in summer. Farmers sell <water> to cities. Prices rise.\n', author: 'Claude', authorKind: 'ai', self: false, date: '2026-01-02T11:00:00Z' },
  ]);
  const authors: StatsAuthor[] = h.authors.map((a) => ({ ...a, color: a.self ? 'human' : 'c0', accepted: a.self ? 0 : 3, rejected: a.self ? 0 : 1, comments: 0 }));
  const { authors: _a, wordPos: _p, wordAuthor: _w, ...history } = h;
  const doc = documentStats([{ start: 0, end: 10, kind: 'paragraph', ast: [{ t: 'Para', c: [{ t: 'Str', c: 'Hello' }, { t: 'Space' }, { t: 'Str', c: 'world.' }] }] }]);
  return {
    name: 'paper.qmd',
    path: '/x/paper.qmd',
    title: 'Rivers & <Towns>',
    generatedAt: '2026-01-03T00:00:00Z',
    user: 'Neal',
    historyMode: 'side',
    branch: 'main',
    doc,
    history,
    authors,
    sectionWords: [],
    map: [{ kind: 'paragraph', section: -1, runs: [[0, 4], [1, 1], [0, 5]] }],
    openComments: 0,
    resolvedComments: 0,
    origin: { sha: null, words: 0, author: null },
  };
}

describe('report', () => {
  it('renders a self-contained, escaped page', () => {
    const html = renderReport(sample(), { pages: 3, pagesOf: 'PDF' });
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('Rivers &amp; &lt;Towns&gt;');
    expect(html).not.toContain('<Towns>');
    expect(html).not.toMatch(/<script|src="http|href="http/);
    expect(html).toContain('Words in final text');
    expect(html).toContain('Authorship map');
  });
  it('describes roles and drafts a statement', () => {
    const s = sample();
    const claude = s.authors.find((a) => a.name === 'Claude')!;
    expect(roleOf(claude)).toBe('drafting and editing');
    const st = disclosureStatement(s)!;
    expect(st).toContain('Claude');
    expect(st).toContain('3 accepted and 1 rejected');
    expect(textSummary(s)).toContain('Neal (you)');
  });
});
