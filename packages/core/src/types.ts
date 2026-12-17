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
  /**
   * True when this is the user's own edit ("me"), false for anyone else (an AI,
   * an outside edit, or another human collaborator). Absent: derived from
   * authorKind ('human' = me), as before human collaborators existed.
   */
  self?: boolean;
}

/**
 * 'human' or 'ai'. A human is not necessarily the user: other people
 * committing to the repository are 'human' with `self: false`.
 */
export type AuthorKind = 'human' | 'ai';

/** True if a version / change / authorship range is the user's own (see Version.self). */
export function isSelf(x: { self?: boolean; authorKind: AuthorKind }): boolean {
  return x.self ?? x.authorKind === 'human';
}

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
  /**
   * Shas of the commits (versions) whose edits make up this change, oldest
   * first. Empty / absent when it comes only from uncommitted text. Used to
   * re-attribute a change ("Change author…").
   */
  shas?: string[];
  /** The user's own change (see Version.self). Tracking, folding, "Mine" and counts use this. */
  self?: boolean;
}

/** A run of the current text written by one author (word-level blame). */
export interface AuthorRange {
  start: number;
  end: number;
  author: string;
  authorKind: AuthorKind;
  self?: boolean;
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
  /** The human author's display name (their chosen name, else git's user.name). */
  user: string;
  /** Other names the user's earlier edits and comments carry (git's user.name when they chose another). */
  userAliases?: string[];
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

/** Lightweight per-save editor input counters (Phase 5 process transparency; no keystroke logging). */
export interface EditTelemetry {
  charsTyped?: number;
  charsPasted?: number;
  pasteCount?: number;
}

export interface SaveBlocksRequest {
  baseVersion: string;
  items: SaveItem[];
  /** Threads the editor created or changed since load (new comments). */
  threads?: Record<string, CommentThread>;
  /** Optional editor typing vs. paste counters for this save. */
  telemetry?: EditTelemetry;
}

export interface SaveTextRequest {
  baseVersion: string;
  text: string;
  /** Optional editor typing vs. paste counters for this save. */
  telemetry?: EditTelemetry;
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
  /**
   * Every author known in this document (the human first, then the others in
   * order of first appearance), with their stable colour. Covers the authors
   * of the changes and authorship ranges, comment authors, and authors seen
   * earlier (colours are persisted in `.qwrite/settings.json`).
   */
  authors?: AuthorInfo[];
}

/**
 * Who the text already in a file when QWrite started its history is credited to (statistics and the
 * authorship view): a file carries no author, so it is simply "Pre-existing". Not the user, not an AI.
 */
export const PRE_HISTORY_AUTHOR = 'Pre-existing';

/** Who a document's starting text is credited to when it was created from a template. */
export const TEMPLATE_AUTHOR = 'Template';

/** The template pseudo-author (also "Template: <title>", as documents created by earlier versions were credited). */
export function isTemplateAuthor(name: string | undefined): boolean {
  return !!name && (name === TEMPLATE_AUTHOR || name.startsWith(`${TEMPLATE_AUTHOR}: `));
}

/** GET /api/origin: the text that was in the file when QWrite started this document's history. */
export interface OriginResponse {
  /** The start version (side history root, `Qwrite-Start: true`); null when there is none (direct mode, or none yet). */
  sha: string | null;
  /** Prose words in it. */
  words: number;
  /** Who it is credited to (TEMPLATE_AUTHOR, the user for a blank new document, …); null: PRE_HISTORY_AUTHOR. */
  author: string | null;
  authorKind: AuthorKind | null;
}

/** Name of the neutral author an edit made outside qwrite is credited to (when nobody is known). */
export const OUTSIDE_EDIT_AUTHOR = 'Outside edit';

export interface AuthorInfo {
  /** Display name, as on changes (`Change.author`). */
  name: string;
  kind: AuthorKind;
  /** Handle used in comment markup for this name (`@claude-code`). */
  handle: string;
  /**
   * Colour slot: 'human' (blue), 'outside' (neutral, for OUTSIDE_EDIT_AUTHOR), 'prehistory' and
   * 'template' (neutral greys, for PRE_HISTORY_AUTHOR and TEMPLATE_AUTHOR),
   * or 'c0', 'c1', ... (the n-th author other than the user; the web palette wraps).
   */
  color: string;
  /** True for the user ("me"); human collaborators are kind 'human' with self false. */
  self?: boolean;
  /** Git email of this author, when known (for per-identity classification overrides). */
  email?: string;
}

/**
 * Body of POST /api/changes/:id/attribute (re-attribute that change: all the
 * commits it came from) and POST /api/attribute (re-attribute commits by sha).
 * Overrides are stored in `.qwrite/attribution.json`; git history is untouched.
 */
export interface AttributeRequest {
  /** New author name. Ignored when authorKind is 'human' (the human's git name is used). */
  author?: string;
  /** 'human' = "Me". Default 'ai'. */
  authorKind?: AuthorKind;
  /** POST /api/attribute: the commits to re-attribute. */
  shas?: string[];
  /** POST /api/changes/:id/attribute: the change as the client saw it (ids move as text is edited). */
  change?: Change;
  baseline?: string;
  /** Also make this the document's `outsideEditAuthor` from now on. */
  always?: boolean;
}

/** Optional structured reason when rejecting a tracked change. */
export const REJECT_REASONS = ['meaning', 'style', 'keep-original', 'not-now'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

/**
 * Optional body of POST /api/changes/:id/accept|reject: the change as the client
 * last saw it and the baseline it came from, so the server can find the same
 * change when its id has moved on (the text was edited since).
 */
export interface ChangeActionRequest {
  change?: Change;
  baseline?: string;
  /** Optional reason when rejecting a change. */
  reason?: RejectReason;
  /** Optional short free-text note when rejecting a change. */
  note?: string;
}

/** Accept / reject a group of changes (e.g. those inside the selection), each as the client saw it. */
export interface ChangeGroupRequest {
  changes: Change[];
  baseline?: string;
  reason?: RejectReason;
  note?: string;
}

/** Per-document settings (`.qwrite/settings.json` beside the document). */
export interface QwriteSettings {
  /**
   * Track the human's own edits as pending changes. When false (default) the
   * human's edits are still committed to git but folded into the reviewed
   * baseline as they are saved, so only AI changes await review.
   */
  trackHuman: boolean;
  /**
   * Who an edit made outside qwrite (the file watcher sees text the server did
   * not write, and HEAD does not already hold it) is credited to:
   *  - 'ask' (default): the neutral OUTSIDE_EDIT_AUTHOR, and the web app asks
   *    who made it (an `outside-edit` event);
   *  - 'me': the human (so it follows trackHuman: folded into the baseline when off);
   *  - any other text: an AI author of that name, e.g. 'Claude Code', 'Cursor'.
   */
  outsideEditAuthor: string;
  /**
   * Read-only (PATCH rejects it): colour slot per non-human author name, by
   * order of first appearance in this document, so colours never shuffle.
   */
  authorColors: Record<string, number>;
  /**
   * Where qwrite records each version of the document:
   *  - 'side' (default): on a private ref (`refs/qwrite/work/<doc>/<branch>`),
   *    never on the checked-out branch; the user commits with "Commit to branch".
   *  - 'direct': every save is a commit on the checked-out branch (the old behaviour).
   */
  historyMode: HistoryMode;
  /**
   * `.qwrite/` beside the document: 'commit' (default) includes its files in
   * "Commit to branch" commits; 'ignore' lists `.qwrite/` in `.git/info/exclude`.
   */
  companionFiles: CompanionFiles;
  /** Sync also pushes / fetches this document's review refs (pending changes travel). Default false. */
  syncReviewState: boolean;
  /** Fetch from the remote in the background every few minutes. Default false. */
  backgroundFetch: boolean;
  /** Automatically commit and sync changes in the background when idle. Default false. */
  autoSync: boolean;
  /**
   * Per-identity classification overrides: key is a git email (lower case) or,
   * for identities without one, a name; value 'ai' or 'human'.
   */
  authorKinds: Record<string, AuthorKind>;
}

export type HistoryMode = 'side' | 'direct';
export type CompanionFiles = 'commit' | 'ignore';

// ---------------------------------------------------------------------------
// Code execution (/api/code). Quarto runs a document's code chunks when it renders; QWrite only
// decides whether a render may run them and with which interpreter. Kept on this computer only
// (inside the git dir), never in the committed settings: a cloned document must not be able to
// switch on code execution or point it at an interpreter.

export type CodeLanguage = 'python' | 'r';

export interface CodeSettings {
  /** Python for Jupyter chunks: an executable or an environment folder. null: Quarto's own choice. */
  python: string | null;
  /** R for knitr chunks: Rscript or R's bin folder. null: Quarto's own choice. */
  r: string | null;
  /** Exports and proofs run the document's code. Default false (safe-by-default until the document is trusted). */
  exportRunsCode: boolean;
  /** The MCP render check (check_render) runs the document's code. Default false. */
  agentRunsCode: boolean;
}

export interface CodeInfo {
  /** Languages of the chunks Quarto would execute, in order of first appearance, e.g. ['python']. */
  languages: string[];
  /** Number of executable chunks. */
  chunks: number;
  /** Number of inline expressions (`` `{python} x` ``, `` `r x` ``). */
  inline: number;
  /** The engine Quarto would use, or null when the document has no code to run. */
  engine: 'knitr' | 'jupyter' | 'julia' | 'markdown' | null;
  /** Why the document itself turns execution off (`engine: markdown`, `execute: eval: false`...), or null. */
  disabledByDocument: string | null;
  /** The interpreter setting that applies to this document's engine, if any. */
  interpreter: CodeLanguage | null;
  /** Custom Quarto filters declared in front matter (run even with `--no-execute`). */
  customFilters?: string[];
  settings: CodeSettings;
}

export interface InterpreterCheck {
  ok: boolean;
  language: CodeLanguage;
  /** The executable that was run (resolved from the setting, or found on PATH). */
  executable: string | null;
  /** e.g. "Python 3.12.9" or "R version 4.4.1 (2024-06-14)". */
  version?: string;
  /** What is missing or wrong, or a confirmation. */
  message: string;
}

// ---------------------------------------------------------------------------
// External tools & AI client setup (/api/tools, /api/ai-clients)

export interface ToolsStatus {
  quarto: {
    found: boolean;
    path: string | null;
    version: string | null;
    source: 'env' | 'setting' | 'path' | 'standard' | 'rstudio' | 'positron' | null;
    /** User-chosen path saved in ~/.qwrite/tools.json, or null for automatic discovery. */
    configured: string | null;
  };
  git: {
    found: boolean;
    path: string | null;
    bundled: boolean;
  };
}

export interface GitRemoteStatus {
  connected: boolean;
  source: 'token' | 'gh' | 'helper' | null;
  host: string;
  account: string | null;
  helper: string | null;
  /** True when interactive browser sign-in is available via GitHub CLI (`gh`) or Git Credential Manager. */
  canBrowserLogin?: boolean;
  browserLoginVia?: 'gh' | 'gcm' | null;
}

export type AiClientId = 'claude-code' | 'claude-desktop' | 'cursor' | 'antigravity' | 'codex' | 'gemini-cli';

export interface AiClientInfo {
  id: AiClientId;
  name: string;
  /** Detected as installed on this computer. */
  detected: boolean;
  /** Already appears to have `qwrite` configured. */
  connected: boolean;
  /** Whether one-click Connect is supported for this client. */
  canConnect: boolean;
  /** Human-readable config location or CLI command hint. */
  detail: string;
  /** Copy-pasteable CLI command (when applicable). */
  command?: string;
  /** Copy-pasteable JSON/TOML config snippet. */
  snippet?: string;
  /** Short note shown after connecting (e.g. "Restart Claude Desktop to pick up the change"). */
  restartNote?: string;
}

export interface AiClientsResponse {
  /** The MCP stdio command this QWrite instance exposes (`QWrite.exe` or `node`). */
  mcpCommand: string;
  mcpArgs: string[];
  /** Streamable HTTP MCP URL for the running app. */
  mcpUrl: string;
  clients: AiClientInfo[];
}

// ---------------------------------------------------------------------------
// Repository (/api/git/*)

export interface RepoStatus {
  /** Checked-out branch name, null when HEAD is detached (or the repo has no commits yet, see `unborn`). */
  branch: string | null;
  detached: boolean;
  unborn: boolean;
  /** Upstream of the branch, e.g. 'origin/main', or null. */
  upstream: string | null;
  /** Remote of the upstream (or the only remote), null when there is none. */
  remote: string | null;
  remotes: string[];
  /** Commits to send / to receive, from the last fetch. */
  ahead: number;
  behind: number;
  /** ISO time of the last fetch qwrite did, null if none this session. */
  lastFetch: string | null;
  /** The document relative to the branch's last commit. */
  doc: 'committed' | 'uncommitted' | 'untracked';
  /** Files "Commit to branch" would include (repo-relative), when they differ from HEAD. */
  changedFiles: string[];
  /** Lines added / removed in those files relative to HEAD (untracked files count as all added). */
  linesAdded: number;
  linesRemoved: number;
  historyMode: HistoryMode;
  /** A merge, rebase or similar is in progress in the repository (qwrite will not sync). */
  operation: string | null;
  /** Document path relative to the repository root. */
  docPath: string;
  /** Whether opt-in Auto-sync is enabled for this document. */
  autoSync?: boolean;
  /** Current Auto-sync runtime state. */
  autoSyncState?: AutoSyncState;
  /** Last Auto-sync error message, if any (cleared on next successful sync). */
  autoSyncError?: string | null;
  /** Pending word/block-level sync conflicts awaiting resolution in the review pane. */
  pendingConflict?: PendingSyncConflict | null;
}

export type AutoSyncState = 'off' | 'idle' | 'pending' | 'syncing' | 'paused-conflict' | 'error';

export type ConflictChoice = 'ours' | 'theirs';

/** One conflicting region produced by `mergeQmd3`. */
export interface MergeConflictSpan {
  /** Stable id within this merge (e.g. 'c0', 'c1'). */
  id: string;
  /** Character range in the merged text (which initially holds `ours`). */
  start: number;
  end: number;
  /** Common ancestor text for this span. */
  base: string;
  /** Local ("ours") text for this span. */
  ours: string;
  /** Remote ("theirs") text for this span. */
  theirs: string;
  /** Short surrounding context before the span. */
  before: string;
  /** Short surrounding context after the span. */
  after: string;
  /** Block kind where the conflict occurred. */
  blockKind: BlockKind | 'mixed';
  /** User's chosen resolution, if already picked. */
  choice?: ConflictChoice;
}

export interface QmdMergeResult {
  /** Merged document text (holds `ours` at any conflicting spans). */
  text: string;
  conflicts: MergeConflictSpan[];
}

/** Sync conflict persisted while waiting for the user to choose Keep yours / Use theirs. */
export interface PendingSyncConflict {
  /** Remote tracking branch being merged (e.g. 'origin/main'). */
  upstream: string;
  /** Local HEAD commit SHA when conflict was detected. */
  oursSha: string;
  /** Remote upstream commit SHA when conflict was detected. */
  theirsSha: string;
  /** Merge-base commit SHA. */
  baseSha: string;
  /** Remote commit author name for display (e.g. 'Alice'). */
  theirsAuthor: string;
  /** ISO timestamp when detected. */
  createdAt: string;
  /** Conflicting spans in the document. */
  spans: MergeConflictSpan[];
}

export interface CommitDraft {
  /** Suggested message, from the rationales of the edits since the last branch commit. */
  message: string;
  files: string[];
}

export interface CommitResult {
  sha: string;
  files: string[];
  status: RepoStatus;
}

export type SyncErrorCode =
  | 'uncommitted'
  | 'no-remote'
  | 'no-upstream'
  | 'detached'
  | 'operation'
  | 'auth'
  | 'timeout'
  | 'network'
  | 'conflict'
  | 'dirty'
  | 'rejected'
  | 'busy'
  | 'git';

export interface SyncResult {
  ok: boolean;
  /** Set when ok is false. */
  code?: SyncErrorCode;
  /** Plain-language summary for the user. */
  message: string;
  integrated: 'none' | 'fast-forward' | 'merge';
  pushed: boolean;
  /** Commits received that changed the document. */
  incoming: number;
  warnings: string[];
  /** git's own output, for the details view on failure. */
  details?: string;
  status: RepoStatus;
}

export interface CloneRequest {
  url: string;
  /** Existing folder to clone into (a new sub-folder is created). */
  parent: string;
  /** Name of the new folder (default: from the URL). */
  name?: string;
}

/** An identity that has edited the document, for classification overrides. */
export interface GitIdentity {
  name: string;
  email: string;
  kind: AuthorKind;
  self: boolean;
  /** The override in QwriteSettings.authorKinds, if any. */
  override?: AuthorKind;
}

export interface BibEntry {
  /** Citation key. */
  id: string;
  /** CSL-JSON fields as produced by `pandoc -f bibtex -t csljson`. */
  [field: string]: unknown;
}

/** A Zotero library qwrite can search: the user's own (`users/<id>`) or a group (`groups/<id>`). */
export interface ZoteroLibrary {
  id: string;
  name: string;
  /** Items in the local search index. */
  items: number;
}

export interface ZoteroStatus {
  connected: boolean;
  /** `web`: api.zotero.org with an API key; `local`: the Zotero desktop app on this computer. */
  source?: 'web' | 'local';
  /** Zotero user name (web). */
  account?: string;
  libraries: ZoteroLibrary[];
  /** ISO time of the last successful sync. */
  lastSync?: string;
  syncing: boolean;
  /** The last sync's error, if it failed. */
  error?: string;
  /** The API key may write to the user's library (web only). */
  canWrite?: boolean;
  /** References added from Crossref / a DOI / BibTeX are also saved to Zotero. */
  saveNew?: boolean;
  /** The collection they go into. */
  saveCollection?: { key: string; name: string };
}

/** A Zotero item matching a search. */
export interface ZoteroHit {
  /** `users/123/items/ABCD1234` (library + item key): what the import takes. */
  id: string;
  library: string;
  title: string;
  /** Family names, e.g. "Smith & Jones" or "Smith et al.". */
  authors: string;
  year: string;
  container: string;
  doi: string;
  /** The item's own citation key (Better BibTeX, or Zotero's Citation Key field), if any. */
  citationKey?: string;
  /** Key of the entry already imported into this document's bibliography, if any. */
  inBib?: string;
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

export type ExportFormat = 'pdf' | 'docx' | 'html' | 'pptx';

/** One paragraph style of a Word reference document, resolved through `basedOn` and the document defaults. */
export interface RefDocParagraphStyle {
  /** Font family name (theme fonts resolved), or null when the document does not say. */
  font: string | null;
  sizePt: number;
  bold: boolean;
  italic: boolean;
  /** `#rrggbb`, or null for automatic (black). */
  color: string | null;
  spaceBeforePt: number;
  spaceAfterPt: number;
  /** Unitless line height for "multiple" spacing, or null when the line spacing is exact/at-least (see lineExactPt). */
  lineMultiple: number | null;
  lineExactPt: number | null;
  align: 'left' | 'center' | 'right' | 'justify';
  firstLineIndentPt: number;
}

/** What qwrite's Word preview takes from the document's `reference-doc:`. Lengths in mm unless named. */
export interface ReferenceDocStyle {
  paper: { widthMm: number; heightMm: number; landscape: boolean };
  margins: { top: number; right: number; bottom: number; left: number };
  /** Body Text (pandoc's paragraph style). */
  body: RefDocParagraphStyle;
  /** Heading 1-6. */
  headings: RefDocParagraphStyle[];
  title: RefDocParagraphStyle;
  caption: RefDocParagraphStyle;
  /** Text size set by the "Table" table style (Pandoc's table style), or null when it sets none. */
  tableSizePt: number | null;
  /** Line spacing of table cell text (Pandoc's "Compact" paragraph style), as for body styles. */
  tableLineMultiple: number | null;
  tableLineExactPt: number | null;
  /** Space above and below cell text from the "Table" style's cell margins, in pt (null when unset). */
  tablePadTopPt: number | null;
  tablePadBottomPt: number | null;
}

export interface ReferenceDocResponse {
  /** The `reference-doc:` value from the front matter (format.docx first, then top level), or null when unset. */
  path: string | null;
  style: ReferenceDocStyle | null;
  /** Why the file could not be read, when it is set but unusable. */
  error?: string;
}

// ---------------------------------------------------------------------------
// Templates (`_extensions/<name>/qwrite-template.yml`; see core/src/template.ts and docs/ARCHITECTURE.md)

export interface TemplateHeadingLevel {
  bold: boolean;
  italic: boolean;
  beforePt: number;
  afterPt: number;
}

/** Left / centre / right text; may hold {page}, {pages}, {title}, {author}. Empty strings for none. */
export interface TemplateHeaderFooter {
  left: string;
  center: string;
  right: string;
}

export type TableBorders = 'booktabs' | 'grid' | 'horizontal' | 'borderless';

/** A normalised template spec: every field present, lengths in points (paper in mm). */
export interface TemplateSpec {
  name: string;
  title: string;
  description: string;
  page: {
    paper: string;
    widthMm: number;
    heightMm: number;
    landscape: boolean;
    margins: { top: number; right: number; bottom: number; left: number };
  };
  fonts: { body: string; heading: string; mono: string };
  sizes: {
    body: number;
    title: number;
    subtitle: number;
    h1: number;
    h2: number;
    h3: number;
    h4: number;
    h5: number;
    h6: number;
    caption: number;
    table: number;
    footnote: number;
    tableNote: number;
    abstract: number;
    headerFooter: number;
  };
  spacing: {
    /** Line spacing as a multiple of single spacing (null when exact: lineExactPt). */
    line: number | null;
    lineExactPt: number | null;
    beforePt: number;
    afterPt: number;
    /** First-line indent (0 = none; the first paragraph after a heading is never indented). */
    indentPt: number;
    /** Table cell line spacing, a multiple of single. */
    tableLine: number;
    /** Space above and below table cell text. */
    tablePaddingPt: number;
  };
  justify: boolean;
  headings: { numbered: boolean; levels: TemplateHeadingLevel[] };
  captions: { table: 'above' | 'below'; figure: 'above' | 'below'; label: 'plain' | 'bold' | 'italic'; separator: string | null };
  tables: { borders: TableBorders };
  colors: { heading: string; link: string };
  header: TemplateHeaderFooter;
  footer: TemplateHeaderFooter;
  /** The cover page drawn for a `::: {.cover}` div; null when the spec has no `cover:` section. */
  cover: TemplateCover | null;
  /** What the template makes: a paged document, or a slide deck (`kind: slides`; docs/SLIDES_PLAN.md). */
  kind: 'document' | 'slides';
  /** A deck's slide settings; null for a document. For a deck, `page` holds the slide size (1 pt = 1 Reveal.js px) and its margins the slide padding. */
  slides: TemplateSlides | null;
}

export type SlideAspect = '16:9' | '4:3' | '16:10';
export const SLIDE_TRANSITIONS = ['none', 'fade', 'slide', 'convex', 'concave', 'zoom'] as const;
export type SlideTransition = (typeof SLIDE_TRANSITIONS)[number];
export const SECTION_ALIGNS = ['top', 'middle', 'bottom'] as const;
export type SectionAlign = (typeof SECTION_ALIGNS)[number];

export interface TemplateSlides {
  aspect: SlideAspect;
  /** Slide size: Reveal.js `width` / `height` (px), and the page size in points. */
  widthPx: number;
  heightPx: number;
  slideNumber: boolean;
  /** Text at the foot of every slide ('' for none); may hold `{{< meta title >}}`. */
  footer: string;
  /** A picture in the corner of every slide (path relative to the document), or null. */
  logo: string | null;
  transition: SlideTransition;
  /** Lists build one item at a time. */
  incremental: boolean;
  /** Slide background and text colours ('#RRGGBB'), or null for white and near-black. */
  background: string | null;
  color: string | null;
  /** Vertical position of section-header slides (`#` headings above `slide-level`). */
  sectionAlign: SectionAlign;
  titleSlide: { background: string | null; color: string | null; image: string | null };
}

/**
 * A cover page: the first page of a document whose text starts with a `::: {.cover}` div. The div's
 * picture (if any) is placed as `image` says; its text sits `topPt` below the top edge of the page, in
 * `color`, over `background`. `[text]{.cover-title}` / `.cover-subtitle` / `.cover-note` paragraphs get
 * the sizes. The cover page has no header or footer.
 */
export type CoverImage = 'full-bleed' | 'page-width' | 'full-width';

export interface TemplateCover {
  /** `full-bleed`: the picture fills the whole page behind the text; `full-width`: it spans the text width above the text; `page-width`: it spans the whole page, edge to edge, above the text. */
  image: CoverImage;
  /** Page colour of the cover only ('#RRGGBB'), or null for none. */
  background: string | null;
  /** Colour of the cover's text ('#RRGGBB'), or null for the template's text and heading colours. */
  color: string | null;
  align: 'left' | 'center' | 'right';
  /** From the top edge of the page to the cover's first line (points). */
  topPt: number;
  sizes: { title: number; subtitle: number; note: number };
}

/** A part of a document's front that a template can bring. */
export type TemplatePart = 'cover' | 'title-block' | 'imprint' | 'contents';

/** File > Apply template: the styles; also the cover, title block, imprint and contents; or all the text. */
export type ApplyTemplateMode = 'styles' | 'front' | 'all';

/** A picture kept updated from `original`, whose copy (`path`, relative to the document) was edited by hand. */
export interface PictureConflict {
  path: string;
  original: string;
}

/** `POST /api/template/apply`. */
export interface ApplyTemplateResponse extends SaveResponse {
  title: string;
  /** Where the old text was saved (null for styles only). */
  backup: string | null;
}

/** A template qwrite can see: in the document's project (`_extensions/`) or bundled with qwrite. */
export interface TemplateInfo {
  name: string;
  title: string;
  description: string;
  /** A slide deck template (`kind: slides`) or a document one. */
  kind: 'document' | 'slides';
  /** In the document's folder (or above), in My templates (`~/.qwrite/templates`) or bundled with qwrite. */
  source: 'project' | 'library' | 'bundled';
  /** Folder holding qwrite-template.yml (absolute). */
  dir: string;
  /** The template has a starter document (`template.qmd`) for File > New from template. */
  starter?: boolean;
  /** It has a picture of its first page, served by `GET /api/template/thumbnail?name=&dir=`. */
  thumb?: boolean;
  /** The picture is being drawn: ask again. */
  thumbPending?: boolean;
  /** What its starter document begins with (File > Apply template offers these). */
  parts?: TemplatePart[];
  /** Paper ratio and look, for the template card: from the spec. */
  card?: { widthMm: number; heightMm: number; cover: TemplateCover | null; headingColor: string; headingFont: string; bodyFont: string };
}

/** `GET /api/template`: the templates the document's `format:` names use, and what is available. */
export interface TemplateResponse {
  /** Templates used by the document's formats (`<name>-docx` etc.), with their parsed specs. */
  used: Array<{
    name: string;
    /** The document's format keys that use it, e.g. ["jqas-docx", "jqas-typst"]. */
    formats: string[];
    dir: string;
    spec: TemplateSpec;
    errors: string[];
    warnings: string[];
    /** The generated files are missing or older than the spec. */
    stale: boolean;
    /** The template the styles came from, and whether they were changed since (null: unknown). */
    basedOn: { name: string; title: string; modified: boolean } | null;
    /** Other documents in the folder that use the same styles (never for a document folder's own `qwrite` styles). */
    sharedWith: string[];
  }>;
  /** Format names of the form `<name>-docx` whose template has no qwrite-template.yml (plain Quarto extensions or missing). */
  missing: string[];
  available: TemplateInfo[];
}

/** `GET /api/template/spec?name=`: a project template's spec file, for the template editor. */
export interface TemplateSpecFile {
  name: string;
  /** Folder holding qwrite-template.yml (absolute). */
  dir: string;
  /** The parsed YAML (as written: lengths keep their units). Null when the file is not valid YAML. */
  raw: Record<string, unknown> | null;
  /** The file's text. */
  text: string;
  errors: string[];
  warnings: string[];
}

/** `GET /api/fonts`: font family names the renderers can find on this computer. */
export interface FontsResponse {
  fonts: string[];
  /** typst: from Quarto's Typst (`quarto typst fonts`); system: the operating system's list; none: no list. */
  source: 'typst' | 'system' | 'none';
}

export interface TemplateGenerateResult {
  name: string;
  dir: string;
  /** Files written, relative to `dir`. */
  written: string[];
  warnings: string[];
}

export interface ExportRequest {
  format: ExportFormat;
  /** docx only: write pending changes as Word tracked changes and comments. */
  trackChanges?: boolean;
  /** Run the document's code. Default: the `exportRunsCode` code setting. */
  execute?: boolean;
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
  /** A local image the document references changed on disk; `path` is as written in the document (relative to its folder). */
  | { type: 'asset-changed'; path: string; mtime: number }
  /** The document's QwriteSettings changed (GET /api/settings for the new values). */
  | { type: 'settings-changed' }
  /**
   * An edit made outside qwrite was committed as OUTSIDE_EDIT_AUTHOR (setting
   * outsideEditAuthor = 'ask'): the web app asks who made it and re-attributes
   * `sha` with POST /api/attribute.
   */
  | { type: 'outside-edit'; sha: string; author: string; version: string }
  /** The server's active document changed (File > Open/New/Save a copy/Close); reload everything. `path` is null when no document is open. */
  | { type: 'doc-switched'; path: string | null }
  /** Repository state changed (branch switched, commit, fetch, sync): GET /api/git/status. */
  | { type: 'repo-changed' }
  /** A linked picture's original changed, and so did the document's copy: GET /api/picture/conflicts. */
  | { type: 'picture-conflict' }
  /** Writing memory or its proposals changed: GET /api/memory. */
  | { type: 'memory-changed' }
  /** An in-app AI CLI run started, updated, or finished. */
  | { type: 'ai-run-updated'; run: AiRunStatus }
  /** Machine-level AI runner / profile settings changed. */
  | { type: 'ai-config-changed' };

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
  /** `GET /api/fs/recent`: the name to list it by: its own folder's when it has one (a document is a folder), else its file's. */
  label?: string;
  /** `GET /api/fs/recent`: the folder that holds it (the parent of its own folder, else of its file). */
  where?: string;
}

/** A recent document as a gallery card (`GET /api/fs/recent-cards`): read from its front matter. */
export interface RecentCard extends RecentDoc {
  title: string | null;
  subtitle: string | null;
  /** Authors' names, joined. */
  author: string | null;
  /** The qwrite template its formats use (`report` for `report-docx`), and that template's title. */
  template: string | null;
  templateTitle: string | null;
  /** A slide deck (its template is `kind: slides`, or its first format is a slide format) or a document. */
  kind: 'document' | 'slides';
  /** Its picture (`GET /api/fs/recent-thumb?path=&template=`): its first page, else its template's. Changes when the picture does; null: none. */
  thumb: string | null;
  /** A picture of its first page is being drawn: ask again. */
  thumbPending: boolean;
  /** Where it is, for reading: its folder when it has one of its own, else the file. The home folder is left out. */
  place: string;
  /** Last modified (ISO). */
  modified: string;
  words: number;
}

// ---------------------------------------------------------------------------
// Writing memory (/api/memory, MCP get_memory / propose_memory_update; docs/WRITING_MEMORY.md)

/**
 * Where a memory lives. Precedence where rules conflict: project, then template (venue), then user.
 *  - user: `~/.qwrite/memory/` (the author's own voice and preferences; never shared)
 *  - template: `<template dir>/memory/` (a venue's house style; travels with the template)
 *  - project: `<document folder>/.qwrite/memory/` (shared with collaborators through the repo)
 */
export type MemoryScope = 'user' | 'template' | 'project';
export const MEMORY_SCOPES: readonly MemoryScope[] = ['project', 'template', 'user'];

export type MemoryKind = 'mechanics' | 'voice' | 'structure' | 'terminology' | 'dislike' | 'other';
export const MEMORY_KINDS: readonly MemoryKind[] = ['mechanics', 'voice', 'structure', 'terminology', 'dislike', 'other'];

/** Tags on a memory (where it applies) or on a document (what it is). Lower-case slugs, e.g. genre ["journal-article"]. */
export interface MemoryTags {
  genre: string[];
  venue: string[];
  audience: string[];
}
export const MEMORY_TAG_KEYS: ReadonlyArray<keyof MemoryTags> = ['genre', 'venue', 'audience'];

/** One fact, stored as `<name>.md` with YAML front matter. */
export interface MemoryEntry {
  scope: MemoryScope;
  /** For scope 'template': the template's name. */
  template?: string;
  /** File name without `.md`: a lower-case slug, unique within its store. */
  name: string;
  kind: MemoryKind;
  appliesTo: MemoryTags;
  /** Where the fact came from: `sample:<id>`, `review:<date>#<change>`, `comment:<id>`, free text. */
  evidence: string[];
  /** Markdown body: the rule, with quoted examples for voice. */
  text: string;
  updated?: string;
}

/** A change to memory an agent proposed, waiting for the author (stored under `<store>/proposed/`). */
export interface MemoryProposal {
  id: string;
  action: 'set' | 'delete';
  entry: MemoryEntry;
  /** The current entry this replaces or deletes (null: a new memory). */
  current: MemoryEntry | null;
  rationale: string;
  proposedBy: string;
  proposedAt: string;
}

/** A memory store the open document (or the user, with none open) can read and write. */
export interface MemoryStoreInfo {
  scope: MemoryScope;
  template?: string;
  dir: string;
}

/** `GET /api/memory`. */
export interface MemoryResponse {
  /** The open document's tags (template `memory:` plus front matter `qwrite:`), or null with no document. */
  docTags: MemoryTags | null;
  stores: MemoryStoreInfo[];
  entries: MemoryEntry[];
  /** By `<store>/<name>` (`user/x`, `template:jqas/x`, `project/x`): whether the entry applies to the open document. */
  applies: Record<string, boolean>;
  proposals: MemoryProposal[];
}

// Document statistics (GET /api/stats): the shapes live with the code that computes them.
export type { StatsResponse, StatsAuthor, StatsIntegrity, DocumentStats, SectionStats, ReadabilityStats, AuthorContribution, HistoryStats } from './stats.js';

// ---------------------------------------------------------------------------
// In-app AI runner, Quick Prompts, telemetry & consolidation (docs/AI_PLAN.md)

export type AiRunnerMode = 'cli' | 'api';
export type AiRunnerKind = 'cli' | 'api';
export type AiCliRunnerId = 'claude-code' | 'gemini-cli' | 'codex' | 'custom';
export type AiApiRunnerId = 'anthropic-api' | 'openai-api' | 'gemini-api' | 'openrouter' | 'ollama';
export type AiRunnerId = AiCliRunnerId | AiApiRunnerId;
export type AiTaskKind = 'assistant' | 'copyedit' | 'rewrite' | 'first-draft' | 'consolidation' | 'comments' | 'custom';
export type AiScope = 'selection' | 'section' | 'document';
export type QuickPromptIcon = 'sparkles' | 'pen' | 'file-plus' | 'message' | 'book' | 'wand';

export type AiModelTierId = 'default' | 'small' | 'medium' | 'large';
export type AiCustomizableTierId = Exclude<AiModelTierId, 'default'>;
export type AiEffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface AiTierBinding {
  /** Model alias (e.g. "sonnet") or exact version ID (e.g. "claude-sonnet-4-6"). Empty = CLI's own default. */
  model?: string;
  /** Thinking / reasoning effort passed to CLIs that support it. */
  effort?: AiEffortLevel;
  /** Optional extra CLI flags appended to the runner invocation. */
  extraArgs?: string;
}

export type AiRunnerTierMap = Record<AiCustomizableTierId, AiTierBinding>;

export interface AiModelOption {
  id: string;
  label: string;
}

export interface AiProfile {
  runner: AiRunnerId;
  tier?: AiModelTierId;
  model?: string;
  effort?: AiEffortLevel;
  extraArgs?: string;
  customCommand?: string;
}

export interface QuickPrompt {
  id: string;
  label: string;
  description: string;
  icon: QuickPromptIcon;
  builtIn?: boolean;
  /** Whether this quick action uses the global Document / Section / Selection scope. */
  usesScope: boolean;
  /** Optional author attribution passed to propose_edit (e.g. "Copyeditor"). */
  author?: string;
  /** Model tier ('default' | 'small' | 'medium' | 'large') resolved against the active CLI agent's tier bindings. */
  tier: AiModelTierId;
  /** Legacy / resolved per-agent model map kept in sync for backward compatibility. */
  models: Partial<Record<AiRunnerId, string>>;
  /** Editable prompt template. Supports {{doc}}, {{scope}}, {{section}}, {{selection}}, {{purpose}}, {{links}}. */
  prompt: string;
  /** Optional keyboard shortcut (e.g. "Ctrl+Alt+C"). */
  shortcut?: string;
  /** Optional auto-run on idle (used by copyedit). */
  autoRun?: boolean;
  /** Idle seconds before autoRun triggers. */
  autoIdleSec?: number;
}

export interface AiConnectionCheck {
  runner: AiRunnerId;
  ok: boolean;
  model?: string;
  checkedAt: string;
  message: string;
}

export interface AiApiProviderConfig {
  /** Optional custom API base URL (e.g. Ollama `http://127.0.0.1:11434/v1` or LM Studio / proxy). */
  baseUrl?: string;
}

export interface AiConfig {
  /** Preferred / default AI agent used by the right-pane AI tab and shown on the start screen. */
  defaultRunner: AiRunnerId;
  /** Per-agent Small / Medium / Large tier bindings (model, thinking effort, optional extra CLI flags). */
  runnerTiers: Partial<Record<AiRunnerId, AiRunnerTierMap>>;
  /** Non-secret per-provider API settings (such as custom base URLs; API keys live in ~/.qwrite/ai-keys.json). */
  apiProviders?: Partial<Record<AiApiRunnerId, AiApiProviderConfig>>;
  /** Selected tier for the free-text Prompt box ('default' | 'small' | 'medium' | 'large'). */
  promptTier: AiModelTierId;
  /** Legacy / resolved per-agent model used for the free-text Prompt box. */
  promptModels: Partial<Record<AiRunnerId, string>>;
  /** Command template when `custom` runner is selected. */
  customCommand?: string;
  /** Off by default: enables `report_gap` MCP tool and `~/.qwrite/usage.jsonl` logging. */
  telemetryEnabled: boolean;
  /** Built-in and user-created Quick Actions shown in the AI tab and editor context menu. */
  quickPrompts: QuickPrompt[];
  /** Legacy / convenience mirror of copyedit's autoRun & idle seconds. */
  autoCopyedit: boolean;
  autoCopyeditIdleSec: number;
  /** Legacy per-task profiles kept in sync for backward compatibility. */
  profiles: {
    assistant: AiProfile;
    copyedit: AiProfile;
    comments: AiProfile;
    consolidation: AiProfile;
  };
}

export interface AiRunnerInfo {
  id: AiRunnerId;
  name: string;
  kind: AiRunnerKind;
  available: boolean;
  /** True when QWrite's MCP server is already configured in this client (always true for direct API runners). */
  mcpConnected: boolean;
  executable: string | null;
  /** Suggested model preset ids for this runner (used as combobox suggestions, never a closed list). */
  models: string[];
  /** Suggested model presets with user-facing labels. */
  modelOptions: AiModelOption[];
  /** True when this runner supports passing a thinking / reasoning effort level. */
  supportsEffort?: boolean;
  /** True when this API runner requires an API key to run (false for Ollama / local models & CLI runners). */
  requiresApiKey?: boolean;
  /** True when an API key is configured (either saved locally or via environment variable). */
  hasApiKey?: boolean;
  /** Masked hint for a configured API key (never the raw secret). */
  apiKeyHint?: string;
  /** Where the active API key comes from, if any. */
  apiKeySource?: 'stored' | 'env' | 'none';
  /** Environment variable name checked as a fallback for this API provider. */
  envVar?: string;
  /** Default API base URL (shown as placeholder when customising endpoint). */
  defaultBaseUrl?: string;
  /** True when the user may configure a custom base URL (e.g. Ollama, LM Studio, proxies). */
  supportsBaseUrl?: boolean;
  defaultModelHint?: string;
  cheapModelHint?: string;
}

export interface AiPromptResponse {
  prompt: string;
}

export interface AiRunRequest {
  task?: AiTaskKind;
  /** Run a configured built-in or custom Quick Action by id. */
  quickPromptId?: string;
  prompt?: string;
  scope?: AiScope;
  section?: string;
  runner?: AiRunnerId;
  tier?: AiModelTierId;
  model?: string;
  effort?: AiEffortLevel;
  /** Auto-copyedit: restrict copyediting strictly to blocks changed since the last copyedit pass. */
  changedOnly?: boolean;
  /** Active cursor block id to avoid editing while the user is typing inside it. */
  activeBlockId?: string;
}

export interface AiRunUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  toolCalls: number;
}

export interface AiRunStatus {
  id: string;
  task: AiTaskKind;
  quickPromptId?: string;
  label?: string;
  runner: AiRunnerId;
  tier?: AiModelTierId;
  model?: string;
  effort?: AiEffortLevel;
  scope?: AiScope;
  state: 'running' | 'done' | 'error' | 'cancelled';
  startedAt: string;
  finishedAt?: string;
  summary?: string;
  output?: string;
  activity?: string;
  error?: string;
  usage?: AiRunUsage;
}

export interface AiConfigResponse {
  mode: AiRunnerMode;
  config: AiConfig;
  runners: AiRunnerInfo[];
  activeRun: AiRunStatus | null;
  lastRun: AiRunStatus | null;
  connectionChecks: Partial<Record<AiRunnerId, AiConnectionCheck>>;
}

export interface ConsolidationStatus {
  due: boolean;
  newReviews: number;
  newRejections: number;
  newRewrites: number;
  lastConsolidatedAt: string | null;
  thresholdReviews: number;
  thresholdSignals: number;
}

// ---------------------------------------------------------------------------
// Clean publishing to a separate public repository (docs/AI_PLAN.md, Phase 5)

export interface CleanPublishRequest {
  /** Remote name (e.g. "public") or repository URL / local path. */
  target: string;
  /** Branch name on the target repository (default: "publish"). */
  branch?: string;
  /** Release commit message. */
  message?: string;
}

export interface CleanPublishResult {
  ok: boolean;
  commit?: string;
  branch: string;
  target: string;
  files: string[];
  message: string;
  details?: string;
}
