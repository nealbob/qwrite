/**
 * The qwrite ProseMirror schema, as Tiptap extensions. This file has no React
 * and no DOM dependencies at import time, so tests can build the schema with
 * `getSchema(schemaExtensions)` in Node. Node views are attached separately
 * (see ./extensions.ts) by extending these definitions.
 *
 * Every node/mark here maps to Pandoc AST constructs; see src/pandoc/.
 */
import { Extension, Mark, Node, InputRule, textblockTypeInputRule, markInputRule } from '@tiptap/core';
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
  'tableBlock',
  'qwTable',
  'rawBlock',
  'opaqueBlock',
  'lockedBlock',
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
    return ['pre', HTMLAttributes, ['code', 0]];
  },
  addKeyboardShortcuts() {
    return {
      'Mod-Alt-c': () => this.editor.commands.toggleNode(this.name, 'paragraph'),
      'Mod-Enter': () => this.editor.commands.exitCode(),
      Tab: () => (this.editor.isActive(this.name) ? this.editor.commands.insertContent('  ') : false),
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
export const GenericDiv = containerNode('div', 'div');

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
export const Equation = atomBlock('equation', { tex: '', label: null, sep: 'Space' }, (a) => `$$${a.tex}$$`);
/** Pandoc Table, read-only in this phase: stored and emitted verbatim. */
export const TableBlock = atomBlock('tableBlock', { json: null }, () => '[table]');
export const RawBlock = atomBlock('rawBlock', { format: '', text: '' }, (a) => a.text);
/** Any Pandoc block the editor does not model: stored and emitted verbatim. */
export const OpaqueBlock = atomBlock('opaqueBlock', { json: null }, (a) => `[${a.json?.t ?? 'block'}]`);
/** A source block Pandoc could not isolate (ast null): shown as source, always kept. */
export const LockedBlock = atomBlock('lockedBlock', { source: '' }, (a) => a.source);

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

export const MathInline = atomInline('mathInline', { tex: '', display: false }, (a) =>
  a.display ? `$$${a.tex}$$` : `$${a.tex}$`,
).extend({
  addInputRules() {
    return [
      new InputRule({
        find: /(?<![\\$\w])\$([^$\s](?:[^$]*[^$\s])?)\$$/,
        handler: ({ state, range, match }) => {
          state.tr.replaceWith(range.from, range.to, this.type.create({ tex: match[1], display: false }));
        },
      }),
    ];
  },
});
/** Citation or cross-reference. `data` is the Pandoc Cite content [citations, inlines]. */
export const Cite = atomInline('cite', { data: [[], []] }, (a) => citeRawText(a.data));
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
export function fileUrl(src: string): string {
  if (!src) return '';
  if (/^([a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(src)) return src;
  return 'files/' + src.split('/').map(encodeURIComponent).join('/');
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
  TableBlock,
  ...tableSchemaExtensions,
  RawBlock,
  OpaqueBlock,
  LockedBlock,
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
