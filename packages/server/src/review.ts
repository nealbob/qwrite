import path from 'node:path';
import {
  acceptChange,
  acceptChanges,
  computeChanges,
  diffTokens,
  foldEdit,
  hashText,
  parseComments,
  stripCommentsWithMap,
  tokenize,
  type CommentThread,
  type AuthorRange,
  type Change,
  type ChangeActionRequest,
  type ChangeGroupRequest,
  type ChangeSet,
  type ChangesResponse,
  type DocPayload,
  type QwriteSettings,
  type AttributeRequest,
  type AuthorInfo,
  type Version,
  type AuthorKind,
  type HistoryMode,
  isSelf,
  isTemplateAuthor,
  OUTSIDE_EDIT_AUTHOR,
  PRE_HISTORY_AUTHOR,
  TEMPLATE_AUTHOR,
} from '@qwrite/core';
import { handleOf, type DocService, type WriteSource } from './doc.js';
import { OUTSIDE_IDENTITY, aiIdentity, type Identity, type VersionChain } from './git.js';
import { AttributionStore, SettingsService, cleanAuthorName } from './settings.js';
import { HttpError, Mutex } from './util.js';
import { appendReviewLog, changeContext, cleanRejectNote, cleanRejectReason } from './history.js';

export interface Computed {
  /** Public view: baseText is comment-free; curText is the real file text; offsets index those texts. */
  set: ChangeSet;
  /** The same changes (same order and ids) in comment-stripped coordinates, for accept / reject. */
  inner: ChangeSet;
  authorship: AuthorRange[];
  baselineSha: string;
  baselineHead: string | null;
  fellBack: boolean;
  /** Stripped -> real offsets of the current text. */
  toReal: (offset: number, bias: 'start' | 'end') => number;
  /** The version chain the changes were computed from (overrides applied). */
  versions: Version[];
  authors: AuthorInfo[];
}

/**
 * What an accept / reject acts on: a whole current change, or (when the change
 * the client saw has since grown or moved) the part of a current change that
 * the client saw, in stripped coordinates.
 */
type Target =
  | { whole: true; index: number }
  | { whole: false; index: number; seen: Change; /** on reject, the new text for the current change's range */ rejectText: string; /** on accept, the new baseline */ newBase?: string };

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


/**
 * Pending changes derived from git, and accept / reject.
 *
 * Concurrency: every read of the changes and every accept / reject runs under
 * the document lock (`doc.locked`), so the text, the baseline and HEAD are
 * read and written as one consistent state: an autosave can never land
 * between computing a change and acting on it. (Lock order: this.lock, then
 * the document lock; the document lock's holders never take this.lock.)
 */
export class ReviewService {
  private lock = new Mutex();
  readonly settings: SettingsService;
  readonly attribution: AttributionStore;

  constructor(private doc: DocService) {
    this.settings = doc.settings;
    this.attribution = new AttributionStore(doc.dir);
    doc.onWrite = (w) => this.afterWrite(w);
    doc.outsideAuthor = () => this.outsideAuthor();
    // A re-attributed commit must keep its sha: never squash the next autosave into it.
    doc.git.pinned = async (sha) => sha in (await this.attribution.get());
  }

  /** Who an outside edit is credited to, from the document's outsideEditAuthor setting. */
  private async outsideAuthor(): Promise<{ author: Identity; ask: boolean }> {
    const v = (await this.settings.get()).outsideEditAuthor;
    const human = this.doc.git.human;
    if (v === 'me' || v === human.name) return { author: human, ask: false };
    if (v === 'ask') return { author: OUTSIDE_IDENTITY, ask: true };
    return { author: aiIdentity(v), ask: false };
  }

  get logPath(): string {
    return path.join(this.doc.dir, '.qwrite', 'review-log.jsonl');
  }

  // ------------------------------------------------------------------ settings

  getSettings(): Promise<QwriteSettings> {
    return this.settings.get();
  }

  async patchSettings(p: Partial<QwriteSettings>): Promise<QwriteSettings> {
    const want = p && typeof p === 'object' ? (p as Partial<QwriteSettings>).historyMode : undefined;
    if (want !== undefined && want !== 'side' && want !== 'direct') throw new HttpError(400, '`historyMode` must be "side" or "direct"');
    let s: QwriteSettings;
    if (want && want !== this.doc.git.mode) {
      s = await this.switchMode(want, p);
      this.doc.emit({ type: 'repo-changed' });
    } else s = await this.settings.patch(p);
    this.doc.emit({ type: 'settings-changed' });
    this.doc.emit({ type: 'changes-updated' });
    return s;
  }

