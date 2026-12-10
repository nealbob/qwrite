import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { parseComments } from '@qwrite/core';
import type { PandocBlock } from '@qwrite/core/types';
import { buildBookkeeping } from '../pandoc/doc';
import { schema } from '../pandoc/testutil';
import { addCommentTr, buildSaveRequest, commentAnchors, commentMarkupRanges, handleOf, isAiHandle, isCommentOnlyChange, pointContext } from './comments';
import { loadDoc } from './testdoc';

const text = readFileSync(join(__dirname, '../../../../fixtures/report-review.qmd'), 'utf8');
const existing = parseComments(text).map((t) => t.id);

function find(doc: PMNode, needle: string): number {
  let at = -1;
  doc.descendants((n, pos) => {
    if (at >= 0) return false;
    if (n.isText && n.text!.includes(needle)) at = pos + n.text!.indexOf(needle);
    return true;
  });
  if (at < 0) throw new Error(`not found: ${needle}`);
  return at;
}

function setup(sel: (doc: PMNode) => [number, number]) {
  const { blocks, doc } = loadDoc(text);
  const [from, to] = sel(doc);
  const state = EditorState.create({ doc, schema, selection: TextSelection.create(doc, from, to) });
  const bk = buildBookkeeping(doc, blocks);
  return { state, bk, blocks };
}

const DATE = '2026-11-13T09:30';

/** All Span inlines with class qw-comment in some Pandoc blocks. */
function spans(ast: PandocBlock[]): Array<{ cid: string; text: string }> {
  const out: Array<{ cid: string; text: string }> = [];
  const walk = (x: any): void => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== 'object') return;
    if (x.t === 'Span' && x.c[0][1].includes('qw-comment')) {
      const cid = x.c[0][2].find(([k]: [string]) => k === 'cid')?.[1];
      const s = x.c[1].map((i: any) => (i.t === 'Str' ? i.c : i.t === 'Space' ? ' ' : '')).join('');
      out.push({ cid, text: s });
    }
    Object.values(x).forEach(walk);
  };
  walk(ast);
  return out;
}

