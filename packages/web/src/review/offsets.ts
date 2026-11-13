/**
 * Map character offsets in the .qmd file to ProseMirror positions.
 *
 * Every top-level PM node carries the id of the source block it was loaded
 * from (see pandoc/doc.ts), and every source block knows its `start`/`end`
 * offsets in the file. Within one block we align the block's markdown source
 * with the text the editor shows for it: both are tokenised (words,
 * whitespace, single punctuation characters) and diffed; tokens present in
 * both are matched character for character. Markup that the editor does not
 * show (`*`, `#`, `{==`, list markers, comment bodies...) simply stays
 * unmatched. Inline atoms (math, citations, footnotes...) and block atoms
 * (tables, equations, locked source) appear in the editor text as a single
 * placeholder character; the unmatched source next to that placeholder is
 * the atom's source ("atom region"), so a change there decorates the atom.
 *
 * Pure: no DOM. Works on any PM doc whose top-level nodes carry `origin`.
 */
import type { Node as PMNode } from '@tiptap/pm/model';
import type { DocBlock } from '@qwrite/core/types';
import { diffTokens, tokenize } from '@qwrite/core';

/** Placeholder for an atom in the editor-side text. */
const ATOM = '￼';

export interface AtomRegion {
  /** Source offsets (file offsets) of the atom's markup. */
  from: number;
  to: number;
  /** PM positions of the atom nodes (one region may cover several). */
  atoms: Array<{ pos: number; size: number; block: boolean }>;
}

export interface BlockMap {
  block: DocBlock;
  /** PM range covering the block's top-level nodes (none if hidden/deleted). */
  from: number;
  to: number;
  nodes: Array<{ pos: number; node: PMNode }>;
  /** True if every top-level node of the block is an atom (table, equation, locked source...). */
  atomic: boolean;
  /** Per source character (index relative to block.start): PM position, or -1. */
  charPos: Int32Array;
  atomRegions: AtomRegion[];
  /** File offsets of the first and last non-whitespace source character (+1). */
  contentStart: number;
  contentEnd: number;
}

export interface OffsetMap {
  blocks: BlockMap[];
  byId: Map<string, BlockMap>;
  /** The block containing file offset `off` (blocks tile the file). */
  blockAt(off: number): BlockMap | undefined;
  /** PM position for a range start at `off` (first visible char at or after it, within the block). */
  startPos(off: number): number | null;
  /** PM position for a range end at `off` (just after the last visible char before it, within the block). */
  endPos(off: number): number | null;
  /** The atom region containing `off` (strictly inside, or at its start), if any. */
  atomAt(off: number): AtomRegion | undefined;
}

interface Unit {
  ch: string;
  pos: number;
  atom?: { pos: number; size: number; block: boolean };
}

/** The editor-side text of a run of top-level nodes, one unit per UTF-16 code unit. */
export function nodeUnits(nodes: Array<{ pos: number; node: PMNode }>): Unit[] {
  const out: Unit[] = [];
  const sep = (pos: number) => {
    if (out.length && out[out.length - 1].ch !== '\n') out.push({ ch: '\n', pos });
  };
  const visit = (n: PMNode, pos: number): boolean => {
    if (n.isText) {
      const t = n.text ?? '';
      for (let i = 0; i < t.length; i++) out.push({ ch: t[i], pos: pos + i });
      return false;
    }
    if (n.type.name === 'hardBreak') {
      out.push({ ch: '\n', pos });
      return false;
    }
    if (n.isAtom || n.isLeaf) {
      if (n.isBlock) sep(pos);
      out.push({ ch: ATOM, pos, atom: { pos, size: n.nodeSize, block: n.isBlock } });
      if (n.isBlock) sep(pos + n.nodeSize);
      return false;
    }
    if (n.isTextblock) sep(pos + 1);
    n.forEach((child, off) => visit(child, pos + 1 + off));
    if (n.isBlock) sep(pos + n.nodeSize - 1);
    return false;
  };
  for (const { pos, node } of nodes) visit(node, pos);
  return out;
}

const isWs = (t: string) => /^\s+$/.test(t);
const key = (t: string) => (isWs(t) ? ' ' : t);

/** Source spans that are never shown in the editor: comment entries {>>...<<}. */
function hiddenSpans(src: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const re = /\{>>[\s\S]*?<<\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) out.push([m.index, m.index + m[0].length]);
  return out;
}

