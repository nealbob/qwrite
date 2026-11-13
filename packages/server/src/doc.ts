import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import YAML from 'yaml';
import {
  addComment,
  COMMENT_SPAN_ATTR,
  COMMENT_SPAN_CLASS,
  formatThread,
  hashText,
  merge3,
  parseComments,
  reconcile,
  replyComment,
  resolveComment,
  spansToComments,
  splitBlocks,
  type CommentThread,
  type DocBlock,
  type DocPayload,
  type PandocBlock,
  type SaveBlocksRequest,
  type SaveItem,
  type SaveResponse,
  type SaveTextRequest,
  type ServerEvent,
  type SourceBlock,
} from '@qwrite/core';
import { AI_IDENTITY, GitService, aiIdentity, type Identity } from './git.js';
import { PandocService } from './pandoc.js';
import { HttpError, Mutex, applyEol, detectEol, normalizeEol } from './util.js';

const SENTINEL = 'QWRITESENTINELQWRITESENTINEL';
const MAX_HISTORY = 40;
const FOOTNOTE_REF = /\[\^([^\]\s]+)\](?!:)/g;

export type WriteSource = 'editor' | 'external' | 'mcp' | 'review';

export interface Actor {
  kind: 'human' | 'ai';
  /** Display name. */
  name: string;
  /** Handle used inside CriticMarkup, e.g. 'claude'. */
  handle: string;
}

export interface Snapshot {
  text: string;
  blocks: DocBlock[];
}

function handleOf(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_.-]/gu, '') || 'user';
}

export function commentDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Split a YAML front matter block into its parts. */
export function yamlParts(src: string): { open: string; inner: string; close: string; rest: string } | null {
  const m = /^(---[ \t]*\n)([\s\S]*?\n)?((?:---|\.\.\.)[ \t]*(?:\n|$))([\s\S]*)$/.exec(src);
  if (!m) return null;
  return { open: m[1], inner: m[2] ?? '', close: m[3], rest: m[4] };
}


/**
 * Edit top-level keys of a YAML mapping at the text level, so untouched keys (and comments, quoting,
 * spacing) stay byte-for-byte. Replaced values are re-serialised with the `yaml` package.
 */
export function patchYamlText(inner: string, set: Record<string, unknown>, unset: string[]): string {
  const doc = YAML.parseDocument(inner);
  if (doc.errors.length) throw new HttpError(400, `front matter is not valid YAML: ${doc.errors[0].message}`);
  const dump = (k: string, v: unknown) => YAML.stringify({ [k]: v }, { lineWidth: 0 });
  const map = doc.contents;
  if (map && !YAML.isMap(map)) throw new HttpError(400, 'front matter is not a mapping');
  if (map && map.flow) {
    // Flow mapping: fall back to re-serialising the document.
    for (const [k, v] of Object.entries(set)) doc.set(k, v);
    for (const k of unset) doc.delete(k);
    return doc.toString({ lineWidth: 0 });
  }
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const added: string[] = [];
  const existing = new Map<string, YAML.Pair>();
  for (const p of map?.items ?? []) existing.set(String(YAML.isScalar(p.key) ? p.key.value : p.key), p as YAML.Pair);
  const lineEnd = (pos: number) => {
    const i = inner.indexOf('\n', pos);
    return i < 0 ? inner.length : i + 1;
  };
  const lineStart = (pos: number) => inner.lastIndexOf('\n', pos - 1) + 1;
  const valueEnd = (p: YAML.Pair): number => {
    const v = p.value as YAML.Node | null;
    if (v && v.range) return v.range[1];
    const k = p.key as YAML.Node;
    const colon = inner.indexOf(':', k.range![1]);
    return colon + 1;
  };
  for (const [k, v] of Object.entries(set)) {
    const p = existing.get(k);
    if (!p) {
      added.push(dump(k, v));
      continue;
    }
    const keyStart = (p.key as YAML.Node).range![0];
    edits.push({ start: keyStart, end: valueEnd(p), text: dump(k, v).replace(/\n$/, '') });
  }
  for (const k of unset) {
    const p = existing.get(k);
    if (!p || k in set) continue;
    const keyStart = (p.key as YAML.Node).range![0];
    edits.push({ start: lineStart(keyStart), end: lineEnd(valueEnd(p)), text: '' });
  }
  edits.sort((a, b) => b.start - a.start);
  let out = inner;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  if (added.length) {
    if (out !== '' && !out.endsWith('\n')) out += '\n';
    out += added.join('');
  }
  return out;
}

