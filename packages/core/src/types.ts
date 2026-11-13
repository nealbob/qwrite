/**
 * Shared contracts for qwrite. This file is the single source of truth for the
 * shapes passed between core, server and web. Change it only with care: three
 * packages are built against it.
 */

// ---------------------------------------------------------------------------
// Pandoc AST (pandoc-types 1.23, as emitted by `pandoc -t json`)
// ---------------------------------------------------------------------------

/** Pandoc Attr: [identifier, classes, key-value pairs]. */
export type PandocAttr = [string, string[], [string, string][]];

/** A Pandoc inline element, e.g. {t:'Str', c:'hello'} or {t:'Space'}. */
export interface PandocInline {
  t: string;
  c?: any;
}

/** A Pandoc block element, e.g. {t:'Para', c:[...inlines]}. */
export interface PandocBlock {
  t: string;
  c?: any;
}

// ---------------------------------------------------------------------------
// Source blocks
// ---------------------------------------------------------------------------

export type BlockKind =
  | 'yaml' // front matter (only ever the first block)
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'blockquote'
  | 'code' // fenced or indented code, including Quarto chunks ```{r}
  | 'div' // ::: fenced div (callouts etc.), including nested content
  | 'math' // $$ display math $$
  | 'table'
  | 'html' // raw HTML block or HTML comment
  | 'footnote-def' // [^1]: ...
  | 'link-def' // [label]: url
  | 'hr'
  | 'other';

/**
 * A top-level slice of the .qmd source. Blocks tile the file exactly:
 * blocks.map(b => b.source).join('') === fileText, always. Each block's
 * `source` includes the blank lines that follow it.
 */
export interface SourceBlock {
  /** Stable for a given (index, source): `b${index}-${hash(source)}`. */
  id: string;
  index: number;
  /** Character offsets into the file text. */
  start: number;
  end: number;
  source: string;
  kind: BlockKind;
}

// ---------------------------------------------------------------------------
// Comments (CriticMarkup in the file)
// ---------------------------------------------------------------------------

/**
 * File syntax:
 *   {==anchored text==}{>>@neal to @ai (2026-11-13T10:22) #c1: tighten this<<}{>>@claude (2026-11-13T10:30): Done.<<}
 * A thread is an optional {==anchor==} followed by one or more adjacent
 * {>>...<<} entries. The #id appears on the first entry only. Entries whose
 * metadata prefix does not parse are kept, with author 'unknown'.
 */
export interface CommentEntry {
  author: string;
  /** Addressee, e.g. 'ai'. Only meaningful on the first entry. */
  to?: string;
  /** ISO-8601, minutes precision. */
  date?: string;
  body: string;
}

export interface CommentThread {
  id: string;
  /** The highlighted text (markdown source), '' for a point comment. */
  anchor: string;
  entries: CommentEntry[];
  /** Offsets of the whole markup ({==..==}{>>..<<}...) in the text parsed. */
  start: number;
  end: number;
}

/** Class used on the Pandoc span that stands in for a comment anchor. */
export const COMMENT_SPAN_CLASS = 'qw-comment';
/** Attribute on that span holding the thread id. */
export const COMMENT_SPAN_ATTR = 'cid';

// ---------------------------------------------------------------------------
// Tracked changes (derived from git, never stored in the file)
// ---------------------------------------------------------------------------

/** One state of the document in the chain baseline -> ... -> current. */
export interface Version {
  text: string;
  /** Display name of who produced this version: e.g. 'Neal' or 'Claude'. */
  author: string;
  /** 'human' or 'ai': drives the colour. */
  authorKind: AuthorKind;
  sha?: string;
  /** Commit message: the rationale for the change. */
  message?: string;
  date?: string;
}

export type AuthorKind = 'human' | 'ai';

export interface Change {
  /** Stable while the change itself is unchanged: hash of position + content. */
  id: string;
  kind: 'insert' | 'delete' | 'replace';
  author: string;
  authorKind: AuthorKind;
  /** Rationale, from the commit message that introduced the change. */
  message?: string;
  date?: string;
  /** Range in the baseline text that was removed ([baseStart, baseEnd)). */
  baseStart: number;
  baseEnd: number;
  /** Range in the current text that was added ([curStart, curEnd)). */
  curStart: number;
  curEnd: number;
  deleted: string;
  inserted: string;
}

/** A run of the current text written by one author (word-level blame). */
export interface AuthorRange {
  start: number;
  end: number;
  author: string;
  authorKind: AuthorKind;
}

export interface ChangeSet {
  baseText: string;
  curText: string;
  changes: Change[];
}

// ---------------------------------------------------------------------------
// HTTP payloads (server <-> web)
// ---------------------------------------------------------------------------

export interface DocBlock extends SourceBlock {
  /**
   * Pandoc blocks parsed from this source block (with comments converted to
   * qw-comment spans). null = locked: the editor shows the source read-only
   * and the block is always written back byte-for-byte. A footnote or link
   * definition yields [] (its content is resolved into other blocks).
   */
  ast: PandocBlock[] | null;
}

