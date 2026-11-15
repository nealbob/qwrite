# qwrite architecture

qwrite is a local-first, Word-like editor for single Quarto (`.qmd`) documents,
built for co-writing with AI agents. `qwrite paper.qmd` starts a local server
and opens a browser tab.

## Principles

1. **The file is the truth.** The `.qmd` on disk, in git, is the only document
   state. Comments live in it as CriticMarkup. Tracked changes are *derived*
   from git and never written into the file.
2. **Minimal diffs.** Editing one word changes one line on disk. Untouched
   blocks are written back byte-for-byte.
3. **AI is a client, not a feature.** Agents use the MCP server or edit the
   file directly; the app has no model calls of its own.
4. **Lean on Pandoc and Quarto.** Pandoc parses, serialises and formats
   citations; Quarto exports. We do not reimplement either.
5. **Permissive licences only** (MIT, Apache-2.0, BSD, ISC) for everything we
   link. Pandoc and Quarto are GPL but are only ever invoked as external
   programs. `citeproc-js` is *not* permitted (CPAL/AGPL): citations are
   formatted by `pandoc --citeproc` on the server.

## Packages

| Package | Role |
| --- | --- |
| `packages/core` (`@qwrite/core`) | Pure TypeScript text algorithms, no I/O. Runs in Node and the browser. Contracts in `src/types.ts`. |
| `packages/server` (`@qwrite/server`) | Node + Express. Files, git, Pandoc, Quarto, file watcher, websocket, MCP. Serves the built web UI. CLI entry `qwrite`. |
| `packages/web` (`@qwrite/web`) | React + Vite + Tiptap (MIT core only) + CodeMirror 6 + KaTeX. |

Default port **4777**. In development, Vite runs on 5173 and proxies `/api`,
`/ws`, `/mcp` and `/files` to 4777.

## Core API (`@qwrite/core`)

All types are in `packages/core/src/types.ts`.

```ts
// blocks.ts
splitBlocks(text: string): SourceBlock[]
//   Tiles the text exactly: join of .source === text. Splits at blank lines
//   that are at top level: not inside YAML front matter, fenced code (``` or
//   ~~~, any length, with or without {attrs}), fenced divs (::: nesting),
//   $$ display math, HTML comments/blocks, or a list / indented continuation
//   (a chunk that starts indented, or a list item following a list, joins the
//   previous block). Each block's source includes its trailing blank lines.
//   Must be conservative: when unsure, do NOT split.
hashText(text: string): string            // short stable hash (hex), sync, no Node crypto

// comments.ts
parseComments(text: string): CommentThread[]
commentsToSpans(text: string): { text: string; threads: CommentThread[] }
//   {==anchor==}{>>...<<}...  ->  [anchor]{.qw-comment cid="c1"}
//   point comment {>>...<<}   ->  []{.qw-comment cid="c1"}
//   Not applied inside code spans / fenced code.
spansToComments(text: string, threads: Record<string, CommentThread>): string
//   Inverse, applied to Pandoc's markdown output. A span whose cid has no
//   thread is unwrapped (its text kept).
formatThread(thread: CommentThread): string        // the CriticMarkup for a thread
newCommentId(existing: Iterable<string>): string   // 'c1', 'c2', ...
addComment(text, opts: { anchorText: string; occurrence?: number; author: string;
           to?: string; body: string; date?: string }): { text: string; id: string }
//   Throws if anchorText is not found. anchorText '' is not allowed here.
replyComment(text, id: string, entry: CommentEntry): string
resolveComment(text, id: string): string           // removes markup, keeps anchor text
stripComments(text: string): string                // resolve all (for export)

// tokens.ts
tokenize(text: string): string[]
//   Lossless: tokens.join('') === text. Words, runs of whitespace (a newline
//   run is its own token), and single punctuation characters.
diffTokens(a: string[], b: string[]): Array<{ op: 'same' | 'del' | 'ins'; tokens: string[] }>

