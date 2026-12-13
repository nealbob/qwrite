/**
 * ReviewController: tracked changes (derived by the server from git),
 * comments, view mode and navigation. Owns its own small store; the editor
 * decorations live in ./plugin.ts and read from here.
 *
 * Changes are fetched from GET /api/changes whenever the saved document
 * version changes (every completed save or reload), on websocket
 * `changes-updated`, and after accept/reject. They are only applied to the
 * page while the editor shows exactly the saved file; otherwise the last
 * decorations are kept, mapped through the user's edits, until the next save
 * lands.
 */
import { TextSelection } from '@tiptap/pm/state';
import { OUTSIDE_EDIT_AUTHOR, isSelf, type AuthorInfo, type AuthorKind, type Change, type ChangeActionRequest, type ChangesResponse, type CommentThread, type DocPayload, type RejectReason, type ServerEvent } from '@qwrite/core/types';
import { api, ApiError } from '../api';
import { Store } from '../state/store';
import type { DocController } from '../editor/controller';
import { addCommentTr, commentAnchors, commentMarkupRanges, isAiHandle, isCommentOnlyChange } from './comments';
import { reviewKey, requestRecompute } from './plugin';
import { AuthorBook, matchesFilter, threadMatchesFilter, type AuthorFilter } from './authors';

export type ReviewView = 'markup' | 'none' | 'authorship';
export type { AuthorFilter };

/** An outside edit nobody claimed yet: "The file was changed outside qwrite. Who made this change?" */
export interface OutsidePrompt {
  /** Commits credited to "Outside edit" since the prompt appeared. */
  shas: string[];
}

export interface Composer {
  rect: { left: number; top: number; bottom: number };
  point: boolean;
}

export interface ReviewState {
  changes: Change[];
  /** The full response the decorations were planned from (validated against the payload). */
  response: ChangesResponse | null;
  /** Changes that cannot be shown in the page (front matter etc.), with a reason. */
  hidden: Record<string, string>;
  view: ReviewView;
  filter: AuthorFilter;
  activeChange: string | null;
  /** Change card shown over the page (hover or click). */
  hover: { id: string; rect: { left: number; top: number; bottom: number }; pinned: boolean } | null;
  /** Thread ids that received an AI reply from outside and were not opened since. */
  unread: Record<string, true>;
  composer: Composer | null;
  confirm: null | 'accept-all' | 'reject-all';
  /** Ids of the changes inside the editor's current (non-empty) selection, in document order. */
  selected: string[];
  busy: boolean;
  /** Bumped when pending (unsaved) threads change. */
  pendingTick: number;
  /** Bumped to restart the flash animation. */
  flash: { id: string; kind: 'change' | 'thread'; n: number } | null;
  /** The document's "Track changes" setting (null until loaded). */
  trackHuman: boolean | null;
  /** The document's authors with their colours (from the last changes response). */
  authors: AuthorInfo[];
  /** Pending "who made this outside edit?" question, if any. */
  outsidePrompt: OutsidePrompt | null;
  /** The document's outsideEditAuthor setting ('ask' until loaded). */
  outsideEditAuthor: string;
}

const initial: ReviewState = {
  changes: [],
  response: null,
  hidden: {},
  view: 'markup',
  filter: 'all',
  activeChange: null,
  hover: null,
  unread: {},
  composer: null,
  confirm: null,
  selected: [],
  busy: false,
  pendingTick: 0,
  flash: null,
  trackHuman: null,
  authors: [],
  outsidePrompt: null,
  outsideEditAuthor: 'ask',
};

const GENERIC = /^(edit|edits|external edit|edit front matter|edit text|baseline|autosave|save|reply to c\d+|resolve c\d+|comment: .*|add comment.*)$/i;

/** The rationale worth showing for a change, or '' for generic autosave messages. */
export function rationale(c: Change): string {
  const m = (c.message ?? '').trim();
  if (!m || GENERIC.test(m) || /^Reject: /.test(m)) return '';
  return m;
}

