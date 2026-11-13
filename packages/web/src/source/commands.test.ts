import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { headingLevel, indent, inserts, insertLink, outdent, setHeading, toggleList, toggleQuote, wrapInline, type SourceCommand } from './commands';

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
});
