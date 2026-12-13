import fs from 'node:fs/promises';
import path from 'node:path';
import { OUTSIDE_EDIT_AUTHOR, PRE_HISTORY_AUTHOR, stripCommentsWithMap, type AuthorKind, type HistoryMode, type Version } from '@qwrite/core';
import { HttpError, Mutex, normalizeEol, run, slugify, type RunResult } from './util.js';
import { osFullName, readProfile } from './profile.js';

export interface Identity {
  name: string;
  email: string;
}

export const AI_EMAIL_DOMAIN = '@qwrite.local';
export const AI_IDENTITY: Identity = { name: 'Claude', email: 'claude@qwrite.local' };
/** An edit made outside qwrite by nobody known (see QwriteSettings.outsideEditAuthor). */
export const OUTSIDE_IDENTITY: Identity = { name: OUTSIDE_EDIT_AUTHOR, email: `outside-edit${AI_EMAIL_DOMAIN}` };
/** Identity of qwrite's own bookkeeping commits (baselines). */
export const QWRITE_IDENTITY: Identity = { name: 'Qwrite', email: 'qwrite@qwrite.local' };
/** The AI author when an MCP client gave no name at all. */
export const DEFAULT_AI_NAME = 'AI';
export const AUTOSAVE_TRAILER = 'Qwrite-Autosave: true';
/** Marks a commit qwrite made on behalf of an AI / MCP client / unknown outside edit. */
export const KIND_TRAILER = 'Qwrite-Author-Kind';
/** Side history: the branch commit whose document text this version mirrors. */
export const BRANCH_COMMIT_TRAILER = 'Qwrite-Branch-Commit';
/** Branch key used for a detached HEAD. */
export const DETACHED_KEY = '_detached';

/** Git identity for a non-human author name: `<slug>@qwrite.local`. */
export function aiIdentity(name?: string): Identity {
  const n = (name ?? '').trim() || DEFAULT_AI_NAME;
  if (n.toLowerCase() === 'claude') return AI_IDENTITY;
  if (n === OUTSIDE_EDIT_AUTHOR) return OUTSIDE_IDENTITY;
  const slug =
    n
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'ai';
  return { name: n, email: `${slug}${AI_EMAIL_DOMAIN}` };
}

/** Commits by qwrite's own AI identities are 'ai'; anything else is 'human' (see GitService.classify for the full rule). */
export function kindOfEmail(email: string): AuthorKind {
  return email.toLowerCase().endsWith(AI_EMAIL_DOMAIN) ? 'ai' : 'human';
}

/** The Qwrite-Author-Kind trailer of a commit message, if any. */
export function trailerKind(body: string): AuthorKind | null {
  const m = /^Qwrite-Author-Kind:\s*(ai|human)\s*$/m.exec(body);
  return m ? (m[1] as AuthorKind) : null;
}

/** True for the commit QWrite starts a side history with. */
export function isStart(body: string): boolean {
  return /^Qwrite-Start:\s*true\s*$/m.test(body);
}

/** Parse `Qwrite-Input: typed=N pasted=M pastes=K` trailers from a commit body. */
export function parseInputTrailer(body: string): { charsTyped: number; charsPasted: number; pasteCount: number } {
  const m = /^Qwrite-Input:\s*typed=(\d+)\s+pasted=(\d+)\s+pastes=(\d+)\s*$/m.exec(body);
  if (!m) return { charsTyped: 0, charsPasted: 0, pasteCount: 0 };
  return { charsTyped: Number(m[1]), charsPasted: Number(m[2]), pasteCount: Number(m[3]) };
}

function mergeInputTrailers(prevBody: string, trailers?: string[]): string[] | undefined {
  const prev = parseInputTrailer(prevBody);
  const rest = (trailers ?? []).filter((t) => !t.startsWith('Qwrite-Input:'));
  const curLine = (trailers ?? []).find((t) => t.startsWith('Qwrite-Input:')) ?? '';
  const cur = parseInputTrailer(curLine);
  const typed = prev.charsTyped + cur.charsTyped;
  const pasted = prev.charsPasted + cur.charsPasted;
  const pastes = prev.pasteCount + cur.pasteCount;
  if (typed || pasted || pastes) rest.push(`Qwrite-Input: typed=${typed} pasted=${pasted} pastes=${pastes}`);
  return rest.length ? rest : undefined;
}

/** A commit message without qwrite's trailers. */
export function stripTrailers(body: string): string {
  return body
    .split('\n')
    .filter((l) => !/^Qwrite-[A-Za-z-]+:/.test(l))
    .join('\n')
    .trim();
}

/**
 * The branch part of side-history ref names: one ref component, so branch
 * names with slashes never collide (`feature/x` -> `feature%2Fx`).
 */
export function branchKey(branch: string | null): string {
  if (!branch) return DETACHED_KEY;
  return branch.replace(/%/g, '%25').replace(/\//g, '%2F');
}

/** Per-commit author override (`.qwrite/attribution.json`), applied when building the version chain. */
export interface AuthorOverride {
  author: string;
  authorKind: AuthorKind;
  /** false: a human author who is not the user (a template's starting text). */
  self?: boolean;
}

export interface BaselineInfo {
  sha: string;
  head: string | null;
  text: string;
}

export interface CommitOptions {
  author: Identity;
  message: string;
  /** Mark as an autosave: may be squashed into the previous autosave by the same author. */
  autosave?: boolean;
  /** 'ai' adds `Qwrite-Author-Kind: ai`. Default: 'ai' for qwrite's AI identities, else none. */
  kind?: AuthorKind;
  /** Author date (ISO), for versions replayed from other commits. */
  date?: string;
  /** Side history: the branch commit this version mirrors. */
  branchCommit?: string;
  trailers?: string[];
}

export interface VersionChain {
  versions: Version[];
  /** The baseline; `head` is the commit the chain was walked from (repaired when history was rewritten). */
  baseline: BaselineInfo;
  /** True when history was rewritten and nothing better than [baseline, current] was found. */
  fellBack: boolean;
}

export interface RawCommit {
  sha: string;
  name: string;
  email: string;
  date: string;
  body: string;
  /** Document text at the commit, null when absent. */
  text: string | null;
}

export interface Classification {
  kind: AuthorKind;
  self: boolean;
}

interface GitOpts {
  input?: string | Buffer;
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
}

/**
 * All git work for one document. Uses the git CLI only.
 *
 * Two history modes (QwriteSettings.historyMode):
 *  - 'side': every version is a commit on the private ref
 *    `refs/qwrite/work/<doc>/<branch>` (tree: just the document), built with
 *    plumbing; HEAD, the index and the branches are never touched. The
 *    baseline is `refs/qwrite/base/<doc>/<branch>`. One pair per branch.
 *  - 'direct': every version is a commit on the checked-out branch; the
 *    baseline is `refs/qwrite/reviewed/<doc>`.
 * Everything else (version chain, baseline, squashing) works on "the tip":
 * the work ref in side mode, HEAD in direct mode.
 */
const MAX_BLOB_CACHE = 200;
const MAX_COMMIT_CACHE = 200;
const MAX_BASELINE_CACHE = 20;
const HEX40 = /^[0-9a-f]{40}$/;

interface CachedCommit {
  sha: string;
  parents: string[];
  name: string;
  email: string;
  date: string;
  body: string;
  text?: string | null;
}

function cacheSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value!);
}

