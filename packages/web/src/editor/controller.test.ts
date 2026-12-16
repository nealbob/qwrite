/**
 * Regression: text typed after the last save must never be replaced by the
 * server's older version when a reload (or another non-save round trip) was
 * already queued behind a save. Seen as a lost sentence / "joined" paragraphs
 * when Enter or typing landed right as an autosave finished.
 */
import { describe, expect, it, vi } from 'vitest';
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state';
import type { DocBlock, DocPayload, SaveBlocksRequest } from '@qwrite/core/types';
import { pandoc, schema } from '../pandoc/testutil';

const server = vi.hoisted(() => ({ text: '', saves: [] as unknown[], gets: 0 }));

function payload(text: string): DocPayload {
  const blocks: DocBlock[] = text
    .split(/(?<=\n\n)/)
    .filter(Boolean)
    .map((source, index, all) => {
      const start = all.slice(0, index).join('').length;
      return { id: `b${index}-${source.length}-${source.charCodeAt(5) || 0}`, index, start, end: start + source.length, source, kind: 'paragraph', ast: pandoc(source) };
    });
  return { path: '/x.qmd', name: 'x.qmd', version: `v${text.length}:${text}`, text, blocks, threads: {}, meta: {}, bibliography: [], user: 'T' };
}

vi.mock('../api', () => ({
  ApiError: class extends Error {},
  connectEvents: () => () => {},
  api: {
    getDoc: async () => {
      server.gets++;
      return payload(server.text);
    },
    saveBlocks: async (req: SaveBlocksRequest) => {
      server.saves.push(req);
      // Minimal server: the new text is the paragraphs of the request in order.
      const cur = payload(server.text);
      const parts = req.items.map((it) => {
        if ('keep' in it) return cur.blocks.find((b) => b.id === it.keep)!.source;
        return it.ast.map((b: any) => b.c.map((x: any) => (x.t === 'Str' ? x.c : ' ')).join('') + '\n\n').join('');
      });
      server.text = parts.join('');
      return { doc: payload(server.text), merged: false, conflicts: 0 };
    },
    renderCitations: async () => ({ rendered: [], bibliographyHtml: '', missing: [] }),
    getBib: async () => ({ entries: [], files: [] }),
    selection: async () => ({ ok: true }),
  },
}));

const { DocController } = await import('./controller');

/** Just enough of a Tiptap editor for the controller. */
function fakeEditor() {
  const listeners: Array<(e: { transaction: Transaction }) => void> = [];
  const ed: any = {
    schema,
    state: EditorState.create({ schema }),
    on: (ev: string, fn: any) => ev === 'transaction' && listeners.push(fn),
    commands: { setTextSelection: () => true, focus: () => true },
    view: {
      get state() {
        return ed.state;
      },
      dom: { isConnected: false },
      updateState: (s: EditorState) => (ed.state = s),
      dispatch: (tr: Transaction) => {
        ed.state = ed.state.apply(tr);
        listeners.forEach((l) => l({ transaction: tr }));
      },
    },
  };
  return ed;
}

describe('controller: unsaved edits vs. queued reloads', () => {
  it('saves text typed while a reload was queued instead of reloading over it', async () => {
    server.text = 'First paragraph.\n\nSecond paragraph.\n\n';
    const c = new DocController();
    const ed = fakeEditor();
    c.store.set({ payload: payload(server.text) });
    c.attachEditor(ed);
    // A save is in progress: the reload has to wait for it.
    let release!: () => void;
    (c as any).chain = new Promise<void>((r) => (release = r));
    const reload = (c as any).reloadFromServer() as Promise<void>; // dirty is false: queues a getDoc
    // The user types at the end of the second paragraph before the reload runs.
    const end = ed.state.doc.content.size - 1;
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, end)).insertText(' Typed now.'));
    release();
    await reload;
    expect(ed.state.doc.textContent).toContain('Typed now.');
    expect(server.text).toContain('Second paragraph. Typed now.');
    c.dispose();
  });
});

describe('controller: insertPageBreak cursor placement', () => {
  const setupDoc = (text: string) => {
    server.text = text;
    const c = new DocController();
    const ed = fakeEditor();
    ed.view.focus = () => {};
    c.store.set({ payload: payload(server.text) });
    c.attachEditor(ed);
    return { c, ed };
  };

  const types = (ed: ReturnType<typeof fakeEditor>) => {
    const out: string[] = [];
    ed.state.doc.forEach((n: any) => out.push(n.type.name === 'pageBreak' ? 'pageBreak' : `${n.type.name}:${n.textContent}`));
    return out;
  };

  it('inserts before a paragraph when cursor is at offset 0 (e.g. start of paragraph below a heading)', () => {
    const { c, ed } = setupDoc('# Heading\n\nBody paragraph.\n\n');
    const secondStart = ed.state.doc.child(0).nodeSize + 1; // offset 0 inside Body paragraph
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, secondStart)));
    c.insertPageBreak();
    expect(types(ed)).toEqual(['heading:Heading', 'pageBreak', 'paragraph:Body paragraph.']);
    c.dispose();
  });

  it('inserts after a heading when cursor is at the end of the heading', () => {
    const { c, ed } = setupDoc('# Heading\n\nBody paragraph.\n\n');
    const endOfHeading = ed.state.doc.child(0).nodeSize - 1;
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, endOfHeading)));
    c.insertPageBreak();
    expect(types(ed)).toEqual(['heading:Heading', 'pageBreak', 'paragraph:Body paragraph.']);
    c.dispose();
  });

  it('splits a paragraph when cursor is in the middle', () => {
    const { c, ed } = setupDoc('Hello world.\n\n');
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 7))); // after "Hello "
    c.insertPageBreak();
    expect(types(ed)).toEqual(['paragraph:Hello ', 'pageBreak', 'paragraph:world.']);
    c.dispose();
  });
});
