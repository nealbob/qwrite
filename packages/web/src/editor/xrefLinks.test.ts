import { describe, expect, it } from 'vitest';
import type { DocBlock } from '@qwrite/core/types';
import { toPM } from '../pandoc/doc';
import { pandoc, schema } from '../pandoc/testutil';
import { computeDerived, isUnnumberedSec, secHrefLabel, xrefText } from './derived';
import { suggestItems } from './suggest';
import { headingPos, internalLinks } from './xrefLinks';

const MD = `# Intro {#sec-intro}

See @sec-intro and @sec-appendixB, and [App](#sec-appendixB), [Bad](sec:appendixB), [Bad2](sec-appendixB), [Gone](#sec-nope), [Web](https://x.org).

# Appendix B {#sec-appendixB .unnumbered}
`;

function doc() {
  const blocks: DocBlock[] = pandoc(MD).map((b, i) => ({ id: `b${i}`, index: i, start: 0, end: 0, source: '', kind: 'other', ast: [b] }));
  return toPM(blocks, schema);
}

describe('cross-references to unnumbered sections', () => {
  const d = doc();
  const derived = computeDerived(d);

  it('flags the unnumbered heading and shows its text in @ suggestions', () => {
    expect(isUnnumberedSec(derived.xrefs['sec-appendixB'])).toBe(true);
    expect(isUnnumberedSec(derived.xrefs['sec-intro'])).toBe(false);
    const items = suggestItems('appendix', [], derived.xrefs);
    expect(items[0].detail).toContain('Appendix B');
    expect(items[0].detail).not.toMatch(/Section\s*$/);
    expect(suggestItems('intro', [], derived.xrefs)[0].detail).toBe('Section 1 · Intro');
  });

  it('renders an existing @sec- reference to it as the heading text', () => {
    const cites: any[] = [];
    d.descendants((n) => {
      if (n.type.name === 'cite') cites.push(n.attrs.data);
    });
    expect(xrefText(cites[0], derived.xrefs).text).toBe('Section 1');
    expect(xrefText(cites[1], derived.xrefs).text).toBe('Appendix B');
  });

  it('resolves #sec-x and the wrong sec:x / sec-x forms to a heading', () => {
    const ids = new Set(['sec-appendixB']);
    expect(secHrefLabel('#sec-appendixB', ids)).toBe('sec-appendixB');
    expect(secHrefLabel('sec:appendixB', ids)).toBe('sec-appendixB');
    expect(secHrefLabel('sec-appendixB', ids)).toBe('sec-appendixB');
    expect(secHrefLabel('#sec-nope', ids)).toBeNull();
    expect(secHrefLabel('https://x.org', ids)).toBeNull();
  });

  it('finds the links in the document that point at headings', () => {
    const links = internalLinks(d);
    expect(links.map((l) => [d.textBetween(l.from, l.to), l.repaired])).toEqual([
      ['App', false],
      ['Bad', true],
      ['Bad2', true],
    ]);
    expect(headingPos(d, 'sec-appendixB')).not.toBeNull();
    expect(headingPos(d, 'sec-nope')).toBeNull();
  });
});