export function relTime(date?: string, now = Date.now()): string {
  if (!date) return '';
  const t = Date.parse(date);
  if (Number.isNaN(t)) return date;
  const s = Math.round((now - t) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} d ago`;
  return new Date(t).toLocaleDateString();
}

/** A comment's date and time, e.g. "10 Dec 2026, 14:32". */
export function dateTime(date?: string): string {
  if (!date) return '';
  const dayOnly = !date.includes('T');
  // A bare day would be read as UTC and could show as the day before.
  const d = new Date(dayOnly ? `${date}T00:00` : date);
  if (Number.isNaN(d.getTime())) return date;
  const day = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  return dayOnly ? day : `${day}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

/**
 * Content identity of a change: stable when other edits move it (ids are not), or regroup the
 * whitespace at its edges (a neighbouring edit can move a space into or out of it).
 */
export function signature(c: Change): string {
  return [c.kind, c.author, c.deleted.trim(), c.inserted.trim()].join('\u0001');
}

/** True if a changes response was computed against this saved document text. */
export function responseMatches(res: ChangesResponse, payload: Pick<DocPayload, 'version' | 'text'> | null | undefined): boolean {
  if (!payload) return false;
  if (res.version) return res.version === payload.version;
  // Older servers: check the offsets against the text (fails when comments sit inside a change).
  const text = payload.text;
  return res.changes.every((c) => text.slice(c.curStart, c.curEnd) === c.inserted) && (res.authorship.at(-1)?.end ?? 0) === text.length;
}

/** Show the human's own changes in filters and counts: tracking is on, or some are still pending from before. */
export function showMine(trackHuman: boolean | null, changes: Change[]): boolean {
  return trackHuman !== false || changes.some((x) => isSelf(x));
}

/** `book` (the document's authors) also recognises AI clients by name, e.g. `@cursor`. */
const aiHandle = (h: string | undefined, book?: AuthorBook) => (book ? book.isAi(h) : isAiHandle(h));
export function threadIsAi(t: CommentThread, book?: AuthorBook): boolean {
  return aiHandle(t.entries[0]?.author, book);
}
export function threadForAi(t: CommentThread, book?: AuthorBook): boolean {
  return aiHandle(t.entries[0]?.to, book);
}
/** Addressed to the AI and no AI reply yet. */
export function waitingForAi(t: CommentThread, book?: AuthorBook): boolean {
  return threadForAi(t, book) && !t.entries.slice(1).some((e) => aiHandle(e.author, book));
}

export class ReviewController {
  readonly store = new Store<ReviewState>(initial);
  private fetchSeq = 0;
  private fetchTimer: ReturnType<typeof setTimeout> | undefined;
  private fetchDue = 0;
  private lastVersion: string | null = null;
  private lastPayload: DocPayload | null = null;
  private lastSaveState = '';
  private lastThreads: Record<string, CommentThread> = {};
  private knownIds: Set<string> | null = null;
  /** An outside update is being loaded: announce its new changes once they arrive. */
  private outside: { source: string } | null = null;
  private retries = 0;
  /** A response computed for a text the editor had not received yet (it overtook the save's reply). */
  private early: ChangesResponse | null = null;
  /** The server's list includes comment-markup-only changes (not shown). */
  private hasCommentOnly = false;

  constructor(private doc: DocController) {
    queueMicrotask(() => this.wire());
  }

  private wire() {
    const s = this.doc.store;
    s.subscribe(() => this.onDocState());
    this.doc.onEvent((e) => this.onServerEvent(e));
    void this.loadSettings();
  }

  // ---------------------------------------------------------------- settings

  private warnedStale = false;

  async loadSettings(): Promise<void> {
    try {
      const s = await api.getSettings();
      this.store.set({ trackHuman: s.trackHuman, outsideEditAuthor: s.outsideEditAuthor ?? 'ask' });
    } catch (e) {
      // A 404 means the server predates this UI build (it serves the UI from disk, so a
      // rebuild without a restart leaves an old server behind a new window).
      if (e instanceof ApiError && e.status === 404 && !this.warnedStale) {
        this.warnedStale = true;
        this.doc.toast('QWrite was updated but the running server is the old one. Stop it (Ctrl+C) and start it again.');
      }
      /* no document open / offline: keep what we have */
    }
  }

  /** Turn "Track changes" on or off for this document. */
  async setTrackHuman(on: boolean): Promise<void> {
    const prev = this.store.get().trackHuman;
    this.store.set({ trackHuman: on });
    try {
      const s = await api.patchSettings({ trackHuman: on });
      this.store.set({ trackHuman: s.trackHuman });
    } catch (e) {
      this.store.set({ trackHuman: prev });
      this.doc.toast(e instanceof Error ? e.message : String(e));
    }
  }

  // ---------------------------------------------------------------- data flow

  private onDocState() {
    const st = this.doc.store.get();
    const p = st.payload;
    if (p && p.version !== this.lastVersion) {
      this.lastVersion = p.version;
      this.retries = 0;
      const early = this.early;
      if (early && responseMatches(early, p)) queueMicrotask(() => this.setChanges(early));
      else this.scheduleFetch(0);
    }
    if (p !== this.lastPayload || (st.saveState === 'saved' && this.lastSaveState !== 'saved')) {
      this.lastPayload = p;
      this.recompute();
    }
    this.lastSaveState = st.saveState;
    if (st.threads !== this.lastThreads) {
      this.noteThreads(this.lastThreads, st.threads);
      this.lastThreads = st.threads;
    }
  }

  private onServerEvent(e: ServerEvent) {
    if (e.type === 'changes-updated') this.scheduleFetch(120);
    else if (e.type === 'doc-switched') {
      // Nothing of the old document's review state applies to the new one.
      this.fetchSeq++;
      this.knownIds = null;
      this.early = null;
      this.outside = null;
      this.lastVersion = null;
      this.store.set({ changes: [], response: null, hidden: {}, activeChange: null, hover: null, unread: {}, authors: [], outsidePrompt: null });
      void this.loadSettings();
    } else if (e.type === 'settings-changed') void this.loadSettings();
    else if (e.type === 'outside-edit') {
      const cur = this.store.get().outsidePrompt;
      if (!cur?.shas.includes(e.sha)) this.store.set({ outsidePrompt: { shas: [...(cur?.shas ?? []), e.sha] } });
    }
    else if (e.type === 'doc-changed' && (e.source === 'external' || e.source === 'mcp')) {
      if (e.version !== this.doc.store.get().payload?.version) this.outside = { source: e.source };
    }
  }

  /** New AI replies on existing threads mark them unread. */
  private noteThreads(prev: Record<string, CommentThread>, next: Record<string, CommentThread>) {
    if (!Object.keys(prev).length) return;
    const unread = { ...this.store.get().unread };
    let changed = false;
    const active = this.doc.store.get().activeThread;
    for (const [id, t] of Object.entries(next)) {
      const old = prev[id];
      const added = old ? t.entries.slice(old.entries.length) : t.entries;
      if (id !== active && added.some((e) => isAiHandle(e.author))) {
        unread[id] = true;
        changed = true;
      }
    }
    for (const id of Object.keys(unread))
      if (!next[id]) {
        delete unread[id];
        changed = true;
      }
    if (changed) this.store.set({ unread });
  }

  scheduleFetch(ms = 0) {
    const due = Date.now() + ms;
    // Never let a slower debounced trigger (e.g. WS changes-updated) delay an already-imminent fetch.
    if (this.fetchTimer && this.fetchDue <= due) return;
    clearTimeout(this.fetchTimer);
    this.fetchDue = due;
    this.fetchTimer = setTimeout(() => {
      this.fetchTimer = undefined;
      this.fetchDue = 0;
      void this.fetch();
    }, ms);
  }

  async fetch(): Promise<void> {
    const seq = ++this.fetchSeq;
    let res: ChangesResponse;
    try {
      res = await api.getChanges();
    } catch {
      return;
    }
    if (seq !== this.fetchSeq) return;
    this.setChanges(res);
  }

  /**
   * True if the response describes the current saved file. The server names
   * the text it computed against (`version`). (`inserted` is comment-free, so
   * comparing it with the file text rejected every response once a comment sat
   * inside a pending change, and the list froze for good.)
   */
  private matches(res: ChangesResponse): boolean {
    return responseMatches(res, this.doc.store.get().payload);
  }

  private setChanges(res: ChangesResponse) {
    if (!this.matches(res)) {
      // The document moved on since the server computed these, or the response overtook the save that
      // produced its text: keep it for when that text arrives, and try again shortly.
      this.early = res;
      if (this.retries++ < 5) this.scheduleFetch(400);
      return;
    }
    this.early = null;
    this.retries = 0;
    // Adding/replying to comments changes the file too; those are comments, not edits.
    const cur = commentMarkupRanges(this.doc.store.get().payload!.text);
    const base = commentMarkupRanges(res.baseText);
    const changes = res.changes
      .filter((c) => !isCommentOnlyChange(c, cur, base))
      .sort((a, b) => a.curStart - b.curStart || a.baseStart - b.baseStart);
    this.hasCommentOnly = changes.length < res.changes.length;
    const st = this.store.get();
    const ids = new Set(changes.map((c) => c.id));
    this.store.set({
      changes,
      response: res,
      activeChange: st.activeChange && ids.has(st.activeChange) ? st.activeChange : null,
      hover: st.hover && ids.has(st.hover.id) ? st.hover : null,
      ...(res.authors && JSON.stringify(res.authors) !== JSON.stringify(st.authors) ? { authors: res.authors } : {}),
    });
    this.recompute();
    this.announce(changes);
  }

  private announce(changes: Change[]) {
    const known = this.knownIds;
    this.knownIds = new Set(changes.map(signature));
    const outside = this.outside;
    if (!outside || !known) return;
    this.outside = null;
    // Ids include positions, so compare by content: an edit earlier in the
    // file must not make every later change look new.
    // Unclaimed outside edits are announced by the "who made this?" prompt instead.
    const fresh = changes.filter((c) => !known.has(signature(c)) && !isSelf(c) && c.author !== OUTSIDE_EDIT_AUTHOR);
    if (!fresh.length) return;
    const who = fresh[0].author || 'The AI';
    this.doc.toast(`${who} made ${fresh.length} change${fresh.length > 1 ? 's' : ''}`, {
      label: 'Review',
      run: () => {
        this.setFilter('all');
        this.doc.store.set({ sideTab: 'changes' });
        this.focusChange(fresh[0].id);
      },
    });
  }

  /** Ask the decoration plugin to re-plan (it checks the editor is in sync). */
  private recomputeQueued = false;
  recompute() {
    if (this.recomputeQueued) return;
    this.recomputeQueued = true;
    queueMicrotask(() => {
      this.recomputeQueued = false;
      const view = this.doc.editor?.view;
      if (view && !view.isDestroyed) requestRecompute(view);
    });
  }

  /** Called by the plugin after planning. */
  setHidden(hidden: Map<string, string>) {
    const cur = this.store.get().hidden;
    const next = Object.fromEntries(hidden);
    if (JSON.stringify(cur) !== JSON.stringify(next)) this.store.set({ hidden: next });
  }

  setView(view: ReviewView) {
    this.store.set({ view, hover: null });
    this.recompute();
  }

  // ---------------------------------------------------------------- accept / reject

  private async guard(fn: () => Promise<void>): Promise<void> {
    this.store.set({ busy: true });
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.status === 404 && /unknown API route/.test(e.message)) {
        // The server predates this UI build (it serves the UI from disk): the endpoint is missing, not the change.
        this.doc.toast('QWrite was updated but the running server is the old one. Stop it (Ctrl+C) and start it again.');
      } else if (e instanceof ApiError && (e.status === 404 || e.status === 409)) {
        this.doc.toast('That change no longer exists: it was edited or resolved since. The list has been refreshed.');
        this.scheduleFetch(0);
      } else this.doc.toast(e instanceof Error ? e.message : String(e));
    } finally {
      this.store.set({ busy: false });
    }
  }

  accept(id: string) {
    return this.guard(async () => {
      const next = this.neighbour(id);
      const res = await api.acceptChange(id, this.hintFor(id));
      this.store.set({ hover: null, activeChange: next });
      this.knownIds = new Set(res.changes.map(signature));
      this.setChanges(res);
    });
  }

  reject(id: string, opts?: { reason?: RejectReason; note?: string }) {
    return this.guard(async () => {
      const next = this.neighbour(id);
      const hint = this.hintFor(id);
      const req: ChangeActionRequest = {
        ...hint,
        ...(opts?.reason ? { reason: opts.reason } : {}),
        ...(opts?.note?.trim() ? { note: opts.note.trim() } : {}),
      };
      const res = await this.doc.applyRemote(() => api.rejectChange(id, req));
      this.store.set({ hover: null, activeChange: next });
      this.knownIds = new Set(res.changes.changes.map(signature));
      this.setChanges(res.changes);
    });
  }

  /** The pending changes inside the editor's selection. */
  selectedChanges(): Change[] {
    const { selected, changes } = this.store.get();
    const ids = new Set(selected);
    return changes.filter((c) => ids.has(c.id));
  }

  /** Called by the review plugin on every editor update. */
  setSelected(ids: string[]) {
    const cur = this.store.get().selected;
    if (cur.length === ids.length && cur.every((x, i) => x === ids[i])) return;
    this.store.set({ selected: ids });
  }

  /** Accept every change inside the selection (one request; a single one goes through accept). */
  acceptSelected() {
    const list = this.selectedChanges();
    if (!list.length) return Promise.resolve();
    if (list.length === 1) return this.accept(list[0].id);
    return this.guard(async () => {
      const res = await api.acceptSelected({ changes: list, baseline: this.store.get().response?.baseline });
      this.store.set({ hover: null, activeChange: null });
      this.knownIds = new Set(res.changes.map(signature));
      this.setChanges(res);
    });
  }

  /** Reject every change inside the selection. */
  rejectSelected() {
    const list = this.selectedChanges();
    if (!list.length) return Promise.resolve();
    if (list.length === 1) return this.reject(list[0].id);
    return this.guard(async () => {
      const baseline = this.store.get().response?.baseline;
      const res = await this.doc.applyRemote(() => api.rejectSelected({ changes: list, baseline }));
      this.store.set({ hover: null, activeChange: null });
      this.knownIds = new Set(res.changes.changes.map(signature));
      this.setChanges(res.changes);
    });
  }

  acceptAll() {
    return this.guard(async () => {
      const res = await api.acceptAll();
      this.store.set({ hover: null, activeChange: null, confirm: null });
      this.setChanges(res);
    });
  }

  /**
   * Reject every listed change. When the server's list also holds comment
   * markup (which reject-all would strip), reject the listed ones one by one,
   * re-finding each by content since ids move as the text changes.
   */
  rejectAll() {
    return this.guard(async () => {
      if (!this.hasCommentOnly) {
        const res = await this.doc.applyRemote(() => api.rejectAll());
        this.store.set({ hover: null, activeChange: null, confirm: null });
        this.setChanges(res.changes);
        return;
      }
      const sig = signature;
      const todo = this.store.get().changes.map(sig);
      let list = this.store.get().changes;
      for (const s of todo) {
        const target = list.find((c) => sig(c) === s);
        if (!target) continue;
        const res = await this.doc.applyRemote(() => api.rejectChange(target.id, { change: target, baseline: this.store.get().response?.baseline }));
        list = res.changes.changes;
      }
      this.store.set({ hover: null, activeChange: null, confirm: null });
      await this.fetch();
    });
  }

  /**
   * The change as the user saw it, sent with accept/reject: ids move whenever
   * the text is edited (e.g. autosaves while the user keeps typing), and the
   * server uses this to find the same change.
   */
  private hintFor(id: string): ChangeActionRequest {
    const st = this.store.get();
    const change = st.changes.find((c) => c.id === id);
    return change ? { change, baseline: st.response?.baseline } : {};
  }

  /** The change after `id` (or before, if last), to keep the reviewer's place. */
  private neighbour(id: string): string | null {
    const list = this.visibleChanges();
    const i = list.findIndex((c) => c.id === id);
    if (i < 0) return null;
    return (list[i + 1] ?? list[i - 1])?.id ?? null;
  }

  // ---------------------------------------------------------------- navigation

  visibleChanges(): Change[] {
    const { changes } = this.store.get();
    const f = this.effectiveFilter();
    return f === 'all' ? changes : changes.filter((c) => matchesFilter(c, f));
  }

  /** The author filter as applied ("Mine" falls back to All while it is hidden: untracked with nothing pending and no comments of yours). */
  effectiveFilter(): AuthorFilter {
    const { changes, filter, trackHuman } = this.store.get();
    if (filter !== 'human' || showMine(trackHuman, changes)) return filter;
    const threads = Object.values({ ...this.doc.pendingThreads, ...this.doc.store.get().threads });
    return threads.some((t) => threadMatchesFilter(t.entries, 'human', this.book())) ? filter : 'all';
  }

  /** Does a comment thread pass the author filter (shared by the Changes and Comments tabs and the page)? */
  threadVisible(t: CommentThread): boolean {
    return threadMatchesFilter(t.entries, this.effectiveFilter(), this.book());
  }

  /** Filter changes and comments by author, in the side panel and in the page. */
  setFilter(filter: AuthorFilter) {
    this.store.set({ filter });
    this.recompute();
  }

  // ---------------------------------------------------------------- authors

  private bookCache: { list: AuthorInfo[]; user: string; aliases: string[]; book: AuthorBook } | null = null;

  /** The document's authors (colours, comment handles). */
  book(): AuthorBook {
    const list = this.store.get().authors;
    const payload = this.doc.store.get().payload;
    const user = payload?.user ?? '';
    const aliases = payload?.userAliases ?? [];
    if (!this.bookCache || this.bookCache.list !== list || this.bookCache.user !== user || this.bookCache.aliases.join('|') !== aliases.join('|'))
      this.bookCache = { list, user, aliases, book: new AuthorBook(list, user, aliases) };
    return this.bookCache.book;
  }

  /** CSS classes for an author's colour. */
  authorClass(name: string, kind: AuthorKind): string {
    return this.book().cls(name, kind);
  }

  /** "Change author…" on a change card: credit the commits of this change to someone else (stored as an override; git history is untouched). */
  attributeChange(id: string, author: string, kind: AuthorKind) {
    return this.guard(async () => {
      const res = await api.attributeChange(id, { author, authorKind: kind, ...this.hintFor(id) });
      this.store.set({ hover: null });
      this.knownIds = new Set(res.changes.map(signature));
      this.setChanges(res);
    });
  }

  /** Answer the outside-edit prompt. `always` makes it the document's outsideEditAuthor. */
  answerOutside(author: string, kind: AuthorKind, always: boolean) {
    const p = this.store.get().outsidePrompt;
    if (!p) return Promise.resolve();
    this.store.set({ outsidePrompt: null });
    return this.guard(async () => {
      const res = await api.attribute({ shas: p.shas, author, authorKind: kind, always });
      this.knownIds = new Set(res.changes.map(signature));
      this.setChanges(res);
      if (always) void this.loadSettings();
    });
  }

  /** Leave the outside edit credited to "Outside edit" (it can still be re-attributed from its card). */
  dismissOutside() {
    this.store.set({ outsidePrompt: null });
  }

  /** Current PM position of a change's first decoration, if placed. */
  anchorOf(id: string): number | undefined {
    const view = this.doc.editor?.view;
    return view ? reviewKey.getState(view.state)?.anchors.get(id) : undefined;
  }

  /** Select a change: card + page scroll + flash. */
  focusChange(id: string, opts: { scroll?: boolean } = {}) {
    this.store.set({ activeChange: id, flash: { id, kind: 'change', n: Date.now() } });
    if (opts.scroll === false) return;
    const pos = this.anchorOf(id);
    const view = this.doc.editor?.view;
    if (pos == null || !view) return;
    requestAnimationFrame(() => {
      const el = view.dom.querySelector(`[data-change="${CSS.escape(id)}"]`) as HTMLElement | null;
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else this.doc.scrollToPos(pos);
    });
  }

  /** Next/previous change relative to the active one (or the cursor). */
  step(dir: 1 | -1) {
    const list = this.visibleChanges();
    if (!list.length) return;
    const { activeChange } = this.store.get();
    let i = list.findIndex((c) => c.id === activeChange);
    if (i < 0) {
      const cursor = this.doc.editor?.state.selection.from ?? 0;
      const withPos = list.map((c, k) => ({ k, p: this.anchorOf(c.id) ?? -1 }));
      const after = withPos.find((x) => x.p >= cursor);
      i = dir > 0 ? (after ? after.k - 1 : list.length - 1) : after ? after.k : list.length;
    }
    const next = list[(i + dir + list.length) % list.length];
    this.doc.store.set({ sideTab: 'changes' });
    this.focusChange(next.id);
  }

  // ---------------------------------------------------------------- comments

  /** All threads: saved ones plus unsaved ones created in the editor, in document order. */
  orderedThreads(): Array<{ thread: CommentThread; pending: boolean; pos: number | null }> {
    const st = this.doc.store.get();
    const all: Record<string, CommentThread> = { ...this.doc.pendingThreads, ...st.threads };
    const doc = this.doc.editor?.state.doc;
    const anchors = doc && st.mode === 'visual' ? commentAnchors(doc) : new Map();
    const rows = Object.values(all).map((t) => ({ thread: t, pending: !st.threads[t.id], pos: anchors.get(t.id)?.from ?? null }));
    rows.sort((a, b) => {
      if (a.pos != null && b.pos != null) return a.pos - b.pos;
      if (a.pos == null && b.pos == null) return a.thread.start - b.thread.start;
      return a.pos == null ? 1 : -1;
    });
    return rows;
  }

  activateThread(id: string | null, scroll = true) {
    this.doc.store.set({ activeThread: id });
    if (!id) return;
    // A comment hidden by the author filter is opened anyway: show everything again.
    const t = this.doc.pendingThreads[id] ?? this.doc.store.get().threads[id];
    if (t && !this.threadVisible(t)) this.setFilter('all');
    if (this.store.get().unread[id]) {
      const unread = { ...this.store.get().unread };
      delete unread[id];
      this.store.set({ unread });
    }
    this.store.set({ flash: { id, kind: 'thread', n: Date.now() } });
    if (!scroll) return;
    const view = this.doc.editor?.view;
    const r = view ? commentAnchors(view.state.doc).get(id) : undefined;
    if (!view || !r) return;
    requestAnimationFrame(() => {
      const el = view.dom.querySelector(`[data-cid="${CSS.escape(id)}"]`) as HTMLElement | null;
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else this.doc.scrollToPos(r.from);
    });
  }

  /** Open the comment composer for the current selection. */
  openComposer() {
    const editor = this.doc.editor;
    if (!editor || this.doc.store.get().mode !== 'visual') {
      this.doc.toast('Switch to the visual editor to add a comment.');
      return;
    }
    // Dry run with a placeholder body, so a comment that cannot go here is refused before it is typed.
    const check = addCommentTr(editor.state, { body: 'x', user: '', toAi: false, existing: [] });
    if (!check.ok) {
      this.doc.toast(check.error);
      return;
    }
    const { from, to, empty } = editor.state.selection;
    const c = editor.view.coordsAtPos(empty ? from : to);
    this.store.set({ composer: { rect: { left: c.left, top: c.top, bottom: c.bottom }, point: empty } });
  }

  closeComposer() {
    this.store.set({ composer: null });
    this.doc.editor?.commands.focus();
  }

  /** Anchor a new comment at the selection; it is written on the next save. */
  async addComment(body: string, toAi: boolean): Promise<boolean> {
    const editor = this.doc.editor;
    const payload = this.doc.store.get().payload;
    if (!editor || !payload) return false;
    const r = addCommentTr(editor.state, {
      body,
      toAi,
      user: payload.user,
      existing: [...Object.keys(payload.threads), ...Object.keys(this.doc.pendingThreads)],
    });
    if (!r.ok) {
      this.doc.toast(r.error);
      return false;
    }
    this.doc.pendingThreads[r.thread.id] = r.thread;
    const end = r.tr.mapping.map(editor.state.selection.to);
    r.tr.setSelection(TextSelection.create(r.tr.doc, Math.min(end, r.tr.doc.content.size)));
    editor.view.dispatch(r.tr);
    this.store.set({ composer: null, pendingTick: this.store.get().pendingTick + 1 });
    this.doc.store.set({ activeThread: r.thread.id, sideTab: 'comments' });
    if (r.clipped) this.doc.toast('The selection spans several paragraphs: the comment is anchored to the part in the first one.');
    editor.commands.focus();
    await this.doc.flush().catch(() => {});
    return true;
  }

  reply(id: string, body: string) {
    return this.guard(async () => {
      await this.doc.applyRemote(() => api.replyComment(id, body));
    });
  }

  resolve(id: string) {
    return this.guard(async () => {
      await this.doc.applyRemote(() => api.resolveComment(id));
      if (this.doc.store.get().activeThread === id) this.doc.store.set({ activeThread: null });
    });
  }
}
