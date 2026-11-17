import { describe, expect, it } from 'vitest';
import type { DocBlock } from '@qwrite/core/types';
import { blockToPM, pmToBlocks } from './blocks';
import { docToAst, fromPM, toPM, buildBookkeeping } from './doc';
import { isHtmlComment } from '../editor/htmlComment';
import { autoIdentifier } from './text';
import { normalize, pandoc, schema } from './testutil';

const SAMPLE = `# Introduction {#sec-intro}

## A second *heading* with \`code\`

### 3. Numbers first

#### Custom {#my-id .unnumbered key="v"}

Hello *world* and **bold** and ***both*** and **_nested_**, ~~struck~~,
[under]{.underline}, ^sup^ and ~sub~, [Small]{.smallcaps}, \`code\` and
\`attr\`{.r}, a [link](https://example.com "Title"){.ext} and
an image ![alt *text*](img/b.png){width=20%}. Line\\
break here.

Citations [@smith2020, p. 4; @doe2019] and @jones2021 [p. 7] and
[-@lee2018]. Cross-refs @fig-plot, @tbl-data, @sec-intro, @eq-energy and
[Figure @fig-plot]. Footnote here[^1] and inline note^[Inline *note* text.].

Math $E = mc^2$ inline and display $$\\int_0^1 x\\,dx$$ in a paragraph.

$$
E = mc^2
$$ {#eq-energy}

$$
a^2 + b^2 = c^2
$$

[^1]: The note, with **bold**.

    And a second paragraph.

![A *caption* here](figures/plot.png){#fig-plot width="60%" fig-alt="Alt"}

![](figures/nocap.png)

- one
- two **bold**
  - nested
- three

1. first
2. second

3) loose a

4) loose b

#. hash

i. roman

> A quote
>
> > nested quote

\`\`\`python
print("hi")
\`\`\`

\`\`\`{.r #lst-x filename="a.R"}
x <- 1
\`\`\`

    indented code

---

::: {.callout-note}
A note callout.
:::

::: {.callout-warning title="Careful"}
## Heading title

Warning body.
:::

::: {#custom .myclass data-x="1"}
Generic div.
:::

::: {.callout-tip}
:::

| a | b |
|---|--:|
| 1 | 2 |

: Table caption {#tbl-data}

Term
: Definition

| line one
|   line two

<!-- an html comment -->

\`\`\`{=latex}
\\newpage
\`\`\`

Some <b>raw inline</b> html and \`<i>x</i>\`{=html}.

Comment [anchored text]{.qw-comment cid="c1"} and point []{.qw-comment cid="c2"} and
[generic]{#sp .cls k="v"} span and empty []{#empty}.

Quotes "double" and 'single' stay literal. Non-breaking\\ space.

- [ ] task item
- [x] done item
`;

describe('Pandoc AST <-> ProseMirror', () => {
  const blocks = pandoc(SAMPLE);

  it('parses a rich sample', () => {
    const kinds = new Set(blocks.map((b) => b.t));
    for (const k of ['Header', 'Para', 'Figure', 'BulletList', 'OrderedList', 'BlockQuote', 'CodeBlock', 'HorizontalRule', 'Div', 'Table', 'DefinitionList', 'LineBlock', 'RawBlock'])
      expect(kinds.has(k), k).toBe(true);
  });

  it('round-trips every block losslessly (forced)', () => {
    for (const b of blocks) {
      const n = blockToPM(b, schema);
      n.check();
      expect(normalize(pmToBlocks(n))).toEqual([normalize(b)]);
    }
  });

  it('keeps an html comment block as a raw node recognised as a comment', () => {
    const b = blocks.find((x) => x.t === 'RawBlock' && isHtmlComment(x.c[0], x.c[1]))!;
    expect(b).toBeTruthy();
    const n = blockToPM(b, schema);
    expect(n.type.name).toBe('rawBlock');
    expect(isHtmlComment(n.attrs.format, n.attrs.text)).toBe(true);
    expect(normalize(pmToBlocks(n))).toEqual([normalize(b)]);
  });

  it('maps constructs to the intended node types', () => {
    const types = blocks.map((b) => blockToPM(b, schema).type.name);
    expect(types).toContain('equation');
    expect(types).toContain('figure');
    expect(types).toContain('callout');
    expect(types).toContain('div');
    expect(types).toContain('qwTable');
    expect(types).toContain('rawBlock');
    expect(types).toContain('lineBlock');
    expect(types).toContain('definitionList');
    expect(types).not.toContain('opaqueBlock');
    const json = JSON.stringify(blocks.map((b) => blockToPM(b, schema).toJSON()));
    for (const t of ['cite', 'footnote', 'mathInline', 'rawInline', 'commentPoint', 'image', 'opaqueInline', 'hardBreak'])
      expect(json, t).toContain(`"type":"${t}"`);
    for (const m of ['italic', 'bold', 'strike', 'underline', 'superscript', 'subscript', 'smallcaps', 'code', 'link', 'comment', 'span'])
      expect(json, m).toContain(`"type":"${m}"`);
  });

  it('labels equations', () => {
    const eq = blocks.map((b) => blockToPM(b, schema)).find((n) => n.type.name === 'equation' && n.attrs.label);
    expect(eq?.attrs.label).toBe('eq-energy');
  });

  it('whole doc: unedited -> only keep items, forced AST equal', () => {
    const docBlocks: DocBlock[] = blocks.map((b, i) => ({
      id: `b${i}`,
      index: i,
      start: 0,
      end: 0,
      source: '',
      kind: 'other',
      ast: [b],
    }));
    const doc = toPM(docBlocks, schema);
    doc.check();
    const bk = buildBookkeeping(doc, docBlocks);
    expect(fromPM(doc, bk)).toEqual(docBlocks.map((b) => ({ keep: b.id })));
    expect(docToAst(doc)).toEqual(normalize(blocks));
    // Via JSON (as the editor stores it) too.
    const doc2 = schema.nodeFromJSON(doc.toJSON());
    expect(fromPM(doc2, bk)).toEqual(docBlocks.map((b) => ({ keep: b.id })));
  });
});

