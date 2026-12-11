/**
 * Source mode: comments shown as markers. With the "Hide comments" preference on, each CriticMarkup
 * comment run (`{>>…<<}{>>…<<}`) collapses to a small marker like the visual editor's point comment,
 * and an anchor `{==text==}` keeps its text highlighted without the delimiters. The markers are
 * atomic (the caret steps over them); clicking one opens the thread in the Comments pane.
 */
import { Facet, RangeSetBuilder, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';

const RUN = /(?:\{>>[^\n]*?<<\})+/g;
const ANCHOR = /\{==([\s\S]*?)==\}(?=\{>>)/g;
const ID = /^\{>>[^\n]*?#([A-Za-z0-9_-]+):/;

/** What a marker does when clicked (open the thread). Set by the source editor. */
export const commentClick = Facet.define<(id: string) => void, ((id: string) => void) | null>({
  combine: (v) => v[v.length - 1] ?? null,
});

class Marker extends WidgetType {
  constructor(
    readonly id: string,
    readonly n: number,
    readonly preview: string,
  ) {
    super();
  }
  eq(o: Marker) {
    return o.id === this.id && o.n === this.n && o.preview === this.preview;
  }
  toDOM(view: EditorView) {
    const el = document.createElement('span');
    el.className = 'cm-qw-comment-marker';
    el.dataset.cid = this.id;
    el.title = this.preview + (this.n > 1 ? ` (+${this.n - 1} repl${this.n > 2 ? 'ies' : 'y'})` : '') + '\nClick to open the comment';
    el.textContent = this.n > 1 ? String(this.n) : '';
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const open = view.state.facet(commentClick);
      if (open && this.id) open(this.id);
    });
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

function preview(run: string): string {
  const first = /^\{>>([^\n]*?)<<\}/.exec(run)?.[1] ?? '';
  // As core's comment parser reads an entry: `@author to @to (date) #id: body`.
  const m = /^[ \t]*@([^\n]+?)(?:[ \t]+to[ \t]+@[^\n]+?)?(?:[ \t]+\([^()\n]*\))?(?:[ \t]+#[A-Za-z0-9_-]+)?: ?([\s\S]*)$/.exec(first);
  const text = m ? `@${m[1].trim()}: ${m[2]}` : first;
  return text.length > 160 ? text.slice(0, 157) + '…' : text;
}

function build(state: EditorState): DecorationSet {
  const text = state.doc.toString();
  const items: Array<{ from: number; to: number; deco: Decoration }> = [];
  ANCHOR.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = ANCHOR.exec(text)); ) {
    const a = m.index;
    const b = a + m[0].length;
    items.push({ from: a, to: a + 3, deco: Decoration.replace({}) });
    if (m[1]) items.push({ from: a + 3, to: b - 3, deco: Decoration.mark({ class: 'cm-qw-anchor-hidden' }) });
    items.push({ from: b - 3, to: b, deco: Decoration.replace({}) });
  }
  RUN.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = RUN.exec(text)); ) {
    const n = (m[0].match(/\{>>/g) ?? []).length;
    const id = ID.exec(m[0])?.[1] ?? '';
    items.push({ from: m.index, to: m.index + m[0].length, deco: Decoration.replace({ widget: new Marker(id, n, preview(m[0])) }) });
  }
  items.sort((x, y) => x.from - y.from || x.to - y.to);
  const b = new RangeSetBuilder<Decoration>();
  let last = -1;
  for (const it of items) {
    if (it.from < last) continue; // overlapping (malformed markup): keep the first
    b.add(it.from, it.to, it.deco);
    last = it.to;
  }
  return b.finish();
}

const field = StateField.define<DecorationSet>({
  create: build,
  update: (v, tr) => (tr.docChanged ? build(tr.state) : v),
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((view) => view.state.field(f))],
});

const theme = EditorView.baseTheme({
  '.cm-qw-comment-marker': {
    display: 'inline-block',
    minWidth: '9px',
    height: '12px',
    margin: '0 2px',
    padding: '0 2px',
    verticalAlign: 'text-top',
    borderRadius: '2px 2px 2px 0',
    background: '#e8c84a',
    color: '#5a4500',
    font: '600 9px/12px system-ui, sans-serif',
    textAlign: 'center',
    cursor: 'pointer',
  },
  '&light .cm-qw-anchor-hidden': { background: '#fdf0b8', borderBottom: '2px solid #e8c84a' },
  '&dark .cm-qw-anchor-hidden': { background: 'rgba(232,200,74,0.22)', borderBottom: '2px solid #c9a21c' },
});

/** The extension for hidden comments (empty when shown). */
export function hiddenComments(on: boolean): Extension {
  return on ? [field, theme] : [];
}
