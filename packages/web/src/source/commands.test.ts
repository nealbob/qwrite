import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { headingInfo, headingLevel, indent, inserts, insertLink, outdent, setAlign, setHeading, setHeadingStyle, sourceAlign, sourceStyle, toggleList, toggleQuote, unwrapTableNote, wrapBlocks, wrapInline, wrapTableNote, type SourceCommand } from './commands';

/**
 * Run a command on `input`, where `|` marks the cursor or `<` `>` mark the
 * selection. Returns the resulting text with the same markers.
 */
function run(cmd: SourceCommand, input: string): string {
  const a = input.indexOf('<');
  const b = input.lastIndexOf('>');
  let doc: string;
  let sel: EditorSelection;
  if (a >= 0 && b > a) {
    doc = input.slice(0, a) + input.slice(a + 1, b) + input.slice(b + 1);
    sel = EditorSelection.single(a, b - 1);
  } else {
    const c = input.indexOf('|');
    doc = input.replace('|', '');
    sel = EditorSelection.single(c);
  }
  const state = EditorState.create({ doc, selection: sel });
  const spec = cmd(state);
  if (!spec) return input;
  const next = state.update(spec).state;
  const t = next.doc.toString();
  const { from, to } = next.selection.main;
  return from === to ? t.slice(0, from) + '|' + t.slice(from) : t.slice(0, from) + '<' + t.slice(from, to) + '>' + t.slice(to);
}

describe('inline wrapping', () => {
  it('wraps and unwraps a selection', () => {
    expect(run(wrapInline('bold'), 'a <word> b')).toBe('a **<word>** b');
    expect(run(wrapInline('bold'), 'a **<word>** b')).toBe('a <word> b');
    expect(run(wrapInline('italic'), 'a <word> b')).toBe('a *<word>* b');
    expect(run(wrapInline('italic'), 'a *<word>* b')).toBe('a <word> b');
    expect(run(wrapInline('strike'), 'a <word> b')).toBe('a ~~<word>~~ b');
    expect(run(wrapInline('code'), 'a <word> b')).toBe('a `<word>` b');
    expect(run(wrapInline('sub'), 'H<2>O')).toBe('H~<2>~O');
    expect(run(wrapInline('sup'), 'x<2>')).toBe('x^<2>^');
    expect(run(wrapInline('sup'), 'x^<2>^')).toBe('x<2>');
    expect(run(wrapInline('underline'), 'a <word> b')).toBe('a [<word>]{.underline} b');
    expect(run(wrapInline('underline'), 'a [<word>]{.underline} b')).toBe('a <word> b');
  });

  it('unwraps when the selection includes the markers', () => {
    expect(run(wrapInline('bold'), 'a <**word**> b')).toBe('a <word> b');
  });

  it('does not mistake ** for italic markers, and * inside bold adds italic', () => {
    expect(run(wrapInline('italic'), 'a **<word>** b')).toBe('a ***<word>*** b');
    expect(run(wrapInline('sub'), 'a ~~<word>~~ b')).toBe('a ~~~<word>~~~ b');
  });

  it('uses the word under the cursor, or an empty pair around the cursor', () => {
    expect(run(wrapInline('bold'), 'a wo|rd b')).toBe('a **<word>** b');
    expect(run(wrapInline('bold'), 'a | b')).toBe('a **|** b');
    expect(run(wrapInline('code'), '|')).toBe('`|`');
  });
});

describe('headings', () => {
  it('sets, changes and removes # prefixes', () => {
    expect(run(setHeading(2), 'Title|')).toBe('## Title|');
    expect(run(setHeading(1), '### Title|')).toBe('# Title|');
    expect(run(setHeading(0), '### Title|')).toBe('Title|');
    expect(run(setHeading(3), '<a\nb>')).toBe('### <a\n### b>');
  });
  it('reads the level of the current line', () => {
    const s = EditorState.create({ doc: '## x\ny', selection: { anchor: 2 } });
    expect(headingLevel(s)).toBe(2);
    expect(headingLevel(EditorState.create({ doc: 'plain' }))).toBe(0);
  });
});

