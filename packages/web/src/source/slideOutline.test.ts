import { describe, expect, it } from 'vitest';
import { sourceSlides, sourceSlideAt } from './slideOutline';

describe('sourceSlides', () => {
  const text = ['---', 'title: Deck', '---', '', 'Intro text', '', '## First {transition="fade"}', '', '```', '## not a slide', '```', '', '---', '', 'No title', '', '# Section', '', '### Sub', '', '::: notes', 'say this', ':::', ''].join('\n');
  it('finds headings, rules and the text before the first slide', () => {
    const s = sourceSlides(text, 2);
    expect(s.map((x) => [x.title, x.level, x.rule])).toEqual([
      ['', 0, false],
      ['First', 2, false],
      ['', 0, true],
      ['Section', 1, false],
    ]);
    expect(s[3].hasNotes).toBe(true);
    expect(text.slice(s[1].pos).startsWith('## First')).toBe(true);
    expect(s[1].line).toBe(7);
  });
  it('maps a position to its slide', () => {
    const s = sourceSlides(text, 2);
    expect(sourceSlideAt(s, text.indexOf('No title'))).toBe(2);
    expect(sourceSlideAt(s, 0)).toBe(-1);
  });
});
