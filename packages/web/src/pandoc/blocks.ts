/**
 * Pandoc blocks <-> ProseMirror block nodes. One Pandoc block always becomes
 * exactly one PM node and back, so source blocks map to runs of top-level nodes.
 */
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import type { PandocAttr, PandocBlock, PandocInline } from '@qwrite/core/types';
import { inlinesToPM, pmToInlines } from './inlines';
import { matchShortcode, parseShortcode } from './shortcode';
import { autoIdentifier } from './text';
import { pmToTable, tableToPM, type Converters } from '../table/pandoc';

const CALLOUT_RE = /^callout(-(note|tip|warning|important|caution))?$/;
const EQ_LABEL_RE = /^\{#(eq-[^}\s]*)\}$/;

export function isCalloutAttr(attr: PandocAttr): boolean {
  return attr[1].some((c) => CALLOUT_RE.test(c));
}

/** A Div with id `refs`: Pandoc's citeproc puts the bibliography inside it (after any content). */
export function isRefsDiv(b: PandocBlock): boolean {
  return b.t === 'Div' && (b.c as [PandocAttr, PandocBlock[]])[0][0] === 'refs';
}

/** A Div with class `toc-here`: places the table of contents here. */
export function isTocHereDiv(b: PandocBlock): boolean {
  return b.t === 'Div' && (b.c as [PandocAttr, PandocBlock[]])[0][1].includes('toc-here');
}

const PAGEBREAK_RAW_RE = /^\{\{<\s*pagebreak\s*>\}\}$/;

/** True if `inl` is solely a Quarto `{{< pagebreak >}}` shortcode (either parsed Str run or raw markdown). */
export function isPageBreakInlines(inl: PandocInline[]): boolean {
  if (!inl.length) return false;
  if (inl.length === 1 && inl[0].t === 'RawInline' && inl[0].c[0] === 'markdown') {
    return PAGEBREAK_RAW_RE.test(String(inl[0].c[1]).trim());
  }
  if (inl[0].t === 'Str' && inl[0].c.includes('{{<')) {
    const sc = matchShortcode(inl, 0);
    if (sc && sc.prefix === '' && sc.suffix === '' && sc.consumed === inl.length) {
      return parseShortcode(sc.text).name === 'pagebreak';
    }
  }
  return false;
}

/**
 * `:::{#refs}:::` written on one line. Pandoc allows colons after the attributes of an
 * *opening* fence, so this opens a div that runs to the next closing `:::` (often the end of
 * the file) rather than being an empty div.
 */
export const ONE_LINE_REFS_RE = /^[ \t]{0,3}:{3,}[ \t]*\{[^}]*#refs\b[^}]*\}[ \t]*:{3,}[ \t]*$/;

/** The Pandoc block of a new, empty reference-list div (`::: {#refs}` / `:::`). */
export function newRefsDiv(): PandocBlock {
  return { t: 'Div', c: [['refs', [], []], []] };
}

function blocksToPM(blocks: PandocBlock[], schema: Schema): PMNode[] {
  const nodes = blocks.map((b) => blockToPM(b, schema));
  return nodes.length ? nodes : [schema.nodes.paragraph.create({ plain: null })];
}

function listItemToPM(blocks: PandocBlock[], schema: Schema): PMNode {
  const nodes = blocks.map((b) => blockToPM(b, schema));
  // PM list items must start with a paragraph; an empty filler paragraph is
  // dropped again on the way back, so this is lossless.
  if (!nodes.length || nodes[0].type.name !== 'paragraph') nodes.unshift(schema.nodes.paragraph.create({ plain: null }));
  return schema.nodes.listItem.create(null, nodes);
}

function figureParts(b: PandocBlock) {
  const [attr, [short, capBlocks], body] = b.c as [PandocAttr, [unknown, PandocBlock[]], PandocBlock[]];
  if (capBlocks.length > 1 || (capBlocks.length === 1 && capBlocks[0].t !== 'Plain')) return null;
  if (body.length !== 1 || body[0].t !== 'Plain' || body[0].c.length !== 1 || body[0].c[0].t !== 'Image') return null;
  const caption: PandocInline[] = capBlocks.length ? capBlocks[0].c : [];
  if (capBlocks.length === 1 && caption.length === 0) return null; // [Plain []] would not round-trip
  const [imgAttr, alt, [src, title]] = body[0].c[0].c;
  return { attr, short, caption, imgAttr, alt, src, title };
}

export function blockToPM(b: PandocBlock, schema: Schema): PMNode {
  const N = schema.nodes;
  const opaque = () => N.opaqueBlock.create({ json: b });
  switch (b.t) {
    case 'Para': {
      const inl = b.c as PandocInline[];
      if (inl.length === 1 && inl[0].t === 'Str' && inl[0].c === NBSP) {
        return N.paragraph.create({ plain: false });
      }
      if (isPageBreakInlines(inl)) {
        return N.pageBreak.create({ orig: inl });
      }
      if (inl.length >= 1 && inl[0].t === 'Math' && inl[0].c[0].t === 'DisplayMath') {
        if (inl.length === 1) return N.equation.create({ tex: inl[0].c[1], label: null, sep: 'Space' });
        if (
          inl.length === 3 &&
          (inl[1].t === 'Space' || inl[1].t === 'SoftBreak') &&
          inl[2].t === 'Str' &&
          EQ_LABEL_RE.test(inl[2].c)
        ) {
          return N.equation.create({ tex: inl[0].c[1], label: EQ_LABEL_RE.exec(inl[2].c)![1], sep: inl[1].t });
        }
      }
      return N.paragraph.create({ plain: false }, inlinesToPM(inl, schema));
    }
    case 'Plain':
      return N.paragraph.create({ plain: true }, inlinesToPM(b.c, schema));
    case 'Header': {
      const [level, attr, inl] = b.c as [number, PandocAttr, PandocInline[]];
      if (level > 6) return opaque();
      const autoId = attr[0] !== '' && attr[0] === autoIdentifier(inl);
      return N.heading.create({ level, pattr: attr, autoId }, inlinesToPM(inl, schema));
    }
    case 'BulletList':
      if (!b.c.length) return opaque();
      return N.bulletList.create(null, (b.c as PandocBlock[][]).map((item) => listItemToPM(item, schema)));
    case 'OrderedList': {
      const [[start, style, delim], items] = b.c;
      if (!items.length) return opaque();
      return N.orderedList.create(
        { start, style: style.t, delim: delim.t },
        (items as PandocBlock[][]).map((item) => listItemToPM(item, schema)),
      );
    }
    case 'BlockQuote':
      return N.blockquote.create(null, blocksToPM(b.c, schema));
    case 'CodeBlock': {
      const [attr, text] = b.c as [PandocAttr, string];
      return N.codeBlock.create({ pattr: attr }, text ? schema.text(text) : null);
    }
    case 'HorizontalRule':
      return N.horizontalRule.create();
    case 'Div': {
      const [attr, blocks] = b.c as [PandocAttr, PandocBlock[]];
      // `::: {#refs}` with nothing inside: the bibliography goes here (a Div with content stays editable).
      if (isRefsDiv(b) && !blocks.length) return N.refsBlock.create({ json: b });
      // `::: {.toc-here}` with nothing inside: an atom block so the caret can't get trapped inside it.
      if (isTocHereDiv(b) && !blocks.length) return N.tocBlock.create({ pattr: attr });
      return N[isCalloutAttr(attr) ? 'callout' : 'div'].create({ pattr: attr }, blocksToPM(blocks, schema));
    }
    case 'Figure': {
      const f = figureParts(b);
      if (!f) return opaque();
      const altIsCaption = JSON.stringify(f.alt) === JSON.stringify(f.caption);
      return N.figure.create(
        { pattr: f.attr, src: f.src, title: f.title, imgAttr: f.imgAttr, alt: altIsCaption ? null : f.alt, short: f.short },
        inlinesToPM(f.caption, schema),
      );
    }
    case 'LineBlock':
      return lineBlockToPM(b, schema) ?? opaque();
    case 'DefinitionList':
      return definitionListToPM(b, schema) ?? opaque();
    case 'Table':
      // Editable when it maps exactly (see ../table/pandoc.ts), else a read-only preview.
      return tableToPM(b, schema, tableConverters) ?? N.tableBlock.create({ json: b });
    case 'RawBlock':
      return N.rawBlock.create({ format: b.c[0], text: b.c[1] });
    default:
      return opaque();
  }
}

// ---------------------------------------------------------------------------

function isEmptyPara(n: PMNode) {
  return n.type.name === 'paragraph' && n.childCount === 0;
}

function childBlocks(n: PMNode, ctx: Ctx = {}): PandocBlock[] {
  const out: PandocBlock[] = [];
  const canBlank = n.type.name === 'div' || n.type.name === 'callout' || n.type.name === 'blockquote';
  n.forEach((c) => {
    const preserveBlank = canBlank ? n.childCount > 1 || c.attrs.plain === false : false;
    out.push(...pmToBlocks(c, { ...ctx, preserveBlank }));
  });
  return out;
}

interface Ctx {
  /** Inside a list whose paragraphs default to Plain (tight list). */
  tight?: boolean;
  /** Emit an empty paragraph as a persistent blank-line marker (`Para [Str "\u00a0"]`). */
  preserveBlank?: boolean;
}

function listTight(list: PMNode): boolean {
  // Use any paragraph that came from Pandoc; otherwise tight iff every item
  // holds a single paragraph.
  let known: boolean | null = null;
  let single = true;
  list.forEach((item) => {
    if (item.childCount > 1) single = false;
    item.forEach((c) => {
      if (known === null && c.type.name === 'paragraph' && c.attrs.plain !== null && c.childCount > 0) known = c.attrs.plain;
    });
  });
  return known ?? single;
}

/** One PM block node -> Pandoc blocks (an empty paragraph yields a blank-line marker when `preserveBlank` is set). */
export function pmToBlocks(n: PMNode, ctx: Ctx = {}): PandocBlock[] {
  const a = n.attrs;
  switch (n.type.name) {
    case 'paragraph': {
      if (isEmptyPara(n)) return ctx.preserveBlank ? [{ t: 'Para', c: [{ t: 'Str', c: NBSP }] }] : [];
      const plain = a.plain ?? !!ctx.tight;
      return [{ t: plain ? 'Plain' : 'Para', c: pmToInlines(n) }];
    }
    case 'heading': {
      const inl = pmToInlines(n);
      const pattr = a.pattr as PandocAttr;
      const id = a.autoId ? autoIdentifier(inl) : pattr[0];
      return [{ t: 'Header', c: [a.level, [id, pattr[1], pattr[2]], inl] }];
    }
    case 'bulletList':
    case 'orderedList': {
      const tight = listTight(n);
      const items: PandocBlock[][] = [];
      n.forEach((item) => items.push(childBlocks(item, { tight })));
      if (n.type.name === 'bulletList') return [{ t: 'BulletList', c: items }];
      return [{ t: 'OrderedList', c: [[a.start ?? 1, { t: a.style ?? 'DefaultStyle' }, { t: a.delim ?? 'DefaultDelim' }], items] }];
    }
    case 'blockquote':
      return [{ t: 'BlockQuote', c: childBlocks(n) }];
    case 'codeBlock':
      return [{ t: 'CodeBlock', c: [a.pattr, n.textContent] }];
    case 'horizontalRule':
      return [{ t: 'HorizontalRule' }];
    case 'callout':
    case 'div':
      return [{ t: 'Div', c: [a.pattr, childBlocks(n)] }];
    case 'figure': {
      const caption = pmToInlines(n);
      const img = { t: 'Image', c: [a.imgAttr, a.alt ?? caption, [a.src, a.title ?? '']] };
      return [
        {
          t: 'Figure',
          c: [a.pattr, [a.short ?? null, caption.length ? [{ t: 'Plain', c: caption }] : []], [{ t: 'Plain', c: [img] }]],
        },
      ];
    }
    case 'equation': {
      const math = { t: 'Math', c: [{ t: 'DisplayMath' }, a.tex] };
      return [{ t: 'Para', c: a.label ? [math, { t: a.sep ?? 'Space' }, { t: 'Str', c: `{#${a.label}}` }] : [math] }];
    }
    case 'lineBlock':
      return [{ t: 'LineBlock', c: pmToLines(n) }];
    case 'definitionList': {
      const items: Array<[PandocInline[], PandocBlock[][]]> = [];
      n.forEach((item) => {
        let term: PandocInline[] = [];
        const defs: PandocBlock[][] = [];
        item.forEach((ch) => {
          if (ch.type.name === 'definitionTerm') term = pmToInlines(ch);
          else defs.push(childBlocks(ch, { tight: defsTight(item) }));
        });
        items.push([term, defs]);
      });
      return [{ t: 'DefinitionList', c: items }];
    }
    case 'qwTable':
      return [pmToTable(n, tableConverters)];
    case 'tableBlock':
    case 'opaqueBlock':
    case 'refsBlock':
      return a.json ? [a.json] : [];
    case 'tocBlock':
      return [{ t: 'Div', c: [a.pattr ?? ['', ['toc-here'], []], []] }];
    case 'pageBreak':
      return [{ t: 'Para', c: a.orig ? (a.orig as PandocInline[]) : [{ t: 'RawInline', c: ['markdown', '{{< pagebreak >}}'] }] }];
    case 'rawBlock':
      return [{ t: 'RawBlock', c: [a.format, a.text] }];
    case 'lockedBlock':
      // Only reached for a duplicated locked block: pass its source through verbatim.
      return [{ t: 'RawBlock', c: ['markdown', String(a.source).replace(/\s+$/, '')] }];
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// LineBlock

const NBSP = '\u00a0';

/** A LineBlock as one textblock: lines joined by hard breaks. Null if a line cannot be held exactly. */
function lineBlockToPM(b: PandocBlock, schema: Schema): PMNode | null {
  const lines = b.c as PandocInline[][];
  if (!lines.length || JSON.stringify(lines).includes('"t":"LineBreak"')) return null;
  const content: PMNode[] = [];
  lines.forEach((line, i) => {
    if (i > 0) content.push(schema.nodes.hardBreak.create());
    content.push(...inlinesToPM(line, schema));
  });
  return schema.nodes.lineBlock.create(null, content);
}

/** Split a lineBlock's inline content at hard breaks; leading spaces of a line become no-break spaces. */
function pmToLines(n: PMNode): PandocInline[][] {
  const lines: PMNode[][] = [[]];
  n.forEach((c) => {
    if (c.type.name === 'hardBreak') lines.push([]);
    else lines[lines.length - 1].push(c);
  });
  return lines.map((nodes) => {
    const first = nodes[0];
    if (first?.isText && /^[ \u00a0]/.test(first.text!)) {
      const lead = /^[ \u00a0]+/.exec(first.text!)![0];
      nodes = [first.type.schema.text(NBSP.repeat(lead.length) + first.text!.slice(lead.length), first.marks), ...nodes.slice(1)];
    }
    return pmToInlines(nodes);
  });
}

// ---------------------------------------------------------------------------
// DefinitionList

function definitionListToPM(b: PandocBlock, schema: Schema): PMNode | null {
  const N = schema.nodes;
  const items = b.c as Array<[PandocInline[], PandocBlock[][]]>;
  if (!items.length) return null;
  const out: PMNode[] = [];
  for (const [term, defs] of items) {
    if (!defs.length) return null;
    out.push(
      N.definitionItem.create(null, [
        N.definitionTerm.create(null, inlinesToPM(term, schema)),
        ...defs.map((blocks) => N.definitionDescription.create(null, blocksToPM(blocks, schema))),
      ]),
    );
  }
  return N.definitionList.create(null, out);
}

/** Definitions made of Plain paragraphs are tight; a paragraph of unknown kind follows the item. */
function defsTight(item: PMNode): boolean {
  let known: boolean | null = null;
  let single = true;
  item.forEach((d) => {
    if (d.type.name !== 'definitionDescription') return;
    if (d.childCount > 1) single = false;
    d.forEach((c) => {
      if (known === null && c.type.name === 'paragraph' && c.attrs.plain !== null && c.childCount > 0) known = c.attrs.plain;
    });
  });
  return known ?? single;
}

const tableConverters: Converters = {
  blockToPM: (b, schema) => blockToPM(b, schema),
  inlinesToPM: (inl, schema) => inlinesToPM(inl, schema),
  pmToBlocks: (n, tight) => pmToBlocks(n, { tight }),
  pmToInlines: (n) => pmToInlines(n),
};