function parseMeta(blocks: SourceBlock[]): Record<string, unknown> {
  const y = blocks[0]?.kind === 'yaml' ? yamlParts(blocks[0].source) : null;
  if (!y) return {};
  try {
    const v = YAML.parse(y.inner);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Per-block source with comment markup replaced by qw-comment spans. Comments are parsed once on the whole
 * text so thread ids are unique across the document (and match DocPayload.threads).
 */
function blockSpans(text: string, src: SourceBlock[]): string[] {
  const threads = parseComments(text);
  return src.map((b) => {
    if (b.kind === 'yaml') return '';
    let out = '';
    let pos = b.start;
    for (const t of threads) {
      if (t.start < b.start || t.end > b.end) continue;
      out += text.slice(pos, t.start) + `[${t.anchor}]{.${COMMENT_SPAN_CLASS} ${COMMENT_SPAN_ATTR}="${t.id}"}`;
      pos = t.end;
    }
    return out + text.slice(pos, b.end);
  });
}

function isSentinel(b: PandocBlock): boolean {
  return b.t === 'Para' && Array.isArray(b.c) && b.c.length === 1 && b.c[0].t === 'Str' && b.c[0].c === SENTINEL;
}

function splitFootnoteDefs(md: string): { main: string; defs: Map<string, string> } {
  const lines = md.split('\n');
  let first = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\[\^[^\]\s]+\]:/.test(lines[i]) && (i === 0 || lines[i - 1].trim() === '')) {
      first = i;
      break;
    }
  }
  const defs = new Map<string, string>();
  if (first < 0) return { main: md, defs };
  const main = lines.slice(0, first).join('\n').replace(/\n*$/, '\n');
  let label = '';
  let buf: string[] = [];
  const flush = () => {
    if (label) defs.set(label, buf.join('\n').replace(/\n+$/, '\n'));
  };
  for (const l of lines.slice(first)) {
    const m = /^\[\^([^\]\s]+)\]:/.exec(l);
    if (m) {
      flush();
      label = m[1];
      buf = [l];
    } else buf.push(l);
  }
  flush();
  return { main: first === 0 ? '' : main, defs };
}

function refsIn(s: string): string[] {
  return [...s.matchAll(FOOTNOTE_REF)].map((m) => m[1]);
}

function definedLabels(s: string): string[] {
  return [...s.matchAll(/^\[\^([^\]\s]+)\]:/gm)].map((m) => m[1]);
}

function remapRefs(s: string, map: Map<string, string>): string {
  return s.replace(FOOTNOTE_REF, (all, l: string) => (map.has(l) ? `[^${map.get(l)}]` : all));
}

export class DocService {
  readonly docPath: string;
  readonly dir: string;
  readonly name: string;
  readonly git: GitService;
  readonly pandoc: PandocService;
  readonly events = new EventEmitter();
  private io = new Mutex();
  private eol: 'lf' | 'crlf' = 'lf';
  /** Last text of the file that the server has seen/written (LF-normalised). */
  private known = '';
  private history = new Map<string, Snapshot>();
  private watcher?: FSWatcher;
  /**
   * Called (under the document lock) after every write the server commits
   * itself, with the text before and after. The review service uses it to fold
   * untracked human edits into the baseline.
   */
  onWrite?: (w: { prev: string; next: string; author: Identity; source: WriteSource }) => Promise<void>;

  constructor(docPath: string, pandoc = new PandocService(), git?: GitService) {
    this.docPath = path.resolve(docPath);
    this.dir = path.dirname(this.docPath);
    this.name = path.basename(this.docPath);
    this.pandoc = pandoc;
    this.git = git ?? new GitService(this.docPath);
  }

  /** Create the file if missing, prepare git, read the document. */
  static async open(docPath: string, opts: { watch?: boolean } = {}): Promise<DocService> {
    const abs = path.resolve(docPath);
    try {
      await fs.access(abs);
    } catch {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      const title = path.basename(abs).replace(/\.[^.]+$/, '');
      await fs.writeFile(abs, `---\ntitle: ${JSON.stringify(title)}\n---\n\n`, 'utf8');
    }
    const svc = new DocService(abs);
    await svc.git.init();
    await svc.readDisk();
    if (opts.watch !== false) svc.startWatching();
    return svc;
  }

