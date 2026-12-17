/**
 * The repository around the document: status, "Commit to branch", Sync (fetch, integrate the
 * upstream, push), publishing a branch, review-state sync, background fetch, `.qwrite/` handling,
 * and cloning. qwrite never asks for or stores credentials: network operations use the system git
 * with prompts disabled and a timeout, and report "sign in once in a terminal" when git needs it.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  applyConflictChoices,
  mergeQmd3,
  splitExtensionFormat,
  stripComments,
  type AutoSyncState,
  type CleanPublishRequest,
  type CleanPublishResult,
  type CloneRequest,
  type CommitDraft,
  type CommitResult,
  type ConflictChoice,
  type GitIdentity,
  type PendingSyncConflict,
  type RepoStatus,
  type SyncErrorCode,
  type SyncResult,
} from '@qwrite/core';
import { referencedImages } from './assets.js';
import type { DocService } from './doc.js';
import type { ReviewService } from './review.js';
import { stripTrailers, trailerKind, type GitService } from './git.js';
import type { GitAuthService } from './gitAuth.js';
import { findExtensionDir, formatKeys } from './template.js';
import { HttpError, Mutex, normalizeEol, run, type RunResult } from './util.js';

export const NET_TIMEOUT_MS = 120_000;
export const CLONE_TIMEOUT_MS = 10 * 60_000;
export const BACKGROUND_FETCH_MS = 5 * 60_000;
export const AUTO_SYNC_DEBOUNCE_MS = 30_000;
export const AUTO_SYNC_INTERVAL_MS = 2 * 60_000;
const COMMIT_TIMEOUT_MS = 5 * 60_000;

/** Environment for git network operations: never prompt (a prompt would hang the server). */
export function networkEnv(sshConfigured: boolean): Record<string, string> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  if (!process.env.GIT_SSH_COMMAND && !process.env.GIT_SSH && !sshConfigured) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
  return env;
}

const AUTH_RE =
  /Authentication failed|could not read (Username|Password)|terminal prompts disabled|Permission denied \(publickey|Host key verification failed|Invalid username or password|HTTP Basic: Access denied|\b40[13]\b|access denied|requested URL returned error: 40[13]|Logon failed|no credential/i;
const NETWORK_RE =
  /Could not resolve host|Connection refused|Connection timed out|Network is unreachable|unable to access|Could not read from remote repository|does not appear to be a git repository|repository .* not found|Failed to connect|SSL|timed out/i;

/** A failed network git command as a SyncErrorCode and a sentence for the user. */
export function classifyNetError(r: RunResult, where: string, timeoutMs = NET_TIMEOUT_MS): { code: SyncErrorCode; message: string } {
  const out = `${r.stderr}\n${r.stdout.toString('utf8')}`;
  if (r.timedOut)
    return {
      code: 'timeout',
      message: `git did not finish within ${Math.round(timeoutMs / 1000)} seconds (a slow network, or git waiting for a sign-in). If git needs you to sign in, run \`git push\` once in a terminal in ${where}, then try again.`,
    };
  if (AUTH_RE.test(out))
    return {
      code: 'auth',
      message: `git needs you to sign in to the remote — add a token in Settings > Connections, or run \`git push\` once in a terminal in ${where} (git will remember your credentials), then try again.`,
    };
  if (NETWORK_RE.test(out)) return { code: 'network', message: `Could not reach the remote: ${firstLine(out)}` };
  return { code: 'git', message: `git failed: ${firstLine(out)}` };
}

function firstLine(s: string): string {
  const l = s
    .split('\n')
    .map((x) => x.trim())
    .filter((x) => x && !/^hint:/.test(x));
  const e = l.find((x) => /^(fatal|error):/.test(x)) ?? l[0] ?? 'no output';
  return e.replace(/^(fatal|error):\s*/, '').slice(0, 300);
}

/** Every file under `dir` (absolute paths). */
async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await filesUnder(p)));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** Files whose lines say nothing about the writing: styles and pictures. */
const NOT_TEXT = /(^|\/)_extensions\/|\.(png|jpe?g|gif|svg|webp|pdf|docx)$/i;

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

function bibList(meta: Record<string, unknown>): string[] {
  const b = meta.bibliography;
  return (Array.isArray(b) ? b : typeof b === 'string' ? [b] : []).filter((x): x is string => typeof x === 'string');
}

const GENERIC_MESSAGE = /^(Edit( front matter| .*)?|External edit|Commit|Start qwrite history.*|Comment: .*|Reply to .*|Resolve .*)$/;

class SyncFailure extends Error {
  constructor(
    public code: SyncErrorCode,
    message: string,
    public details?: string,
  ) {
    super(message);
  }
}

export class RepoService {
  /** One repository operation (commit, fetch, sync, publish) at a time. Never held by document writes. */
  private op = new Mutex();
  private lastFetch: string | null = null;
  private timer?: NodeJS.Timeout;
  private autoSyncEnabled = false;
  private autoSyncState: AutoSyncState = 'off';
  private autoSyncError: string | null = null;
  private autoSyncIdleTimer?: NodeJS.Timeout;
  private autoSyncPollTimer?: NodeJS.Timeout;
  private offEvents: () => void;
  private ready: Promise<void>;
  private closed = false;

  constructor(
    private doc: DocService,
    private review: ReviewService,
    private opts: { background?: boolean; gitAuth?: GitAuthService; autoSyncDebounceMs?: number; autoSyncIntervalMs?: number } = {},
  ) {
    this.offEvents = doc.onEvent((e) => {
      if (e.type === 'settings-changed') this.ready = this.ready.then(() => this.applySettings(opts.background !== false)).catch(() => {});
      else if (e.type === 'doc-changed' && this.autoSyncEnabled && opts.background !== false && !this.closed && e.source !== 'external') {
        this.scheduleAutoSync();
      }
    });
    this.ready = this.applySettings(opts.background !== false).catch((e) => console.error('[qwrite] repository settings:', e));
  }

