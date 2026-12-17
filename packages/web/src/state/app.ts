import type { BibEntry, CommentThread, DocPayload, ZoteroHit, ZoteroStatus } from '@qwrite/core/types';
import type { Derived } from '../editor/derived';
import { Store } from './store';

export type SaveState = 'saved' | 'saving' | 'unsaved' | 'error';
export type Mode = 'visual' | 'source';

export interface PopoverTarget {
  kind: 'math' | 'equation' | 'footnote' | 'figureLabel' | 'link' | 'label' | 'cite';
  /** Document position of the node (or selection start for links). */
  pos: number;
  /** Viewport rectangle to anchor to. */
  rect: { left: number; top: number; bottom: number; right: number };
  /** An equation that replaced a paragraph: if cancelled empty, an empty paragraph goes back. */
  restore?: boolean;
}

export interface SuggestState {
  active: boolean;
  query: string;
  from: number;
  to: number;
  rect: { left: number; top: number; bottom: number } | null;
  index: number;
  /** In an open `[`: picking writes `@key` as text (see SuggestMatch.bracket). */
  bracket: boolean;
}

export interface AppState {
  payload: DocPayload | null;
  loadError: string | null;
  /** The server has no document open (start screen). */
  noDocument: boolean;
  /** Comment threads by id, from the payload (seam for the review UI). */
  threads: Record<string, CommentThread>;
  /** Thread the user last clicked (seam for the review UI). */
  activeThread: string | null;
  saveState: SaveState;
  saveError: string | null;
  mode: Mode;
  bib: BibEntry[];
  bibFiles: string[];
  /** The Zotero connection (null until known). */
  zotero: ZoteroStatus | null;
  /** Zotero matches for the inline @ suggestions' query. */
  libraryHits: { query: string; hits: ZoteroHit[] };
  /** Formatted citation text by raw citation string. */
  citeText: Record<string, string>;
  missingKeys: string[];
  bibliographyHtml: string;
  derived: Derived;
  toast: { id: number; text: string; action?: { label: string; run: () => void } } | null;
  popover: PopoverTarget | null;
  suggest: SuggestState;
  /** Open modal dialog, if any. */
  dialog: null | 'cite' | 'xref' | 'addRef' | 'figure' | 'exportLog';
  exportLog: string;
  /** Active tab of the right pane (Changes, Comments, ...). */
  sideTab: string;
  /** Active tab of the left pane (Outline, Details). */
  leftTab: string;
  connected: boolean;
}

export const initialState: AppState = {
  payload: null,
  loadError: null,
  noDocument: false,
  threads: {},
  activeThread: null,
  saveState: 'saved',
  saveError: null,
  mode: 'visual',
  bib: [],
  bibFiles: [],
  zotero: null,
  libraryHits: { query: '', hits: [] },
  citeText: {},
  missingKeys: [],
  bibliographyHtml: '',
  derived: { xrefs: {}, outline: [], footnotes: [], citeRaws: [], refsPos: null, refsLevel: 1, tocPos: null },
  toast: null,
  popover: null,
  suggest: { active: false, query: '', from: 0, to: 0, rect: null, index: 0, bracket: false },
  dialog: null,
  exportLog: '',
  sideTab: 'changes',
  leftTab: 'outline',
  connected: false,
};

export type AppStore = Store<AppState>;
export const createAppStore = () => new Store<AppState>(initialState);
