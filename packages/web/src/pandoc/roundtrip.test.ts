import { describe, expect, it } from 'vitest';
import type { DocBlock } from '@qwrite/core/types';
import { blockToPM, pmToBlocks } from './blocks';
import { docToAst, fromPM, toPM, buildBookkeeping } from './doc';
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

  it('maps constructs to the intended node types', () => {
    const types = blocks.map((b) => blockToPM(b, schema).type.name);
    expect(types).toContain('equation');
    expect(types).toContain('figure');
    expect(types).toContain('callout');
    expect(types).toContain('div');
    expect(types).toContain('tableBlock');
    expect(types).toContain('rawBlock');
    expect(types).toContain('opaqueBlock');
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

describe('autoIdentifier matches pandoc', () => {
  const cases = ['Introduction', 'A second *heading* with `code`', '3. Numbers first', 'Hello, World! (again)', 'Über Straße', 'dots.and_under-scores', '  multiple   spaces  ', '123'];
  for (const c of cases) {
    it(c, () => {
      const [h] = pandoc(`# ${c}\n`);
      expect(autoIdentifier(h.c[2])).toBe(h.c[1][0]);
    });
  }
});
