/**
 * Source mode: a read-only marker after the YAML front matter saying what the visual title is.
 * A block widget (not part of the document text): "Title: <title> — from YAML `title:`". Clicking
 * it puts the cursor on the `title:` line. No title in the front matter, no widget.
 */
import { EditorState, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';

export interface FrontTitle {
  title: string;
  /** Start of the `title:` line. */
  lineFrom: number;
  /** Where the widget goes: the start of the first line after the front matter. */
  at: number;
}

function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && t[0] === '"' && t.endsWith('"')) return t.slice(1, -1).replace(/\\(["\\])/g, '$1');
  if (t.length >= 2 && t[0] === "'" && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  return t.replace(/\s+#.*$/, '');
}

/** The top-level `title:` of the leading YAML block of `text`, or null (no front matter, no title, empty title). */
export function frontTitle(text: string): FrontTitle | null {
  if (!/^---[ \t]*\r?\n/.test(text)) return null;
  const lines: Array<{ from: number; text: string }> = [];
  let pos = 0;
  let close = -1;
  for (const raw of text.split('\n')) {
    lines.push({ from: pos, text: raw.replace(/\r$/, '') });
    pos += raw.length + 1;
  }
  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)[ \t]*$/.test(lines[i].text)) {
      close = i;
      break;
    }
  }
  if (close < 0) return null;
  for (let i = 1; i < close; i++) {
    const m = /^title[ \t]*:[ \t]*(.*)$/.exec(lines[i].text);
    if (!m) continue;
    let value = m[1];
    if (/^[>|][-+0-9]*\s*$/.test(value.trim()) || value.trim() === '') {
      // A block scalar (or a value on the next lines): the indented lines that follow.
      const parts: string[] = [];
      for (let j = i + 1; j < close && /^[ \t]+\S/.test(lines[j].text); j++) parts.push(lines[j].text.trim());
      value = parts.join(' ');
    } else value = unquote(value);
    const title = value.replace(/\s+/g, ' ').trim();
    if (!title) return null;
    const next = lines[close + 1];
    return { title, lineFrom: lines[i].from, at: next ? next.from : text.length };
  }
  return null;
}

class TitleMarker extends WidgetType {
  constructor(
    readonly title: string,
    readonly lineFrom: number,
  ) {
    super();
  }
  eq(o: TitleMarker): boolean {
    return o.title === this.title && o.lineFrom === this.lineFrom;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div');
    el.className = 'cm-qw-title-marker';
    el.setAttribute('contenteditable', 'false');
    el.title = 'The page title comes from the front matter title: field. Click to edit it there.';
    const label = document.createElement('span');
    label.className = 'cm-qw-title-label';
    label.textContent = 'Title: ';
    const value = document.createElement('span');
    value.className = 'cm-qw-title-value';
    value.textContent = this.title;
    const note = document.createElement('span');
    note.className = 'cm-qw-title-note';
    note.textContent = '  — from YAML `title:`';
    el.append(label, value, note);
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const from = Math.min(this.lineFrom, view.state.doc.length);
      const line = view.state.doc.lineAt(from);
      view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
      view.focus();
    });
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

function build(state: EditorState): DecorationSet {
  const t = frontTitle(state.doc.toString());
  if (!t) return Decoration.none;
  const w = Decoration.widget({ widget: new TitleMarker(t.title, t.lineFrom), block: true, side: -1 });
  return Decoration.set([w.range(t.at)]);
}

const theme = EditorView.baseTheme({
  '.cm-qw-title-marker': {
    padding: '2px 6px',
    margin: '2px 0',
    opacity: '0.6',
    fontStyle: 'italic',
    cursor: 'pointer',
    userSelect: 'none',
    borderLeft: '3px solid rgba(128,128,128,0.5)',
  },
  '.cm-qw-title-marker:hover': { opacity: '0.9' },
  '.cm-qw-title-value': { fontWeight: '600' },
});

export const titleMarker: Extension = [
  StateField.define<DecorationSet>({
    create: build,
    update: (deco, tr) => (tr.docChanged ? build(tr.state) : deco),
    provide: (f) => EditorView.decorations.from(f),
  }),
  theme,
];
