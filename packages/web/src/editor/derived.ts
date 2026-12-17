/**
 * Things computed from the document for display: cross-reference numbers,
 * the outline, footnote order and the citations to format. Pure; no DOM.
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import type { PandocInline } from '@qwrite/core/types';
import { citeRawText } from './schema';
import { stringify } from '../pandoc/text';
import { qwTableLabel } from '../table/pandoc';

export type XrefKind = 'fig' | 'tbl' | 'eq' | 'sec' | 'lst';
export const XREF_PREFIXES: XrefKind[] = ['fig', 'tbl', 'sec', 'eq', 'lst'];
export const XREF_NAMES: Record<XrefKind, string> = {
  fig: 'Figure',
  tbl: 'Table',
  eq: 'Equation',
  sec: 'Section',
  lst: 'Listing',
};

export interface XrefTarget {
  label: string;
  kind: XrefKind;
  /** Display number, e.g. '2' or '1.3'. */
  number: string;
  /** Position of the target node. */
  pos: number;
  /** Short description (caption or heading text) for pickers. */
  text: string;
}

/** A section target with no number (an unnumbered heading): a `@sec-` reference to it cannot show "Section N". */
export function isUnnumberedSec(t: XrefTarget | undefined): boolean {
  return !!t && t.kind === 'sec' && !t.number;
}

/**
 * The heading label an internal link's href points at: `#sec-x`, and the wrong forms AIs write,
 * `sec:x` and `sec-x`. Null when no heading in `labels` has that id.
 */
export function secHrefLabel(href: string, labels: { has(label: string): boolean }): string | null {
  const m = /^#?sec[-:](.+)$/.exec(href.trim());
  if (!m) return null;
  const label = `sec-${m[1]}`;
  return labels.has(label) ? label : null;
}

export interface OutlineItem {
  level: number;
  text: string;
  pos: number;
  number: string;
}

export interface Derived {
  xrefs: Record<string, XrefTarget>;
  outline: OutlineItem[];
  /** Positions of footnote nodes in document order. */
  footnotes: number[];
  /** Raw citation strings of non-cross-reference cites, unique, in order. */
  citeRaws: string[];
  /** Position of the first `::: {#refs}` div (refsBlock, or a div with id refs), else null. */
  refsPos: number | null;
  /** Level of the heading generated above the reference list; null when the writer put a heading right before it. */
  refsLevel: number | null;
  /** Position of the first `::: {.toc-here}` div (the placed table of contents), else null. */
  tocPos: number | null;
}

export function xrefKind(key: string): XrefKind | null {
  const m = /^(fig|tbl|sec|eq|lst)-/.exec(key);
  return m ? (m[1] as XrefKind) : null;
}

export interface CiteData {
  citations: Array<{
    citationId: string;
    citationPrefix: PandocInline[];
    citationSuffix: PandocInline[];
    citationMode: { t: string };
    citationNoteNum: number;
    citationHash: number;
  }>;
  inlines: PandocInline[];
}

export function citeData(data: any): CiteData {
  return { citations: data?.[0] ?? [], inlines: data?.[1] ?? [] };
}

/** A cite is a cross-reference iff all its keys have a cross-reference prefix. */
export function isXrefCite(data: any): boolean {
  const cs = citeData(data).citations;
  return cs.length > 0 && cs.every((c) => xrefKind(c.citationId) !== null);
}