describe('LineBlock and DefinitionList are editable', () => {
  const MD = [
    '| The limerick packs laughs anatomical',
    '| In space that is quite *economical*.',
    '|    But the good ones I have seen',
    '|',
    '| So **seldom** are clean [@smith2020] and $x^2$',
    '',
    'Term one',
    ':   Definition one',
    ':   Def two',
    '',
    'Term *two*',
    '',
    ':   Another',
    '',
    '    second para',
    '',
  ].join('\n');

  it('round-trips exactly, as one textblock / nested nodes', () => {
    const blocks = pandoc(MD);
    expect(blocks.map((b) => b.t)).toEqual(['LineBlock', 'DefinitionList']);
    for (const b of blocks) {
      const n = blockToPM(b, schema);
      n.check();
      expect(n.type.name).not.toBe('opaqueBlock');
      expect(normalize(pmToBlocks(n))).toEqual([normalize(b)]);
    }
    const lb = blockToPM(blocks[0], schema);
    expect(lb.type.name).toBe('lineBlock');
    expect(lb.content.childCount).toBeGreaterThan(5);
  });

  it('typed leading spaces become no-break spaces; lines split at hard breaks', () => {
    const lb = schema.nodes.lineBlock.create(null, [
      schema.text('first'),
      schema.nodes.hardBreak.create(),
      schema.text('  indented ', [schema.marks.italic.create()]),
      schema.text('line'),
      schema.nodes.hardBreak.create(),
      schema.nodes.hardBreak.create(),
      schema.text('after blank'),
    ]);
    const [b] = pmToBlocks(lb);
    expect(b.t).toBe('LineBlock');
    expect(b.c).toHaveLength(4);
    expect(b.c[1][0].t).toBe('Emph');
    expect(b.c[1][0].c[0].c).toBe('\u00a0\u00a0indented');
    expect(b.c[2]).toEqual([]);
  });
});

describe('autoIdentifier matches pandoc', () => {
  const cases = ['Introduction', 'A second *heading* with `code`', '3. Numbers first', 'Hello, World! (again)', 'Über Straße', 'dots.and_under-scores', '  multiple   spaces  ', '123'];
  for (const c of cases) {
    it(c, () => {
      const [h] = pandoc(`# ${c}\n`);
      expect(autoIdentifier(h.c[2])).toBe(h.c[1][0]);
    });
  }
});

describe('table notes and unnumbered headings', () => {
  const MD = '# Abstract {.unnumbered}\n\n## Data {#sec-data .unnumbered}\n\n| a |\n|---|\n| 1 |\n\n::: {.table-note}\n*Note:* small.\n\n*Source:* data.\n:::\n';
  const blocks = pandoc(MD);
  it('a .table-note div is an editable div node and round-trips exactly', () => {
    const div = blocks.find((b) => b.t === 'Div')!;
    const n = blockToPM(div, schema);
    expect(n.type.name).toBe('div');
    expect(n.attrs.pattr).toEqual(['', ['table-note'], []]);
    expect(normalize(pmToBlocks(n))).toEqual([normalize(div)]);
  });
  it('unnumbered headings keep their class and id', () => {
    const hs = blocks.filter((b) => b.t === 'Header').map((b) => blockToPM(b, schema));
    expect(hs.map((h) => h.attrs.pattr)).toEqual([
      ['abstract', ['unnumbered'], []],
      ['sec-data', ['unnumbered'], []],
    ]);
    hs.forEach((h, i) => expect(normalize(pmToBlocks(h))).toEqual([normalize(blocks.filter((b) => b.t === 'Header')[i])]));
  });
  it('unedited: only keep items', () => {
    const docBlocks: DocBlock[] = blocks.map((b, i) => ({ id: `b${i}`, index: i, start: 0, end: 0, source: '', kind: 'other', ast: [b] }));
    const doc = toPM(docBlocks, schema);
    expect(fromPM(doc, buildBookkeeping(doc, docBlocks))).toEqual(docBlocks.map((b) => ({ keep: b.id })));
  });
});
