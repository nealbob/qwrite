/**
 * Decoration planning: turn tracked changes (file offsets) and authorship
 * ranges into a list of plain decoration specs (PM positions). Pure: the PM
 * plugin (./plugin.ts) turns the specs into real Decorations.
 *
 * Cases
 * - Inline insertion: `inline` spec over the inserted text.
 * - Inline deletion: `widget` spec at the mapped position, showing the deleted
 *   text (markdown lightly cleaned).
 * - Whole-block insertion (the change covers all of a block's content):
 *   `node` spec with cls 'block-ins' on each of the block's top-level nodes.
 * - Whole-block deletion (deleted text holds a paragraph break and the change
 *   sits at a block boundary): `widget` spec with block: true, placed between
 *   top-level nodes.
 * - Changes inside atoms (math, citations, footnotes) or atomic blocks
 *   (tables, equations, locked source/code chunks): `node` spec with cls
 *   'modified' on the atom.
 * - Formatting-only changes (only markup changed, nothing visible): `marker`.
 * - Changes in hidden blocks (front matter, footnote/link definitions) are
 *   not placed in the page: reported in `hidden`.
 */
import type { AuthorKind, AuthorRange, Change } from '@qwrite/core/types';
import type { BlockMap, OffsetMap } from './offsets';

export type DecoSpec =
  | { t: 'inline'; from: number; to: number; change: string; kind: AuthorKind; cls: 'ins' }
  | { t: 'node'; from: number; to: number; change: string; kind: AuthorKind; cls: 'block-ins' | 'modified' }
  | { t: 'widget'; pos: number; side: number; change: string; kind: AuthorKind; text: string; block: boolean }
  | { t: 'marker'; pos: number; change: string; kind: AuthorKind };

export interface ChangePlan {
  specs: DecoSpec[];
  /** First PM position of each placed change (for navigation/scrolling), in document order. */
  anchors: Map<string, number>;
  /** Changes that could not be placed in the page, with a reason. */
  hidden: Map<string, string>;
}

const hasText = (s: string) => /\S/.test(s);