  async close(): Promise<void> {
    await this.watcher?.close();
    await this.io.run(async () => {});
  }

  // ------------------------------------------------------------------ events

  onEvent(fn: (e: ServerEvent) => void): () => void {
    this.events.on('event', fn);
    return () => this.events.off('event', fn);
  }

  emit(e: ServerEvent): void {
    this.events.emit('event', e);
  }

  // ------------------------------------------------------------------ disk

  private async readDisk(): Promise<string> {
    const raw = await fs.readFile(this.docPath, 'utf8');
    this.eol = detectEol(raw);
    this.known = normalizeEol(raw);
    return this.known;
  }

  private startWatching(): void {
    this.watcher = chokidar.watch(this.docPath, {
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
    });
    const handler = () => {
      this.checkExternal().catch((e) => console.error('[qwrite] external edit handling failed:', e));
    };
    this.watcher.on('change', handler).on('add', handler);
  }

  /** Detect an edit made outside the server and commit it as the AI author. Returns true if one was found. */
  checkExternal(): Promise<boolean> {
    return this.io.run(() => this.sync());
  }

  private async sync(): Promise<boolean> {
    let raw: string;
    try {
      raw = await fs.readFile(this.docPath, 'utf8');
    } catch {
      return false;
    }
    const disk = normalizeEol(raw);
    this.eol = detectEol(raw);
    if (disk === this.known) return false;
    this.known = disk;
    await this.git.commitDoc({ author: AI_IDENTITY, message: 'External edit' });
    this.emit({ type: 'doc-changed', version: hashText(disk), source: 'external' });
    this.emit({ type: 'changes-updated' });
    return true;
  }

  private async write(text: string, commit: { author: Identity; message: string; autosave?: boolean }, source: WriteSource) {
    const prev = this.known;
    this.known = text;
    await fs.writeFile(this.docPath, applyEol(text, this.eol), 'utf8');
    await this.git.commitDoc(commit);
    if (this.onWrite) await this.onWrite({ prev, next: text, author: commit.author, source });
    this.emit({ type: 'doc-changed', version: hashText(text), source });
    this.emit({ type: 'changes-updated' });
  }

  /** Run a locked section that first absorbs external edits. */
  locked<T>(fn: () => Promise<T>): Promise<T> {
    return this.io.run(async () => {
      await this.sync();
      return fn();
    });
  }

  /** Current text of the file (after absorbing external edits). */
  async currentText(): Promise<string> {
    return this.locked(async () => this.known);
  }

  /** The text as last seen/written. Only consistent for a caller inside locked(). */
  get text(): string {
    return this.known;
  }

  /** Write and commit `text` as `actor`. The caller must already hold locked(). */
  async writeHeld(text: string, opts: { actor: Actor; message: string; source: 'mcp' | 'review' }): Promise<SaveResponse> {
    text = normalizeEol(text);
    if (text !== this.known) await this.write(text, { author: this.identityOf(opts.actor), message: opts.message }, opts.source);
    return { doc: await this.payload(this.known), merged: false, conflicts: 0 };
  }

  humanActor(): Actor {
    return { kind: 'human', name: this.git.human.name, handle: handleOf(this.git.human.name) };
  }

  aiActor(name?: string): Actor {
    const id = aiIdentity(name);
    return { kind: 'ai', name: id.name, handle: handleOf(id.name) };
  }

  private identityOf(a: Actor): Identity {
    return a.kind === 'human' ? this.git.human : aiIdentity(a.name);
  }

  // ------------------------------------------------------------------ loading

  async load(): Promise<DocPayload> {
    return this.locked(async () => this.payload(this.known));
  }

  async getMeta(): Promise<Record<string, unknown>> {
    const text = await this.currentText();
    return parseMeta(splitBlocks(text));
  }

  private remember(text: string, blocks: DocBlock[]): Snapshot {
    const snap = { text, blocks };
    const v = hashText(text);
    this.history.delete(v);
    this.history.set(v, snap);
    while (this.history.size > MAX_HISTORY) this.history.delete(this.history.keys().next().value!);
    return snap;
  }