  /**
   * Switch where versions are recorded. To side history: the pending chain moves to the work ref
   * (nothing pending is lost). To direct: only with nothing pending, since the per-version history
   * lives in the side history and is not copied onto the branch.
   */
  private switchMode(mode: HistoryMode, p: Partial<QwriteSettings>): Promise<QwriteSettings> {
    return this.lock.run(() =>
      this.doc.locked(async () => {
        if (mode === 'direct') {
          const c = await this.computeHeld();
          if (c.set.changes.length)
            throw new HttpError(409, `Accept or reject the ${c.set.changes.length} pending change(s) first: switching to direct history starts from the reviewed text.`);
        }
        const s = await this.settings.patch(p);
        const migrated = await this.doc.git.setMode(mode);
        if (migrated) await this.attribution.remap(migrated);
        await this.doc.adoptTipHeld();
        return s;
      }),
    );
  }

  /**
   * Untracked human edits: when trackHuman is off, a write by the human from the
   * editor (blocks, source text, front matter, comment actions) is folded into
   * the baseline as it is committed, so it never shows as a pending change.
   * Pending changes it touches stay pending (see foldEdit). Review actions
   * (reject) and AI edits are never folded; an outside edit is folded only
   * when it is credited to the human (outsideEditAuthor 'me').
   */
  private async afterWrite(w: { prev: string; next: string; author: Identity; source: WriteSource }): Promise<void> {
    if (w.source !== 'editor' && w.source !== 'external') return;
    const git = this.doc.git;
    if (w.author.email !== git.human.email) return;
    if ((await this.settings.get()).trackHuman) return;
    await this.fold([{ prev: w.prev, next: w.next }], true);
  }

  /** Fold untracked human edits (prev -> next, in order) into the baseline. */
  private async fold(edits: Array<{ prev: string; next: string }>, moveHead: boolean): Promise<void> {
    const git = this.doc.git;
    await git.exclusive(async () => {
      const b = await git.readBaseline();
      if (!b) return;
      let folded = b.text;
      let last = '';
      for (const e of edits) {
        const prev = stripCommentsWithMap(e.prev).text;
        last = stripCommentsWithMap(e.next).text;
        if (prev !== last) folded = foldEdit(folded, prev, last);
      }
      if (folded === b.text) return;
      // Nothing left pending: also move Qwrite-Head up, so the version chain stays short.
      const head = moveHead && folded === last ? await git.squashSafeHead() : b.head;
      await git.writeBaseline(folded, head);
    });
  }

  // ------------------------------------------------------------------ computing

  /** Changes for the current text. */
  compute(): Promise<Computed> {
    return this.doc.locked(() => this.computeHeld());
  }

  /**
   * Cache of the last computation. Computing reads the whole version chain from git and diffs it,
   * which takes a noticeable fraction of a second on a long document with many versions; one accept
   * computes several times (before, after, and the client's refetch). Everything the result depends on
   * is in the key: the text, the baseline and tip commits (and their refs), the attribution overrides,
   * the settings and the human identity.
   */
  private cache: { key: string; text: string; c: Computed } | null = null;
  /** A version chain known in advance for a state key (after moving the baseline without reading git). */
  private seeded: { key: string; chain: VersionChain } | null = null;

  private async stateKey(baseSha?: string | null): Promise<string> {
    const git = this.doc.git;
    const [base, tip, attribution, settings] = await Promise.all([
      baseSha === undefined ? git.refSha(git.baselineRef) : Promise.resolve(baseSha),
      git.tipSha(),
      this.attribution.get(),
      this.settings.get(),
    ]);
    return JSON.stringify([git.mode, git.baselineRef, git.workRef, base, tip, git.human, attribution, settings]);
  }