// changes.ts
computeChanges(versions: Version[], opts?: { absorbHuman?: boolean }): ChangeSet & { authorship: AuthorRange[] }
//   versions[0] is the baseline, the last is the current text. Walks the
//   chain keeping an attributed token sequence: baseline tokens that vanish
//   become deletions credited to the version that removed them; tokens that
//   appear are insertions credited to the version that added them; tokens
//   inserted and later removed disappear. Adjacent del/ins by the same author
//   are grouped into one Change ('replace' when both). Whitespace-only
//   differences between otherwise unchanged words are folded into neighbours
//   or ignored where possible, so reflowed text is not a wall of redlines.
acceptChange(set: ChangeSet, id: string): string   // returns the NEW BASELINE text
rejectChange(set: ChangeSet, id: string): string   // returns the NEW CURRENT text
foldEdit(baseline, prev, next): string             // baseline with the untracked edit prev->next merged in
acceptAll(set: ChangeSet): string                  // === set.curText
rejectAll(set: ChangeSet): string                  // === set.baseText

// reconcile.ts
reconcile(original: string, normalizedOld: string, normalizedNew: string): string
//   Minimal-diff serialisation. `original` is the block's text on disk,
//   `normalizedOld` is Pandoc's rendering of the unedited block,
//   `normalizedNew` is Pandoc's rendering of the edited block. Token-level
//   three-way merge with normalizedOld as the base: the user's real edits
//   (old -> new) are transplanted onto `original`, so original line wraps,
//   emphasis style and spacing survive wherever the user did not touch them.
//   On conflict take normalizedNew for that region. Trailing blank lines of
//   `original` are preserved.
merge3(base: string, ours: string, theirs: string): { text: string; conflicts: number }
//   Line-level three-way merge for concurrent edits. On conflict keep `ours`.
```

## Document pipeline

**Load.** Server reads the file, `splitBlocks`, converts comments to spans per
block, and asks Pandoc for the AST. To do this in one Pandoc run it joins the
blocks with a sentinel paragraph between them, then cuts the resulting block
list at the sentinels. It verifies the result against a plain parse of the
whole file; if they disagree (the splitter cut inside a construct) the
affected blocks are merged and retried, and as a last resort marked locked
(`ast: null`). Pandoc is run as
`pandoc -f markdown-smart -t json` (`-smart` so quotes and dashes are not
rewritten).

**Quarto chunks.** Pandoc does not read ```` ```{r} ```` / ```` ```{python, echo=FALSE} ````
as fenced code, so the server rewrites such opening fences before every Pandoc
parse to ```` ```{.r .qw-chunk qw-info="{r, echo=FALSE}"} ```` and restores the
original fence line after every Pandoc write. The web app therefore sees a
`CodeBlock` with attr `["", [lang, "qw-chunk"], [["qw-info", "<original info string, braces included>"]]]`;
keep both the class and `qw-info` when editing. A new chunk is created by sending
a `CodeBlock` with the `qw-chunk` class and `qw-info` `"{r}"` (without `qw-info`,
`{lang}` is derived from the first other class). Valid Pandoc forms
(```` ```{.python} ````, ```` ```python ````, ```` ```{=html} ````) are untouched.

**Comment ids.** Comments are parsed once on the whole file, so thread ids are
unique across the document and the `cid` on each block's spans matches
`DocPayload.threads`. An id-less thread keeps no `#id` in the file until it is
replied to or rewritten, which writes the assigned id.

**Edit.** The web UI converts each block's Pandoc AST to ProseMirror nodes and
remembers which nodes came from which block. Constructs it cannot edit
visually are shown as locked source.

**Save.** The web UI sends an ordered list of `SaveItem`s: `{keep: id}` for
blocks whose nodes are unchanged, `{ast, origin}` for edited ones, `{ast}` for
new ones. The server serialises edited ASTs with
`pandoc -f json -t markdown-smart --wrap=preserve`, converts comment spans back
to CriticMarkup, runs `reconcile` against the origin block, joins everything,
and writes the file. Footnote labels emitted by Pandoc are renamed so they do
not collide with labels elsewhere in the file, and footnote definitions whose
reference no longer exists are dropped.

**Source mode** saves the whole text (`PUT /api/doc/text`).

**Concurrent edits.** Every save carries `baseVersion`. If the disk no longer
matches it, the server does `merge3(base, ours, theirs)` and returns the merged
document. The file watcher pushes `doc-changed` over the websocket; the editor
then saves any pending edits (which merges) and reloads. Any round trip that
is not a save (reload, reject, reply, front matter) first saves unsaved visual
edits, inside the same serialised chain: `syncWithServer` treats the sent
document as known to the server, so an edit made after the last save but
before such a request would otherwise be replaced by the server's older text.

**Verification.** After an edited block is written (reconciled, tables by the
table writer) the server parses it again, with the footnote definitions it
refers to, and compares the AST with the one the editor sent
(`server/src/verify.ts`: Str/Space/SoftBreak runs compared as text, edge
spaces of paragraphs, citation note numbers and table ColSpec widths ignored,
comment spans unwrapped). If they differ it falls back to the unreconciled
rendering, then (for blocks with tables) to tables written from scratch; the
counts are in `DocService.verifyStats` and a warning is logged.

## Tables

Pandoc `Table` blocks are edited as tables (`packages/web/src/table/`), on
Tiptap's MIT table extension (prosemirror-tables: cell selection, merge/split,
column resizing). Node `qwTable` holds an optional `tableCaption` (inline,
shown above the table as "Table N: …" like Quarto) and the `table`; cells hold
blocks (Plain vs Para kept). `table/pandoc.ts` maps losslessly: Table/row/cell
attrs, cell alignment, head/body/foot attrs and rowHeadColumns are node attrs;
column specs live on the cells (`colspec`, one [alignment, width] per covered
column) so they follow every row/column operation; head rows are the leading
rows of header cells, foot rows carry `foot`. The caption's trailing Quarto
attribute (` {#tbl-x tbl-colwidths="[30,70]"}`, plain Str tokens in Pandoc
3.6) is cut into `capTail` and re-attached verbatim; the label is edited there.
A table that cannot be held exactly (several bodies, intermediate head rows,
ragged spans, an empty Plain in a cell, a caption that is not one Plain/Para)
stays the read-only `tableBlock` preview, always `keep`. A conversion back
must equal the loaded AST (SoftBreak as Space) or the table is shown
read-only.