describe('lists, quotes, indentation', () => {
  it('toggles bullets on selected lines, skipping blank lines', () => {
    expect(run(toggleList('bullet'), '<one\ntwo>')).toBe('- <one\n- two>');
    expect(run(toggleList('bullet'), '<- one\n- two>')).toBe('<one\ntwo>');
    expect(run(toggleList('bullet'), '<one\n\ntwo>')).toBe('- <one\n\n- two>');
  });
  it('numbers ordered lists and converts between kinds', () => {
    expect(run(toggleList('ordered'), '<a\nb\nc>')).toBe('1. <a\n2. b\n3. c>');
    expect(run(toggleList('ordered'), '<1. a\n2. b>')).toBe('<a\nb>');
    expect(run(toggleList('ordered'), '<- a\n- b>')).toBe('<1. a\n2. b>');
    expect(run(toggleList('bullet'), '<1. a\n2. b>')).toBe('<- a\n- b>');
  });
  it('keeps indentation in front of the marker', () => {
    expect(run(toggleList('bullet'), '  <nested>')).toBe('  - <nested>');
  });
  it('an empty line gets a marker', () => {
    expect(run(toggleList('bullet'), '|')).toBe('- |');
  });
  it('toggles quotes', () => {
    expect(run(toggleQuote(), '<a\nb>')).toBe('> <a\n> b>');
    expect(run(toggleQuote(), '<> a\n> b>')).toBe('<a\nb>');
  });
  it('indents and outdents', () => {
    expect(run(indent(), '<- a\n- b>')).toBe('  <- a\n  - b>');
    expect(run(indent(), '<1. a>')).toBe('   <1. a>');
    expect(run(outdent(), '<  - a\n  - b>')).toBe('<- a\n- b>');
    expect(run(outdent(), '\ttext|')).toBe('text|');
    expect(run(outdent(), 'text|')).toBe('text|');
  });
});

describe('slides', () => {
  it('wraps the paragraph or list holding the cursor in a build div, with blank lines kept', () => {
    expect(run(wrapBlocks('::: {.fragment}'), 'A\n\n- x|\n- y\n\nB')).toBe('A\n\n::: {.fragment}\n- x\n- y|\n:::\n\nB');
    expect(run(wrapBlocks('::: {.incremental}'), '- a|')).toBe('::: {.incremental}\n- a|\n:::');
  });
  it('inserts slides, columns and notes', () => {
    expect(run(inserts.slide(2), 'Text\n\n|')).toBe('Text\n\n## |');
    expect(run(inserts.columns(), '|')).toBe(':::: columns\n\n::: {.column width="50%"}\n|\n:::\n\n::: {.column width="50%"}\n\n:::\n\n::::');
    expect(run(inserts.notes(), '|')).toBe('::: notes\n|\n:::');
  });
});

describe('links and inserts', () => {
  it('wraps the selection as a link', () => {
    expect(run(insertLink('https://x.org'), 'see <this> page')).toBe('see [<this>](https://x.org) page');
    expect(run(insertLink('https://x.org'), '|')).toBe('[<link text>](https://x.org)');
  });
  it('inserts citations, cross-references, footnotes and math', () => {
    expect(run(inserts.citation(['smith2020', 'doe2019'], 'p. 4'), 'x |')).toBe('x [@smith2020; @doe2019, p. 4]|');
    expect(run(inserts.crossRef('fig-a'), 'see |.')).toBe('see @fig-a|.');
    expect(run(inserts.footnote(), 'text|')).toBe('text^[|]');
    expect(run(inserts.footnote(), 'a <b>')).toBe('a ^[<b>]');
    expect(run(inserts.mathInline(), '|')).toBe('$|$');
    expect(run(inserts.mathInline(), '<x^2>')).toBe('$<x^2>$');
    expect(run(inserts.metaField('title'), 'by |')).toBe('by {{< meta title >}}|');
  });
  it('inserts a figure with attributes', () => {
    expect(run(inserts.figure({ src: 'a.png', caption: 'Cap', label: 'plot', width: '60%' }), '|')).toBe('![Cap](a.png){#fig-plot width="60%"}|');
    expect(run(inserts.figure({ src: 'a.png', caption: 'Cap', label: '', width: '' }), '|')).toBe('![Cap](a.png)|');
  });
  it('inserts blocks on their own lines', () => {
    expect(run(inserts.mathDisplay(), 'text\n\n|\n\nmore')).toBe('text\n\n$$\n|\n$$\n\nmore');
    expect(run(inserts.codeBlock(), 'abc|')).toBe('abc\n\n```\n|\n```');
    expect(run(inserts.callout('note'), '|')).toBe('::: {.callout-note}\n|\n:::');
    expect(run(inserts.callout('tip'), 'p\n|')).toBe('p\n\n::: {.callout-tip}\n|\n:::');
    expect(run(inserts.horizontalRule(), 'a|')).toBe('a\n\n---|');
    expect(run(inserts.codeBlock(), '<x = 1>')).toBe('```\n<x = 1>\n```');
  });
  it('inserts a page break as its own block after the current paragraph', () => {
    expect(run(inserts.pageBreak(), 'Some te|xt\nwrapped.\n\n# Next')).toBe('Some text\nwrapped.\n\n{{< pagebreak >}}|\n\n# Next');
    expect(run(inserts.pageBreak(), 'abc|')).toBe('abc\n\n{{< pagebreak >}}|');
    expect(run(inserts.pageBreak(), 'a\n\n|\n\nb')).toBe('a\n\n{{< pagebreak >}}|\n\nb');
    expect(run(inserts.pageBreak(), '|')).toBe('{{< pagebreak >}}|');
  });
  it('inserts a reference list div after the current paragraph, or selects the existing one', () => {
    expect(run(inserts.refsDiv(), '# References\n\n|')).toBe('# References\n\n::: {#refs}\n:::|');
    expect(run(inserts.refsDiv(), 'Some te|xt\nwrapped.\n\n# Appendix')).toBe('Some text\nwrapped.\n\n::: {#refs}\n:::|\n\n# Appendix');
    expect(run(inserts.refsDiv(), 'A|\n\n::: {#refs}\n:::\n')).toBe('A\n\n<::: {#refs}>\n:::\n');
  });
});

