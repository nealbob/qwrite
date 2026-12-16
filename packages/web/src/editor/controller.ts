/**
 * DocController: owns the document session. Loads the payload, keeps the
 * block bookkeeping, autosaves, reconciles with server responses and
 * websocket events, drives source mode, citations and selection reporting.
 * UI components talk to it through `useController()`.
 */
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { EditorState, NodeSelection, TextSelection, type Selection } from '@tiptap/pm/state';
import { isColumn } from './columns';
import { findWrapping, Mapping } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import type { CommentThread, DocPayload, PandocBlock, SaveResponse, ServerEvent, ZoteroHit, ZoteroStatus } from '@qwrite/core/types';
import { api, ApiError } from '../api';
import { connectEvents } from '../api';
import { inserts, wrapBlocks, type SourceCommand } from '../source/commands';
import { initialState } from '../state/app';
import { buildBookkeeping, fromPM, isAllKeep, toPM, type Bookkeeping } from '../pandoc/doc';
import { syncWithServer } from '../pandoc/sync';
import { createAppStore, type AppStore, type PopoverTarget } from '../state/app';
import { computeDerived, isUnnumberedSec, isXrefCite } from './derived';
import { buildCitations, citeMarkdown, citeNodeData, keyRef, nextStyle, parseCite, type CiteModel } from './citeModel';
import { findTocHere, insertRefsTr, insertTocTr } from './refs';
import { allSuggestions, type SuggestMatch } from './suggest';
import { EMPTY_ATTR, bumpAsset, fileUrl } from './schema';
import { ReviewController } from '../review/review';
import { buildSaveRequest } from '../review/comments';
import { tableStore } from '../table/store';

const AUTOSAVE_MS = 1500;
/** Idle time before an autosave while the user's own edits are tracked: the redline then waits only for the server. */
const AUTOSAVE_TRACKED_MS = 700;

export interface SourceView {
  getCursor(): number;
  setText(text: string, keepCursor: boolean): void;
  /** Apply a source-mode command (see ../source/commands.ts) to the CodeMirror view. */
  run(cmd: SourceCommand): boolean;
  undo(): void;
  redo(): void;
  selectionText(): string;
  /** Put the cursor at offset `pos` and scroll it to the top. */
  goTo(pos: number): void;
  /** The underlined misspelling at a screen point, if any. */
  misspeltAt(x: number, y: number): { from: number; to: number; word: string } | null;
  /** Replace [from, to) with `text` (a spelling correction). */
  replace(from: number, to: number, text: string): void;
}

export class DocController {
  readonly store: AppStore = createAppStore();
  editor: Editor | null = null;
  bk: Bookkeeping = { blocks: [], snapshots: new Map() };
  /** Tracked changes, comments and the other review features. */
  readonly review: ReviewController = new ReviewController(this);
  /**
   * Comment threads created in the editor but not yet saved. Sent with every
   * visual save until the server's document contains them.
   */
  pendingThreads: Record<string, CommentThread> = {};

  /** Unsaved visual edits exist. */
  private dirty = false;
  /** Incremented on every user edit to the visual doc. */
  private editSeq = 0;
  /** Mapping of user edits while a server request is in flight. */
  private tracking: Mapping | null = null;
  /** Server round trips are serialised through this chain. */
  private chain: Promise<unknown> = Promise.resolve();
  /** Bumped on every document switch so stale in-flight round trips never patch a newly opened document. */
  private switchEpoch = 0;
  private autoResaves = 0;

  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private derivedTimer: ReturnType<typeof setTimeout> | undefined;
  private selTimer: ReturnType<typeof setTimeout> | undefined;
  private citeTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSelection = '';
  private citeKey = '';
  private disposeWs: (() => void) | null = null;
  private eventListeners = new Set<(e: ServerEvent) => void>();

  // Source mode
  sourceText = '';
  sourceView: SourceView | null = null;
  /** Cursor offset to place when source mode opens. */
  sourceCursor = 0;
  private sourceDirty = false;
  private sourceSeq = 0;

  // -------------------------------------------------------------------------
  // Lifecycle

