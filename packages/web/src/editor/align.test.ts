import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { DocBlock } from '@qwrite/core/types';
import { toPM } from '../pandoc/doc';
import { pandoc, schema } from '../pandoc/testutil';
import { currentAlign, setAlign, withAlign } from './align';

function load(md: string) {
  const blocks: DocBlock[] = pandoc(md).map((b, i) => ({ id: `b${i}`, index: i, start: 0, end: 0, source: '', kind: 'other', ast: [b] }));
  return toPM(blocks, schema);
}

function posOf(doc: PMNode, needle: string): number {
  let pos = -1;
  doc.descendants((n, p) => {
    if (pos < 0 && n.isText && n.text!.includes(needle)) pos = p + n.text!.indexOf(needle) + 1;
    return pos < 0;
  });
  return pos;
}

/** Selection from inside the text `a` to inside the text `b` (a caret when `b` is left out). */
function stateAt(md: string, a: string, b = a): EditorState {
  const doc = load(md);
  return EditorState.create({ doc, selection: TextSelection.create(doc, posOf(doc, a), posOf(doc, b)) });
}

/** Top-level outline: "p:Text" for paragraphs, "div.center[p:A p:B]" for divs. */
function outline(doc: PMNode): string {
  const one = (n: PMNode): string =>
    n.type.name === 'div' ? `div${(n.attrs.pattr[1] as string[]).map((c) => '.' + c).join('')}[${kids(n)}]` : `${n.type.name[0]}:${n.textContent}`;
  const kids = (n: PMNode) => {
    const out: string[] = [];
    n.forEach((c) => out.push(one(c)));
    return out.join(' ');
  };
  return kids(doc);
}

const apply = (s: EditorState, a: 'left' | 'center' | 'right') => {
  const tr = setAlign(s, a);
  expect(tr, `setAlign(${a})`).not.toBeNull();
  return s.apply(tr!);
};

describe('paragraph alignment (visual)', () => {
  it('centres the paragraph at the cursor, and Left takes it back out', () => {
    const s = stateAt('One.\n\nTwo.\n\nThree.\n', 'Two');
    expect(currentAlign(s)).toBe('left');
    expect(setAlign(s, 'left')).toBeNull();
    const c = apply(s, 'center');
    expect(outline(c.doc)).toBe('p:One. div.center[p:Two.] p:Three.');
    expect(currentAlign(c)).toBe('center');
    expect(c.doc.child(1).attrs.origin).toBe('b1');
    expect(setAlign(c, 'center')).toBeNull();
    const l = apply(c, 'left');
    expect(outline(l.doc)).toBe('p:One. p:Two. p:Three.');
    expect(l.doc.child(1).attrs.origin).toBe('b1');
    expect(l.selection.$from.parent.textContent).toBe('Two.');
  });

  it('wraps every selected paragraph and heading in one div', () => {
    const s = stateAt('# Head\n\nOne.\n\nTwo.\n\nAfter.\n', 'Head', 'Two');
    expect(outline(apply(s, 'right').doc)).toBe('div.right[h:Head p:One. p:Two.] p:After.');
  });

  it('switches centre to right on the whole div', () => {
    const s = stateAt('::: {.center}\nOne.\n\nTwo.\n:::\n', 'One', 'Two');
    const r = apply(s, 'right');
    expect(outline(r.doc)).toBe('div.right[p:One. p:Two.]');
    expect(currentAlign(r)).toBe('right');
  });

  it('splits the div when only some of its paragraphs change', () => {
    const md = '::: {.center}\nOne.\n\nTwo.\n\nThree.\n:::\n';
    expect(outline(apply(stateAt(md, 'Two'), 'left').doc)).toBe('div.center[p:One.] p:Two. div.center[p:Three.]');
    expect(outline(apply(stateAt(md, 'Two'), 'right').doc)).toBe('div.center[p:One.] div.right[p:Two.] div.center[p:Three.]');
    expect(outline(apply(stateAt(md, 'One'), 'left').doc)).toBe('p:One. div.center[p:Two. p:Three.]');
    const split = apply(stateAt(md, 'Three'), 'left').doc;
    expect(outline(split)).toBe('div.center[p:One. p:Two.] p:Three.');
    // one origin for the one source block
    const origins: unknown[] = [];
    split.forEach((n) => origins.push(n.attrs.origin));
    expect(origins.filter(Boolean)).toEqual(['b0']);
  });

  it('keeps a div with an id or other classes, only dropping the class', () => {
    const s = stateAt('::: {#box .center .note}\nOne.\n:::\n', 'One');
    const l = apply(s, 'left');
    expect(l.doc.firstChild!.attrs.pattr).toEqual(['box', ['note'], []]);
    expect(withAlign(['', ['x'], []], 'right')).toEqual(['', ['right', 'x'], []]);
  });

  it('aligns a whole list, not one item inside it', () => {
    const s = stateAt('- one\n- two\n\nAfter.\n', 'two');
    const c = apply(s, 'center');
    expect(c.doc.firstChild!.type.name).toBe('div');
    expect(c.doc.firstChild!.firstChild!.type.name).toBe('bulletList');
  });
});
