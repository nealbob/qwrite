import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { splitBlock, joinBackward } from '@tiptap/pm/commands';
import { Mapping } from '@tiptap/pm/transform';
import { history, undo } from '@tiptap/pm/history';
import type { DocBlock, PandocBlock, SaveItem } from '@qwrite/core/types';
import { buildBookkeeping, fromPM, toPM, type Bookkeeping } from './doc';
import { syncWithServer } from './sync';
import { pandoc, schema } from './testutil';

function block(id: string, md: string | null, kind: DocBlock['kind'] = 'paragraph', ast?: PandocBlock[] | null): DocBlock {
  return {
    id,
    index: 0,
    start: 0,
    end: 0,
    source: md ?? '',
    kind,
    ast: ast !== undefined ? ast : md === null ? null : pandoc(md),
  };
}

function setup(blocks: DocBlock[]) {
  blocks.forEach((b, i) => (b.index = i));
  const doc = toPM(blocks, schema);
  let state = EditorState.create({ doc, schema, plugins: [history()] });
  const bk = buildBookkeeping(state.doc, blocks);
  return {
    get state() {
      return state;
    },
    set state(s) {
      state = s;
    },
    bk,
    items: () => fromPM(state.doc, bk),
    /** Position of top-level child i. */
    pos(i: number) {
      let p = 0;
      for (let k = 0; k < i; k++) p += state.doc.child(k).nodeSize;
      return p;
    },
    apply(fn: (s: EditorState) => any) {
      const tr = fn(state);
      state = state.apply(tr);
    },
    cmd(c: (s: EditorState, d: (tr: any) => void) => boolean) {
      expect(c(state, (tr) => (state = state.apply(tr)))).toBe(true);
    },
  };
}

const kind = (items: SaveItem[]) => items.map((i) => ('keep' in i ? `keep:${i.keep}` : i.origin ? `edit:${i.origin}` : 'new'));

const base = () => [
  block('y', '', 'yaml', []),
  block('a', 'Alpha paragraph.\n'),
  block('b', 'Beta *paragraph*.\n'),
  block('fn', '', 'footnote-def', []),
  block('c', 'Gamma paragraph.\n'),
];

