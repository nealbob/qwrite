/**
 * The review decoration plugin: redlines, authorship tints and margin flags.
 * Decorations only; the document is never changed, so saving is unaffected.
 *
 * Planning (./plan.ts) runs when asked (`requestRecompute`) and only while
 * the editor shows exactly the saved file; otherwise the previous
 * decorations are mapped through each transaction.
 */
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { AuthorKind, Change } from '@qwrite/core/types';
import type { DocController } from '../editor/controller';
import { buildOffsetMap } from './offsets';
import { responseMatches } from './review';
import { planAuthorship, planChanges, type DecoSpec } from './plan';

export interface ReviewPluginState {
  deco: DecorationSet;
  anchors: Map<string, number>;
  /**
   * False for the state a fresh EditorState starts with (EditorState.create in
   * loadIntoEditor: mode switch, File > Open, ...): nothing has been planned
   * for it yet, so the plugin view asks for a plan as soon as it sees one.
   */
  planned: boolean;
}

export const reviewKey = new PluginKey<ReviewPluginState>('qwReview');

export function requestRecompute(view: EditorView) {
  view.dispatch(view.state.tr.setMeta(reviewKey, { recompute: true }).setMeta('addToHistory', false));
}

/**
 * Ids of the changes drawn inside [from, to]: insertions/modified nodes that overlap it, and
 * deletion / formatting markers that sit within it (edges included). Flags and cell tints don't count.
 */
export function changesInRange(state: EditorState, from: number, to: number): string[] {
  const st = reviewKey.getState(state);
  if (!st || from >= to) return [];
  const ids = new Set<string>();
  for (const d of st.deco.find(from, to, (spec) => typeof spec.change === 'string')) {
    const inside = d.from === d.to ? d.from >= from && d.from <= to : d.from < to && d.to > from;
    if (inside) ids.add((d.spec as { change: string }).change);
  }
  return [...ids];
}

/**
 * Ids of the changes inside the selection. A cell selection (dragging across table cells) is one
 * range per cell, and `selection.from/to` only covers the first of them, so every range is checked.
 */
export function changesInSelection(state: EditorState): string[] {
  const ids: string[] = [];
  for (const r of state.selection.ranges) for (const id of changesInRange(state, r.$from.pos, r.$to.pos)) if (!ids.includes(id)) ids.push(id);
  return ids;
}

const LONG = 240;

function initial(name: string): string {
  return (name.trim()[0] ?? '?').toUpperCase();
}

/** `au` = the author's colour classes (AuthorBook.cls: qw-by-human, or qw-by-ai qw-col-cN). */
function widgetDom(text: string, block: boolean, au: string, kind: AuthorKind, change: Change | undefined, id: string): HTMLElement {
  const el = document.createElement(block ? 'div' : 'span');
  el.className = `qw-del${block ? ' qw-del-block' : ''} ${au}${text.length > LONG ? ' is-long' : ''}`;
  el.dataset.change = id;
  el.contentEditable = 'false';
  if (block) {
    const lines = text.split('\n');
    for (const l of lines) {
      const p = document.createElement('div');
      p.className = 'qw-del-line';
      p.textContent = l;
      el.appendChild(p);
    }
  } else el.textContent = text;
  el.title = `Deleted by ${change?.author ?? (kind === 'ai' ? 'AI' : 'you')}`;
  return el;
}

function flagDom(au: string, author: string, id: string): HTMLElement {
  const el = document.createElement('span');
  el.className = `qw-ch-flag ${au}`;
  el.textContent = initial(author);
  el.dataset.change = id;
  el.contentEditable = 'false';
  el.title = author;
  return el;
}

function markerDom(au: string, id: string): HTMLElement {
  const el = document.createElement('span');
  el.className = `qw-ch-marker ${au}`;
  el.dataset.change = id;
  el.contentEditable = 'false';
  el.title = 'Formatting or markup changed';
  return el;
}