  /** Same, for a caller that holds the document lock. */
  private async computeHeld(): Promise<Computed> {
    const text = this.doc.text;
    const key = await this.stateKey();
    if (this.cache && this.cache.key === key && this.cache.text === text) return this.cache.c;
    const seeded = this.seeded?.key === key ? this.seeded.chain : null;
    this.seeded = null;
    const chain = seeded && seeded.versions[seeded.versions.length - 1].text === text ? seeded : await this.doc.git.versionChain(text, await this.attribution.get());
    const c = await this.fromChain(chain, text);
    // versionChain may itself write a baseline (none yet): key the result on the state after it.
    this.cache = { key: await this.stateKey(), text, c };
    return c;
  }

  /** Last baseAuthorship result, keyed on the start version, its credit and the baseline. */
  private baseAuthCache: { key: string; ranges: AuthorRange[] | undefined } | null = null;

  /**
   * Side history: who wrote the baseline text, where it is still the text the document started with
   * (QWrite's start version): PRE_HISTORY_AUTHOR, or whom that version is credited to (TEMPLATE_AUTHOR).
   * The rest of the baseline is the user's, as before. Undefined when nothing of it predates the history.
   */
  private async baseAuthorship(chain: VersionChain): Promise<AuthorRange[] | undefined> {
    const git = this.doc.git;
    if (git.mode !== 'side') return undefined;
    const start = await git.startVersion();
    if (!start) return undefined;
    const o = (await this.attribution.get())[start.sha];
    const key = JSON.stringify([start.sha, o ?? null, chain.baseline.sha, git.human]);
    if (this.baseAuthCache?.key === key) return this.baseAuthCache.ranges;
    let ranges: AuthorRange[] | undefined;
    const startText = stripCommentsWithMap(start.text).text;
    const mine = o && (o.self ?? o.authorKind === 'human');
    if (startText.trim() && !mine) {
      const who = { author: o?.author ?? PRE_HISTORY_AUTHOR, authorKind: o?.authorKind ?? ('human' as const), self: false };
      ranges = computeChanges([
        { text: startText, ...who },
        { text: chain.baseline.text, author: git.human.name, authorKind: 'human', self: true },
      ]).authorship;
      if (!ranges.some((a) => !isSelf(a))) ranges = undefined;
    }
    this.baseAuthCache = { key, ranges };
    return ranges;
  }

