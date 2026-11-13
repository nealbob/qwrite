import fs from 'node:fs/promises';
import path from 'node:path';
import { stripCommentsWithMap, type AuthorKind, type Version } from '@qwrite/core';
import { HttpError, Mutex, normalizeEol, run, slugify, type RunResult } from './util.js';

export interface Identity {
  name: string;
  email: string;
}

export const AI_EMAIL_DOMAIN = '@qwrite.local';
export const AI_IDENTITY: Identity = { name: 'Claude', email: 'claude@qwrite.local' };
export const AUTOSAVE_TRAILER = 'Qwrite-Autosave: true';

export function aiIdentity(name?: string): Identity {
  if (!name || name.toLowerCase() === 'claude') return AI_IDENTITY;
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'ai';
  return { name, email: `${slug}${AI_EMAIL_DOMAIN}` };
}

export function kindOfEmail(email: string): AuthorKind {
  return email.toLowerCase().endsWith(AI_EMAIL_DOMAIN) ? 'ai' : 'human';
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
}

export interface VersionChain {
  versions: Version[];
  baseline: BaselineInfo;
  /** True when history was rewritten and we fell back to [baseline, current]. */
  fellBack: boolean;
}

interface GitOpts {
  input?: string;
  env?: Record<string, string>;
  cwd?: string;
}

/** All git work for one document. Uses the git CLI only. */
export class GitService {
  readonly dir: string;
  readonly file: string;
  /** Path of the document relative to the repo root, with forward slashes. */
  relPath = '';
  repoRoot = '';
  human: Identity = { name: 'Qwrite User', email: 'user@localhost' };
  private lock = new Mutex();

  constructor(public docPath: string) {
    this.docPath = path.resolve(docPath);
    this.dir = path.dirname(this.docPath);
    this.file = path.basename(this.docPath);
  }

  get baselineRef(): string {
    return `refs/qwrite/reviewed/${slugify(this.relPath)}`;
  }

