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
  stripComments,
  type CommentThread,
  type DocBlock,
  type DocPayload,
  type EditTelemetry,
  type PandocBlock,
  type SaveBlocksRequest,
  type SaveItem,
  type SaveResponse,
  type SaveTextRequest,
  type ServerEvent,
  type SourceBlock,
} from '@qwrite/core';
/** A resolved comment thread, as logged in `.qwrite/resolved-comments.jsonl`. */
export interface ResolvedComment {
  id: string;
  anchor: string;
  entries: CommentThread['entries'];
  resolvedBy: string;
  resolvedByKind: string;
  resolvedAt: string;
}

import { GitService, OUTSIDE_IDENTITY, aiIdentity, stripTrailers, trailerKind, type Identity } from './git.js';
import { AttributionStore, SettingsService } from './settings.js';
import { PandocService } from './pandoc.js';
import { CellRenderer, TableWriter, findTableRegions, matchSeq, splitTableSource, type Region } from './tables.js';
import { astEquivalent, canonJson, mapTables, tablesIn, unwrapComments } from './verify.js';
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

export function handleOf(name: string): string {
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
 * A front-matter `set` value `{ [RAW_YAML]: text }` stands for YAML text to splice in as written (so
 * clients that only pass `set` can send raw YAML); the web Details pane uses it.
 */
export const RAW_YAML = '$qwrite-yaml';

/** Separate `set` values that are raw YAML text (see RAW_YAML) from plain ones; `raw` adds to them. */
export function splitRawYaml(
  set: Record<string, unknown>,
  raw?: Record<string, unknown>,
): { set: Record<string, unknown>; raw: Record<string, string> } {
  const plain: Record<string, unknown> = {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(set)) {
    const r = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)[RAW_YAML] : undefined;
    if (typeof r === 'string' && Object.keys(v as object).length === 1) out[k] = r;
    else plain[k] = v;
  }
  for (const [k, v] of Object.entries(raw ?? {})) if (typeof v === 'string') out[k] = v;
  return { set: plain, raw: out };
}

/** Parse a YAML value snippet typed by the user (the text of one key's value); throws a 400 if it is not valid. */
function parseSnippet(key: string, snippet: string): YAML.Document {
  if (/^(?:---|\.\.\.)[ \t]*$/m.test(snippet)) throw new HttpError(400, `${key}: a line of only "---" or "..." is not allowed here`);
  const d = YAML.parseDocument(snippet);
  if (d.errors.length) throw new HttpError(400, `${key}: not valid YAML: ${d.errors[0].message}`);
  return d;
}

/**
 * `key: <snippet>` as top-level YAML text, the snippet kept verbatim (comments and all), only indented.
 * A block mapping or list goes on the lines below the key; anything else starts on the key's line.
 */
export function yamlKeyText(key: string, snippet: string): string {
  const d = parseSnippet(key, snippet);
  const k = YAML.stringify(key).replace(/\n$/, '');
  const body = snippet.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  if (body === '') return `${k}:\n`;
  const lines = body.split('\n');
  const ind = (l: string) => (l.trim() === '' ? '' : '  ' + l);
  const c = d.contents;
  if (YAML.isCollection(c) && !c.flow) return `${k}:\n${lines.map(ind).join('\n')}\n`;
  return `${k}: ${lines[0]}\n${lines.slice(1).map((l) => ind(l) + '\n').join('')}`;
}

/**
 * Edit top-level keys of a YAML mapping at the text level, so untouched keys (and comments, quoting,
 * spacing) stay byte-for-byte. Replaced values are re-serialised with the `yaml` package; `raw` values
 * are YAML text typed by the user, spliced in verbatim (so their comments survive), after checking
 * that they parse and read back as the same value.
 */