describe('keep / edited / new / deleted bookkeeping', () => {
  it('unedited doc is all keep, in order', () => {
    const t = setup(base());
    expect(kind(t.items())).toEqual(['keep:y', 'keep:a', 'keep:b', 'keep:fn', 'keep:c']);
  });

  it('typing in a block marks only that block edited', () => {
    const t = setup(base());
    t.apply((s) => s.tr.insertText('X', t.pos(1) + 2));
    const items = t.items();
    expect(kind(items)).toEqual(['keep:y', 'keep:a', 'edit:b', 'keep:fn', 'keep:c']);
    const edit = items[2] as { ast: PandocBlock[] };
    expect(edit.ast[0].c[0]).toEqual({ t: 'Str', c: 'BXeta' });
  });

  it('undo back to the original restores keep', () => {
    const t = setup(base());
    t.apply((s) => s.tr.insertText('X', t.pos(1) + 2));
    t.cmd(undo);
    expect(kind(t.items())).toEqual(['keep:y', 'keep:a', 'keep:b', 'keep:fn', 'keep:c']);
  });

  it('new paragraph is new content; neighbours kept', () => {
    const t = setup(base());
    t.apply((s) => s.tr.insert(t.pos(1), schema.nodes.paragraph.create(null, schema.text('New one.'))));
    expect(kind(t.items())).toEqual(['keep:y', 'keep:a', 'new', 'keep:b', 'keep:fn', 'keep:c']);
  });

  it('empty new paragraphs persist as blank-line markers', () => {
    const t = setup(base());
    t.apply((s) => s.tr.insert(s.doc.content.size, schema.nodes.paragraph.create()));
    const items = t.items();
    expect(kind(items)).toEqual(['keep:y', 'keep:a', 'keep:b', 'keep:fn', 'keep:c', 'new']);
    const added = items[items.length - 1] as { ast: any[] };
    expect(added.ast).toEqual([{ t: 'Para', c: [{ t: 'Str', c: '\u00a0' }] }]);
  });

  it('deleting a block omits it; hidden blocks follow the nearest present predecessor', () => {
    const t = setup(base());
    t.apply((s) => s.tr.delete(t.pos(1), t.pos(2)));
    expect(kind(t.items())).toEqual(['keep:y', 'keep:a', 'keep:fn', 'keep:c']);
    t.apply((s) => s.tr.delete(t.pos(0), t.pos(1)));
    expect(kind(t.items())).toEqual(['keep:y', 'keep:fn', 'keep:c']);
  });

  it('PM splitBlock (both halves keep the origin) -> one edited group', () => {
    const t = setup(base());
    t.apply((s) => s.tr.setSelection(TextSelection.create(s.doc, t.pos(0) + 6)));
    t.cmd(splitBlock);
    expect(t.state.doc.child(0).attrs.origin).toBe('a');
    expect(t.state.doc.child(1).attrs.origin).toBe('a');
    const items = t.items();
    expect(kind(items)).toEqual(['keep:y', 'edit:a', 'keep:b', 'keep:fn', 'keep:c']);
    expect((items[1] as any).ast).toHaveLength(2);
  });

  it('joining two paragraphs edits the first and deletes the second', () => {
    const t = setup(base());
    t.apply((s) => s.tr.setSelection(TextSelection.create(s.doc, t.pos(1) + 1)));
    t.cmd(joinBackward);
    expect(kind(t.items())).toEqual(['keep:y', 'edit:a', 'keep:fn', 'keep:c']);
  });

  it('a duplicated node never yields two keeps for one id', () => {
    const t = setup(base());
    const a = t.state.doc.child(0);
    t.apply((s) => s.tr.insert(s.doc.content.size, a));
    expect(kind(t.items())).toEqual(['keep:y', 'edit:a', 'keep:b', 'keep:fn', 'keep:c', 'new']);
    // adjacent duplicate: one group of two nodes -> edited
    const t2 = setup(base());
    t2.apply((s) => s.tr.insert(t2.pos(1), s.doc.child(0)));
    expect(kind(t2.items())).toEqual(['keep:y', 'edit:a', 'keep:b', 'keep:fn', 'keep:c']);
  });

  it('moving a block keeps both blocks, in the new order', () => {
    const t = setup(base());
    const c = t.state.doc.child(2);
    t.apply((s) => s.tr.delete(t.pos(2), t.pos(3)).insert(0, c));
    expect(kind(t.items())).toEqual(['keep:y', 'keep:c', 'keep:a', 'keep:b', 'keep:fn']);
  });

  it('pasted content (no origin) is new', () => {
    const t = setup(base());
    const copy = t.state.doc.child(1);
    t.apply((s) => s.tr.insert(t.pos(3), copy.type.create({ ...copy.attrs, origin: null }, copy.content)));
    expect(kind(t.items())).toEqual(['keep:y', 'keep:a', 'keep:b', 'keep:fn', 'keep:c', 'new']);
  });

  it('multi-node blocks: editing one node sends the whole group', () => {
    const t = setup([block('p', 'Intro:\n\n- one\n- two\n'), block('q', 'After.\n')]);
    expect(t.state.doc.childCount).toBe(3);
    expect(kind(t.items())).toEqual(['keep:p', 'keep:q']);
    t.apply((s) => s.tr.insertText('!', t.pos(1) + 4));
    const items = t.items();
    expect(kind(items)).toEqual(['edit:p', 'keep:q']);
    expect((items[0] as any).ast.map((b: PandocBlock) => b.t)).toEqual(['Para', 'BulletList']);
    // deleting one node of a two-node block is an edit, not a keep
    const t2 = setup([block('p', 'Intro:\n\n- one\n- two\n'), block('q', 'After.\n')]);
    t2.apply((s) => s.tr.delete(t2.pos(1), t2.pos(2)));
    expect(kind(t2.items())).toEqual(['edit:p', 'keep:q']);
  });

  it('locked blocks are kept while present and dropped when deleted', () => {
    const t = setup([block('a', 'A.\n'), block('l', null, 'other'), block('b', 'B.\n')]);
    expect(t.state.doc.child(1).type.name).toBe('lockedBlock');
    t.apply((s) => s.tr.insertText('x', 1));
    expect(kind(t.items())).toEqual(['edit:a', 'keep:l', 'keep:b']);
    t.apply((s) => s.tr.delete(t.pos(1), t.pos(2)));
    expect(kind(t.items())).toEqual(['edit:a', 'keep:b']);
  });

  it('unknown origins (stale ids) are treated as new content', () => {
    const t = setup(base());
    const n = t.state.doc.child(1);
    t.apply((s) => s.tr.setNodeAttribute(t.pos(1), 'origin', 'zzz'));
    expect(kind(t.items())).toEqual(['keep:y', 'keep:a', 'keep:fn', 'new', 'keep:c']);
    expect(n.attrs.origin).toBe('b');
  });

  it('everything deleted: hidden blocks remain, at the start', () => {
    const t = setup(base());
    t.apply((s) => s.tr.replaceWith(0, s.doc.content.size, schema.nodes.paragraph.create()));
    expect(kind(t.items())).toEqual(['keep:y', 'keep:fn']);
  });
});

