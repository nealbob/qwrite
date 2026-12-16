/**
 * Whole-document conversion and the keep/edited/new bookkeeping.
 *
 * Model
 * -----
 * Every top-level PM node carries an `origin` attr: the id of the source
 * block (DocBlock) it was loaded from, or null for new content. A source
 * block with N Pandoc blocks becomes N consecutive top-level nodes. The
 * Bookkeeping remembers, per block id, the nodes as loaded (the snapshot).
 *
 * Save rules (fromPM)
 * -------------------
 * - Consecutive top-level nodes with the same origin form a group.
 * - A block is `{keep}` iff it appears as exactly one group, and that group is
 *   node-for-node equal to its snapshot, where equal means "converts to the
 *   same Pandoc AST" (so bookkeeping attrs and UI-only attrs never matter).
 * - Otherwise the first group of an origin is `{ast, origin}`; any later group
 *   with the same origin (copy, drag-duplicate) is new content `{ast}`.
 *   So `keep` is never emitted twice for one id.
 * - Nodes without a (known) origin are new content; consecutive ones are sent
 *   as one `{ast}` item. Empty paragraphs persist as blank-line markers
 *   (`Para [Str "\u00a0"]`), except a lone empty paragraph in an empty document.
 * - Blocks absent from the doc are deleted (not mentioned).
 * - Hidden blocks — those with `ast: []` (YAML front matter, footnote and link
 *   definitions) — have no nodes. Each is always `{keep}` and is placed right
 *   after the nearest preceding block (in original order) that is still
 *   present; if none precedes it (e.g. the YAML block, or everything before it
 *   was deleted) it goes at the start, in original order.
 * - Locked blocks (`ast: null`) are a single atom `lockedBlock` node: `{keep}`
 *   while present; if the user deletes the node the block is deleted.
 */
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import type { DocBlock, PandocBlock, SaveItem } from '@qwrite/core/types';
import { blockToPM, isPageBreakInlines, pmToBlocks } from './blocks';

export interface Bookkeeping {
  /** The blocks of the payload the snapshots came from, in file order. */
  blocks: DocBlock[];
  /** Loaded top-level nodes per block id. */
  snapshots: Map<string, PMNode[]>;
}

export function isHidden(b: DocBlock): boolean {
  return Array.isArray(b.ast) && b.ast.length === 0;
}

/**
 * A fenced code block (e.g. a Quarto chunk ```{r}) that Pandoc did not parse
 * as a CodeBlock. Editing it as text would corrupt it, so it is shown locked.
 */
export function isMisparsedCode(b: DocBlock): boolean {
  return b.kind === 'code' && !!b.ast && !b.ast.every((x) => x.t === 'CodeBlock');
}

/** Top-level nodes for one source block, each tagged with the block id. */
export function blockNodes(b: DocBlock, schema: Schema): PMNode[] {
  if (b.ast === null || isMisparsedCode(b)) return [schema.nodes.lockedBlock.create({ source: b.source, origin: b.id })];
  return b.ast.map((pb) => {
    const n = blockToPM(pb, schema);
    return n.type.create({ ...n.attrs, origin: b.id }, n.content, n.marks);
  });
}

/** DocBlocks -> PM doc. Hidden blocks produce no nodes. */
export function toPM(blocks: DocBlock[], schema: Schema): PMNode {
  const nodes: PMNode[] = [];
  for (const b of blocks) nodes.push(...blockNodes(b, schema));
  if (!nodes.length) nodes.push(schema.nodes.paragraph.create());
  return schema.nodes.doc.create(null, nodes);
}

/** Snapshot the top-level nodes of `doc` by origin (doc should be freshly loaded from `blocks`). */
export function buildBookkeeping(doc: PMNode, blocks: DocBlock[]): Bookkeeping {
  const snapshots = new Map<string, PMNode[]>();
  doc.forEach((n) => {
    const o = n.attrs.origin as string | null;
    if (!o) return;
    const arr = snapshots.get(o);
    if (arr) arr.push(n);
    else snapshots.set(o, [n]);
  });
  return { blocks, snapshots };
}

