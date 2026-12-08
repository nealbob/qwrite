import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { history, undo } from '@tiptap/pm/history';
import type { Node as PMNode } from '@tiptap/pm/model';
import { schema } from '../pandoc/testutil';
import { ATOM_CHAR, findInDoc, findInText, matchAtOrAfter, replaceAllInText, statusText, stepMatch, textRuns, type FindQuery } from './match';
import { findKey, findPlugin, replaceAllTr, replaceCurrentTr } from './pmFind';
import { editsText, findKey as findKeyOf, isSelectAll } from './keys';

const q = (text: string, o: Partial<FindQuery> = {}): FindQuery => ({ text, caseSensitive: false, wholeWord: false, ...o });
const spans = (text: string, query: FindQuery) => findInText(text, query).map((m) => text.slice(m.from, m.to));

describe('findInText', () => {
  it('finds every match, case-insensitively by default', () => {
    expect(findInText('The cat and the Cat', q('the'))).toEqual([
      { from: 0, to: 3 },
      { from: 12, to: 15 },
    ]);
    expect(spans('The cat and the Cat', q('cat'))).toEqual(['cat', 'Cat']);
  });

  it('honours case sensitivity', () => {
    expect(spans('The cat and the Cat', q('Cat', { caseSensitive: true }))).toEqual(['Cat']);
  });

  it('treats the query literally (regex characters, slashes)', () => {
    expect(findInText('a.b axb (x) [y] a/b $1 \\d', q('a.b'))).toEqual([{ from: 0, to: 3 }]);
    expect(spans('f(x) = (x)', q('(x)'))).toEqual(['(x)', '(x)']);
    expect(spans('a/b [y] $1 \\d', q('[y]'))).toEqual(['[y]']);
    expect(spans('a/b [y] $1 \\d', q('\\d'))).toEqual(['\\d']);
    expect(spans('a/b', q('a/b'))).toEqual(['a/b']);
    expect(spans('x-y', q('x-y'))).toEqual(['x-y']);
  });

  it('does not overlap matches', () => {
    expect(findInText('aaaa', q('aa'))).toEqual([
      { from: 0, to: 2 },
      { from: 2, to: 4 },
    ]);
  });

  it('whole words: letters, digits, underscore and accented letters are word characters', () => {
    expect(spans('cat category bobcat cat_1 cat. (cat)', q('cat', { wholeWord: true }))).toEqual(['cat', 'cat', 'cat']);
    expect(findInText('écat cat', q('cat', { wholeWord: true }))).toEqual([{ from: 5, to: 8 }]);
    // A rejected match does not hide one that starts inside it.
    expect(findInText('aab ab', q('ab', { wholeWord: true }))).toEqual([{ from: 4, to: 6 }]);
  });

  it('an empty query finds nothing; a base offset is added', () => {
    expect(findInText('abc', q(''))).toEqual([]);
    expect(findInText('abc', q('b'), 10)).toEqual([{ from: 11, to: 12 }]);
  });

  it('case folding keeps offsets exact', () => {
    // 'İ'.toLowerCase() is two code units; the regex `i` flag folds without changing lengths.
    const text = 'İstanbul ist';
    expect(spans(text, q('ist'))).toEqual(['ist']);
  });
});