  async snapshot(text: string): Promise<Snapshot> {
    const v = hashText(text);
    const hit = this.history.get(v);
    if (hit && hit.text === text) return hit;
    const blocks = await this.parseBlocks(text);
    return this.remember(text, blocks);
  }

  private async payload(text: string): Promise<DocPayload> {
    const snap = await this.snapshot(text);
    const threads: Record<string, CommentThread> = {};
    for (const t of parseComments(text)) threads[t.id] = t;
    const meta = parseMeta(snap.blocks);
    const b = meta.bibliography;
    const bibs = (Array.isArray(b) ? b : typeof b === 'string' ? [b] : []).filter((x): x is string => typeof x === 'string');
    return {
      path: this.docPath,
      name: this.name,
      version: hashText(text),
      text,
      blocks: snap.blocks,
      threads,
      meta,
      bibliography: bibs.map((f) => path.resolve(this.dir, f)),
      user: this.git.human.name,
    };
  }

  /**
   * Parse every block with one Pandoc run: blocks are joined with a sentinel paragraph and the block
   * list is cut at the sentinels. The result is verified against a plain parse of the whole body;
   * where they disagree the offending neighbours are merged and the parse retried.
   */
  async parseBlocks(text: string): Promise<DocBlock[]> {
    const src = splitBlocks(text);
    const conv = blockSpans(text, src);
    const idx = src.map((_, i) => i).filter((i) => src[i].kind !== 'yaml');
    const result: DocBlock[] = src.map((b) => ({ ...b, ast: b.kind === 'yaml' ? [] : null }));
    if (idx.length === 0) return result;

    const whole = await this.pandoc.parse(idx.map((i) => conv[i]).join(''));
    const wholeJson = whole.map((b) => JSON.stringify(b));

    let groups: number[][] = idx.map((i) => [i]);
    let segments: PandocBlock[][] | null = null;
    let locked = new Set<number>();

    for (let iter = 0; iter < 40; iter++) {
      const joined = groups.map((g) => g.map((i) => conv[i]).join('')).join(`\n\n${SENTINEL}\n\n`);
      const blocks = await this.pandoc.parse(joined);
      const segs: PandocBlock[][] = [[]];
      let swallowed = -1;
      for (const b of blocks) {
        if (isSentinel(b)) segs.push([]);
        else {
          if (JSON.stringify(b).includes(SENTINEL)) swallowed = segs.length - 1;
          segs[segs.length - 1].push(b);
        }
      }
      if (swallowed >= 0 && groups.length > 1) {
        const g = Math.min(swallowed, groups.length - 2);
        groups.splice(g, 2, [...groups[g], ...groups[g + 1]]);
        continue;
      }
      if (segs.length !== groups.length) {
        // Cannot attribute: fall back to a single group.
        groups = [idx];
        continue;
      }
      // Verify against the whole parse.
      const flat = segs.flat();
      let k = -1;
      const n = Math.max(flat.length, whole.length);
      for (let i = 0; i < n; i++) {
        if (i >= flat.length || i >= whole.length || JSON.stringify(flat[i]) !== wholeJson[i]) {
          k = i;
          break;
        }
      }
      if (k < 0) {
        segments = segs;
        break;
      }
      if (groups.length === 1) {
        // A single group should always agree with itself; lock it as a last resort.
        locked = new Set(groups[0]);
        segments = segs;
        break;
      }
      let acc = 0;
      let g = groups.length - 1;
      for (let i = 0; i < segs.length; i++) {
        acc += segs[i].length;
        if (k < acc) {
          g = i;
          break;
        }
      }
      if (g === groups.length - 1) g = groups.length - 2;
      groups.splice(g, 2, [...groups[g], ...groups[g + 1]]);
      if (iter === 39) {
        locked = new Set(groups[g]);
        segments = segs;
      }
    }
    if (!segments) {
      locked = new Set(idx);
      segments = groups.map(() => []);
    }

    // Build DocBlocks: merged groups become one block.
    const out: DocBlock[] = [];
    if (src[0]?.kind === 'yaml') out.push({ ...src[0], ast: [] });
    groups.forEach((g, gi) => {
      const first = src[g[0]];
      const isLocked = g.some((i) => locked.has(i));
      let ast: PandocBlock[] | null = isLocked ? null : segments![gi];
      if (g.length === 1) {
        const b = src[g[0]];
        if (!isLocked && (b.kind === 'footnote-def' || b.kind === 'link-def')) ast = [];
        out.push({ ...b, ast });
      } else {
        const source = g.map((i) => src[i].source).join('');
        out.push({
          ...first,
          id: `b${first.index}-${hashText(source)}`,
          start: first.start,
          end: src[g[g.length - 1]].end,
          source,
          ast,
        });
      }
    });
    return out;
  }

