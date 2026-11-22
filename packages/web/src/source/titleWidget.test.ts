import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { frontTitle, titleMarker } from './titleWidget';

describe('frontTitle', () => {
  it('finds the title and where the widget goes (after the closing ---)', () => {
    const text = '---\nauthor: A\ntitle: "My: doc"\n---\n\nBody\n';
    const t = frontTitle(text)!;
    expect(t.title).toBe('My: doc');
    expect(text.slice(t.lineFrom, t.lineFrom + 6)).toBe('title:');
    expect(text.slice(t.at)).toBe('\nBody\n');
  });
  it('handles plain, single-quoted and folded titles', () => {
    expect(frontTitle("---\ntitle: 'It''s'\n---\n")?.title).toBe("It's");
    expect(frontTitle('---\ntitle: Plain  # note\n---\n')?.title).toBe('Plain');
    expect(frontTitle('---\ntitle: >-\n  Long\n  title\nauthor: x\n---\nB')?.title).toBe('Long title');
  });
  it('no widget without front matter, a title, or a closed block; ignores nested title keys', () => {
    expect(frontTitle('# Heading\n')).toBeNull();
    expect(frontTitle('---\nauthor: A\n---\nx')).toBeNull();
    expect(frontTitle('---\ntitle: X\n')).toBeNull();
    expect(frontTitle('---\nfoo:\n  title: X\n---\nx')).toBeNull();
    expect(frontTitle('---\ntitle:\n---\nx')).toBeNull();
  });
  it('a front matter that ends the document puts the marker at the end', () => {
    const text = '---\ntitle: T\n---';
    expect(frontTitle(text)?.at).toBe(text.length);
  });
});

describe('titleMarker extension', () => {
  it('does not change the document and follows edits', () => {
    const text = '---\ntitle: One\n---\nBody';
    let s = EditorState.create({ doc: text, extensions: [titleMarker] });
    expect(s.doc.toString()).toBe(text);
    s = s.update({ changes: { from: 14, to: 14, insert: '!' } }).state;
    expect(s.doc.toString()).toBe('---\ntitle: One!\n---\nBody');
    expect(frontTitle(s.doc.toString())?.title).toBe('One!');
  });
});
