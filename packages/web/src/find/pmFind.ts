/**
 * Find / replace in the visual editor: a plugin holding the query and its matches, drawn as inline
 * decorations (every match, and the current one distinctly). Replacing goes through ordinary
 * transactions, so undo, the review plugin's authorship and tracked changes see a normal edit; Replace
 * all is a single transaction and a single undo step.
 */
import { AllSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { closeHistory } from '@tiptap/pm/history';
import { findInDoc, matchAtOrAfter, replaceAllInText, stepMatch, type FindQuery, type MatchRange } from './match';
import { findInMeta, metaFields, paintMeta, replaceInField, scrollToMeta, shownMetaFields, type MetaMatch } from './metaFind';
import { publishFindStatus, registerFindTarget, unregisterFindTarget, type FindTarget } from './store';

export interface PMFindState {
  query: FindQuery | null;
  matches: MatchRange[];
  current: number;
  decos: DecorationSet;
}

/** `query`: set (or clear) the query; `at`: make the first match at or after it current; `current`: that index. */
type Meta = { query?: FindQuery | null; at?: number; current?: number };

export const findKey = new PluginKey<PMFindState>('qwFind');

const EMPTY: PMFindState = { query: null, matches: [], current: -1, decos: DecorationSet.empty };

function decorate(state: Omit<PMFindState, 'decos'>, doc: EditorState['doc']): PMFindState {
  const decos = state.matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === state.current ? 'qw-find-match qw-find-current' : 'qw-find-match' }));
  return { ...state, decos: DecorationSet.create(doc, decos) };
}

/** The plugin state after `tr` (exported for the tests). */
export function applyFind(v: PMFindState, tr: Transaction): PMFindState {
  const meta = tr.getMeta(findKey) as Meta | undefined;
  if (!meta && !(tr.docChanged && v.query)) return v;
  const query = meta && 'query' in meta ? meta.query ?? null : v.query;
  if (!query) return EMPTY;
  const requery = !!meta && 'query' in meta;
  const matches = requery || tr.docChanged ? findInDoc(tr.doc, query) : v.matches;
  let current: number;
  if (meta?.current !== undefined) current = meta.current < matches.length ? meta.current : -1;
  else if (meta?.at !== undefined) current = matchAtOrAfter(matches, meta.at);
  else if (requery) current = matchAtOrAfter(matches, tr.selection.from);
  else {
    // An edit: keep to the match that was current (or the next one, if it went).
    const old = v.matches[v.current];
    current = matchAtOrAfter(matches, old ? tr.mapping.map(old.from, -1) : tr.selection.from);
  }
  return decorate({ query, matches, current }, tr.doc);
}

/** A transaction replacing every match of the plugin's query with `text` (null if there are none). */
export function replaceAllTr(state: EditorState, text: string): Transaction | null {
  const s = findKey.getState(state);
  if (!s?.matches.length) return null;
  const tr = closeHistory(state.tr);
  // Last to first, so the earlier positions stay valid.
  for (let i = s.matches.length - 1; i >= 0; i--) {
    const m = s.matches[i];
    if (text) tr.insertText(text, m.from, m.to);
    else tr.delete(m.from, m.to);
  }
  return tr;
}

/** A transaction replacing the current match with `text`; the next match after it becomes current. */
export function replaceCurrentTr(state: EditorState, text: string): Transaction | null {
  const s = findKey.getState(state);
  const m = s?.matches[s.current];
  if (!m) return null;
  const tr = text ? state.tr.insertText(text, m.from, m.to) : state.tr.delete(m.from, m.to);
  return tr.setMeta(findKey, { at: m.from + text.length } satisfies Meta);
}

/** The nearest scrolling ancestor of `el` (the desk in the app). */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/**
 * Bring a match into view, centred, if it is not already well inside the scroller. Done by hand rather
 * than with PM's scrollIntoView: the page view's sheets, gaps and zoom live in the desk, and the deck's
 * one-slide view moves the desk to the slide holding the selection first (its own rAF, which runs before
 * this one), so measuring after layout gives the right answer in every view.
 */
function scrollToMatch(view: EditorView, m: MatchRange): void {
  requestAnimationFrame(() => {
    if (view.isDestroyed || m.to > view.state.doc.content.size) return;
    const box = scrollParent(view.dom as HTMLElement);
    if (!box) return;
    let top: number, bottom: number, left: number;
    try {
      const a = view.coordsAtPos(m.from, 1);
      const b = view.coordsAtPos(m.to, -1);
      top = Math.min(a.top, b.top);
      bottom = Math.max(a.bottom, b.bottom);
      left = a.left;
    } catch {
      return;
    }
    const r = box.getBoundingClientRect();
    const margin = Math.min(80, r.height / 4);
    if (top < r.top + margin || bottom > r.bottom - margin) box.scrollTop += (top + bottom) / 2 - (r.top + r.height / 2);
    if (left < r.left || left > r.right - 20) box.scrollLeft += left - (r.left + r.width / 2);
  });
}

interface VisualTarget extends FindTarget {
  /** Look again in the title block's fields and report the count (after an edit there or in the document). */
  refresh(): void;
}

