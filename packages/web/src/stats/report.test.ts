import { describe, expect, it } from 'vitest';
import { documentStats, historyStats, type StatsAuthor, type StatsResponse } from '@qwrite/core';
import { renderReport, roleOf } from './report';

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
  it("reports a deck's slides: talk time, slides without notes or too long, words per slide", () => {
    const html = renderReport(sample(), {
      slides: [
        { num: 2, title: 'Part one', words: 2, notesWords: 0, hasNotes: false, over: false, section: true },
        { num: 3, title: 'The <question>', words: 40, notesWords: 130, hasNotes: true, over: true, section: false },
        { num: 4, title: '', words: 10, notesWords: 0, hasNotes: false, over: false, section: false },
      ],
    });
    expect(html).toContain('<h2>Slides</h2>');
    expect(html).toContain('The &lt;question&gt;');
    expect(html).toContain('Slides without notes');
    expect(html).toContain('too long');
    expect(html).not.toContain('Reading time');
    expect(html).not.toContain('<h2>Sections</h2>');
    // 2 + 130 + 10 words at 130 a minute.
    expect(html).toMatch(/<span>Talk time[^<]*<\/span><span>1 min<\/span>/);
  });
  it('describes roles and leaves out the AI-use statement', () => {
    const s = sample();
    expect(roleOf(s.authors.find((a) => a.name === 'Claude')!)).toBe('drafting and editing');
    expect(renderReport(s)).not.toContain('AI-use statement');
  });
  it('labels text that was already in the file "Pre-existing", and a template starter "Template", in neutral greys', () => {
    const h = historyStats([
      { text: 'The river runs dry in summer. Farmers sell water to towns.\n', author: 'Pre-existing', authorKind: 'human', self: false, date: '2026-01-01T10:00:00Z' },
      { text: 'The river runs dry in summer. Farmers sell water to towns. Prices rise.\n', author: 'Neal', authorKind: 'human', self: true, date: '2026-01-02T10:00:00Z' },
    ]);
    const { authors: _a, wordPos: _p, wordAuthor: _w, ...history } = h;
    const s: StatsResponse = {
      ...sample(),
      history,
      authors: h.authors.map((a) => ({ ...a, color: a.self ? 'human' : 'prehistory', ...(a.self ? {} : { unknown: true }), accepted: 0, rejected: 0, comments: 0 })),
      map: [],
      origin: { sha: 'abc', words: 11, author: null },
    };
    const html = renderReport(s);
    expect(html).toContain('Pre-existing<em>already in the file</em>');
    expect(html).toContain('#8f959e');
    expect(html).toContain('shown as Pre-existing');
    expect(html).not.toContain('author not recorded');
    expect(roleOf(s.authors[0])).toBe('already in the file');
    // Created from a template: credited to "Template".
    const t: StatsResponse = {
      ...s,
      authors: s.authors.map((a) => (a.self ? a : { ...a, name: 'Template', color: 'template', unknown: undefined })),
      origin: { sha: 'abc', words: 11, author: 'Template' },
    };
    const th = renderReport(t);
    expect(th).toContain('Template<em>starter text</em>');
    expect(th).toContain('#6f8499');
    expect(th).toContain('came from the template');
    expect(roleOf(t.authors[0])).toBe('from the template');
  });
  it('renders process & transparency summary when integrity metadata is present', () => {
    const s: StatsResponse = {
      ...sample(),
      integrity: {
        reviewLog: { total: 4, hashed: 4, legacy: 0, valid: true, brokenAt: [] },
        charsTyped: 900,
        charsPasted: 100,
        pasteCount: 2,
        overrideCommits: 1,
        outsideEdits: 0,
      },
    };
    const html = renderReport(s);
    expect(html).toContain('Process &amp; transparency');
    expect(html).toContain('Intact (4 hash-chained)');
    expect(html).toContain('90% typed in editor');
    expect(html).toContain('10% pasted');
    expect(html).toContain('1 commit(s) re-attributed');
    expect(html).toContain('Suggested AI-use disclosure');
  });
});