describe('addCommentTr + buildSaveRequest', () => {
  it('anchors a new thread on the selection and sends it with the save', () => {
    const { state, bk } = setup((doc) => {
      const p = find(doc, 'southern basin');
      return [p, p + 'southern basin'.length];
    });
    const r = addCommentTr(state, { body: ' Name the basin? ', user: 'Neal Pike', toAi: true, existing, date: DATE });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.thread.id).toBe('c11');
    expect(r.clipped).toBe(false);
    expect(r.thread.entries).toEqual([{ author: 'neal-pike', to: 'ai', date: DATE, body: 'Name the basin?' }]);
    const next = state.apply(r.tr);
    expect(commentAnchors(next.doc).get('c11')).toBeTruthy();

    const req = buildSaveRequest(next.doc, bk, 'v1', { c11: r.thread })!;
    expect(req.baseVersion).toBe('v1');
    expect(req.threads).toEqual({ c11: r.thread });
    const edits = req.items.filter((i) => 'ast' in i);
    expect(edits).toHaveLength(1);
    const edit = edits[0] as { ast: PandocBlock[]; origin?: string };
    expect(edit.origin).toBe(bk.blocks.find((b) => b.source.includes('southern basin'))!.id);
    const sp = spans(edit.ast);
    expect(sp.find((s) => s.cid === 'c11')).toEqual({ cid: 'c11', text: 'southern basin' });
    // The existing comment in the same paragraph is untouched.
    expect(sp.find((s) => s.cid === 'c1')).toBeTruthy();
    // Every other block is kept byte-for-byte.
    expect(req.items.filter((i) => 'keep' in i)).toHaveLength(bk.blocks.length - 1);
  });

  it('refuses a comment that overlaps another, and describes where a point comment is', () => {
    const { state } = setup((doc) => {
      const p = find(doc, 'southern basin');
      return [p, p + 'southern basin'.length];
    });
    const first = addCommentTr(state, { body: 'x', user: 'Neal', toAi: false, existing, date: DATE });
    if (!first.ok) throw new Error(first.error);
    const next = state.apply(first.tr);
    const p = find(next.doc, 'southern basin');
    const at = (from: number, to: number) =>
      addCommentTr(next.apply(next.tr.setSelection(TextSelection.create(next.doc, from, to))), { body: 'y', user: 'Neal', toAi: false, existing, date: DATE });
    expect(at(p - 4, p + 4).ok).toBe(false);
    expect(at(p + 3, p + 3).ok).toBe(false);
    const point = at(p, p);
    if (!point.ok) throw new Error(point.error);
    expect(pointContext(point.tr.doc, point.thread.id)).toMatch(/after “/);
  });

  it('clips a selection spanning several blocks to the first one', () => {
    const { state } = setup((doc) => [find(doc, 'sequence of signals'), find(doc, 'Our contribution') + 3]);
    const r = addCommentTr(state, { body: 'x', user: 'Neal', toAi: false, existing, date: DATE });
    expect(r.ok && r.clipped).toBe(true);
    if (!r.ok) return;
    expect(r.thread.anchor).toBe('sequence of signals.');
    expect(r.thread.entries[0].to).toBeUndefined();
  });

  it('a collapsed cursor makes a point comment', () => {
    const { state, bk } = setup((doc) => {
      const p = find(doc, 'Timing matters.') + 'Timing matters.'.length;
      return [p, p];
    });
    const r = addCommentTr(state, { body: 'Expand?', user: 'Neal', toAi: true, existing, date: DATE });
    expect(r.ok && r.point).toBe(true);
    if (!r.ok) return;
    const next = state.apply(r.tr);
    const req = buildSaveRequest(next.doc, bk, 'v1', { [r.thread.id]: r.thread })!;
    const edit = req.items.find((i) => 'ast' in i) as { ast: PandocBlock[] };
    expect(spans(edit.ast)).toEqual([{ cid: r.thread.id, text: '' }]);
  });

  it('refuses empty bodies and code', () => {
    const { state } = setup((doc) => [find(doc, 'southern'), find(doc, 'southern') + 3]);
    expect(addCommentTr(state, { body: '  ', user: 'Neal', toAi: false, existing }).ok).toBe(false);
    const c = setup((doc) => [find(doc, 'some anchored'), find(doc, 'some anchored') + 4]);
    const r = addCommentTr(c.state, { body: 'x', user: 'Neal', toAi: false, existing });
    expect(r.ok).toBe(false);
  });

  it('no edits -> no save request', () => {
    const { state, bk } = setup(() => [1, 1]);
    expect(buildSaveRequest(state.doc, bk, 'v1', {})).toBeNull();
  });
});

describe('author helpers', () => {
  it('handles and AI detection', () => {
    expect(handleOf('Neal Pike')).toBe('neal-pike');
    expect(isAiHandle('claude')).toBe(true);
    expect(isAiHandle('ai')).toBe(true);
    expect(isAiHandle('neal')).toBe(false);
  });
});

describe('isCommentOnlyChange', () => {
  it('hides changes that only add comment markup, keeps edits of anchored text', async () => {
    const { computeChanges, addComment } = await import('@qwrite/core');
    const added = addComment(text, { anchorText: 'policy lever', author: 'neal', body: 'Too strong?', to: 'ai', date: DATE }).text;
    const edited = added.replace('{==policy lever==}', '{==policy instrument==}');
    const set = computeChanges([
      { text, author: 'Neal', authorKind: 'human' },
      { text: edited, author: 'Neal', authorKind: 'human' },
    ]);
    const cur = commentMarkupRanges(edited);
    const base = commentMarkupRanges(text);
    const visible = set.changes.filter((c) => !isCommentOnlyChange(c, cur, base));
    expect(set.changes.length).toBeGreaterThan(visible.length);
    expect(visible).toHaveLength(1);
    expect(visible[0].inserted).toContain('instrument');
  });
});