describe('paragraph styles: unnumbered headings and table notes', () => {
  const at = (doc: string) => EditorState.create({ doc: doc.replace('|', ''), selection: { anchor: doc.indexOf('|') } });
  it('adds and removes .unnumbered in the heading attribute', () => {
    expect(run(setHeadingStyle(1, true), 'Abstract|')).toBe('# Abstract| {.unnumbered}');
    expect(run(setHeadingStyle(2, true), '# Abs|tract')).toBe('## Abs|tract {.unnumbered}');
    expect(run(setHeadingStyle(1, true), '# Methods| {#sec-m}')).toBe('# Methods| {#sec-m .unnumbered}');
    expect(run(setHeadingStyle(1, true), '# Methods| {#sec-m .x key="a b"}')).toBe('# Methods| {#sec-m .x key="a b" .unnumbered}');
    expect(run(setHeadingStyle(1, true), '# A| {-}')).toBe('# A| {-}');
    expect(run(setHeadingStyle(3, false), '# Methods| {#sec-m .unnumbered}')).toBe('### Methods| {#sec-m}');
    expect(run(setHeadingStyle(1, false), '# A| {.unnumbered}')).toBe('# A|');
    expect(run(setHeadingStyle(1, false), '# A| {-}')).toBe('# A|');
    expect(run(setHeadingStyle(1, false), '# A| {#x}')).toBe('# A| {#x}');
    // a shortcode at the end is not an attribute
    const apply = (cmd: SourceCommand, doc: string) => at(doc).update(cmd(at(doc))!).state.doc.toString();
    expect(apply(setHeadingStyle(1, true), '# {{< meta title >}}|')).toBe('# {{< meta title >}} {.unnumbered}');
    expect(apply(setHeadingStyle(1, false), '# {{< meta title >}} {#meta-title .unnumbered}|')).toBe('# {{< meta title >}} {#meta-title}');
  });
  it('reads heading level, unnumbered and the style id', () => {
    expect(headingInfo(at('# A {#x .unnumbered}|'))).toEqual({ level: 1, unnumbered: true });
    expect(headingInfo(at('## A {-}|'))).toEqual({ level: 2, unnumbered: true });
    expect(headingInfo(at('## A {#x}|'))).toEqual({ level: 2, unnumbered: false });
    expect(sourceStyle(at('### A {.unnumbered}|'))).toBe('3u');
    expect(sourceStyle(at('#### A|'))).toBe('4');
    expect(sourceStyle(at('Plain|'))).toBe('0');
  });
  it('wraps the paragraph in a table note and detects it', () => {
    expect(run(wrapTableNote(), 'Before.\n\nNote: line one\nline| two.\n\nAfter.')).toBe('Before.\n\n::: {.table-note}\nNote: line one\nline| two.\n:::\n\nAfter.');
    expect(run(wrapTableNote(), '<A.\n\nB.>')).toBe('::: {.table-note}\n<A.\n\nB.>\n:::');
    expect(sourceStyle(at('::: {.table-note}\nNote: x|\n:::\n'))).toBe('note');
    expect(sourceStyle(at('::: table-note\nNote: x|\n:::\n'))).toBe('note');
    expect(sourceStyle(at('::: {.table-note}\nx\n:::\n\nAfter|\n'))).toBe('0');
    expect(sourceStyle(at('::: {.note}\nx|\n:::\n'))).toBe('0');
    expect(sourceStyle(at('::: {.table-note}\n```\n:::\n```\nx|\n:::\n'))).toBe('note');
    expect(run(wrapTableNote(), '::: {.table-note}\nx|\n:::')).toBe('::: {.table-note}\nx|\n:::');
  });
  it('unwraps a table note, keeping nested divs', () => {
    expect(run(unwrapTableNote(), 'A.\n\n::: {.table-note}\nNote: x|.\n\nSource: y.\n:::\n\nB.\n')).toBe('A.\n\nNote: x|.\n\nSource: y.\n\nB.\n');
    expect(run(unwrapTableNote(), '::: {.table-note}\n::: {.inner}\nx\n:::\ny|\n:::')).toBe('::: {.inner}\nx\n:::\ny|');
    expect(run(unwrapTableNote(), 'plain|')).toBe('plain|');
  });
});

