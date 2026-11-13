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
computeChanges(versions: Version[]): ChangeSet & { authorship: AuthorRange[] }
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
then saves any pending edits (which merges) and reloads.

## Git model

- The document must be inside a git repository; if it is not, the server runs
  `git init` in its folder on first open.
- **Authors.** The human is `git config user.name/email`. The AI author is
  `Claude <claude@qwrite.local>` (overridable per MCP call via `author`).
- **Auto-commit.** Each editor save commits the document (that path only) as
  the human. Consecutive autosave commits by the same author are squashed
  (amend) when HEAD carries the trailer `Qwrite-Autosave: true` and is not on
  any remote branch. An edit made outside the app (file watcher sees content
  the server did not write) is committed as the AI author with message
  `External edit`. MCP `propose_edit` commits as the AI author with the
  rationale as the commit message. AI commits are never squashed together, so
  each keeps its rationale.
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
| `POST /api/changes/:id/accept` | | `ChangesResponse` |
| `POST /api/changes/:id/reject` | | `{ doc: DocPayload, changes: ChangesResponse }` |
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
| `GET /files/*` | | Static files from the document's folder (images) |
| `GET /exports/*` | | Rendered export files |
| `WS /ws` | | `ServerEvent` messages |
| `POST/GET/DELETE /mcp` | | MCP Streamable HTTP endpoint |

Comment endpoints called from the editor act as the human author; the same
operations through MCP act as the AI author.

## MCP tools

`get_document`, `get_selection`, `list_comments`, `propose_edit`,
`add_comment`, `reply_comment`, `resolve_comment`, `get_pending_changes`,
`check_render`, `list_references`, `add_reference`, `update_reference`,
`remove_reference`, `search_references`. Served over Streamable HTTP at
`/mcp` by the running app, and over stdio by `qwrite mcp` (which forwards to
the running app's HTTP API, for clients that only launch stdio servers).

Writing memory (`get_memory`, `propose_memory_update`) is planned for v0.5.
