/**
 * Light decoration for Quarto / Pandoc constructs the Markdown grammar does
 * not know: citations, cross-references, fenced-div lines, shortcodes,
 * CriticMarkup comments and math. Regex based, applied to the visible ranges
 * only, and skipped inside code.
 */
import { RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { isCorrect, spellState } from '../spell/checker';
import { SQUIGGLE, words } from '../spell/words';
import { findMathRanges, type Range } from './mathRanges';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';

interface Rule {
  re: RegExp;
  cls: string;
}

const XREF = 'fig|tbl|eq|sec|lst|thm|lem|cor|prp|cnj|def|exm|exr';

export const RULES: Rule[] = [
  { re: /^[ \t]*:{3,}.*$/gm, cls: 'cm-qw-div' },
  { re: /\{\{<[\s\S]*?>\}\}/g, cls: 'cm-qw-shortcode' },
  { re: /\{==[\s\S]*?==\}/g, cls: 'cm-qw-anchor' },
  { re: /\{>>[\s\S]*?<<\}/g, cls: 'cm-qw-comment' },
  { re: /(?<![\\$\w])\$(?=[^\s$])(?:[^$\n]*[^\s$\\])?\$(?![\w$])/g, cls: 'cm-qw-math' },
  { re: new RegExp(`(?<![\\w@])-?@(?:${XREF})-[\\w.:-]*[\\w]`, 'g'), cls: 'cm-qw-xref' },
  { re: /(?<![\w@.])-?@[A-Za-z_][\w:.#$%&\-+?<>~/]*[\w/]/g, cls: 'cm-qw-cite' },
];

const SKIP_NODE = /Code|Frontmatter|FrontMatter|Comment|HTMLTag|URL/;

function inCode(view: EditorView, pos: number): boolean {
  const tree = syntaxTree(view.state);
  for (let n: { name: string; parent: unknown } | null = tree.resolveInner(pos, 1); n; n = n.parent as typeof n) {
    if (SKIP_NODE.test(n.name)) return true;
  }
  return false;
}

/** Display-math ranges of the whole document (so off-screen `$$` still pair correctly). */
const mathField = StateField.define<Range[]>({
  create: (state) => findMathRanges(state.doc.toString()),
  update: (value, tr) => (tr.docChanged ? findMathRanges(tr.state.doc.toString()) : value),
});

function build(view: EditorView): DecorationSet {
  const items: Array<{ from: number; to: number; cls: string }> = [];
  const math = view.state.field(mathField);
  for (const { from, to } of view.visibleRanges) {
    const start = view.state.doc.lineAt(from).from;
    const end = view.state.doc.lineAt(to).to;
    let text = view.state.sliceDoc(start, end);
    // Display math is decorated whole; the other rules see it blanked out.
    for (const r of math) {
      const a = Math.max(r.from, start);
      const b = Math.min(r.to, end);
      if (a >= b) continue;
      items.push({ from: a, to: b, cls: 'cm-qw-math' });
      text = text.slice(0, a - start) + text.slice(a - start, b - start).replace(/[^\n]/g, ' ') + text.slice(b - start);
    }
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = rule.re.exec(text))) {
        if (!m[0]) {
          rule.re.lastIndex++;
          continue;
        }
        const a = start + m.index;
        const b = a + m[0].length;
        if (inCode(view, a)) continue;
        items.push({ from: a, to: b, cls: rule.cls });
      }
    }
  }
  items.sort((x, y) => x.from - y.from || x.to - y.to);
  const b = new RangeSetBuilder<Decoration>();
  for (const it of items) b.add(it.from, it.to, PROSE.has(it.cls) ? proseMark(it.cls) : markFor(it.cls));
  return b.finish();
}

/** Marks for markup the spell checker should skip (citations, cross-references, math, shortcodes, div fences). */
const marks = new Map<string, Decoration>();
function markFor(cls: string): Decoration {
  let m = marks.get(cls);
  if (!m) marks.set(cls, (m = Decoration.mark({ class: cls, attributes: { spellcheck: 'false' } })));
  return m;
}
/** Comment text and commented (anchored) text are prose: spell-checked. */
const PROSE = new Set(['cm-qw-comment', 'cm-qw-anchor']);
const proseMarks = new Map<string, Decoration>();
function proseMark(cls: string): Decoration {
  let m = proseMarks.get(cls);
  if (!m) proseMarks.set(cls, (m = Decoration.mark({ class: cls })));
  return m;
}