describe('paragraph alignment (source)', () => {
  const at = (input: string) => {
    const c = input.indexOf('|');
    return EditorState.create({ doc: input.replace('|', ''), selection: EditorSelection.single(c) });
  };
  it('wraps the paragraph(s) in ::: {.center} / {.right} and reports the alignment', () => {
    expect(run(setAlign('center'), 'A.\n\nB| b.\nb2.\n\nC.')).toBe('A.\n\n::: {.center}\nB| b.\nb2.\n:::\n\nC.');
    expect(run(setAlign('right'), '<A.\n\nB.>\n\nC.')).toBe('::: {.right}\n<A.\n\nB.>\n:::\n\nC.');
    expect(run(setAlign('left'), 'A|.')).toBe('A|.');
    expect(sourceAlign(at('::: {.center}\nx|\n:::\n'))).toBe('center');
    expect(sourceAlign(at('::: right\nx|\n:::\n'))).toBe('right');
    expect(sourceAlign(at('::: {.center}\nx\n:::\n\ny|\n'))).toBe('left');
    expect(sourceAlign(at('::: {.center}\n::: {.note}\nx|\n:::\n:::\n'))).toBe('center');
  });
  it('switches or removes the alignment of the whole div', () => {
    expect(run(setAlign('right'), '::: {.center}\n<A.\n\nB.>\n:::\n')).toBe('::: {.right}\n<A.\n\nB.>\n:::\n');
    expect(run(setAlign('left'), 'X.\n\n::: {.center}\nA|.\n:::\n\nY.\n')).toBe('X.\n\nA|.\n\nY.\n');
    expect(run(setAlign('left'), '::: {.center}\nA|.\n:::')).toBe('A|.');
    expect(run(setAlign('left'), '::: {#box .center .note}\nA|.\n:::\n')).toBe('::: {#box .note}\nA|.\n:::\n');
    expect(run(setAlign('right'), ':::: {#box .center} ::::\nA|.\n::::\n')).toBe(':::: {#box .right}\nA|.\n::::\n');
    expect(run(setAlign('center'), '::: {.center}\nA|.\n:::\n')).toBe('::: {.center}\nA|.\n:::\n');
  });
  it('splits the div when only some of its paragraphs change', () => {
    const div = (mid: string) => `::: {.center}\nOne.\n\n${mid}\n\nThree.\n:::\n`;
    expect(run(setAlign('left'), div('Two|.'))).toBe('::: {.center}\nOne.\n\n:::\n\nTwo|.\n\n::: {.center}\n\nThree.\n:::\n');
    expect(run(setAlign('right'), div('Two|.'))).toBe('::: {.center}\nOne.\n\n:::\n\n::: {.right}\nTwo|.\n:::\n\n::: {.center}\n\nThree.\n:::\n');
    expect(run(setAlign('left'), '::: {.center}\nOne|.\n\nTwo.\n:::\n')).toBe('One|.\n\n::: {.center}\n\nTwo.\n:::\n');
    expect(run(setAlign('left'), '::: {.center}\nOne.\n\nTwo|.\n:::\n')).toBe('::: {.center}\nOne.\n\n:::\n\nTwo|.\n');
    expect(run(setAlign('right'), '::: {.center}\nOne.\n\nTwo|.\n:::\n')).toBe('::: {.center}\nOne.\n\n:::\n\n::: {.right}\nTwo|.\n:::\n');
  });
});