  private get git(): GitService {
    return this.doc.git;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.offEvents();
    await this.ready.catch(() => {});
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.autoSyncIdleTimer) clearTimeout(this.autoSyncIdleTimer);
    this.autoSyncIdleTimer = undefined;
    if (this.autoSyncPollTimer) clearInterval(this.autoSyncPollTimer);
    this.autoSyncPollTimer = undefined;
  }

  private scheduleAutoSync(delayMs = this.opts.autoSyncDebounceMs ?? AUTO_SYNC_DEBOUNCE_MS): void {
    if (!this.autoSyncEnabled || this.closed || this.opts.background === false) return;
    if (this.autoSyncState === 'paused-conflict') return;
    if (this.autoSyncIdleTimer) clearTimeout(this.autoSyncIdleTimer);
    if (this.autoSyncState !== 'syncing') {
      this.autoSyncState = 'pending';
    }
    this.autoSyncIdleTimer = setTimeout(() => {
      this.autoSyncIdleTimer = undefined;
      void this.autoSyncNow().catch(() => {});
    }, delayMs);
    this.autoSyncIdleTimer.unref?.();
  }

  /** `.git/info/exclude` for companion files, and the background fetch / auto-sync timers. */
  async applySettings(background = true): Promise<void> {
    if (this.closed) return;
    const s = await this.doc.settings.get();
    await this.applyExclude(s.companionFiles === 'ignore');
    await this.applyUnionMerge();
    const want = background && s.backgroundFetch && !this.closed;
    if (want && !this.timer) {
      this.timer = setInterval(() => {
        void this.fetch().catch(() => {});
      }, BACKGROUND_FETCH_MS);
      this.timer.unref?.();
    } else if (!want && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }

    const wasAuto = this.autoSyncEnabled;
    this.autoSyncEnabled = s.autoSync;
    const wantAuto = background && s.autoSync && !this.closed;
    if (wantAuto) {
      if (!wasAuto) {
        const pending = await this.loadConflict();
        this.autoSyncState = pending ? 'paused-conflict' : 'idle';
        this.autoSyncError = null;
        if (!pending) this.scheduleAutoSync(Math.min(1000, this.opts.autoSyncDebounceMs ?? AUTO_SYNC_DEBOUNCE_MS));
      }
      if (!this.autoSyncPollTimer) {
        const interval = this.opts.autoSyncIntervalMs ?? AUTO_SYNC_INTERVAL_MS;
        this.autoSyncPollTimer = setInterval(() => {
          void this.autoSyncNow().catch(() => {});
        }, interval);
        this.autoSyncPollTimer.unref?.();
      }
    } else {
      if (this.autoSyncIdleTimer) {
        clearTimeout(this.autoSyncIdleTimer);
        this.autoSyncIdleTimer = undefined;
      }
      if (this.autoSyncPollTimer) {
        clearInterval(this.autoSyncPollTimer);
        this.autoSyncPollTimer = undefined;
      }
      if (!s.autoSync) {
        this.autoSyncState = 'off';
        this.autoSyncError = null;
      }
    }
  }

  private async excludeFile(): Promise<string> {
    const p = (await this.git.git(['rev-parse', '--git-path', 'info/exclude'])).trim();
    return path.resolve(this.git.repoRoot, p);
  }

  /** The `.git/info/exclude` pattern for this document's `.qwrite/` folder (local to this clone; `.gitignore` is untouched). */
  companionPattern(): string {
    const rel = path.relative(this.git.repoRoot, path.join(this.doc.dir, '.qwrite')).split(path.sep).join('/');
    return `/${rel}/`;
  }

  /**
   * The review log is append-only: two clones appending to it would otherwise conflict on every
   * merge. A local `.git/info/attributes` entry (never the project's .gitattributes) makes git's
   * built-in union merge keep both sides' lines.
   */
  private async applyUnionMerge(): Promise<void> {
    const file = path.resolve(this.git.repoRoot, (await this.git.git(['rev-parse', '--git-path', 'info/attributes'])).trim());
    const lines = ['review-log.jsonl', 'resolved-comments.jsonl'].map((n) => `${this.companionPattern()}${n} merge=union`);
    let text = '';
    try {
      text = await fs.readFile(file, 'utf8');
    } catch {
      /* none yet */
    }
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
    const missing = lines.filter((l) => !have.has(l));
    if (!missing.length) return;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, (text && !text.endsWith('\n') ? text + '\n' : text) + `# qwrite: keep both sides of the append-only logs when merging\n${missing.join('\n')}\n`, 'utf8');
  }

  private async applyExclude(ignore: boolean): Promise<void> {
    const file = await this.excludeFile();
    let text = '';
    try {
      text = await fs.readFile(file, 'utf8');
    } catch {
      /* none yet */
    }
    const pattern = this.companionPattern();
    const lines = text.split(/\r?\n/);
    const has = lines.some((l) => l.trim() === pattern);
    if (ignore && !has) {
      const add = `# qwrite: .qwrite/ companion files (Repository settings)\n${pattern}\n`;
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, (text && !text.endsWith('\n') ? text + '\n' : text) + add, 'utf8');
    } else if (!ignore && has) {
      const out: string[] = [];
      for (const l of lines) {
        if (l.trim() === pattern) {
          if (out.length && /^# qwrite:/.test(out[out.length - 1])) out.pop();
          continue;
        }
        out.push(l);
      }
      await fs.writeFile(file, out.join('\n'), 'utf8');
    }
  }

  // ------------------------------------------------------------------ status

  private async networkGit(args: string[], timeoutMs = NET_TIMEOUT_MS): Promise<RunResult> {
    const ssh = (await this.git.gitRaw(['config', 'core.sshCommand'])).code === 0;
    const authEnv = (await this.opts.gitAuth?.netEnv()) ?? {};
    return this.git.gitRaw(args, { env: { ...networkEnv(ssh), ...authEnv }, timeoutMs });
  }

  async operation(): Promise<string | null> {
    const d = this.git.gitDir;
    if (await exists(path.join(d, 'MERGE_HEAD'))) return 'merge';
    if ((await exists(path.join(d, 'rebase-merge'))) || (await exists(path.join(d, 'rebase-apply')))) return 'rebase';
    if (await exists(path.join(d, 'CHERRY_PICK_HEAD'))) return 'cherry-pick';
    if (await exists(path.join(d, 'REVERT_HEAD'))) return 'revert';
    return null;
  }

  private async remotes(): Promise<string[]> {
    const r = await this.git.gitRaw(['remote']);
    return r.code === 0
      ? r.stdout
          .toString()
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  }

  /** Repo-relative paths "Commit to branch" may include: the document, its companion files, bibliography, styles and pictures. */
  private async candidates(): Promise<string[]> {
    const g = this.git;
    const s = await this.doc.settings.get();
    const rel = (abs: string) => path.relative(g.repoRoot, abs).split(path.sep).join('/');
    const out = [g.relPath];
    if (s.companionFiles === 'commit') {
      // attribution.json is keyed by side-history shas: only meaningful elsewhere when review state travels.
      const names = ['review-log.jsonl', 'resolved-comments.jsonl', 'settings.json', 'links.json', ...(s.syncReviewState || s.historyMode === 'direct' ? ['attribution.json'] : [])];
      for (const n of names) {
        const abs = path.join(this.doc.dir, '.qwrite', n);
        if (await exists(abs)) out.push(rel(abs));
      }
      // Project writing memory (accepted memories and their log; not pending proposals), including
      // memories deleted since the last commit.
      const memDir = path.join(this.doc.dir, '.qwrite', 'memory');
      const isMem = (f: string) => /^[a-z0-9][a-z0-9-]*\.md$/.test(f) || f === 'memory-log.jsonl';
      for (const f of await fs.readdir(memDir).catch(() => [] as string[])) if (isMem(f)) out.push(rel(path.join(memDir, f)));
      const tracked = await g.gitRaw(['ls-files', '--', rel(memDir)]);
      for (const l of tracked.stdout.toString().split('\n')) if (l.trim() && isMem(path.posix.basename(l.trim())) && path.posix.dirname(l.trim()) === rel(memDir)) out.push(l.trim());
    }
    let meta: Record<string, unknown> = {};
    try {
      meta = await this.doc.getMeta();
    } catch {
      /* unreadable front matter */
    }
    for (const b of bibList(meta)) {
      const abs = path.resolve(this.doc.dir, b);
      const r = rel(abs);
      if (r && !r.startsWith('..') && !path.isAbsolute(r) && (await exists(abs))) out.push(r);
    }
    // The document's styles, and the pictures and citation style it uses: without them a clone cannot be exported.
    for (const k of formatKeys(meta)) {
      const x = splitExtensionFormat(k);
      const hit = x && findExtensionDir(this.doc.dir, x.template);
      if (hit?.hasSpec && !rel(hit.dir).startsWith('..')) out.push(...(await filesUnder(hit.dir)).map(rel));
    }
    const text = await this.doc.currentText().catch(() => '');
    const pics = [...referencedImages(text), ...(typeof meta.csl === 'string' && !/^[a-z][a-z0-9+.-]+:/i.test(meta.csl) ? [meta.csl] : [])];
    for (const p of pics) {
      const abs = path.resolve(this.doc.dir, p);
      const r = rel(abs);
      if (r && !r.startsWith('..') && !path.isAbsolute(r) && (await exists(abs))) out.push(r);
    }
    return [...new Set(out)];
  }

  /** Candidates that differ from HEAD (modified, deleted or untracked and not ignored). */
  async changedFiles(): Promise<string[]> {
    const g = this.git;
    const cands = await this.candidates();
    const changed = new Set<string>();
    const head = await g.headSha();
    if (head) {
      const r = await g.gitRaw(['diff', '--name-only', '--no-renames', 'HEAD', '--', ...cands]);
      for (const l of r.stdout.toString().split('\n')) if (l.trim()) changed.add(l.trim());
    }
    const u = await g.gitRaw(['ls-files', '--others', '--exclude-standard', '--', ...cands]);
    for (const l of u.stdout.toString().split('\n')) if (l.trim()) changed.add(l.trim());
    return cands.filter((c) => changed.has(c));
  }

  /** Lines added / removed across `files` relative to HEAD; untracked (or unborn) files count every line as added. */
  private async lineDelta(files: string[], head: string | null): Promise<{ added: number; removed: number }> {
    const g = this.git;
    let added = 0;
    let removed = 0;
    if (!files.length) return { added, removed };
    const seen = new Set<string>();
    if (head) {
      const r = await g.gitRaw(['diff', '--numstat', '--no-renames', 'HEAD', '--', ...files]);
      for (const l of r.stdout.toString().split('\n')) {
        const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(l.trim());
        if (!m) continue;
        seen.add(m[3]);
        added += m[1] === '-' ? 0 : Number(m[1]);
        removed += m[2] === '-' ? 0 : Number(m[2]);
      }
    }
    for (const f of files) {
      if (seen.has(f)) continue;
      try {
        const t = await fs.readFile(path.join(g.repoRoot, f), 'utf8');
        if (t) added += t.split(/\r?\n/).length - (t.endsWith('\n') ? 1 : 0);
      } catch {
        /* deleted or unreadable */
      }
    }
    return { added, removed };
  }

  async status(): Promise<RepoStatus> {
    const g = this.git;
    const branch = await g.currentBranch();
    const head = await g.headSha();
    const remotes = await this.remotes();
    let upstream: string | null = null;
    let remote: string | null = null;
    let ahead = 0;
    let behind = 0;
    if (branch) {
      const u = await g.gitRaw(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
      if (u.code === 0) upstream = u.stdout.toString().trim() || null;
      const rc = await g.gitRaw(['config', `branch.${branch}.remote`]);
      if (rc.code === 0) remote = rc.stdout.toString().trim() || null;
    }
    if (!remote && remotes.length === 1) remote = remotes[0];
    if (upstream && head) {
      const c = await g.gitRaw(['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
      if (c.code === 0) {
        const [a, b] = c.stdout.toString().trim().split(/\s+/).map(Number);
        ahead = a || 0;
        behind = b || 0;
      }
    }
    const files = await this.changedFiles();
    const tracked = head ? (await g.gitRaw(['cat-file', '-e', `HEAD:${g.relPath}`])).code === 0 : false;
    const delta = await this.lineDelta(files.filter((f) => !NOT_TEXT.test(f)), head);
    const s = await this.doc.settings.get();
    const saved = await this.loadConflict(head);
    const pendingConflict = saved?.conflict ?? null;
    const autoSyncState: AutoSyncState = pendingConflict
      ? 'paused-conflict'
      : s.autoSync
        ? this.autoSyncState === 'off'
          ? 'idle'
          : this.autoSyncState
        : 'off';
    return {
      branch,
      detached: !branch,
      unborn: !head,
      upstream,
      remote,
      remotes,
      ahead,
      behind,
      lastFetch: this.lastFetch,
      doc: !tracked ? 'untracked' : files.includes(g.relPath) ? 'uncommitted' : 'committed',
      changedFiles: files,
      linesAdded: delta.added,
      linesRemoved: delta.removed,
      historyMode: g.mode,
      operation: await this.operation(),
      docPath: g.relPath,
      autoSync: s.autoSync,
      autoSyncState,
      autoSyncError: this.autoSyncError,
      pendingConflict,
    };
  }

  // ------------------------------------------------------------------ pending sync conflicts

  private conflictFile(): string {
    return path.join(this.git.gitDir, `qwrite-conflicts-${this.git.slug}.json`);
  }

  private async loadConflict(headSha?: string | null): Promise<{ conflict: PendingSyncConflict; mergedText: string } | null> {
    try {
      const raw = JSON.parse(await fs.readFile(this.conflictFile(), 'utf8'));
      if (!raw || typeof raw !== 'object' || !raw.conflict || typeof raw.mergedText !== 'string') return null;
      const head = headSha !== undefined ? headSha : await this.git.headSha();
      if (!head || raw.conflict.oursSha !== head) {
        // HEAD moved (e.g. merged or committed outside qwrite): clear stale conflict.
        await this.clearConflict();
        return null;
      }
      return raw as { conflict: PendingSyncConflict; mergedText: string };
    } catch {
      return null;
    }
  }

  private async saveConflict(conflict: PendingSyncConflict, mergedText: string): Promise<void> {
    const file = this.conflictFile();
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify({ conflict, mergedText }, null, 2) + '\n', 'utf8');
    await fs.rename(tmp, file);
  }

  private async clearConflict(): Promise<void> {
    await fs.rm(this.conflictFile(), { force: true }).catch(() => {});
  }

  // ------------------------------------------------------------------ commit to branch

  /** Versions recorded since the branch's last commit of the document (side history), oldest first. */
  private async sinceBranchCommit(): Promise<Array<{ author: string; message: string; self: boolean }>> {
    const g = this.git;
    if (g.mode !== 'side') return [];
    const tip = await g.tipSha();
    if (!tip) return [];
    const head = await g.headSha();
    const headText = head ? await g.readAt(head) : null;
    const log = await g.git(['log', '-n', '200', '--format=%H%x1f%an%x1f%ae%x1f%B%x1e', tip]);
    const recs = log
      .split('\x1e')
      .map((r) => r.replace(/^\n+/, ''))
      .filter((r) => r.trim())
      .map((r) => {
        const [sha, name, email, body] = r.split('\x1f');
        return { sha, name, email, body: body ?? '' };
      });
    const texts = await g.readBlobs(recs.map((r) => `${r.sha}:${g.relPath}`));
    const cls = await g.classifier();
    const out: Array<{ author: string; message: string; self: boolean }> = [];
    for (let i = 0; i < recs.length; i++) {
      if (headText !== null && texts[i] === headText) break;
      const r = recs[i];
      if (/^Qwrite-Start: true$/m.test(r.body)) break;
      out.push({ author: r.name, message: stripTrailers(r.body), self: cls(r.name, r.email, r.body).self });
    }
    return out.reverse();
  }

  /** A suggested commit message: the rationales of the edits since the last branch commit. */
  async draft(): Promise<CommitDraft> {
    const files = await this.changedFiles();
    const name = this.doc.name;
    const edits = await this.sinceBranchCommit();
    const notes: string[] = [];
    for (const e of edits) {
      const first = e.message.split('\n')[0].trim();
      if (!first || GENERIC_MESSAGE.test(first)) continue;
      const line = e.self ? first : `${first} (${e.author})`;
      if (!notes.includes(line)) notes.push(line);
    }
    const authors = [...new Set(edits.map((e) => e.author))];
    let subject: string;
    if (!files.includes(this.git.relPath)) subject = files.length ? (files.every((f) => f.includes('.qwrite/')) ? `Update qwrite review notes for ${name}` : `Update the styles and files of ${name}`) : `Update ${name}`;
    else if (notes.length === 1) subject = `${name}: ${notes[0]}`;
    else subject = `Update ${name}`;
    if (subject.length > 72) subject = subject.slice(0, 71) + '…';
    const body: string[] = [];
    if (notes.length > 1) body.push(...notes.map((n) => `- ${n}`));
    if (authors.length > 1 || edits.some((e) => !e.self)) body.push('', `Edits by: ${authors.join(', ')}`);
    const message = [subject, ...(body.length ? ['', ...body] : [])].join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return { message, files };
  }

  /**
   * One normal commit on the checked-out branch with the document's current content (and its
   * companion / bibliography files), authored by the user with their git config, running the repo's
   * hooks and signing as configured. A temporary index holds HEAD plus exactly these files, so other
   * staged or modified files are never included; afterwards the real index entries of these files
   * are set to the new commit. Review state is untouched (pending changes stay pending).
   */
  commit(message: unknown): Promise<CommitResult> {
    if (typeof message !== 'string' || !message.trim()) throw new HttpError(400, 'A commit message is required');
    return this.op.run(() => this.commitHeld(message.trim()));
  }

  private async commitHeld(message: string): Promise<CommitResult> {
      await this.doc.currentText(); // record any outside edit first
      const g = this.git;
      const op = await this.operation();
      if (op) throw new HttpError(409, `A ${op} is in progress in this repository; finish it outside qwrite first.`);
      const files = await this.changedFiles();
      if (!files.length) throw new HttpError(409, 'Nothing to commit: the document is already committed on this branch.');
      const tmp = path.join(g.gitDir, `qwrite-index-${randomUUID()}`);
      const env = { GIT_INDEX_FILE: tmp };
      try {
        const head = await g.headSha();
        if (head) await g.git(['read-tree', 'HEAD'], { env });
        for (const f of files) {
          const abs = path.join(g.repoRoot, ...f.split('/'));
          if (await exists(abs)) {
            const blob = (await g.git(['hash-object', '-w', `--path=${f}`, '--', abs])).trim();
            let mode = '100644';
            if (head) {
              const ls = (await g.gitRaw(['ls-tree', 'HEAD', '--', f])).stdout.toString().trim();
              if (/^100755 /.test(ls)) mode = '100755';
            }
            await g.git(['update-index', '--add', '--cacheinfo', `${mode},${blob},${f}`], { env });
          } else {
            await g.git(['update-index', '--force-remove', '--', f], { env });
          }
        }
        const r = await g.gitRaw(['commit', '--quiet', '-F', '-'], { input: message + '\n', env, timeoutMs: COMMIT_TIMEOUT_MS });
        if (r.code !== 0) {
          const out = `${r.stdout.toString('utf8')}\n${r.stderr}`.trim();
          const why = /gpg|sign/i.test(out)
            ? 'Commit signing failed'
            : /Please tell me who you are|user\.email|user\.name/i.test(out)
              ? 'git does not know who you are (set user.name and user.email)'
              : r.timedOut
                ? 'The commit hooks did not finish in time'
                : 'A commit hook refused the commit';
          throw new HttpError(422, `${why}. Nothing was committed.\n\n${out.slice(0, 2000)}`);
        }
      } finally {
        await fs.rm(tmp, { force: true }).catch(() => {});
        await fs.rm(`${tmp}.lock`, { force: true }).catch(() => {});
      }
      // The real index: these paths now match the new commit (other entries are left as they were).
      await g.gitRaw(['reset', '-q', '--', ...files]);
      const sha = (await g.headSha())!;
      this.doc.emit({ type: 'repo-changed' });
      return { sha, files, status: await this.status() };
  }

  // ------------------------------------------------------------------ review state refs

  /** This document's review refs on the current branch (side) or its baseline (direct). */
  private reviewRefs(): string[] {
    const g = this.git;
    return g.mode === 'side' ? [g.workRef, g.baselineRef] : [g.legacyBaselineRef];
  }

  private trackingRef(remote: string, local: string): string {
    return `refs/qwrite-remote/${remote}/${local.slice('refs/qwrite/'.length)}`;
  }

  private reviewFetchSpecs(remote: string): string[] {
    const g = this.git;
    const slug = g.slug;
    if (g.mode === 'side')
      return [`+refs/qwrite/work/${slug}/*:refs/qwrite-remote/${remote}/work/${slug}/*`, `+refs/qwrite/base/${slug}/*:refs/qwrite-remote/${remote}/base/${slug}/*`];
    return [`+refs/qwrite/reviewed/*:refs/qwrite-remote/${remote}/reviewed/*`];
  }

  private async fetchReview(remote: string): Promise<string | null> {
    const r = await this.networkGit(['fetch', '--no-tags', remote, ...this.reviewFetchSpecs(remote)]);
    return r.code === 0 ? null : classifyNetError(r, this.git.repoRoot).message;
  }

  /** Take the remote's review refs where they are ahead of ours; keep ours (and warn) where they diverged. */
  private async integrateReview(remote: string): Promise<{ taken: boolean; warnings: string[] }> {
    const g = this.git;
    let taken = false;
    const warnings: string[] = [];
    // A side history that only holds its start (this machine has recorded nothing yet) yields to the remote's.
    let trivial = false;
    if (g.mode === 'side') {
      const tip = await g.refSha(g.workRef);
      if (tip) {
        const info = await g.git(['log', '-1', '--format=%P%x1f%B', tip]);
        const [parents, body] = info.split('\x1f');
        trivial = !parents.trim() && /^Qwrite-Start: true$/m.test(body ?? '');
      }
    }
    for (const local of this.reviewRefs()) {
      const t = await g.refSha(this.trackingRef(remote, local));
      if (!t) continue;
      const l = await g.refSha(local);
      if (l === t) continue;
      if (!l || trivial || (await g.isAncestor(l, t))) {
        await g.git(['update-ref', local, t, l ?? '']);
        taken = true;
      } else if (!(await g.isAncestor(t, l))) {
        warnings.push(
          `The review state (${local.includes('/base/') || local.includes('/reviewed/') ? 'reviewed baseline' : 'pending versions'}) on the remote and on this machine have diverged; kept this machine's.`,
        );
      }
    }
    return { taken, warnings };
  }

  private async pushReview(remote: string): Promise<string[]> {
    const g = this.git;
    const specs: Array<{ local: string; sha: string }> = [];
    for (const local of this.reviewRefs()) {
      const l = await g.refSha(local);
      if (!l) continue;
      const t = await g.refSha(this.trackingRef(remote, local));
      if (t === l) continue;
      if (t && !(await g.isAncestor(t, l))) continue; // diverged: warned about already
      specs.push({ local, sha: l });
    }
    if (!specs.length) return [];
    const r = await this.networkGit(['push', '--porcelain', '--no-verify', remote, ...specs.map((s) => `${s.sha}:${s.local}`)]);
    if (r.code !== 0) return [`Could not send the review state: ${classifyNetError(r, g.repoRoot).message}`];
    for (const s of specs) await g.git(['update-ref', this.trackingRef(remote, s.local), s.sha]);
    return [];
  }

  // ------------------------------------------------------------------ fetch, sync, publish

  /** Fetch from the remote (no merge). Returns the new status; failures are reported in `error`. */
  fetch(): Promise<{ status: RepoStatus; error?: string; code?: SyncErrorCode }> {
    return this.op.run(async () => {
      const st = await this.status();
      if (!st.remote) return { status: st, error: 'This repository has no remote.', code: 'no-remote' as SyncErrorCode };
      const r = await this.networkGit(['fetch', '--no-tags', st.remote]);
      if (r.code !== 0) {
        const e = classifyNetError(r, this.git.repoRoot);
        return { status: st, error: e.message, code: e.code };
      }
      if ((await this.doc.settings.get()).syncReviewState) await this.fetchReview(st.remote);
      this.lastFetch = new Date().toISOString();
      this.doc.emit({ type: 'repo-changed' });
      return { status: await this.status() };
    });
  }

  private async result(r: Partial<SyncResult> & { ok: boolean; message: string }): Promise<SyncResult> {
    return { integrated: 'none', pushed: false, incoming: 0, warnings: [], ...r, status: await this.status() };
  }

  /**
   * Files that would conflict if merging `@{u}` into `HEAD` (`git merge-tree`, touches nothing).
   * Returns `[]` when clean, a list of repo-relative paths on conflict, or `null` if git is too old.
   */
  private async conflictingFiles(): Promise<string[] | null> {
    const r = await this.git.gitRaw(['merge-tree', '--write-tree', '--name-only', '--no-messages', 'HEAD', '@{u}']);
    if (r.code === 0) return [];
    if (r.code === 1) {
      const lines = r.stdout
        .toString('utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      // Line 0 is the resulting tree SHA; remaining lines are conflicting paths.
      return lines.slice(1);
    }
    return null; // unsupported (old git): find out by merging
  }

  /**
   * Record the edits a merge brought into the document as versions by their commit authors: each
   * incoming commit's change (its parent's text -> its text) is applied onto the newest version with
   * a token-level three-way merge; whatever remains (a merge resolution) is then recorded by the
   * file's normal outside-edit rules (the merge commit's author). Caller holds the document lock.
   */
  private async recordIncoming(before: string): Promise<number> {
    const g = this.git;
    const after = await g.headSha();
    if (!after || after === before) return 0;
    const commits = (await g.logCommits(`${before}..${after}`, ['--no-merges', '--topo-order'])).filter((c) => c.text !== null);
    if (g.mode !== 'side') {
      await this.doc.adoptTipHeld();
      return commits.length;
    }
    const disk = normalizeEol(await fs.readFile(this.doc.docPath, 'utf8'));
    let acc = (await g.tipText()) ?? '';
    let n = 0;
    if (acc !== disk) {
      for (const c of commits) {
        const parent = await g.readParent(c.sha);
        const m = mergeQmd3(parent, acc, c.text!);
        if (m.conflicts.length) break;
        if (m.text === acc) continue;
        acc = m.text;
        await g.commitDoc(
          { author: { name: c.name, email: c.email }, message: stripTrailers(c.body) || 'Commit', kind: trailerKind(c.body) ?? undefined, date: c.date, branchCommit: c.sha },
          acc,
        );
        n++;
      }
    }
    await this.doc.adoptTipHeld();
    return n || commits.length;
  }

  /**
   * Complete a merge with `theirsRef` using `resolvedText` for the document. Caller holds `this.op`
   * and `this.doc.locked`. Aborts the merge cleanly on any failure.
   */
  private async completeQmdMergeHeld(
    before: string,
    theirsRef: string,
    resolvedText: string,
  ): Promise<number> {
    const g = this.git;
    const m = await g.gitRaw(['merge', '--no-commit', '--no-ff', '--quiet', theirsRef], { timeoutMs: COMMIT_TIMEOUT_MS });
    const out = `${m.stdout.toString('utf8')}\n${m.stderr}`;
    if (m.code !== 0 && /would be overwritten|untracked working tree files|commit your changes or stash them|not uptodate|Your local changes/i.test(out)) {
      if (await exists(path.join(g.gitDir, 'MERGE_HEAD'))) await g.gitRaw(['merge', '--abort']);
      throw new SyncFailure(
        'dirty',
        `Other uncommitted changes in the repository are in the way of merging the remote's commits. Nothing was changed. Commit or stash them outside qwrite, then Sync again.`,
        out,
      );
    }
    // Check that only our document (if anything) is unmerged.
    const unmerged = (await g.gitRaw(['diff', '--name-only', '--diff-filter=U'])).stdout
      .toString('utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const otherUnmerged = unmerged.filter((f) => f !== g.relPath);
    if (otherUnmerged.length > 0) {
      if (await exists(path.join(g.gitDir, 'MERGE_HEAD'))) await g.gitRaw(['merge', '--abort']);
      throw new SyncFailure(
        'conflict',
        `Other files conflict with the remote (${otherUnmerged.join(', ')}). Nothing was changed. Merge outside qwrite, then Sync again.`,
        out,
      );
    }
    try {
      await fs.writeFile(this.doc.docPath, resolvedText, 'utf8');
      await g.git(['add', '--', g.relPath]);
      const cm = await g.gitRaw(['commit', '--no-edit', '--quiet'], { timeoutMs: COMMIT_TIMEOUT_MS });
      if (cm.code !== 0) {
        const cmOut = `${cm.stdout.toString('utf8')}\n${cm.stderr}`;
        if (await exists(path.join(g.gitDir, 'MERGE_HEAD'))) await g.gitRaw(['merge', '--abort']);
        throw new SyncFailure('git', `git could not commit the merge: ${firstLine(cmOut)}. Nothing was changed.`, cmOut);
      }
    } catch (e) {
      if (await exists(path.join(g.gitDir, 'MERGE_HEAD'))) await g.gitRaw(['merge', '--abort']);
      throw e;
    }
    await this.clearConflict();
    return this.recordIncoming(before);
  }

  /**
   * Sync: (the caller commits first) fetch, integrate the upstream (fast-forward, else a merge commit;
   * never a rebase), push. Same-paragraph edits to the document are merged at the word/token level;
   * overlapping word or structured-block conflicts are saved for one-click resolution in the Changes pane.
   */
  sync(): Promise<SyncResult> {
    return this.op.run(async () => {
      try {
        return await this.syncNow();
      } catch (e) {
        if (e instanceof SyncFailure) return this.result({ ok: false, code: e.code, message: e.message, details: e.details });
        return this.result({ ok: false, code: 'git', message: (e as Error).message });
      }
    });
  }

  /**
   * Resolve pending word/block sync conflicts by choosing 'ours' or 'theirs' per span.
   * When all spans have a choice, writes the resolved document, creates the merge commit,
   * records incoming edits as tracked changes, and pushes to the remote.
   */
  resolveConflict(choices: Record<string, ConflictChoice>): Promise<SyncResult> {
    return this.op.run(async () => {
      try {
        if (!choices || typeof choices !== 'object') throw new HttpError(400, 'choices must be an object');
        const g = this.git;
        const s = await this.doc.settings.get();
        const saved = await this.loadConflict();
        if (!saved) throw new HttpError(409, 'No pending sync conflict to resolve.');
        const { conflict, mergedText } = saved;

        for (const span of conflict.spans) {
          const ch = choices[span.id];
          if (ch === 'ours' || ch === 'theirs') span.choice = ch;
        }
        const unresolved = conflict.spans.filter((sp) => !sp.choice);
        if (unresolved.length > 0) {
          await this.saveConflict(conflict, mergedText);
          this.doc.emit({ type: 'repo-changed' });
          return this.result({
            ok: true,
            message: `${unresolved.length} conflict${unresolved.length === 1 ? '' : 's'} remaining.`,
          });
        }

        const allChoices: Record<string, ConflictChoice> = {};
        for (const sp of conflict.spans) allChoices[sp.id] = sp.choice!;
        const resolvedText = applyConflictChoices(mergedText, conflict.spans, allChoices);

        const incoming = await this.doc.locked(async () => {
          return this.completeQmdMergeHeld(conflict.oursSha, conflict.theirsSha, resolvedText);
        });
        this.doc.emit({ type: 'changes-updated' });
        await this.doc.broadcastDocChanged('external');

        const st = await this.status();
        const remote = st.remote ?? (st.upstream ? st.upstream.split('/')[0] : null);
        const warnings: string[] = [];
        let pushed = false;
        if (remote && st.ahead > 0 && st.branch) {
          const merge = (await g.gitRaw(['config', `branch.${st.branch}.merge`])).stdout.toString().trim() || `refs/heads/${st.branch}`;
          const p = await this.networkGit(['push', '--porcelain', remote, `HEAD:${merge}`]);
          if (p.code === 0) pushed = true;
          else warnings.push(`Merged locally, but could not push: ${classifyNetError(p, g.repoRoot).message}`);
        }
        if (remote && s.syncReviewState) warnings.push(...(await this.pushReview(remote)));
        if (this.autoSyncEnabled) {
          this.autoSyncState = 'idle';
          this.autoSyncError = null;
        }
        this.doc.emit({ type: 'repo-changed' });
        return this.result({
          ok: true,
          message: pushed ? 'Conflict resolved, merged, and synced.' : 'Conflict resolved and merged locally.',
          integrated: 'merge',
          pushed,
          incoming,
          warnings,
        });
      } catch (e) {
        if (e instanceof SyncFailure) return this.result({ ok: false, code: e.code, message: e.message, details: e.details });
        if (e instanceof HttpError) throw e;
        return this.result({ ok: false, code: 'git', message: (e as Error).message });
      }
    });
  }

  /** Discard a pending sync conflict without changing the document or branch. */
  dismissConflict(): Promise<RepoStatus> {
    return this.op.run(async () => {
      await this.clearConflict();
      if (this.autoSyncEnabled && this.autoSyncState === 'paused-conflict') {
        this.autoSyncState = 'idle';
        this.autoSyncError = null;
      }
      this.doc.emit({ type: 'repo-changed' });
      return this.status();
    });
  }

  /**
   * Run one opt-in Auto-sync cycle: auto-commit if dirty, fetch + merge + push,
   * retrying automatically on concurrent push races. Pauses cleanly on word conflicts.
   */
  autoSyncNow(): Promise<SyncResult | null> {
    return this.op.run(async () => {
      const s = await this.doc.settings.get();
      if (!s.autoSync || this.closed) return null;
      const existing = await this.loadConflict();
      if (existing) {
        this.autoSyncState = 'paused-conflict';
        this.doc.emit({ type: 'repo-changed' });
        return null;
      }
      await this.doc.currentText();
      const st = await this.status();
      if (st.operation || st.detached || !st.remotes.length || !st.upstream) {
        this.autoSyncState = 'idle';
        return null;
      }
      this.autoSyncState = 'syncing';
      this.autoSyncError = null;
      this.doc.emit({ type: 'repo-changed' });

      try {
        if (st.unborn || st.doc !== 'committed' || st.changedFiles.length) {
          const d = await this.draft();
          const msg = d.message.startsWith('Auto-sync') ? d.message : `Auto-sync: ${d.message}`;
          await this.commitHeld(msg);
        }
        let lastErr: SyncFailure | null = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const res = await this.syncNow();
            this.autoSyncState = 'idle';
            this.autoSyncError = null;
            this.doc.emit({ type: 'repo-changed' });
            return { ...res, status: { ...res.status, autoSyncState: 'idle', autoSyncError: null } };
          } catch (e) {
            if (e instanceof SyncFailure && e.code === 'rejected' && attempt < 2) {
              lastErr = e;
              continue;
            }
            throw e;
          }
        }
        throw lastErr!;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const code: SyncErrorCode = e instanceof SyncFailure ? e.code : 'git';
        const hasPending = !!(await this.loadConflict());
        this.autoSyncState = hasPending ? 'paused-conflict' : 'error';
        this.autoSyncError = msg;
        this.doc.emit({ type: 'repo-changed' });
        return this.result({ ok: false, code, message: msg, details: e instanceof SyncFailure ? e.details : undefined });
      }
    });
  }

  private async syncNow(): Promise<SyncResult> {
    const g = this.git;
    const where = g.repoRoot;
    const s = await this.doc.settings.get();
    await this.doc.currentText(); // record outside edits
    let st = await this.status();
    if (st.operation) throw new SyncFailure('operation', `A ${st.operation} is in progress in this repository. Finish or abort it outside qwrite, then Sync again.`);
    if (!st.remotes.length) throw new SyncFailure('no-remote', 'This repository has no remote, so there is nothing to sync with. Add one with `git remote add` in a terminal.');
    if (st.detached) throw new SyncFailure('detached', 'HEAD is detached (no branch is checked out), so there is nothing to sync. Check out a branch first.');
    if (st.unborn || st.doc !== 'committed' || st.changedFiles.length)
      throw new SyncFailure('uncommitted', 'The document has changes that are not committed to the branch yet. Commit them first ("Commit to branch…").');
    if (!st.upstream)
      throw new SyncFailure('no-upstream', `The branch "${st.branch}" is not on the remote yet. Publish it to ${st.remotes.length === 1 ? st.remotes[0] : 'a remote'} first.`);
    const remote = st.remote ?? st.upstream.split('/')[0];
    const warnings: string[] = [];

    const f = await this.networkGit(['fetch', '--no-tags', remote]);
    if (f.code !== 0) {
      const e = classifyNetError(f, where);
      throw new SyncFailure(e.code, e.message, f.stderr);
    }
    if (s.syncReviewState) {
      const w = await this.fetchReview(remote);
      if (w) warnings.push(`Could not fetch the review state: ${w}`);
    }
    this.lastFetch = new Date().toISOString();
    st = await this.status();

    let integrated: SyncResult['integrated'] = 'none';
    let incoming = 0;
    if (st.behind > 0 || s.syncReviewState) {
      let tokenMergedText: string | null = null;
      if (st.behind > 0 && st.ahead > 0) {
        const confFiles = await this.conflictingFiles();
        if (confFiles && confFiles.length > 0) {
          if (confFiles.length === 1 && confFiles[0] === g.relPath) {
            const oursSha = (await g.headSha())!;
            const theirsSha = (await g.git(['rev-parse', '@{u}'])).trim();
            const baseSha = (await g.git(['merge-base', oursSha, theirsSha])).trim();
            const baseText = (await g.readAt(baseSha)) ?? '';
            const oursText = (await g.readAt(oursSha)) ?? '';
            const theirsText = (await g.readAt(theirsSha)) ?? '';
            const qm = mergeQmd3(baseText, oursText, theirsText);
            if (qm.conflicts.length === 0) {
              tokenMergedText = qm.text;
            } else {
              const theirsAuthor = (await g.git(['log', '-1', '--format=%an', theirsSha])).trim() || 'Collaborator';
              const pending: PendingSyncConflict = {
                upstream: st.upstream ?? '@{u}',
                oursSha,
                theirsSha,
                baseSha,
                theirsAuthor,
                createdAt: new Date().toISOString(),
                spans: qm.conflicts,
              };
              await this.saveConflict(pending, qm.text);
              this.doc.emit({ type: 'repo-changed' });
              const n = qm.conflicts.length;
              throw new SyncFailure(
                'conflict',
                `${n} sync conflict${n === 1 ? '' : 's'} with ${theirsAuthor} — resolve in the Changes pane.`,
              );
            }
          } else {
            throw new SyncFailure(
              'conflict',
              `Your commits and the remote's commits conflict in ${confFiles.join(', ')}. Nothing was changed. Merge outside qwrite (for example \`git pull\` in a terminal in ${where}), then Sync again.`,
            );
          }
        }
      }

      const r = await this.doc.locked(async () => {
        let taken = false;
        if (s.syncReviewState) {
          const ir = await this.integrateReview(remote);
          warnings.push(...ir.warnings);
          taken = ir.taken;
        }
        if (st.behind === 0) {
          if (taken) await this.doc.adoptTipHeld();
          return { integrated: 'none' as const, incoming: 0, taken };
        }
        const before = (await g.headSha())!;
        if (tokenMergedText !== null) {
          const n = await this.completeQmdMergeHeld(before, '@{u}', tokenMergedText);
          return { integrated: 'merge' as const, incoming: n, taken };
        }
        const ff = st.ahead === 0;
        const m = await g.gitRaw(ff ? ['merge', '--ff-only', '--quiet', '@{u}'] : ['merge', '--no-edit', '--quiet', '@{u}'], { timeoutMs: COMMIT_TIMEOUT_MS });
        if (m.code !== 0) {
          const out = `${m.stdout.toString('utf8')}\n${m.stderr}`;
          const merging = await exists(path.join(g.gitDir, 'MERGE_HEAD'));
          if (merging) await g.gitRaw(['merge', '--abort']);
          if (taken) await this.doc.adoptTipHeld();
          if (/would be overwritten|untracked working tree files|commit your changes or stash them|not uptodate|Your local changes/i.test(out))
            throw new SyncFailure(
              'dirty',
              `Other uncommitted changes in the repository are in the way of merging the remote's commits. Nothing was changed. Commit or stash them outside qwrite, then Sync again.`,
              out,
            );
          if (merging || /CONFLICT|Automatic merge failed/i.test(out))
            throw new SyncFailure(
              'conflict',
              `The remote's commits conflict with yours, so they cannot be merged automatically. The merge was undone and nothing was changed. Merge outside qwrite (for example \`git pull\` in a terminal in ${where}), then Sync again.`,
              out,
            );
          throw new SyncFailure('git', `git could not merge the remote's commits: ${firstLine(out)}. Nothing was changed.`, out);
        }
        await this.clearConflict();
        const n = await this.recordIncoming(before);
        return { integrated: ff ? ('fast-forward' as const) : ('merge' as const), incoming: n, taken };
      });
      integrated = r.integrated;
      incoming = r.incoming;
      if (r.integrated !== 'none' || r.taken) {
        this.doc.emit({ type: 'changes-updated' });
        await this.doc.broadcastDocChanged('external');
      }
    }

    st = await this.status();
    let pushed = false;
    if (st.ahead > 0) {
      const merge = (await g.gitRaw(['config', `branch.${st.branch}.merge`])).stdout.toString().trim() || `refs/heads/${st.branch}`;
      const p = await this.networkGit(['push', '--porcelain', remote, `HEAD:${merge}`]);
      if (p.code !== 0) {
        const out = `${p.stdout.toString('utf8')}\n${p.stderr}`;
        if (/\[rejected\]|non-fast-forward|fetch first|rejected/i.test(out))
          throw new SyncFailure('rejected', 'The remote received new commits in the meantime. Sync again.', out);
        const e = classifyNetError(p, where);
        throw new SyncFailure(e.code, e.message, out);
      }
      pushed = true;
    }
    if (s.syncReviewState) warnings.push(...(await this.pushReview(remote)));
    this.doc.emit({ type: 'repo-changed' });
    const parts: string[] = [];
    if (integrated !== 'none') parts.push(incoming ? `received ${incoming} change${incoming === 1 ? '' : 's'} to the document` : 'received the remote\'s commits');
    if (pushed) parts.push('sent your commits');
    const message = parts.length ? `Synced: ${parts.join(' and ')}.` : 'Already up to date.';
    return this.result({ ok: true, message, integrated, pushed, incoming, warnings });
  }

  /** Push the current branch to a remote for the first time and make it the branch's upstream. */
  publish(remoteArg?: unknown): Promise<SyncResult> {
    return this.op.run(async () => {
      try {
        const g = this.git;
        const st = await this.status();
        if (!st.branch) throw new SyncFailure('detached', 'No branch is checked out.');
        if (!st.remotes.length) throw new SyncFailure('no-remote', 'This repository has no remote. Add one with `git remote add` in a terminal.');
        if (st.unborn) throw new SyncFailure('uncommitted', 'Commit the document to the branch first.');
        let remote = typeof remoteArg === 'string' && remoteArg ? remoteArg : st.remotes.length === 1 ? st.remotes[0] : null;
        if (!remote) throw new SyncFailure('no-upstream', `Choose a remote: ${st.remotes.join(', ')}.`);
        if (!st.remotes.includes(remote)) throw new SyncFailure('no-remote', `Unknown remote "${remote}".`);
        const p = await this.networkGit(['push', '--porcelain', '-u', remote, `refs/heads/${st.branch}:refs/heads/${st.branch}`]);
        if (p.code !== 0) {
          const out = `${p.stdout.toString('utf8')}\n${p.stderr}`;
          if (/\[rejected\]|non-fast-forward|fetch first/i.test(out))
            throw new SyncFailure('rejected', `The remote already has a branch "${st.branch}" with other commits. Merge it outside qwrite.`, out);
          const e = classifyNetError(p, g.repoRoot);
          throw new SyncFailure(e.code, e.message, out);
        }
        const warnings = (await this.doc.settings.get()).syncReviewState ? await this.pushReview(remote) : [];
        this.lastFetch = new Date().toISOString();
        this.doc.emit({ type: 'repo-changed' });
        return this.result({ ok: true, message: `Published "${st.branch}" to ${remote}.`, pushed: true, warnings });
      } catch (e) {
        if (e instanceof SyncFailure) return this.result({ ok: false, code: e.code, message: e.message, details: e.details });
        return this.result({ ok: false, code: 'git', message: (e as Error).message });
      }
    });
  }

  /**
   * Publish a clean release commit (Option A, docs/AI_PLAN.md Phase 5): document with CriticMarkup
   * comments stripped, bibliography, referenced assets, and styles — never `.qwrite/`, never review
   * logs or side history — on its own `publish` branch pushed to a separate public remote or URL.
   */
  publishClean(req: CleanPublishRequest): Promise<CleanPublishResult> {
    return this.op.run(async () => {
      const g = this.git;
      const rawTarget = typeof req?.target === 'string' ? req.target.trim() : '';
      const branch = (typeof req?.branch === 'string' && req.branch.trim() ? req.branch.trim() : 'publish').replace(/^refs\/heads\//, '');
      if (!rawTarget) return { ok: false, branch, target: '', files: [], message: 'Enter a remote name (e.g. "public") or repository URL.' };
      if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) || branch.includes('..') || branch.endsWith('/')) {
        return { ok: false, branch, target: rawTarget, files: [], message: `Invalid branch name: ${branch}` };
      }

      const st = await this.status();
      let target = rawTarget;
      if (!st.remotes.includes(rawTarget)) {
        try {
          target = await checkCloneUrl(rawTarget);
        } catch (e) {
          return { ok: false, branch, target: rawTarget, files: [], message: (e as Error).message };
        }
      }

      try {
        const text = await this.doc.currentText();
        const meta = await this.doc.getMeta();
        const cleanDoc = stripComments(text);
        const docDir = this.doc.dir;

        // Collect clean files: { relPath (posix, relative to docDir), content: Buffer }
        const fileMap = new Map<string, Buffer>();
        fileMap.set(this.doc.name, Buffer.from(cleanDoc, 'utf8'));

        const addRelFile = async (rel: string) => {
          const abs = path.resolve(docDir, rel);
          const r = path.relative(docDir, abs);
          if (!r || r.startsWith('..') || path.isAbsolute(r)) return;
          const posix = r.split(path.sep).join('/');
          if (posix.split('/').some((seg) => seg.startsWith('.') || seg === 'proposed')) return;
          if (fileMap.has(posix)) return;
          try {
            const stat = await fs.stat(abs);
            if (stat.isFile()) fileMap.set(posix, await fs.readFile(abs));
          } catch {
            /* missing optional file */
          }
        };

        for (const b of bibList(meta)) await addRelFile(b);
        for (const img of referencedImages(cleanDoc)) await addRelFile(img);

        // Include template extension files used by this document (excluding `.qwrite` / `proposed` / dotfiles).
        const seenExt = new Set<string>();
        for (const k of formatKeys(meta)) {
          const x = splitExtensionFormat(k);
          if (!x || seenExt.has(x.template)) continue;
          seenExt.add(x.template);
          const hit = findExtensionDir(docDir, x.template);
          if (!hit) continue;
          const relExt = path.relative(docDir, hit.dir);
          if (relExt.startsWith('..') || path.isAbsolute(relExt)) continue;
          for (const abs of await filesUnder(hit.dir)) {
            await addRelFile(path.relative(docDir, abs));
          }
        }

        // Build nested git tree purely via plumbing (working tree and index are never touched).
        interface TreeNode {
          blobs: Map<string, string>;
          dirs: Map<string, TreeNode>;
        }
        const rootNode = (): TreeNode => ({ blobs: new Map(), dirs: new Map() });
        const root = rootNode();

        for (const [rel, buf] of [...fileMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
          const blob = (await g.git(['hash-object', '-w', '--no-filters', '--stdin'], { input: buf })).trim();
          const parts = rel.split('/');
          let cur = root;
          for (let i = 0; i < parts.length - 1; i++) {
            let next = cur.dirs.get(parts[i]);
            if (!next) {
              next = rootNode();
              cur.dirs.set(parts[i], next);
            }
            cur = next;
          }
          cur.blobs.set(parts[parts.length - 1], blob);
        }

        const writeTree = async (node: TreeNode): Promise<string> => {
          const lines: string[] = [];
          for (const [name, sha] of node.blobs) lines.push(`100644 blob ${sha}\t${name}`);
          for (const [name, child] of node.dirs) {
            const subSha = await writeTree(child);
            lines.push(`040000 tree ${subSha}\t${name}`);
          }
          lines.sort();
          return (await g.git(['mktree'], { input: lines.join('\n') + '\n' })).trim();
        };

        const treeSha = await writeTree(root);
        const pubRef = `refs/qwrite/publish/${g.slug}/${branch.replace(/\//g, '%2F')}`;
        const prev = await g.refSha(pubRef);
        const msg = (typeof req?.message === 'string' && req.message.trim()) || `Publish ${this.doc.name}`;
        const commitArgs = ['-c', 'commit.gpgsign=false', 'commit-tree', treeSha, ...(prev ? ['-p', prev] : []), '-m', msg];
        const env = {
          ...process.env,
          GIT_AUTHOR_NAME: g.human.name,
          GIT_AUTHOR_EMAIL: g.human.email,
          GIT_COMMITTER_NAME: g.human.name,
          GIT_COMMITTER_EMAIL: g.human.email,
        };
        const commitSha = (await g.git(commitArgs, { env })).trim();
        await g.git(['update-ref', pubRef, commitSha, prev ?? '']);

        const pushTarget = !st.remotes.includes(target) && path.isAbsolute(target) ? pathToFileURL(target).href : target;
        const push = await this.networkGit(['push', '--porcelain', '--no-verify', pushTarget, `${commitSha}:refs/heads/${branch}`]);
        if (push.code !== 0) {
          const out = `${push.stdout.toString('utf8')}\n${push.stderr}`;
          const err = classifyNetError(push, g.repoRoot);
          return { ok: false, commit: commitSha, branch, target, files: [...fileMap.keys()], message: err.message, details: out };
        }
        return {
          ok: true,
          commit: commitSha,
          branch,
          target,
          files: [...fileMap.keys()].sort(),
          message: `Published clean release (${fileMap.size} file${fileMap.size === 1 ? '' : 's'}, no .qwrite/ history or comments) to ${target} (${branch}).`,
        };
      } catch (e) {
        return { ok: false, branch, target, files: [], message: (e as Error).message };
      }
    });
  }

  // ------------------------------------------------------------------ identities

  /** Everyone who has edited the document (recent branch history, pending versions), with their classification. */
  async identities(): Promise<GitIdentity[]> {
    const g = this.git;
    const cls = await g.classifier();
    const ov = (await this.doc.settings.get()).authorKinds;
    const seen = new Map<string, GitIdentity>();
    const add = (name: string, email: string, body = '') => {
      const key = (email || name).toLowerCase();
      if (!name || seen.has(key)) return;
      const k = cls(name, email, body);
      const o = ov[email.toLowerCase()] ?? ov[name.toLowerCase()];
      seen.set(key, { name, email, kind: k.kind, self: k.self, ...(o ? { override: o } : {}) });
    };
    add(g.human.name, g.human.email);
    for (const rev of [g.mode === 'side' ? await g.tipSha() : null, await g.headSha()]) {
      if (!rev) continue;
      const r = await g.gitRaw(['log', '-n', '300', '--format=%an%x1f%ae%x1f%B%x1e', rev, '--', g.relPath]);
      for (const rec of r.stdout.toString().split('\x1e')) {
        const [name, email, body] = rec.replace(/^\n+/, '').split('\x1f');
        if (name && email !== undefined && email !== 'qwrite@qwrite.local') add(name, email, body);
      }
    }
    return [...seen.values()];
  }
}

// ------------------------------------------------------------------ clone

/** Accept https://, ssh://, user@host:path, file:// URLs and absolute paths of local repositories. */
export async function checkCloneUrl(u: unknown): Promise<string> {
  if (typeof u !== 'string' || !u.trim()) throw new HttpError(400, 'Enter the repository URL');
  const url = u.trim();
  if (url.startsWith('-') || /[\0\r\n]/.test(url) || url.includes('::')) throw new HttpError(400, 'That is not a repository URL');
  if (/^https:\/\/[^\s/@]+(@[^\s/]+)?\/\S+$/i.test(url)) return url;
  if (/^ssh:\/\/[^\s]+\/\S+$/i.test(url)) return url;
  if (/^[\w.-]+@[\w.-]+:[^\s\\][^\s]*$/.test(url)) return url;
  if (/^file:\/\/\S+$/i.test(url)) return url;
  if (path.isAbsolute(url)) {
    try {
      if ((await fs.stat(url)).isDirectory()) return url;
    } catch {
      /* fall through */
    }
    throw new HttpError(400, `No such folder: ${url}`);
  }
  if (/^http:\/\//i.test(url)) throw new HttpError(400, 'Use an https:// URL (plain http is not supported)');
  throw new HttpError(400, 'Enter an https:// or ssh:// URL, user@host:path, or the full path of a local repository');
}

export function cloneName(url: string): string {
  const last = url.replace(/[\\/]+$/, '').split(/[\\/:]/).pop() ?? '';
  return last.replace(/\.git$/i, '').replace(/[<>:"|?*\x00-\x1f]/g, '').trim() || 'repository';
}

/** `git clone` into a new folder `parent/name`; refuses a non-empty existing folder. */
export async function cloneRepo(req: CloneRequest, gitAuth?: GitAuthService): Promise<{ path: string }> {
  const url = await checkCloneUrl(req?.url);
  const parent = req?.parent;
  if (typeof parent !== 'string' || !path.isAbsolute(parent)) throw new HttpError(400, '`parent` must be an absolute folder path');
  try {
    if (!(await fs.stat(parent)).isDirectory()) throw new Error();
  } catch {
    throw new HttpError(400, `Folder does not exist: ${parent}`);
  }
  const name = typeof req.name === 'string' && req.name.trim() ? req.name.trim() : cloneName(url);
  if (/[\\/]/.test(name) || name === '.' || name === '..' || /[<>:"|?*\x00-\x1f]/.test(name)) throw new HttpError(400, `Not a folder name: ${name}`);
  const dest = path.join(path.resolve(parent), name);
  try {
    const st = await fs.stat(dest);
    if (!st.isDirectory()) throw new HttpError(409, `A file already exists at ${dest}`);
    if ((await fs.readdir(dest)).length) throw new HttpError(409, `The folder ${dest} already exists and is not empty; choose another name or folder.`);
  } catch (e) {
    if (e instanceof HttpError) throw e;
  }
  const ssh = (await run('git', ['config', 'core.sshCommand'], { cwd: parent })).code === 0;
  const authEnv = (await gitAuth?.netEnv()) ?? {};
  const r = await run('git', ['clone', '--', url, dest], {
    cwd: parent,
    env: { ...process.env, ...networkEnv(ssh), ...authEnv },
    timeoutMs: CLONE_TIMEOUT_MS,
  });
  if (r.code !== 0) {
    const e = classifyNetError(r, parent, CLONE_TIMEOUT_MS);
    const msg = e.code === 'auth' ? e.message.replace('`git push`', `\`git clone ${url}\``) : e.message;
    throw new HttpError(e.code === 'auth' ? 401 : 502, `${msg}\n\n${r.stderr.trim().slice(0, 1500)}`);
  }
  return { path: dest };
}