function attrsEqualIgnoringOrigin(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  for (const k of Object.keys(a)) {
    if (k === 'origin') continue;
    if (a[k] === b[k]) continue;
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) return false;
  }
  return true;
}

/** Structural equality, ignoring `origin` attrs at every depth. */
export function eqIgnoringOrigin(a: PMNode, b: PMNode): boolean {
  if (a === b) return true;
  if (a.type !== b.type) return false;
  if (a.isText) return a.text === b.text && sameMarks(a, b);
  if (!attrsEqualIgnoringOrigin(a.attrs, b.attrs) || !sameMarks(a, b)) return false;
  if (a.childCount !== b.childCount) return false;
  for (let i = 0; i < a.childCount; i++) if (!eqIgnoringOrigin(a.child(i), b.child(i))) return false;
  return true;
}

function sameMarks(a: PMNode, b: PMNode): boolean {
  if (a.marks.length !== b.marks.length) return false;
  return a.marks.every((m, i) => m.eq(b.marks[i]));
}

const astKeys = new WeakMap<PMNode, string>();

const EDGE_SPACE = new Set(['Space', 'SoftBreak']);

/**
 * Normalise details that never reach the markdown Pandoc writes: leading and
 * trailing spaces of a paragraph/heading, and the citation note numbers and
 * hashes that Pandoc's reader assigns by position.
 */
function normalizeForKey(x: unknown, inlineList = false): unknown {
  if (Array.isArray(x)) {
    let arr = x.map((v) => normalizeForKey(v));
    if (inlineList) {
      let s = 0;
      let e = arr.length;
      while (s < e && EDGE_SPACE.has((arr[s] as any)?.t)) s++;
      while (e > s && EDGE_SPACE.has((arr[e - 1] as any)?.t)) e--;
      arr = arr.slice(s, e);
    }
    return arr;
  }
  if (x && typeof x === 'object') {
    const o = x as Record<string, any>;
    if ('citationId' in o) return { ...o, citationNoteNum: 0, citationHash: 0, citationPrefix: normalizeForKey(o.citationPrefix), citationSuffix: normalizeForKey(o.citationSuffix) };
    if (o.t === 'Para' || o.t === 'Plain') {
      if (o.t === 'Para' && Array.isArray(o.c) && isPageBreakInlines(o.c)) return { t: 'Para', c: [{ t: 'PageBreak' }] };
      return { t: o.t, c: normalizeForKey(o.c, true) };
    }
    if (o.t === 'Header') return { t: o.t, c: [o.c[0], o.c[1], normalizeForKey(o.c[2], true)] };
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o)) out[k] = normalizeForKey(o[k]);
    return out;
  }
  return x;
}

/**
 * The serialised, normalised Pandoc AST of one top-level node (cached; nodes
 * are immutable). Two nodes with equal keys save to the same markdown, so
 * this is the equality used for `keep` decisions and for aligning with the
 * server (so e.g. a trailing space the user just typed is not "corrected"
 * under their cursor after a save).
 */
export function astKey(n: PMNode): string {
  let k = astKeys.get(n);
  if (k === undefined) {
    k = n.type.name === 'lockedBlock' ? `locked:${n.attrs.source}` : JSON.stringify(normalizeForKey(pmToBlocks(n, { preserveBlank: true })));
    astKeys.set(n, k);
  }
  return k;
}

export function sameAst(a: PMNode, b: PMNode): boolean {
  return a === b || astKey(a) === astKey(b);
}

/** Pandoc blocks for a list of top-level nodes. */
export function nodesToAst(nodes: readonly PMNode[], preserveBlank = true): PandocBlock[] {
  const out: PandocBlock[] = [];
  for (const n of nodes) out.push(...pmToBlocks(n, { preserveBlank }));
  return out;
}