// ---------------------------------------------------------------------------
// A toy server: applies SaveItems, re-splits into one block per Pandoc block.

let counter = 0;
function fakeServer(bk: Bookkeeping, items: SaveItem[], extra?: (blocks: DocBlock[]) => DocBlock[]): DocBlock[] {
  const byId = new Map(bk.blocks.map((b) => [b.id, b]));
  const out: DocBlock[] = [];
  for (const it of items) {
    if ('keep' in it) out.push({ ...byId.get(it.keep)! });
    else for (const b of it.ast) out.push(block('x', '', 'paragraph', [b]));
  }
  const res = extra ? extra(out) : out;
  return res.map((b, i) => ({ ...b, index: i, id: `n${++counter}` }));
}

describe('syncing with the server response', () => {
  it('nothing typed since the request: origins refreshed in place, then all keep', () => {
    const t = setup(base());
    t.apply((s) => s.tr.insertText('X', t.pos(1) + 2));
    t.apply((s) => s.tr.insert(t.pos(3), schema.nodes.paragraph.create(null, schema.text('Brand new.'))));
    const sent = t.state.doc;
    const sel = t.state.selection.from;
    const newBlocks = fakeServer(t.bk, t.items());
    const tr = t.state.tr;
    const r = syncWithServer(tr, sent, new Mapping(), newBlocks, schema);
    expect(r.replaced).toBe(false);
    t.state = t.state.apply(tr);
    expect(t.state.selection.from).toBe(sel);
    expect(fromPM(t.state.doc, r.bk)).toEqual(newBlocks.map((b) => ({ keep: b.id })));
  });

  it('server returned different content (merge): untouched regions are replaced', () => {
    const t = setup(base());
    t.apply((s) => s.tr.insertText('X', t.pos(0) + 2));
    const sent = t.state.doc;
    const newBlocks = fakeServer(t.bk, t.items(), (bs) => {
      bs[4] = block('x', 'Gamma changed outside.\n'); // c changed by someone else
      return bs;
    });
    const tr = t.state.tr;
    const r = syncWithServer(tr, sent, new Mapping(), newBlocks, schema);
    expect(r.replaced).toBe(true);
    t.state = t.state.apply(tr);
    expect(t.state.doc.child(2).textContent).toBe('Gamma changed outside.');
    expect(fromPM(t.state.doc, r.bk).every((i) => 'keep' in i)).toBe(true);
  });

  it('user typed while the save was in flight: edits are kept and saved against the new blocks', () => {
    const t = setup(base());
    t.apply((s) => s.tr.insertText('X', t.pos(0) + 2));
    const sent = t.state.doc;
    const items = t.items();
    const mapping = new Mapping();
    // user keeps typing in block b and adds a paragraph at the end
    const typed = (fn: (s: EditorState) => any) => {
      const tr = fn(t.state);
      mapping.appendMapping(tr.mapping);
      t.state = t.state.apply(tr);
    };
    typed((s) => s.tr.insertText('Y', t.pos(1) + 3));
    typed((s) => s.tr.insert(s.doc.content.size, schema.nodes.paragraph.create(null, schema.text('Tail.'))));
    const newBlocks = fakeServer(t.bk, items);
    const tr = t.state.tr;
    const r = syncWithServer(tr, sent, mapping, newBlocks, schema);
    t.state = t.state.apply(tr);
    const next = fromPM(t.state.doc, r.bk);
    const ids = newBlocks.map((b) => b.id);
    expect(kind(next)).toEqual([`keep:${ids[0]}`, `keep:${ids[1]}`, `edit:${ids[2]}`, `keep:${ids[3]}`, `keep:${ids[4]}`, 'new']);
  });

  it('user edited a region the server also changed: user version wins, as new content', () => {
    const t = setup(base());
    t.apply((s) => s.tr.insertText('X', t.pos(0) + 2));
    const sent = t.state.doc;
    const items = t.items();
    const mapping = new Mapping();
    const tr0 = t.state.tr.insertText('Z', t.pos(2) + 2);
    mapping.appendMapping(tr0.mapping);
    t.state = t.state.apply(tr0);
    const newBlocks = fakeServer(t.bk, items, (bs) => {
      bs[4] = block('x', 'Gamma changed outside.\n');
      return bs;
    });
    const tr = t.state.tr;
    const r = syncWithServer(tr, sent, mapping, newBlocks, schema);
    t.state = t.state.apply(tr);
    expect(t.state.doc.child(2).textContent).toContain('GZamma');
    const next = fromPM(t.state.doc, r.bk);
    expect(kind(next).slice(-1)).toEqual(['new']);
    expect(next.filter((i) => 'keep' in i && i.keep === newBlocks[4].id)).toHaveLength(0);
  });

  it('a trailing space the user typed is not stripped after the save', () => {
    const t = setup(base());
    const end = t.pos(1) + t.state.doc.child(1).nodeSize - 1;
    t.apply((s) => s.tr.insertText(' more ', end));
    t.apply((s) => s.tr.setSelection(TextSelection.create(s.doc, end + 6)));
    const sent = t.state.doc;
    const items = t.items();
    // the server parses the written markdown: no trailing Space
    const newBlocks = fakeServer(t.bk, items, (bs) => bs.map((b) => (b.ast?.[0]?.t === 'Para' ? { ...b, ast: [{ t: 'Para', c: b.ast[0].c.filter((x: any, i: number, arr: any[]) => !(i === arr.length - 1 && x.t === 'Space')) }] } : b)));
    const tr = t.state.tr;
    const r = syncWithServer(tr, sent, new Mapping(), newBlocks, schema);
    expect(r.replaced).toBe(false);
    t.state = t.state.apply(tr);
    expect(t.state.selection.from).toBe(end + 6);
    expect(t.state.doc.child(1).textContent.endsWith('more ')).toBe(true);
    expect(fromPM(t.state.doc, r.bk).every((i) => 'keep' in i)).toBe(true);
  });

  it('an outside edit inside the paragraph holding the cursor keeps the cursor in place', () => {
    const t = setup(base());
    const cursor = t.pos(2) + 10; // inside "Gamma paragraph."
    t.apply((s) => s.tr.setSelection(TextSelection.create(s.doc, cursor)));
    const newBlocks = fakeServer(t.bk, t.items(), (bs) => {
      bs[4] = block('x', 'Gamma paragraph, changed outside.\n');
      return bs;
    });
    const tr = t.state.tr;
    syncWithServer(tr, t.state.doc, new Mapping(), newBlocks, schema);
    t.state = t.state.apply(tr);
    expect(t.state.doc.child(2).textContent).toBe('Gamma paragraph, changed outside.');
    expect(t.state.selection.from).toBe(cursor);
  });
});

describe('misparsed code chunks', () => {
  it('a code block that Pandoc did not parse as CodeBlock is locked and kept', () => {
    const t = setup([block('a', 'A.\n'), block('k', '```{r}\n1+1\n```\n', 'code'), block('b', 'B.\n')]);
    expect(t.state.doc.child(1).type.name).toBe('lockedBlock');
    t.apply((s) => s.tr.insertText('x', 1));
    expect(kind(t.items())).toEqual(['edit:a', 'keep:k', 'keep:b']);
  });
});
