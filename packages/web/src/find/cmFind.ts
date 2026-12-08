/**
 * Find / replace in the source editor (CodeMirror), driven by the app's find bar (./FindBar.tsx) with the
 * same matching as the visual editor (./match.ts). CodeMirror's own search panel is not used, so the two
 * modes look and behave alike.
 */
import { EditorSelection, StateEffect, StateField, type Extension, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { findInText, matchAtOrAfter, stepMatch, type FindQuery, type MatchRange } from './match';
import { publishFindStatus, type FindTarget } from './store';

interface CMFindState {
  query: FindQuery | null;
  matches: MatchRange[];
  current: number;
  decos: DecorationSet;
}

type Meta = { query?: FindQuery | null; at?: number; current?: number };
export const setFind = StateEffect.define<Meta>();

const EMPTY: CMFindState = { query: null, matches: [], current: -1, decos: Decoration.none };
const matchMark = Decoration.mark({ class: 'qw-find-match' });
const currentMark = Decoration.mark({ class: 'qw-find-match qw-find-current' });

function build(query: FindQuery, matches: MatchRange[], current: number): CMFindState {
  const decos = Decoration.set(matches.map((m, i) => (i === current ? currentMark : matchMark).range(m.from, m.to)));
  return { query, matches, current, decos };
}

function apply(v: CMFindState, tr: Transaction): CMFindState {
  let meta: Meta | null = null;
  for (const e of tr.effects) if (e.is(setFind)) meta = { ...(meta ?? {}), ...e.value };
  if (!meta && !(tr.docChanged && v.query)) return v;
  const query = meta && 'query' in meta ? meta.query ?? null : v.query;
  if (!query) return EMPTY;
  const requery = !!meta && 'query' in meta;
  const matches = requery || tr.docChanged ? findInText(tr.state.doc.toString(), query) : v.matches;
  let current: number;
  if (meta?.current !== undefined) current = meta.current < matches.length ? meta.current : -1;
  else if (meta?.at !== undefined) current = matchAtOrAfter(matches, meta.at);
  else if (requery) current = matchAtOrAfter(matches, tr.state.selection.main.from);
  else {
    const old = v.matches[v.current];
    current = matchAtOrAfter(matches, old ? tr.changes.mapPos(old.from, -1) : tr.state.selection.main.from);
  }
  return build(query, matches, current);
}

export const findField = StateField.define<CMFindState>({
  create: () => EMPTY,
  update: apply,
  provide: (f) => EditorView.decorations.from(f, (s) => s.decos),
});

/** The source editor's find extension: the match state and decorations, and the status for the bar. */
export function cmFind(): Extension {
  return [
    findField,
    EditorView.updateListener.of((u) => {
      const s = u.state.field(findField);
      if (s !== u.startState.field(findField) && s.query) publishFindStatus({ count: s.matches.length, index: s.current });
    }),
  ];
}

export function cmFindTarget(view: EditorView): FindTarget {
  const state = () => view.state.field(findField, false) ?? EMPTY;
  const showCurrent = () => {
    const s = state();
    const m = s.matches[s.current];
    if (!m) return;
    view.dispatch({ selection: EditorSelection.single(m.from, m.to), effects: EditorView.scrollIntoView(m.from, { y: 'center' }) });
  };
  const selected = (m: MatchRange | undefined) => {
    const sel = view.state.selection.main;
    return !!m && sel.from === m.from && sel.to === m.to;
  };
  return {
    setQuery(q) {
      view.dispatch({ effects: setFind.of({ query: q }) });
      if (q) showCurrent();
    },
    step(dir) {
      const s = state();
      if (!s.matches.length) return;
      const sel = view.state.selection.main;
      let i: number;
      if (selected(s.matches[s.current])) i = stepMatch(s.matches.length, s.current, dir);
      else if (dir > 0) i = matchAtOrAfter(s.matches, sel.to);
      else {
        i = s.matches.length - 1;
        for (let k = s.matches.length - 1; k >= 0; k--)
          if (s.matches[k].to <= sel.from) {
            i = k;
            break;
          }
      }
      view.dispatch({ effects: setFind.of({ current: i }) });
      showCurrent();
    },
    replace(text) {
      const s = state();
      const m = s.matches[s.current];
      if (!selected(m)) {
        if (m) showCurrent();
        else this.step(1);
        return;
      }
      view.dispatch({ changes: { from: m!.from, to: m!.to, insert: text }, effects: setFind.of({ at: m!.from + text.length }), userEvent: 'input.replace' });
      showCurrent();
    },
    replaceAll(text) {
      const s = state();
      if (!s.matches.length) return 0;
      view.dispatch({
        changes: s.matches.map((m) => ({ from: m.from, to: m.to, insert: text })),
        userEvent: 'input.replace.all',
        annotations: isolateHistory.of('full'),
      });
      return s.matches.length;
    },
    selectedText() {
      const sel = view.state.selection.main;
      const t = view.state.sliceDoc(sel.from, sel.to);
      return t.includes('\n') ? '' : t;
    },
    focus: () => view.focus(),
    selectAll() {
      view.focus();
      view.dispatch({ selection: EditorSelection.single(0, view.state.doc.length) });
    },
  };
}