  /** Serialise a git critical section (commit, baseline updates). Not re-entrant. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.lock.run(fn);
  }

  async gitRaw(args: string[], opts: GitOpts = {}): Promise<RunResult> {
    return run('git', ['-c', 'core.quotepath=off', ...args], {
      cwd: opts.cwd ?? this.dir,
      input: opts.input,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env ?? {}) },
    });
  }

  async git(args: string[], opts: GitOpts = {}): Promise<string> {
    const r = await this.gitRaw(args, opts);
    if (r.code !== 0) throw new HttpError(500, `git ${args[0]} failed: ${r.stderr.trim().slice(0, 400)}`);
    return r.stdout.toString('utf8');
  }

  /** Prepare the repo: init if needed, resolve identities, make sure HEAD tracks the document, create baseline. */
  async init(): Promise<void> {
    const inside = await this.gitRaw(['rev-parse', '--show-toplevel']);
    if (inside.code !== 0) {
      await this.git(['init']);
    }
    this.repoRoot = (await this.git(['rev-parse', '--show-toplevel'])).trim();
    const prefix = (await this.git(['rev-parse', '--show-prefix'])).trim();
    this.relPath = prefix + this.file;

    const name = (await this.gitRaw(['config', 'user.name'])).stdout.toString().trim();
    const email = (await this.gitRaw(['config', 'user.email'])).stdout.toString().trim();
    this.human = { name: name || this.human.name, email: email || this.human.email };

    await this.exclusive(async () => {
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
  }

  async headSha(): Promise<string | null> {
    const r = await this.gitRaw(['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
    return r.code === 0 ? r.stdout.toString().trim() : null;
  }

  /** Document text at a commit (LF-normalised), or null if absent. */
  async readAt(sha: string): Promise<string | null> {
    const r = await this.gitRaw(['cat-file', 'blob', `${sha}:${this.relPath}`]);
    return r.code === 0 ? normalizeEol(r.stdout.toString('utf8')) : null;
  }

  async isAncestor(a: string, b: string): Promise<boolean> {
    return (await this.gitRaw(['merge-base', '--is-ancestor', a, b])).code === 0;
  }

  private async onRemote(sha: string): Promise<boolean> {
    const r = await this.gitRaw(['branch', '-r', '--contains', sha]);
    return r.code === 0 && r.stdout.toString().trim() !== '';
  }

  private identityEnv(id: Identity): Record<string, string> {
    return {
      GIT_AUTHOR_NAME: id.name,
      GIT_AUTHOR_EMAIL: id.email,
      GIT_COMMITTER_NAME: id.name,
      GIT_COMMITTER_EMAIL: id.email,
    };
  }

  private async commitIndexed(opts: CommitOptions, unborn: boolean, amend = false): Promise<void> {
    const message = opts.autosave ? `${opts.message}\n\n${AUTOSAVE_TRAILER}\n` : `${opts.message}\n`;
    const args = ['-c', 'commit.gpgsign=false', 'commit', '--no-verify', '--quiet', '-F', '-'];
    if (amend) args.push('--amend');
    if (!unborn) args.push('--only');
    args.push('--', this.relPath);
    await this.git(args, { input: message, env: this.identityEnv(opts.author) });
  }

  /**
   * Commit the document (and only the document). Returns the new HEAD sha, or null when the
   * document already matches HEAD. Squashes consecutive autosaves by the same human.
   */
  async commitDoc(opts: CommitOptions): Promise<string | null> {
    return this.exclusive(async () => {
      const head = await this.headSha();
      const cur = normalizeEol(await fs.readFile(this.docPath, 'utf8'));
      if (head && (await this.readAt(head)) === cur) return null;

      await this.git(['add', '--', this.relPath]);
      let amend = false;
      if (head && opts.autosave) {
        const msg = (await this.git(['log', '-1', '--format=%B%x1f%ae', head])).split('\x1f');
        const base = await this.readBaseline();
        if (
          msg[0].includes(AUTOSAVE_TRAILER) &&
          msg[1].trim() === opts.author.email &&
          base?.head !== head &&
          !(await this.onRemote(head))
        ) {
          amend = true;
          // Squashing must not produce an empty commit (the edit went back to the parent's text).
          const parent = await this.gitRaw(['rev-parse', '--verify', '-q', `${head}^`]);
          if (parent.code === 0 && (await this.readAt(parent.stdout.toString().trim())) === cur) amend = false;
        }
      }
      await this.commitIndexed(opts, !head, amend);
      return this.headSha();
    });
  }

  // ---------------------------------------------------------------------- baseline

  /** Sha of the baseline commit, or null. */
  async baselineSha(): Promise<string | null> {
    const r = await this.gitRaw(['rev-parse', '--verify', '-q', `${this.baselineRef}^{commit}`]);
    return r.code === 0 ? r.stdout.toString().trim() : null;
  }

  /**
   * The newest commit a baseline may name as Qwrite-Head without stopping the
   * next autosave from being squashed into HEAD: HEAD's parent when HEAD is a
   * squashable autosave (amending keeps the parent, so it stays an ancestor),
   * else HEAD.
   */
  async squashSafeHead(): Promise<string | null> {
    const head = await this.headSha();
    if (!head) return null;
    const msg = (await this.git(['log', '-1', '--format=%B%x1f%ae', head])).split('\x1f');
    if (!msg[0].includes(AUTOSAVE_TRAILER) || msg[1].trim() !== this.human.email) return head;
    const parent = await this.gitRaw(['rev-parse', '--verify', '-q', `${head}^`]);
    return parent.code === 0 ? parent.stdout.toString().trim() : head;
  }

  async readBaseline(): Promise<BaselineInfo | null> {
    const r = await this.gitRaw(['rev-parse', '--verify', '-q', `${this.baselineRef}^{commit}`]);
    if (r.code !== 0) return null;
    const sha = r.stdout.toString().trim();
    const msg = await this.git(['log', '-1', '--format=%B', sha]);
    const m = /^Qwrite-Head:\s*([0-9a-f]{7,40})\s*$/m.exec(msg);
    const text = await this.git(['cat-file', 'blob', `${sha}:${this.relPath}`]);
    // Baselines hold prose only; ones written before that rule may still contain comment markup.
    return { sha, head: m ? m[1] : null, text: stripCommentsWithMap(normalizeEol(text)).text };
  }

  /** Write a synthetic baseline commit with git plumbing; the ref now points at it. */
  async writeBaseline(text: string, head: string | null): Promise<string> {
    text = stripCommentsWithMap(text).text; // the baseline never holds comment markup
    const env = this.identityEnv({ name: 'Qwrite', email: 'qwrite@qwrite.local' });
    const blob = (await this.git(['hash-object', '-w', '--no-filters', '--stdin'], { input: text })).trim();
    const parts = this.relPath.split('/');
    let entry = `100644 blob ${blob}\t${parts[parts.length - 1]}\n`;
    let tree = '';
    for (let i = parts.length - 1; i >= 0; i--) {
      tree = (await this.git(['mktree'], { input: entry })).trim();
      if (i > 0) entry = `040000 tree ${tree}\t${parts[i - 1]}\n`;
    }
    const old = await this.gitRaw(['rev-parse', '--verify', '-q', `${this.baselineRef}^{commit}`]);
    const args = ['commit-tree', tree];
    if (old.code === 0) args.push('-p', old.stdout.toString().trim());
    args.push('-F', '-');
    const commit = (await this.git(args, { input: `Qwrite baseline\n\nQwrite-Head: ${head ?? ''}\n`, env })).trim();
    await this.git(['update-ref', this.baselineRef, commit]);
    return commit;
  }

  // ---------------------------------------------------------------------- versions

  /** The chain of versions for computeChanges: [baseline, commits since Qwrite-Head..., working]. */
  async versionChain(workingText: string): Promise<VersionChain> {
    let baseline = await this.readBaseline();
    if (!baseline) {
      await this.exclusive(async () => {
        await this.writeBaseline(workingText, await this.headSha());
      });
      baseline = (await this.readBaseline())!;
    }
    const versions: Version[] = [
      { text: baseline.text, author: this.human.name, authorKind: 'human', sha: baseline.sha, message: 'Baseline' },
    ];
    const head = await this.headSha();
    let fellBack = false;
    if (baseline.head && head && (await this.isAncestor(baseline.head, head))) {
      if (baseline.head !== head) {
        const log = await this.git([
          'log',
          '--reverse',
          '--format=%H%x1f%an%x1f%ae%x1f%aI%x1f%B%x1e',
          `${baseline.head}..${head}`,
          '--',
          this.relPath,
        ]);
        for (const rec of log.split('\x1e')) {
          const r = rec.replace(/^\n+/, '');
          if (!r.trim()) continue;
          const [sha, name, email, date, body] = r.split('\x1f');
          const text = await this.readAt(sha);
          if (text === null) continue;
          const message = body
            .split('\n')
            .filter((l) => !/^Qwrite-[A-Za-z-]+:/.test(l))
            .join('\n')
            .trim();
          versions.push({ text, author: name, authorKind: kindOfEmail(email), sha, message, date });
        }
      }
    } else {
      fellBack = true;
    }
    const last = versions[versions.length - 1];
    if (last.text !== workingText || versions.length === 1) {
      // Uncommitted content: the watcher would commit it as the AI author, so credit it to the AI.
      const ai = !fellBack && last.text !== workingText;
      versions.push({
        text: workingText,
        author: ai ? AI_IDENTITY.name : this.human.name,
        authorKind: ai ? 'ai' : 'human',
        message: ai ? 'External edit' : undefined,
      });
    }
    return { versions, baseline, fellBack };
  }
}