/** Forced conversion of the whole doc to Pandoc blocks (ignores bookkeeping). */
export function docToAst(doc: PMNode): PandocBlock[] {
  const nodes: PMNode[] = [];
  doc.forEach((n) => nodes.push(n));
  const emptyDoc = nodes.length === 1 && nodes[0].type.name === 'paragraph' && nodes[0].childCount === 0 && !nodes[0].attrs.origin;
  return nodesToAst(nodes, !emptyDoc);
}

interface Group {
  origin: string | null;
  nodes: PMNode[];
}

/** Group consecutive top-level nodes by known origin. */
export function groupNodes(doc: PMNode, known: (id: string) => boolean): Group[] {
  const groups: Group[] = [];
  doc.forEach((n) => {
    const raw = n.attrs.origin as string | null;
    const origin = raw && known(raw) ? raw : null;
    const last = groups[groups.length - 1];
    if (last && last.origin === origin) last.nodes.push(n);
    else groups.push({ origin, nodes: [n] });
  });
  return groups;
}

/** PM doc -> ordered SaveItems (see the rules at the top of this file). */
export function fromPM(doc: PMNode, bk: Bookkeeping): SaveItem[] {
  const byId = new Map(bk.blocks.map((b) => [b.id, b]));
  const groups = groupNodes(doc, (id) => {
    const b = byId.get(id);
    return !!b && !isHidden(b);
  });
  const count = new Map<string, number>();
  for (const g of groups) if (g.origin) count.set(g.origin, (count.get(g.origin) ?? 0) + 1);

  const items: Array<{ item: SaveItem; origin?: string }> = [];
  const seen = new Set<string>();
  const pushNew = (ast: PandocBlock[]) => {
    if (!ast.length) return;
    const last = items[items.length - 1];
    if (last && 'ast' in last.item && !last.item.origin && last.origin === undefined) last.item.ast.push(...ast);
    else items.push({ item: { ast } });
  };

  const emptyDoc =
    doc.childCount === 1 && doc.firstChild!.type.name === 'paragraph' && doc.firstChild!.childCount === 0 && !doc.firstChild!.attrs.origin;

  for (const g of groups) {
    if (!g.origin || seen.has(g.origin)) {
      pushNew(nodesToAst(g.nodes, !emptyDoc));
      continue;
    }
    const id = g.origin;
    seen.add(id);
    const block = byId.get(id)!;
    const snap = bk.snapshots.get(id);
    const unchanged =
      count.get(id) === 1 &&
      (block.ast === null
        ? g.nodes.length === 1 && g.nodes[0].type.name === 'lockedBlock'
        : !!snap && snap.length === g.nodes.length && g.nodes.every((n, i) => sameAst(n, snap[i])));
    if (unchanged) {
      items.push({ item: { keep: id }, origin: id });
      continue;
    }
    const ast = nodesToAst(g.nodes, !emptyDoc);
    if (ast.length) items.push({ item: { ast, origin: id }, origin: id });
  }

  // Place hidden blocks after their nearest present predecessor.
  const present = new Set(items.map((i) => i.origin).filter((o): o is string => !!o));
  const atStart: string[] = [];
  const after = new Map<string, string[]>();
  let lastPresent: string | null = null;
  for (const b of bk.blocks) {
    if (isHidden(b)) {
      if (lastPresent) {
        const arr = after.get(lastPresent) ?? [];
        arr.push(b.id);
        after.set(lastPresent, arr);
      } else atStart.push(b.id);
    } else if (present.has(b.id)) lastPresent = b.id;
  }
  const out: SaveItem[] = atStart.map((id) => ({ keep: id }));
  for (const { item, origin } of items) {
    out.push(item);
    if (origin) for (const id of after.get(origin) ?? []) out.push({ keep: id });
  }
  return out;
}

/** True if a save would only write `keep` items (nothing to save). */
export function isAllKeep(items: SaveItem[], bk: Bookkeeping): boolean {
  if (items.length !== bk.blocks.length) return false;
  return items.every((it, i) => 'keep' in it && it.keep === bk.blocks[i].id);
}