function changeDecorations(doc: PMNode, specs: DecoSpec[], byId: Map<string, Change>, clsOf: (author: string, kind: AuthorKind) => string): Decoration[] {
  const out: Decoration[] = [];
  const flagged = new Set<string>();
  const flagAt = (pos: number, au: string, id: string) => {
    const c = byId.get(id);
    let block: number;
    try {
      const $p = doc.resolve(pos);
      if (!$p.parent.isTextblock) return;
      block = $p.start();
    } catch {
      return;
    }
    // One flag per paragraph and author, on the line of their first change.
    const key = `${block}:${au}:${c?.author}`;
    if (flagged.has(key)) return;
    flagged.add(key);
    out.push(Decoration.widget(pos, () => flagDom(au, c?.author ?? '', id), { side: -2, key: `flag-${key}`, ignoreSelection: true }));
  };
  // A change inside a table cell also tints that cell in the author's colour.
  const tinted = new Set<number>();
  const tintCell = (pos: number, au: string, id: string) => {
    let $p;
    try {
      $p = doc.resolve(pos);
    } catch {
      return;
    }
    for (let d = $p.depth; d > 0; d--) {
      const n = $p.node(d);
      if (n.type.name !== 'tableCell' && n.type.name !== 'tableHeader') continue;
      const at = $p.before(d);
      if (tinted.has(at)) return;
      tinted.add(at);
      out.push(Decoration.node(at, at + n.nodeSize, { class: `qw-cell-changed ${au}`, 'data-change': id }));
      return;
    }
  };
  for (const s of specs) {
    const c = byId.get(s.change);
    const author = c?.author ?? '';
    const au = clsOf(author, s.kind);
    if (s.t === 'inline' || s.t === 'node') tintCell(s.from, au, s.change);
    else tintCell(s.pos, au, s.change);
    if (s.t === 'inline') {
      out.push(Decoration.inline(s.from, s.to, { class: `qw-ins ${au}`, 'data-change': s.change }, { change: s.change }));
      flagAt(s.from, au, s.change);
    } else if (s.t === 'node') {
      const cls = s.cls === 'block-ins' ? 'qw-block-ins' : 'qw-modified';
      const node = doc.nodeAt(s.from);
      if (!node || s.from + node.nodeSize !== s.to) continue;
      out.push(Decoration.node(s.from, s.to, { class: `${cls} ${au}`, 'data-change': s.change, 'data-initial': initial(author), title: s.cls === 'modified' ? `Changed by ${author}` : `Inserted by ${author}` }, { change: s.change }));
      if (node.isInline) flagAt(s.from, au, s.change);
    } else if (s.t === 'widget') {
      out.push(
        Decoration.widget(s.pos, () => widgetDom(s.text, s.block, au, s.kind, c, s.change), {
          side: s.side,
          key: `del-${s.change}-${s.block}-${au}`,
          change: s.change,
          ignoreSelection: true,
          marks: [],
        }),
      );
      if (!s.block) flagAt(s.pos, au, s.change);
    } else {
      out.push(Decoration.widget(s.pos, () => markerDom(au, s.change), { side: -1, key: `mk-${s.change}-${au}`, change: s.change, ignoreSelection: true, marks: [] }));
      flagAt(s.pos, au, s.change);
    }
  }
  return out;
}

function compute(c: DocController, state: EditorState): ReviewPluginState | null {
  const rv = c.review.store.get();
  const payload = c.store.get().payload;
  const res = rv.response;
  // Plan only from a response computed for exactly the saved text the editor shows; otherwise keep
  // the previous decorations (mapped through edits) until a matching response arrives.
  if (!payload || !res || !responseMatches(res, payload) || !c.inSync()) return null;
  const map = buildOffsetMap(state.doc, c.bk.blocks);
  const plan = planChanges(map, rv.changes, payload.text);
  queueMicrotask(() => c.review.setHidden(plan.hidden));
  let decos: Decoration[] = [];
  if (rv.view === 'markup') {
    const byId = new Map(rv.changes.map((x) => [x.id, x]));
    // The author filter (side panel) also limits which changes are marked up in the page.
    const shown = new Set(c.review.visibleChanges().map((x) => x.id));
    const specs = shown.size === rv.changes.length ? plan.specs : plan.specs.filter((s) => shown.has(s.change));
    decos = changeDecorations(state.doc, specs, byId, (a, k) => c.review.authorClass(a, k));
  } else if (rv.view === 'authorship') {
    decos = planAuthorship(map, res.authorship).map((s) =>
      Decoration.inline(s.from, s.to, { class: `qw-auth ${c.review.authorClass(s.author, s.kind)}`, title: s.author }),
    );
  }
  return { deco: DecorationSet.create(state.doc, decos), anchors: plan.anchors, planned: true };
}

