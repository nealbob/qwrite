# QWrite architecture

QWrite is a local-first, Word-like editor for single Quarto (`.qmd`) documents,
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
written by QWrite: a pipe table when possible (one header row or none, no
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

**Notes under a table** ("Add note/source below", or the paragraph style
"Table note") are a fenced div `::: {.table-note}` right after the table (or a
figure); a second note/source goes into the same div. Quarto has no
table-notes syntax, and putting them in the caption would place them above the
table. In the editor the div is the generic `div` node, drawn frameless and
small (`DivView` → `.qw-table-note.qw-table-note-div`); Enter in its empty
last paragraph leaves it (`exitTableNoteOnEnter`). Pandoc writes a one-class
div as `::: table-note`; the server's `braceTableNote` writes
`::: {.table-note}`. Older plain paragraphs starting with *Note:* / *Source:*
after a table keep their smaller look (a decoration) and are not rewritten.
**Export** (`server/src/tableNote.ts`): when the text has a `.table-note` div,
the export copy's `filters:` gets a Lua filter appended (after the user's own
filters; the `.lua` is written next to the temp copy and removed with it). HTML:
the div stays and a CSS rule (0.85em) is added to the head. Typst: the content
is wrapped in `#block[#set text(size: 0.85em) …]`. LaTeX: `{\footnotesize …\par}`.
Word: the div gets `custom-style="Table Note"`, a named paragraph style the
user can restyle in Word. Pandoc creates that style (based on Body Text, full
size) when the reference doc lacks it, so after rendering QWrite rewrites
`word/styles.xml` in the .docx (a minimal zip reader/writer, no dependency)
giving a pandoc-created `TableNote` style (one without run properties) 0.85 of
the Normal size and tight spacing; a "Table Note" defined in the user's
`reference-doc` is left as defined.

**Review.** Changes inside a table map to the cells' text like any prose;
the cell holding a change is also tinted in the author's colour. The
read-only preview keeps the whole-node "modified" decoration.

## Code execution (`server/src/code.ts`)

QWrite does not run code. Quarto runs a document's code chunks when it renders
(knitr when there is any R, Jupyter for Python and other languages, unless
`engine:` or `jupyter:` in the front matter says otherwise), and the results
go into the rendered file, never into the `.qmd`. QWrite decides only whether
a render may run code and with which interpreter:

