import fs from 'node:fs/promises';
import path from 'node:path';
import {
  acceptChange,
  computeChanges,
  parseComments,
  rejectChange,
  stripCommentsWithMap,
  type CommentThread,
  type AuthorRange,
  type Change,
  type ChangeSet,
  type ChangesResponse,
  type DocPayload,
} from '@qwrite/core';
import type { DocService } from './doc.js';
import { HttpError, Mutex } from './util.js';

export interface Computed {
  /** Public view: baseText is comment-free; curText is the real file text; offsets index those texts. */
  set: ChangeSet;
  /** The same changes (same order and ids) in comment-stripped coordinates, for accept / reject. */
  inner: ChangeSet;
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

/**
 * Rebuild of one thread's markup with a different anchor, keeping the original entries byte for byte.
 * An empty anchor gives a point comment.
 */
function threadMarkup(text: string, t: CommentThread, anchor: string): string {
  const entries = t.anchor === '' ? text.slice(t.start, t.end) : text.slice(t.start + 3 + t.anchor.length + 3, t.end);
  return (anchor === '' ? '' : `{==${anchor}==}`) + entries;
}

/**
 * Undo one change on the REAL text (comments included): replace the real range [ms, me) with `deleted`.
 * Comment threads whose markup the range touches are kept:
 *  - a thread wholly inside the range becomes a point comment placed right after the restored text;
 *  - a thread cut by the range keeps the part of its anchor that stays (prefix before the restored text,
 *    suffix after it); if nothing of the anchor stays it becomes a point comment after the restored text;
 *  - a range wholly inside an anchor is a plain splice.
 */
function spliceReject(real: string, ms: number, me: number, deleted: string): string {
  let start = ms;
  let end = me;
  let head = '';
  let tail = '';
  for (const t of parseComments(real)) {
    if (!(t.start < me && t.end > ms)) continue;
    const aStart = t.anchor === '' ? t.start : t.start + 3;
    const aEnd = aStart + t.anchor.length;
    if (t.anchor !== '' && ms >= aStart && me <= aEnd) continue; // wholly inside the anchor
    if (t.start < ms) {
      // the range starts inside the anchor: keep the anchor prefix, restored text follows the thread
      head += threadMarkup(real, t, t.anchor.slice(0, Math.max(0, ms - aStart)));
      start = Math.min(start, t.start);
      end = Math.max(end, t.end);
    } else if (t.end <= me) {
      tail += threadMarkup(real, t, '');
    } else {
      // the range ends inside the anchor: keep the suffix
      tail += threadMarkup(real, t, t.anchor.slice(Math.max(0, me - aStart)));
      end = Math.max(end, t.end);
    }
  }
  return real.slice(0, start) + head + deleted + tail + real.slice(end);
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
    // Comments are not edits: every version is compared with its comment markup removed.
    const r = computeChanges(chain.versions.map((v) => ({ ...v, text: stripCommentsWithMap(v.text).text })));
    const map = stripCommentsWithMap(text);
    // Changes are in stripped coordinates; the API speaks real-file coordinates for the current text.
    // A range maps start->'start', end->'end' so it never swallows adjacent markup and stays inside an anchor.
    // An empty range (a deletion) sits at one point, mapped with 'end': before markup that follows it.
    const changes = r.changes.map((c) => {
      const empty = c.curStart === c.curEnd;
      return {
        ...c,
        curStart: map.toOriginal(c.curStart, empty ? 'end' : 'start'),
        curEnd: map.toOriginal(c.curEnd, 'end'),
      };
    });
    // Authorship tiles the real text; each internal boundary maps with 'start', so a thread's closing
    // markup and entries belong to the range of its anchor and a point comment to the text before it.
    const authorship: AuthorRange[] = r.authorship.map((a, i, all) => ({
      ...a,
      start: i === 0 ? 0 : map.toOriginal(a.start, 'start'),
      end: i === all.length - 1 ? text.length : map.toOriginal(a.end, 'start'),
    }));
    return {
      set: { baseText: r.baseText, curText: text, changes },
      inner: { baseText: r.baseText, curText: r.curText, changes: r.changes },
      authorship,
      baselineSha: chain.baseline.sha,
      baselineHead: chain.baseline.head,
      fellBack: chain.fellBack,
    };
  }

  /**
   * New current (real) text with the changes at `idx` undone, comments kept. Changes are undone in reverse
   * document order so the (real) offsets of the remaining ones stay valid. If the comments cannot be kept
   * consistently (the prose would not come out right) it falls back to the comment-free plain reject.
   * With no comments left, the result is exactly the baseline when everything is undone (absorbing
   * whitespace differences the change list hides).
   */
  private rejectIdx(c: Computed, idx: number[]): string {
    const order = [...idx].sort((x, y) => y - x);
    let real = c.set.curText;
    let expected = c.inner.curText;
    for (const i of order) {
      const ic = c.inner.changes[i];
      const pc = c.set.changes[i];
      real = spliceReject(real, pc.curStart, pc.curEnd, ic.deleted);
      expected = expected.slice(0, ic.curStart) + ic.deleted + expected.slice(ic.curEnd);
    }
    const all = idx.length === c.set.changes.length;
    if (stripCommentsWithMap(real).text !== expected) return all ? c.inner.baseText : rejectChange(c.inner, c.inner.changes[idx[0]].id);
    if (all && parseComments(real).length === 0) return c.inner.baseText;
    return real;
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
      await this.setBaseline(c, acceptChange(c.inner, id));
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
        await git.writeBaseline(c.inner.curText, await git.headSha());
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
      const text = this.rejectIdx(c, [c.set.changes.indexOf(ch)]);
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
      const res = await this.doc.writeAs(this.rejectIdx(c, c.set.changes.map((_, i) => i)), {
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