/** Align one block's source with its editor text. */
export function mapBlock(block: DocBlock, nodes: Array<{ pos: number; node: PMNode }>): BlockMap {
  const src = block.source;
  const charPos = new Int32Array(src.length).fill(-1);
  const atomRegions: AtomRegion[] = [];
  const lead = src.length - src.trimStart().length;
  const trail = src.trimEnd().length;
  const bm: BlockMap = {
    block,
    from: nodes.length ? nodes[0].pos : -1,
    to: nodes.length ? nodes[nodes.length - 1].pos + nodes[nodes.length - 1].node.nodeSize : -1,
    nodes,
    atomic: nodes.length > 0 && nodes.every((n) => n.node.isAtom),
    charPos,
    atomRegions,
    contentStart: block.start + Math.min(lead, trail),
    contentEnd: block.start + trail,
  };
  if (!nodes.length) return bm;

  const units = nodeUnits(nodes);
  const pmText = units.map((u) => u.ch).join('');

  // Source tokens; comment entries are replaced by one opaque token each so
  // that words in comment bodies never align with page text.
  const srcToks: Array<{ text: string; at: number; opaque?: boolean }> = [];
  let at = 0;
  const pushText = (s: string) => {
    for (const t of tokenize(s)) {
      srcToks.push({ text: t, at });
      at += t.length;
    }
  };
  for (const [s, e] of hiddenSpans(src)) {
    pushText(src.slice(at, s));
    srcToks.push({ text: src.slice(s, e), at: s, opaque: true });
    at = e;
  }
  pushText(src.slice(at));

  const pmToks: Array<{ text: string; at: number }> = [];
  let p = 0;
  for (const t of tokenize(pmText)) {
    pmToks.push({ text: t, at: p });
    p += t.length;
  }

  const aKeys = srcToks.map((t, i) => (t.opaque ? `\u0000opaque${i}` : key(t.text)));
  const bKeys = pmToks.map((t) => key(t.text));
  const runs = diffTokens(aKeys, bKeys);

  let i = 0; // src token index
  let j = 0; // pm token index
  let pendingDel: [number, number] | null = null; // src token range
  let pendingIns: [number, number] | null = null; // pm token range
  const flush = () => {
    if (pendingDel && pendingIns) {
      const atoms: AtomRegion['atoms'] = [];
      for (let k = pendingIns[0]; k < pendingIns[1]; k++) {
        const tk = pmToks[k];
        for (let c = 0; c < tk.text.length; c++) {
          const u = units[tk.at + c];
          if (u?.atom) atoms.push(u.atom);
        }
      }
      if (atoms.length) {
        const from = srcToks[pendingDel[0]].at;
        const last = srcToks[pendingDel[1] - 1];
        atomRegions.push({ from: block.start + from, to: block.start + last.at + last.text.length, atoms });
      }
    }
    pendingDel = null;
    pendingIns = null;
  };
  for (const r of runs) {
    const n = r.tokens.length;
    if (r.op === 'same') {
      flush();
      for (let k = 0; k < n; k++) {
        const a = srcToks[i + k];
        const b = pmToks[j + k];
        if (a.text.length === b.text.length) for (let c = 0; c < a.text.length; c++) charPos[a.at + c] = units[b.at + c].pos;
        else for (let c = 0; c < a.text.length; c++) charPos[a.at + c] = units[b.at + Math.min(c, b.text.length - 1)].pos;
      }
      i += n;
      j += n;
    } else if (r.op === 'del') {
      pendingDel = pendingDel ? [pendingDel[0], i + n] : [i, i + n];
      i += n;
      if (pendingIns) flush();
    } else {
      pendingIns = pendingIns ? [pendingIns[0], j + n] : [j, j + n];
      j += n;
      if (pendingDel) flush();
    }
  }
  flush();

  // A lone atom whose source was matched as nothing at all (e.g. the whole
  // block is one table): treat the whole block content as its region.
  if (bm.atomic && !atomRegions.length) {
    atomRegions.push({
      from: bm.contentStart,
      to: bm.contentEnd,
      atoms: nodes.map((n) => ({ pos: n.pos, size: n.node.nodeSize, block: true })),
    });
  }
  return bm;
}

/** Top-level node runs per origin (first run only). */
export function originRuns(doc: PMNode): Map<string, Array<{ pos: number; node: PMNode }>> {
  const runs = new Map<string, Array<{ pos: number; node: PMNode }>>();
  let prev: string | null = null;
  const closed = new Set<string>();
  doc.forEach((node, pos) => {
    const o = (node.attrs.origin as string | null) ?? null;
    if (prev && prev !== o) closed.add(prev);
    prev = o;
    if (!o || closed.has(o)) return;
    const arr = runs.get(o);
    if (arr) arr.push({ pos, node });
    else runs.set(o, [{ pos, node }]);
  });
  return runs;
}

export function buildOffsetMap(doc: PMNode, blocks: DocBlock[]): OffsetMap {
  const runs = originRuns(doc);
  const maps = blocks.map((b) => mapBlock(b, runs.get(b.id) ?? []));
  const byId = new Map(maps.map((m) => [m.block.id, m]));

  const blockAt = (off: number): BlockMap | undefined => {
    let lo = 0;
    let hi = maps.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const b = maps[mid].block;
      if (off < b.start) hi = mid - 1;
      else if (off >= b.end) lo = mid + 1;
      else return maps[mid];
    }
    // Offset at the very end of the file: the last block.
    return off === maps[maps.length - 1]?.block.end ? maps[maps.length - 1] : undefined;
  };

  const startPos = (off: number): number | null => {
    const bm = blockAt(off);
    if (!bm || bm.from < 0) return null;
    const rel = off - bm.block.start;
    for (let k = Math.max(0, rel); k < bm.charPos.length; k++) if (bm.charPos[k] >= 0) return bm.charPos[k];
    for (let k = Math.min(rel, bm.charPos.length) - 1; k >= 0; k--) if (bm.charPos[k] >= 0) return bm.charPos[k] + 1;
    return bm.from;
  };

  const endPos = (off: number): number | null => {
    const bm = blockAt(off > 0 ? off - 1 : off);
    if (!bm || bm.from < 0) return null;
    const rel = off - bm.block.start;
    for (let k = Math.min(rel, bm.charPos.length) - 1; k >= 0; k--) if (bm.charPos[k] >= 0) return bm.charPos[k] + 1;
    for (let k = Math.max(0, rel); k < bm.charPos.length; k++) if (bm.charPos[k] >= 0) return bm.charPos[k];
    return bm.to;
  };

  const atomAt = (off: number): AtomRegion | undefined => {
    const bm = blockAt(off);
    return bm?.atomRegions.find((r) => off >= r.from && off < r.to);
  };

  return { blocks: maps, byId, blockAt, startPos, endPos, atomAt };
}