describe('navigation helpers', () => {
  const ms = [
    { from: 2, to: 4 },
    { from: 10, to: 12 },
    { from: 20, to: 22 },
  ];
  it('matchAtOrAfter wraps to the first', () => {
    expect(matchAtOrAfter(ms, 0)).toBe(0);
    expect(matchAtOrAfter(ms, 10)).toBe(1);
    expect(matchAtOrAfter(ms, 11)).toBe(2);
    expect(matchAtOrAfter(ms, 30)).toBe(0);
    expect(matchAtOrAfter([], 3)).toBe(-1);
  });
  it('stepMatch wraps both ways', () => {
    expect(stepMatch(3, 2, 1)).toBe(0);
    expect(stepMatch(3, 0, -1)).toBe(2);
    expect(stepMatch(3, -1, -1)).toBe(2);
    expect(stepMatch(0, 0, 1)).toBe(-1);
  });
  it('statusText', () => {
    expect(statusText({ count: 12, index: 2 }, 'x')).toBe('3 of 12');
    expect(statusText({ count: 0, index: -1 }, 'x')).toBe('No results');
    expect(statusText({ count: 0, index: -1 }, '')).toBe('');
  });
  it('replaceAllInText', () => {
    expect(replaceAllInText('a cat, a Cat', q('cat'), 'dog')).toEqual({ text: 'a dog, a dog', count: 2 });
    expect(replaceAllInText('aaa', q('a'), 'aa')).toEqual({ text: 'aaaaaa', count: 3 });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The visual editor

const n = schema.nodes;
const p = (...content: Array<PMNode | string>) => n.paragraph.create(null, content.map((c) => (typeof c === 'string' ? schema.text(c) : c)));
const math = (tex: string) => n.mathInline.create({ tex, display: false });

function stateOf(...blocks: PMNode[]): EditorState {
  return EditorState.create({ doc: n.doc.create(null, blocks), plugins: [history(), findPlugin()] });
}
const setQuery = (s: EditorState, query: FindQuery | null) => s.apply(s.tr.setMeta(findKey, { query }));
const texts = (s: EditorState) => findKey.getState(s)!.matches.map((m) => s.doc.textBetween(m.from, m.to));
const docText = (s: EditorState) => s.doc.textBetween(0, s.doc.content.size, '|', ATOM_CHAR);

describe('find in the visual editor', () => {
  it('searches each textblock; inline atoms (math) break matches and are not searched', () => {
    const doc = n.doc.create(null, [p('alpha ', math('beta'), ' beta'), n.heading.create({ level: 1 }, schema.text('Alpha beta'))]);
    const runs = textRuns(doc);
    expect(runs.map((r) => r.text)).toEqual([`alpha ${ATOM_CHAR} beta`, 'Alpha beta']);
    const ms = findInDoc(doc, q('beta'));
    expect(ms.map((m) => doc.textBetween(m.from, m.to))).toEqual(['beta', 'beta']);
    // "a x b" across the atom does not match
    expect(findInDoc(doc, q(`alpha  beta`))).toEqual([]);
  });

  it('matches never cross paragraphs', () => {
    const doc = n.doc.create(null, [p('end'), p('start')]);
    expect(findInDoc(doc, q('endstart'))).toEqual([]);
    expect(findInDoc(doc, q('end start'))).toEqual([]);
  });

  it('the current match is the first at or after the cursor, and follows edits', () => {
    let s = stateOf(p('one cat'), p('two cat'), p('three cat'));
    s = s.apply(s.tr.setSelection(TextSelection.create(s.doc, 12)));
    s = setQuery(s, q('cat'));
    expect(findKey.getState(s)!.current).toBe(1);
    expect(texts(s)).toEqual(['cat', 'cat', 'cat']);
    // Typing before the matches keeps the same one current.
    s = s.apply(s.tr.insertText('xx', 1));
    expect(findKey.getState(s)!.current).toBe(1);
    expect(s.doc.textBetween(findKey.getState(s)!.matches[1].from, findKey.getState(s)!.matches[1].to)).toBe('cat');
    // Clearing the query drops the matches and the decorations.
    s = setQuery(s, null);
    expect(findKey.getState(s)!.matches).toEqual([]);
    expect(findKey.getState(s)!.decos.find()).toEqual([]);
  });

  it('decorates every match, the current one distinctly', () => {
    let s = stateOf(p('a cat, a cat'));
    s = setQuery(s, q('cat'));
    const decos = findKey.getState(s)!.decos.find();
    expect(decos).toHaveLength(2);
    expect(decos.map((d) => (d as any).type.attrs.class)).toEqual(['qw-find-match qw-find-current', 'qw-find-match']);
  });

  it('Replace replaces the current match, keeps its marks, and moves on (also when the replacement contains the query)', () => {
    const bold = schema.marks.bold.create();
    let s = stateOf(n.paragraph.create(null, [schema.text('a '), schema.text('cat', [bold]), schema.text(' and a cat')]));
    s = setQuery(s, q('cat'));
    s = s.apply(replaceCurrentTr(s, 'cats')!);
    expect(docText(s)).toBe('a cats and a cat');
    // the replacement kept the bold mark
    let boldText = '';
    s.doc.descendants((node) => {
      if (node.isText && node.marks.some((m) => m.type === bold.type)) boldText += node.text;
    });
    expect(boldText).toBe('cats');
    // now current is the second "cat", not the "cat" inside "cats"
    const st = findKey.getState(s)!;
    expect(st.matches).toHaveLength(2);
    expect(st.current).toBe(1);
  });

  it('Replace with nothing deletes only the match, not the paragraph', () => {
    let s = stateOf(p('cat'), p('dog'));
    s = setQuery(s, q('cat'));
    s = s.apply(replaceCurrentTr(s, '')!);
    expect(s.doc.childCount).toBe(2);
    expect(docText(s)).toBe('|dog');
  });

  it('Replace all is one transaction and one undo step', () => {
    let s = stateOf(p('cat cat'), p('the Cat ', math('cat'), ' cat'));
    // Some typing first, in its own history event.
    s = s.apply(s.tr.insertText('X', 1));
    s = setQuery(s, q('cat'));
    expect(texts(s)).toHaveLength(4);
    const tr = replaceAllTr(s, 'dog')!;
    s = s.apply(tr);
    expect(docText(s)).toBe(`Xdog dog|the dog ${ATOM_CHAR} dog`);
    // the math atom is untouched
    let tex = '';
    s.doc.descendants((node) => {
      if (node.type.name === 'mathInline') tex = node.attrs.tex;
    });
    expect(tex).toBe('cat');
    expect(findKey.getState(s)!.matches).toEqual([]);
    let undone: EditorState | null = null;
    undo(s, (t) => (undone = s.apply(t)));
    expect(docText(undone!)).toBe(`Xcat cat|the Cat ${ATOM_CHAR} cat`);
  });
});

describe('keys', () => {
  const key = (k: string, o: Partial<KeyboardEvent> = {}) => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
  it('find keys, Windows/Linux', () => {
    expect(findKeyOf(key('f', { ctrlKey: true }), false)).toBe('find');
    expect(findKeyOf(key('h', { ctrlKey: true }), false)).toBe('replace');
    expect(findKeyOf(key('F3'), false)).toBe('next');
    expect(findKeyOf(key('F3', { shiftKey: true }), false)).toBe('prev');
    expect(findKeyOf(key('G', { ctrlKey: true, shiftKey: true }), false)).toBe('prev');
    expect(findKeyOf(key('f', { ctrlKey: true, shiftKey: true }), false)).toBe(null);
    expect(findKeyOf(key('f', { metaKey: true }), false)).toBe(null);
  });
  it('find keys, macOS', () => {
    expect(findKeyOf(key('f', { metaKey: true }), true)).toBe('find');
    expect(findKeyOf(key('ƒ', { metaKey: true, altKey: true }), true)).toBe('replace');
    expect(findKeyOf(key('h', { metaKey: true }), true)).toBe(null);
    expect(findKeyOf(key('h', { ctrlKey: true }), true)).toBe(null);
  });
  it('select all', () => {
    expect(isSelectAll(key('a', { ctrlKey: true }), false)).toBe(true);
    expect(isSelectAll(key('A', { ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isSelectAll(key('a', { metaKey: true }), true)).toBe(true);
  });
  it('editsText: fields and editors keep native Select all', () => {
    const fake = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, isContentEditable: false, closest: () => null, ...extra }) as unknown as EventTarget;
    expect(editsText(fake('INPUT', { type: 'text' }))).toBe(true);
    expect(editsText(fake('INPUT', { type: 'checkbox' }))).toBe(false);
    expect(editsText(fake('TEXTAREA'))).toBe(true);
    expect(editsText(fake('DIV', { isContentEditable: true }))).toBe(true);
    expect(editsText(fake('DIV', { closest: (s: string) => (s.includes('.cm-editor') ? {} : null) }))).toBe(true);
    expect(editsText(fake('BUTTON'))).toBe(false);
    expect(editsText(null)).toBe(false);
  });
});

describe('find in the source editor', () => {
  it('tracks matches through edits, and Replace all changes are one isolated history event', async () => {
    const { EditorState: CMState } = await import('@codemirror/state');
    const { history: cmHistory, undo: cmUndo, isolateHistory } = await import('@codemirror/commands');
    const { cmFind, findField, setFind } = await import('./cmFind');
    let s = CMState.create({ doc: 'one cat\ntwo Cat\nthree cat', selection: { anchor: 9 }, extensions: [cmHistory(), cmFind()] });
    s = s.update({ effects: setFind.of({ query: q('cat') }) }).state;
    expect(s.field(findField).matches).toHaveLength(3);
    expect(s.field(findField).current).toBe(1);
    s = s.update({ changes: { from: 0, insert: 'xx' } }).state;
    expect(s.field(findField).current).toBe(1);
    const ms = s.field(findField).matches;
    s = s.update({ changes: ms.map((m) => ({ from: m.from, to: m.to, insert: 'dog' })), annotations: isolateHistory.of('full') }).state;
    expect(s.doc.toString()).toBe('xxone dog\ntwo dog\nthree dog');
    expect(s.field(findField).matches).toEqual([]);
    let after = s;
    cmUndo({ state: s, dispatch: (tr) => (after = tr.state) });
    expect(after.doc.toString()).toBe('xxone cat\ntwo Cat\nthree cat');
  });
});
