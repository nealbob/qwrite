/**
 * Pandoc inlines <-> ProseMirror inline content.
 *
 * Pandoc nests formatting (Emph [Strong [...]]); ProseMirror puts a flat set of
 * marks on each text node. Going to PM we flatten; coming back we rebuild the
 * nesting, opening first the mark whose run is longest so that the result
 * matches what Pandoc parsed for every normal construct.
 */
import type { Mark, Node as PMNode, Schema } from '@tiptap/pm/model';
import type { PandocAttr, PandocInline } from '@qwrite/core/types';
import { COMMENT_SPAN_CLASS } from '@qwrite/core/types';
import { textToInlines } from './text';
import { matchShortcode } from './shortcode';

const SIMPLE_MARKS: Record<string, string> = {
  Emph: 'italic',
  Strong: 'bold',
  Strikeout: 'strike',
  Underline: 'underline',
  Superscript: 'superscript',
  Subscript: 'subscript',
  SmallCaps: 'smallcaps',
};
const SIMPLE_MARKS_REV: Record<string, string> = Object.fromEntries(
  Object.entries(SIMPLE_MARKS).map(([k, v]) => [v, k]),
);

/** Outer-to-inner preference when two marks start and end together. */
const MARK_RANK = ['link', 'comment', 'span', 'bold', 'italic', 'underline', 'strike', 'superscript', 'subscript', 'smallcaps', 'code'];