export function reviewPlugin(c: DocController): Plugin<ReviewPluginState> {
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  const changeEl = (t: EventTarget | null) => (t as HTMLElement | null)?.closest?.('[data-change]') as HTMLElement | null;
  /** Plugin states made by `init` (a new EditorState), not yet planned. */
  const fresh = new WeakSet<ReviewPluginState>();
  return new Plugin<ReviewPluginState>({
    key: reviewKey,
    state: {
      init: () => {
        const st: ReviewPluginState = { deco: DecorationSet.empty, anchors: new Map(), planned: false };
        fresh.add(st);
        return st;
      },
      apply(tr, prev, _old, next) {
        if (tr.getMeta(reviewKey)?.recompute) {
          const r = compute(c, next);
          if (r) return r;
        }
        if (!tr.docChanged) return prev;
        const anchors = new Map<string, number>();
        prev.anchors.forEach((p, id) => anchors.set(id, tr.mapping.map(p)));
        return { deco: prev.deco.map(tr.mapping, tr.doc), anchors, planned: prev.planned };
      },
    },
    // A replaced EditorState (view.updateState) re-runs `init`, dropping every decoration; nothing in
    // the review store changes then, so nobody would ask for a new plan. Ask here, once per new state.
    // (Only the init state itself: when that plan fails because the editor is not in sync or the
    // response is stale, the next save / changes response asks again anyway.)
    view: (view) => {
      let asked: ReviewPluginState | undefined;
      const check = () => {
        const st = reviewKey.getState(view.state);
        if (st && fresh.has(st) && st !== asked) {
          asked = st;
          c.review.recompute();
        }
      };
      // The changes inside the selection, for "Accept / Reject selected".
      const select = () => c.review.setSelected(changesInSelection(view.state));
      check();
      select();
      return {
        update: () => {
          check();
          select();
        },
        destroy: () => c.review.setSelected([]),
      };
    },
    props: {
      decorations: (state) => reviewKey.getState(state)?.deco,
      handleDOMEvents: {
        mouseover: (_view, e) => {
          const el = changeEl(e.target);
          if (!el) return false;
          clearTimeout(hideTimer);
          const id = el.dataset.change!;
          const cur = c.review.store.get().hover;
          if (cur?.pinned && cur.id !== id) return false;
          if (cur?.id === id) return false;
          const r = el.getBoundingClientRect();
          c.review.store.set({ hover: { id, rect: { left: r.left, top: r.top, bottom: r.bottom }, pinned: false } });
          return false;
        },
        mouseout: (_view, e) => {
          const el = changeEl(e.target);
          if (!el || changeEl(e.relatedTarget) === el) return false;
          clearTimeout(hideTimer);
          hideTimer = setTimeout(() => {
            const h = c.review.store.get().hover;
            if (h && !h.pinned && !document.querySelector('.qw-change-pop:hover')) c.review.store.set({ hover: null });
          }, 350);
          return false;
        },
        click: (_view, e) => {
          const el = changeEl(e.target);
          if (!el) {
            if (c.review.store.get().hover?.pinned) c.review.store.set({ hover: null });
            return false;
          }
          const id = el.dataset.change!;
          const r = el.getBoundingClientRect();
          c.review.store.set({ hover: { id, rect: { left: r.left, top: r.top, bottom: r.bottom }, pinned: true } });
          c.store.set({ sideTab: 'changes' });
          c.review.focusChange(id, { scroll: false });
          return false;
        },
      },
    },
  });
}