export function patchYamlText(inner: string, set: Record<string, unknown>, unset: string[], raw: Record<string, string> = {}): string {
  const doc = YAML.parseDocument(inner);
  if (doc.errors.length) throw new HttpError(400, `front matter is not valid YAML: ${doc.errors[0].message}`);
  const dump = (k: string, v: unknown) => (k in raw ? yamlKeyText(k, raw[k]) : YAML.stringify({ [k]: v }, { lineWidth: 0 }));
  set = { ...set };
  for (const k of Object.keys(raw)) set[k] = undefined;
  const map = doc.contents;
  if (map && !YAML.isMap(map)) throw new HttpError(400, 'front matter is not a mapping');
  if (map && map.flow) {
    // Flow mapping: fall back to re-serialising the document.
    for (const [k, v] of Object.entries(set)) doc.set(k, k in raw ? parseSnippet(k, raw[k]).contents : v);
    for (const k of unset) doc.delete(k);
    return doc.toString({ lineWidth: 0 });
  }
  const out = patchBlockMap(inner, map as YAML.YAMLMap | null | undefined, set, unset, dump, new Set(Object.keys(raw)));
  if (Object.keys(raw).length) {
    const check = YAML.parseDocument(out);
    if (check.errors.length) throw new HttpError(400, `the change would make the front matter invalid: ${check.errors[0].message}`);
    const got = check.toJS() as Record<string, unknown> | null;
    for (const k of Object.keys(raw)) {
      const want = JSON.stringify(parseSnippet(k, raw[k]).toJS() ?? null);
      if (JSON.stringify(got?.[k] ?? null) !== want) throw new HttpError(400, `${k}: the YAML could not be inserted as written (check its indentation)`);
    }
  }
  return out;
}