function makeTarget(view: EditorView): VisualTarget {
  const state = () => findKey.getState(view.state) ?? EMPTY;
  /** Matches in the title block's fields, before the document's; `metaCur` the current one of them (-1: none). */
  let meta: MetaMatch[] = [];
  let metaCur = -1;
  const publish = () => {
    const s = state();
    if (!s.query) return;
    publishFindStatus({ count: meta.length + s.matches.length, index: metaCur >= 0 ? metaCur : s.current >= 0 ? meta.length + s.current : -1 });
  };
  const lookInMeta = () => {
    meta = findInMeta(state().query);
    if (metaCur >= meta.length) metaCur = meta.length - 1;
    paintMeta(meta, metaCur);
  };
  /** Select the current match (the deck view follows the selection) and scroll to it. */
  const showCurrent = () => {
    const s = state();
    const m = s.matches[s.current];
    if (!m) return;
    const { from, to } = view.state.selection;
    if (from !== m.from || to !== m.to) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, m.from, m.to)));
    scrollToMatch(view, m);
  };
  /** Make match `i` of all (the title block's first) current. */
  const go = (i: number) => {
    if (i < meta.length) {
      metaCur = i;
      view.dispatch(view.state.tr.setMeta(findKey, { current: -1 } satisfies Meta));
      paintMeta(meta, metaCur);
      scrollToMeta(meta[i]);
    } else {
      metaCur = -1;
      paintMeta(meta, -1);
      view.dispatch(view.state.tr.setMeta(findKey, { current: i - meta.length } satisfies Meta));
      showCurrent();
    }
    publish();
  };
  return {
    refresh() {
      lookInMeta();
      publish();
    },
    setQuery(q) {
      metaCur = -1;
      view.dispatch(view.state.tr.setMeta(findKey, { query: q } satisfies Meta).setMeta('addToHistory', false));
      lookInMeta();
      if (!q) return;
      // Only the title block has it: start there.
      if (!state().matches.length && meta.length) go(0);
      else showCurrent();
      publish();
    },
    step(dir) {
      const s = state();
      const n = meta.length + s.matches.length;
      if (!n) return;
      let i: number;
      const sel = view.state.selection;
      const cur = s.matches[s.current];
      if (metaCur >= 0) i = stepMatch(n, metaCur, dir);
      else if (cur && sel.from === cur.from && sel.to === cur.to) i = stepMatch(n, meta.length + s.current, dir);
      // Moved away since (clicked elsewhere): continue from the cursor rather than the old match.
      else if (dir > 0) {
        const k = s.matches.findIndex((m) => m.from >= sel.to);
        i = k < 0 ? 0 : meta.length + k;
      } else {
        i = n - 1;
        for (let k = s.matches.length - 1; k >= 0; k--)
          if (s.matches[k].to <= sel.from) {
            i = meta.length + k;
            break;
          }
      }
      go(i);
    },
    replace(text) {
      if (metaCur >= 0) {
        const m = meta[metaCur];
        replaceInField(m, text);
        lookInMeta();
        // The next match after the replaced text: later in that field, in a later field, else the document's first.
        const k = meta.findIndex((x) => x.order > m.order || (x.order === m.order && x.from >= m.from + text.length));
        const n = meta.length + state().matches.length;
        if (!n) {
          metaCur = -1;
          paintMeta(meta, -1);
          publish();
        } else go(k >= 0 ? k : meta.length < n ? meta.length : 0);
        return;
      }
      const s = state();
      const cur = s.matches[s.current];
      const sel = view.state.selection;
      // The first press of Replace on a match that is not selected only goes to it (as Word does).
      if (!cur || sel.from !== cur.from || sel.to !== cur.to) {
        if (cur) showCurrent();
        else this.step(1);
        return;
      }
      const tr = replaceCurrentTr(view.state, text);
      if (!tr) return;
      view.dispatch(tr);
      showCurrent();
    },
    replaceAll(text) {
      const q = state().query;
      let count = 0;
      if (q) {
        for (const f of shownMetaFields()) {
          const r = replaceAllInText(f.el.textContent ?? '', q, text);
          if (r.count) {
            f.setText(r.text);
            count += r.count;
          }
        }
      }
      const n = state().matches.length;
      const tr = replaceAllTr(view.state, text);
      if (tr) view.dispatch(tr);
      metaCur = -1;
      lookInMeta();
      publish();
      return count + (tr ? n : 0);
    },
    selectedText() {
      const { from, to, empty } = view.state.selection;
      if (empty) return '';
      const t = view.state.doc.textBetween(from, to, '\n', '');
      return t.includes('\n') ? '' : t;
    },
    focus: () => view.focus(),
    selectAll() {
      view.focus();
      view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
    },
  };
}

export function findPlugin(): Plugin<PMFindState> {
  return new Plugin<PMFindState>({
    key: findKey,
    state: {
      init: () => EMPTY,
      apply: (tr, v) => applyFind(v, tr),
    },
    props: {
      decorations: (state) => findKey.getState(state)?.decos ?? DecorationSet.empty,
    },
    view(view) {
      const target = makeTarget(view);
      registerFindTarget('visual', target);
      // The title block's fields came, went or changed: look in them again.
      const off = metaFields.subscribe(() => {
        if (findKey.getState(view.state)?.query) target.refresh();
      });
      return {
        update(v, prev) {
          const s = findKey.getState(v.state);
          if (s && s !== findKey.getState(prev) && s.query) target.refresh();
        },
        destroy: () => {
          off();
          paintMeta([], -1);
          unregisterFindTarget('visual', target);
        },
      };
    },
  });
}