**Widths.** Pandoc does not round-trip ColSpec widths through markdown (pipe
tables get widths from dash counts only when a line exceeds 72 columns; grid
tables always get them from dashes, approximately). So: column widths in the
editor are px on the cells; unchanged widths emit the loaded AST unchanged; a
resize of a table that a pipe table can hold writes `tbl-colwidths` (integer
percentages, sum 100) into the caption attribute, which round-trips exactly
and which Quarto applies (HTML, DOCX, Typst). Quarto's `tbl-colwidths`
handling rebuilds tables as simple tables, dropping colspans and extra header
rows, so a table that needs a grid table gets its widths as ColSpec widths
instead, written as the grid's column widths (round trip: approximate, by
dash counts). "Auto widths" clears both.

**Writing** (`server/src/tables.ts`). Pandoc 3.6's writer prefers simple
tables, drops spans and wraps narrow grid cells mid-word, so tables are
written by qwrite: a pipe table when possible (one header row or none, no
spans, single-Plain cells, no foot), else a grid table (spans, several header
rows, foot, block content, alignment colons on the header separator). Cell
contents are rendered by Pandoc in batches (footnotes inside cells get real
labels). In an edited block, each table is replaced by a placeholder before
the token reconcile, so the merge only sees prose; the table's text comes
from the writer, which matches rows and columns with the original source (LCS,
then equal gaps paired) and keeps every unchanged cell's bytes: a cell edit in
a pipe table rewrites one line, a row add adds one line, an alignment change
rewrites the separator, a caption/label change rewrites the caption line, a
cell edit in a grid table rewrites that row's lines (all lines if a column must
widen). Simple and multiline tables are rewritten as pipe/grid tables on their
first edit. Caption: `: Caption {#tbl-x}` after the table (an original
`Table:` prefix or caption-before position is kept).