function formatFastImportDate(date?: string): { raw: string; iso: string } {
  if (date) {
    const ms = Date.parse(date);
    if (!Number.isNaN(ms)) {
      const z = /([+-]\d\d):?(\d\d)$/.exec(date.trim());
      const tz = z ? z[1] + z[2] : '+0000';
      return { raw: `${Math.floor(ms / 1000)} ${tz}`, iso: date };
    }
  }
  const now = new Date();
  const off = -now.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  const sec = Math.floor(now.getTime() / 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  const iso = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}T${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}${sign}${hh}:${mm}`;
  return { raw: `${sec} ${sign}${hh}${mm}`, iso };
}

function fastImportPath(p: string): string {
  if (/^[^"\n\r]+$/.test(p) && !p.includes('\\')) return p;
  return `"${p.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`;
}

export class GitService {
  readonly dir: string;
  readonly file: string;
  /** Path of the document relative to the repo root, with forward slashes. */
  relPath = '';
  repoRoot = '';
  /** Absolute git dir (`.git`, or the worktree's git dir). */
  gitDir = '';
  human: Identity = { name: 'Qwrite User', email: 'user@localhost' };
  /** git's `user.name`: still the user when it differs from the name they chose (Profile.displayName). */
  gitName = '';
  /** The computer account's full name: the user's name unless they chose one (profile.ts). */
  osName = '';
  /** Folder holding profile.json (default ~/.qwrite). */
  profileDir?: string;
  mode: HistoryMode = 'direct';
  /** Side mode: branch key of the side history in use (see branchKey). */
  key = DETACHED_KEY;
  /** Commits that must keep their sha (re-attributed ones): never amended by an autosave squash. */
  pinned?: (sha: string) => Promise<boolean>;
  /** Per-identity classification overrides (QwriteSettings.authorKinds). */
  kindOverrides?: () => Promise<Record<string, AuthorKind>>;
  private lock = new Mutex();
  /** Content-addressed (immutable) caches keyed by commit SHA. */
  private blobCache = new Map<string, string | null>();
  private commitCache = new Map<string, CachedCommit>();
  private baselineCache = new Map<string, BaselineInfo>();
  private startCache = new Map<string, { sha: string; text: string } | null>();

  private cacheBlob(sha: string, text: string | null): void {
    if (HEX40.test(sha)) cacheSet(this.blobCache, sha, text, MAX_BLOB_CACHE);
  }

  private cacheCommit(c: CachedCommit): void {
    if (!HEX40.test(c.sha)) return;
    const prev = this.commitCache.get(c.sha);
    const merged: CachedCommit = { ...prev, ...c, text: c.text !== undefined ? c.text : prev?.text };
    cacheSet(this.commitCache, c.sha, merged, MAX_COMMIT_CACHE);
    if (merged.text !== undefined) this.cacheBlob(c.sha, merged.text);
  }

  constructor(public docPath: string) {
    this.docPath = path.resolve(docPath);
    this.dir = path.dirname(this.docPath);
    this.file = path.basename(this.docPath);
  }

  // ---------------------------------------------------------------------- identities

  /** The user's own identity: their email, or their name when the commit is not one of qwrite's AI identities. */
  isMe(name: string, email: string): boolean {
    const e = email.trim().toLowerCase();
    if (e && e === this.human.email.toLowerCase()) return true;
    if (kindOfEmail(email) === 'ai') return false;
    const n = name.trim();
    return !!n && this.names().includes(n);
  }

  /** The user's names: the one in use first, then their others (the computer's, git's). */
  names(): string[] {
    return [...new Set([this.human.name, this.osName, this.gitName].filter(Boolean))];
  }

  /** The name used when the user chose none. */
  get defaultName(): string {
    return this.osName || this.gitName;
  }

  /** Change the name the user's edits carry (null: the default). */
  setDisplayName(n: string | null): void {
    this.human = { ...this.human, name: n || this.defaultName || 'Qwrite User' };
  }

  /**
   * Who a commit is: the user ('human', self); else an override from the settings; else the
   * `Qwrite-Author-Kind` trailer qwrite puts on AI commits; else qwrite's AI email domain (older
   * commits); else another human (a collaborator).
   */
  async classifier(): Promise<(name: string, email: string, body?: string) => Classification> {
    let ov: Record<string, AuthorKind> = {};
    try {
      ov = (await this.kindOverrides?.()) ?? {};
    } catch {
      /* settings unreadable */
    }
    return (name, email, body = '') => {
      if (this.isMe(name, email)) return { kind: 'human', self: true };
      const o = (email.trim() ? ov[email.trim().toLowerCase()] : undefined) ?? ov[name.trim().toLowerCase()];
      if (o === 'ai' || o === 'human') return { kind: o, self: false };
      const t = trailerKind(body);
      if (t) return { kind: t, self: false };
      return { kind: kindOfEmail(email), self: false };
    };
  }

  /** Legacy helper: the kind of an identity without overrides or trailers. */
  kindOf(name: string, email: string): AuthorKind {
    return this.isMe(name, email) ? 'human' : kindOfEmail(email) === 'ai' ? 'ai' : 'human';
  }

