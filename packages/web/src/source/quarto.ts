/**
 * Light decoration for Quarto / Pandoc constructs the Markdown grammar does
 * not know: citations, cross-references, fenced-div lines, shortcodes,
 * CriticMarkup comments and math. Regex based, applied to the visible ranges
 * only, and skipped inside code.
 */
import { RangeSetBuilder, StateField } from '@codemirror/state';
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
  for (const it of items) b.add(it.from, it.to, Decoration.mark({ class: it.cls }));
  return b.finish();
}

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