**Editing.** Insert > Table… (grid picker, header row, caption, label); Table
menu (top bar, enabled in a table) and right-click menu: insert/delete
rows and columns, delete table, merge/split, header rows (rows 0..n),
"header column" (bold first column: markdown has no row headers), column
alignment, move rows/columns, equal/auto widths, caption, label, notes. Tab /
Shift+Tab move between cells (Tab in the last cell adds a row); in a table
without spans or multi-block cells Enter moves down (adding a row at the
bottom), Shift+Enter makes a new paragraph in the cell (the table then needs a
grid table). Hover handles at the edges select a row/column or add one. Paste:
tab-separated text (spreadsheets) outside a table makes a table (header row
guessed; numeric columns right-aligned); inside a table it fills the cells from
the cursor/selection, extending the table; HTML tables likewise (numeric
columns right-aligned). Per-cell alignment overrides are kept when loaded but
not offered: markdown cannot write them.

**Notes under a table** ("Add note/source below") are ordinary paragraphs
right after the table starting with *Source:* / Note:, styled smaller in the
editor. They render as normal paragraphs below the table in HTML, DOCX and
Typst; Quarto has no table-notes syntax, and putting them in the caption would
place them above the table.

**Review.** Changes inside a table map to the cells' text like any prose;
the cell holding a change is also tinted in the author's colour. The
read-only preview keeps the whole-node "modified" decoration.

## Git model

- The document must be inside a git repository; if it is not, the server runs
  `git init` in its folder on first open.
- **Authors.** The human is `git config user.name/email`; a commit is
  `authorKind: 'human'` only when it carries that identity, every other author
  is `'ai'` (tracked, never folded). Non-human authors are named, never a
  generic "AI": an MCP edit is committed as `<Name> <slug@qwrite.local>`
  where the name is, in order, the tool call's `author` argument, the
  request's `X-Qwrite-Author` header (URI-encoded) or `?author=` on the
  `/mcp` URL, the display name of the MCP client (`clientDisplayName` in
  `mcp.ts`: `claude-ai` / "Claude Desktop" → `Claude`, `claude-code` →
  `Claude Code`, a few other known clients, else the client's title or name
  title-cased), and only then `AI`. The HTTP endpoint stays stateless (a new
  server per request); to know the client per request, `initialize` is
  answered with an `Mcp-Session-Id` under which its `clientInfo` is
  remembered (`McpClients`, also persisted to `~/.qwrite/mcp-clients.json` so a
  restarted app still knows connected clients); clients send the id back on
  every request. `qwrite mcp [--author X]` (stdio) sets `X-Qwrite-Author` on
  every forwarded request: `--author`, else its own client's clientInfo name.
- **Auto-commit.** Each editor save commits the document (that path only) as
  the human. Consecutive autosave commits by the same author are squashed
  (amend) when HEAD carries the trailer `Qwrite-Autosave: true`, is not on
  any remote branch and has no author override. MCP `propose_edit` commits as
  the MCP author with the rationale as the commit message. AI commits are
  never squashed together, so each keeps its rationale.
