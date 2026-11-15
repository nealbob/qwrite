/**
 * Regression: after Source -> Visual the tracked changes were no longer
 * marked (even with "All markup") until something else asked for a re-plan.
 * Switching back re-creates the EditorState (EditorState.create in
 * loadIntoEditor), which resets the review plugin to no decorations, and the
 * review store saw nothing new (same payload object), so nobody re-planned.
 */
import { describe, expect, it, vi } from 'vitest';
import { EditorState, type Transaction } from '@tiptap/pm/state';
import { computeChanges, hashText } from '@qwrite/core';
import type { ChangesResponse, DocPayload, SaveTextRequest } from '@qwrite/core/types';
import { schema } from '../pandoc/testutil';
import { docBlocks } from './testdoc';

const server = vi.hoisted(() => ({ base: '', text: '' }));

function payload(text: string): DocPayload {
  return { path: '/x.qmd', name: 'x.qmd', version: hashText(text), text, blocks: docBlocks(text), threads: {}, meta: {}, bibliography: [], user: 'Tester' };
}

/** The changes response the server would send for the current text: one AI version on top of the baseline. */
function changes(): ChangesResponse {
  const r = computeChanges([
    { text: server.base, author: 'Tester', authorKind: 'human' },
    { text: server.text, author: 'Claude Code', authorKind: 'ai', sha: 'a'.repeat(40) },
  ]);
  return {
    baseline: 'b',
    baseText: r.baseText,
    changes: r.changes,
    authorship: r.authorship,
    version: hashText(server.text),
    authors: [
      { name: 'Tester', kind: 'human', handle: 'tester', color: 'human' },
      { name: 'Claude Code', kind: 'ai', handle: 'claude-code', color: 'c1' },
    ],
  };
}

vi.mock('../api', () => ({
  ApiError: class extends Error {},
  connectEvents: () => () => {},
  api: {
    getDoc: async () => payload(server.text),
    saveText: async (req: SaveTextRequest) => {
      server.text = req.text;
      return { doc: payload(server.text), merged: false, conflicts: 0 };
    },
    getChanges: async () => changes(),
    getSettings: async () => ({ trackHuman: false, outsideEditAuthor: 'ask', authorColors: {} }),
    renderCitations: async () => ({ rendered: [], bibliographyHtml: '', missing: [] }),
    getBib: async () => ({ entries: [], files: [] }),
    selection: async () => ({ ok: true }),
  },
}));

vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

const { DocController } = await import('../editor/controller');
const { reviewKey, reviewPlugin } = await import('./plugin');

/** Just enough of a Tiptap editor for the controller, with the real review plugin. */
function fakeEditor(plugins: any[]) {
  const listeners: Array<(e: { transaction: Transaction }) => void> = [];
  const ed: any = {
    schema,
    state: EditorState.create({ schema, plugins }),
    on: (ev: string, fn: any) => ev === 'transaction' && listeners.push(fn),
    commands: { setTextSelection: () => true, focus: () => true },
    view: {
      get state() {
        return ed.state;
      },
      dom: { isConnected: false },
      nodeDOM: () => null,
      domAtPos: () => ({ node: { nodeType: 3, parentElement: null } }),
      updateState: (s: EditorState) => (ed.state = s),
      dispatch: (tr: Transaction) => {
        ed.state = ed.state.apply(tr);
        listeners.forEach((l) => l({ transaction: tr }));
      },
    },
  };
  return ed;
}

const settle = () => new Promise((r) => setTimeout(r, 20));

function marked(ed: any): string[] {
  const set = reviewKey.getState(ed.state)?.deco;
  return (set?.find() ?? []).map((d: any) => String(d.type?.attrs?.class ?? d.spec?.key ?? ''));
}

async function setup() {
  server.base = 'Alpha one.\n\nBeta two.\n';
  server.text = 'Alpha one, and more.\n\nBeta two.\n';
  const c = new DocController();
  const ed = fakeEditor([reviewPlugin(c)]);
  c.store.set({ payload: payload(server.text) });
  c.attachEditor(ed);
  // Let the fetch the review controller schedules for a new version run, so no stray re-plan is pending
  // (a pending one would hide the bug).
  await new Promise((r) => setTimeout(r, 200));
  await c.review.fetch();
  await settle();
  return { c, ed };
}

describe('review decorations survive editor state replacement', () => {
  it('are back after Visual -> Source -> Visual', async () => {
    const { c, ed } = await setup();
    const before = marked(ed);
    expect(before.some((k) => k.includes('qw-ins'))).toBe(true);
    // the author's own colour, not the generic AI one
    expect(before.some((k) => k.includes('qw-col-c1'))).toBe(true);
    await c.setMode('source');
    await c.setMode('visual');
    await settle();
    expect(marked(ed)).toEqual(before);
    c.dispose();
  });

  it('show a change saved while in source mode once back in visual', async () => {
    const { c, ed } = await setup();
    await c.setMode('source');
    c.onSourceChange(server.text.replace('Beta two.', 'Beta two, edited in source.'));
    await c.flush();
    // the server now reports the source edit as pending too
    await c.review.fetch();
    await settle();
    await c.setMode('visual');
    await settle();
    const ins = marked(ed).filter((k) => k.includes('qw-ins'));
    expect(ins.length).toBe(2);
    c.dispose();
  });

  it('are planned again when the document is replaced (File > Open, reload)', async () => {
    const { c, ed } = await setup();
    const before = marked(ed);
    c.loadIntoEditor(payload(server.text));
    expect(marked(ed)).toEqual([]); // a fresh EditorState has none ...
    await settle();
    expect(marked(ed)).toEqual(before); // ... until the plugin is planned again
    c.dispose();
  });
});