  /** Author of a commit. */
  async commitAuthor(sha: string): Promise<Identity> {
    const [name, email] = (await this.git(['log', '-1', '--format=%an%x1f%ae', sha])).trim().split('\x1f');
    return { name: name ?? '', email: email ?? '' };
  }

  /** The parent's text of the document at a commit's first parent ('' when it did not exist). */
  async readParent(sha: string): Promise<string> {
    const p = await this.gitRaw(['rev-parse', '--verify', '-q', `${sha}^`]);
    if (p.code !== 0) return '';
    return (await this.readAt(p.stdout.toString().trim())) ?? '';
  }

  // ---------------------------------------------------------------------- refs

  get slug(): string {
    return slugify(this.relPath);
  }

  /** Direct-mode baseline (and where documents opened before side history kept theirs). */
  get legacyBaselineRef(): string {
    return `refs/qwrite/reviewed/${this.slug}`;
  }

  get workRef(): string {
    return `refs/qwrite/work/${this.slug}/${this.key}`;
  }

  get baselineRef(): string {
    return this.mode === 'side' ? `refs/qwrite/base/${this.slug}/${this.key}` : this.legacyBaselineRef;
  }

  /** Serialise a git critical section (commit, baseline updates). Not re-entrant. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.lock.run(fn);
  }

  async gitRaw(args: string[], opts: GitOpts = {}): Promise<RunResult> {
    return run('git', ['-c', 'core.quotepath=off', ...args], {
      // Pathspecs (relPath) are relative to the repository root.
      cwd: opts.cwd ?? (this.repoRoot || this.dir),
      input: opts.input,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env ?? {}) },
      timeoutMs: opts.timeoutMs,
    });
  }

  async git(args: string[], opts: GitOpts = {}): Promise<string> {
    const r = await this.gitRaw(args, opts);
    if (r.code !== 0) throw new HttpError(500, `git ${args[0]} failed: ${r.stderr.trim().slice(0, 400)}`);
    return r.stdout.toString('utf8');
  }

  private async readLooseRef(ref: string): Promise<string | null> {
    if (!this.gitDir) return null;
    try {
      const raw = (await fs.readFile(path.join(this.gitDir, ref), 'utf8')).trim();
      if (HEX40.test(raw)) return raw;
      if (raw.startsWith('ref:')) {
        const target = raw.slice(4).trim();
        if (target.startsWith('refs/') && !target.includes('..')) return this.readLooseRef(target);
      }
    } catch {
      /* not a loose ref (packed or missing) */
    }
    return null;
  }

  async refSha(ref: string): Promise<string | null> {
    if (ref === 'HEAD' || (ref.startsWith('refs/') && !ref.includes('..') && !/[\^~:@{\s]/.test(ref))) {
      const loose = await this.readLooseRef(ref);
      if (loose) return loose;
    }
    const r = await this.gitRaw(['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
    return r.code === 0 ? r.stdout.toString().trim() : null;
  }

  private async readCommitMeta(sha: string): Promise<CachedCommit> {
    const hit = this.commitCache.get(sha);
    if (hit) return hit;
    const raw = await this.git(['log', '-1', '--format=%P%x1f%an%x1f%ae%x1f%aI%x1f%B', sha]);
    const [pStr = '', name = '', email = '', date = '', body = ''] = raw.split('\x1f');
    const c: CachedCommit = {
      sha,
      parents: pStr.trim() ? pStr.trim().split(/\s+/) : [],
      name,
      email: email.trim(),
      date: date.trim(),
      body,
    };
    this.cacheCommit(c);
    return c;
  }

  /** The checked-out branch (null when detached), read from the git dir's HEAD file (no process). */
  async currentBranch(): Promise<string | null> {
    try {
      const head = (await fs.readFile(path.join(this.gitDir, 'HEAD'), 'utf8')).trim();
      const m = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
      return m ? m[1] : null;
    } catch {
      const r = await this.gitRaw(['symbolic-ref', '-q', 'HEAD']);
      const s = r.stdout.toString().trim();
      return r.code === 0 && s.startsWith('refs/heads/') ? s.slice('refs/heads/'.length) : null;
    }
  }

  /** Find the repository (made if there is none) and the identities. */
  private async locate(): Promise<void> {
    const inside = await this.gitRaw(['rev-parse', '--show-toplevel']);
    if (inside.code !== 0) {
      await this.git(['init']);
    }
    const root = (await this.git(['rev-parse', '--show-toplevel'], { cwd: this.dir })).trim();
    const prefix = (await this.git(['rev-parse', '--show-prefix'], { cwd: this.dir })).trim();
    this.gitDir = path.resolve(this.dir, (await this.git(['rev-parse', '--absolute-git-dir'], { cwd: this.dir })).trim());
    this.repoRoot = path.resolve(root);
    this.relPath = prefix + this.file;

    const name = (await this.gitRaw(['config', 'user.name'])).stdout.toString().trim();
    const email = (await this.gitRaw(['config', 'user.email'])).stdout.toString().trim();
    this.gitName = name;
    const chosen = (await readProfile(this.profileDir)).displayName;
    this.osName = await osFullName();
    this.human = { name: chosen || this.defaultName || this.human.name, email: email || this.human.email };
  }

  /**
   * A document that moved: side history for its new path, made from its old one (`from`), with the same authors,
   * dates and messages, and what is pending still pending. `rewrite` changes each version's text (its links and
   * formats). Call before the document is opened here. Returns old sha -> new sha.
   */
  async takeHistory(from: GitService, rewrite: (text: string) => string): Promise<Record<string, string>> {
    this.mode = 'side';
    await this.locate();
    this.key = branchKey(await this.currentBranch());
    const base = await from.readBaseline();
    const tip = await from.tipSha();
    const commits = base && tip ? (await from.logCommits(tip)).filter((c) => c.text !== null) : [];
    if (!base || !commits.length) return {};
    // One fast-import: a process per version would take minutes for a long history.
    const data = (s: string) => `data ${Buffer.byteLength(s)}\n${s}\n`;
    const who = (c: RawCommit) => {
      const z = /([+-]\d\d):?(\d\d)$/.exec(c.date);
      return `${c.name.replace(/[<>\n]/g, '')} <${c.email.replace(/[<>\n]/g, '')}> ${Math.floor(Date.parse(c.date) / 1000)} ${z ? z[1] + z[2] : '+0000'}`;
    };
    const input = commits
      .map((c, i) => {
        const message = c.body.replace(new RegExp(`^${BRANCH_COMMIT_TRAILER}:.*\\n?`, 'gm'), '').trimEnd() + '\n';
        return `commit ${this.workRef}\nmark :${i + 1}\nauthor ${who(c)}\ncommitter ${who(c)}\n${data(message)}${i ? '' : 'deleteall\n'}M 100644 inline ${this.relPath}\n${data(rewrite(c.text!))}\nget-mark :${i + 1}\n`;
      })
      .join('');
    const shas = (await this.git(['fast-import', '--quiet', '--force'], { input: `${input}done\n` })).trim().split(/\s+/);
    if (shas.length !== commits.length) throw new HttpError(500, 'The history could not be moved');
    const map = Object.fromEntries(commits.map((c, i) => [c.sha, shas[i]]));
    await this.writeBaseline(rewrite(base.text), (base.head && map[base.head]) || null, { fresh: true });
    return map;
  }

  /** Prepare the repo: init if needed, resolve identities, prepare the history and the baseline. Returns migrated shas (old -> new). */
  async init(): Promise<{ migrated?: Record<string, string> }> {
    await this.locate();
    const out: { migrated?: Record<string, string> } = {};
    await this.exclusive(async () => {
      if (this.mode === 'side') {
        this.key = branchKey(await this.currentBranch());
        if (!(await this.refSha(this.workRef))) {
          const disk = normalizeEol(await fs.readFile(this.docPath, 'utf8'));
          const m = await this.migrateLegacy(disk);
          if (m) out.migrated = m;
          else await this.startFresh(disk);
        }
        return;
      }
      const head = await this.headSha();
      const tracked = head ? (await this.readAt(head)) !== null : false;
      if (!head || !tracked) {
        await this.git(['add', '--', this.relPath]);
        await this.commitIndexed({ author: this.human, message: `Add ${this.file}` }, !head);
      }
      if (!(await this.readBaseline())) {
        const text = normalizeEol(await fs.readFile(this.docPath, 'utf8'));
        await this.writeBaseline(text, await this.headSha());
      }
    });
    return out;
  }

  async headSha(): Promise<string | null> {
    return this.refSha('HEAD');
  }

  /** The newest version: the work ref (side) or HEAD (direct). */
  async tipSha(): Promise<string | null> {
    return this.mode === 'side' ? this.refSha(this.workRef) : this.headSha();
  }

  async tipText(): Promise<string | null> {
    const t = await this.tipSha();
    return t ? this.readAt(t) : null;
  }

  /** Document text at a commit (LF-normalised), or null if absent. */
  async readAt(sha: string): Promise<string | null> {
    if (this.blobCache.has(sha)) return this.blobCache.get(sha)!;
    const r = await this.gitRaw(['cat-file', 'blob', `${sha}:${this.relPath}`]);
    const text = r.code === 0 ? normalizeEol(r.stdout.toString('utf8')) : null;
    this.cacheBlob(sha, text);
    return text;
  }

  /** Many blobs in one `git cat-file --batch` run (`<rev>:<path>` specs); null for missing ones. */
  async readBlobs(specs: string[]): Promise<Array<string | null>> {
    if (!specs.length) return [];
    const r = await this.gitRaw(['cat-file', '--batch'], { input: specs.join('\n') + '\n' });
    if (r.code !== 0) return Promise.all(specs.map(async (s) => {
      const x = await this.gitRaw(['cat-file', 'blob', s]);
      return x.code === 0 ? normalizeEol(x.stdout.toString('utf8')) : null;
    }));
    const buf = r.stdout;
    const out: Array<string | null> = [];
    let pos = 0;
    for (let i = 0; i < specs.length; i++) {
      const nl = buf.indexOf(0x0a, pos);
      if (nl < 0) {
        out.push(null);
        continue;
      }
      const header = buf.subarray(pos, nl).toString('utf8');
      pos = nl + 1;
      const m = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
      if (!m) {
        out.push(null); // "<spec> missing" / ambiguous
        continue;
      }
      const size = Number(m[2]);
      const body = buf.subarray(pos, pos + size);
      pos += size + 1;
      out.push(m[1] === 'blob' ? normalizeEol(body.toString('utf8')) : null);
    }
    return out;
  }

  async isAncestor(a: string, b: string): Promise<boolean> {
    if (a === b) return true;
    // Fast path: walk cached commit parents before spawning git.
    let cur: string | undefined = b;
    for (let i = 0; i < 64 && cur; i++) {
      const c = this.commitCache.get(cur);
      if (!c) break;
      if (c.parents.includes(a)) return true;
      cur = c.parents.length === 1 ? c.parents[0] : undefined;
    }
    return (await this.gitRaw(['merge-base', '--is-ancestor', a, b])).code === 0;
  }

  private async onRemote(sha: string): Promise<boolean> {
    const r = await this.gitRaw(['branch', '-r', '--contains', sha]);
    return r.code === 0 && r.stdout.toString().trim() !== '';
  }

  /** Fast check: true if there are definitely no refs under `refs/qwrite-remote/`. */
  private async hasRemoteWorkRefs(): Promise<boolean> {
    if (!this.gitDir) return true;
    try {
      await fs.access(path.join(this.gitDir, 'refs', 'qwrite-remote'));
      return true;
    } catch {
      /* no loose remote work refs; check packed-refs */
    }
    try {
      const packed = await fs.readFile(path.join(this.gitDir, 'packed-refs'), 'utf8');
      return packed.includes('refs/qwrite-remote/');
    } catch {
      return false;
    }
  }

  /** Side mode: true when `sha` has been pushed as review state (it is in a fetched/pushed copy of the work ref). */
  async pushedWork(sha: string): Promise<boolean> {
    if (!(await this.hasRemoteWorkRefs())) return false;
    const r = await this.gitRaw(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/qwrite-remote/']);
    if (r.code !== 0) return false;
    const suffix = `/work/${this.slug}/${this.key}`;
    for (const line of r.stdout.toString().split('\n')) {
      const [ref, obj] = line.trim().split(' ');
      if (ref && obj && ref.endsWith(suffix) && (obj === sha || (await this.isAncestor(sha, obj)))) return true;
    }
    return false;
  }

  identityEnv(id: Identity, date?: string): Record<string, string> {
    const env: Record<string, string> = {
      GIT_AUTHOR_NAME: id.name,
      GIT_AUTHOR_EMAIL: id.email,
      GIT_COMMITTER_NAME: id.name,
      GIT_COMMITTER_EMAIL: id.email,
    };
    if (date) env.GIT_AUTHOR_DATE = date;
    return env;
  }

  private messageOf(opts: CommitOptions): string {
    const tr: string[] = [];
    if (opts.autosave) tr.push(AUTOSAVE_TRAILER);
    const kind = opts.kind ?? (kindOfEmail(opts.author.email) === 'ai' ? 'ai' : undefined);
    if (kind === 'ai') tr.push(`${KIND_TRAILER}: ai`);
    if (opts.branchCommit) tr.push(`${BRANCH_COMMIT_TRAILER}: ${opts.branchCommit}`);
    tr.push(...(opts.trailers ?? []));
    const msg = opts.message.trim() || 'Edit';
    return tr.length ? `${msg}\n\n${tr.join('\n')}\n` : `${msg}\n`;
  }

  private async commitIndexed(opts: CommitOptions, unborn: boolean, amend = false): Promise<void> {
    const args = ['-c', 'commit.gpgsign=false', 'commit', '--no-verify', '--quiet', '-F', '-'];
    if (amend) args.push('--amend');
    if (!unborn) args.push('--only');
    args.push('--', this.relPath);
    await this.git(args, { input: this.messageOf(opts), env: this.identityEnv(opts.author, opts.date) });
  }

  /** A tree holding only the document (at its repo-relative path) with this text. */
  async docTree(text: string): Promise<string> {
    const blob = (await this.git(['hash-object', '-w', '--no-filters', '--stdin'], { input: text })).trim();
    const parts = this.relPath.split('/');
    let entry = `100644 blob ${blob}\t${parts[parts.length - 1]}\n`;
    let tree = '';
    for (let i = parts.length - 1; i >= 0; i--) {
      tree = (await this.git(['mktree'], { input: entry })).trim();
      if (i > 0) entry = `040000 tree ${tree}\t${parts[i - 1]}\n`;
    }
    return tree;
  }

  /** A commit of the document-only tree, built with plumbing (no hooks, no signing: it is private bookkeeping). */
  async commitText(text: string, parents: string[], opts: CommitOptions): Promise<string> {
    const tree = await this.docTree(text);
    const args = ['-c', 'commit.gpgsign=false', 'commit-tree', tree];
    for (const p of parents) args.push('-p', p);
    args.push('-F', '-');
    return (await this.git(args, { input: this.messageOf(opts), env: this.identityEnv(opts.author, opts.date) })).trim();
  }

  /**
   * Create a document-only commit and update `ref` in a single `git fast-import` process
   * (replacing hash-object + mktree(s) + commit-tree + update-ref).
   */
  private async commitToRef(ref: string, text: string, parents: string[], opts: CommitOptions): Promise<string> {
    const msg = this.messageOf(opts);
    const { raw: dt, iso } = formatFastImportDate(opts.date);
    const name = opts.author.name.replace(/[<>\n\r]/g, '');
    const email = opts.author.email.replace(/[<>\n\r]/g, '');
    const who = `${name} <${email}> ${dt}`;
    const data = (s: string) => `data ${Buffer.byteLength(s, 'utf8')}\n${s}\n`;
    let input = '';
    if (parents.length === 0) input += `reset ${ref}\n`;
    input += `commit ${ref}\nmark :1\nauthor ${who}\ncommitter ${who}\n${data(msg)}`;
    if (parents.length > 0) {
      input += `from ${parents[0]}\n`;
      for (const p of parents.slice(1)) input += `merge ${p}\n`;
    }
    input += `deleteall\nM 100644 inline ${fastImportPath(this.relPath)}\n${data(text)}get-mark :1\ndone\n`;
    const sha = (await this.git(['fast-import', '--quiet', '--force'], { input })).trim();
    this.cacheCommit({ sha, parents: [...parents], name, email, date: iso, body: msg, text });
    if (parents.length === 1 && this.startCache.has(parents[0])) {
      cacheSet(this.startCache, sha, this.startCache.get(parents[0])!, 64);
    }
    return sha;
  }

  /**
   * Record a version of the document. Side mode: a commit on the work ref (`text`, default the file
   * on disk); direct mode: a commit of the document (and only the document) on the branch. Returns
   * the new tip sha, or null when the tip already holds that text. Squashes consecutive autosaves by
   * the same author.
   */
  async commitDoc(opts: CommitOptions, text?: string): Promise<string | null> {
    return this.exclusive(() => (this.mode === 'side' ? this.recordSide(opts, text) : this.commitDirect(opts)));
  }

  private async recordSide(opts: CommitOptions, text?: string): Promise<string | null> {
    const cur = text ?? normalizeEol(await fs.readFile(this.docPath, 'utf8'));
    const ref = this.workRef;
    const tip = await this.refSha(ref);
    if (tip && (await this.readAt(tip)) === cur) return null;
    let parent = tip;
    let commitOpts = opts;
    if (tip && opts.autosave) {
      const meta = await this.readCommitMeta(tip);
      const base = await this.readBaseline();
      if (
        meta.body.includes(AUTOSAVE_TRAILER) &&
        meta.email === opts.author.email &&
        base?.head !== tip &&
        !(await this.pushedWork(tip)) &&
        !(await this.pinned?.(tip))
      ) {
        const p = meta.parents[0] ?? null;
        // Squashing must not produce an empty commit (the edit went back to the parent's text).
        if (p && (await this.readAt(p)) !== cur) {
          parent = p;
          commitOpts = { ...opts, trailers: mergeInputTrailers(meta.body, opts.trailers) };
        }
      }
    }
    return this.commitToRef(ref, cur, parent ? [parent] : [], commitOpts);
  }

  private async commitDirect(opts: CommitOptions): Promise<string | null> {
    const head = await this.headSha();
    const cur = normalizeEol(await fs.readFile(this.docPath, 'utf8'));
    if (head && (await this.readAt(head)) === cur) return null;

    await this.git(['add', '--', this.relPath]);
    let amend = false;
    let commitOpts = opts;
    if (head && opts.autosave) {
      const msg = (await this.git(['log', '-1', '--format=%B%x1f%ae', head])).split('\x1f');
      const base = await this.readBaseline();
      if (
        msg[0].includes(AUTOSAVE_TRAILER) &&
        msg[1].trim() === opts.author.email &&
        base?.head !== head &&
        !(await this.onRemote(head)) &&
        !(await this.pinned?.(head))
      ) {
        amend = true;
        // Squashing must not produce an empty commit (the edit went back to the parent's text).
        const parent = await this.gitRaw(['rev-parse', '--verify', '-q', `${head}^`]);
        if (parent.code === 0 && (await this.readAt(parent.stdout.toString().trim())) === cur) amend = false;
        if (amend) commitOpts = { ...opts, trailers: mergeInputTrailers(msg[0], opts.trailers) };
      }
    }
    await this.commitIndexed(commitOpts, !head, amend);
    return this.headSha();
  }

  // ---------------------------------------------------------------------- side history: branches, start, migration

  /**
   * Side mode: follow the checked-out branch. Each branch has its own work ref and baseline; a
   * branch seen for the first time starts fresh (baseline = `disk`, nothing pending).
   * Returns 'same', 'switched' (to a branch with existing side history) or 'fresh'.
   */
  async followBranch(disk: string): Promise<'same' | 'switched' | 'fresh'> {
    if (this.mode !== 'side') return 'same';
    const key = branchKey(await this.currentBranch());
    if (key === this.key) return 'same';
    return this.exclusive(async () => {
      this.key = key;
      if (await this.refSha(this.workRef)) return 'switched';
      await this.startFresh(disk);
      return 'fresh';
    });
  }

  /** Start side history for the current branch: a root version holding `text`, and a baseline at it. Holds the git lock. */
  private async startFresh(text: string): Promise<void> {
    const branch = await this.currentBranch();
    const root = await this.commitText(text, [], {
      author: this.human,
      message: `Start qwrite history${branch ? ` on ${branch}` : ''}`,
      trailers: ['Qwrite-Start: true'],
    });
    await this.git(['update-ref', this.workRef, root]);
    await this.writeBaseline(text, root, { fresh: true });
  }

  /**
   * A document that was edited in direct mode (its baseline is `refs/qwrite/reviewed/<doc>`):
   * replay the pending chain (baseline, each branch commit of the document since Qwrite-Head, the
   * file on disk) onto a new work ref with the same authors, messages, dates and trailers, and cut
   * the side baseline at its root. Nothing pending is lost. The old ref is kept as
   * `refs/qwrite/migrated/<doc>`. Returns old sha -> new sha (for attribution overrides), or null
   * when there is nothing to migrate. Holds the git lock.
   */
  private async migrateLegacy(disk: string): Promise<Record<string, string> | null> {
    const legacyRef = this.legacyBaselineRef;
    const lsha = await this.refSha(legacyRef);
    if (!lsha) return null;
    const legacy = await this.readBaselineAt(legacyRef);
    if (!legacy) return null;
    const head = await this.headSha();
    let commits: RawCommit[] = [];
    if (legacy.head && head && (await this.isAncestor(legacy.head, head)) && legacy.head !== head) {
      commits = (await this.logCommits(`${legacy.head}..${head}`)).filter((c) => c.text !== null);
    }
    const map: Record<string, string> = {};
    const root = await this.commitText(legacy.text, [], {
      author: this.human,
      message: 'Start qwrite history (moved from branch commits)',
      trailers: ['Qwrite-Start: true', `Qwrite-Migrated-From: ${lsha}`],
    });
    let prev = root;
    let last = legacy.text;
    for (const c of commits) {
      const sha = await this.commitText(c.text!, [prev], {
        author: { name: c.name, email: c.email },
        message: stripTrailers(c.body),
        autosave: c.body.includes(AUTOSAVE_TRAILER),
        kind: trailerKind(c.body) ?? (kindOfEmail(c.email) === 'ai' ? 'ai' : undefined),
        date: c.date,
        trailers: [`Qwrite-Migrated-From: ${c.sha}`],
      });
      map[c.sha] = sha;
      prev = sha;
      last = c.text!;
    }
    if (last !== disk) {
      const holds = head && (await this.readAt(head)) === disk;
      const who = holds ? await this.commitAuthor(head!) : OUTSIDE_IDENTITY;
      prev = await this.commitText(disk, [prev], { author: who, message: 'External edit', ...(holds ? { branchCommit: head! } : {}) });
    }
    await this.git(['update-ref', this.workRef, prev]);
    await this.writeBaseline(legacy.text, root, { fresh: true });
    await this.git(['update-ref', `refs/qwrite/migrated/${this.slug}`, lsha]);
    await this.git(['update-ref', '-d', legacyRef, lsha]);
    return map;
  }

  /**
   * Switch the history mode of an open document. To side: the direct-mode chain is migrated (or a
   * fresh side history started). To direct: the caller must make sure nothing is pending; the
   * document is committed to the branch and the direct baseline is cut there.
   */
  async setMode(mode: HistoryMode): Promise<Record<string, string> | null> {
    if (mode === this.mode) return null;
    return this.exclusive(async () => {
      const disk = normalizeEol(await fs.readFile(this.docPath, 'utf8'));
      if (mode === 'side') {
        this.mode = 'side';
        this.key = branchKey(await this.currentBranch());
        const m = await this.migrateLegacy(disk);
        if (!m && !(await this.refSha(this.workRef))) await this.startFresh(disk);
        return m;
      }
      this.mode = 'direct';
      await this.commitDirect({ author: this.human, message: `Edit ${this.file}` });
      await this.writeBaseline(disk, await this.headSha());
      return null;
    });
  }

  // ---------------------------------------------------------------------- baseline

  /** Sha of the baseline commit, or null. */
  async baselineSha(): Promise<string | null> {
    return this.refSha(this.baselineRef);
  }

  /**
   * The newest commit a baseline may name as Qwrite-Head without stopping the
   * next autosave from being squashed into the tip: the tip's parent when the tip is a
   * squashable autosave (amending keeps the parent, so it stays an ancestor),
   * else the tip.
   */
  async squashSafeHead(): Promise<string | null> {
    const tip = await this.tipSha();
    if (!tip) return null;
    const meta = await this.readCommitMeta(tip);
    if (!meta.body.includes(AUTOSAVE_TRAILER) || meta.email !== this.human.email) return tip;
    return meta.parents[0] ?? tip;
  }

  async readBaseline(): Promise<BaselineInfo | null> {
    return this.readBaselineAt(this.baselineRef);
  }

  private async readBaselineAt(ref: string): Promise<BaselineInfo | null> {
    const sha = await this.refSha(ref);
    if (!sha) return null;
    const hit = this.baselineCache.get(sha);
    if (hit) return hit;
    const [meta, text] = await Promise.all([this.readCommitMeta(sha), this.readAt(sha)]);
    const m = /^Qwrite-Head:\s*([0-9a-f]{7,40})\s*$/m.exec(meta.body);
    // Baselines hold prose only; ones written before that rule may still contain comment markup.
    const info: BaselineInfo = { sha, head: m ? m[1] : null, text: stripCommentsWithMap(text ?? '').text };
    cacheSet(this.baselineCache, sha, info, MAX_BASELINE_CACHE);
    return info;
  }

  /** Write a synthetic baseline commit with git plumbing; the ref now points at it. */
  async writeBaseline(text: string, head: string | null, opts: { fresh?: boolean } = {}): Promise<string> {
    text = stripCommentsWithMap(text).text; // the baseline never holds comment markup
    const old = opts.fresh ? null : await this.refSha(this.baselineRef);
    const commit = await this.commitToRef(this.baselineRef, text, old ? [old] : [], {
      author: QWRITE_IDENTITY,
      message: 'Qwrite baseline',
      kind: 'human', // bookkeeping: no AI trailer
      trailers: [`Qwrite-Head: ${head ?? ''}`],
    });
    cacheSet(this.baselineCache, commit, { sha: commit, head, text }, MAX_BASELINE_CACHE);
    return commit;
  }

  // ---------------------------------------------------------------------- versions

  /** Commits of `range` that touch the document, oldest first, with the document text at each. */
  async logCommits(range: string, extra: string[] = []): Promise<RawCommit[]> {
    // Fast path for `start..tip` when all commits in the linear chain are already cached.
    if (extra.length === 0) {
      const m = /^([0-9a-f]{40})\.\.([0-9a-f]{40})$/.exec(range);
      if (m) {
        const [, start, tip] = m;
        const chain: RawCommit[] = [];
        let cur: string | undefined = tip;
        for (let i = 0; i < 100 && cur && cur !== start; i++) {
          const c = this.commitCache.get(cur);
          if (!c || c.text === undefined || c.parents.length !== 1) {
            cur = undefined;
            break;
          }
          chain.push({ sha: c.sha, name: c.name, email: c.email, date: c.date, body: c.body, text: c.text });
          cur = c.parents[0];
        }
        if (cur === start) return chain.reverse();
      }
    }
    const log = await this.git(['log', '--reverse', ...extra, '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%B%x1e', range, '--', this.relPath]);
    const recs: Array<Omit<RawCommit, 'text'> & { parents: string[] }> = [];
    for (const rec of log.split('\x1e')) {
      const r = rec.replace(/^\n+/, '');
      if (!r.trim()) continue;
      const [sha, pStr = '', name, email, date, body] = r.split('\x1f');
      recs.push({ sha, parents: pStr.trim() ? pStr.trim().split(/\s+/) : [], name, email, date, body: body ?? '' });
    }
    const texts = await this.readBlobs(recs.map((r) => `${r.sha}:${this.relPath}`));
    return recs.map((r, i) => {
      const text = texts[i];
      this.cacheCommit({ sha: r.sha, parents: r.parents, name: r.name, email: r.email.trim(), date: r.date.trim(), body: r.body, text });
      return { sha: r.sha, name: r.name, email: r.email, date: r.date, body: r.body, text };
    });
  }

  /**
   * History was rewritten (rebase, amend, reset, or a replaced work ref): the baseline's Qwrite-Head
   * is no longer an ancestor of the tip. Find where to walk from instead: the newest commit in the
   * tip's history whose document text is the baseline text, else the merge base of the old head and
   * the tip. Null when neither exists.
   */
  private async recoverStart(baseline: BaselineInfo, tip: string): Promise<string | null> {
    const shas = (await this.git(['log', '-n', '60', '--format=%H', tip, '--', this.relPath])).split('\n').map((s) => s.trim()).filter(Boolean);
    const texts = await this.readBlobs(shas.map((s) => `${s}:${this.relPath}`));
    for (let i = 0; i < shas.length; i++) {
      const t = texts[i];
      if (t !== null && stripCommentsWithMap(t).text === baseline.text) return shas[i];
    }
    if (baseline.head) {
      const r = await this.gitRaw(['merge-base', baseline.head, tip]);
      if (r.code === 0) return r.stdout.toString().trim() || null;
    }
    return null;
  }

  /**
   * The chain of versions for computeChanges: [baseline, commits since Qwrite-Head..., working].
   * `overrides` re-attribute commits by sha (history itself is never rewritten).
   */
  async versionChain(workingText: string, overrides: Record<string, AuthorOverride> = {}): Promise<VersionChain> {
    let baseline = await this.readBaseline();
    if (!baseline) {
      await this.exclusive(async () => {
        await this.writeBaseline(workingText, await this.tipSha());
      });
      baseline = (await this.readBaseline())!;
    }
    const cls = await this.classifier();
    const versions: Version[] = [
      { text: baseline.text, author: this.human.name, authorKind: 'human', self: true, sha: baseline.sha, message: 'Baseline' },
    ];
    const tip = await this.tipSha();
    let fellBack = false;
    let start: string | null = baseline.head;
    if (!(start && tip && (await this.isAncestor(start, tip)))) {
      start = tip ? await this.recoverStart(baseline, tip) : null;
      if (start) baseline = { ...baseline, head: start };
      else fellBack = true;
    }
    if (!fellBack && start && tip && start !== tip) {
      for (const c of await this.logCommits(`${start}..${tip}`)) {
        if (c.text === null) continue;
        const o = overrides[c.sha];
        const k = cls(c.name, c.email, c.body);
        versions.push({
          text: c.text,
          author: o?.author ?? (k.self ? this.human.name : c.name),
          authorKind: o?.authorKind ?? k.kind,
          self: o ? (o.self ?? o.authorKind === 'human') : k.self,
          sha: c.sha,
          message: stripTrailers(c.body),
          date: c.date,
        });
      }
    }
    const last = versions[versions.length - 1];
    if (last.text !== workingText || versions.length === 1) {
      if (fellBack) {
        // Nothing better known: the branch commit that holds this text, else the user.
        const head = this.mode === 'direct' ? tip : await this.headSha();
        let who: Version = { text: workingText, author: this.human.name, authorKind: 'human', self: true };
        if (head && (await this.readAt(head)) === workingText) {
          const log = (await this.git(['log', '-1', '--format=%an%x1f%ae%x1f%aI%x1f%B', head])).split('\x1f');
          const k = cls(log[0], log[1], log[3]);
          const o = overrides[head];
          who = {
            text: workingText,
            author: o?.author ?? (k.self ? this.human.name : log[0]),
            authorKind: o?.authorKind ?? k.kind,
            self: o ? (o.self ?? o.authorKind === 'human') : k.self,
            sha: head,
            message: stripTrailers(log[3] ?? ''),
            date: log[2],
          };
        }
        versions.push(who);
      } else {
        // Uncommitted content: an edit outside qwrite the watcher has not recorded yet. Nobody is known.
        const outside = last.text !== workingText;
        versions.push({
          text: workingText,
          author: outside ? OUTSIDE_IDENTITY.name : this.human.name,
          authorKind: outside ? 'ai' : 'human',
          self: !outside,
          message: outside ? 'External edit' : undefined,
        });
      }
    }
    return { versions, baseline, fellBack };
  }

  /** Side history: the version QWrite started this branch's history with (`Qwrite-Start: true`), if any. */
  async startVersion(): Promise<{ sha: string; text: string } | null> {
    if (this.mode !== 'side') return null;
    const tip = await this.refSha(this.workRef);
    if (!tip) return null;
    if (this.startCache.has(tip)) return this.startCache.get(tip)!;
    const roots = (await this.git(['rev-list', '--max-parents=0', tip])).split('\n').map((x) => x.trim()).filter(Boolean);
    if (roots.length !== 1) {
      cacheSet(this.startCache, tip, null, 64);
      return null;
    }
    const meta = await this.readCommitMeta(roots[0]);
    if (!isStart(meta.body)) {
      cacheSet(this.startCache, tip, null, 64);
      return null;
    }
    const res = { sha: roots[0], text: (await this.readAt(roots[0])) ?? '' };
    cacheSet(this.startCache, tip, res, 64);
    return res;
  }

  /**
   * Every recorded version of the document, oldest first, for statistics: side mode, the whole work
   * ref of the current branch (from its start); direct mode, the branch's first-parent history of the
   * document (the last `limit` commits). The working text is appended when it differs from the tip.
   * Authors are classified and overridden exactly as in versionChain.
   */
  async fullHistory(workingText: string, overrides: Record<string, AuthorOverride> = {}, limit = 5000): Promise<Version[]> {
    const tip = await this.tipSha();
    const cls = await this.classifier();
    const versions: Version[] = [];
    if (tip) {
      const extra = ['--first-parent', '-n', String(limit)];
      // `log -n` keeps the newest commits; --reverse is applied after the limit.
      for (const c of await this.logCommits(tip, extra)) {
        if (c.text === null) continue;
        const o = overrides[c.sha];
        if (!o && versions.length === 0 && isStart(c.body) && c.text.trim()) {
          // The text that was in the file when QWrite started: nobody recorded who wrote it.
          versions.push({ text: c.text, author: PRE_HISTORY_AUTHOR, authorKind: 'human', self: false, sha: c.sha, message: stripTrailers(c.body), date: c.date });
          continue;
        }
        const k = cls(c.name, c.email, c.body);
        versions.push({
          text: c.text,
          author: o?.author ?? (k.self ? this.human.name : c.name),
          authorKind: o?.authorKind ?? k.kind,
          self: o ? (o.self ?? o.authorKind === 'human') : k.self,
          sha: c.sha,
          message: stripTrailers(c.body),
          date: c.date,
        });
      }
    }
    const last = versions[versions.length - 1];
    if (!last || last.text !== workingText) {
      // Uncommitted: an outside edit nobody has recorded yet (or no history at all: the user's).
      const outside = !!last;
      versions.push({
        text: workingText,
        author: outside ? OUTSIDE_IDENTITY.name : this.human.name,
        authorKind: outside ? 'ai' : 'human',
        self: !outside,
        date: new Date().toISOString(),
      });
    }
    return versions;
  }

  /** Sum typed/pasted input counters recorded in `Qwrite-Input:` commit trailers across the document's history. */
  async inputTelemetry(): Promise<{ charsTyped: number; charsPasted: number; pasteCount: number }> {
    const tip = await this.tipSha();
    if (!tip) return { charsTyped: 0, charsPasted: 0, pasteCount: 0 };
    const args = this.mode === 'side' ? ['log', '--first-parent', '--format=%B%x1e', tip] : ['log', '--first-parent', '--format=%B%x1e', tip, '--', this.relPath];
    const r = await this.gitRaw(args);
    if (r.code !== 0) return { charsTyped: 0, charsPasted: 0, pasteCount: 0 };
    let charsTyped = 0;
    let charsPasted = 0;
    let pasteCount = 0;
    for (const body of r.stdout.toString('utf8').split('\x1e')) {
      if (!body.includes('Qwrite-Input:')) continue;
      const t = parseInputTrailer(body);
      charsTyped += t.charsTyped;
      charsPasted += t.charsPasted;
      pasteCount += t.pasteCount;
    }
    return { charsTyped, charsPasted, pasteCount };
  }
}