export interface DocPayload {
  /** Absolute path of the .qmd on disk. */
  path: string;
  name: string;
  /** Hash of `text`. Sent back as baseVersion on save. */
  version: string;
  text: string;
  blocks: DocBlock[];
  /** Comment threads by id. Offsets are into `text`. */
  threads: Record<string, CommentThread>;
  /** Parsed YAML front matter ({} if none). */
  meta: Record<string, unknown>;
  /** Resolved bibliography files (absolute paths), from front matter. */
  bibliography: string[];
  /** The human author's display name (from git config). */
  user: string;
}

/** One item of a visual-mode save, in document order. */
export type SaveItem =
  /** Write block `keep` back byte-for-byte. */
  | { keep: string }
  /**
   * Serialise these Pandoc blocks. `origin` names the block they were edited
   * from, so the server can reconcile against its original text and keep the
   * untouched parts byte-for-byte. Omit `origin` for brand-new content.
   */
  | { ast: PandocBlock[]; origin?: string };

export interface SaveBlocksRequest {
  baseVersion: string;
  items: SaveItem[];
  /** Threads the editor created or changed since load (new comments). */
  threads?: Record<string, CommentThread>;
}

export interface SaveTextRequest {
  baseVersion: string;
  text: string;
}

export interface SaveResponse {
  doc: DocPayload;
  /** True if the disk had changed and a three-way merge was performed. */
  merged: boolean;
  conflicts: number;
}

export interface ChangesResponse {
  /** Sha of the baseline commit (refs/qwrite/reviewed/<doc>). */
  baseline: string;
  baseText: string;
  changes: Change[];
  authorship: AuthorRange[];
  /**
   * Hash of the file text the changes were computed against (=== DocPayload.version
   * of that text). curStart/curEnd index that text; `inserted` is comment-free.
   */
  version?: string;
}

/**
 * Optional body of POST /api/changes/:id/accept|reject: the change as the client
 * last saw it and the baseline it came from, so the server can find the same
 * change when its id has moved on (the text was edited since).
 */
export interface ChangeActionRequest {
  change?: Change;
  baseline?: string;
}

/** Per-document settings (`.qwrite/settings.json` beside the document). */
export interface QwriteSettings {
  /**
   * Track the human's own edits as pending changes. When false (default) the
   * human's edits are still committed to git but folded into the reviewed
   * baseline as they are saved, so only AI changes await review.
   */
  trackHuman: boolean;
}

export interface BibEntry {
  /** Citation key. */
  id: string;
  /** CSL-JSON fields as produced by `pandoc -f bibtex -t csljson`. */
  [field: string]: unknown;
}

export interface RenderCitationsRequest {
  /** Raw citation strings exactly as in markdown, e.g. '[@smith2020, p. 4]' or '@smith2020'. */
  cites: string[];
}

export interface RenderCitationsResponse {
  /** Formatted text for each input, same order (plain text). */
  rendered: string[];
  /** Formatted reference list as HTML. */
  bibliographyHtml: string;
  /** Keys that were not found in the bibliography. */
  missing: string[];
}

export type ExportFormat = 'pdf' | 'docx' | 'html';

export interface ExportRequest {
  format: ExportFormat;
  /** docx only: write pending changes as Word tracked changes and comments. */
  trackChanges?: boolean;
}

export interface ExportResponse {
  ok: boolean;
  /** Absolute path of the rendered file, if ok. */
  outputPath?: string;
  /** URL the browser can open to fetch it. */
  url?: string;
  log: string;
}

export interface SelectionInfo {
  /** Plain text of the selection ('' if collapsed). */
  text: string;
  /** Id of the block containing the selection start, if known. */
  blockId?: string;
  /** Source text of that block. */
  blockSource?: string;
}

/** Messages pushed over the /ws websocket. */
export type ServerEvent =
  | { type: 'doc-changed'; version: string; source: 'editor' | 'external' | 'mcp' | 'review' }
  | { type: 'changes-updated' }
  | { type: 'bib-changed' }
  /** The document's QwriteSettings changed (GET /api/settings for the new values). */
  | { type: 'settings-changed' }
  /** The server's active document changed (File > Open/New/Save a copy/Close); reload everything. `path` is null when no document is open. */
  | { type: 'doc-switched'; path: string | null };

// ---------------------------------------------------------------------------
// File dialog (/api/fs/*)

export interface FsEntry {
  name: string;
  /** Absolute path. */
  path: string;
  kind: 'dir' | 'file';
}

export interface FsPlace {
  name: string;
  path: string;
}

export interface FsListResponse {
  /** Absolute folder listed ('' = the drives / filesystem root listing). */
  dir: string;
  /** Folder to go up to ('' = the drives listing on Windows; null = nowhere). */
  parent: string | null;
  /** Sub-folders first, then .qmd / .md files. */
  entries: FsEntry[];
  /** Sensible start locations. */
  places: FsPlace[];
}

export interface RecentDoc {
  path: string;
  name: string;
  openedAt: string;
}
