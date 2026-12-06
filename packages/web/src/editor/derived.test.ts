import { describe, expect, it } from 'vitest';
import type { DocBlock } from '@qwrite/core/types';
import { toPM } from '../pandoc/doc';
import { resolveMetaFields } from '../pandoc/shortcode';
import { pandoc, schema } from '../pandoc/testutil';
import { computeDerived, isXrefCite, xrefText } from './derived';
import { findSuggestMatch, suggestItems } from './suggest';
import { EditorState, TextSelection } from '@tiptap/pm/state';

const MD = `# Intro {#sec-intro}

See @fig-a, [-@tbl-b], @eq-c, @sec-meth and [@smith2020, p. 3] and @fig-missing.

![First](a.png){#fig-a}

![Second](b.png){#fig-two}

## Methods {#sec-meth}

| x |
|---|
| 1 |

: A table {#tbl-b}

$$
x=1
$$ {#eq-c}

Text[^n].

[^n]: Note.
`;

function doc() {
  const blocks: DocBlock[] = pandoc(MD).map((b, i) => ({ id: `b${i}`, index: i, start: 0, end: 0, source: '', kind: 'other', ast: [b] }));
  return toPM(blocks, schema);
}

describe('derived', () => {
  const d = computeDerived(doc());
  it('numbers cross-reference targets in document order', () => {
    expect(d.xrefs['fig-a'].number).toBe('1');
    expect(d.xrefs['fig-two'].number).toBe('2');
    expect(d.xrefs['tbl-b'].number).toBe('1');
    expect(d.xrefs['eq-c'].number).toBe('1');
    expect(d.xrefs['sec-intro'].number).toBe('1');
    expect(d.xrefs['sec-meth'].number).toBe('1.1');
    expect(d.outline.map((o) => o.text)).toEqual(['Intro', 'Methods']);
    expect(d.footnotes).toHaveLength(1);
    expect(d.citeRaws).toEqual(['[@smith2020, p. 3]']);
  });

  it('renders cross-reference text', () => {
    const cites: any[] = [];
    doc().descendants((n) => {
      if (n.type.name === 'cite') cites.push(n.attrs.data);
    });
    const texts = cites.filter(isXrefCite).map((c) => xrefText(c, d.xrefs));
    expect(texts.map((t) => t.text)).toEqual(['Figure 1', '1', 'Equation 1', 'Section 1.1', 'Figure ?fig-missing']);
    expect(texts[4].missing).toEqual(['fig-missing']);
  });

  it('suggests citation keys and labels after @', () => {
    let state = EditorState.create({ doc: schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, schema.text('see @fi'))]), schema });
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 8)));
    const m = findSuggestMatch(state)!;
    expect(m.query).toBe('fi');
    const items = suggestItems(m.query, [{ id: 'fisher1925', title: 'Methods' }], d.xrefs);
    expect(items.map((i) => i.key)).toEqual(['fig-a', 'fig-two', 'fig-missing', 'fisher1925'].filter((k) => k !== 'fig-missing'));
  });
});

describe('document fields in headings', () => {
  it('keep the shortcode in the outline text, resolved from the front matter for display', () => {
    const md = '# On {{< meta title >}}: {{< meta missing >}}\n';
    const blocks: DocBlock[] = pandoc(md).map((b, i) => ({ id: `b${i}`, index: i, start: 0, end: 0, source: '', kind: 'other', ast: [b] }));
    const [h] = computeDerived(toPM(blocks, schema)).outline;
    expect(h.text).toBe('On {{< meta title >}}: {{< meta missing >}}');
    expect(resolveMetaFields(h.text, { title: 'Rain' })).toBe('On Rain: {{< meta missing >}}');
  });
});

describe('unnumbered headings', () => {
  it('get no section number and do not advance the count', () => {
    const md = '# Abstract {.unnumbered}\n\n# Intro {#sec-intro}\n\n## Aside {-}\n\n## Part {#sec-part}\n\n# Appendix {.unnumbered .unlisted}\n\n# Next {#sec-next}\n';
    const blocks: DocBlock[] = pandoc(md).map((b, i) => ({ id: `b${i}`, index: i, start: 0, end: 0, source: '', kind: 'other', ast: [b] }));
    const d = computeDerived(toPM(blocks, schema));
    expect(d.outline.map((o) => [o.text, o.number])).toEqual([
      ['Abstract', ''],
      ['Intro', '1'],
      ['Aside', ''],
      ['Part', '1.1'],
      ['Appendix', ''],
      ['Next', '2'],
    ]);
    expect(d.xrefs['sec-part'].number).toBe('1.1');
  });
});