- **Outside edits** (the file watcher, or any locked operation, sees content
  the server did not write). A file write carries no identity. If HEAD
  already holds exactly that text (someone ran `git commit`), nothing is
  committed and the chain uses that commit's author. Otherwise it is
  committed with message `External edit` as the document's
  `outsideEditAuthor` setting says: `ask` (default) → the neutral
  `Outside edit <outside-edit@qwrite.local>` (`OUTSIDE_EDIT_AUTHOR`, tracked
  like an AI change, own neutral colour) plus a `{type:'outside-edit', sha}`
  event so the web app asks who made it; `me` → the human (then folded like
  the human's own edits when "Track my changes" is off); any other text → an
  AI author of that name. A user's own `git commit` seen this way is the
  human's and follows the same fold rule.
- **Re-attribution** never rewrites history: overrides
  `{ "<sha>": { author, authorKind } }` live in `.qwrite/attribution.json`
  beside the document and are applied in `versionChain`. `Change.shas` lists
  the commits a change came from; `POST /api/changes/:id/attribute` (with the
  `ChangeActionRequest` hint, resolved like accept/reject) overrides all of
  them, `POST /api/attribute {shas}` overrides given commits (the outside-edit
  prompt). Credited to the human while "Track my changes" is off, each
  commit's edit (parent text → commit text, oldest first) is folded into the
  baseline, so it stops being pending exactly as if the human had typed it;
  `always: true` also sets `outsideEditAuthor`. An overridden commit is pinned:
  the next autosave is never squashed into it (its sha must stay).
- **Author colours.** `ChangesResponse.authors` lists the human (`color:
  'human'`), `Outside edit` (`'outside'`) when present, and every other author
  of the version chain or of comments (a comment handle matching no known
  name is its own author) with a slot `c0`, `c1`, … assigned by first
  appearance and persisted per document as `authorColors` in
  `.qwrite/settings.json` (read-only through the API), so colours never
  shuffle. The web palette (`.qw-col-cN`, six colour-blind-safe colours,
  wrapping) is used for redlines, change cards, author chips, comment
  authors, the authorship legend and the status bar; logic (tracking,
  folding, "Mine") keeps using `authorKind`.
- **Baseline.** `refs/qwrite/reviewed/<slug-of-doc-path>` points to a
  *synthetic* commit, built with git plumbing, whose tree holds only the
  document at its last reviewed state, with trailer `Qwrite-Head: <sha>`
  naming the branch commit it was cut from. Created at first open (baseline =
  current content: nothing pending).
- **Pending changes** = `computeChanges([baseline, ...each commit of the file
  after Qwrite-Head, working tree])`.
- **Comments are not changes.** `computeChanges` runs on comment-stripped text
  (anchor kept, all CriticMarkup removed) for every version, and the baseline
  is stored stripped (old baselines are stripped on read). Offsets are then
  translated with core's `stripCommentsWithMap(text).toOriginal(offset, bias)`:
  `curStart/curEnd` index the real file text (comments included), `baseStart/baseEnd`
  and `baseText` the stripped baseline. A range maps start with `'start'` and end
  with `'end'`, so it never swallows adjacent markup and an edit inside an anchor
  stays inside `{==...==}`. Authorship ranges tile the real text; a thread's
  closing markup and entries belong to its anchor's range, a point comment to the
  text before it. Reject splices the real text (reverse document order for
  reject all) so comments survive; a thread wholly inside a rejected range
  becomes a point comment after the restored text, and a thread cut by the range
  keeps the part of its anchor that stays.
- **Track my changes** (`trackHuman`, per document, default **off**, stored
  in `.qwrite/settings.json` beside the document as
  `{ "documents": { "<file>": { "trackHuman": … } } }`; `GET/PATCH
  /api/settings`, broadcast `settings-changed`). When off, every human write
  from the editor (blocks, source text, front matter, comment actions) is still
  committed as above, and then folded into the baseline (`foldEdit(baseline,
  prev, next)`, a token-level three-way merge of the edit prev → next onto the
  stripped baseline, under the git lock; `Qwrite-Head` is unchanged, or moved to
  HEAD's parent when nothing is left pending so autosaves keep squashing). Where
  the edit touches text that is itself pending (an AI change), the baseline
  keeps that region, so it stays pending: the human's edit becomes part of that
  change, and `computeChanges(…, { absorbHuman: true })` credits the human's
  tokens in a region holding an AI edit to that AI change (one AI change, its
  rationale kept; rejecting it restores the reviewed text, the human's tweak
  included; authorship view still shows who typed what). Reject / accept,
  AI edits (MCP, external) and edits while the setting is on are never folded.
  Turning it off does not accept the human's pending changes; turning it on
  tracks from that moment. The same settings entry holds `outsideEditAuthor`
  and `authorColors` (see above).
- **Stable accept / reject.** Change ids hash position and content, so they
  move whenever the text is edited (e.g. autosaves while the user types). The
  client sends `ChangeActionRequest { change, baseline }` (the change as it saw
  it). The server resolves: the id; else the same author's change with the same
  words (nearest by baseline position); else, if the change grew, exactly the
  part seen (accept applies the seen change to the baseline when the baseline
  is unchanged; reject removes the seen words from the change containing them),
  only when that reduces the word distance baseline → current by exactly the
  seen change's size. Otherwise 404. Review reads and writes run under the
  document lock, so an autosave cannot land between computing and acting.
  `ChangesResponse.version` names the text the changes describe (the web
  client uses it to decide whether a response is current; `inserted` is
  comment-free and cannot be compared with the file text).
- **Accept** a change: new baseline text = `acceptChange(...)`; write a new
  synthetic baseline commit (parent = old baseline). The working file does not
  change.
- **Reject** a change: new current text = `rejectChange(...)`; write the file,
  commit as the human with message `Reject: <summary>`, and append a record to
  `.qwrite/review-log.jsonl` (beside the document) with the change, its
  author, rationale and timestamp. Accepts are logged too (`action: accept`).
- **Export to Word with tracked changes.** Pending changes become Pandoc
  `[text]{.insertion author="…" date="…"}` / `{.deletion …}` spans and
  comments become `{.comment-start}`/`{.comment-end}` spans in a temporary
  copy, which Quarto renders to docx. Spans are emitted in paragraphs, headings,
  lists, blockquotes and prose lines inside `:::` divs (not on fence lines or in code).
- **Export** runs one at a time (queued). The temporary copy may have front
  matter adjusted: if the document uses `@sec-` references and does not set
  `number-sections`, the copy gets `number-sections: true` (Typst cannot
  reference unnumbered headings); the returned `log` says so. Temp files are
  always removed. The bibliography files are watched; outside edits broadcast
  `bib-changed`.

## HTTP API (server, port 4777)

All JSON. Types in `@qwrite/core`.

| Method and path | Body | Returns |
| --- | --- | --- |
| `GET /api/doc` | | `DocPayload` |
| `PUT /api/doc/blocks` | `SaveBlocksRequest` | `SaveResponse` |
| `PUT /api/doc/text` | `SaveTextRequest` | `SaveResponse` |
| `PATCH /api/doc/frontmatter` | `{ baseVersion, set?: Record<string, unknown>, unset?: string[] }` | `SaveResponse` (YAML edited in place with the `yaml` Document API so other keys stay verbatim) |
| `GET /api/changes` | | `ChangesResponse` |
| `POST /api/changes/:id/accept` | `ChangeActionRequest` (optional) | `ChangesResponse` |
| `POST /api/changes/:id/reject` | `ChangeActionRequest` (optional) | `{ doc: DocPayload, changes: ChangesResponse }` |
| `POST /api/changes/:id/attribute` | `AttributeRequest` (`author`, `authorKind`, `change`/`baseline` hint) | `ChangesResponse` |
| `POST /api/attribute` | `AttributeRequest` with `shas` (and `always?`) | `ChangesResponse` |
| `GET /api/settings` | | `QwriteSettings` |
| `PATCH /api/settings` | `Partial<QwriteSettings>` | `QwriteSettings` |
| `POST /api/changes/accept-all` | | `ChangesResponse` |
| `POST /api/changes/reject-all` | | `{ doc, changes }` |
| `POST /api/comments` | `{ anchorText, occurrence?, body, to? }` | `SaveResponse` |
| `POST /api/comments/:id/reply` | `{ body }` | `SaveResponse` |
| `POST /api/comments/:id/resolve` | | `SaveResponse` |
| `POST /api/pandoc/parse` | `{ markdown }` | `{ blocks: PandocBlock[] }` (for snippets, e.g. footnote text) |
| `POST /api/pandoc/write` | `{ blocks }` | `{ markdown }` |
| `GET /api/bib` | | `{ files: string[], entries: BibEntry[] }` |
| `POST /api/bib` | `{ bibtex }` | `{ entries }` (appends; creates `refs.bib` and adds `bibliography:` to front matter if none) |
| `PUT /api/bib/:key` | `{ bibtex }` | `{ entries }` |
| `DELETE /api/bib/:key` | | `{ entries }` |
| `GET /api/bib/search?q=` | | `{ results: Array<{ title, authors, year, doi, container, bibtex }>, error?: string }` (Crossref; `results: []` plus `error` when offline; `bibtex` keys are unique authorYEAR[a-z] against the .bib) |
| `POST /api/citations/render` | `RenderCitationsRequest` | `RenderCitationsResponse` |
| `POST /api/export` | `ExportRequest` | `ExportResponse` |
| `POST /api/selection` | `SelectionInfo` | `{ ok: true }` |
| `GET /api/fs/list?dir=` | | `FsListResponse`: sub-folders and `.qmd`/`.md` files of `dir` (absolute) with `parent` and `places`; empty `dir` lists the drives (Windows) or `/` |
| `GET /api/fs/recent` | | `{ current: string \| null, recent: RecentDoc[] }` (from `~/.qwrite/recent.json`, or `$QWRITE_HOME/.qwrite/`) |
| `POST /api/fs/open` | `{ path }` | `{ path }`; makes it the active document |
| `POST /api/fs/new` | `{ path, title? }` | `{ path }`; creates a minimal `.qmd` (409 if it exists) and opens it |
| `POST /api/fs/save-as` | `{ path, overwrite? }` | `{ path }`; copies the current document there (409 if it exists unless `overwrite`) and switches to the copy |
| `POST /api/fs/reveal` | | `{ ok }`; shows the document in the OS file manager |
| `POST /api/fs/close` | | `{ ok }`; no document open afterwards |
| `GET /files/*` | | Static files from the document's folder (images) |
| `GET /exports/*` | | Rendered export files |
| `WS /ws` | | `ServerEvent` messages (`doc-changed`, `changes-updated`, `bib-changed`, `settings-changed`, `outside-edit`, `doc-switched`) |
| `POST/GET/DELETE /mcp` | | MCP Streamable HTTP endpoint (`?author=` / `X-Qwrite-Author` name the author) |

Comment endpoints called from the editor act as the human author; the same
operations through MCP act as the MCP author.

## Active document, no-file start

The server holds at most one document at a time. All per-document services
(`DocService`, `ReviewService`, `BibService`, `ExportService`, and any
per-document settings) are built by one function of the path, `openServices`
in `app.ts`, and torn down by `closeServices`; routes and MCP tools reach them
through `ctx` getters / `lazy()` stand-ins, so they always use the current
set. `switchTo(path | null)` (behind `/api/fs/open|new|save-as|close`) builds
the new set, closes the old one, records the path in the recent list and
broadcasts `{ type: 'doc-switched', path }`; the web app then reloads the
document, bibliography, comments and changes. `qwrite` without a file starts
with no document: document routes and MCP tools answer 409 "No document is
open" and the UI shows a start screen. `/api/fs/*` accepts absolute paths by
design (local single-user app) but only lists directories and only opens or
creates `.qmd` / `.md` files; the Host/Origin checks apply as everywhere.

## Web UI notes

- **Toolbar.** The same controls exist in Visual and Source mode (so the
  Visual/Source toggle never moves); each acts on the ProseMirror document or,
  in source mode, on the markdown through the pure commands in
  `web/src/source/commands.ts` (CodeMirror transactions). The File menu (New,
  Open, Open recent, Save, Save a copy as, Export, Show in folder, Close)
  uses the in-app dialog in `web/src/files/`.
- **Source mode** uses `@codemirror/lang-markdown` with `@codemirror/language-data`
  for fenced code (Quarto `{r}`, `{python, echo=FALSE}` info strings are mapped to
  the language), `@codemirror/lang-yaml` for front matter, a regex
  ViewPlugin for citations, cross-refs, `:::` lines, shortcodes, CriticMarkup and
  math, and selectable colour schemes (preferences in localStorage).
- **No title block.** Metadata is edited in the Details tab and in source mode.
  `{{< meta key >}}` (dotted keys allowed) is a `shortcode` inline atom shown as a
  chip with the current value; other shortcodes are neutral chips. Pandoc delivers
  shortcodes as `Str` runs; `pandoc/shortcode.ts` recognises them and the node keeps
  the original inlines (`orig`), so untouched text is saved as `keep` and edits
  elsewhere in the paragraph leave the shortcode byte-identical. New chips are
  written as raw markdown, and the server undoes Pandoc's `\<` escaping inside
  shortcodes (`restoreShortcodes`).

## MCP tools

`get_document`, `get_selection`, `list_comments`, `propose_edit`,
`add_comment`, `reply_comment`, `resolve_comment`, `get_pending_changes`,
`check_render`, `list_references`, `add_reference`, `update_reference`,
`remove_reference`, `search_references`. Served over Streamable HTTP at
`/mcp` by the running app, and over stdio by `qwrite mcp` (which forwards to
the running app's HTTP API, for clients that only launch stdio servers).

Writing memory (`get_memory`, `propose_memory_update`) is planned for v0.5.

## Page view

There is one view: the editor itself, drawn as a page styled from the
document's front matter. Code: `packages/web/src/page/` (pure style and
pagination, one ProseMirror decoration plugin, `page.css`) and
`ui/Page.tsx` (sheet, title block, table of contents, menu, status item).

- `derivePageStyle(meta, target)` follows Quarto's option names: top-level
  options, overridden by `format.typst` / `format.pdf` / `format.docx` /
  `format.html`. View > "Preview as" picks PDF / Word / HTML (default: the
  first format listed). Preferences (target, zoom, page breaks, title block)
  are stored in localStorage per document path.
- **Matched**: paper size and orientation, margins (`margin: {x,y,...}`,
  `geometry`), font size, line height and `linestretch`, paragraph spacing and
  indent, justified vs ragged text, heading sizes, section numbers (the same
  numbers as the outline and cross-references: `derived.outline`), table of
  contents (`toc`, `toc-depth`, `toc-title`), `columns` (shown continuous),
  `{{< pagebreak >}}`. The title block is hidden unless View > "Show title
  block (as exported)" is on.
- **Approximate**: fonts (Libertinus, Aptos, Computer Modern are rarely
  installed; a metrically close system font is used and nothing is
  downloaded), pagination (blocks are measured and never split, headings
  keep with the next block, so a page can end earlier than in the export;
  blocks taller than a page overflow; the reference list is paginated
  per entry), LaTeX margins (KOMA defaults, unchecked), Word headers/footers,
  Quarto's table-of-contents page numbers. Page numbers are drawn on screen
  even when the export has none.
- **Pagination**: on idle (220 ms after the last edit, ResizeObserver, font
  load) the plugin measures the top-level blocks, runs the pure `paginate()`,
  and renders each break as a widget decoration before the first block of the
  next page (decorations only: the document and the saved file are never
  touched). Widgets are mapped through edits in between. Zoom is CSS `zoom`
  on the sheet wrapper; the layout pass divides measurements by the effective
  zoom.
- **Compared with real exports** (fixtures/report-basic.qmd, a4, 2.5 cm
  margins, `quarto render --to typst`, DOCX through LibreOffice): Typst PDF
  6 pages / ~98 characters per line / 14.4 pt line pitch at 11 pt; the page
  view gives 6 pages, 14.4 pt line pitch and ~97 characters per line with
  Cambria in place of Libertinus; page 1 holds 398 words against 395, the
  first break falls before "Data" as in the PDF, later breaks differ by up
  to a paragraph because Typst splits paragraphs across pages and the view
  does not.