const TBL_LABEL_RE = /\{#(tbl-[^}\s]+)\}\s*$/;

/** Label of a Pandoc Table: its id, or a trailing {#tbl-x} in the caption (Quarto). */
export function tableLabel(json: any): string | null {
  const id = json?.c?.[0]?.[0];
  if (id) return id;
  const cap = json?.c?.[1]?.[1] ?? [];
  const last = cap[cap.length - 1];
  const inl: PandocInline[] = last?.c ?? [];
  const m = TBL_LABEL_RE.exec(stringify(inl));
  return m ? m[1] : null;
}

export function computeDerived(doc: PMNode): Derived {
  const xrefs: Record<string, XrefTarget> = {};
  const outline: OutlineItem[] = [];
  const footnotes: number[] = [];
  const citeRaws: string[] = [];
  let refsPos: number | null = null;
  let tocPos: number | null = null;
  const seenRaw = new Set<string>();
  const counters: Record<XrefKind, number> = { fig: 0, tbl: 0, eq: 0, sec: 0, lst: 0 };
  const sec = [0, 0, 0, 0, 0, 0];

  const add = (label: string | null | undefined, kind: XrefKind, pos: number, text: string, number?: string) => {
    if (!label || xrefKind(label) !== kind || xrefs[label]) return;
    xrefs[label] = { label, kind, pos, text, number: number ?? String(++counters[kind]) };
  };

  doc.descendants((node, pos) => {
    const name = node.type.name;
    const a = node.attrs;
    switch (name) {
      case 'heading': {
        const unnumbered = a.pattr?.[1]?.includes('unnumbered') || a.pattr?.[1]?.includes('-');
        let number = '';
        if (!unnumbered) {
          sec[a.level - 1]++;
          for (let i = a.level; i < sec.length; i++) sec[i] = 0;
          number = sec.slice(0, a.level).join('.').replace(/^(0\.)+/, '');
        }
        // textContent skips atoms: keep shortcodes as written, for display to resolve (resolveMetaFields).
        const text = node.textBetween(0, node.content.size, '', (leaf) => (leaf.type.name === 'shortcode' ? leaf.attrs.text : ''));
        outline.push({ level: a.level, text, pos, number });
        if (!a.autoId) add(a.pattr?.[0], 'sec', pos, text, number);
        break;
      }
      case 'figure':
        add(a.pattr?.[0], 'fig', pos, node.textContent);
        break;
      case 'refsBlock':
        if (refsPos === null) refsPos = pos;
        break;
      case 'tocBlock':
        if (tocPos === null) tocPos = pos;
        break;
      case 'div':
      case 'callout': {
        const id = a.pattr?.[0] as string;
        if (id === 'refs' && refsPos === null) refsPos = pos;
        if (tocPos === null && (a.pattr?.[1] as string[] | undefined)?.includes('toc-here')) tocPos = pos;
        const k = id ? xrefKind(id) : null;
        if (k === 'fig' || k === 'tbl') add(id, k, pos, node.textContent.slice(0, 80));
        break;
      }
      case 'qwTable':
        add(qwTableLabel(node), 'tbl', pos, node.firstChild?.type.name === 'tableCaption' ? node.firstChild.textContent : '');
        break;
      case 'tableBlock':
        add(tableLabel(a.json), 'tbl', pos, stringify(a.json?.c?.[1]?.[1]?.[0]?.c ?? []).replace(TBL_LABEL_RE, '').trim());
        break;
      case 'equation':
        add(a.label, 'eq', pos, a.tex);
        break;
      case 'codeBlock':
        add(a.pattr?.[0], 'lst', pos, node.textContent.split('\n')[0]);
        break;
      case 'footnote':
        footnotes.push(pos);
        break;
      case 'cite':
        if (!isXrefCite(a.data)) {
          const raw = citeRawText(a.data);
          if (raw && !seenRaw.has(raw)) {
            seenRaw.add(raw);
            citeRaws.push(raw);
          }
        }
        break;
    }
    return true;
  });
  return { xrefs, outline, footnotes, citeRaws, refsPos, refsLevel: refsHeadingLevel(doc, refsPos, outline), tocPos };
}

/** The last child of `parent` before index `end` that is not an empty paragraph. */
function lastContent(parent: PMNode, end: number): PMNode | null {
  for (let i = end - 1; i >= 0; i--) {
    const n = parent.child(i);
    if (!(n.type.name === 'paragraph' && n.content.size === 0)) return n;
  }
  return null;
}

/**
 * The reference list's own heading, as the exports print it (server: refsList.ts): at the document's top
 * heading level, unless a heading stands right before the list (before its div, or last inside it).
 */
function refsHeadingLevel(doc: PMNode, refsPos: number | null, outline: OutlineItem[]): number | null {
  let before: PMNode | null = null;
  if (refsPos === null) before = lastContent(doc, doc.childCount);
  else {
    const node = doc.nodeAt(refsPos);
    before = node && !node.isAtom ? lastContent(node, node.childCount) : null;
    const $pos = doc.resolve(refsPos);
    for (let d = $pos.depth; !before && d >= 0; d--) before = lastContent($pos.node(d), $pos.index(d));
  }
  if (before?.type.name === 'heading') return null;
  return outline.length ? Math.min(...outline.map((h) => h.level)) : 1;
}

/** Display text of a cross-reference cite, e.g. 'Figure 2' or 'Figures 1, 2'. */
export function xrefText(data: any, xrefs: Record<string, XrefTarget>): { text: string; missing: string[] } {
  const { citations } = citeData(data);
  const missing: string[] = [];
  const parts = citations.map((c, i) => {
    const t = xrefs[c.citationId];
    const kind = xrefKind(c.citationId)!;
    if (!t) missing.push(c.citationId);
    // An unnumbered heading has no number to show: its text stands in.
    if (t && isUnnumberedSec(t) && t.text) return t.text + stringify(c.citationSuffix);
    const num = t ? (kind === 'eq' ? t.number : t.number) : '?' + c.citationId;
    const prefix = stringify(c.citationPrefix).trim();
    const suffix = stringify(c.citationSuffix);
    const suppress = c.citationMode?.t === 'SuppressAuthor';
    let s: string;
    if (suppress) s = num;
    else if (prefix) s = `${prefix} ${num}`;
    else s = i === 0 || xrefKind(citations[i - 1].citationId) !== kind ? `${XREF_NAMES[kind]} ${num}` : num;
    return s + suffix;
  });
  return { text: parts.join(', '), missing };
}