  // ------------------------------------------------------------------ saving

  private async baseFor(version: string): Promise<Snapshot> {
    if (version === hashText(this.known)) return this.snapshot(this.known);
    const hit = this.history.get(version);
    if (hit) return hit;
    throw new HttpError(409, 'baseVersion is unknown or too old: reload the document');
  }

  private async finish(base: string, ours: string, source: 'editor' | 'mcp' | 'review', message = 'Edit'): Promise<SaveResponse> {
    const theirs = this.known;
    let final = ours;
    let merged = false;
    let conflicts = 0;
    if (base !== theirs) {
      const m = merge3(base, ours, theirs);
      final = m.text;
      conflicts = m.conflicts;
      merged = true;
    }
    if (final !== this.known) {
      await this.write(final, { author: this.git.human, message, autosave: true }, source);
    }
    return { doc: await this.payload(this.known), merged, conflicts };
  }

  async saveBlocks(req: SaveBlocksRequest): Promise<SaveResponse> {
    return this.locked(async () => {
      const base = await this.baseFor(req.baseVersion);
      const ours = await this.assemble(base, req);
      return this.finish(base.text, ours, 'editor');
    });
  }

  async saveText(req: SaveTextRequest): Promise<SaveResponse> {
    return this.locked(async () => {
      if (typeof req.text !== 'string') throw new HttpError(400, '`text` is required');
      const base = req.baseVersion === hashText(this.known) ? this.known : (await this.baseFor(req.baseVersion)).text;
      return this.finish(base, normalizeEol(req.text), 'editor');
    });
  }

  /** Apply a text transformation as `actor` (used by comments, MCP edits, review). */
  async applyText(
    fn: (text: string) => string | Promise<string>,
    opts: { actor: Actor; message: string; source: 'editor' | 'mcp' | 'review'; autosave?: boolean },
  ): Promise<SaveResponse> {
    return this.locked(async () => {
      const next = normalizeEol(await fn(this.known));
      if (next !== this.known) {
        await this.write(next, { author: this.identityOf(opts.actor), message: opts.message, autosave: opts.autosave }, opts.source);
      }
      return { doc: await this.payload(this.known), merged: false, conflicts: 0 };
    });
  }

  private async serialise(ast: PandocBlock[], threads: Record<string, CommentThread>): Promise<{ main: string; defs: Map<string, string> }> {
    const md = spansToComments(await this.pandoc.write(ast), threads);
    return splitFootnoteDefs(md);
  }