  private async fromChain(chain: VersionChain, text: string): Promise<Computed> {
    const { trackHuman } = await this.settings.get();
    const baseAuthorship = await this.baseAuthorship(chain);
    // Comments are not edits: every version is compared with its comment markup removed.
    const r = computeChanges(
      chain.versions.map((v) => ({ ...v, text: stripCommentsWithMap(v.text).text })),
      { absorbHuman: !trackHuman, baseAuthorship },
    );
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
      toReal: (o, bias) => map.toOriginal(o, bias),
      versions: chain.versions,
      authors: await this.authorsFor(chain.versions, text, baseAuthorship),
    };
  }

  /**
   * Every author of this document with a stable colour: the human, then the non-human authors of the
   * version chain and of comments (a comment handle that matches no known name is its own author), in
   * order of first appearance; slots are persisted so they never shuffle. The neutral "Outside edit"
   * has its own colour, outside the palette.
   */
  /** Kind of every non-self author seen in this session (authors kept from earlier keep their kind). */
  private kinds = new Map<string, AuthorKind>();

  private async authorsFor(versions: Version[], text: string, base: AuthorRange[] = []): Promise<AuthorInfo[]> {
    const human = this.doc.git.human.name;
    const humanHandle = handleOf(human);
    const seen: string[] = [];
    let outside = false;
    // The baseline's pre-existing / template text: a neutral grey of its own, outside the palette.
    const neutral: AuthorInfo[] = [];
    for (const a of base) {
      if (isSelf(a) || neutral.some((n) => n.name === a.author)) continue;
      const color = a.author === PRE_HISTORY_AUTHOR ? 'prehistory' : isTemplateAuthor(a.author) ? 'template' : null;
      if (color) neutral.push({ name: a.author, kind: a.authorKind, self: false, handle: handleOf(a.author), color });
      else if (!seen.includes(a.author)) {
        // Credited to someone else (an answer to an older QWrite's question): an author like any other.
        seen.push(a.author);
        this.kinds.set(a.author, a.authorKind);
      }
    }
    for (const v of versions.slice(1)) {
      if (isSelf(v)) continue;
      if (v.author === OUTSIDE_EDIT_AUTHOR) outside = true;
      else {
        if (!seen.includes(v.author)) seen.push(v.author);
        this.kinds.set(v.author, v.authorKind);
      }
    }
    const prior = (await this.settings.get()).authorColors;
    const handles = new Set([...seen, ...Object.keys(prior)].map(handleOf));
    for (const t of parseComments(text))
      for (const e of t.entries) {
        const h = e.author;
        if (!h || h === 'unknown' || h === humanHandle || handles.has(h)) continue;
        handles.add(h);
        seen.push(h);
      }
    const { colors } = await this.settings.ensureColors(seen);
    const out: AuthorInfo[] = [{ name: human, kind: 'human', self: true, handle: humanHandle, color: 'human', email: this.doc.git.human.email }];
    if (outside) out.push({ name: OUTSIDE_EDIT_AUTHOR, kind: 'ai', self: false, handle: handleOf(OUTSIDE_EDIT_AUTHOR), color: 'outside' });
    out.push(...neutral);
    for (const [name, slot] of Object.entries(colors).sort((a, b) => a[1] - b[1]))
      if (name !== human && name !== OUTSIDE_EDIT_AUTHOR && !neutral.some((n) => n.name === name))
        out.push({ name, kind: this.kinds.get(name) ?? 'ai', self: false, handle: handleOf(name), color: `c${slot}` });
    return out;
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
    if (stripCommentsWithMap(real).text !== expected) return all ? c.inner.baseText : expected;
    if (all && parseComments(real).length === 0) return c.inner.baseText;
    return real;
  }

  toResponse(c: Computed): ChangesResponse {
    return {
      baseline: c.baselineSha,
      baseText: c.set.baseText,
      changes: c.set.changes,
      authorship: c.authorship,
      version: hashText(c.set.curText),
      authors: c.authors,
    };
  }

  async changes(): Promise<ChangesResponse> {
    return this.toResponse(await this.compute());
  }

  private async log(
    action: 'accept' | 'reject',
    changes: Change[],
    curText: string,
    opts?: { reason?: unknown; note?: unknown; bulk?: boolean },
  ): Promise<void> {
    if (changes.length === 0) return;
    const ts = new Date().toISOString();
    const reason = action === 'reject' ? cleanRejectReason(opts?.reason) : undefined;
    const note = action === 'reject' ? cleanRejectNote(opts?.note) : undefined;
    const bulk = opts?.bulk ? true : undefined;
    await appendReviewLog(
      this.logPath,
      changes.map((c) => ({
        timestamp: ts,
        action,
        document: this.doc.name,
        reviewer: this.doc.git.human.name,
        change: c,
        author: c.author,
        authorKind: c.authorKind,
        rationale: c.message ?? null,
        ...(reason ? { reason } : {}),
        ...(note ? { note } : {}),
        ...(bulk ? { bulk } : {}),
        ...changeContext(curText, c),
      })),
    );
  }

  /** When nothing is pending, move the baseline to HEAD so the commit chain stays short. Holds the document lock. */
  private async tidyHeld(): Promise<void> {
    const c = await this.computeHeld();
    if (c.set.changes.length === 0) {
      const git = this.doc.git;
      await git.exclusive(async () => {
        const head = await git.tipSha();
        if (c.baselineHead !== head || c.fellBack) await git.writeBaseline(c.set.baseText, head);
      });
    }
  }

  /**
   * The change the client means. Ids hash position and content, so they move
   * whenever the change (or text before it) is edited, e.g. while the user keeps
   * typing. Resolution order:
   *  1. the id itself;
   *  2. a change by the same author with the same deleted/inserted words (it
   *     moved, or the diff now draws its edges differently): the one nearest
   *     the old baseline position;
   *  3. the change grew (more was typed into it): act on exactly the part the
   *     client saw, provided that part is still wholly pending. Accept applies
   *     the seen change to the baseline (only if the baseline is the one the
   *     client saw); reject removes the seen words from the current change
   *     that contains them. Either must reduce the word-level distance between
   *     baseline and current text by exactly the size of the seen change.
   * Otherwise 404: the change really no longer exists.
   */
  private target(c: Computed, id: string, req: ChangeActionRequest | undefined, mode: 'accept' | 'reject'): Target {
    const index = c.set.changes.findIndex((x) => x.id === id);
    if (index >= 0) return { whole: true, index };
    const h = req?.change;
    if (h && typeof h.deleted === 'string' && typeof h.inserted === 'string' && Number.isInteger(h.baseStart) && Number.isInteger(h.baseEnd)) {
      const inner = c.inner.changes;
      const base = c.inner.baseText;
      const cur = c.inner.curText;
      const who = (x: Change) => x.author === h.author && x.authorKind === h.authorKind;
      const near = (x: Change) => Math.abs(x.baseStart - h.baseStart);
      const words = (s: string) => tokenize(s).filter((t) => t.trim() !== '');
      const same = (a: string[], b: string[]) => a.length === b.length && a.every((w, i) => w === b[i]);
      const dist = (a: string, b: string) => diffTokens(words(a), words(b)).reduce((n, r) => n + (r.op === 'same' ? 0 : r.tokens.length), 0);
      const hDel = words(h.deleted);
      const hIns = words(h.inserted);
      const size = hDel.length + hIns.length;
      const order = inner.map((x, k) => ({ x, k })).filter(({ x }) => who(x)).sort((a, b) => near(a.x) - near(b.x));
      const moved = order.find(({ x }) => x.kind === h.kind && same(words(x.deleted), hDel) && same(words(x.inserted), hIns));
      if (moved && (size > 0 || (moved.x.deleted === h.deleted && moved.x.inserted === h.inserted))) return { whole: true, index: moved.k };
      if (size > 0) {
        const before = dist(base, cur);
        if (mode === 'accept') {
          if (req?.baseline === c.baselineSha && h.baseStart <= h.baseEnd && base.slice(h.baseStart, h.baseEnd) === h.deleted) {
            const next = base.slice(0, h.baseStart) + h.inserted + base.slice(h.baseEnd);
            if (before - dist(next, cur) === size) return { whole: false, index: -1, seen: h, rejectText: '', newBase: next };
          }
        } else {
          for (const { x, k } of order) {
            // The seen insertion must still be inside x, word for word; a partial
            // undo of a replace is only defined when the deletion is the same.
            if (diffTokens(hIns, words(x.inserted)).some((r) => r.op === 'del')) continue;
            if (hDel.length && !same(words(x.deleted), hDel)) continue;
            let rejectText = '';
            let restored = false;
            for (const r of diffTokens(tokenize(h.inserted), tokenize(x.inserted))) {
              if (r.op === 'same' && r.tokens.some((t) => t.trim() !== '')) {
                if (!restored) rejectText += h.deleted;
                restored = true;
              } else if (r.op !== 'del') rejectText += r.tokens.join('');
            }
            if (!restored) rejectText = h.deleted + rejectText;
            const next = cur.slice(0, x.curStart) + rejectText + cur.slice(x.curEnd);
            if (before - dist(base, next) === size) return { whole: false, index: k, seen: h, rejectText };
          }
        }
      }
    }
    throw new HttpError(404, `change ${id} not found (it has been resolved, or edited so that it no longer exists)`);
  }

  private async setBaseline(c: Computed, text: string): Promise<void> {
    const git = this.doc.git;
    const sha = await git.exclusive(async () => git.writeBaseline(text, c.fellBack ? await git.tipSha() : c.baselineHead));
    // The commits after the baseline are unchanged (same Qwrite-Head), so the new chain is the old one
    // with the new baseline text: no need to read it back from git.
    if (!c.fellBack && typeof sha === 'string') {
      const v0 = { ...c.versions[0], text: stripCommentsWithMap(text).text, sha };
      this.seeded = {
        key: await this.stateKey(sha),
        chain: { versions: [v0, ...c.versions.slice(1)], baseline: { sha, head: c.baselineHead, text: v0.text }, fellBack: false },
      };
    }
  }

  accept(id: string, req?: ChangeActionRequest): Promise<ChangesResponse> {
    return this.lock.run(() =>
      this.doc.locked(async () => {
        const c = await this.computeHeld();
        const t = this.target(c, id, req, 'accept');
        if (t.whole) {
          await this.setBaseline(c, acceptChange(c.inner, c.inner.changes[t.index].id));
          await this.log('accept', [c.set.changes[t.index]], c.set.curText);
        } else {
          const base = c.inner.baseText;
          await this.setBaseline(c, t.newBase ?? base.slice(0, t.seen.baseStart) + t.seen.inserted + base.slice(t.seen.baseEnd));
          await this.log('accept', [t.seen], c.set.curText);
        }
        await this.tidyHeld();
        this.doc.emit({ type: 'changes-updated' });
        return this.toResponse(await this.computeHeld());
      }),
    );
  }

  /**
   * The current changes a group request means (e.g. the changes inside the user's selection), each
   * resolved like a single accept / reject. A change that only partly survives (it grew since) is a
   * 409: act on it alone.
   */
  private targets(c: Computed, req: ChangeGroupRequest | undefined, mode: 'accept' | 'reject'): number[] {
    const list = Array.isArray(req?.changes) ? req.changes : [];
    if (!list.length) throw new HttpError(400, '`changes` must be a non-empty array');
    const idx = new Set<number>();
    for (const ch of list) {
      if (!ch || typeof ch.id !== 'string') throw new HttpError(400, 'each change needs an `id`');
      const t = this.target(c, ch.id, { change: ch, baseline: req?.baseline }, mode);
      if (!t.whole) throw new HttpError(409, 'a selected change was edited since; accept or reject it on its own');
      idx.add(t.index);
    }
    return [...idx].sort((a, b) => a - b);
  }

  acceptMany(req?: ChangeGroupRequest): Promise<ChangesResponse> {
    return this.lock.run(() =>
      this.doc.locked(async () => {
        const c = await this.computeHeld();
        const idx = this.targets(c, req, 'accept');
        await this.setBaseline(c, acceptChanges(c.inner, idx.map((i) => c.inner.changes[i].id)));
        await this.log('accept', idx.map((i) => c.set.changes[i]), c.set.curText, { bulk: idx.length > 1 });
        await this.tidyHeld();
        this.doc.emit({ type: 'changes-updated' });
        return this.toResponse(await this.computeHeld());
      }),
    );
  }

  rejectMany(req?: ChangeGroupRequest): Promise<{ doc: DocPayload; changes: ChangesResponse }> {
    return this.lock.run(() =>
      this.doc.locked(async () => {
        const c = await this.computeHeld();
        const idx = this.targets(c, req, 'reject');
        const logged = idx.map((i) => c.set.changes[i]);
        const res = await this.doc.writeHeld(this.rejectIdx(c, idx), {
          actor: this.doc.humanActor(),
          message: logged.length === 1 ? `Reject: ${summarize(logged[0])}` : `Reject ${logged.length} selected changes`,
          source: 'review',
        });
        await this.log('reject', logged, c.set.curText, { reason: req?.reason, note: req?.note, bulk: logged.length > 1 });
        await this.tidyHeld();
        return { doc: res.doc, changes: this.toResponse(await this.computeHeld()) };
      }),
    );
  }

  acceptAll(): Promise<ChangesResponse> {
    return this.lock.run(() =>
      this.doc.locked(async () => {
        const c = await this.computeHeld();
        const git = this.doc.git;
        await git.exclusive(async () => {
          await git.writeBaseline(c.inner.curText, await git.tipSha());
        });
        await this.log('accept', c.set.changes, c.set.curText, { bulk: c.set.changes.length > 1 });
        this.doc.emit({ type: 'changes-updated' });
        return this.toResponse(await this.computeHeld());
      }),
    );
  }

  reject(id: string, req?: ChangeActionRequest): Promise<{ doc: DocPayload; changes: ChangesResponse }> {
    return this.lock.run(() =>
      this.doc.locked(async () => {
        const c = await this.computeHeld();
        const t = this.target(c, id, req, 'reject');
        let text: string;
        let logged: Change;
        if (t.whole) {
          logged = c.set.changes[t.index];
          text = this.rejectIdx(c, [t.index]);
        } else {
          logged = t.seen;
          const pc = c.set.changes[t.index];
          const ic = c.inner.changes[t.index];
          const real = spliceReject(c.set.curText, pc.curStart, pc.curEnd, t.rejectText);
          const expected = c.inner.curText.slice(0, ic.curStart) + t.rejectText + c.inner.curText.slice(ic.curEnd);
          text = stripCommentsWithMap(real).text === expected ? real : expected;
        }
        const res = await this.doc.writeHeld(text, {
          actor: this.doc.humanActor(),
          message: `Reject: ${summarize(logged)}`,
          source: 'review',
        });
        await this.log('reject', [logged], c.set.curText, { reason: req?.reason, note: req?.note });
        await this.tidyHeld();
        return { doc: res.doc, changes: this.toResponse(await this.computeHeld()) };
      }),
    );
  }

  rejectAll(): Promise<{ doc: DocPayload; changes: ChangesResponse }> {
    return this.lock.run(() =>
      this.doc.locked(async () => {
        const c = await this.computeHeld();
        const res = await this.doc.writeHeld(this.rejectIdx(c, c.set.changes.map((_, i) => i)), {
          actor: this.doc.humanActor(),
          message: `Reject all changes (${c.set.changes.length})`,
          source: 'review',
        });
        await this.log('reject', c.set.changes, c.set.curText, { bulk: true });
        await this.tidyHeld();
        return { doc: res.doc, changes: this.toResponse(await this.computeHeld()) };
      }),
    );
  }

  // ------------------------------------------------------------------ attribution

  /**
   * Credit the text a new document started with (QWrite's start version), instead of "Pre-existing":
   * 'template', the starter text of New from template (TEMPLATE_AUTHOR, neither the user nor an AI);
   * 'me', a blank new document's front matter (the title the user gave it).
   */
  creditStart(sha: string, who: 'template' | 'me'): Promise<void> {
    if (who === 'me') return this.attribution.set([sha], { author: this.doc.git.human.name, authorKind: 'human', self: true });
    return this.attribution.set([sha], { author: TEMPLATE_AUTHOR, authorKind: 'human', self: false });
  }

  /**
   * Re-attribute commits without rewriting history: the override is stored in `.qwrite/attribution.json`
   * and applied when the version chain is built. `id` names a change (all the commits it came from);
   * null means `req.shas`. Credited to the human while "Track changes" is off, the commits' edits
   * are folded into the baseline as if the human had typed them (they stop being pending).
   */
  attribute(id: string | null, req: AttributeRequest = {}): Promise<ChangesResponse> {
    return this.lock.run(() =>
      this.doc.locked(async () => {
        const git = this.doc.git;
        const kind = req.authorKind === 'human' ? 'human' : 'ai';
        const name = kind === 'human' ? git.human.name : cleanAuthorName(req.author);
        if (!name) throw new HttpError(400, '`author` is required');
        if (kind === 'ai' && name === git.human.name) throw new HttpError(400, 'to credit yourself, send authorKind "human"');
        const c = await this.computeHeld();
        let shas: string[];
        if (id !== null) {
          const t = this.target(c, id, req, 'reject');
          shas = c.inner.changes[t.index]?.shas ?? [];
          if (!shas.length) throw new HttpError(409, 'that change is not committed yet; try again in a moment');
        } else {
          if (!Array.isArray(req.shas) || !req.shas.length) throw new HttpError(400, '`shas` must be a non-empty array');
          shas = [];
          for (const s of req.shas) {
            if (typeof s !== 'string' || !/^[0-9a-f]{40}$/.test(s)) throw new HttpError(400, `not a commit sha: ${String(s)}`);
            if ((await git.gitRaw(['cat-file', '-e', `${s}^{commit}`])).code !== 0) throw new HttpError(404, `unknown commit ${s}`);
            if (!shas.includes(s)) shas.push(s);
          }
        }
        await this.attribution.set(shas, { author: name, authorKind: kind });
        const settings = await this.settings.get();
        if (kind === 'human' && !settings.trackHuman) {
          // Oldest first, as the edits happened; only commits still in the pending chain matter.
          const order = c.versions.map((v) => v.sha).filter((s): s is string => !!s && shas.includes(s));
          const edits = [];
          for (const s of order) edits.push({ prev: await git.readParent(s), next: (await git.readAt(s)) ?? '' });
          await this.fold(edits, false);
        }
        if (req.always) {
          await this.settings.patch({ outsideEditAuthor: kind === 'human' ? 'me' : name });
          this.doc.emit({ type: 'settings-changed' });
        }
        await this.tidyHeld();
        this.doc.emit({ type: 'changes-updated' });
        return this.toResponse(await this.computeHeld());
      }),
    );
  }
}