- **Settings** (`CodeSettings`, Settings > Code): `exportRunsCode` (default
  true, Quarto's own behaviour; also the "Run … code" item in File > Export),
  `agentRunsCode` (default false: whether the MCP `check_render` runs code),
  and `python` / `r` paths. They live in the machine-local settings file
  inside the git dir (`SettingsService.getCode`), never in the committed
  `.qwrite/settings.json`: a cloned document must not be able to switch on code
  execution for agents or point it at an interpreter.
- **Not running** is `quarto render --no-execute`: code is shown as written
  without output; inline expressions (`` `{python} x` ``) stay as code.
- **Interpreters** are passed as `QUARTO_PYTHON` (a python executable; an env
  folder is resolved to the python at its root, in `Scripts\` or in `bin/`) and
  `QUARTO_R` (Rscript or R's bin folder). `QUARTO_PYTHON` picks the Jupyter
  that Quarto uses, but Jupyter still picks the kernel: with no `jupyter:` in
  the front matter it may start any registered Python kernel (another conda
  env's). So when a Python is set and the document names no kernel, the
  temporary render copy gets `jupyter: python3`, the kernel that runs on the
  Jupyter's own Python (noted in the export log).
- **Render check** writes beside the document with `--output` under the temp
  prefix. `--output-dir` made Quarto treat the folder as a project and delete
  its `.quarto` folder, which on Windows fails while the Jupyter kernel still
  holds it.
- `analyzeCode` reads executable chunks (`{lang}` fences except ojs, mermaid,
  dot), inline expressions outside fenced code, and the `engine`, `jupyter`
  and `execute: enabled / eval` front matter keys. Format-level `execute`
  options and a project's `_quarto.yml` are not read.

## Git model

- The document must be inside a git repository; if it is not, the server runs
  `git init` in its folder on first open. All git commands run from the
  repository root (`GitService.repoRoot`), so pathspecs are repo-relative.
- **History modes** (`QwriteSettings.historyMode`, per document). Everything
  below works on *the tip*: the work ref in side mode, HEAD in direct mode.
  - **`side` (default).** Every version of the document is a commit on the
    private ref `refs/qwrite/work/<slug>/<branch>`, built with plumbing
    (`hash-object`, `mktree`, `commit-tree`, `update-ref` with the old value as
    a compare-and-swap). QWrite never moves HEAD, never touches the index and
    never commits on the checked-out branch by itself; the working file is
    simply modified, so the document is an ordinary uncommitted change until
    the user commits it. `<slug>` is `slugify(repo-relative path)`; `<branch>`
    is the checked-out branch with `%` → `%25` and `/` → `%2F` (one ref
    component, so `feature` and `feature/x` never collide), `_detached` for
    a detached HEAD. The baseline is `refs/qwrite/base/<slug>/<branch>`.
    **Tree:** each work commit's tree holds only the document (at its
    repo-relative path), like the baseline, not HEAD's tree with the
    document replaced: work commits have only work commits as parents, so
    pushing review state (below) can never upload unpushed project files or
    branch history, the refs stay small, and `readAt(sha)` is the same
    `sha:path` lookup as for branch commits.
  - **`direct`.** The previous behaviour: every version is a commit of the
    document (`git commit --only -- <doc>`, `--no-verify`, unsigned) on the
    checked-out branch; baseline `refs/qwrite/reviewed/<slug>`.
- **Per-branch side history.** On every locked operation the server reads the
  git dir's `HEAD` file (no process) and compares the branch key with the one
  in use (`GitService.followBranch`). A branch seen for the first time starts
  fresh: a root work commit (`Qwrite-Start: true`) with the file's text and a
  baseline at it, nothing pending (no wall of redlines after a checkout). A
  branch seen before: the file is compared with that branch's tip and any
  difference is recorded by the outside-edit rules.
- **Migration.** A document whose history mode is not stored defaults to
  side. If it still has a direct-mode baseline `refs/qwrite/reviewed/<slug>`
  whose `Qwrite-Head` is an ancestor of HEAD, the pending chain (that
  baseline, each branch commit of the document since, the file on disk) is
  replayed onto a new work ref with the same author, date, message and
  trailers (plus `Qwrite-Migrated-From: <sha>`), the side baseline is cut at
  the replay's root, attribution overrides are copied to the new shas, and the
  old ref is moved to `refs/qwrite/migrated/<slug>`. Nothing pending is lost;
  the branch history is left as it was. Switching to direct at runtime
  (PATCH `historyMode`) requires nothing pending (409 otherwise): the document
  is committed to the branch and the direct baseline cut there.
- **Authors.** The human is `git config user.name/email`, except that the name
  the user chooses in Settings (`~/.qwrite/profile.json` `displayName`,
  `GET/PATCH /api/profile`) replaces git's name on their edits, comments and
  commits. Commits under git's name are still theirs (`GitService.gitName`,
  matched by email or either name) and are shown under the chosen name;
  `DocPayload.userAliases` lets the web app recognise old comment handles. A commit is classed
  by `GitService.classifier`: the user's own identity (email, or name for a
  non-qwrite email) → `authorKind: 'human', self: true`; else a per-identity
  override in `QwriteSettings.authorKinds` (key: lower-case email, or name);
  else the `Qwrite-Author-Kind: ai` trailer that QWrite puts on every commit
  it makes for an AI / MCP client / unknown outside edit; else qwrite's AI
  email domain `@qwrite.local` (older commits); else a **human collaborator**:
  `authorKind: 'human', self: false`. `Version`, `Change`, `AuthorRange` and
  `AuthorInfo` carry `self`; tracking, folding ("Track changes" off folds
  only the user's edits), `absorbHuman`, the "Mine" filter and the counts use
  `self` (`isSelf()` in core falls back to `authorKind === 'human'` when
  `self` is absent). Collaborators get palette colours like AI authors and
  are always tracked. Non-human authors are named, never a
  generic "AI": an MCP edit is recorded as `<Name> <slug@qwrite.local>`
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
  MCP has no commit or push tool: committing to the branch is the human's.
- **Recording versions.** Each editor save is a version by the human.
  Consecutive autosaves by the same author are squashed (the tip is replaced
  by a commit with the tip's parent) when the tip carries
  `Qwrite-Autosave: true`, is not the baseline's `Qwrite-Head`, has no author
  override, and, in side mode, has not been pushed as review state (it is
  not contained in a `refs/qwrite-remote/<remote>/work/...` copy); in direct
  mode, is not on any remote branch. MCP `propose_edit` records a version by
  the MCP author with the rationale as message. AI versions are never
  squashed together, so each keeps its rationale.
- **Outside edits** (the file watcher, or any locked operation, sees content
  the server did not write; in side mode also at open, when the file differs
  from the tip because it was edited while QWrite was closed). A file write
  carries no identity. If HEAD already holds exactly that text (someone ran
  `git commit`, or checked out / reset to another version), that commit's
  author made it (while git holds `index.lock`, as during `git pull`/checkout, the
  watcher waits up to 2 s for HEAD to catch up, since git writes the file before
  it moves the ref); direct mode uses the commit itself; side mode records a
  version with that commit's author, date and message and the trailer
  `Qwrite-Branch-Commit: <sha>`. Otherwise it is recorded with message
  `External edit` as the document's
  `outsideEditAuthor` setting says: `ask` (default) → the neutral
  `Outside edit <outside-edit@qwrite.local>` (`OUTSIDE_EDIT_AUTHOR`, tracked
  like an AI change, own neutral colour) plus a `{type:'outside-edit', sha}`
  event so the web app asks who made it; `me` → the human (then folded like
  the human's own edits when "Track changes" is off); any other text → an
  AI author of that name. A user's own `git commit` seen this way is the
  human's and follows the same fold rule.
- **Rewritten history** (rebase, amend, reset in direct mode; a replaced work
  ref): when the baseline's `Qwrite-Head` is not an ancestor of the tip, the
  chain is rebuilt from the newest commit in the tip's history (60 commits of
  the document) whose text is the baseline text, else from the merge base of
  the old head and the tip, keeping every commit's author; the baseline is
  repaired on the next accept/tidy. Only when neither exists does it fall back
  to `[baseline, current]`, crediting the current text to the branch commit
  that holds it (else the user).
- **Re-attribution** never rewrites history: overrides
  `{ "<sha>": { author, authorKind } }` live in `.qwrite/attribution.json`
  beside the document and are applied in `versionChain`. `Change.shas` lists
  the commits a change came from; `POST /api/changes/:id/attribute` (with the
  `ChangeActionRequest` hint, resolved like accept/reject) overrides all of
  them, `POST /api/attribute {shas}` overrides given commits (the outside-edit
  prompt). Credited to the human while "Track changes" is off, each
  commit's edit (parent text → commit text, oldest first) is folded into the
  baseline, so it stops being pending exactly as if the human had typed it;
  `always: true` also sets `outsideEditAuthor`. An overridden commit is pinned:
  the next autosave is never squashed into it (its sha must stay).
- **Author colours.** `ChangesResponse.authors` lists the human (`color:
  'human'`), `Outside edit` (`'outside'`) when present, and every other author
  of the version chain or of comments (a comment handle matching no known
  name is its own author) with a slot `c0`, `c1`, … assigned by first
  appearance and persisted per document as `authorColors` (read-only through
  the API), so colours never shuffle. They are stored on this machine in
  `<git dir>/qwrite/<slug>.local.json`, not in the committed
  `.qwrite/settings.json` (a new author must not make the document
  "uncommitted", and two clones must not conflict over slots); values an older
  version wrote into settings.json are still read. The web palette (`.qw-col-cN`, six colour-blind-safe colours,
  wrapping) is used for redlines, change cards, author chips, comment
  authors, the authorship legend and the status bar; logic (tracking,
  folding, "Mine") uses `self`. Human collaborators get palette slots too.
- **Baseline.** `refs/qwrite/base/<slug>/<branch>` (side) or
  `refs/qwrite/reviewed/<slug>` (direct) points to a *synthetic* commit, built
  with git plumbing (author `Qwrite`), whose tree holds only the document at
  its last reviewed state, with trailer `Qwrite-Head: <sha>` naming the tip
  commit (work-ref commit, or branch commit) it was cut from. Created at first
  open (baseline = current content: nothing pending).
- **Pending changes** = `computeChanges([baseline, ...each version of the file
  after Qwrite-Head up to the tip, working tree])`. The texts are read with one
  `git cat-file --batch`.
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
- **Track changes** (`trackHuman`, per document, default **off**, stored
  in `.qwrite/settings.json` beside the document as
  `{ "documents": { "<file>": { "trackHuman": … } } }`; `GET/PATCH
  /api/settings`, broadcast `settings-changed`). When off, every human write
  from the editor (blocks, source text, front matter, comment actions) is still
  recorded as above, and then folded into the baseline (`foldEdit(baseline,
  prev, next)`, a token-level three-way merge of the edit prev → next onto the
  stripped baseline, under the git lock; `Qwrite-Head` is unchanged, or moved to
  the tip's parent when nothing is left pending so autosaves keep squashing). Where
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
- **Provisional redlines (latency).** The pipeline from keystroke to redline is
  autosave debounce → `PUT /api/doc/blocks` (Pandoc serialise, git commit, the
  slow part on Windows) → `GET /api/changes` (`computeChanges`) → decorations.
  Measured on `report-basic.qmd` for a one-word edit with Track my changes on:
  debounce 1500 ms, save ~1.1–1.6 s (assemble ~0.2 s, commit 0.6–1.1 s),
  changes ~0.55–0.65 s, so ≈3 s end to end. Two cuts: (1) the autosave
  debounce is 700 ms while `trackHuman` is on (1500 ms otherwise; still one
  save per idle pause, never per keystroke); (2) while the user's own edits
  are tracked, `review/provisional.ts` (a ProseMirror plugin placed after the
  review plugin) draws what was typed since the last authoritative snapshot at
  once: ranges inserted (from each `ReplaceStep`'s map, merged, mapped through
  later steps) get the human's `qw-ins` underline, and deleted original text
  gets an inline struck-through `qw-del` widget. Deleting provisionally
  inserted text only shrinks the insertion; re-typing just-deleted text
  cancels the widget. Decorations only (no `data-change`, so no change card):
  the document, saves and undo are untouched; `qwSync` transactions (server
  patches) are not recorded. All marks are dropped when the review plugin
  applies a fresh plan (its recompute succeeds only while the editor shows
  exactly the saved text the changes response was computed for, so the
  server's view then contains the edits), when tracking is switched off or the
  view leaves Markup, and when the EditorState is replaced. Nothing is shown
  while tracking is off. Not done: returning the `ChangesResponse` in the save
  response (the server already emits `changes-updated` right after the commit,
  so the client's fetch overlaps the tail of the save and an early response is
  kept until the save reply arrives; embedding it would add the ~0.6 s compute
  to the save's lock-held time for ~100 ms saved).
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
  record a version as the human with message `Reject: <summary>`, and append a record to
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
  `bib-changed`. The image files the document references (and only those, so it
  stays cheap on big repos) are watched by `assets.ts`; an overwrite broadcasts a
  debounced (300 ms) `asset-changed {path, mtime}` and the web app adds a
  view-only `?v=mtime` to those `<img>` URLs (the document keeps the plain path).

## Repository: commit, sync, clone (`server/src/repo.ts`)

- **Status** (`GET /api/git/status`, `RepoStatus`): branch, upstream, remote(s),
  ahead/behind against the upstream *as of the last fetch* (no network), the
  document `committed` / `uncommitted` / `untracked` relative to HEAD, the files
  "Commit to branch" would include, any merge/rebase in progress, history mode.
  The web app re-reads it on `repo-changed`, `doc-switched`, `settings-changed`
  and (debounced) `doc-changed`.
- **Commit to branch** (`POST /api/git/commit {message}`; `GET
  /api/git/commit-draft` suggests a message from the rationales of the
  work-ref versions since the one that equals HEAD's text). One normal commit
  on the checked-out branch: a temporary index (`GIT_INDEX_FILE` in the git
  dir) is filled with `read-tree HEAD` plus exactly the candidate files that
  differ from HEAD (`hash-object -w --path`, so the repo's filters apply; mode
  kept from HEAD), then plain `git commit -F -` runs with the user's identity,
  hooks and signing configuration (no `--no-verify`, no gpgsign override). On
  success the real index entries of those paths are reset to the new commit
  (`git reset -q -- <paths>`); other staged or modified files are never
  included or changed. Hook / signing / identity failures are 422 with git's
  output. Candidates: the document; with `companionFiles: 'commit'` (default)
  `.qwrite/review-log.jsonl` and `.qwrite/settings.json`, plus
  `.qwrite/attribution.json` only when its sha keys mean something elsewhere
  (`syncReviewState` on, or direct mode); the document's bibliography files
  inside the repository. Review state is untouched. With `companionFiles:
  'ignore'` a `/<dir>/.qwrite/` line (after a `# qwrite:` marker) is added to
  `.git/info/exclude` (`rev-parse --git-path`), and removed again for
  'commit'; `.gitignore` is never edited. The review log is append-only, so
  `.git/info/attributes` gets `/<dir>/.qwrite/review-log.jsonl merge=union`
  (local to the clone): logs appended on two machines merge without a
  conflict.
- **Sync** (`POST /api/git/sync`, `SyncResult`; failures are `ok: false` with a
  `code` and a plain sentence, HTTP 200). Refuses, changing nothing, when a
  merge/rebase is in progress, there is no remote, HEAD is detached, the
  document or a candidate file is uncommitted (`uncommitted`: the web app
  opens the Commit dialog first; cancelling it cancels the sync) or the branch
  has no upstream (`no-upstream`: `POST /api/git/publish {remote?}` pushes with
  `-u`). Then `git fetch <remote>`; when both sides have commits, `git
  merge-tree --write-tree HEAD @{u}` decides beforehand whether the merge would
  conflict (`conflict`, nothing touched); then, under the document lock (local
  I/O only), `git merge --ff-only @{u}` or `git merge --no-edit @{u}` (never a
  rebase). A merge git refuses because of other local changes is `dirty`; a
  merge that stops with conflicts anyway is `git merge --abort`ed. The
  incoming commits that touch the document (`--no-merges`, oldest first) are
  replayed onto the work ref, each as its own version by its author (its
  change, parent text → its text, applied to the newest version with
  `merge3`), with `Qwrite-Branch-Commit`; any remainder (a merge resolution) is
  recorded by the outside-edit rules. Finally `git push <remote>
  HEAD:<branch.X.merge>` when ahead (`rejected` if the remote moved).
- **Network safety.** Every network command runs with `GIT_TERMINAL_PROMPT=0`,
  `GCM_INTERACTIVE=never`, `GIT_SSH_COMMAND='ssh -o BatchMode=yes'` unless the
  user configured ssh themselves, and a timeout (2 min; clone 10 min). Output
  is classified as `auth` ("git needs you to sign in — run `git push` once in
  a terminal"), `timeout`, `network` or `git`. QWrite never asks for or stores
  credentials. Network I/O never holds the document lock; repository
  operations are serialised by their own mutex. Background fetch
  (`backgroundFetch`, default off) runs `git fetch` every 5 minutes (timer
  unref'd, cleared on close).
- **Review state sync** (`syncReviewState`, default off). Sync also fetches
  `+refs/qwrite/work/<slug>/*` and `+refs/qwrite/base/<slug>/*` (direct mode:
  `refs/qwrite/reviewed/*`) into `refs/qwrite-remote/<remote>/...` and, before
  merging the branch, takes the remote's ref where it is a descendant of the
  local one (or the local side history holds only its start); where they have
  diverged the local one is kept and a warning returned. Afterwards local refs
  that are descendants of the remote copy are pushed with explicit refspecs
  (`<sha>:refs/qwrite/...`, never forced) and the tracking copies updated, so
  those versions are never squashed again.
- **Clone** (`POST /api/git/clone {url, parent, name?}`, no document needed):
  `https://`, `ssh://`, `user@host:path`, `file://` or an existing absolute
  folder; no option-like or `::` transport URLs, no plain http. Refuses an
  existing non-empty target (409). The web app then opens the file dialog in
  the clone (open, or "New document here…").


## HTTP API (server, port 4777)

All JSON. Types in `@qwrite/core`.

| Method and path | Body | Returns |
| --- | --- | --- |
| `GET /api/doc` | | `DocPayload` |
| `PUT /api/doc/blocks` | `SaveBlocksRequest` | `SaveResponse` |
| `PUT /api/doc/text` | `SaveTextRequest` | `SaveResponse` |
| `PATCH /api/doc/frontmatter` | `{ baseVersion, set?: Record<string, unknown>, unset?: string[] }` | `SaveResponse` (YAML edited in place with the `yaml` Document API so other keys stay verbatim) |
| `GET /api/changes` | | `ChangesResponse` |
| `GET /api/stats` | | `StatsResponse` (document statistics; see "Document statistics") |
| `POST /api/stats/save` | `{ path, html, overwrite? }` | `{ path }`; writes a statistics report (`.html` only; 409 if it exists) |
| `GET /api/origin` | | `OriginResponse`: the side history's start version (`Qwrite-Start`), its prose words and who it is credited to (null: "Pre-existing") |
| `POST /api/changes/:id/accept` | `ChangeActionRequest` (optional) | `ChangesResponse` |
| `POST /api/changes/:id/reject` | `ChangeActionRequest` (optional) | `{ doc: DocPayload, changes: ChangesResponse }` |
| `POST /api/changes/:id/attribute` | `AttributeRequest` (`author`, `authorKind`, `change`/`baseline` hint) | `ChangesResponse` |
| `POST /api/attribute` | `AttributeRequest` with `shas` (and `always?`) | `ChangesResponse` |
| `GET /api/settings` | | `QwriteSettings` |
| `PATCH /api/settings` | `Partial<QwriteSettings>` | `QwriteSettings` (`historyMode` switches the history, 409 to direct with changes pending; `authorKinds` merges, `null` removes an entry) |
| `GET/PATCH /api/git/settings` | as `/api/settings` | the same settings (repository settings dialog) |
| `GET /api/git/status` | | `RepoStatus` |
| `GET /api/git/identities` | | `GitIdentity[]` (who edited the document, classification, override) |
| `GET /api/git/commit-draft` | | `CommitDraft` |
| `POST /api/git/commit` | `{ message }` | `CommitResult` (409 nothing to commit / operation in progress, 422 hook or signing refused) |
| `POST /api/git/fetch` | | `{ status, error?, code? }` |
| `POST /api/git/sync` | | `SyncResult` |
| `POST /api/git/publish` | `{ remote? }` | `SyncResult` |
| `POST /api/git/clone` | `CloneRequest` | `{ path }` (400 bad URL/folder, 409 target not empty, 401/502 git failed) |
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
| `GET /api/profile` | | `{ displayName, gitName, user, userAliases }` (machine-level, `~/.qwrite/profile.json`) |
| `PATCH /api/profile` | `{ displayName: string \| null }` | same; null uses git's `user.name`. The open document's edits, comments and commits use the new name at once |
| `GET /api/zotero` | | `ZoteroStatus` (machine-level, not per document: `~/.qwrite/zotero.json` holds the connection and API key, `~/.qwrite/zotero-cache/` the search index) |
| `POST /api/zotero/connect` | `{ apiKey }` or `{ local: true }` | `ZoteroStatus`; web: api.zotero.org (user library + readable groups, incremental sync by library version); local: the Zotero 7 app's local API |
| `POST /api/zotero/disconnect` | | `ZoteroStatus`; forgets the key and index |
| `POST /api/zotero/sync` | | `ZoteroStatus` |
| `PATCH /api/zotero/options` | `{ saveNew?, saveCollection? }` | `ZoteroStatus`; `saveNew` (needs a key with write access): references added by `POST /api/bib` or `add_reference {doi\|bibtex}` are also created in Zotero, tagged `added-by-qwrite` (an item with the same DOI is linked instead) |
| `GET /api/zotero/collections` | | `{ collections: Array<{ key, name }> }` |
| `GET /api/zotero/search?q=&limit=` | | `{ hits: ZoteroHit[] }` (`inBib`: key of the entry already imported into this document) |
| `POST /api/zotero/import` | `{ ids }` | `{ items: Array<{ id, key, added }>, entries }`; copies items into the .bib as Zotero's BibTeX, keyed by the item's own citation key (Better BibTeX) or authorYEAR, tagged `zotero = {users/1/items/KEY}`; an item already imported, or an entry with the same DOI, is reused |
| `POST /api/zotero/refresh` | | `{ updated, failed, entries }`; re-exports every tagged entry, keys unchanged |
| `POST /api/citations/render` | `RenderCitationsRequest` | `RenderCitationsResponse` |
| `POST /api/export` | `ExportRequest` | `ExportResponse`; `execute` overrides the `exportRunsCode` code setting |
| `GET /api/code` | | `CodeInfo`: the document's executable chunks and inline expressions, the engine Quarto would use, whether the front matter turns execution off, and the `CodeSettings` |
| `PATCH /api/code` | `Partial<CodeSettings>` | `CodeInfo`; `python` / `r` must be full paths to an existing file or folder (`null` or `''` clears) |
| `POST /api/code/check` | `{ language: 'python' \| 'r', path? }` | `InterpreterCheck`: runs that interpreter (`path`, else the saved setting, else the one on PATH) and reports its version and the packages Quarto needs that are missing |
| `POST /api/selection` | `SelectionInfo` | `{ ok: true }` |
| `GET /api/template` | | `TemplateResponse`: templates the document's `<name>-docx/-typst/-html` formats use (parsed spec, errors, warnings, `stale`), format names without a spec (`missing`), and the available templates (project `_extensions/`, then bundled) |
| `POST /api/template/generate` | `{ name? }` | `{ results: TemplateGenerateResult[] }`; regenerates that template (default: every one the document uses); 400 with the spec's errors, 404 no spec |
| `POST /api/template/use` | `{ name }` | `{ dir, copied, generated, format }`; copies a bundled template to `<doc folder>/_extensions/<name>/` (a project one is used in place), generates it, and returns the new `format:` value, which the client saves with `PATCH /api/doc/frontmatter` |
| `POST /api/template/reveal` | `{ name }` | `{ ok }`; shows the template's `qwrite-template.yml` in the file manager |
| `GET /api/template/spec?name=` | | `TemplateSpecFile`: a project template's spec as written (`raw`, the parsed YAML; null when it is not valid YAML), its text, errors and warnings |
| `PUT /api/template/spec` | `{ name, spec }` | `{ file, generated }`; writes the changed keys of `spec` (the raw YAML values) into `qwrite-template.yml`, keeping comments, then regenerates; 400 with the errors (nothing written). `name:` stays the folder name |
| `POST /api/template/new` | `{ name, from, title?, description? }` | `{ dir, generated }`; copies template `from` (project or bundled) to `<doc folder>/_extensions/<name>/` with the new name and title, and generates it; 409 when the name is taken |
| `POST /api/template/stop` | `{ name }` | `{ format }`; the `format:` value with `<name>-docx/-typst/-html` back to plain `docx`/`typst`/`html` (options kept; a plain one already there wins), which the client saves with `PATCH /api/doc/frontmatter`. The template's folder stays |
| `POST /api/template/reset` | `{ name }` | `TemplateSpecFile`; the styles as their template gave them |
| `POST /api/template/apply` | `{ name, mode: styles\|front\|all }` | `ApplyTemplateResponse` |
| `POST /api/fs/own-folder` | | `{ path, warnings }`; moves the document to a folder of its own and opens it there |
| `POST /api/picture` | `{ path, keep? }` or `{ name, data }` | `{ src }`; puts a picture in the document's folder |
| `GET /api/picture/conflicts`, `POST /api/picture/resolve` | `{ path, use: original\|copy }` | `{ conflicts: PictureConflict[] }` |
| `GET /api/fonts` | `?fresh=1` | `FontsResponse`: font families from `quarto typst fonts` (`source: typst`), else the system's (Windows registry, `fc-list`), else none; cached per process |
| `GET /api/fs/list?dir=` | | `FsListResponse`: sub-folders and `.qmd`/`.md` files of `dir` (absolute) with `parent` and `places`; empty `dir` lists the drives (Windows) or `/` |
| `GET /api/fs/recent` | | `{ current: string \| null, recent: RecentDoc[] }` (from `~/.qwrite/recent.json`, or `$QWRITE_HOME/.qwrite/`) |
| `POST /api/fs/open` | `{ path }` | `{ path }`; makes it the active document |
| `POST /api/fs/new` | `{ path, title? }` | `{ path }`; creates a minimal `.qmd` (409 if it exists) and opens it |
| `POST /api/fs/save-as` | `{ path }` | `{ path, warnings }`; copies the current document with its styles and files there (409 if it exists) and switches to the copy |
| `POST /api/fs/reveal` | | `{ ok }`; shows the document in the OS file manager |
| `POST /api/fs/close` | | `{ ok }`; no document open afterwards |
| `GET /files/*` | | Static files from the document's folder (images); `Cache-Control: no-cache` so the browser revalidates |
| `GET /exports/*` | | Rendered export files |
| `WS /ws` | | `ServerEvent` messages (`doc-changed`, `changes-updated`, `bib-changed`, `asset-changed`, `settings-changed`, `outside-edit`, `doc-switched`, `repo-changed`) |
| `POST/GET/DELETE /mcp` | | MCP Streamable HTTP endpoint (`?author=` / `X-Qwrite-Author` name the author) |

Comment endpoints called from the editor act as the human author; the same
operations through MCP act as the MCP author.

## Active document, no-file start

The server holds at most one document at a time. All per-document services
(`DocService`, `ReviewService`, `BibService`, `ExportService`, `RepoService`, and any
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

## Proof pane

The real output beside the page, read-only (docs/TEMPLATES_PLAN.md, phase 5).
The page view is an approximation that is fast to edit in; the proof is exact
because it is the export. Server: `server/src/proof.ts` (`ProofService`, one
per document, in `openServices`); client: `web/src/proof/ProofPane.tsx`, a
column between the desk and the right pane, toggled by the toolbar's *Proof*
button and View menu (open state, format, Auto and width in localStorage).

- `POST /api/proof { format: pdf | docx | html }` runs the document's export
  (`ExportService.export(req, { outName })`, so the same filters, template
  regeneration, code settings and Word passes) under a hidden name beside the
  document, then moves the result to `<tmp>/qwrite-proof/<hash of path>/proof-N.pdf|html`:
  the user's own exports are never replaced and nothing stays in the
  document's folder. Earlier proofs are deleted. Returns `{ ok, format, name,
  engine, label, log, error, ms }`. `GET /api/proof/file?name=` serves only
  `proof-N.*` names (no-store).
- Word: the `.docx` is laid out by **Microsoft Word** when it is registered
  for automation (Windows: `HKCR\Word.Application`), through a PowerShell
  script (`WORD_TO_PDF_PS1`): open read-only in an invisible instance, update
  tables of contents and fields, `ExportAsFixedFormat` PDF, close; a Word the
  user already has open is left as it was (Word processes before and after
  `New-Object` are compared: only one that appeared is hidden and quit;
  `Close`/`Quit` take `[ref]` arguments). Else **LibreOffice**
  (`soffice --headless --convert-to pdf`, with a profile of its own so an
  open LibreOffice neither takes nor blocks the job); its label says it may
  differ slightly from Word. Neither: an error saying so.
  `QWRITE_DOCX_CONVERTER=libreoffice` forces LibreOffice. `GET
  /api/proof/converter` reports which (cached; `?fresh=1`).
- Renders share ExportService's lock, so they queue behind exports and each
  other. The client asks again after a render when another was requested
  meanwhile; Auto renders 3.5 s after the document version changes; the
  status says "out of date" while the saved version, or unsaved edits, are
  newer than the proof's. The PDF and Word proofs use Chromium's PDF viewer
  (`#view=FitH&navpanes=0`; the desktop window enables `plugins`), HTML an
  iframe.
- Picking the proof's format sets the page view's format too
  (`setPagePrefs(path, { target })`), so one control chooses the output.

## Web UI notes

- **Toolbar.** The same controls exist in Visual and Source mode (so the
  Visual/Source toggle never moves); each acts on the ProseMirror document or,
  in source mode, on the markdown through the pure commands in
  `web/src/source/commands.ts` (CodeMirror transactions). The File menu (New,
  Open, Open recent, Save, Save a copy as, Export, Commit to branch, Sync,
  Clone repository, Show in folder, Settings, Close) uses the
  in-app dialogs in `web/src/files/` and `web/src/git/`. Right of the toolbar:
  the branch + Committed/Uncommitted chip (opens Commit) and the Sync button
  with its ↑/↓ badge (`git/logic.ts`, pure, tested). Review controls sit over
  the right pane: "+ New comment", the review view, and the "Track changes"
  switch (your own edits only; others' edits are always tracked).
- **Side panes** (`ui/SidePanel.tsx`, `ui/panes.ts`). The left pane has the
  Outline and Details (yaml) tabs (the latter ends with a compact Zotero status:
  connection, Sync now, "Zotero settings…"); the right pane has the review tabs
  with Source control pinned below. Each pane has a drag handle on its inner
  edge (col-resize; arrow keys nudge, double-click resets 240px / 340px). Widths
  (`leftWidth`, `rightWidth`, 180px up to half the window) are stored with the
  open/closed flags in `qwrite.panes` and applied as the `--qw-left-w` /
  `--qw-right-w` CSS variables, so collapsing and re-opening restores them and
  the page's ResizeObserver re-fits the sheet.
- **Settings dialog** (File > Settings…, `ui/SettingsDialog.tsx`, state in
  `ui/settingsUi.ts`: `openSettings('editor' | 'repository' | 'zotero')`).
  Editor tab: source colour scheme, line numbers, soft wrap, Vim (the same
  `source/prefs` store as the View menu) and the per-document page options
  (same `page/prefs` store). Repository tab: `RepoSettingsForm` from
  `git/GitUI.tsx` (also opened by the gear in the Source control header).
  Zotero tab: `ZoteroSettings` (connect, API key, sync, save-back options).
- **Source mode** uses `@codemirror/lang-markdown` with `@codemirror/language-data`
  for fenced code (Quarto `{r}`, `{python, echo=FALSE}` info strings are mapped to
  the language), `@codemirror/lang-yaml` for front matter, a regex
  ViewPlugin for citations, cross-refs, `:::` lines, shortcodes, CriticMarkup and
  math, and selectable colour schemes (preferences in localStorage). Display
  math (`$$...$$`) ranges come from a StateField that scans the whole document
  (`source/mathRanges.ts`, skipping fences and front matter), so off-screen
  delimiters still pair; the ViewPlugin intersects them with the viewport.
  Ctrl+F opens CodeMirror's search/replace panel (`@codemirror/search`); an
  optional Vim mode (`@replit/codemirror-vim`, off by default, View menu) sits
  first in the keymap order, with `:w` calling `controller.flush()`.
- **Title.** The front matter `title:` is shown at the top of the page in visual
  mode (`TitleField` in `ui/Page.tsx`, styled as the exported title for the
  preview format) and edited in place as plain text (inline markdown is shown
  raw): Enter / leaving the field commits through `PATCH /api/doc/frontmatter`,
  Escape cancels, and the hover × ("Remove title") is the only way to *remove
  the `title` key*: emptying the field and leaving it restores the previous
  title (`page/title.ts`, `titlePatch` returns null for empty text). Source
  mode shows nothing extra for it: the title lives in the front matter, and a
  body that wants it refers to the metadata field explicitly. It is not a body node, so
  exports use Quarto's normal title block and the title appears once. Without
  a title the page shows only a faint, non-printing "Add title" on hover in the
  top margin (`.qw-title-add`); Insert ▸ Title shows and focuses an empty field
  (in source mode it adds `title: Title`). While the field has focus the style
  dropdown shows "Title". The title sits above the editor, so pagination counts
  it on page 1 (the layout pass measures from the editor's top). View > "Show
  authors and date (as printed)" (pref key `titleBlock`) adds the rest of the
  title block (subtitle, authors, date, abstract). Other metadata is edited in
  the Details (yaml) tab and in source mode.
- **Cross-references to unnumbered headings.** Quarto cannot number a `@sec-x`
  that points at a heading with `.unnumbered` / `{-}` (it prints "Section "). The
  @ list (`suggest.ts`, `xrefDetail`) therefore shows such a heading as "Link:
  <text>", and picking it (`controller.insertInText`) inserts `[Heading
  text](#sec-x)` (a link mark; in source mode the same markdown) instead of a
  cite. `derived.ts` `xrefText` renders an existing `@sec-x` to an unnumbered
  heading as the heading text, and `editor/xrefLinks.ts` decorates links whose
  href is `#sec-x` (also the wrong `sec:x` / `sec-x` forms, display only, the
  file is not rewritten) as cross-reference-looking links; Ctrl+click goes to the
  heading. Only headings with an explicit id are offered. Export needs nothing:
  `number-sections` is only added for `@sec-` text, and Typst gets its label
  filter for unnumbered ids (`typstLabels.ts`).
- **Paragraph styles** (toolbar dropdown; `editor/paraStyle.ts`, source:
  `setHeadingStyle` / `wrapTableNote` / `unwrapTableNote` / `sourceStyle` in
  `source/commands.ts`). Ids: `0` Normal, `1`–`4` Heading N, `1u`–`3u` Heading N
  (unnumbered) (levels 5–6 and `5u` shown when present), `note` Table note.
  Unnumbered adds the `unnumbered` class to the heading's attr (id, other
  classes and key-values kept; `{#sec-x}` → `{#sec-x .unnumbered}`, none →
  `{.unnumbered}`, `{-}` is read as unnumbered); a plain Heading N removes it.
  Unnumbered headings get no section number in the page view, outline, table
  of contents or cross-references (`derived.outline`). Table note wraps the
  paragraph(s) in `::: {.table-note}` (Normal inside one unwraps it); in visual
  mode the div takes the first wrapped paragraph's origin, so the save is an
  edit of that block.
- `{{< meta key >}}` (dotted keys allowed) is a `shortcode` inline atom shown as a
  chip with the current value; other shortcodes are neutral chips. Pandoc delivers
  shortcodes as `Str` runs; `pandoc/shortcode.ts` recognises them and the node keeps
  the original inlines (`orig`), so untouched text is saved as `keep` and edits
  elsewhere in the paragraph leave the shortcode byte-identical. New chips are
  written as raw markdown, and the server undoes Pandoc's `\<` escaping inside
  shortcodes (`restoreShortcodes`).
  A meta field renders as plain text in the surrounding style (highlight and a
  `Field: {{< meta x >}}` tooltip only on hover/selection).
- **HTML comments.** A raw html node whose text is entirely `<!-- ... -->`
  (`editor/htmlComment.ts`, `isHtmlComment`) stays in the document and is saved
  verbatim, but is `display: none` in visual mode; View > "Show HTML comments"
  (page pref `htmlComments`, class `qw-show-comments` on the sheet) shows it as a
  muted block/chip. `HtmlCommentSkip` moves a NodeSelection off a hidden comment.
- **Links.** Links never navigate the app's tab: `ui/links.ts` installs a capture
  click handler on the document; in the editor a plain click only places the
  cursor and Ctrl/Cmd+click opens a new tab, elsewhere (reference list, popovers,
  side panel) a click opens a new tab; `#anchors` are left alone and relative
  paths go through `files/`. The link popover has an Open button.
- **Page break and mode shortcut.** Insert > Page break (Ctrl/Cmd+Enter in visual
  mode, bound at priority 1 in `extensions.ts` so code/line-block bindings win)
  adds a paragraph holding only `{{< pagebreak >}}` after the enclosing
  top-level block (`controller.insertPageBreak`; source mode uses
  `inserts.pageBreak`); a paragraph that is only that chip is drawn as a dashed
  "Page break" rule (`.qw-pagebreak`, CSS `:has`). Ctrl/Cmd+Shift+E or F4
  switches Visual/Source from anywhere: a capture-phase window listener in
  `ui/App.tsx` (`ui/modeKey.ts`) so ProseMirror, CodeMirror and Vim never see it.
- **Reference list placement (`::: {#refs}`).** Pandoc/Quarto put the
  bibliography inside a Div with id `refs` (after any content it has), else at
  the end. An empty refs div is the `refsBlock` atom (`editor/schema.ts`; `json`
  holds the Div verbatim, so an untouched one is `keep` and attributes survive);
  its node view (`RefsView`) draws the live `bibliographyHtml` there (or a muted
  "References appear here" placeholder), selectable and deletable as one block.
  A refs div *with* content stays an editable `div`; its view draws the list
  after the content, as citeproc does. `derived.refsPos` is set when either
  exists, and the end-of-page `ReferencesSection` is then not drawn. Insert >
  "Reference list here" (`editor/refs.ts` `insertRefsTr`; source mode
  `inserts.refsDiv`) adds `::: {#refs}` / `:::` after the current top-level
  block, or selects the existing one. `:::{#refs}:::` on one line is *not* an
  empty div: Pandoc accepts colons after the attributes of an opening fence, so
  it opens a div that runs to the next closing fence (usually the end of the
  file, swallowing the appendices, so the list lands at the very end). The div
  view says so (`ONE_LINE_REFS_RE`, from the block's first source line) and
  offers "Put the references here" (`closeRefsDivTr`): an empty refs div
  followed by the former content, all with the div's origin, so the save is one
  reconciled edit of that block (in practice it adds a closing `:::` line after
  the user's fence line). The server's markdown writer is given an end marker
  when a refs Div is the last block, because Pandoc's writer drops a trailing
  one (`PandocService.write`).
- **Reference list heading.** The list comes with one heading, the same in the
  page view and every export: `reference-section-title` in the front matter
  ("References" when unset, none when empty), unnumbered, at the document's top
  heading level, and listed in the table of contents. A heading the writer put
  right before the list (or last inside the div) stands in for it. Double-click
  it on the page to rename it (`RefsHeading` in `ui/Page.tsx`; level from
  `derived.refsLevel`). Exports: `place_references` in `server/src/refsList.ts`,
  run by the template cover filter, or added to the export copy of a document
  without a qwrite template. In Typst it also writes `#bibliography` where the
  div stands and drops Quarto's own, which always goes at the end under its own
  "Bibliography" title. Decks are left alone.
- **Editor whitespace.** `.ProseMirror.qw-doc { white-space: pre-wrap }` overrides
  the injected `break-spaces`, so a space at a wrap point hangs at the line end.

## Document statistics

File > Document statistics… (or a click on the status bar's word count) opens a report
(`web/src/stats/`). `GET /api/stats` (`server/src/stats.ts`, cached on the text, tip, overrides and
review log) combines two pure functions in `core/src/stats.ts`:

- `documentStats(blocks, meta)` walks the Pandoc AST of the top-level blocks: words (body, headings,
  captions, footnotes; tables, code, math, citations, title and abstract counted apart), sentences
  (English heuristics: abbreviations, initials), readability (Flesch, Flesch-Kincaid, fog),
  sentence-length buckets, passive-looking and long sentences, hedges, MATTR lexical diversity, top
  terms, and per-section figures (sections start at the shallowest heading level used).
- `historyStats(versions)` walks every recorded version (`GitService.fullHistory`: the whole work ref
  of the branch in side mode, first-parent branch history in direct mode; attribution overrides
  applied; comment markup stripped) keeping, for each live token, the version that inserted it.
  Words are prose tokens only (no front matter, code, math, attributes, link targets, citation keys).
  It reports several measures, because authorship has more than one honest answer: *final* (words
  of the current text by who typed them), *drafted* (each sentence credited whole to the author of
  its earliest surviving word, unless that author holds under half of it, then to the majority
  author), *effort* (words inserted + deleted), *kept* (final / inserted), *role* (an author's final
  words in sentences credited to them = drafting, in others' = editing), who deleted whose words, the
  length over time by author, and activity per day. Above 1500 versions, consecutive versions by one
  author are merged.

**Text that predates the history.** A file carries no author, so the start version of a side
history (the text already in the file when QWrite first opened it) is credited to the pseudo-author
`PRE_HISTORY_AUTHOR` ("Pre-existing", neutral grey colour slot `prehistory`, `unknown: true` in
statistics). Nobody is asked. The authorship view shows it too: `ReviewService.baseAuthorship` diffs
the start version against the baseline and passes the result to `computeChanges` as `baseAuthorship`,
so baseline text that is still the start version's keeps its credit (the rest of the baseline is the
user's, as before; changes are not affected). An attribution override on the start version's sha
(`creditStart`, or `POST /api/attribute` from an older QWrite's question) replaces the credit.
Agents avoid the problem with the MCP tool `create_document {path, text, rationale}`: it creates an
empty file, opens it (the history starts empty) and records `text` as a version by the AI author,
a tracked change for the human to review (the skill tells agents never to write new documents with
their own file tools). With `template` the folder is prepared as File > New from template does
(`prepareFromTemplate`: template installed, pictures copied) and `text` may be left out: the
starter document is then the AI's first version.

The server adds review outcomes per author (`.qwrite/review-log.jsonl`), comment entries (open and
resolved), words per section by author and the authorship map (runs of authors per top-level
block, from the final words' offsets mapped back to the real text). The web renders one
self-contained HTML page (`stats/report.ts`: inline CSS and SVG, no scripts, deliberately terse:
the measures are explained here, not in the report) shown in a sandboxed frame. "Save as HTML…"
opens the in-app file dialog (mode `save`, listing `.html` files) in the document's folder with
`<doc>-statistics-YYYY-MM-DD.html`; `POST /api/stats/save {path, html, overwrite?}` writes it (409
when it exists, then the dialog offers Replace). Pages come from the page view's layout (visual
mode, not for an HTML preview).

## MCP tools

`create_document`, `get_document`, `get_selection`, `list_comments`, `propose_edit`,
`add_comment`, `reply_comment`, `resolve_comment`, `get_pending_changes`,
`check_render`, `list_references`, `add_reference`, `update_reference`,
`remove_reference`, `search_references`, `search_library` (the connected
Zotero library; `add_reference {zotero_id}` imports from it). Served over Streamable HTTP at
`/mcp` by the running app, and over stdio by `qwrite mcp`, which forwards to
the running app's HTTP endpoint and starts the app first when none is running
(again if it was quit meanwhile). The forwarder adds one tool of its own,
`open_document {path}`: it opens the file in the app and, when no browser tab
is connected, opens one.

## One app per machine (`server/src/launch.ts`)

`GET /api/health` answers `{ app: 'qwrite', pid, document, viewers }`. Before
starting, `qwrite [file]` probes the port: a running app is reused (the file
is opened in it with `/api/fs/open`, the browser brought up) unless `--new` or
`npm run dev`. `--background` starts the app as a detached, windowless process
and returns; the Windows shortcut (`scripts/install-shortcut.ps1` →
`scripts/qwrite-launch.vbs`) uses it. `POST /api/quit` (File > Quit QWrite,
`qwrite stop`) closes the app through `QwriteApp.onQuit`, set by the CLI.

Writing memory (`server/src/memory.ts`, `core/src/memory.ts`; plan in
docs/WRITING_MEMORY.md): `get_memory`, `propose_memory_update` and
`record_writing_samples`. Stores: `~/.qwrite/memory/` (user),
`<template dir>/memory/` (template), `<doc dir>/.qwrite/memory/` (project);
one `<name>.md` per memory, proposals in `<store>/proposed/`, decisions in
`<store>/memory-log.jsonl`, samples in `~/.qwrite/samples.yaml`. HTTP:
`GET /api/memory`, `POST /api/memory/accept {id, text?}`,
`POST /api/memory/reject {id, reason?}`, `POST /api/memory/delete
{scope, name, template?}`; event `memory-changed`. UI: Settings > Writing
memory (`web/src/memory/`).

## Page view

There is one view: the editor itself, drawn as a page styled from the
document's front matter. Code: `packages/web/src/page/` (pure style and
pagination, one ProseMirror decoration plugin, `page.css`) and
`ui/Page.tsx` (sheet, title block, table of contents, menu, status item).

- `derivePageStyle(meta, target)` follows Quarto's option names: top-level
  options, overridden by `format.typst` / `format.pdf` / `format.docx` /
  `format.html`. The page view is always a sheet, laid out as the first paged
  format listed (PDF or Word; PDF when none is), `pageTarget` in
  `page/style.ts`. There is no switch: the proof pane is where an output is
  chosen and seen exactly. View > "Show page breaks" off gives one continuous
  column (an HTML-like read; the sheet keeps its width, margins and cover).
  Preferences (zoom, page breaks, title block) are stored in localStorage per
  document path.
- **Matched**: paper size and orientation, margins (`margin: {x,y,...}`,
  `geometry`), font size, line height and `linestretch`, paragraph spacing and
  indent, justified vs ragged text, heading sizes, section numbers (the same
  numbers as the outline and cross-references: `derived.outline`), table of
  contents (`toc`, `toc-depth`, `toc-title`), `columns` (shown continuous),
  `{{< pagebreak >}}`. The title is always shown (and editable) when the
  front matter has one; the rest of the title block (subtitle, authors, date,
  abstract) unless View > "Show authors and date (as printed)" is turned off
  (on by default). Front-matter fields are labelled with their key on hover,
  in the title block and as `{{< meta key >}}` chips (`ShortcodeView`); a
  click on a chip holding text edits it in place (an input with the cursor
  where it was clicked; Enter or leaving saves the front matter, Escape
  cancels); lists and nested keys, and the title block's fields, open the
  Details tab.
- **Pictures** that fail to load are asked for again a few times
  (`retryImage`): right after a document is made or opened a request can
  reach the server before it has switched.
- **Approximate**: fonts (Libertinus, Aptos, Computer Modern are rarely
  installed; a metrically close system font is used and nothing is
  downloaded), pagination (blocks are measured and not split, except that
  paragraphs break between lines (widow/orphan control) and the items of a
  top-level bullet or ordered list are separate units, so a break can fall
  between two items: it is a node decoration on the first item of the next
  page (class `qw-li-brk`, CSS variables for the gap; `page.css` paints the
  page gap with pseudo-elements, since a widget cannot sit between `<li>`s),
  numbering continues because the DOM is unchanged. Nested list items and
  lists inside blockquotes are not split; headings
  keep with the next block, so a page can end earlier than in the export;
  blocks or items taller than a page overflow; the reference list is paginated
  per entry, both at the end of the page and in a top-level `::: {#refs}`
  block, whose entries are measured separately and get plain-DOM breaks
  inside the node view; a refs div with content is one tall block), LaTeX margins (KOMA defaults, unchecked), Word headers/footers,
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

### Decks (slides)

Plan and decisions: `SLIDES_PLAN.md`. A document whose first format is `revealjs` / `pptx` / `beamer` (or a
template's, `qwrite-revealjs`) is a deck: `deriveSlideStyle` makes the sheet one slide (Reveal.js `width` x
`height`, px taken as pt, from the front matter, else the template's `slides:`, else 1050 x 700), and the
plugin's `runSlides` lays out slides instead of pages: a slide starts at a heading at or above `slide-level`
(2) or a `---`, never because the sheet is full (`page/slides.ts` `layoutSlides`, pure). Widgets `.qw-sl-brk`
(`slideBreakDom`): `end` closes a slide (empty space, number, the `.qw-sl-over` shading when too long), `start`
opens the next; trailing `::: notes` sit between them on the desk (node decoration `.qw-sl-under`).
`pageLayout.over` lists slides that are too long (status bar). The title block is the title slide
(`.qw-slides > .qw-titleblock`, the sheet's height less its bottom margin).

A deck's outputs are Slides / PowerPoint / PDF (proof pane and File > Export; `isDeckMeta` on the server).
PowerPoint renders the template's `-pptx` format with the generated `reference.pptx` (`pptx.ts`, Pandoc's default
patched from the spec); the PowerPoint proof is laid out by PowerPoint automation, else LibreOffice. PDF renders
the Reveal.js format self-contained to `.<stem>.qwrite-print.html` and prints it with headless Edge/Chrome
(`deckPdf.ts`; msedge.exe can exit before the PDF is written, so `printDeck` waits for a complete file).

Slide tools (phase 3): `page/deck.ts` reads a deck's slides from the editor document (`deckSlides`), moves one
(`moveSlide`) and edits a slide's options as key-values on its heading (`withSlideOption`); `ui/SlidesTab.tsx`
is the Slides tab built on it, and the controller's `insertSlide` / `toggleBuild` / `insertColumns` /
`insertNotes` back the Slide menu. The plugin's `runSlides` also numbers build steps (`slideSteps`, node
decorations `.qw-step[data-qw-step]`) and passes the footer and logo (`PageConfig.slideFooter/slideLogo`) to
`slideBreakDom`. On the text side, core `deckOutline` (`deck.ts`) lists the slides for MCP `get_document`.

## Document folders and styles

Decisions and reasons: `DOCUMENT_FORMAT_PLAN.md`. A new document is a folder, `Crop report/`: `Crop report.qmd`,
`assets/`, its styles in `_extensions/qwrite/` (formats `qwrite-docx`, `qwrite-typst`, `qwrite-html`), `.qwrite/`,
and its own `.git/` unless it is inside a repository with commits or a remote.

- **Where a new document goes** (`docfolder.ts`, `placeNewDocument`): a folder of its own, except in a Quarto
  project or another document's folder. `gatherDocument` brings a loose document's styles, pictures and other
  files into a folder (Save a copy, Move to its own folder) and returns the same link changes as a function.
- **Styles** (`template.ts`): `installStyles` copies a template to `_extensions/qwrite/` and keeps its spec in
  `original.yml`, which names the template ("Based on") and is what *Reset to template* restores (`resetStyles`).
- **Apply template** (`applyTemplate.ts`, `POST /api/template/apply`): `styles`, `front` (also the cover, title
  block, imprint and contents; core `frontParts`) or `all`. YAML values never change; fields the new text prints
  are added. `front` and `all` first save the old text as `<name> (before template).qmd`. A document that shares
  its folder gets the template under the template's own name, beside the others'.
- **Pictures** (`pictures.ts`, `POST /api/picture`): inserted, pasted and dropped pictures are copied to `assets/`;
  one in the document's folder or Quarto project is used in place. Linked copies are refreshed on opening and when
  the original changes; one edited by hand is a conflict the web app asks about (`PictureConflicts.tsx`). Links:
  `.qwrite/links.json` for originals in the same repository, else `<git dir>/qwrite/<slug>.links.json`.
- **Move to its own folder** (`moveDocument.ts`, `POST /api/fs/own-folder`): `GitService.takeHistory` replays the
  side history at the new path with `git fast-import`, every version's links and formats changed alike, so pending
  changes stay pending and nothing else becomes one. The old file is deleted once the new one is open; its old
  refs, and pictures others may use, stay. In direct history mode it is refused while changes are pending.

## Templates

A QWrite template is one small YAML file, `_extensions/<name>/qwrite-template.yml`,
the source of truth for a Quarto custom-format extension. QWrite generates the
rest of the folder from it, and the generated files are committed beside the
spec, so a document with `format: { <name>-docx: default, <name>-typst: default,
<name>-html: default }` renders with plain `quarto render` too. Code:
`core/src/template.ts` (pure: normalise and validate the parsed YAML into a
complete `TemplateSpec`, lengths in points), `server/src/template.ts`
(generators as pure functions of the spec, then one I/O layer: generate,
staleness, resolution, listing, install), `web/src/page/style.ts` (preview),
`web/src/ui/TemplateEditor.tsx` (the Styles tab).

```yaml
name: jqas                 # folder and format names: jqas-docx, jqas-typst, jqas-html
title: JQAS manuscript
description: …
page: { paper: a4, orientation: portrait, margins: 2.54cm }   # a4 a5 a3 letter legal; margins: one length, {x, y} or {top, right, bottom, left}
fonts: { body: Times New Roman, heading: Times New Roman, mono: Consolas }
sizes: { body: 12, title: 16, subtitle: 13, h1: 14, h2: 12, h3: 12, h4: 12, caption: 11, table: 11, footnote: 10, table-note: 10, abstract: 11, header-footer: 11 }
spacing: { line: 1.5, before: 0, after: 6pt, indent: 0, table-line: 1.5, table-padding: 3pt }   # line: multiple of single, or a length (exact)
justify: false
headings: { numbered: true, style: [bold, bold, bold italic, italic], space-before: [18, 12, 12, 12], space-after: [6, 6, 3, 3] }
captions: { table: above, figure: below, label: plain, separator: ":" }   # label bold/italic: Typst only
colors: { heading: "#000000", link: "#000000" }
header: { left: "", center: "", right: "{title}" }   # placeholders {page} {pages} {title} {author}
footer: { center: "{page}" }                          # or `footer: none`
cover: { image: full-bleed, background: "#1F3A5F", color: "#FFFFFF", align: left, top: 9cm, title: 34, subtitle: 17, note: 11 }   # optional; `cover:` alone = defaults
```

Every key is optional (defaults: A4, 2.5 cm, Times New Roman 11 pt, 1.15
lines, 6 pt after paragraphs, centred page number). Bare numbers are points,
except margins, which need a unit. Unknown keys and placeholders are warnings;
wrong values are errors that name the key (`"page.paper": "b5" is not
supported …`) and stop generation, so nothing half-valid is written. Lists
for heading styles and spacing repeat their last entry for deeper levels.

**Generated** (each text file starts with "generated by qwrite from
qwrite-template.yml"; `_extension.yml` also holds `# qwrite-template-hash:`, a
hash of the spec text and the generator version):

- `reference.docx`: Pandoc's default reference document (`quarto pandoc
  --print-default-data-file reference.docx`, else `pandoc`) with
  `word/styles.xml` patched (document defaults, Normal, Body Text, First
  Paragraph, Compact, Title, Subtitle, Heading 1-6, Caption, Table Caption,
  Image Caption, Table Note, Footnote Text, Bibliography, Abstract, the
  "Table" table style with rules above and below the header row only; theme
  accent colours and heading theme fonts replaced; Normal, and so every
  paragraph style, has a right tab stop at the text width for `.right` spans), the `<w:sectPr>` of
  `word/document.xml` (paper, orientation, margins) and header/footer parts
  (one paragraph, left/centre/right on tab stops; `{page}` `{pages}`
  `{title}` `{author}` become PAGE, NUMPAGES, TITLE and AUTHOR fields; Pandoc
  writes title and author into the document properties). Zip entries carry a
  fixed date, so the same spec gives the same bytes. Ported from the former
  `templates/jqas/make_reference_docx.py`; for JQAS the styles read back
  identically (`readReferenceDoc`).
- Typst: format options in `_extension.yml` (`papersize`, `margin`, `mainfont`,
  `fontsize`, `section-numbering: 1.1.1` when numbered), a `page.typ` template
  partial (Quarto's own page set-up, so front-matter `papersize`/`margin`/
  `page-numbering` still win, plus header/footer, `par` leading/spacing/indent,
  heading/caption/table/footnote/link/code rules, and `article.with(...)` for
  the title's font and size; `horizontalrule` redefined as a full-width line
  in the heading colour, as in Word and HTML, where Quarto's is the middle
  half; `footer: none` sets `page-numbering: false` in `_extension.yml`, since
  Quarto numbers Typst pages by default and the string `none` reaches Typst
  as a bad pattern) and `qwrite-before.typ` (`include-before-body`:
  `set par(justify: …)`, which must come after Quarto's `article()`). Word
  line spacing maps to Typst leading as `1.2 × multiple × size − 0.66 em`.
- HTML: `qwrite-template.css` (body and heading fonts, size, line height,
  justification, indent, heading sizes and styles, captions, tables,
  footnotes) and `_brand.yml` (typography). Quarto 1.8 ignores `brand:`
  contributed by a format extension (checked), so the extension's html format
  uses only the CSS; `_brand.yml` is there for a document or `_quarto.yml`
  that names it.
- `_extension.yml`: `contributes.formats` with `common` (`tbl-cap-location`,
  `fig-cap-location`, `number-sections`, `crossref.title-delim`), `docx`,
  `typst`, `html`.
- The export's Lua filters, so a plain `quarto render` matches QWrite's
  export: `qwrite-typst.lua`, `qwrite-tables.lua` and `qwrite-right.lua`
  (below). The export adds its own copy of a filter only when the template
  does not provide it (`templateProvidesFilters`). Every template also runs
  `qwrite-cover.lua` (`at: post-quarto`, below).

**Covers, imprint, placed contents** (`server/src/cover.ts`; plan:
docs/TEMPLATES_PLAN.md phase 3). In a document on a qwrite template:

- The first top-level `::: {.cover}` div is the cover page. Its first picture
  is placed by `cover.image`: `full-bleed` (behind the text, cropped to fill
  the page), `page-width` (above the text, from one edge of the page to the
  other) or `full-width` (above the text, at text width or the picture's own
  `width`). The last two leave the title 7 cm: a taller picture is cropped
  (`page-width`) or narrowed (`full-width`). The text starts
  `cover.top` below the page's top edge, in `cover.color`, on
  `cover.background` (cover page only); a paragraph that is only a
  `[…]{.cover-title}` / `.cover-subtitle` / `.cover-note` span gets that size.
  The cover page has no header or footer, and the default title block is not
  printed (the metadata stays, so `{title}` in a header still works). A
  template without `cover:` draws the default cover (`defaultCover`).
- `::: {.imprint}`: the small print, at the foot of its page in Typst.
- `::: {.toc-here}` / `:::`: the table of contents where it stands
  (`toc-depth`, `toc-title`; Quarto's default title is "Table of contents").

The filter runs after Quarto's (so `{{< meta title >}}` is already filled in)
and sets `qwrite-cover: true` in the metadata when there is a cover. Per
format: **Typst** calls functions generated into `qwrite-before.typ`
(`qw-cover`: a `page()` with no header or footer, the background as `fill`
and a full-bleed picture as its `background`, the text padded down to
`top`; `qw-cover-title` etc.; `qw-imprint`: `v(1fr)` then small text), and
`page.typ` wraps Quarto's `article()` to drop the title block when the flag is
set (`authors: none`, not `()`, which would draw an empty grid and start a
blank page). The TOC is `#outline()`. **Word**: paragraph styles in
`reference.docx` (Cover Top, an empty paragraph whose space-before puts the
text at `top`; Cover Picture/Title/Subtitle/Note/Text; Imprint), bookmarks
`_qwcover_start` / `_qwcover_img`, a page break after the cover, `titlePg`
in the section (no header/footer on page 1), and Pandoc's title-block styles
hidden (`w:vanish`) in a template with a cover. Without a background or
full-bleed picture the cover text uses `cover.color`; with them Word alone
could not show them, so the reference document keeps the heading colour and
**qwrite's export** (`applyDocxCover`, after `unwrapDocxFloatTables`) adds
what a reference document cannot: the picture as a page-size anchored
drawing behind the text (`a:srcRect` crops it to the page's shape), the
background as a page-size one-colour PNG behind it, and the cover colour in
the cover styles (edited within each style: Pandoc rewrites `styles.xml`, an
empty `<w:rPr>` becomes `<w:rPr />`). A plain `quarto render` gives a
plainer cover: the picture at text width (no more than 9 cm high, so it stays
on page 1), text in the template's colours. The TOC is a TOC field (dirty, so
Word offers to update it on opening). **HTML**: CSS (`coverCss`) and the title
block hidden with `body:has(.cover)`; the TOC is a list of links.

**Page view**: `derivePageStyle` sets `cover` (the template's, or the default)
when the previewed format comes from a qwrite template; the sheet gets
`qw-cover-on` (and `qw-cover-bleed`) and `--cv-*` variables, and DivView
draws `.cover` as a page: the text area's height (so pagination starts the
next block on page 2), the background painted over the margins by
`::before`, a full-bleed picture absolutely placed over the whole sheet with
the text paragraphs stacked above it, the page break after it transparent
with no number. `.imprint` is small text (at the top of its page, not the
foot), `.toc-here` draws the generated contents (`PlacedToc`).

**Starter documents and New from template** (phase 1). A template folder may
hold `template.qmd` (Quarto's name) and `assets/` (pictures, `.bib`). `POST
/api/fs/new { path, template }` (`newDocumentFromTemplate`) installs the
template for the document's folder, copies `assets/` beside the document
(existing files kept) and writes the starter (never over a file). An installed
bundled template is a copy of its spec only, so its starter comes from the
bundled folder (`starterDir`; `listTemplates` marks it `starter`). `GET
/api/template/list?dir=` works with no document open. The start screen and
File > New from template… show the templates as cards
(`web/src/files/TemplateGallery.tsx`), then the file dialog in `new` mode with
the template.

**Template pictures**: `thumbnail.png` beside a template's spec is its starter's first page as rendered
(`makeTemplateThumbnail`: the starter made in a scratch project, rendered to Typst with `keep-typ`, page 1
drawn by `quarto typst compile --pages 1 --ppi 36`). Bundled ones are made by `node
scripts/make-thumbnails.mjs` (after a build) and committed; Save as template makes one in the background.
`TemplateInfo.thumb`; `GET /api/template/thumbnail?name=&dir=`. A template without one gets its picture from
`ThumbService` (`server/src/thumbs.ts`), which draws in the background, two at a time, and keeps the pictures in
`~/.qwrite/thumbs/` until the template or document changes. Lists asked for with `draw=1` start it; the web app asks
again while `thumbPending` (`whilePending`). Until then the card is drawn from the spec.

**Where templates come from**: the document's own `_extensions/`, My templates (`~/.qwrite/templates`) and the bundled ones; templates in other documents' folders are not offered. One with styles only starts a blank document (front matter only).

**Start screen gallery**: two tabs, *Recent documents* (first when there are any) and *New from a
template*. `GET /api/fs/recent-cards` (`server/src/gallery.ts`) reads each recent document's front
matter (title, subtitle, authors, the template its formats use) with its word count and dates; the
row's picture is its own first page (`makeDocumentThumbnail`: a scratch copy rendered without running code), else its
template's (`GET /api/fs/recent-thumb?path=&template=`, for recent documents only), else a plain page. `place` is the
document's folder, or its file when it shares a folder. A search box filters past eight cards. The recent list keeps 40 (File > Open
recent shows 12).

**Text from a template**: File > New from template credits the starter's text (QWrite's start
version) to `TEMPLATE_AUTHOR` ("Template", colour slot `template`), a human author who is not the user (an
attribution override with `self: false`, `ReviewService.creditStart(sha, 'template')`), inside `switchTo`'s
`onOpen` hook; documents credited "Template: <title>" by earlier versions count too (`isTemplateAuthor`).
A blank File > New credits its front matter (the title the user gave) to the user (`creditStart(sha, 'me')`).

**My templates and Save as template** (phase 1c). Templates are found in the
document's project `_extensions/`, then **My templates**
(`~/.qwrite/templates/<name>/`, `$QWRITE_HOME` replacing the home folder;
`libraryDir`), then the bundled ones (`sourceTemplateDir`); `TemplateInfo.source`
is `project`, `library` or `bundled`. *Use template* and *New from template*
install from My templates as from the bundled folder. File > Save as
template… (`web/src/files/SaveAsTemplate.tsx`, `POST /api/template/save-as`,
`server/src/saveTemplate.ts`) makes a template there from the open document, a
snapshot (no document changes):

- spec: the document's styles, with its own
  settings folded in (`settingsFromMeta`: `papersize`, `margin`, `mainfont`,
  `monofont`, `fontsize`, `linestretch`, `number-sections`, at the top level
  or under the template's formats) and its cover block's attributes (into
  `cover:`); `name`, `title`, `description` set; the source's comments kept,
  except beside values that changed; refused when it would have errors;
- `template.qmd`: the text without comments, `format:` renamed to the new
  template's formats (`formatWithTemplate`) and the folded-in keys removed,
  the cover fence without its attributes (`stripCoverAttrs`); with
  `keepText: false` only headings (each with "Write this section here."),
  cover, imprint, contents, references and page breaks (`headingsOnly`);
- `assets/`: the pictures, bibliographies and CSL file it refers to
  (`referencedFiles`), with the links rewritten.

A name used by a bundled template is refused; one already in My templates
needs `replace` (the dialog asks).

**Cover overrides**: attributes on the cover block override the template's
`cover:` for one document: `image`, `background` (or `none`), `color`,
`align`, `top`, `title-size`, `subtitle-size`, `note-size` (core
`COVER_ATTRS`, `coverWithAttrs`; a `title` attribute would be an HTML
tooltip, hence `-size`). Typst: the filter passes them to `qw-cover` /
`qw-cover-title` etc., whose parameters default to the template's values.
HTML: CSS variables (`--qw-cover-bg` …) in the div's style and a
`qw-cover-bleed` / `qw-cover-fullwidth` class, the template's values being
the variables' fallbacks. Word: qwrite's export reads the fence
(`coverDivAttrs`) and rewrites the cover styles in the exported file from
the effective cover (`docxCoverStyles(spec, { cover, exported })`, whole
styles replaced: `coverStylesXml`); a plain `quarto render` to Word ignores
them. The page view: `CoverView` (`editor/nodeviews/CoverView.tsx`) sets
`--cv-*` variables and `data-image` from the attributes. Cover settings are
edited in one place, the Styles tab's *Cover page* section, which shows the
attributes' values as the styles' and moves them there with the first change.
The cover's *Cover settings* button, a click on the cover picture and "Cover
settings…" in the right-click menu open it. A picture across the text width is
at most 9 cm high in every format, so a tall one leaves room for the title.

**Title block written in the document**: `::: {.title-block}` at the top of the
text replaces the title block Quarto makes from the front matter, so the source
holds everything the first page shows (the preprint starter uses it). It is not
a page of its own. Paragraphs holding only a `.tb-title`, `.tb-subtitle`,
`.tb-author` or `.tb-note` span get those looks (the template's title, subtitle,
body and caption sizes); `::: {.abstract}` (inside it or on its own) is the
abstract, its `[Abstract]{.abstract-title}` paragraph a centred heading. The
text is usually `{{< meta >}}` fields, which may index lists, 1-based
(`{{< meta author.2.affiliations.1.name >}}`): Quarto's shortcode cannot, so
the cover filter fills them in from Quarto's normalised `authors` and
`affiliations` (`resolve_meta`), and qwrite drops Quarto's warnings about them
from the export log (`quietIndexedMetaWarnings`). The same filter turns the
block into `qw-title-block` / `qw-tb-*` / `qw-abstract` calls (Typst,
`typstCoverDefs`), Block Title / Block Subtitle / Block Author / Block Note /
Abstract Heading / Block Abstract paragraphs (Word, `docxCoverStyles`) or
styled divs (HTML, `coverCss`), and sets `qwrite-cover`, so Typst and HTML print
no title block of their own. Word always prints Pandoc's from the metadata
(which stays, for the TITLE and AUTHOR fields): qwrite's Word export hides its
styles in that file (`hideTitleBlockStyles`); a plain `quarto render` to Word
shows both. The page view draws the block as printed (`DivView`, page.css
`.qw-title-block`) and hides the generated title block. A field chip edits an
indexed field in place (`editableMetaValue` / `setMetaField` in
`pandoc/shortcode.ts`: the whole top-level key, `author`, is written back).

**Right-aligned text**: `[text]{.right}` puts text at the right margin, for a
CV's dates (`### Senior Economist [2015 – present]{.right}`) or a letter's
date line (`server/src/rightAlign.ts`). Markdown has no tab stops, so a Lua
filter replaces the span: Word, a tab run (to the template's right tab stop;
with another reference document it reaches only the next default stop: Word's
positional tab `w:ptab` needs no stop but LibreOffice reads it as a plain
tab); Typst, `#h(1fr);` (the `;` ends the expression, so "(2004)" after it
stays text); HTML, the span with `style="float: right;"`; LaTeX, `\hfill`.
The export adds the filter when the text has a `.right` span
(`usesRightSpans`). The editor floats the span right too (`styles.css`).

**Regeneration**: a template is *stale* when `_extension.yml` is missing, any
output is missing, or its hash differs from the spec's. `POST
/api/template/generate`, the dialog's Regenerate, `qwrite template <folder>`
(CLI) and every export (for the templates the document's formats use, noted
in the export log) regenerate it. Files whose bytes are unchanged are not
rewritten. Exports render `--to <name>-docx` / `<name>-typst` /
`<name>-html` when the document lists them (`exportFormatKey`).

**Resolution** follows Quarto: `<name>-docx` names extension `<name>`, looked
up in `_extensions/<name>/` and `_extensions/<org>/<name>/` from the document
folder up to the repository or project root (`.git` or `_quarto.yml`). An
extension without `qwrite-template.yml` is a plain Quarto extension: listed
as `missing`, used by exports, never regenerated.

**Preview**: `GET /api/template` returns the parsed specs; `derivePageStyle(meta,
target, refDoc, templates)` applies the spec of the template the previewed
format uses (`baseFormat('jqas-docx') === 'docx'`). Word: the spec as the
reference-document style it generates (`templateReferenceStyle`), replaced by
a front-matter `reference-doc:` as in Quarto. Typst and HTML: the spec under
the front matter (`papersize`, `margin`, `fontsize`, `mainfont`,
`heading-family`, `monofont`, `linestretch`, `number-sections` win), plus
what front matter cannot say (heading sizes/styles, spacing, justification,
tables). Re-read on window focus, so edits to the spec in another program show
up.

**Editor**: the left pane's Styles tab (`web/src/ui/TemplateEditor.tsx`) edits
the document's styles as written: the raw YAML values (`GET
/api/template/spec`), changed through the pure helpers in `templateRaw.ts` (a
blank field removes the key, i.e. the default). Each change is normalised with
core's `normalizeTemplateSpec`, goes to the page at once (`setTemplateDraft`)
and is saved after 600 ms (`flushStyles`, also run by `DocController.flush`
through `flushHooks`); with errors nothing is saved. `PUT /api/template/spec`
carries the styles' folder, so a late save never lands in another document's.
`updateSpecText` sets only the keys that differ (comments stay). The form has
its own Undo. A value the YAML sets (`settingsFromMeta`) is shown as the YAML's,
with a button that moves it into the styles. When other documents in the folder
use the same styles (`used[].sharedWith`), the first change asks: move this one
to its own folder, or change them all.

**Bundled templates** (`templates/<name>/`, spec plus generated files, so each
folder is also a usable Quarto extension; those marked * have a starter
document): `jqas` (Journal of Quantitative Analysis in Sports submissions;
replaces `make_reference_docx.py` and `jqas-reference.docx`, now
`templates/jqas/reference.docx`), `article` (A4, 2.5 cm, 11 pt), `cv`* (a
classic CV or cover letter: A4, 2 cm, 10.5 pt Calibri, navy headings, no
header or footer), `cv-modern`* (Arial, teal), `letter`* (formal: Georgia,
sender block in `::: {.right}`), `letter-modern`* (a letterhead from the
level-1 heading and a rule), `report`* (full-bleed picture cover with white
text, imprint page, placed contents, numbered sections), `brief`* (policy
brief: coloured cover with a full-width picture), `preprint`* (arXiv-style:
New Computer Modern, title block and abstract from the front matter) and
`working-paper`* (economics working paper: a title page as a cover without
picture or colour, abstract, JEL codes, keywords; 12 pt, 1.5 lines). The CVs
and letters expect no `title:`: the name is the level-1 heading, sections are
level 2, a job is a level-3 heading with its dates in a `.right` span, and
`---` draws the rule under the contact line. The cover pictures are generated
(`node scripts/make-cover-art.mjs`), so there is nothing to license. A test
fails when a bundled spec changes without regenerating (`qwrite template
templates/<name>`) or has errors or warnings.

Limitations: one header/footer for all pages (no odd/even variants; the first
page differs only in a template with a cover, which has none there); page
numbering runs through the cover (it is page 1); cover overrides reach Word
only through qwrite's export; caption label styling is Typst only; heading weight in the preview
is that of level 1 (italics from the first italic level); Typst font names
must be installed (Typst falls back with a warning); `article.with` assumes
Quarto's default Typst template (a custom `typst-template.typ` without
`article` breaks `page.typ`).