  async init(): Promise<void> {
    this.disposeWs = connectEvents(
      (e) => void this.onServerEvent(e),
      (open) => {
        this.store.set({ connected: open });
        // Events sent while the socket was down are lost: catch up on (re)connect.
        if (open && this.everConnected) void this.resync();
        if (open) this.everConnected = true;
      },
    );
    this.wakeHandler = () => {
      if (document.visibilityState !== 'hidden') void this.resync();
    };
    document.addEventListener('visibilitychange', this.wakeHandler);
    window.addEventListener('focus', this.wakeHandler);
    try {
      const payload = await api.getDoc();
      this.store.set({ payload, threads: payload.threads, loadError: null });
      this.sourceText = payload.text;
      if (this.editor) this.loadIntoEditor(payload);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) this.store.set({ noDocument: true, loadError: null });
      else this.store.set({ loadError: errMsg(e) });
    }
    void this.loadBib();
    void this.loadZotero();
  }

  /**
   * The server switched documents (File > Open / New / Save a copy / Close):
   * drop everything belonging to the old one and load the new one.
   */
  private async onDocSwitched(path: string | null): Promise<void> {
    const epoch = ++this.switchEpoch;
    clearTimeout(this.saveTimer);
    this.dirty = false;
    this.sourceDirty = false;
    this.pendingThreads = {};
    this.tracking = null;
    this.autoResaves = 0;
    this.citeKey = '';
    this.lastSelection = '';
    this.chain = Promise.resolve();
    const { sideTab, leftTab } = this.store.get();
    this.store.set({
      ...initialState,
      sideTab,
      leftTab,
      connected: this.store.get().connected,
      noDocument: path === null,
    });
    if (path === null) {
      this.sourceText = '';
      if (this.editor) this.loadIntoEditor({ path: '', name: '', version: '', text: '', blocks: [], threads: {}, meta: {}, bibliography: [], user: '' });
      this.store.set({ payload: null });
      return;
    }
    try {
      const payload = await api.getDoc();
      if (epoch !== this.switchEpoch) return;
      this.sourceText = payload.text;
      this.sourceCursor = 0;
      this.store.set({ payload, threads: payload.threads });
      if (this.editor) this.loadIntoEditor(payload);
      this.editor?.commands.setTextSelection(1);
    } catch (e) {
      if (epoch !== this.switchEpoch) return;
      this.store.set({ loadError: errMsg(e) });
      return;
    }
    await this.loadBib();
    if (epoch !== this.switchEpoch) return;
    this.refreshCitations(true);
    // Let the review UI reload tracked changes and comments for the new document.
    this.eventListeners.forEach((l) => l({ type: 'changes-updated' }));
  }

  private everConnected = false;
  private wakeHandler: (() => void) | null = null;

  /** Safety net for missed events: if the server's document is newer than ours, load it (unsaved edits are saved/merged, never dropped). */
  async resync(): Promise<void> {
    if (!this.store.get().payload) return;
    await this.chain;
    try {
      const doc = await api.getDoc();
      const cur = this.store.get().payload;
      if (!cur || doc.version === cur.version) return;
      await this.reloadFromServer();
    } catch {
      /* offline or no document: the next event or wake-up retries */
    }
  }

  dispose(): void {
    if (this.wakeHandler) {
      document.removeEventListener('visibilitychange', this.wakeHandler);
      window.removeEventListener('focus', this.wakeHandler);
    }
    this.disposeWs?.();
    clearTimeout(this.saveTimer);
    clearTimeout(this.derivedTimer);
    clearTimeout(this.selTimer);
    clearTimeout(this.citeTimer);
    clearTimeout(this.libTimer);
  }

  /** Subscribe to raw server events (seam for the review UI). */
  onEvent(fn: (e: ServerEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  attachEditor(editor: Editor): void {
    this.editor = editor;
    editor.on('transaction', ({ transaction }) => {
      if (transaction.docChanged) {
        this.tracking?.appendMapping(transaction.mapping);
        if (!transaction.getMeta('qwSync')) {
          this.editSeq++;
          this.markDirty();
        }
        this.scheduleDerived();
      }
      if (transaction.docChanged || transaction.selectionSet) this.scheduleSelection();
    });
    const p = this.store.get().payload;
    if (p) this.loadIntoEditor(p);
  }

  /** Selection at the start of the first top-level node that came from block `id`. */
  private selectionForBlock(doc: PMNode, id: string): Selection | undefined {
    let pos = -1;
    doc.forEach((n, off) => {
      if (pos < 0 && n.attrs.origin === id) pos = off;
    });
    if (pos < 0) return undefined;
    const node = doc.nodeAt(pos)!;
    return node.isTextblock ? TextSelection.create(doc, pos + 1) : node.isAtom ? NodeSelection.create(doc, pos) : TextSelection.near(doc.resolve(pos + 1));
  }

  /** The payload version the editor's document was last loaded from or reconciled with. */
  private editorVersion: string | null = null;

  /** Replace the editor content with a payload, resetting undo history. */
  loadIntoEditor(payload: DocPayload, focusBlock?: string): void {
    const editor = this.editor;
    if (!editor) return;
    const doc = toPM(payload.blocks, editor.schema);
    const selection = focusBlock ? this.selectionForBlock(doc, focusBlock) : undefined;
    const state = EditorState.create({ doc, plugins: editor.state.plugins, selection });
    editor.view.updateState(state);
    this.bk = buildBookkeeping(editor.state.doc, payload.blocks);
    this.editorVersion = payload.version;
    this.dirty = false;
    this.store.set({ payload, threads: payload.threads });
    // The new EditorState starts without review decorations, and the payload may be the very object
    // the review store already has (Source -> Visual), so nothing else would ask for them again.
    this.review.recompute();
    this.scheduleDerived(0);
    if (focusBlock) requestAnimationFrame(() => this.scrollToPos(editor.state.selection.from));
  }

  // -------------------------------------------------------------------------
  // Saving (visual mode)

  private markDirty() {
    this.dirty = true;
    this.autoResaves = 0;
    if (this.store.get().saveState !== 'saving') this.store.set({ saveState: 'unsaved' });
    this.scheduleSave();
  }

  private scheduleSave(ms = this.review.store.get().trackHuman === true ? AUTOSAVE_TRACKED_MS : AUTOSAVE_MS) {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flush().catch(() => {}), ms);
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => {});
    return p;
  }

  /** Other things to save with the document (the Styles panel). */
  readonly flushHooks = new Set<() => Promise<void>>();
  /** Per-save typed vs. pasted counters (Phase 5 process transparency; never logs text). */
  private pendingInput = { charsTyped: 0, charsPasted: 0, pasteCount: 0 };

  recordTyped(chars: number): void {
    if (chars > 0) this.pendingInput.charsTyped += chars;
  }

  recordPasted(chars: number): void {
    if (chars > 0) {
      this.pendingInput.charsPasted += chars;
      this.pendingInput.pasteCount += 1;
    }
  }

  private takeTelemetry(): { charsTyped: number; charsPasted: number; pasteCount: number } | undefined {
    const t = this.pendingInput;
    if (!t.charsTyped && !t.charsPasted && !t.pasteCount) return undefined;
    this.pendingInput = { charsTyped: 0, charsPasted: 0, pasteCount: 0 };
    return t;
  }

  /** Save everything pending now (Ctrl+S, before mode switches, etc.). */
  async flush(): Promise<void> {
    clearTimeout(this.saveTimer);
    // The Styles panel's pending changes belong to this document too.
    await Promise.all([...this.flushHooks].map((f) => f()));
    if (this.store.get().mode === 'source') return this.flushSource();
    for (let i = 0; i < 5 && this.dirty; i++) await this.exclusive(() => this.saveBlocks());
  }

  private async saveBlocks(): Promise<void> {
    const editor = this.editor;
    const payload = this.store.get().payload;
    if (!editor || !payload || !this.dirty) return;
    if (this.holdSave()) {
      // A table border is being dragged, or a new equation is still being typed: wait.
      this.scheduleSave(600);
      return;
    }
    const req = buildSaveRequest(editor.state.doc, this.bk, payload.version, this.pendingThreads);
    if (!req) {
      this.dirty = false;
      this.store.set({ saveState: 'saved', saveError: null });
      return;
    }
    this.store.set({ saveState: 'saving' });
    const seq = this.editSeq;
    const epoch = this.switchEpoch;
    const telemetry = this.takeTelemetry();
    let res: SaveResponse;
    try {
      res = await this.roundTrip(() => api.saveBlocks(telemetry ? { ...req, telemetry } : req));
      if (epoch !== this.switchEpoch) return;
      for (const id of Object.keys(this.pendingThreads)) if (res.doc.threads[id]) delete this.pendingThreads[id];
    } catch (e) {
      if (epoch !== this.switchEpoch) return;
      this.store.set({ saveState: 'error', saveError: errMsg(e) });
      this.scheduleSave(5000);
      throw e;
    }
    this.dirty = this.editSeq !== seq;
    if (!this.dirty && editor && !isAllKeep(fromPM(editor.state.doc, this.bk), this.bk) && this.autoResaves++ < 2) {
      // The server's version differs where the user had touched: save again.
      this.dirty = true;
    }
    if (res.merged) this.toast(res.conflicts ? `Merged with an outside edit (${res.conflicts} conflict${res.conflicts > 1 ? 's' : ''}; your version kept)` : 'Merged with an outside edit');
    this.store.set({ saveState: this.dirty ? 'unsaved' : 'saved', saveError: null });
    if (this.dirty) this.scheduleSave();
  }

  /**
   * Saving waits while a table border is dragged (the document is about to change once, on
   * mouse-up) and while a freshly inserted equation is empty (it would be written as an empty
   * `$$$$`, and the reload would turn it into text under the open editor).
   */
  private holdSave(): boolean {
    if (tableStore.get().resizing) return true;
    const p = this.store.get().popover;
    return !!p && this.isEmptyNew(p);
  }

  /** The popover is editing a freshly inserted equation or footnote that is still empty. */
  private isEmptyNew(p: PopoverTarget): boolean {
    if (p.kind !== 'math' && p.kind !== 'equation' && p.kind !== 'footnote') return false;
    const n = this.editor?.state.doc.nodeAt(p.pos);
    if (!n) return false;
    if (p.kind === 'footnote') return n.type.name === 'footnote' && !(n.attrs.blocks as unknown[])?.length;
    return (n.type.name === 'equation' || n.type.name === 'mathInline') && !n.attrs.tex;
  }

  /**
   * Run a request that returns a new document and reconcile the editor with
   * it, accounting for edits the user made while it was in flight.
   */
  private async roundTrip<R extends SaveResponse | DocPayload>(req: () => Promise<R>): Promise<R> {
    const editor = this.editor;
    const sentDoc = editor?.state.doc;
    const epoch = this.switchEpoch;
    this.tracking = new Mapping();
    let res: R;
    let mapping: Mapping;
    try {
      res = await req();
    } finally {
      mapping = this.tracking ?? new Mapping();
      if (epoch === this.switchEpoch) this.tracking = null;
    }
    if (epoch !== this.switchEpoch) return res;
    const doc = 'doc' in res ? (res as SaveResponse).doc : (res as DocPayload);
    if (editor && sentDoc) this.applyPayload(doc, sentDoc, mapping);
    else this.store.set({ payload: doc, threads: doc.threads });
    this.sourceText = doc.text;
    return res;
  }

  private applyPayload(payload: DocPayload, sentDoc = this.editor!.state.doc, mapping = new Mapping()): void {
    const editor = this.editor!;
    const tr = editor.state.tr;
    const r = syncWithServer(tr, sentDoc, mapping, payload.blocks, editor.schema);
    if (tr.docChanged) {
      tr.setMeta('qwSync', true).setMeta('addToHistory', false).setMeta('preventUpdate', true);
      editor.view.dispatch(tr);
    }
    this.bk = r.bk;
    this.editorVersion = payload.version;
    this.store.set({ payload, threads: payload.threads });
    this.scheduleDerived(0);
  }

  /** True if the editor shows exactly the saved file (no unsaved visual edits). */
  inSync(): boolean {
    const editor = this.editor;
    if (!editor || this.store.get().mode !== 'visual') return false;
    return isAllKeep(fromPM(editor.state.doc, this.bk), this.bk);
  }

  /**
   * Save pending edits, then run a request that returns a new document
   * (reject, reply, resolve...) and load it like an outside update: the
   * editor is patched in place, so the cursor and scroll position survive.
   */
  async applyRemote<R extends { doc: DocPayload }>(req: () => Promise<R>): Promise<R> {
    await this.flush();
    return this.exclusive(async () => {
      if (this.store.get().mode === 'source') {
        const res = await req();
        this.store.set({ payload: res.doc, threads: res.doc.threads });
        this.sourceText = res.doc.text;
        this.sourceView?.setText(res.doc.text, true);
        return res;
      }
      await this.saveIfDirty();
      return (await this.roundTrip(req as unknown as () => Promise<SaveResponse>)) as unknown as R;
    });
  }

  // -------------------------------------------------------------------------
  // Server events

  private async onServerEvent(e: ServerEvent): Promise<void> {
    this.eventListeners.forEach((l) => l(e));
    if (e.type === 'doc-switched') {
      await this.onDocSwitched(e.path);
    } else if (e.type === 'asset-changed') {
      // Point every rendered <img> of that file at a new URL; the document itself is untouched.
      const base = bumpAsset(e.path, e.mtime);
      const url = fileUrl(e.path);
      document.querySelectorAll('img').forEach((img) => {
        const at = img.getAttribute('src') ?? '';
        if (at === base || at.startsWith(`${base}?`) || at.startsWith(`${base}&`)) img.setAttribute('src', url);
      });
    } else if (e.type === 'bib-changed') {
      await this.loadBib();
      this.refreshCitations(true);
    } else if (e.type === 'doc-changed') {
      await this.chain;
      if (e.version === this.store.get().payload?.version) return; // our own save
      await this.reloadFromServer();
      if (e.source !== 'editor') this.toast('Document updated by an outside edit');
    }
  }

  /** Pick up the document on disk: save pending edits (the server merges) or reload. */
  private async reloadFromServer(): Promise<void> {
    if (this.store.get().mode === 'source') {
      if (this.sourceDirty) return this.flushSource();
      await this.exclusive(async () => {
        const doc = await api.getDoc();
        this.store.set({ payload: doc, threads: doc.threads });
        if (doc.text !== this.sourceText) {
          this.sourceText = doc.text;
          this.sourceView?.setText(doc.text, true);
        }
      });
      return;
    }
    if (this.dirty) return this.flush();
    await this.exclusive(async () => {
      // The user may have typed while this waited for the chain: save that instead of reloading over it.
      if (await this.saveIfDirty()) return;
      await this.roundTrip(() => api.getDoc());
    });
  }

  /**
   * Inside `exclusive`: save unsaved visual edits first. A round trip that is not a save (reload,
   * reject, reply, front matter) must never start with unsaved edits in the editor: `syncWithServer`
   * treats everything in the sent document as known to the server, so an edit made before the
   * request (but after the last save) would be replaced by the server's older text and lost.
   * Returns true if it saved.
   */
  private async saveIfDirty(): Promise<boolean> {
    if (!this.dirty || this.store.get().mode !== 'visual') return false;
    clearTimeout(this.saveTimer);
    for (let i = 0; i < 5 && this.dirty; i++) await this.saveBlocks();
    return true;
  }

  // -------------------------------------------------------------------------
  // Source mode

  onSourceChange(text: string): void {
    this.sourceText = text;
    this.sourceSeq++;
    this.sourceDirty = true;
    if (this.store.get().saveState !== 'saving') this.store.set({ saveState: 'unsaved' });
    this.scheduleSave();
  }

  private async flushSource(): Promise<void> {
    clearTimeout(this.saveTimer);
    await this.exclusive(async () => {
      const payload = this.store.get().payload;
      if (!this.sourceDirty || !payload) return;
      const text = this.sourceText;
      const seq = this.sourceSeq;
      const epoch = this.switchEpoch;
      this.store.set({ saveState: 'saving' });
      try {
        const res = await api.saveText({ baseVersion: payload.version, text });
        if (epoch !== this.switchEpoch) return;
        this.sourceDirty = this.sourceSeq !== seq;
        this.store.set({ payload: res.doc, threads: res.doc.threads, saveError: null, saveState: this.sourceDirty ? 'unsaved' : 'saved' });
        if (!this.sourceDirty && res.doc.text !== text) {
          this.sourceText = res.doc.text;
          this.sourceView?.setText(res.doc.text, true);
        }
        if (res.merged) this.toast('Merged with an outside edit');
        if (this.sourceDirty) this.scheduleSave();
      } catch (e) {
        if (epoch !== this.switchEpoch) return;
        this.store.set({ saveState: 'error', saveError: errMsg(e) });
        this.scheduleSave(5000);
        throw e;
      }
    });
  }

  async setMode(mode: 'visual' | 'source', sourceOffset?: number): Promise<void> {
    const cur = this.store.get().mode;
    if (mode === cur) {
      if (mode === 'source' && sourceOffset !== undefined) this.sourceView?.goTo(sourceOffset);
      return;
    }
    this.openPopover(null);
    if (mode === 'source') {
      await this.flush();
      const payload = this.store.get().payload;
      if (!payload) return;
      this.sourceText = payload.text;
      this.sourceDirty = false;
      this.sourceCursor = sourceOffset ?? this.blockOffsetAtSelection();
      this.store.set({ mode, popover: null });
    } else {
      await this.flushSource();
      const payload = this.store.get().payload;
      const cursor = this.sourceView?.getCursor() ?? 0;
      this.store.set({ mode });
      if (payload) {
        const block = payload.blocks.find((b) => cursor >= b.start && cursor < b.end) ?? payload.blocks[payload.blocks.length - 1];
        const editor = this.editor;
        if (editor && this.editorVersion === payload.version && !this.dirty) {
          // The source was not changed (or came back to the same text): the editor still shows exactly
          // this document, so keep it (no re-conversion, DOM rebuild, repagination) and move the cursor.
          const sel = block ? this.selectionForBlock(editor.state.doc, block.id) : undefined;
          if (sel) editor.view.dispatch(editor.state.tr.setSelection(sel).setMeta('addToHistory', false).setMeta('preventUpdate', true));
          this.review.recompute(); // plans are skipped while the editor is hidden
          requestAnimationFrame(() => this.scrollToPos(editor.state.selection.from));
        } else this.loadIntoEditor(payload, block?.id);
        this.editor?.commands.focus();
      }
    }
  }

  /** Source offset of the block containing the visual selection. */
  private blockOffsetAtSelection(): number {
    const editor = this.editor;
    const payload = this.store.get().payload;
    if (!editor || !payload) return 0;
    const id = this.blockIdAt(editor.state.selection.from);
    let block = payload.blocks.find((b) => b.id === id);
    if (!block) {
      // nearest preceding node with an origin
      const $pos = editor.state.doc.resolve(editor.state.selection.from);
      const idx = $pos.index(0);
      for (let i = Math.min(idx, editor.state.doc.childCount - 1); i >= 0 && !block; i--) {
        const o = editor.state.doc.child(i).attrs.origin;
        block = payload.blocks.find((b) => b.id === o);
      }
    }
    return block?.start ?? 0;
  }

  blockIdAt(pos: number): string | undefined {
    const doc = this.editor?.state.doc;
    if (!doc) return undefined;
    const idx = doc.resolve(Math.min(pos, doc.content.size)).index(0);
    if (idx >= doc.childCount) return undefined;
    const o = doc.child(idx).attrs.origin as string | null;
    return o && this.bk.blocks.some((b) => b.id === o) ? o : undefined;
  }

  // -------------------------------------------------------------------------
  // Front matter

  async saveFrontMatter(set: Record<string, unknown>, unset: string[]): Promise<void> {
    await this.flush();
    await this.exclusive(async () => {
      const payload = this.store.get().payload;
      if (!payload) return;
      this.store.set({ saveState: 'saving' });
      try {
        if (this.store.get().mode === 'source') {
          const res = await api.patchFrontmatter({ baseVersion: payload.version, set, unset });
          this.store.set({ payload: res.doc, threads: res.doc.threads });
          this.sourceText = res.doc.text;
          this.sourceView?.setText(res.doc.text, true);
        } else {
          await this.saveIfDirty();
          const base = this.store.get().payload ?? payload;
          await this.roundTrip(() => api.patchFrontmatter({ baseVersion: base.version, set, unset }));
        }
        this.store.set({ saveState: this.dirty ? 'unsaved' : 'saved', saveError: null });
      } catch (e) {
        this.store.set({ saveState: 'error', saveError: errMsg(e) });
        throw e;
      }
    });
    if ('bibliography' in set || unset.includes('bibliography')) {
      await this.loadBib();
      this.refreshCitations(true);
    }
  }

  // -------------------------------------------------------------------------
  // Derived data, citations, selection

  private scheduleDerived(ms = 150) {
    clearTimeout(this.derivedTimer);
    this.derivedTimer = setTimeout(() => {
      const doc = this.editor?.state.doc;
      if (!doc) return;
      this.store.set({ derived: computeDerived(doc) });
      this.refreshCitations();
    }, ms);
  }

  refreshCitations(force = false): void {
    clearTimeout(this.citeTimer);
    this.citeTimer = setTimeout(() => {
      const raws = this.store.get().derived.citeRaws;
      const key = raws.join('\u0000');
      if (!force && key === this.citeKey) return;
      this.citeKey = key;
      if (!raws.length) {
        this.store.set({ bibliographyHtml: '', missingKeys: [] });
        return;
      }
      api
        .renderCitations({ cites: raws })
        .then((res) => {
          if (this.citeKey !== key) return;
          const citeText = { ...this.store.get().citeText };
          raws.forEach((r, i) => (citeText[r] = res.rendered[i] ?? r));
          this.store.set({ citeText, bibliographyHtml: res.bibliographyHtml, missingKeys: res.missing });
        })
        .catch(() => {
          this.citeKey = '';
        });
    }, force ? 0 : 400);
  }

  // -------------------------------------------------------------------------
  // Zotero

  private libCache = new Map<string, Promise<ZoteroHit[]>>();
  private libTimer: ReturnType<typeof setTimeout> | undefined;

  async loadZotero(): Promise<void> {
    try {
      this.store.set({ zotero: await api.zotero() });
    } catch {
      /* older server or offline */
    }
  }

  /** Set the Zotero status (after connect, sync, options) and forget cached searches. */
  setZotero(status: ZoteroStatus): void {
    this.libCache.clear();
    this.store.set({ zotero: status });
  }

  /** Zotero items matching a query; [] when not connected, for short queries, or on errors. */
  searchLibrary(q: string): Promise<ZoteroHit[]> {
    const k = q.trim().toLowerCase();
    if (!this.store.get().zotero?.connected || k.length < 2) return Promise.resolve([]);
    let p = this.libCache.get(k);
    if (!p) {
      p = api
        .zoteroSearch(k)
        .then((r) => r.hits)
        .catch(() => []);
      this.libCache.set(k, p);
      if (this.libCache.size > 200) this.libCache.delete(this.libCache.keys().next().value!);
    }
    return p;
  }

  /** Import a Zotero item into the bibliography (or find it there); its citation key, or null on failure. */
  async importFromLibrary(id: string): Promise<string | null> {
    try {
      const r = await api.zoteroImport([id]);
      this.libCache.clear();
      await this.loadBib();
      this.refreshCitations(true);
      const it = r.items[0];
      if (it?.added) this.toast(`Added @${it.key} to the bibliography from Zotero`);
      return it?.key ?? null;
    } catch (e) {
      this.toast(`Zotero: ${errMsg(e)}`);
      return null;
    }
  }

  async loadBib(): Promise<void> {
    try {
      const r = await api.getBib();
      this.store.set({ bib: r.entries, bibFiles: r.files });
    } catch {
      /* no bibliography yet */
    }
  }

  private scheduleSelection() {
    clearTimeout(this.selTimer);
    this.selTimer = setTimeout(() => {
      const editor = this.editor;
      if (!editor || this.store.get().mode !== 'visual') return;
      const { from, to } = editor.state.selection;
      const text = editor.state.doc.textBetween(from, to, '\n', ' ');
      const blockId = this.blockIdAt(from);
      const blockSource = this.bk.blocks.find((b) => b.id === blockId)?.source;
      const key = `${text}\u0000${blockId}`;
      if (key === this.lastSelection) return;
      this.lastSelection = key;
      api.selection({ text, blockId, blockSource }).catch(() => {});
    }, 400);
  }

  // -------------------------------------------------------------------------
  // UI helpers

  toast(text: string, action?: { label: string; run: () => void }, ms = action ? 9000 : 4000): void {
    const id = Date.now() + Math.random();
    this.store.set({ toast: { id, text, action } });
    setTimeout(() => {
      if (this.store.get().toast?.id === id) this.store.set({ toast: null });
    }, ms);
  }

  openPopover(p: PopoverTarget | null): void {
    const prev = this.store.get().popover;
    if (prev && prev !== p && (!p || p.pos !== prev.pos || p.kind !== prev.kind)) this.discardEmptyMath(prev);
    this.store.set({ popover: p });
  }

  /** A new equation or footnote closed while still empty is removed again (an empty paragraph if it replaced one). */
  private discardEmptyMath(p: PopoverTarget): void {
    if (!this.isEmptyNew(p)) return;
    const editor = this.editor;
    const n = editor?.state.doc.nodeAt(p.pos);
    if (!editor || !n) return;
    const tr = editor.state.tr;
    if (n.type.name === 'equation' && p.restore) tr.replaceWith(p.pos, p.pos + n.nodeSize, editor.schema.nodes.paragraph.create({ origin: n.attrs.origin ?? null }));
    else tr.delete(p.pos, p.pos + n.nodeSize);
    if (tr.doc.childCount === 0) tr.insert(0, editor.schema.nodes.paragraph.create());
    editor.view.dispatch(tr);
  }

  scrollToPos(pos: number): void {
    const view = this.editor?.view;
    if (!view) return;
    const dom = view.nodeDOM(pos) as HTMLElement | null;
    const el = dom && dom.nodeType === 1 ? dom : (view.domAtPos(pos).node as HTMLElement);
    (el.nodeType === 1 ? el : el.parentElement)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /** Focus a node: select it and scroll it into view. */
  goTo(pos: number): void {
    const editor = this.editor;
    if (!editor) return;
    const node = editor.state.doc.nodeAt(pos);
    const sel = node?.isTextblock ? TextSelection.create(editor.state.doc, pos + 1) : TextSelection.near(editor.state.doc.resolve(pos));
    editor.view.dispatch(editor.state.tr.setSelection(sel));
    editor.view.focus();
    this.scrollToPos(pos);
  }

  // -------------------------------------------------------------------------
  // Inserts

  /** In source mode the insert commands act on the markdown; returns true if handled there. */
  private inSource(cmd: SourceCommand): boolean {
    if (this.store.get().mode !== 'source' || !this.sourceView) return false;
    this.sourceView.run(cmd);
    return true;
  }

  /** `[@a; @b, locator]`: the locator goes with the last reference. */
  insertCite(keys: string[], locator = ''): void {
    this.insertCiteModel({ style: 'paren', items: keys.map((key, i) => ({ key, prefix: '', suffix: i === keys.length - 1 ? locator : '' })) });
  }

  /** Insert a citation (style, references with prefixes and suffixes) at the cursor. */
  insertCiteModel(m: CiteModel): void {
    if (!m.items.length) return;
    if (this.inSource(inserts.text(citeMarkdown(m)))) return;
    this.editor?.chain().focus().insertContent({ type: 'cite', attrs: { data: citeNodeData(m) } }).run();
  }

  /**
   * Replace the citation at `pos` (removed if no references are left). The source text is asked of
   * Pandoc, so a prefix or suffix with formatting is written exactly as it will be saved.
   */
  async applyCiteModel(pos: number, m: CiteModel): Promise<void> {
    const editor = this.editor;
    const node = editor?.state.doc.nodeAt(pos);
    if (!editor || node?.type.name !== 'cite') return;
    if (!m.items.length) {
      editor.view.dispatch(editor.state.tr.delete(pos, pos + node.nodeSize));
      return;
    }
    let source = citeMarkdown(m);
    try {
      const w = await api.write([{ t: 'Para', c: [{ t: 'Cite', c: [buildCitations(m), []] }] } as PandocBlock]);
      source = w.markdown.replace(/\s+/g, ' ').trim() || source;
    } catch {
      /* the local rendering is the same for plain prefixes and suffixes */
    }
    // The document may have changed while Pandoc was asked: only replace the same citation.
    const now = this.editor?.state.doc.nodeAt(pos);
    if (!this.editor || now !== node) return;
    this.editor.view.dispatch(this.editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, data: citeNodeData(m, source) }));
    this.refreshCitations(true);
  }

  /** The citation that is selected, or right before the cursor. */
  private citeAtCursor(): number | null {
    const editor = this.editor;
    if (!editor) return null;
    const sel = editor.state.selection;
    const n = editor.state.doc.nodeAt(sel.from);
    if (!sel.empty && n?.type.name === 'cite' && sel.to === sel.from + n.nodeSize) return sel.from;
    const before = sel.empty ? sel.$from.nodeBefore : null;
    return before?.type.name === 'cite' ? sel.from - before.nodeSize : null;
  }

  /** Switch the selected citation (or the one before the cursor) to the next style. */
  cycleCiteStyle(): boolean {
    const pos = this.citeAtCursor();
    const node = pos === null ? null : this.editor?.state.doc.nodeAt(pos);
    if (pos === null || !node || isXrefCite(node.attrs.data)) return false;
    const m = parseCite(node.attrs.data);
    let style = nextStyle(m.style);
    // Author (Year) has no place for a prefix before the author: skip it rather than drop the prefix.
    if (style === 'intext' && m.items[0]?.prefix) {
      style = nextStyle(style);
      this.toast(`Skipped Author (Year): it cannot keep the prefix “${m.items[0].prefix}”. Click the citation to change it.`);
    }
    void this.applyCiteModel(pos, { ...m, style });
    return true;
  }

  /** Open the citation editor for the selected citation. */
  editSelectedCite(): boolean {
    const editor = this.editor;
    const sel = editor?.state.selection;
    const n = sel && !sel.empty ? editor!.state.doc.nodeAt(sel.from) : null;
    if (!sel || n?.type.name !== 'cite' || sel.to !== sel.from + n.nodeSize || isXrefCite(n.attrs.data)) return false;
    this.openAtomPopover('cite', sel.from);
    return true;
  }

  /** A cross-reference or in-text citation: `@key`. */
  insertInText(key: string, range?: { from: number; to: number }): void {
    // A reference to an unnumbered heading is a link with the heading's text (Quarto cannot number it).
    const target = this.store.get().derived.xrefs[key];
    const linkText = target && isUnnumberedSec(target) ? target.text.trim() || key : null;
    if (this.inSource(linkText !== null ? inserts.text(`[${linkText}](#${key})`) : inserts.crossRef(key))) return;
    const editor = this.editor;
    if (!editor) return;
    if (linkText !== null) {
      const chain = editor.chain().focus();
      if (range) chain.deleteRange(range);
      chain.insertContent([{ type: 'text', text: linkText, marks: [{ type: 'link', attrs: { href: `#${key}`, title: '' } }] }, { type: 'text', text: ' ' }]).run();
      return;
    }
    const data = [
      [{ citationId: key, citationPrefix: [], citationSuffix: [], citationMode: { t: 'AuthorInText' }, citationNoteNum: 0, citationHash: 0 }],
      [{ t: 'Str', c: '@' + key }],
    ];
    const chain = editor.chain().focus();
    if (range) chain.deleteRange(range);
    chain.insertContent([{ type: 'cite', attrs: { data } }, { type: 'text', text: ' ' }]).run();
  }

  insertFootnote(): void {
    if (this.inSource(inserts.footnote())) return;
    const editor = this.editor;
    if (!editor) return;
    const pos = editor.state.selection.to;
    editor.chain().focus().setTextSelection(pos).insertContent({ type: 'footnote', attrs: { blocks: [] as PandocBlock[] } }).run();
    this.openAtomPopover('footnote', pos);
  }

  insertMath(display: boolean): void {
    if (this.inSource(display ? inserts.mathDisplay() : inserts.mathInline())) return;
    const editor = this.editor;
    if (!editor) return;
    if (display) {
      const before = editor.state.doc;
      editor.chain().focus().insertContent({ type: 'equation', attrs: { tex: '', label: null, sep: 'Space' } }).run();
      // The new equation is the empty one that was not there before (nearest the cursor).
      const cursor = editor.state.selection.from;
      let found = -1;
      editor.state.doc.descendants((n, pos) => {
        if (n.type.name === 'equation' && !n.attrs.tex && !before.nodeAt(pos)?.eq(n)) {
          if (found < 0 || Math.abs(pos - cursor) < Math.abs(found - cursor)) found = pos;
        }
        return !n.isTextblock;
      });
      if (found >= 0) this.openAtomPopover('equation', found);
    } else {
      const pos = editor.state.selection.from;
      const sel = editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to);
      editor.chain().focus().insertContent({ type: 'mathInline', attrs: { tex: sel, display: false } }).run();
      this.openAtomPopover('math', pos);
    }
  }

  /** Open the editor for an atom node once its view exists (a frame or a timer, whichever comes first). */
  openAtomPopover(kind: PopoverTarget['kind'], pos: number, restore = false) {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      const view = this.editor?.view;
      if (!view) return;
      const dom = view.nodeDOM(pos) as HTMLElement | null;
      const r = dom?.getBoundingClientRect?.() ?? view.coordsAtPos(pos);
      this.openPopover({ kind, pos, restore, rect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right } });
    };
    requestAnimationFrame(go);
    setTimeout(go, 60);
  }

  insertFigure(opts: { src: string; caption: string; label: string; width: string }): void {
    if (this.inSource(inserts.figure(opts))) return;
    const editor = this.editor;
    if (!editor) return;
    const kv: [string, string][] = opts.width ? [['width', opts.width]] : [];
    const label = opts.label ? (opts.label.startsWith('fig-') ? opts.label : `fig-${opts.label}`) : '';
    const caption = opts.caption.trim();
    if (!caption && !label) {
      // No caption: Pandoc makes it an inline image, not a figure.
      editor.chain().focus().insertContent({ type: 'paragraph', content: [{ type: 'image', attrs: { src: opts.src, title: '', alt: [], pattr: ['', [], kv] } }] }).run();
      return;
    }
    editor
      .chain()
      .focus()
      .insertContent({
        type: 'figure',
        attrs: { pattr: [label, [], []], src: opts.src, title: '', imgAttr: ['', [], kv], alt: null, short: null },
        content: caption ? [{ type: 'text', text: caption }] : [],
      })
      .run();
  }

  insertCallout(kind: string): void {
    if (this.inSource(inserts.callout(kind))) return;
    this.editor
      ?.chain()
      .focus()
      .insertContent({ type: 'callout', attrs: { pattr: ['', [`callout-${kind}`], []] }, content: [{ type: 'paragraph' }] })
      .run();
  }

  // -------------------------------------------------------------------------
  // Slides (docs/SLIDES_PLAN.md, phase 3). Each writes plain Quarto: headings, fenced divs.

  /** A new slide (a heading at `level`: `##` by default) after the block holding the cursor, cursor in it. */
  insertSlide(level: number): void {
    if (this.inSource(inserts.slide(level))) return;
    const editor = this.editor;
    if (!editor) return;
    const { state } = editor;
    const sel = state.selection;
    const at = sel.$from.depth === 0 ? sel.to : sel.$from.after(1);
    const h = state.schema.nodes.heading.create({ level });
    const tr = state.tr.insert(at, h);
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView());
    editor.view.focus();
  }

  /**
   * The title block written in the document (`::: {.title-block}`): on a qwrite template the title is printed
   * only where the document writes it. Placed first in the text (after a cover, if any), with the title,
   * subtitle, authors and date as `{{< meta >}}` fields; a document without a title gets `title: Title`.
   * When there is one already, the cursor goes to it.
   */
  async insertTitleBlock(): Promise<void> {
    const editor = this.editor;
    if (!editor) return;
    const isDiv = (n: PMNode | null | undefined, cls: string) => n?.type.name === 'div' && ((n.attrs.pattr as [string, string[]] | undefined)?.[1] ?? []).includes(cls);
    let existing = -1;
    let after = 0;
    editor.state.doc.forEach((n, off, i) => {
      if (existing < 0 && isDiv(n, 'title-block')) existing = off;
      if (i === 0 && isDiv(n, 'cover')) after = n.nodeSize;
    });
    if (existing >= 0) {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(existing + 2))).scrollIntoView());
      editor.view.focus();
      return;
    }
    let meta = (this.store.get().payload?.meta ?? {}) as Record<string, unknown>;
    if (meta.title == null) {
      try {
        await this.saveFrontMatter({ title: 'Title' }, []);
      } catch (e) {
        this.toast(errMsg(e));
        return;
      }
      meta = (this.store.get().payload?.meta ?? {}) as Record<string, unknown>;
    }
    const { state } = editor;
    const { schema } = state;
    const field = (key: string, cls: string) =>
      schema.nodes.paragraph.create(null, schema.nodes.shortcode.create({ text: `{{< meta ${key} >}}`, orig: null }, null, [schema.marks.span.create({ pattr: ['', [cls], []] })]));
    const paras = [field('title', 'tb-title')];
    if (meta.subtitle != null) paras.push(field('subtitle', 'tb-subtitle'));
    const a = meta.author;
    if (typeof a === 'string') paras.push(field('author', 'tb-author'));
    else if (Array.isArray(a)) a.forEach((x, i) => paras.push(field(x && typeof x === 'object' ? `author.${i + 1}.name` : `author.${i + 1}`, 'tb-author')));
    else if (a && typeof a === 'object') paras.push(field('author.name', 'tb-author'));
    if (meta.date != null) paras.push(field('date', 'tb-note'));
    const div = schema.nodes.div.create({ pattr: ['', ['title-block'], []] }, paras);
    const tr = state.tr.insert(after, div);
    editor.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(after + div.nodeSize))).scrollIntoView());
    editor.view.focus();
  }

  /**
   * A deck's cover (its title slide, server/src/cover.ts deck_cover): a `::: {.cover}` block first in the text,
   * with the title, subtitle and authors as fields (those the front matter has) and a line of free text, selected.
   * When there is one already, the cursor goes to it.
   */
  insertCoverSlide(): void {
    const meta = (this.store.get().payload?.meta ?? {}) as Record<string, unknown>;
    const fields = ['title', 'subtitle', 'author'].filter((k) => meta[k] != null);
    if (this.inSource(inserts.cover(fields))) return;
    const editor = this.editor;
    if (!editor) return;
    const { state } = editor;
    const first = state.doc.firstChild;
    const isCover = first?.type.name === 'div' && ((first.attrs.pattr as [string, string[]] | undefined)?.[1] ?? []).includes('cover');
    if (isCover) {
      editor.view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(2))).scrollIntoView());
      editor.view.focus();
      return;
    }
    const { schema } = state;
    const cls = (f: string) => (f === 'title' ? 'cover-title' : f === 'subtitle' ? 'cover-subtitle' : 'cover-note');
    const fieldPara = (f: string) =>
      schema.nodes.paragraph.create(null, schema.nodes.shortcode.create({ text: `{{< meta ${f} >}}`, orig: null }, null, [schema.marks.span.create({ pattr: ['', [cls(f)], []] })]));
    const paras = fields.filter((f) => f !== 'author').map(fieldPara);
    const free = schema.nodes.paragraph.create(null, schema.text('Your text'));
    paras.push(free);
    if (fields.includes('author')) paras.push(fieldPara('author'));
    const div = schema.nodes.div.create({ pattr: ['', ['cover'], []] }, paras);
    const tr = state.tr.insert(0, div);
    // Select "Your text" to type over it.
    let freeAt = -1;
    tr.doc.firstChild!.forEach((n, off) => {
      if (n.textContent === 'Your text' && freeAt < 0) freeAt = 1 + off + 1;
    });
    if (freeAt > 0) tr.setSelection(TextSelection.create(tr.doc, freeAt, freeAt + 'Your text'.length));
    editor.view.dispatch(tr.scrollIntoView());
    editor.view.focus();
  }

  /**
   * Builds: wrap the block holding the cursor (a whole list, when it is in one) in `::: {.fragment}` (appears on a
   * click) or `::: {.incremental}` (its list's items appear one at a time); inside such a div already, unwrap it.
   */
  toggleBuild(cls: 'fragment' | 'incremental'): void {
    const editor = this.editor;
    if (this.store.get().mode === 'source') {
      this.sourceView?.run(wrapBlocks(`::: {.${cls}}`));
      return;
    }
    if (!editor) return;
    const { state } = editor;
    const { $from, $to } = state.selection;
    for (let d = $from.depth; d > 0; d--) {
      const n = $from.node(d);
      if (n.type.name === 'div' && ((n.attrs.pattr?.[1] ?? []) as string[]).includes(cls)) {
        const pos = $from.before(d);
        // The text moves back by one (the div's opening): keep the cursor where it was in it.
        const { from, to } = state.selection;
        const tr = state.tr.replaceWith(pos, pos + n.nodeSize, n.content);
        editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from - 1, to - 1)).scrollIntoView());
        editor.view.focus();
        return;
      }
    }
    const lists = new Set(['bulletList', 'orderedList', 'listItem']);
    const range = $from.blockRange($to, (p) => !lists.has(p.type.name));
    if (!range) return;
    const wrapping = findWrapping(range, state.schema.nodes.div, { pattr: ['', [cls], []] });
    if (!wrapping) return;
    editor.view.dispatch(state.tr.wrap(range, wrapping).scrollIntoView());
    editor.view.focus();
  }

  /** Two columns (`:::: columns` with two `::: {.column width="50%"}`), cursor in the first. */
  insertColumns(): void {
    if (this.inSource(inserts.columns())) return;
    const editor = this.editor;
    if (!editor) return;
    const col = { type: 'div', attrs: { pattr: ['', ['column'], [['width', '50%']]] }, content: [{ type: 'paragraph' }] };
    const at = editor.state.selection.from;
    editor
      .chain()
      .focus()
      .insertContent({ type: 'div', attrs: { pattr: ['', ['columns'], []] }, content: [col, col] })
      .run();
    // Into the first column's (empty) paragraph.
    const { state } = editor;
    let inside = -1;
    state.doc.nodesBetween(Math.max(0, at - 2), state.doc.content.size, (n, pos) => {
      if (inside >= 0) return false;
      if (isColumn(n) && pos >= at - 2) inside = pos + 2;
      return inside < 0;
    });
    if (inside >= 0) editor.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, inside)).scrollIntoView());
  }

  /**
   * Speaker notes for the slide holding the cursor: goes to its `::: notes` when it has one, else adds one at the
   * end of the slide (before the next heading at or above `level`, or `---`). Source mode: a notes div here.
   */
  insertNotes(level: number): void {
    if (this.inSource(inserts.notes())) return;
    const editor = this.editor;
    if (!editor) return;
    const { state } = editor;
    const doc = state.doc;
    const here = state.selection.$from.depth === 0 ? state.selection.from : state.selection.$from.before(1);
    let end = doc.content.size;
    let found = false;
    let notesAt = -1;
    doc.forEach((node, offset) => {
      if (found || offset < here) return;
      const starts = node.type.name === 'horizontalRule' || (node.type.name === 'heading' && (node.attrs.level as number) <= level);
      if (offset > here && starts) {
        end = offset;
        found = true;
        return;
      }
      if (node.type.name === 'div' && ((node.attrs.pattr?.[1] ?? []) as string[]).includes('notes')) notesAt = offset;
    });
    let tr = state.tr;
    let cursor: number;
    if (notesAt >= 0) {
      const n = doc.nodeAt(notesAt)!;
      cursor = notesAt + n.nodeSize - 2;
    } else {
      const { div, paragraph } = state.schema.nodes;
      tr = tr.insert(end, div.create({ pattr: ['', ['notes'], []] }, paragraph.create()));
      cursor = end + 2;
    }
    editor.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(cursor))).scrollIntoView());
    editor.view.focus();
  }

  /** Line block (`| line`): turns the current paragraph into one (or back), or starts a new one. */
  insertLineBlock(): void {
    if (this.inSource(inserts.lineBlock())) return;
    const editor = this.editor;
    if (!editor) return;
    const { $from } = editor.state.selection;
    const name = $from.parent.type.name;
    if (name === 'lineBlock') editor.chain().focus().setNode('paragraph', { plain: false }).run();
    else if (name === 'paragraph') editor.chain().focus().setNode('lineBlock').run();
    else editor.chain().focus().insertContent({ type: 'lineBlock' }).run();
  }

  /** Definition list: a term with one definition. */
  insertDefinitionList(): void {
    if (this.inSource(inserts.definitionList())) return;
    const editor = this.editor;
    if (!editor) return;
    const { $from } = editor.state.selection;
    const empty = $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0;
    const node = {
      type: 'definitionList',
      content: [{ type: 'definitionItem', content: [{ type: 'definitionTerm' }, { type: 'definitionDescription', content: [{ type: 'paragraph' }] }] }],
    };
    const chain = editor.chain().focus();
    if (empty) chain.insertContentAt({ from: $from.before(), to: $from.after() }, node).run();
    else chain.insertContentAt($from.after(), node).run();
    // cursor into the new term
    const from = editor.state.selection.from;
    editor.state.doc.descendants((n, pos) => {
      if (n.type.name === 'definitionTerm' && !n.content.size && Math.abs(pos - from) < 12) {
        editor.commands.setTextSelection(pos + 1);
        return false;
      }
      return true;
    });
  }

  /**
   * `::: {#refs}` / `:::`: the reference list goes here (Pandoc/Quarto) instead of at the end.
   * Placed after the current top-level block; if the document has one already, it is selected.
   */
  insertRefs(): void {
    if (this.inSource(inserts.refsDiv())) return;
    const editor = this.editor;
    if (!editor) return;
    const tr = insertRefsTr(editor.state);
    if (!tr) return;
    editor.view.dispatch(tr);
    editor.view.focus();
    this.scrollToPos(editor.state.selection.from);
  }

  /**
   * The table of contents at the cursor: a `::: {.toc-here}` div (on a qwrite template the only kind printed). It
   * goes after the top-level block holding the cursor, so never inside the cover; an existing one is selected, or
   * moved here with `move`. Quarto's own (`toc: true` at the top of the front matter) is removed, so it is not twice.
   */
  insertToc(move = false): void {
    if (!this.inSource(inserts.tocDiv())) {
      const editor = this.editor;
      if (!editor) return;
      const tr = insertTocTr(editor.state, move);
      if (!tr) return;
      editor.view.dispatch(tr);
      editor.view.focus();
      this.scrollToPos(editor.state.selection.from);
    }
    this.dropQuartoToc();
  }

  /** Remove the table of contents: the `::: {.toc-here}` div and `toc:` at the top of the front matter. */
  removeToc(): void {
    const editor = this.editor;
    const pos = editor && this.store.get().mode === 'visual' ? findTocHere(editor.state.doc) : null;
    if (editor && pos !== null) {
      const node = editor.state.doc.nodeAt(pos)!;
      editor.view.dispatch(editor.state.tr.delete(pos, pos + node.nodeSize));
    }
    this.dropQuartoToc();
  }

  /** `toc:` off the top of the front matter (under `format:` it stays: the writer's to change). */
  private dropQuartoToc(): void {
    const meta = this.store.get().payload?.meta as Record<string, unknown> | undefined;
    if (meta && 'toc' in meta) void this.saveFrontMatter({}, ['toc']).catch((e) => this.toast(errMsg(e)));
  }

  insertRule(): void {
    if (this.inSource(inserts.horizontalRule())) return;
    this.editor?.chain().focus().setHorizontalRule().run();
  }

  /**
   * Insert a `{{< pagebreak >}}` block at the cursor:
   * - On an empty paragraph: replaces it with the page break.
   * - At the start of a textblock (offset 0): inserts before it (pushing it to the next page).
   * - At the end of a textblock: inserts after it.
   * - In the middle of a paragraph/heading: splits the block at the cursor and inserts between the halves.
   * - Inside a block container (div/callout/blockquote): inserts at the cursor inside the container.
   * Places the cursor at the start of the following textblock if one exists, or in a new empty paragraph.
   */
  insertPageBreak(): boolean {
    if (this.inSource(inserts.pageBreak())) return true;
    const editor = this.editor;
    if (!editor) return false;
    const { state } = editor;
    const { paragraph, pageBreak } = state.schema.nodes;
    const brk = pageBreak.create({ orig: null });
    const sel = state.selection;
    let tr = state.tr;
    let brkPos: number;

    const canHoldBreak = (node: PMNode) => node.type.name === 'doc' || node.type.name === 'div' || node.type.name === 'callout' || node.type.name === 'blockquote';

    if (sel.$from.depth === 0) {
      brkPos = sel instanceof NodeSelection ? sel.to : sel.$from.pos;
      tr = tr.insert(brkPos, brk);
    } else {
      // Find the innermost block container that can hold a pageBreak (doc, div, callout, blockquote).
      let d = sel.$from.depth;
      while (d > 1 && !canHoldBreak(sel.$from.node(d - 1))) d--;
      const block = sel.$from.node(d);
      const isTextblock = d === sel.$from.depth && block.isTextblock;

      if (isTextblock && block.type === paragraph && block.content.size === 0) {
        brkPos = sel.$from.before(d);
        tr = tr.replaceWith(brkPos, brkPos + block.nodeSize, brk);
      } else if (isTextblock && sel.$from.parentOffset === 0) {
        brkPos = sel.$from.before(d);
        tr = tr.insert(brkPos, brk);
      } else if (isTextblock && sel.$from.parentOffset < block.content.size) {
        // Middle of a paragraph/heading: delete selection if any, split at cursor, insert break between halves.
        if (!sel.empty) tr = tr.deleteSelection();
        const splitAt = tr.selection.from;
        tr = tr.split(splitAt);
        // After split, cursor is at the start of the second half; insert break right before it.
        const $after = tr.doc.resolve(tr.selection.from);
        brkPos = $after.before(d);
        tr = tr.insert(brkPos, brk);
      } else {
        brkPos = sel.$from.after(d);
        tr = tr.insert(brkPos, brk);
      }
    }

    const afterBrk = brkPos + brk.nodeSize;
    const next = tr.doc.resolve(afterBrk).nodeAfter;
    if (next && next.isTextblock) {
      tr = tr.setSelection(TextSelection.create(tr.doc, afterBrk + 1)).scrollIntoView();
    } else {
      tr = tr.insert(afterBrk, paragraph.create());
      tr = tr.setSelection(TextSelection.create(tr.doc, afterBrk + 1)).scrollIntoView();
    }
    editor.view.dispatch(tr);
    editor.view.focus();
    return true;
  }

  /** `{{< meta key >}}`: a document field reference. */
  insertMetaField(key: string): void {
    if (this.inSource(inserts.metaField(key))) return;
    this.editor?.chain().focus().insertContent({ type: 'shortcode', attrs: { text: `{{< meta ${key} >}}`, orig: null } }).run();
  }

  insertCodeBlock(): void {
    if (this.inSource(inserts.codeBlock())) return;
    this.editor?.chain().focus().setNode('codeBlock', { pattr: EMPTY_ATTR }).run();
  }

  // -------------------------------------------------------------------------
  // @ suggestions

  onSuggestChange(m: SuggestMatch | null, view: EditorView): void {
    const s = this.store.get().suggest;
    if (!m) {
      if (s.active) this.store.set({ suggest: { ...s, active: false } });
      return;
    }
    if (s.active && s.from === m.from && s.query === m.query && s.bracket === m.bracket) return;
    const c = view.coordsAtPos(m.from);
    this.store.set({ suggest: { active: true, query: m.query, from: m.from, to: m.to, rect: { left: c.left, top: c.top, bottom: c.bottom }, index: 0, bracket: m.bracket } });
    // Zotero matches follow the bibliography's own, a moment later.
    clearTimeout(this.libTimer);
    if (this.store.get().zotero?.connected && m.query.length >= 2) {
      this.libTimer = setTimeout(() => {
        void this.searchLibrary(m.query).then((hits) => {
          const cur = this.store.get().suggest;
          if (cur.active && cur.query === m.query) this.store.set({ libraryHits: { query: m.query, hits } });
        });
      }, 150);
    }
  }

  currentSuggestions() {
    const st = this.store.get();
    return allSuggestions(st.suggest.query, st.bib, st.derived.xrefs, st.libraryHits);
  }

  onSuggestKey(e: KeyboardEvent): boolean {
    const s = this.store.get().suggest;
    if (!s.active) return false;
    const items = this.currentSuggestions();
    if (e.key === 'Escape') {
      this.store.set({ suggest: { ...s, active: false } });
      return true;
    }
    if (!items.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const d = e.key === 'ArrowDown' ? 1 : -1;
      this.store.set({ suggest: { ...s, index: (s.index + d + items.length) % items.length } });
      return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      const it = items[Math.min(s.index, items.length - 1)];
      this.pickSuggestion(it.key, it.kind === 'library');
      return true;
    }
    return false;
  }

  /** Insert the picked suggestion; a Zotero item (`fromLibrary`) is imported into the bibliography first. */
  pickSuggestion(key: string, fromLibrary = false): void {
    const s = this.store.get().suggest;
    this.store.set({ suggest: { ...s, active: false } });
    if (fromLibrary) {
      const typed = this.editor?.state.doc.textBetween(s.from, s.to) ?? '';
      void this.importFromLibrary(key).then((k) => {
        if (!k || !this.editor) return;
        // Still the @query that was typed? Replace it; otherwise insert at the cursor.
        const same = s.to <= this.editor.state.doc.content.size && this.editor.state.doc.textBetween(s.from, s.to) === typed;
        const sel = this.editor.state.selection;
        this.applySuggestion(k, same ? s : { ...s, from: sel.from, to: sel.to });
      });
      return;
    }
    this.applySuggestion(key, s);
  }

  private applySuggestion(key: string, s: { from: number; to: number; bracket: boolean }): void {
    if (s.bracket && !isUnnumberedSec(this.store.get().derived.xrefs[key])) {
      // Typing a bracketed citation: the key as text; the closing ] makes it a citation.
      this.editor?.chain().focus().insertContentAt({ from: s.from, to: s.to }, { type: 'text', text: keyRef(key) }).run();
      return;
    }
    this.insertInText(key, { from: s.from, to: s.to });
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
