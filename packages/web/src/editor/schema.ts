/**
 * The qwrite ProseMirror schema, as Tiptap extensions. This file has no React
 * and no DOM dependencies at import time, so tests can build the schema with
 * `getSchema(schemaExtensions)` in Node. Node views are attached separately
 * (see ./extensions.ts) by extending these definitions.
 *
 * Every node/mark here maps to Pandoc AST constructs; see src/pandoc/.
 */
import { Extension, Mark, Node, InputRule, textblockTypeInputRule, markInputRule } from '@tiptap/core';
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import Document from '@tiptap/extension-document';
import Text from '@tiptap/extension-text';
import Paragraph from '@tiptap/extension-paragraph';
import Heading from '@tiptap/extension-heading';
import Blockquote from '@tiptap/extension-blockquote';
import HorizontalRule from '@tiptap/extension-horizontal-rule';
import HardBreak from '@tiptap/extension-hard-break';
import Bold from '@tiptap/extension-bold';
import Italic from '@tiptap/extension-italic';
import Strike from '@tiptap/extension-strike';
import Underline from '@tiptap/extension-underline';
import Code from '@tiptap/extension-code';
import { BulletList, OrderedList, ListItem } from '@tiptap/extension-list';
import type { PandocAttr } from '@qwrite/core/types';
import { COMMENT_SPAN_ATTR, COMMENT_SPAN_CLASS } from '@qwrite/core/types';
import { tableSchemaExtensions } from '../table/schema';
import { exitTableNoteOnEnter } from './paraStyle';
import { citeNodeData, parseBracketCitation } from './citeModel';

export const EMPTY_ATTR: PandocAttr = ['', [], []];

/** Node types that may appear at the top level and carry an `origin` attr. */
export const TOP_LEVEL_TYPES = [
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'blockquote',
  'codeBlock',
  'horizontalRule',
  'callout',
  'div',
  'figure',
  'equation',
  'lineBlock',
  'definitionList',
  'tableBlock',
  'qwTable',
  'rawBlock',
  'opaqueBlock',
  'lockedBlock',
  'refsBlock',
  'tocBlock',
  'pageBreak',
];

/** A Tiptap attribute spec that round-trips any JSON value via data-<name>. */
export function jsonAttr(name: string, def: unknown, keepOnSplit = false) {
  return {
    default: def,
    keepOnSplit,
    parseHTML: (el: HTMLElement) => {
      const v = el.getAttribute(`data-${name.toLowerCase()}`);
      if (v == null) return def;
      try {
        return JSON.parse(v);
      } catch {
        return def;
      }
    },
    renderHTML: (attrs: Record<string, unknown>) => ({
      [`data-${name.toLowerCase()}`]: JSON.stringify(attrs[name] ?? def),
    }),
  };
}

function attrHtml(pattr: PandocAttr | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!pattr) return out;
  if (pattr[0]) out.id = pattr[0];
  if (pattr[1]?.length) out.class = pattr[1].join(' ');
  return out;
}

/**
 * Bookkeeping attribute: the id of the source block a top-level node was
 * loaded from. Not rendered to HTML, so pasted content arrives without an
 * origin (= new content). Not kept on split, so the new half of a split
 * paragraph is new content and the old half is an edit of its origin.
 */
export const OriginAttribute = Extension.create({
  name: 'qwOrigin',
  addGlobalAttributes() {
    return [
      {
        types: TOP_LEVEL_TYPES,
        attributes: {
          origin: { default: null, rendered: false, keepOnSplit: false },
        },
      },
    ];
  },
});

/** Typing \$ gives a literal dollar sign (saved as \$), never the start of maths. */
export const DollarEscape = Extension.create({
  name: 'qwDollarEscape',
  addInputRules() {
    return [
      new InputRule({
        find: /\\\$$/,
        handler: ({ state, range }) => {
          state.tr.insertText('$', range.from, range.to);
        },
      }),
    ];
  },
});

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

export const QParagraph = Paragraph.extend({
  addAttributes() {
    return {
      /** true = Pandoc Plain, false = Para, null = decide from context. */
      plain: { default: null, keepOnSplit: true, rendered: false },
    };
  },
});