/** Markdown -> roughly what a reader sees. For deleted text shown in the page. */
export function cleanMarkdown(md: string, block = false): string {
  let s = md
    .replace(/\{>>[\s\S]*?<<\}/g, '')
    .replace(/\{==|==\}/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^:{3,}.*$/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s*\{[#.][^}]*\}/g, '')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(\*|_)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/\\([\\`*_{}[\]()#+\-.!$@~^])/g, '$1');
  if (block) {
    s = s
      .split(/\n[ \t]*\n+/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
  } else s = s.replace(/\s+/g, ' ');
  return s;
}

function nodeSpecsForBlock(bm: BlockMap, c: Change, cls: 'block-ins' | 'modified'): DecoSpec[] {
  return bm.nodes.map(({ pos, node }) => ({ t: 'node', from: pos, to: pos + node.nodeSize, change: c.id, kind: c.authorKind, cls }));
}

function hiddenReason(bm: BlockMap): string {
  const k = bm.block.kind;
  if (k === 'yaml') return 'In the document details (front matter)';
  if (k === 'footnote-def') return 'In a footnote';
  if (k === 'link-def') return 'In a link definition';
  return 'Not shown in the page';
}

function atomSpecs(c: Change, atoms: Array<{ pos: number; size: number }>, cls: 'block-ins' | 'modified' = 'modified'): DecoSpec[] {
  const seen = new Set<number>();
  const out: DecoSpec[] = [];
  for (const a of atoms) {
    if (seen.has(a.pos)) continue;
    seen.add(a.pos);
    out.push({ t: 'node', from: a.pos, to: a.pos + a.size, change: c.id, kind: c.authorKind, cls });
  }
  return out;
}

/** Plan the inserted part of a change within one block. */
function planInsertInBlock(map: OffsetMap, bm: BlockMap, c: Change, s: number, e: number, text: string, out: DecoSpec[]): boolean {
  const seg = text.slice(s, e);
  if (!hasText(seg)) return true;
  if (s <= bm.contentStart && e >= bm.contentEnd) {
    out.push(...nodeSpecsForBlock(bm, c, 'block-ins'));
    return true;
  }
  if (bm.atomic) {
    out.push(...nodeSpecsForBlock(bm, c, 'modified'));
    return true;
  }
  // Atoms touched by the range.
  const atoms = bm.atomRegions.filter((r) => r.from < e && r.to > s);
  // Visible characters in the range (outside atom regions).
  let from = -1;
  let to = -1;
  for (let off = s; off < e; off++) {
    if (atoms.some((r) => off >= r.from && off < r.to)) continue;
    const p = bm.charPos[off - bm.block.start];
    if (p < 0) continue;
    if (from < 0) from = p;
    to = p + 1;
  }
  const before = out.length;
  // An atom fully inside the insertion is inserted text, not "modified".
  const inner = atoms.filter((r) => r.from >= s && r.to <= e);
  const touched = atoms.filter((r) => !(r.from >= s && r.to <= e));
  if (from >= 0) {
    let f = from;
    let t = to;
    for (const r of inner)
      for (const a of r.atoms) {
        f = Math.min(f, a.pos);
        t = Math.max(t, a.pos + a.size);
      }
    out.push({ t: 'inline', from: f, to: t, change: c.id, kind: c.authorKind, cls: 'ins' });
  } else if (inner.length) {
    // Atoms inserted whole (e.g. a new citation): shown as inserted.
    out.push(...atomSpecs(c, inner.flatMap((r) => r.atoms), 'block-ins'));
  }
  if (touched.length) out.push(...atomSpecs(c, touched.flatMap((r) => r.atoms)));
  if (out.length === before) {
    const pos = map.startPos(s);
    if (pos != null) out.push({ t: 'marker', pos, change: c.id, kind: c.authorKind });
  }
  return true;
}

/** Plan one change. Returns false if nothing could be placed. */
function planChange(map: OffsetMap, c: Change, text: string, out: DecoSpec[], hidden: Map<string, string>): void {
  const before = out.length;
  let hiddenWhy: string | null = null;

  // --- inserted part
  if (c.curEnd > c.curStart) {
    for (const bm of map.blocks) {
      const b = bm.block;
      if (b.end <= c.curStart || b.start >= c.curEnd) continue;
      const s = Math.max(c.curStart, b.start);
      const e = Math.min(c.curEnd, b.end);
      if (!hasText(text.slice(s, e))) continue;
      if (bm.from < 0) {
        hiddenWhy = hiddenReason(bm);
        continue;
      }
      planInsertInBlock(map, bm, c, s, e, text, out);
    }
  }

  // --- deleted part
  if (hasText(c.deleted)) {
    const at = c.curStart;
    // The block the deletion sits in: the one containing `at`, or for a
    // deletion at the very end of the file, the last block.
    const bm = map.blockAt(at) ?? map.blockAt(at - 1);
    const trimmed = c.deleted.trim();
    const blockLevel = /\n[ \t]*\n/.test(trimmed) || /\n[ \t]*\n\s*$/.test(c.deleted) || /^\s*\n[ \t]*\n/.test(c.deleted);
    if (!bm) {
      // nothing to anchor to
    } else if (bm.from < 0) {
      hiddenWhy = hiddenReason(bm);
    } else if (blockLevel && at <= bm.contentStart) {
      out.push({ t: 'widget', pos: bm.from, side: -1, change: c.id, kind: c.authorKind, text: cleanMarkdown(c.deleted, true), block: true });
    } else if (blockLevel && at >= bm.contentEnd) {
      out.push({ t: 'widget', pos: bm.to, side: 1, change: c.id, kind: c.authorKind, text: cleanMarkdown(c.deleted, true), block: true });
    } else if (bm.atomic) {
      if (!out.slice(before).some((x) => x.t === 'node')) out.push(...nodeSpecsForBlock(bm, c, 'modified'));
    } else {
      const region = map.atomAt(at);
      const insideAtom = region && at > region.from && at < region.to;
      const delEndsInAtom = region && at === region.from && c.kind !== 'delete' && c.curEnd <= region.to;
      if (insideAtom || delEndsInAtom) {
        if (!out.slice(before).some((x) => x.t === 'node' && x.cls === 'modified')) out.push(...atomSpecs(c, region!.atoms));
      } else {
        const pos = at >= bm.contentEnd ? map.endPos(at) : map.startPos(at);
        if (pos != null) {
          const shown = cleanMarkdown(c.deleted);
          out.push({ t: 'widget', pos, side: -1, change: c.id, kind: c.authorKind, text: shown.trim() ? shown : c.deleted.trim(), block: false });
        }
      }
    }
  }

  if (out.length === before && hiddenWhy) hidden.set(c.id, hiddenWhy);
}

function specPos(s: DecoSpec): number {
  return s.t === 'widget' || s.t === 'marker' ? s.pos : s.from;
}

/** Plan decorations for all changes against the current file `text`. */
export function planChanges(map: OffsetMap, changes: Change[], text: string): ChangePlan {
  const specs: DecoSpec[] = [];
  const hidden = new Map<string, string>();
  for (const c of changes) planChange(map, c, text, specs, hidden);
  const anchors = new Map<string, number>();
  for (const s of specs) {
    const p = specPos(s);
    const cur = anchors.get(s.change);
    if (cur === undefined || p < cur) anchors.set(s.change, p);
  }
  return { specs, anchors, hidden };
}

export interface AuthorSpec {
  from: number;
  to: number;
  kind: AuthorKind;
  author: string;
}

/** Authorship tints: each `AuthorRange` (word-level blame from the server) mapped into the page. */
export function planAuthorship(map: OffsetMap, ranges: AuthorRange[]): AuthorSpec[] {
  const out: AuthorSpec[] = [];
  for (const r of ranges) {
    for (const bm of map.blocks) {
      const b = bm.block;
      if (bm.from < 0 || b.end <= r.start || b.start >= r.end) continue;
      const s = Math.max(r.start, b.start);
      const e = Math.min(r.end, b.end);
      let from = -1;
      let to = -1;
      for (let off = s; off < e; off++) {
        const p = bm.charPos[off - b.start];
        if (p < 0) continue;
        if (from < 0) from = p;
        to = p + 1;
      }
      for (const reg of bm.atomRegions) {
        if (reg.from >= s && reg.to <= e)
          for (const a of reg.atoms) {
            from = from < 0 ? a.pos : Math.min(from, a.pos);
            to = Math.max(to, a.pos + a.size);
          }
      }
      if (from >= 0 && to > from) out.push({ from, to, kind: r.authorKind, author: r.author });
    }
  }
  return out;
}
