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
import { planAuthorship, planChanges, type DecoSpec } from './plan';

export interface ReviewPluginState {
  deco: DecorationSet;
  anchors: Map<string, number>;
}

export const reviewKey = new PluginKey<ReviewPluginState>('qwReview');

export function requestRecompute(view: EditorView) {
  view.dispatch(view.state.tr.setMeta(reviewKey, { recompute: true }).setMeta('addToHistory', false));
}

const LONG = 240;

function initial(name: string): string {
  return (name.trim()[0] ?? '?').toUpperCase();
}

function widgetDom(text: string, block: boolean, kind: AuthorKind, change: Change | undefined, id: string): HTMLElement {
  const el = document.createElement(block ? 'div' : 'span');
  el.className = `qw-del${block ? ' qw-del-block' : ''} qw-by-${kind}${text.length > LONG ? ' is-long' : ''}`;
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

function flagDom(kind: AuthorKind, author: string, id: string): HTMLElement {
  const el = document.createElement('span');
  el.className = `qw-ch-flag qw-by-${kind}`;
  el.textContent = initial(author);
  el.dataset.change = id;
  el.contentEditable = 'false';
  el.title = author;
  return el;
}

function markerDom(kind: AuthorKind, id: string): HTMLElement {
  const el = document.createElement('span');
  el.className = `qw-ch-marker qw-by-${kind}`;
  el.dataset.change = id;
  el.contentEditable = 'false';
  el.title = 'Formatting or markup changed';
  return el;
}

function changeDecorations(doc: PMNode, specs: DecoSpec[], byId: Map<string, Change>): Decoration[] {
  const out: Decoration[] = [];
  const flagged = new Set<string>();
  const flagAt = (pos: number, kind: AuthorKind, id: string) => {
    const c = byId.get(id);
    let block: number;
    try {
      const $p = doc.resolve(pos);
      if (!$p.parent.isTextblock) return;
      block = $p.start();
    } catch {
      return;
    }
    // One flag per paragraph and author kind, on the line of its first change.
    const key = `${block}:${kind}`;
    const at = pos;
    if (flagged.has(key)) return;
    flagged.add(key);
    out.push(Decoration.widget(at, () => flagDom(kind, c?.author ?? '', id), { side: -2, key: `flag-${key}-${c?.author}`, ignoreSelection: true }));
  };
  // A change inside a table cell also tints that cell in the author's colour.
  const tinted = new Set<number>();
  const tintCell = (pos: number, kind: AuthorKind, id: string) => {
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
      out.push(Decoration.node(at, at + n.nodeSize, { class: `qw-cell-changed qw-by-${kind}`, 'data-change': id }));
      return;
    }
  };
  for (const s of specs) {
    const c = byId.get(s.change);
    const author = c?.author ?? '';
    if (s.t === 'inline' || s.t === 'node') tintCell(s.from, s.kind, s.change);
    else tintCell(s.pos, s.kind, s.change);
    if (s.t === 'inline') {
      out.push(Decoration.inline(s.from, s.to, { class: `qw-ins qw-by-${s.kind}`, 'data-change': s.change }));
      flagAt(s.from, s.kind, s.change);
    } else if (s.t === 'node') {
      const cls = s.cls === 'block-ins' ? 'qw-block-ins' : 'qw-modified';
      const node = doc.nodeAt(s.from);
      if (!node || s.from + node.nodeSize !== s.to) continue;
      out.push(Decoration.node(s.from, s.to, { class: `${cls} qw-by-${s.kind}`, 'data-change': s.change, 'data-initial': initial(author), title: s.cls === 'modified' ? `Changed by ${author}` : `Inserted by ${author}` }));
      if (node.isInline) flagAt(s.from, s.kind, s.change);
    } else if (s.t === 'widget') {
      out.push(
        Decoration.widget(s.pos, () => widgetDom(s.text, s.block, s.kind, c, s.change), {
          side: s.side,
          key: `del-${s.change}-${s.block}`,
          ignoreSelection: true,
          marks: [],
        }),
      );
      if (!s.block) flagAt(s.pos, s.kind, s.change);
    } else {
      out.push(Decoration.widget(s.pos, () => markerDom(s.kind, s.change), { side: -1, key: `mk-${s.change}`, ignoreSelection: true, marks: [] }));
      flagAt(s.pos, s.kind, s.change);
    }
  }
  return out;
}

function compute(c: DocController, state: EditorState): ReviewPluginState | null {
  const rv = c.review.store.get();
  const payload = c.store.get().payload;
  const res = rv.response;
  if (!payload || !res || !c.inSync()) return null;
  const map = buildOffsetMap(state.doc, c.bk.blocks);
  const plan = planChanges(map, rv.changes, payload.text);
  queueMicrotask(() => c.review.setHidden(plan.hidden));
  let decos: Decoration[] = [];
  if (rv.view === 'markup') {
    const byId = new Map(rv.changes.map((x) => [x.id, x]));
    decos = changeDecorations(state.doc, plan.specs, byId);
  } else if (rv.view === 'authorship') {
    decos = planAuthorship(map, res.authorship).map((s) =>
      Decoration.inline(s.from, s.to, { class: `qw-auth qw-by-${s.kind}`, title: s.author }),
    );
  }
  return { deco: DecorationSet.create(state.doc, decos), anchors: plan.anchors };
}

export function reviewPlugin(c: DocController): Plugin<ReviewPluginState> {
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  const changeEl = (t: EventTarget | null) => (t as HTMLElement | null)?.closest?.('[data-change]') as HTMLElement | null;
  return new Plugin<ReviewPluginState>({
    key: reviewKey,
    state: {
      init: () => ({ deco: DecorationSet.empty, anchors: new Map() }),
      apply(tr, prev, _old, next) {
        if (tr.getMeta(reviewKey)?.recompute) {
          const r = compute(c, next);
          if (r) return r;
        }
        if (!tr.docChanged) return prev;
        const anchors = new Map<string, number>();
        prev.anchors.forEach((p, id) => anchors.set(id, tr.mapping.map(p)));
        return { deco: prev.deco.map(tr.mapping, tr.doc), anchors };
      },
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