/** Syntax the spell checker skips: code, front matter, URLs, HTML, link targets, Pandoc attributes. */
const NO_SPELL_NODE = /^(FencedCode|CodeBlock|InlineCode|CodeText|Frontmatter|FrontMatter|YAMLFrontMatter|URL|HTMLTag|HTMLBlock|Comment|CommentBlock|LinkLabel|Autolink)$/;
const NO_SPELL_RE = [/\{[#.][^}\n]*\}/g, /\{[A-Za-z_-]+=[^}\n]*\}/g, /<!--[\s\S]*?-->/g, /^---$/gm, /\[\^[^\]\s]*\]/g];

/** Ranges in [start, end) that are not prose: the syntax above, plus citations, cross-references, math, shortcodes and div fences. */
function skipRanges(view: EditorView, start: number, end: number): Array<[number, number]> {
  const items: Array<[number, number]> = [];
  syntaxTree(view.state).iterate({
    from: start,
    to: end,
    enter: (n) => {
      if (NO_SPELL_NODE.test(n.name)) {
        items.push([n.from, n.to]);
        return false;
      }
    },
  });
  const text = view.state.sliceDoc(start, end);
  for (const re of NO_SPELL_RE) {
    re.lastIndex = 0;
    for (let m: RegExpExecArray | null; (m = re.exec(text)); ) if (m[0]) items.push([start + m.index, start + m.index + m[0].length]);
  }
  for (const rule of RULES) {
    if (PROSE.has(rule.cls)) continue;
    rule.re.lastIndex = 0;
    for (let m: RegExpExecArray | null; (m = rule.re.exec(text)); ) {
      if (!m[0]) rule.re.lastIndex++;
      else items.push([start + m.index, start + m.index + m[0].length]);
    }
  }
  for (const r of view.state.field(mathField)) if (r.to > start && r.from < end) items.push([r.from, r.to]);
  // The YAML front matter block at the very top (whatever the grammar calls it).
  const fm = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(view.state.sliceDoc(0, Math.min(view.state.doc.length, 20000)));
  if (fm && start < fm[0].length) items.push([0, fm[0].length]);
  return items;
}

const misspelt = Decoration.mark({ class: 'cm-qw-misspelt' });
const spellRefresh = StateEffect.define<null>();

/** Underlines for misspelt words on screen, except the word being typed at `typing`. */
function buildSpell(view: EditorView, typing: number | null): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;
  let last = 0;
  for (const { from, to } of view.visibleRanges) {
    const start = Math.max(doc.lineAt(from).from, last);
    const end = doc.lineAt(to).to;
    if (start >= end) continue;
    last = end;
    let text = view.state.sliceDoc(start, end);
    for (const [f, t] of skipRanges(view, start, end)) {
      const a = Math.max(f, start) - start;
      const z = Math.min(t, end) - start;
      if (a < z) text = text.slice(0, a) + ' '.repeat(z - a) + text.slice(z);
    }
    for (const w of words(text)) {
      const f = start + w.from;
      const t = start + w.to;
      if (typing !== null && f < typing && typing <= t) continue;
      if (!isCorrect(w.word)) b.add(f, t, misspelt);
    }
  }
  return b.finish();
}

const spellPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    typing: number | null = null;
    off: () => void;
    constructor(view: EditorView) {
      this.decorations = buildSpell(view, null);
      this.off = spellState.subscribe(() => queueMicrotask(() => view.dispatch({ effects: spellRefresh.of(null) })));
    }
    update(u: ViewUpdate) {
      const sel = u.state.selection.main;
      // The word under a caret that is typing stays clean until the caret leaves it.
      const typing =
        u.docChanged && sel.empty && u.transactions.some((tr) => tr.isUserEvent('input.type') || tr.isUserEvent('delete'))
          ? sel.head
          : u.docChanged || u.selectionSet
            ? null
            : this.typing;
      const refresh = u.transactions.some((tr) => tr.effects.some((e) => e.is(spellRefresh)));
      if (refresh || typing !== this.typing || u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.typing = typing;
        this.decorations = buildSpell(u.view, typing);
      }
    }
    destroy() {
      this.off();
    }
  },
  { decorations: (v) => v.decorations },
);

/** The underlined misspelling at `pos`, if any. */
export function misspeltAt(view: EditorView, pos: number): { from: number; to: number; word: string } | null {
  let hit: { from: number; to: number; word: string } | null = null;
  view.plugin(spellPlugin)?.decorations.between(pos, pos, (from, to) => {
    hit = { from, to, word: view.state.sliceDoc(from, to).replace(/’/g, "'") };
    return false;
  });
  return hit;
}

/**
 * Spell checking in the source editor: QWrite's own checker on prose (Chromium's is switched off:
 * it only checks the paragraph being typed in, so pasted, loaded or edited-in-place words go unchecked).
 */
export function sourceSpellcheck(on: boolean) {
  return on ? [EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }), spellPlugin, spellTheme] : [EditorView.contentAttributes.of({ spellcheck: 'false' })];
}

const spellTheme = EditorView.baseTheme({
  '.cm-qw-misspelt': {
    backgroundImage: SQUIGGLE,
    backgroundRepeat: 'repeat-x',
    backgroundPosition: 'left bottom',
    backgroundSize: '6px 3px',
    paddingBottom: '1px',
  },
});

const quartoPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = build(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

export const quartoDecorations = [mathField, quartoPlugin];

/** Colours for the decorations; they read well on light and dark schemes. */
export const quartoTheme = EditorView.baseTheme({
  '&light .cm-qw-cite': { color: '#0b6e4f' },
  '&dark .cm-qw-cite': { color: '#7ee0b5' },
  '&light .cm-qw-xref': { color: '#8a4b08' },
  '&dark .cm-qw-xref': { color: '#f0b46c' },
  '&light .cm-qw-div': { color: '#7a3e9d', fontWeight: '600' },
  '&dark .cm-qw-div': { color: '#d6a2f0', fontWeight: '600' },
  '&light .cm-qw-shortcode': { color: '#a31515', background: 'rgba(163,21,21,0.07)', borderRadius: '3px' },
  '&dark .cm-qw-shortcode': { color: '#ff8f8f', background: 'rgba(255,143,143,0.12)', borderRadius: '3px' },
  '&light .cm-qw-anchor': { background: 'rgba(255,214,0,0.28)' },
  '&dark .cm-qw-anchor': { background: 'rgba(255,214,0,0.2)' },
  '&light .cm-qw-comment': { color: '#6a737d', fontStyle: 'italic', background: 'rgba(100,120,140,0.1)' },
  '&dark .cm-qw-comment': { color: '#9aa5b1', fontStyle: 'italic', background: 'rgba(150,170,190,0.12)' },
  '&light .cm-qw-math': { color: '#005cc5' },
  '&dark .cm-qw-math': { color: '#79c0ff' },
});
