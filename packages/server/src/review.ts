import fs from 'node:fs/promises';
import path from 'node:path';
import {
  acceptAll,
  acceptChange,
  computeChanges,
  rejectAll,
  rejectChange,
  type AuthorRange,
  type Change,
  type ChangeSet,
  type ChangesResponse,
  type DocPayload,
} from '@qwrite/core';
import type { DocService } from './doc.js';
import { HttpError, Mutex } from './util.js';

export interface Computed {
  set: ChangeSet;
  authorship: AuthorRange[];
  baselineSha: string;
  baselineHead: string | null;
  fellBack: boolean;
}

function snippet(s: string, n = 50): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

export function summarize(c: Change): string {
  const what =
    c.kind === 'insert'
      ? `insert "${snippet(c.inserted)}"`
      : c.kind === 'delete'
        ? `delete "${snippet(c.deleted)}"`
        : `replace "${snippet(c.deleted, 25)}" with "${snippet(c.inserted, 25)}"`;
  return `${what} (${c.author})`;
}

/** Pending changes derived from git, and accept / reject. */
export class ReviewService {
  private lock = new Mutex();

  constructor(private doc: DocService) {}

  get logPath(): string {
    return path.join(this.doc.dir, '.qwrite', 'review-log.jsonl');
  }

  async compute(): Promise<Computed> {
    const text = await this.doc.currentText();
    const chain = await this.doc.git.versionChain(text);
    const r = computeChanges(chain.versions);
    return {
      set: { baseText: r.baseText, curText: r.curText, changes: r.changes },
      authorship: r.authorship,
      baselineSha: chain.baseline.sha,
      baselineHead: chain.baseline.head,
      fellBack: chain.fellBack,
    };
  }

  toResponse(c: Computed): ChangesResponse {
    return { baseline: c.baselineSha, baseText: c.set.baseText, changes: c.set.changes, authorship: c.authorship };
  }

  async changes(): Promise<ChangesResponse> {
    return this.toResponse(await this.compute());
  }

  private async log(action: 'accept' | 'reject', changes: Change[]): Promise<void> {
    if (changes.length === 0) return;
    await fs.mkdir(path.dirname(this.logPath), { recursive: true });
    const ts = new Date().toISOString();
    const lines = changes.map((c) =>
      JSON.stringify({
        timestamp: ts,
        action,
        document: this.doc.name,
        reviewer: this.doc.git.human.name,
        change: c,
        author: c.author,
        authorKind: c.authorKind,
        rationale: c.message ?? null,
      }),
    );
    await fs.appendFile(this.logPath, lines.join('\n') + '\n', 'utf8');
  }

  /** When nothing is pending, move the baseline to HEAD so the commit chain stays short. */
  private async tidy(): Promise<void> {
    const c = await this.compute();
    if (c.set.changes.length === 0) {
      const git = this.doc.git;
      await git.exclusive(async () => {
        const head = await git.headSha();
        if (c.baselineHead !== head || c.fellBack) await git.writeBaseline(c.set.baseText, head);
      });
    }
  }

  private find(c: Computed, id: string): Change {
    const ch = c.set.changes.find((x) => x.id === id);
    if (!ch) throw new HttpError(404, `change ${id} not found (it may have been resolved or edited)`);
    return ch;
  }

  private async setBaseline(c: Computed, text: string): Promise<void> {
    const git = this.doc.git;
    await git.exclusive(async () => {
      await git.writeBaseline(text, c.fellBack ? await git.headSha() : c.baselineHead);
    });
  }

  accept(id: string): Promise<ChangesResponse> {
    return this.lock.run(async () => {
      const c = await this.compute();
      const ch = this.find(c, id);
      await this.setBaseline(c, acceptChange(c.set, id));
      await this.log('accept', [ch]);
      await this.tidy();
      this.doc.emit({ type: 'changes-updated' });
      return this.changes();
    });
  }

  acceptAll(): Promise<ChangesResponse> {
    return this.lock.run(async () => {
      const c = await this.compute();
      const git = this.doc.git;
      await git.exclusive(async () => {
        await git.writeBaseline(acceptAll(c.set), await git.headSha());
      });
      await this.log('accept', c.set.changes);
      this.doc.emit({ type: 'changes-updated' });
      return this.changes();
    });
  }

  reject(id: string): Promise<{ doc: DocPayload; changes: ChangesResponse }> {
    return this.lock.run(async () => {
      const c = await this.compute();
      const ch = this.find(c, id);
      const text = rejectChange(c.set, id);
      const res = await this.doc.writeAs(text, {
        actor: this.doc.humanActor(),
        message: `Reject: ${summarize(ch)}`,
        source: 'review',
      });
      await this.log('reject', [ch]);
      await this.tidy();
      return { doc: res.doc, changes: await this.changes() };
    });
  }

  rejectAll(): Promise<{ doc: DocPayload; changes: ChangesResponse }> {
    return this.lock.run(async () => {
      const c = await this.compute();
      const res = await this.doc.writeAs(rejectAll(c.set), {
        actor: this.doc.humanActor(),
        message: `Reject all changes (${c.set.changes.length})`,
        source: 'review',
      });
      await this.log('reject', c.set.changes);
      await this.tidy();
      return { doc: res.doc, changes: await this.changes() };
    });
  }
}