export const QHeading = Heading.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      pattr: jsonAttr('pattr', EMPTY_ATTR),
      /** The id is Pandoc's auto identifier: recompute it from the text on save. */
      autoId: { default: true, keepOnSplit: false, rendered: false },
    };
  },
}).configure({ levels: [1, 2, 3, 4, 5, 6] });

export const QOrderedList = OrderedList.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      style: { default: 'DefaultStyle', rendered: false },
      delim: { default: 'DefaultDelim', rendered: false },
    };
  },
});

export const QCodeBlock = Node.create({
  name: 'codeBlock',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  addAttributes() {
    return { pattr: jsonAttr('pattr', EMPTY_ATTR) };
  },
  parseHTML() {
    return [{ tag: 'pre', preserveWhitespace: 'full' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['pre', { ...HTMLAttributes, spellcheck: 'false' }, ['code', 0]];
  },
  addKeyboardShortcuts() {
    return {
      'Mod-Alt-c': () => this.editor.commands.toggleNode(this.name, 'paragraph'),
      'Mod-Enter': () => this.editor.commands.exitCode(),
      Tab: () => (this.editor.isActive(this.name) ? this.editor.commands.insertContent('  ') : false),
      // As in source: Enter on a "```lang" paragraph opens a code block, and on a closing "```" line ends it.
      Enter: () => {
        const { $from, empty } = this.editor.state.selection;
        const p = $from.parent;
        if (!empty || $from.parentOffset !== p.content.size) return false;
        if (p.type.name === 'paragraph') {
          const m = /^```([\w-]*)$/.exec(p.textContent);
          if (!m) return false;
          return this.editor
            .chain()
            .deleteRange({ from: $from.start(), to: $from.end() })
            .setNode(this.name, { pattr: ['', m[1] ? [m[1]] : [], []] })
            .run();
        }
        if (p.type !== this.type) return false;
        const text = p.textContent;
        const lineStart = text.lastIndexOf('\n') + 1;
        if (text.slice(lineStart).trim() !== '```') return false;
        return this.editor
          .chain()
          .deleteRange({ from: $from.start() + Math.max(0, lineStart - 1), to: $from.end() })
          .exitCode()
          .run();
      },
    };
  },
  addInputRules() {
    return [
      textblockTypeInputRule({
        find: /^```([\w-]*)[\s\n]$/,
        type: this.type,
        getAttributes: (m) => ({ pattr: ['', m[1] ? [m[1]] : [], []] }),
      }),
    ];
  },
});

function containerNode(name: string, qw: string) {
  return Node.create({
    name,
    group: 'block',
    content: 'block+',
    defining: true,
    addAttributes() {
      return { pattr: jsonAttr('pattr', EMPTY_ATTR) };
    },
    parseHTML() {
      return [{ tag: `div[data-qw="${qw}"]` }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['div', { ...HTMLAttributes, 'data-qw': qw }, 0];
    },
  });
}

/** Quarto callout: a Div with class callout-<type>. */
export const Callout = containerNode('callout', 'callout');
/** Any other fenced Div, attributes preserved. */
export const GenericDiv = containerNode('div', 'div').extend({
  priority: 150,
  addKeyboardShortcuts() {
    return {
      // Enter in an empty last paragraph of a `.table-note` div leaves the note.
      Enter: () => {
        const tr = exitTableNoteOnEnter(this.editor.state);
        if (!tr) return false;
        this.editor.view.dispatch(tr);
        return true;
      },
    };
  },
});

/** Figure: one image with an editable caption (the node's inline content). */
export const Figure = Node.create({
  name: 'figure',
  group: 'block',
  content: 'inline*',
  defining: true,
  isolating: true,
  addAttributes() {
    return {
      pattr: jsonAttr('pattr', EMPTY_ATTR),
      src: { default: '', parseHTML: (el) => el.querySelector('img')?.getAttribute('data-src') ?? '', renderHTML: () => ({}) },
      title: jsonAttr('title', ''),
      imgAttr: jsonAttr('imgAttr', EMPTY_ATTR),
      /** Image alt inlines; null = same as the caption. */
      alt: jsonAttr('alt', null),
      /** Short caption (Pandoc Caption's first field). */
      short: jsonAttr('short', null),
    };
  },
  addKeyboardShortcuts() {
    // Captions are one paragraph: Enter (or Down at the caption's end) leaves the figure, into the
    // paragraph after it (created when the figure is the last block or is followed by a non-textblock).
    const leave = (create: boolean) => () => {
      const { state, view } = this.editor;
      const { $from, empty } = state.selection;
      if (!empty || $from.parent.type.name !== this.name) return false;
      if (create === false && $from.parentOffset < $from.parent.content.size) return false;
      const after = $from.after();
      const next = state.doc.resolve(after).nodeAfter;
      let tr = state.tr;
      if (next?.isTextblock) {
        tr = tr.setSelection(TextSelection.create(tr.doc, after + 1));
      } else {
        const para = state.schema.nodes.paragraph;
        if (!para) return false;
        tr = tr.insert(after, para.create());
        tr = tr.setSelection(TextSelection.create(tr.doc, after + 1));
      }
      view.dispatch(tr.scrollIntoView());
      return true;
    };
    return { Enter: leave(true), ArrowDown: leave(false) };
  },
  parseHTML() {
    return [{ tag: 'figure[data-qw="figure"]', contentElement: 'figcaption' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'figure',
      { ...HTMLAttributes, 'data-qw': 'figure' },
      ['img', { 'data-src': node.attrs.src, src: fileUrl(node.attrs.src) }],
      ['figcaption', 0],
    ];
  },
});

function atomBlock(name: string, attrs: Record<string, unknown>, text: (a: Record<string, any>) => string) {
  return Node.create({
    name,
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,
    addAttributes() {
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(attrs)) out[k] = jsonAttr(k, def);
      return out as any;
    },
    parseHTML() {
      return [{ tag: `div[data-qw="${name}"]` }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return ['div', { ...HTMLAttributes, 'data-qw': name }, text(node.attrs)];
    },
  });
}

/** Display equation: a Para holding only DisplayMath (+ optional {#eq-label}). */
const EquationBase = atomBlock('equation', { tex: '', label: null, sep: 'Space' }, (a) => `$$${a.tex}$$`);

/**
 * Replace the paragraph around `pos` with a display equation (empty or filled) and flag the
 * transaction so the editor opens it (`qwNewEquation` meta; `restore`: if the new equation is
 * cancelled empty, an empty paragraph is put back).
 */
export function equationFromParagraph(state: EditorState, tr: Transaction, pos: number, tex: string): boolean {
  const $p = state.doc.resolve(pos);
  const para = $p.parent;
  if (para.type.name !== 'paragraph' || $p.depth < 1) return false;
  const type = state.schema.nodes.equation;
  const parent = $p.node(-1);
  const idx = $p.index(-1);
  if (!parent.canReplaceWith(idx, idx + 1, type)) return false;
  const start = $p.before();
  const node = type.create({ tex, label: null, sep: 'Space', origin: para.attrs.origin ?? null });
  tr.replaceWith(start, $p.after(), node);
  tr.setMeta('qwNewEquation', { pos: start, restore: true });
  return true;
}

export const Equation = EquationBase.extend({
  priority: 200,
  addInputRules() {
    return [
      // $$ at the start of an empty paragraph, then a space
      new InputRule({
        find: /^\$\$ $/,
        handler: ({ state, range }) => {
          const $f = state.doc.resolve(range.from);
          // the paragraph holds nothing but what is being typed (one key at a time, or pasted in one go)
          if ($f.parent.textContent !== state.doc.textBetween(range.from, range.to)) return null;
          if (!equationFromParagraph(state, state.tr, range.from, '')) return null;
        },
      }),
      // $$ ... $$ alone in a paragraph
      new InputRule({
        find: /^\$\$([^$]+)\$\$$/,
        handler: ({ state, range, match }) => {
          const $f = state.doc.resolve(range.from);
          if ($f.parent.textContent !== state.doc.textBetween(range.from, range.to)) return null;
          const tex = match[1].trim();
          if (!tex) return null;
          if (!equationFromParagraph(state, state.tr, range.from, tex)) return null;
        },
      }),
    ];
  },
  addKeyboardShortcuts() {
    return {
      // $$ then Enter in an otherwise empty paragraph
      Enter: ({ editor }) => {
        const { state } = editor;
        const sel = state.selection;
        if (!sel.empty || sel.$from.parent.type.name !== 'paragraph' || sel.$from.parent.textContent !== '$$') return false;
        const tr = state.tr;
        if (!equationFromParagraph(state, tr, sel.from, '')) return false;
        editor.view.dispatch(tr);
        return true;
      },
    };
  },
});
/** Pandoc Table, read-only in this phase: stored and emitted verbatim. */
export const TableBlock = atomBlock('tableBlock', { json: null }, () => '[table]');
export const RawBlock = atomBlock('rawBlock', { format: '', text: '' }, (a) => a.text);
/** Any Pandoc block the editor does not model: stored and emitted verbatim. */
export const OpaqueBlock = atomBlock('opaqueBlock', { json: null }, (a) => `[${a.json?.t ?? 'block'}]`);
/** A source block Pandoc could not isolate (ast null): shown as source, always kept. */
export const LockedBlock = atomBlock('lockedBlock', { source: '' }, (a) => a.source);
/**
 * An empty `::: {#refs}` Div: where Pandoc/Quarto place the bibliography. `json` is the Div
 * itself (attributes kept verbatim); the node view draws the live reference list there.
 */
export const RefsBlock = atomBlock('refsBlock', { json: null }, () => '[references]');
/**
 * An empty `::: {.toc-here}` Div: where the table of contents is placed. Modeled as an atom
 * block (like RefsBlock) so the caret can never get trapped in a hidden paragraph inside it.
 */
export const TocBlock = atomBlock('tocBlock', { pattr: ['', ['toc-here'], []] }, () => '[table of contents]');
/**
 * A standalone `{{< pagebreak >}}` paragraph: modeled as a block atom (like Equation) so the
 * caret can never land inside the break paragraph or corrupt it into raw shortcode text.
 */
export const PageBreak = atomBlock('pageBreak', { orig: null }, () => '{{< pagebreak >}}');

/**
 * Pandoc LineBlock (`| line`): one textblock whose lines are separated by hard breaks, so
 * every line holds full inline content. Leading spaces of a line are Pandoc's no-break
 * spaces; typed leading spaces are converted when saving.
 */
export const LineBlock = Node.create({
  name: 'lineBlock',
  group: 'block',
  content: 'inline*',
  marks: '_',
  defining: true,
  priority: 150,
  parseHTML() {
    return [{ tag: 'div[data-qw="lineblock"]', preserveWhitespace: 'full' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', { ...HTMLAttributes, 'data-qw': 'lineblock', class: 'qw-lineblock' }, 0];
  },
  addKeyboardShortcuts() {
    const line = () => {
      const { editor } = this;
      if (!editor.isActive('lineBlock')) return false;
      return editor.commands.setHardBreak();
    };
    return {
      Enter: line,
      'Shift-Enter': line,
      // Leave the block: a new paragraph after it.
      'Mod-Enter': () => {
        const { editor } = this;
        const { $from } = editor.state.selection;
        if ($from.parent.type.name !== 'lineBlock') return false;
        const after = $from.after();
        return editor.chain().insertContentAt(after, { type: 'paragraph' }).setTextSelection(after + 1).run();
      },
      // Indent the current line with no-break spaces.
      Tab: () => {
        const { editor } = this;
        if (!editor.isActive('lineBlock')) return false;
        const { $from } = editor.state.selection;
        const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\n');
        const lineStart = before.lastIndexOf('\n') + 1;
        return editor.commands.insertContentAt($from.start() + lineStart, '\u00a0\u00a0\u00a0\u00a0');
      },
    };
  },
});

/** Pandoc DefinitionList: items of a term and one or more definitions (each holding blocks). */
export const DefinitionList = Node.create({
  name: 'definitionList',
  group: 'block',
  content: 'definitionItem+',
  defining: true,
  parseHTML() {
    return [{ tag: 'dl' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['dl', { ...HTMLAttributes, class: 'qw-deflist' }, 0];
  },
});
export const DefinitionItem = Node.create({
  name: 'definitionItem',
  content: 'definitionTerm definitionDescription+',
  defining: true,
  parseHTML() {
    return [{ tag: 'div[data-qw="defitem"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', { ...HTMLAttributes, 'data-qw': 'defitem', class: 'qw-defitem' }, 0];
  },
});
export const DefinitionTerm = Node.create({
  name: 'definitionTerm',
  content: 'inline*',
  defining: true,
  parseHTML() {
    return [{ tag: 'dt' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['dt', HTMLAttributes, 0];
  },
});
export const DefinitionDescription = Node.create({
  name: 'definitionDescription',
  content: 'block+',
  defining: true,
  priority: 150,
  parseHTML() {
    return [{ tag: 'dd' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['dd', HTMLAttributes, 0];
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { editor } = this;
        const { state } = editor;
        const { $from, empty } = state.selection;
        // Enter in a term: on to its definition.
        if ($from.parent.type.name === 'definitionTerm') {
          return editor.chain().setTextSelection($from.after() + 2).run();
        }
        // Enter in an empty extra paragraph at the end of the last definition: next item.
        if (!empty || $from.parent.type.name !== 'paragraph' || $from.parent.content.size !== 0) return false;
        let d = $from.depth;
        while (d > 0 && $from.node(d).type.name !== 'definitionDescription') d--;
        if (d === 0 || $from.depth !== d + 1) return false;
        const desc = $from.node(d);
        const item = $from.node(d - 1);
        if (item.lastChild !== desc || desc.childCount < 2 || $from.index(d) !== desc.childCount - 1) return false;
        const N = state.schema.nodes;
        const itemEnd = $from.after(d - 1);
        const tr = state.tr.delete($from.before(), $from.after());
        const at = tr.mapping.map(itemEnd);
        tr.insert(at, N.definitionItem.create(null, [N.definitionTerm.create(), N.definitionDescription.create(null, [N.paragraph.create()])]));
        tr.setSelection(TextSelection.create(tr.doc, at + 2));
        editor.view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
});

// ---------------------------------------------------------------------------
// Inline atoms
// ---------------------------------------------------------------------------

function atomInline(name: string, attrs: Record<string, unknown>, text: (a: Record<string, any>) => string) {
  return Node.create({
    name,
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addAttributes() {
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(attrs)) out[k] = jsonAttr(k, def);
      return out as any;
    },
    parseHTML() {
      return [{ tag: `span[data-qw="${name}"]` }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return ['span', { ...HTMLAttributes, 'data-qw': name }, text(node.attrs)];
    },
    renderText({ node }) {
      return text(node.attrs);
    },
  });
}

/** Currency such as "$5-$" is not maths: digits followed only by punctuation. */
const CURRENCY_LIKE = /^\d[\d.,]*[-\u2013\u2014,.]$/;

export const MathInline = atomInline('mathInline', { tex: '', display: false }, (a) =>
  a.display ? `$$${a.tex}$$` : `$${a.tex}$`,
).extend({
  addInputRules() {
    return [
      new InputRule({
        find: /(?<![\\$\w])\$([^$\s](?:[^$]*[^$\s])?)\$$/,
        handler: ({ state, range, match }) => {
          if (CURRENCY_LIKE.test(match[1])) return null;
          state.tr.replaceWith(range.from, range.to, this.type.create({ tex: match[1], display: false }));
        },
      }),
    ];
  },
});
/** Citation or cross-reference. `data` is the Pandoc Cite content [citations, inlines]. */
export const Cite = atomInline('cite', { data: [[], []] }, (a) => citeRawText(a.data)).extend({
  addInputRules() {
    return [
      // A bracketed citation typed out, e.g. `[see @smith2020, p. 3; @jones2019]`, becomes a
      // citation when its ] is typed. Only plain text in one text block; not `^[…]` notes or code.
      new InputRule({
        find: /(?<!\^)\[([^[\]\n]*@[^[\]\n]*)\]$/,
        handler: ({ state, range, match }) => {
          const m = parseBracketCitation(match[1]);
          if (!m) return null;
          const $from = state.doc.resolve(range.from);
          if ($from.parent.type.spec.code || !$from.sameParent(state.doc.resolve(range.to))) return null;
          let plain = true;
          state.doc.nodesBetween(range.from, range.to, (n) => {
            if (n.isInline && (!n.isText || n.marks.some((mk) => mk.type.name === 'code'))) plain = false;
          });
          if (!plain) return null;
          state.tr.replaceWith(range.from, range.to, this.type.create({ data: citeNodeData(m) }));
        },
      }),
    ];
  },
});
/** Footnote. `blocks` is the note's Pandoc blocks. */
export const Footnote = atomInline('footnote', { blocks: [] }, () => '');
export const RawInline = atomInline('rawInline', { format: '', text: '' }, (a) => a.text);
/**
 * A Quarto shortcode such as `{{< meta title >}}`: an atom showing the metadata value
 * (or a neutral chip for other shortcodes). `orig` holds the Pandoc inlines it was
 * read from (null for a newly inserted one), so saving never rewrites it.
 */
export const Shortcode = atomInline('shortcode', { text: '', orig: null }, (a) => a.text);
/** Any inline the editor does not model (e.g. an empty Span): stored verbatim. */
export const OpaqueInline = atomInline('opaqueInline', { json: null }, () => '');
/** A point comment: an empty qw-comment span. */
export const CommentPoint = atomInline('commentPoint', { pattr: EMPTY_ATTR }, () => '');
export const InlineImage = atomInline('image', { src: '', title: '', alt: [], pattr: EMPTY_ATTR }, () => '');

// ---------------------------------------------------------------------------
// Marks
// ---------------------------------------------------------------------------

export const QCode = Code.extend({
  excludes: '',
  addAttributes() {
    return { pattr: jsonAttr('pattr', EMPTY_ATTR) };
  },
});

function simpleMark(name: string, tag: string, input?: RegExp) {
  return Mark.create({
    name,
    parseHTML() {
      return [{ tag }];
    },
    renderHTML({ HTMLAttributes }) {
      return [tag, HTMLAttributes, 0];
    },
    addInputRules() {
      return input ? [markInputRule({ find: input, type: this.type })] : [];
    },
  });
}

export const Superscript = simpleMark('superscript', 'sup');
export const Subscript = simpleMark('subscript', 'sub');
export const SmallCaps = Mark.create({
  name: 'smallcaps',
  parseHTML() {
    return [{ tag: 'span.smallcaps' }];
  },
  renderHTML() {
    return ['span', { class: 'smallcaps' }, 0];
  },
});

export const Link = Mark.create({
  name: 'link',
  inclusive: false,
  addAttributes() {
    return {
      href: { default: '', parseHTML: (el) => el.getAttribute('href') ?? '' },
      title: { default: '', parseHTML: (el) => el.getAttribute('title') ?? '' },
      pattr: jsonAttr('pattr', EMPTY_ATTR),
    };
  },
  parseHTML() {
    return [{ tag: 'a[href]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['a', { ...HTMLAttributes, rel: 'noopener noreferrer' }, 0];
  },
});

/** Generic Pandoc Span with attributes preserved. */
export const SpanMark = Mark.create({
  name: 'span',
  excludes: '',
  addAttributes() {
    return { pattr: jsonAttr('pattr', EMPTY_ATTR) };
  },
  parseHTML() {
    return [{ tag: 'span[data-qw="span"]' }];
  },
  renderHTML({ mark }) {
    return ['span', { ...attrHtml(mark.attrs.pattr), 'data-qw': 'span', 'data-pattr': JSON.stringify(mark.attrs.pattr) }, 0];
  },
});

/** Comment anchor: a Span with class qw-comment and attribute cid. */
export const CommentMark = Mark.create({
  name: 'comment',
  excludes: '',
  inclusive: false,
  addAttributes() {
    return { pattr: jsonAttr('pattr', ['', [COMMENT_SPAN_CLASS], []]) };
  },
  parseHTML() {
    return [{ tag: `span.${COMMENT_SPAN_CLASS}[data-pattr]` }];
  },
  renderHTML({ mark }) {
    const pattr = mark.attrs.pattr as PandocAttr;
    return [
      'span',
      { class: COMMENT_SPAN_CLASS, 'data-cid': commentId(pattr), 'data-pattr': JSON.stringify(pattr) },
      0,
    ];
  },
});

export function commentId(pattr: PandocAttr): string {
  return pattr[2].find(([k]) => k === COMMENT_SPAN_ATTR)?.[1] ?? '';
}

// ---------------------------------------------------------------------------

export function citeRawText(data: any): string {
  const inl = (data?.[1] ?? []) as Array<{ t: string; c?: any }>;
  return inl.map((x) => (x.t === 'Str' ? x.c : x.t === 'Space' || x.t === 'SoftBreak' ? ' ' : '')).join('');
}

/** URL for a document-relative image path. */
/** View-only cache-busters for local files whose content changed on disk (never part of the document). */
const assetVersions = new Map<string, number>();

/** Is `src` outside the document's folder (`../a.png`, `C:/a.png`)? */
const isOutside = (src: string) => /^[a-z]:[\\/]/i.test(src) || /(^|[\\/])\.\.([\\/]|$)/.test(src);

/** The file a picture's `src` names: Pandoc writes a space in a file name as `%20`. */
export function filePath(src: string): string {
  try {
    return decodeURIComponent(src);
  } catch {
    return src; // a file name with a `%` of its own
  }
}

function fileUrlBase(written: string): string {
  const src = filePath(written);
  // A browser drops `..` from a URL's path, so these go as a parameter.
  if (isOutside(src)) return 'files-outside?path=' + encodeURIComponent(src);
  return 'files/' + src.split('/').map(encodeURIComponent).join('/');
}

/** Record a changed file (path as written in the document); returns its URL without the version. */
export function bumpAsset(src: string, mtime: number): string {
  assetVersions.set(filePath(src), mtime);
  return fileUrlBase(src);
}

/**
 * A picture that fails to load is asked for again a few times before the browser's broken-image icon stays:
 * right after a new document is made (from a template, its pictures just copied) or opened, a request can
 * reach the server before it has switched to the document.
 */
export function retryImage(img: HTMLImageElement): void {
  let tries = 0;
  img.addEventListener('error', () => {
    if (tries >= 4 || !img.src || /^(data|blob):/.test(img.src)) return;
    const delay = [300, 1000, 2500, 5000][tries++];
    setTimeout(() => {
      const u = new URL(img.src, location.href);
      u.searchParams.set('retry', String(tries));
      img.src = u.pathname.replace(/^\//, '') + u.search;
    }, delay);
  });
}

export function fileUrl(src: string): string {
  if (!src) return '';
  if (/^([a-z][a-z0-9+.-]+:|\/\/|\/)/i.test(src)) return src;
  const v = assetVersions.get(filePath(src));
  const u = fileUrlBase(src);
  return u + (v !== undefined ? `${u.includes('?') ? '&' : '?'}v=${v}` : '');
}

/** All schema extensions, without node views or editor behaviour. */
export const schemaExtensions = [
  Document,
  Text,
  QParagraph,
  QHeading,
  Blockquote,
  HorizontalRule,
  HardBreak,
  BulletList,
  QOrderedList,
  ListItem,
  QCodeBlock,
  Callout,
  GenericDiv,
  Figure,
  Equation,
  LineBlock,
  DefinitionList,
  DefinitionItem,
  DefinitionTerm,
  DefinitionDescription,
  DollarEscape,
  TableBlock,
  ...tableSchemaExtensions,
  RawBlock,
  OpaqueBlock,
  LockedBlock,
  RefsBlock,
  TocBlock,
  PageBreak,
  MathInline,
  Cite,
  Footnote,
  RawInline,
  Shortcode,
  OpaqueInline,
  CommentPoint,
  InlineImage,
  Link,
  CommentMark,
  SpanMark,
  Bold,
  Italic,
  Underline,
  Strike,
  Superscript,
  Subscript,
  SmallCaps,
  QCode,
  OriginAttribute,
];