function patchBlockMap(
  inner: string,
  map: YAML.YAMLMap | null | undefined,
  set: Record<string, unknown>,
  unset: string[],
  dump: (k: string, v: unknown) => string,
  rawKeys: Set<string>,
): string {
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
    let end = valueEnd(p);
    // A raw value replaces a comment at the end of its line too (the snippet carries its own).
    if (rawKeys.has(k) && inner[end - 1] !== '\n') end += /^[ \t]*(?:#[^\n]*)?/.exec(inner.slice(end))![0].length;
    // A block value's range (a `- item` list) ends after its last newline: keep that newline.
    edits.push({ start: keyStart, end, text: dump(k, v).replace(/\n$/, '') + (inner[end - 1] === '\n' ? '\n' : '') });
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

/** Rename with short retries for transient Windows AV / watcher handle locks. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 4 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
      await new Promise((r) => setTimeout(r, 25 * (1 << i)));
    }
  }
}

export class DocService {
  readonly docPath: string;
  readonly dir: string;
  readonly name: string;
  readonly git: GitService;
  readonly pandoc: PandocService;
  /** Per-document settings (`.qwrite/settings.json`), shared with the review and repository services. */
  readonly settings: SettingsService;
  readonly events = new EventEmitter();
  private io = new Mutex();
  private eol: 'lf' | 'crlf' = 'lf';
  /** Last text of the file that the server has seen/written (LF-normalised). */
  private known = '';
  private history = new Map<string, Snapshot>();
  /** Comment-expanded source per block for snapshots in `history` (for incremental parseBlocks). */
  private historyConv = new WeakMap<Snapshot, string[]>();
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
    this.settings = new SettingsService(this.dir, this.name);
    this.git.kindOverrides = async () => (await this.settings.get()).authorKinds;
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
    svc.git.mode = (await svc.settings.get()).historyMode;
    const { migrated } = await svc.git.init();
    svc.settings.localFile = path.join(svc.git.gitDir, 'qwrite', `${svc.git.slug}.local.json`);
    // Re-attributions of migrated commits follow them to their new shas.
    if (migrated && Object.keys(migrated).length) await new AttributionStore(svc.dir).remap(migrated);
    await svc.readDisk();
    // Side history: the file on disk is the truth. When it differs from the newest recorded version
    // (edited while qwrite was closed), the first locked operation records it as an outside edit.
    if (svc.git.mode === 'side') {
      const tip = await svc.git.tipText();
      if (tip !== null) svc.known = tip;
    }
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

  /**
   * Detect an edit made outside the server and commit it. A file write carries no identity, so:
   * content HEAD already holds (someone committed it themselves) keeps that commit's author; anything
   * else is credited to `outsideAuthor()` (the document's outsideEditAuthor setting, by default the
   * neutral "Outside edit", which the web app then asks about). Returns true if an edit was found.
   */
  checkExternal(): Promise<boolean> {
    return this.io.run(() => this.sync());
  }

  private async gitBusy(): Promise<boolean> {
    try {
      await fs.access(path.join(this.git.gitDir, 'index.lock'));
      return true;
    } catch {
      return false;
    }
  }

  /** Who an outside edit is credited to; `ask` = tell the clients so the user can say who it was. Set by the review service. */
  outsideAuthor?: () => Promise<{ author: Identity; ask: boolean }>;

  private async sync(): Promise<boolean> {
    let raw: string;
    try {
      raw = await fs.readFile(this.docPath, 'utf8');
    } catch {
      return false;
    }
    const disk = normalizeEol(raw);
    this.eol = detectEol(raw);
    // Side history follows the checked-out branch: each branch has its own versions and baseline.
    const branch = await this.git.followBranch(disk);
    if (branch === 'fresh') {
      // A branch seen for the first time: its history starts here, nothing pending.
      this.known = disk;
      this.emit({ type: 'doc-changed', version: hashText(disk), source: 'external' });
      this.emit({ type: 'changes-updated' });
      this.emit({ type: 'repo-changed' });
      return true;
    }
    if (branch === 'switched') this.known = (await this.git.tipText()) ?? this.known;
    if (disk === this.known) {
      if (branch === 'switched') {
        this.emit({ type: 'doc-changed', version: hashText(disk), source: 'external' });
        this.emit({ type: 'changes-updated' });
        this.emit({ type: 'repo-changed' });
      }
      return branch === 'switched';
    }
    const prev = this.known;
    this.known = disk;
    let head = await this.git.headSha();
    let committed = !!head && (await this.git.readAt(head)) === disk;
    if (!committed && (await this.gitBusy())) {
      // `git pull` / checkout writes the working file before it moves HEAD: while git holds the index
      // lock (and once more after it lets go), give HEAD time to catch up so the commit's author is
      // credited, not "Outside edit".
      const until = Date.now() + 2000;
      let freeSince = 0;
      while (!committed && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 100));
        head = await this.git.headSha();
        committed = !!head && (await this.git.readAt(head)) === disk;
        if (await this.gitBusy()) freeSince = 0;
        else if (!freeSince) freeSince = Date.now();
        else if (Date.now() - freeSince >= 500) break; // git let go half a second ago and HEAD never matched
      }
    }
    let who: { author: Identity; ask: boolean } = { author: OUTSIDE_IDENTITY, ask: false };
    if (!committed && this.outsideAuthor) {
      try {
        who = await this.outsideAuthor();
      } catch {
        /* settings unreadable: neutral author */
      }
    }
    let sha: string | null = null;
    // An outside edit credited to the human (setting 'me', or the user's own git commit) follows
    // "Track changes" like the human's own edits.
    let human: boolean;
    if (committed) {
      // Someone committed this text to the branch (the user, a collaborator, an agent using git):
      // that commit's author made it. Direct mode: it already is the tip. Side mode: record a version
      // that mirrors it.
      const [name, email, date, body] = (await this.git.git(['log', '-1', '--format=%an%x1f%ae%x1f%aI%x1f%B', head!])).split('\x1f');
      human = (await this.git.classifier())(name, email, body).self;
      if (this.git.mode === 'side') {
        sha = await this.git.commitDoc(
          { author: { name, email }, message: stripTrailers(body ?? '') || 'Commit', kind: trailerKind(body ?? '') ?? undefined, date, branchCommit: head! },
          disk,
        );
      }
    } else {
      sha = await this.git.commitDoc({ author: who.author, message: 'External edit' }, disk);
      human = who.author.email === this.git.human.email;
    }
    if (human && this.onWrite) await this.onWrite({ prev, next: disk, author: this.git.human, source: 'external' });
    const version = hashText(disk);
    this.emit({ type: 'doc-changed', version, source: 'external' });
    this.emit({ type: 'changes-updated' });
    if (branch === 'switched') this.emit({ type: 'repo-changed' });
    if (!committed && sha && who.ask) this.emit({ type: 'outside-edit', sha, author: who.author.name, version });
    return true;
  }

  /**
   * The newest recorded version changed underneath (side history replaced, e.g. by a review-state
   * sync): compare the file with it again and record any difference. Caller holds locked().
   */
  async adoptTipHeld(): Promise<void> {
    if (this.git.mode === 'side') this.known = (await this.git.tipText()) ?? this.known;
    await this.sync();
  }

  /** The file was changed by qwrite itself outside the normal write path (a merge); caller holds locked() and has recorded it. */
  setKnownHeld(text: string): void {
    this.known = text;
  }

  private async write(text: string, commit: { author: Identity; message: string; autosave?: boolean; trailers?: string[] }, source: WriteSource) {
    const prev = this.known;
    const tmp = `${this.docPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      await fs.writeFile(tmp, applyEol(text, this.eol), 'utf8');
      await renameWithRetry(tmp, this.docPath);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    this.known = text;
    try {
      await this.git.commitDoc(commit, text);
    } catch (e) {
      this.known = prev;
      throw e;
    }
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

  private remember(text: string, blocks: DocBlock[], conv?: string[]): Snapshot {
    const snap = { text, blocks };
    if (conv) this.historyConv.set(snap, conv);
    const v = hashText(text);
    this.history.delete(v);
    this.history.set(v, snap);
    while (this.history.size > MAX_HISTORY) this.history.delete(this.history.keys().next().value!);
    return snap;
  }

  private lastSnapshot(): Snapshot | undefined {
    let last: Snapshot | undefined;
    for (const s of this.history.values()) last = s;
    return last;
  }

  async snapshot(text: string): Promise<Snapshot> {
    const v = hashText(text);
    const hit = this.history.get(v);
    if (hit && hit.text === text) return hit;
    const prev = this.lastSnapshot();
    const { blocks, conv } = await this.parseBlocksWithConv(text, prev);
    return this.remember(text, blocks, conv);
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
      userAliases: this.git.names().slice(1),
    };
  }

  /**
   * Parse every block with one Pandoc run: blocks are joined with a sentinel paragraph and the block
   * list is cut at the sentinels. The result is verified against a plain parse of the whole body;
   * where they disagree the offending neighbours are merged and the parse retried.
   */
  async parseBlocks(text: string): Promise<DocBlock[]> {
    return (await this.parseBlocksWithConv(text)).blocks;
  }

  private async parseBlocksWithConv(text: string, prev?: Snapshot): Promise<{ blocks: DocBlock[]; conv: string[] }> {
    const src = splitBlocks(text);
    const conv = blockSpans(text, src);
    const idx = src.map((_, i) => i).filter((i) => src[i].kind !== 'yaml');
    if (idx.length === 0) {
      return { blocks: src.map((b) => ({ ...b, ast: b.kind === 'yaml' ? [] : null })), conv };
    }

    // Incremental fast path: when we have a previous snapshot and no footnote/link definitions changed,
    // reuse unchanged clean prefix/suffix blocks and only re-parse the edited middle (+ 1 neighbour on each side).
    const inc = prev ? await this.tryIncrementalParse(src, conv, idx, prev) : null;
    if (inc) return { blocks: inc, conv };

    const out = await this.parseBlockIndices(src, conv, idx);
    if (src[0]?.kind === 'yaml') out.unshift({ ...src[0], ast: [] });
    return { blocks: out, conv };
  }

  private async tryIncrementalParse(src: SourceBlock[], conv: string[], idx: number[], prev: Snapshot): Promise<DocBlock[] | null> {
    const prevConvAll = this.historyConv.get(prev);
    if (!prevConvAll || prevConvAll.length !== prev.blocks.length) return null;

    // Extract non-yaml blocks and their comment-expanded sources from prev.
    const prevBlocks: DocBlock[] = [];
    const prevConv: string[] = [];
    for (let i = 0; i < prev.blocks.length; i++) {
      if (prev.blocks[i].kind !== 'yaml') {
        prevBlocks.push(prev.blocks[i]);
        prevConv.push(prevConvAll[i]);
      }
    }
    if (prevBlocks.length === 0) return null;

    // Footnote and link definitions can affect parsing of any block in the document: require them unchanged.
    const isDef = (k: SourceBlock['kind']) => k === 'footnote-def' || k === 'link-def';
    const curDefs = idx.filter((i) => isDef(src[i].kind)).map((i) => conv[i]);
    const oldDefs = prevBlocks.map((b, i) => (isDef(b.kind) ? prevConv[i] : null)).filter((x): x is string => x !== null);
    if (curDefs.length !== oldDefs.length || curDefs.some((d, i) => d !== oldDefs[i])) return null;

    const canReuse = (ci: number, pi: number) =>
      prevBlocks[pi].ast !== null &&
      prevBlocks[pi].source === src[ci].source &&
      prevConv[pi] === conv[ci];

    // Longest common reusable prefix & suffix.
    const maxLen = Math.min(idx.length, prevBlocks.length);
    let prefix = 0;
    while (prefix < maxLen && canReuse(idx[prefix], prefix)) prefix++;
    let suffix = 0;
    while (suffix < maxLen - prefix && canReuse(idx[idx.length - 1 - suffix], prevBlocks.length - 1 - suffix)) suffix++;

    // Expand dirty window by 1 neighbour on each side so cross-boundary interactions (e.g. Setext heading) are re-checked.
    const dirtyStart = prefix === idx.length && prevBlocks.length === idx.length ? idx.length : Math.max(0, prefix - 1);
    const dirtyEnd = prefix === idx.length && prevBlocks.length === idx.length ? idx.length : Math.min(idx.length, idx.length - suffix + 1);

    // If most of the document is dirty, just do a full parse.
    if (dirtyEnd - dirtyStart >= idx.length) return null;

    const out: DocBlock[] = [];
    if (src[0]?.kind === 'yaml') out.push({ ...src[0], ast: [] });

    for (let i = 0; i < dirtyStart; i++) {
      out.push({ ...src[idx[i]], ast: prevBlocks[i].ast });
    }

    if (dirtyStart < dirtyEnd) {
      const dirtyIdx = idx.slice(dirtyStart, dirtyEnd);
      const dirtySet = new Set(dirtyIdx);
      const extraDefs = idx.filter((i) => isDef(src[i].kind) && !dirtySet.has(i));
      const subIdx = [...dirtyIdx, ...extraDefs];
      const parsed = await this.parseBlockIndices(src, conv, subIdx);
      // Verify no dirty block merged into an appended extra def.
      if (extraDefs.length > 0) {
        const expectedTail = extraDefs.length;
        if (parsed.length < expectedTail) return null;
        for (let k = 0; k < expectedTail; k++) {
          const p = parsed[parsed.length - expectedTail + k];
          const d = src[extraDefs[k]];
          if (p.start !== d.start || p.end !== d.end) return null;
        }
        out.push(...parsed.slice(0, parsed.length - expectedTail));
      } else {
        out.push(...parsed);
      }
    }

    for (let i = dirtyEnd; i < idx.length; i++) {
      const pi = prevBlocks.length - (idx.length - i);
      out.push({ ...src[idx[i]], ast: prevBlocks[pi].ast });
    }

    return out;
  }

  private async parseBlockIndices(src: SourceBlock[], conv: string[], idx: number[]): Promise<DocBlock[]> {
    const wholeInput = idx.map((i) => conv[i]).join('');
    let groups: number[][] = idx.map((i) => [i]);
    const firstJoined = groups.map((g) => g.map((i) => conv[i]).join('')).join(`\n\n${SENTINEL}\n\n`);

    // Run whole-document parse and first sentinel parse concurrently.
    const [whole, firstBlocks] = await Promise.all([
      this.pandoc.parse(wholeInput),
      this.pandoc.parse(firstJoined),
    ]);
    const wholeJson = whole.map((b) => JSON.stringify(b));

    let segments: PandocBlock[][] | null = null;
    let locked = new Set<number>();

    for (let iter = 0; iter < 40; iter++) {
      const blocks =
        iter === 0
          ? firstBlocks
          : await this.pandoc.parse(groups.map((g) => g.map((i) => conv[i]).join('')).join(`\n\n${SENTINEL}\n\n`));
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
        // If multiple sentinels were swallowed at once (e.g. an unclosed `:::` div), merge the whole
        // swallowed span in one step instead of burning one Pandoc invocation per block.
        const missing = Math.max(1, groups.length - segs.length);
        const span = Math.min(groups.length - g, missing + 1);
        const merged = groups.slice(g, g + span).flat();
        groups.splice(g, span, merged);
        continue;
      }
      if (segs.length !== groups.length) {
        // Cannot attribute: fall back to a single group (which matches `whole` directly).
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

  private inputTrailer(telemetry?: EditTelemetry): string[] | undefined {
    if (!telemetry) return undefined;
    const typed = Number.isFinite(telemetry.charsTyped) ? Math.max(0, Math.round(telemetry.charsTyped!)) : 0;
    const pasted = Number.isFinite(telemetry.charsPasted) ? Math.max(0, Math.round(telemetry.charsPasted!)) : 0;
    const pastes = Number.isFinite(telemetry.pasteCount) ? Math.max(0, Math.round(telemetry.pasteCount!)) : 0;
    if (!typed && !pasted && !pastes) return undefined;
    return [`Qwrite-Input: typed=${typed} pasted=${pasted} pastes=${pastes}`];
  }

  private async finish(base: string, ours: string, source: 'editor' | 'mcp' | 'review', message = 'Edit', telemetry?: EditTelemetry): Promise<SaveResponse> {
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
      // Overlap git commit + baseline fold with incremental Pandoc parsing of `final`.
      await Promise.all([
        this.write(final, { author: this.git.human, message, autosave: true, trailers: this.inputTrailer(telemetry) }, source),
        this.snapshot(final),
      ]);
    }
    return { doc: await this.payload(this.known), merged, conflicts };
  }

  async saveBlocks(req: SaveBlocksRequest): Promise<SaveResponse> {
    return this.locked(async () => {
      const base = await this.baseFor(req.baseVersion);
      const ours = await this.assemble(base, req);
      return this.finish(base.text, ours, 'editor', 'Edit', req.telemetry);
    });
  }

  async saveText(req: SaveTextRequest): Promise<SaveResponse> {
    return this.locked(async () => {
      if (typeof req.text !== 'string') throw new HttpError(400, '`text` is required');
      const base = req.baseVersion === hashText(this.known) ? this.known : (await this.baseFor(req.baseVersion)).text;
      return this.finish(base, normalizeEol(req.text), 'editor', 'Edit', req.telemetry);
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
    // Footnote definitions in the file, for verifying blocks that refer to them.
    const defSources = new Map<string, string>();
    for (const b of base.blocks) if (b.kind === 'footnote-def') for (const l of definedLabels(b.source)) defSources.set(l, b.source);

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
      const usedBefore = [...used];
      const attempt = async (mode: 'minimal' | 'fresh') => {
        used.clear();
        for (const l of usedBefore) used.add(l);
        return this.writeEdited(it.ast as PandocBlock[], origin, threads, mode, fresh, keptDefs);
      };
      const hasTables = tablesIn(it.ast).length > 0 || (!!origin && tablesIn(origin.ast).length > 0);
      let r = await attempt('minimal');
      let text = r.text;
      let emitted = r.emitted;
      this.verifyStats.checked++;
      if (!(await this.verifyBlock(text, emitted, it.ast as PandocBlock[], defSources))) {
        this.verifyStats.reconcileFailed++;
        let ok = false;
        if (r.normalized !== text && (await this.verifyBlock(r.normalized, emitted, it.ast as PandocBlock[], defSources))) {
          text = r.normalized;
          ok = true;
        }
        if (!ok && hasTables) {
          this.verifyStats.tableFallback++;
          r = await attempt('fresh');
          emitted = r.emitted;
          text = r.normalized;
          ok = await this.verifyBlock(text, emitted, it.ast as PandocBlock[], defSources);
        }
        if (!ok) {
          if (!hasTables) text = r.normalized;
          this.verifyStats.unverified++;
          console.warn(`qwrite: block ${origin?.id ?? '(new)'} did not re-parse to the intended AST; writing Pandoc's normalised output`);
        }
      }
      parts.push({ text });
      for (const d of emitted) parts.push({ text: d.replace(/\n*$/, '\n'), defLabel: definedLabels(d)[0] });
    }
    return this.finishAssemble(base, parts);
  }

  /** Counts of the post-save AST verification (see verifyBlock). */
  readonly verifyStats = { checked: 0, reconcileFailed: 0, tableFallback: 0, unverified: 0 };

  /**
   * Safety check after writing an edited block: parse the text again (with the footnote definitions it
   * refers to) and compare with the AST the editor sent, modulo formatting (see verify.ts).
   */
  private async verifyBlock(text: string, emitted: string[], intended: PandocBlock[], defSources: Map<string, string>): Promise<boolean> {
    const defs = new Map<string, string>();
    for (const d of emitted) {
      const l = definedLabels(d)[0];
      if (l) defs.set(l, d);
    }
    let full = text.replace(/\s+$/, '') + '\n';
    for (const l of new Set(refsIn(text))) {
      const d = defs.get(l) ?? defSources.get(l);
      if (d) full += '\n' + d.replace(/\s+$/, '') + '\n';
    }
    try {
      const parsed = await this.pandoc.parse(stripComments(full));
      return astEquivalent(unwrapComments(parsed), unwrapComments(intended));
    } catch {
      return false;
    }
  }

  /**
   * Serialise one edited block. Tables are written by the table writer (tables.ts) and put in as
   * placeholders, so the token-level reconcile only ever sees the prose around them; each table's
   * text is then substituted. `normalized` is the same without reconcile (Pandoc's rendering of the
   * prose, the writer's tables), the fallback when verification fails.
   */
  private async writeEdited(
    ast: PandocBlock[],
    origin: DocBlock | undefined,
    threads: Record<string, CommentThread>,
    mode: 'minimal' | 'fresh',
    fresh: () => string,
    keptDefs: Set<string>,
  ): Promise<{ text: string; normalized: string; emitted: string[] }> {
    const prep = await this.prepareTables(ast, origin, threads, mode);
    const subst = (s: string) => {
      let out = s;
      for (const [ph, t] of prep.subst) out = out.replace(ph, () => t);
      return out;
    };
    const [nw, old] = await Promise.all([
      this.serialise(prep.newAst, threads),
      origin ? this.serialise(prep.oldAst, threads) : Promise.resolve(null),
    ]);
    const emitted: string[] = [];
    let text: string;
    let normalized: string;
    if (origin && old) {
      const origSource = prep.origSource;
      // Map Pandoc's footnote numbering in the old rendering onto the labels used in the source.
      const origLabels = refsIn(origSource);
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
          text = origSource;
        } else {
          text = reconcile(origSource, oldMain, newMain);
        }
        const trail = /\s*$/.exec(origin.source)![0];
        normalized = newMain.replace(/\s+$/, '') + (trail.includes('\n') ? trail : '\n');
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
        normalized = text;
      }
      text = subst(text);
      normalized = subst(normalized);
      // Footnotes inside rewritten table cells: give them real labels.
      const noteMap = new Map<string, string>();
      for (const l of new Set([...refsIn(text), ...refsIn(normalized)])) {
        const def = prep.notes.get(l);
        if (!def) continue;
        const fin = fresh();
        noteMap.set(l, fin);
        emitted.push(def.replace(/^\[\^[^\]\s]+\]:/, `[^${fin}]:`));
      }
      if (noteMap.size) {
        text = remapRefs(text, noteMap);
        normalized = remapRefs(normalized, noteMap);
      }
      return { text, normalized, emitted };
  }

  /**
   * Replace the tables of an edited block by placeholders and write them with the table writer.
   * When the origin's tables can be located in its source (one region per table, unprefixed), each
   * new table that matches an old one is written against that region (minimal diff) and the region in
   * the original source is replaced by the same placeholder; otherwise every table is written fresh.
   */
  private async prepareTables(
    ast: PandocBlock[],
    origin: DocBlock | undefined,
    threads: Record<string, CommentThread>,
    mode: 'minimal' | 'fresh',
  ): Promise<{ newAst: PandocBlock[]; oldAst: PandocBlock[]; origSource: string; subst: Array<[string, string]>; notes: Map<string, string> }> {
    const oldAst0 = origin?.ast ?? [];
    const origSource0 = origin?.source ?? '';
    const newTables = tablesIn(ast);
    const oldTables = tablesIn(oldAst0);
    const renderer = new CellRenderer(this.pandoc, threads);
    if (!newTables.length && !oldTables.length) return { newAst: ast, oldAst: oldAst0, origSource: origSource0, subst: [], notes: renderer.notes };
    const writer = new TableWriter(renderer);
    const raw = (ph: string): PandocBlock => ({ t: 'RawBlock', c: ['markdown', ph] });
    const subst: Array<[string, string]> = [];
    // Locate the old tables in the source.
    let regions: Region[] | null = null;
    if (origin && oldTables.length) {
      if (oldAst0.length === 1 && oldAst0[0].t === 'Table') {
        const lead = /^(?:[ \t]*\n)*/.exec(origSource0)![0].length;
        regions = [{ start: lead, end: origSource0.replace(/\s+$/, '').length }];
      } else regions = findTableRegions(origSource0);
      if (regions.length !== oldTables.length || regions.some((r) => !splitTableSource(origSource0.slice(r.start, r.end)))) regions = null;
    }
    const map = regions ? matchSeq(oldTables.map((t) => canonJson(t)), newTables.map((t) => canonJson(t))) : newTables.map(() => -1);
    if (regions) {
      const texts = await Promise.all(
        newTables.map((t, j) => {
          const i = map[j];
          return writer.write(t, i >= 0 ? { source: origSource0.slice(regions![i].start, regions![i].end), ast: oldTables[i] } : null, { mode });
        }),
      );
      const ph = (i: number) => `QWTABLEPH${i}QW`;
      const phNew = (j: number) => `QWTABLENEW${j}QW`;
      newTables.forEach((_t, j) => subst.push([map[j] >= 0 ? ph(map[j]) : phNew(j), texts[j]]));
      const newAst = mapTables(ast, (_t: PandocBlock, j: number) => raw(map[j] >= 0 ? ph(map[j]) : phNew(j)));
      const oldAst = mapTables(oldAst0, (_t: PandocBlock, i: number) => raw(ph(i)));
      let origSource = origSource0;
      for (let i = regions.length - 1; i >= 0; i--) origSource = origSource.slice(0, regions[i].start) + ph(i) + origSource.slice(regions[i].end);
      return { newAst, oldAst, origSource, subst, notes: renderer.notes };
    }
    const newTexts = await Promise.all(newTables.map((t) => writer.write(t, null, { mode: 'fresh' })));
    const oldTexts = await Promise.all(oldTables.map((t) => writer.write(t, null, { mode: 'fresh' })));
    newTexts.forEach((t, j) => subst.push([`QWTABLENEW${j}QW`, t]));
    oldTexts.forEach((t, i) => subst.push([`QWTABLEOLD${i}QW`, t]));
    return {
      newAst: mapTables(ast, (_t: PandocBlock, j: number) => raw(`QWTABLENEW${j}QW`)),
      oldAst: mapTables(oldAst0, (_t: PandocBlock, i: number) => raw(`QWTABLEOLD${i}QW`)),
      origSource: origSource0,
      subst,
      notes: renderer.notes,
    };
  }

  private finishAssemble(base: Snapshot, parts: Array<{ text: string; defLabel?: string }>): string {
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

  /**
   * `set` values are serialised; `raw` values are YAML text for a key's value, kept as written (comments
   * included); `unset` keys are removed. Keys not named keep their bytes.
   */
  async patchFrontMatter(req: {
    baseVersion?: string;
    set?: Record<string, unknown>;
    unset?: string[];
    raw?: Record<string, string>;
  }): Promise<SaveResponse> {
    return this.locked(async () => {
      const { set: plain, raw } = splitRawYaml(req.set ?? {}, req.raw);
      const set: Record<string, unknown> = { ...plain };
      for (const k of Object.keys(raw)) set[k] = undefined;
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
          next = `---\n${patchYamlText('', plain, [], raw)}---\n\n${text}`;
        }
      } else {
        const inner = patchYamlText(y.inner, plain, unset, raw);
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

  /** Resolved threads are kept out of the file but logged here (one JSON object per line). */
  get resolvedLogPath(): string {
    return path.join(this.dir, '.qwrite', 'resolved-comments.jsonl');
  }

  /** The resolved-comment history, oldest first. */
  async resolvedComments(): Promise<ResolvedComment[]> {
    let raw = '';
    try {
      raw = await fs.readFile(this.resolvedLogPath, 'utf8');
    } catch {
      return [];
    }
    const out: ResolvedComment[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as ResolvedComment);
      } catch {
        /* skip a damaged line */
      }
    }
    return out;
  }

  async resolveComment(id: string, actor: Actor): Promise<SaveResponse> {
    let thread: CommentThread | undefined;
    const res = await this.applyText(
      (text) => {
        thread = parseComments(text).find((t) => t.id === id);
        if (!thread) throw new HttpError(404, `comment ${id} not found`);
        return resolveComment(text, id);
      },
      { actor, message: `Resolve ${id}`, source: actor.kind === 'ai' ? 'mcp' : 'editor', autosave: actor.kind === 'human' },
    );
    if (thread) {
      const rec: ResolvedComment = {
        id,
        anchor: thread.anchor,
        entries: thread.entries,
        resolvedBy: actor.handle,
        resolvedByKind: actor.kind,
        resolvedAt: new Date().toISOString(),
      };
      try {
        await fs.mkdir(path.dirname(this.resolvedLogPath), { recursive: true });
        await fs.appendFile(this.resolvedLogPath, JSON.stringify(rec) + '\n', 'utf8');
      } catch {
        /* the history is a convenience: never fail a resolve over it */
      }
    }
    return res;
  }

  /** A change to the whole text that the user asked for (a template applied, a document moved). */
  applyHuman(fn: (text: string) => string, message: string): Promise<SaveResponse> {
    return this.applyText(fn, { actor: this.humanActor(), message, source: 'editor' });
  }

  /** Commit-and-write used by review (reject) and MCP edits. */
  async writeAs(text: string, opts: { actor: Actor; message: string; source: 'mcp' | 'review' }): Promise<SaveResponse> {
    return this.applyText(() => text, { actor: opts.actor, message: opts.message, source: opts.source });
  }

  async broadcastDocChanged(source: 'editor' | 'external' | 'mcp' | 'review'): Promise<void> {
    this.emit({ type: 'doc-changed', version: hashText(this.known), source });
  }
}
