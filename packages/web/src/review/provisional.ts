/**
 * Provisional ("optimistic") redlines for the user's own edits.
 *
 * Tracked changes are derived on the server from git versions, so a change typed with "Track my
 * changes" on only shows once the autosave has been written, committed and diffed. Until then this
 * plugin draws what was typed since the last authoritative changes snapshot as a provisional
 * insertion (underlined, in the user's colour) or deletion (struck-through inline widget).
 *
 * Decorations only: the document, saving and undo never see it. It keeps, in current document
 * coordinates, the ranges inserted and the text deleted since the snapshot, mapped through every
 * edit. Deleting provisionally inserted text just shrinks the insertion (it was never in the
 * server's baseline). Everything is dropped when the review plugin applies an authoritative plan
 * (its recompute only succeeds while the editor shows exactly the saved text the response was
 * computed for, so the server's view then contains these edits), when tracking is switched off,
 * or when the editor state is replaced (mode switch, open).
 */
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { reviewKey } from './plugin';

export interface ProvRange {
  from: number;
  to: number;
}
export interface ProvDeletion {
  pos: number;
  text: string;
}
export interface ProvState {
  ins: ProvRange[];
  dels: ProvDeletion[];
}

export const EMPTY_PROV: ProvState = { ins: [], dels: [] };

export const provisionalKey = new PluginKey<ProvState>('qwProvisional');

export const isEmptyProv = (s: ProvState) => s.ins.length === 0 && s.dels.length === 0;

function mergeRanges(rs: ProvRange[]): ProvRange[] {
  const sorted = rs.filter((r) => r.to > r.from).sort((a, b) => a.from - b.from || a.to - b.to);
  const out: ProvRange[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.from <= last.to) last.to = Math.max(last.to, r.to);
    else out.push({ ...r });
  }
  return out;
}

/** The text in [from, to) that is not inside a provisional insertion (those parts were never in the saved file). */
function originalText(doc: PMNode, from: number, to: number, ins: ProvRange[]): string {
  let out = '';
  let at = from;
  const take = (a: number, b: number) => {
    if (b > a) out += doc.textBetween(a, b, ' ', ' ');
  };
  for (const r of ins) {
    if (r.to <= at) continue;
    if (r.from >= to) break;
    take(at, Math.min(r.from, to));
    at = Math.max(at, r.to);
  }
  take(at, to);
  return out;
}

/** Fold one transaction into the state. `enabled` is false while tracking is off (nothing is recorded). */
export function advanceProv(prev: ProvState, tr: Transaction): ProvState {
  if (!tr.docChanged) return prev;
  const record = !tr.getMeta('qwSync');
  let ins = prev.ins;
  let dels = prev.dels;
  tr.steps.forEach((step, i) => {
    const map = step.getMap();
    const before = tr.docs[i];
    const after = i + 1 < tr.docs.length ? tr.docs[i + 1] : tr.doc;
    const edit = record && step instanceof ReplaceStep ? { from: (step as any).from as number, to: (step as any).to as number } : null;
    // Deleted text outside provisional insertions, taken before the ranges are mapped.
    const gone = edit && edit.to > edit.from ? originalText(before, edit.from, edit.to, ins) : '';
    ins = ins
      .map((r) => ({ from: map.map(r.from, 1), to: map.map(r.to, -1) }))
      .filter((r) => r.to > r.from);
    dels = dels.map((d) => ({ pos: map.map(d.pos, -1), text: d.text }));
    if (!edit) return;
    // The inserted range, in the document after this step.
    let nFrom = -1;
    let nTo = -1;
    map.forEach((_a, _b, c, d) => {
      nFrom = c;
      nTo = d;
    });
    if (gone) dels.push({ pos: nFrom, text: gone });
    if (nTo > nFrom) {
      const typed = after.textBetween(nFrom, nTo, ' ', ' ');
      if (typed.length > 0) {
        // Typing back what was just deleted there (e.g. undo): cancel the deletion instead of marking both.
        const k = dels.findIndex((d) => d.pos === nFrom && d.text === typed);
        if (k >= 0) dels = dels.filter((_d, j) => j !== k);
        else ins = [...ins, { from: nFrom, to: nTo }];
      }
    }
    ins = mergeRanges(ins);
  });
  return { ins, dels };
}

function deletionDom(text: string, cls: string): HTMLElement {
  const el = document.createElement('span');
  el.className = `qw-del qw-prov ${cls}`;
  el.contentEditable = 'false';
  el.textContent = text;
  el.title = 'Deleted by you (not yet saved)';
  return el;
}

export function provisionalDecorations(doc: PMNode, st: ProvState, cls: string): DecorationSet {
  if (isEmptyProv(st)) return DecorationSet.empty;
  const out: Decoration[] = [];
  for (const r of st.ins) {
    if (r.to > doc.content.size) continue;
    out.push(Decoration.inline(r.from, r.to, { class: `qw-ins qw-prov ${cls}` }, { prov: true }));
  }
  for (const d of st.dels) {
    if (d.pos > doc.content.size) continue;
    out.push(Decoration.widget(d.pos, () => deletionDom(d.text, cls), { side: -1, key: `prov-del-${d.pos}-${d.text}`, ignoreSelection: true, marks: [] }));
  }
  return DecorationSet.create(doc, out);
}

/** True when this transaction made the review plugin apply a freshly planned (server-derived) snapshot. */
export function reviewRecomputed(tr: Transaction, old: EditorState, next: EditorState): boolean {
  if (!tr.getMeta(reviewKey)?.recompute) return false;
  const a = reviewKey.getState(old);
  const b = reviewKey.getState(next);
  return !!b && a !== b;
}

export interface ProvisionalOptions {
  /** Tracking of the user's own edits is on and the redline (markup) view is showing. */
  active: () => boolean;
  /** Colour classes of the user (`qw-by-human`). */
  cls: () => string;
  /** True when this transaction applied an authoritative snapshot: every provisional mark is then dropped. */
  authoritative?: (tr: Transaction, old: EditorState, next: EditorState) => boolean;
  /** Called with a callback that clears the marks (tracking toggled, view changed); returns an unsubscribe. */
  onReset?: (reset: () => void) => () => void;
}

export function provisionalPlugin(opts: ProvisionalOptions): Plugin<ProvState> {
  const authoritative = opts.authoritative ?? reviewRecomputed;
  let cached: { doc: PMNode; st: ProvState; cls: string; deco: DecorationSet } | null = null;
  return new Plugin<ProvState>({
    key: provisionalKey,
    state: {
      init: () => EMPTY_PROV,
      apply(tr, prev, old, next) {
        if (tr.getMeta(provisionalKey)?.reset || authoritative(tr, old, next)) return EMPTY_PROV;
        if (!opts.active()) return isEmptyProv(prev) ? prev : EMPTY_PROV;
        return advanceProv(prev, tr);
      },
    },
    view: (view) => {
      const off = opts.onReset?.(() => {
        if (!isEmptyProv(provisionalKey.getState(view.state) ?? EMPTY_PROV)) view.dispatch(view.state.tr.setMeta(provisionalKey, { reset: true }).setMeta('addToHistory', false));
      });
      return { destroy: () => off?.() };
    },
    props: {
      decorations(state) {
        const st = provisionalKey.getState(state);
        if (!st || isEmptyProv(st) || !opts.active()) return undefined;
        const cls = opts.cls();
        if (cached && cached.doc === state.doc && cached.st === st && cached.cls === cls) return cached.deco;
        const deco = provisionalDecorations(state.doc, st, cls);
        cached = { doc: state.doc, st, cls, deco };
        return deco;
      },
    },
  });
}