  private async assemble(base: Snapshot, req: SaveBlocksRequest): Promise<string> {
    if (!Array.isArray(req.items)) throw new HttpError(400, '`items` must be an array');
    const byId = new Map(base.blocks.map((b) => [b.id, b]));
    const threads: Record<string, CommentThread> = {};
    for (const t of parseComments(base.text)) threads[t.id] = t;
    Object.assign(threads, req.threads ?? {});

    // Labels already in use by blocks that are kept verbatim.
    const used = new Set<string>();
    const keptDefs = new Set<string>();
    for (const it of req.items as SaveItem[]) {
      if ('keep' in it) {
        const b = byId.get(it.keep);
        if (!b) throw new HttpError(400, `unknown block id: ${it.keep}`);
        for (const l of definedLabels(b.source)) {
          used.add(l);
          keptDefs.add(l);
        }
        for (const l of refsIn(b.source)) used.add(l);
      }
    }
    const fresh = () => {
      let n = 1;
      while (used.has(String(n))) n++;
      used.add(String(n));
      return String(n);
    };

    type Part = { text: string; defLabel?: string };
    const parts: Part[] = [];
    const yaml = base.blocks[0]?.kind === 'yaml' ? base.blocks[0] : null;
    const mentioned = new Set(
      (req.items as SaveItem[]).map((it) => ('keep' in it ? it.keep : (it.origin ?? ''))).filter(Boolean),
    );
    if (yaml && !mentioned.has(yaml.id)) parts.push({ text: yaml.source });

    for (const it of req.items as SaveItem[]) {
      if ('keep' in it) {
        const b = byId.get(it.keep)!;
        parts.push({ text: b.source, defLabel: b.kind === 'footnote-def' ? definedLabels(b.source)[0] : undefined });
        continue;
      }
      if (!Array.isArray(it.ast)) throw new HttpError(400, 'item.ast must be an array');
      if (it.ast.length === 0) continue;
      const origin = it.origin ? byId.get(it.origin) : undefined;
      if (it.origin && !origin) throw new HttpError(400, `unknown origin block id: ${it.origin}`);
      if (origin && origin.ast === null) {
        parts.push({ text: origin.source }); // locked: byte-for-byte
        continue;
      }
      const nw = await this.serialise(it.ast, threads);
      const emitted: string[] = [];
      let text: string;
      if (origin) {
        const old = await this.serialise(origin.ast ?? [], threads);
        // Map Pandoc's footnote numbering in the old rendering onto the labels used in the source.
        const origLabels = refsIn(origin.source);
        const oldLabels = [...new Set(refsIn(old.main))];
        const oldToOrig = new Map<string, string>();
        if (origLabels.length === oldLabels.length) oldLabels.forEach((l, i) => oldToOrig.set(l, origLabels[i]));
        const taken = new Set<string>();
        const newToFinal = new Map<string, string>();
        for (const l of [...new Set(refsIn(nw.main))]) {
          const body = nw.defs.get(l);
          const match = [...old.defs.entries()].find(([ol, ob]) => ob === body && !taken.has(ol) && oldToOrig.has(ol));
          if (match) {
            taken.add(match[0]);
            newToFinal.set(l, oldToOrig.get(match[0])!);
          } else newToFinal.set(l, fresh());
        }
        const oldMain = remapRefs(old.main, oldToOrig);
        const newMain = remapRefs(nw.main, newToFinal);
        if (oldMain === newMain) {
          text = origin.source;
        } else {
          text = reconcile(origin.source, oldMain, newMain);
        }
        for (const [l, body] of nw.defs) {
          const fin = newToFinal.get(l);
          if (fin && !keptDefs.has(fin)) {
            emitted.push(body.replace(/^\[\^[^\]\s]+\]:/, `[^${fin}]:`));
          }
        }
      } else {
        const map = new Map<string, string>();
        for (const l of new Set(refsIn(nw.main))) map.set(l, fresh());
        text = remapRefs(nw.main, map);
        for (const [l, body] of nw.defs) {
          const fin = map.get(l) ?? fresh();
          emitted.push(body.replace(/^\[\^[^\]\s]+\]:/, `[^${fin}]:`));
        }
        if (!text.endsWith('\n')) text += '\n';
      }
      parts.push({ text });
      for (const d of emitted) parts.push({ text: d.replace(/\n*$/, '\n'), defLabel: definedLabels(d)[0] });
    }

    // Drop footnote definitions orphaned by this edit (referenced before, not any more).
    const wasReferenced = new Set(refsIn(base.text));
    const nowReferenced = new Set<string>();
    for (const p of parts) for (const l of refsIn(p.text)) nowReferenced.add(l);
    const kept = parts.filter((p) => !(p.defLabel && wasReferenced.has(p.defLabel) && !nowReferenced.has(p.defLabel)));

    // Join, making sure separate blocks stay separated by a blank line.
    let out = '';
    kept.forEach((p, i) => {
      let t = p.text;
      if (i < kept.length - 1 && t !== '' && !/\n[ \t]*\n$/.test(t)) {
        t += t.endsWith('\n') ? '\n' : '\n\n';
      }
      out += t;
    });
    // Blocks may have been reordered or deleted: the file keeps its original ending (a block moved to the
    // end must not leave extra blank lines, one moved from the end must not leave the file without a newline).
    if (out.trim() !== '') {
      const tail = /\s*$/.exec(base.text)![0];
      const lastKept = kept[kept.length - 1];
      const origLast = base.blocks[base.blocks.length - 1];
      if (!(lastKept && origLast && lastKept.text === origLast.source)) out = out.replace(/\s*$/, '') + tail;
    }
    return out;
  }

  // ------------------------------------------------------------------ front matter

  async patchFrontMatter(req: { baseVersion?: string; set?: Record<string, unknown>; unset?: string[] }): Promise<SaveResponse> {
    return this.locked(async () => {
      const set = req.set ?? {};
      const unset = req.unset ?? [];
      const merged = req.baseVersion !== undefined && req.baseVersion !== hashText(this.known);
      const text = this.known;
      const blocks = splitBlocks(text);
      const y = blocks[0]?.kind === 'yaml' ? yamlParts(blocks[0].source) : null;
      let next: string;
      if (Object.keys(set).length === 0 && unset.length === 0) {
        next = text;
      } else if (!y) {
        if (Object.keys(set).length === 0) {
          next = text;
        } else {
          const doc = new YAML.Document({});
          for (const [k, v] of Object.entries(set)) doc.set(k, v);
          next = `---\n${doc.toString({ lineWidth: 0 })}---\n\n${text}`;
        }
      } else {
        const inner = patchYamlText(y.inner, set, unset);
        next = y.open + inner + y.close + y.rest + text.slice(blocks[0].source.length);
      }
      if (next !== this.known) {
        await this.write(next, { author: this.git.human, message: 'Edit front matter', autosave: true }, 'editor');
      }
      return { doc: await this.payload(this.known), merged, conflicts: 0 };
    });
  }

  /** Used by the bibliography service. */
  async setFrontMatter(set: Record<string, unknown>): Promise<void> {
    await this.patchFrontMatter({ set });
  }

  // ------------------------------------------------------------------ comments

  async addComment(opts: { anchorText: string; occurrence?: number; body: string; to?: string; actor: Actor }): Promise<SaveResponse> {
    return this.applyText(
      (text) => {
        try {
          return addComment(text, {
            anchorText: opts.anchorText,
            occurrence: opts.occurrence,
            author: opts.actor.handle,
            to: opts.to,
            body: opts.body,
            date: commentDate(),
          }).text;
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      },
      {
        actor: opts.actor,
        message: `Comment: ${opts.body.slice(0, 60)}`,
        source: opts.actor.kind === 'ai' ? 'mcp' : 'editor',
        autosave: opts.actor.kind === 'human',
      },
    );
  }

  async replyComment(id: string, body: string, actor: Actor): Promise<SaveResponse> {
    return this.applyText(
      (text) => {
        const t = parseComments(text).find((x) => x.id === id);
        if (!t) throw new HttpError(404, `comment ${id} not found`);
        // An id-less (or duplicate-id) thread gets its assigned id written into the file.
        if (!text.slice(t.start, t.end).includes(` #${id}:`)) text = text.slice(0, t.start) + formatThread(t) + text.slice(t.end);
        return replyComment(text, id, { author: actor.handle, date: commentDate(), body });
      },
      { actor, message: `Reply to ${id}`, source: actor.kind === 'ai' ? 'mcp' : 'editor', autosave: actor.kind === 'human' },
    );
  }

  async resolveComment(id: string, actor: Actor): Promise<SaveResponse> {
    return this.applyText(
      (text) => {
        if (!parseComments(text).some((t) => t.id === id)) throw new HttpError(404, `comment ${id} not found`);
        return resolveComment(text, id);
      },
      { actor, message: `Resolve ${id}`, source: actor.kind === 'ai' ? 'mcp' : 'editor', autosave: actor.kind === 'human' },
    );
  }

  /** Commit-and-write used by review (reject) and MCP edits. */
  async writeAs(text: string, opts: { actor: Actor; message: string; source: 'mcp' | 'review' }): Promise<SaveResponse> {
    return this.applyText(() => text, { actor: opts.actor, message: opts.message, source: opts.source });
  }

  async broadcastDocChanged(source: 'editor' | 'external' | 'mcp' | 'review'): Promise<void> {
    this.emit({ type: 'doc-changed', version: hashText(this.known), source });
  }
}