export function inlinesToPM(inlines: PandocInline[], schema: Schema, marks: readonly Mark[] = []): PMNode[] {
  const out: PMNode[] = [];
  const text = (s: string, m: readonly Mark[]) => {
    if (s) out.push(schema.text(s, m));
  };
  const atom = (name: string, attrs: Record<string, unknown>, m: readonly Mark[] = marks) => {
    out.push(schema.nodes[name].create(attrs, null, m));
  };
  const opaque = (x: PandocInline) => atom('opaqueInline', { json: x });

  const work = inlines.slice();
  for (let i = 0; i < work.length; i++) {
    const x = work[i];
    switch (x.t) {
      case 'Str': {
        // Quarto shortcodes arrive as plain Str runs: keep them as one atom.
        const sc = x.c.includes('{{<') ? matchShortcode(work, i) : null;
        if (!sc) {
          text(x.c, marks);
          break;
        }
        text(sc.prefix, marks);
        atom('shortcode', { text: sc.text, orig: sc.orig });
        if (sc.suffix.includes('{{<')) {
          // another shortcode glued on: reprocess the remainder
          i += sc.consumed - 2;
          work[i + 1] = { t: 'Str', c: sc.suffix };
        } else {
          text(sc.suffix, marks);
          i += sc.consumed - 1;
        }
        break;
      }
      case 'Space':
      case 'SoftBreak':
        text(' ', marks);
        break;
      case 'LineBreak':
        atom('hardBreak', {});
        break;
      case 'Emph':
      case 'Strong':
      case 'Strikeout':
      case 'Underline':
      case 'Superscript':
      case 'Subscript':
      case 'SmallCaps': {
        if (!x.c.length) {
          opaque(x);
          break;
        }
        const m = schema.marks[SIMPLE_MARKS[x.t]].create().addToSet(marks);
        out.push(...inlinesToPM(x.c, schema, m));
        break;
      }
      case 'Code': {
        const [attr, s] = x.c as [PandocAttr, string];
        if (!s) {
          opaque(x);
          break;
        }
        text(s, schema.marks.code.create({ pattr: attr }).addToSet(marks));
        break;
      }
      case 'Link': {
        const [attr, inl, [href, title]] = x.c;
        if (!inl.length) {
          opaque(x);
          break;
        }
        const m = schema.marks.link.create({ href, title, pattr: attr }).addToSet(marks);
        out.push(...inlinesToPM(inl, schema, m));
        break;
      }
      case 'Span': {
        const [attr, inl] = x.c as [PandocAttr, PandocInline[]];
        const isComment = attr[1].includes(COMMENT_SPAN_CLASS);
        if (!inl.length) {
          if (isComment) atom('commentPoint', { pattr: attr });
          else opaque(x);
          break;
        }
        const m = schema.marks[isComment ? 'comment' : 'span'].create({ pattr: attr }).addToSet(marks);
        out.push(...inlinesToPM(inl, schema, m));
        break;
      }
      case 'Math':
        atom('mathInline', { tex: x.c[1], display: x.c[0].t === 'DisplayMath' });
        break;
      case 'Cite':
        atom('cite', { data: x.c });
        break;
      case 'Note':
        atom('footnote', { blocks: x.c });
        break;
      case 'RawInline':
        atom('rawInline', { format: x.c[0], text: x.c[1] });
        break;
      case 'Image': {
        const [attr, alt, [src, title]] = x.c;
        atom('image', { src, title, alt, pattr: attr });
        break;
      }
      case 'Quoted': {
        const q = x.c[0].t === 'DoubleQuote' ? '"' : "'";
        text(q, marks);
        out.push(...inlinesToPM(x.c[1], schema, marks));
        text(q, marks);
        break;
      }
      default:
        opaque(x);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------

interface Frame {
  mark: Mark | null;
  children: Array<Frame | PMNode>;
}

function rank(m: Mark): number {
  const i = MARK_RANK.indexOf(m.type.name);
  return i < 0 ? MARK_RANK.length : i;
}

/** Rebuild the mark nesting tree for a run of inline nodes. */
function buildTree(nodes: readonly PMNode[]): Frame {
  const root: Frame = { mark: null, children: [] };
  const stack: Frame[] = [root];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    // Keep the longest prefix of open marks still present on this node.
    let keep = 1;
    while (keep < stack.length && stack[keep].mark!.isInSet(n.marks)) keep++;
    stack.length = keep;
    const open = new Set(stack.slice(1).map((f) => f.mark!));
    const toOpen = n.marks.filter((m) => ![...open].some((o) => o.eq(m)));
    const runLen = (m: Mark) => {
      let j = i;
      while (j < nodes.length && m.isInSet(nodes[j].marks)) j++;
      return j - i;
    };
    toOpen
      .map((m) => ({ m, len: runLen(m), r: rank(m) }))
      .sort((a, b) => (a.m.type.name === 'code' ? 1 : 0) - (b.m.type.name === 'code' ? 1 : 0) || b.len - a.len || a.r - b.r)
      .forEach(({ m }) => {
        const f: Frame = { mark: m, children: [] };
        stack[stack.length - 1].children.push(f);
        stack.push(f);
      });
    stack[stack.length - 1].children.push(n);
  }
  return root;
}

function frameChildren(children: Array<Frame | PMNode>): PandocInline[] {
  const out: PandocInline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push(...textToInlines(buf));
    buf = '';
  };
  for (const c of children) {
    if ('type' in c) {
      const n = c as PMNode;
      if (n.isText) {
        buf += n.text;
        continue;
      }
      flush();
      out.push(...leafToInlines(n));
    } else {
      flush();
      out.push(...frameToInlines(c as Frame));
    }
  }
  flush();
  return out;
}

function frameToInlines(f: Frame): PandocInline[] {
  const m = f.mark!;
  const name = m.type.name;
  if (name === 'code') {
    // Code is a leaf in Pandoc: join its text; anything else inside is emitted after.
    let s = '';
    const rest: PandocInline[] = [];
    const walk = (cs: Array<Frame | PMNode>) => {
      for (const c of cs) {
        if ('type' in c) {
          if ((c as PMNode).isText) s += (c as PMNode).text;
          else rest.push(...leafToInlines(c as PMNode));
        } else walk((c as Frame).children);
      }
    };
    walk(f.children);
    return [{ t: 'Code', c: [m.attrs.pattr, s] }, ...rest];
  }
  const inner = frameChildren(f.children);
  if (SIMPLE_MARKS_REV[name]) return [{ t: SIMPLE_MARKS_REV[name], c: inner }];
  if (name === 'link') return [{ t: 'Link', c: [m.attrs.pattr, inner, [m.attrs.href, m.attrs.title ?? '']] }];
  if (name === 'span' || name === 'comment') return [{ t: 'Span', c: [m.attrs.pattr, inner] }];
  return inner;
}

function leafToInlines(n: PMNode): PandocInline[] {
  const a = n.attrs;
  switch (n.type.name) {
    case 'hardBreak':
      return [{ t: 'LineBreak' }];
    case 'mathInline':
      return [{ t: 'Math', c: [{ t: a.display ? 'DisplayMath' : 'InlineMath' }, a.tex] }];
    case 'cite':
      return [{ t: 'Cite', c: a.data }];
    case 'footnote':
      return [{ t: 'Note', c: a.blocks }];
    case 'rawInline':
      return [{ t: 'RawInline', c: [a.format, a.text] }];
    case 'shortcode':
      // Untouched shortcodes go back as the Str run Pandoc produced; new ones as raw markdown.
      return a.orig ? (a.orig as PandocInline[]) : [{ t: 'RawInline', c: ['markdown', a.text] }];
    case 'image':
      return [{ t: 'Image', c: [a.pattr, a.alt, [a.src, a.title ?? '']] }];
    case 'commentPoint':
      return [{ t: 'Span', c: [a.pattr, []] }];
    case 'opaqueInline':
      return a.json ? [a.json] : [];
    default:
      return [];
  }
}

/** Inline content of a PM node (or a list of inline nodes) -> Pandoc inlines. */
export function pmToInlines(content: PMNode | readonly PMNode[]): PandocInline[] {
  const nodes: PMNode[] = [];
  if (Array.isArray(content)) nodes.push(...content);
  else (content as PMNode).forEach((c) => nodes.push(c));
  return frameChildren(buildTree(nodes).children);
}
