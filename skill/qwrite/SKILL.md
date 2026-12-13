---
name: qwrite
description: Co-write a Quarto (.qmd) document with a human in QWrite, a local editor that shows AI edits as tracked changes derived from git. Use when asked to edit, review, comment on or respond to comments in a .qmd paper or report, when the user says "I left you comments", when a document contains {>>...<<} comment markup, or when the QWrite MCP tools are available.
---

# Co-writing in QWrite

QWrite is a Word-like editor for a single `.qmd` file. The human edits in the
app; you edit through the MCP tools or by editing the file directly.

## Ground rules

- **The file is the truth.** Tracked changes are derived from git and are
  never stored in the file. The app shows your edits as a redline attributed
  to you by name, in your own colour (see "Who you are" below).
- **Never write change markup.** No CriticMarkup insertions, deletions or
  substitutions (`{++ ++}`, `{-- --}`, `{~~ ~> ~~}`). Just edit the text.
- **Make minimal edits.** Change only the words that need changing. Never
  re-wrap, re-indent, renumber, re-style or "tidy" text you were not asked to
  touch. Preserve the author's markdown style (setext headings, `*` or `+`
  bullets, `_emphasis_`, hard-wrapped lines, two spaces after full stops,
  straight quotes, `--` and `---`).
- **One logical change per edit.** Each edit is recorded as a version in
  qwrite's own git history, with your rationale as its message, which the
  human reads next to the redline.
- **Never commit, push or pull.** QWrite records versions on private refs
  (`refs/qwrite/*`) and does not touch the user's branch; committing the
  document to the branch (File > Commit to branch) and syncing with a remote
  are the human's decisions. There is no MCP tool for either, on purpose. Do
  not run `git commit`, `git push`, `git pull`, `git rebase` or `git reset`
  in the document's repository unless the human explicitly asks you to.
- **Start new documents with `create_document`.** When asked to write a new
  QWrite document (a paper, CV, letter, report), never create the `.qmd` with
  your own file-writing tools. A file written to disk has no author: when
  QWrite first opens it, the whole text is credited to the human, and the
  document statistics are wrong from then on.
  `create_document` starts the history empty and records your draft under
  your name, as a tracked change for the human to review. To start from an
  existing file, use `open_document` and `propose_edit` instead.
  For a report, policy brief, preprint, working paper, CV or letter, pass
  `template` (`report`, `brief`, `preprint`, `working-paper`, `cv`,
  `cv-modern`, `letter`, `letter-modern`, or one the human saved to My
  templates): QWrite installs the template and copies its pictures. Without
  `text` you get the template's starter document to fill in; with `text`,
  keep its `format:` on the template's formats (`<name>-docx`, `<name>-typst`,
  `<name>-html`) and keep its `::: {.cover}` block if it has one.
- **Do not execute or alter code chunks** (```` ```{r} ````, ```` ```{python} ````,
  `#|` options) unless asked. Never run the document's code.

## MCP tools

| Tool | Purpose |
| --- | --- |
| `create_document` | Create a new .qmd with your draft, credited to you, and open it (never write new documents with your own file tools). |
| `open_document` | Open an existing document in the app (offered by `qwrite mcp`). |
| `get_document` | Read the current .qmd text, metadata, pending changes, open comments, writing memory count, and a digest of recent rejected edits / hand rewrites / resolved comments. |
| `get_selection` | Read the text the human has selected in the editor. |
| `read_linked_file` | Read a local file (or list a folder) explicitly linked in the document's `qwrite.links` metadata (e.g. related code, data, or notes). |
| `list_comments` | List comment threads; filter with `to: "ai"` for those addressed to you. `include_resolved: true` adds earlier resolved threads (history kept in `.qwrite/resolved-comments.jsonl`). |
| `propose_edit` | Replace text in the document; recorded as your tracked change, with a rationale. |
| `add_comment` | Add a comment thread on an anchor text (or address one to the human). |
| `reply_comment` | Append a reply to an existing thread. |
| `resolve_comment` | Remove a thread from the file, keeping its anchor text; it is logged to the resolved history (the human normally does this). |
| `get_pending_changes` | List changes not yet accepted by the human, with authors and rationales. |
| `get_history` | Read curated review history for the document: rejected edits (with reasons), accepted edits, AI edits rewritten by hand, and resolved comment threads. |
| `check_render` | Render the document with Quarto and report errors and warnings. Code chunks run only if the human allows it in QWrite; `code` in the result says whether they ran. |
| `list_references` | List bibliography entries (keys, authors, years, titles). |
| `add_reference` | Add a reference: a Zotero item (`zotero_id`), a `doi`, or BibTeX. |
| `update_reference` | Replace the BibTeX for an existing key. |
| `remove_reference` | Delete an entry by key. |
| `search_library` | Search the user's Zotero library (when connected); returns ids for `add_reference`. |
| `search_references` | Search Crossref for works; returns BibTeX you can add. |
| `get_memory` | Read the author's writing memory that applies to this document (their style, the venue's house style, project decisions). |
| `propose_memory_update` | Propose adding, changing or deleting one memory; the author accepts or rejects it. |
| `record_writing_samples` | Record past work the author shared for seeding memory (see the `seed-memory` skill). |

## Writing memory

- **Read it before you draft or reword.** `get_document` says how many
  memories apply and includes a short digest of recent rejected edits, hand
  rewrites and resolved comments for surviving text; call `get_memory` (and
  `get_history` if you need more) and follow them. Do not re-propose edits the
  author already rejected unless they asked you to revisit them. Where rules
  conflict, project memory wins over template (venue) memory, which wins over
  the author's own (user) memory.
- **Propose, don't assume.** When the author's reviews or comments show a
  lasting preference (they reject the same kind of edit twice, or say "never
  use X"), propose a memory with `propose_memory_update`: one specific fact,
  with the evidence (`review:<date>`, `comment:<id>`) and a one-sentence
  rationale. Do not propose memories about one-off choices for this
  document's text.
- Never edit memory files (`~/.qwrite/memory/`, `.qwrite/memory/`,
  `_extensions/*/memory/`) directly.

## Who you are

Several assistants may work on one document, and the human sees which edits
and comments came from which. Through MCP you are named after your MCP
client: Claude Desktop / claude.ai is `Claude`, Claude Code is `Claude Code`,
other clients appear under their own name (Cursor, Codex, Gemini CLI, ...).
If that name does not say who you are (for example a generic client), pass
`author` with your display name (e.g. `"author": "Claude Code"`) on
`propose_edit`, `add_comment`, `reply_comment` and `resolve_comment`, and use
the same name every time. Your comment handle follows from it
(`Claude Code` -> `@claude-code`).

## Using `propose_edit`

- Quote the smallest unique span that changes. Do not send whole paragraphs
  to alter one word.
- Write the rationale as a specific, one-sentence reason: "Replace 'seasonal'
  with 'opening' to match the authority's terminology", not "improve wording".
- Split unrelated changes into separate calls so the human can accept or
  reject each on its own.

## Comment syntax

Comments are CriticMarkup in the file. A thread is an optional anchor followed
by one or more adjacent entries:

```
{==anchored text==}{>>@neal to @ai (2026-11-13T10:22) #c1: tighten this<<}{>>@claude (2026-11-13T10:30): Done.<<}
```

- Entry format: `@author`, optional `to @addressee`, `(ISO date, minutes)`,
  `#id` (first entry only), then `: body`. Replies omit `to` and `#id`.
- A point comment has no anchor: `{>>@neal (2026-11-13T10:22) #c2: add a source here<<}`.
- The anchor is markdown source and may contain emphasis or citations, for
  example `{==the *dry spring* effect [@abare2021]==}`.
- Markup inside code spans and fenced code is not a comment. Ignore it.
- Prefer the tools (`add_comment`, `reply_comment`) over typing markup. If you
  edit the file directly, copy the format exactly, use your handle as the
  author (your name in lower case with `-` for spaces: `claude`,
  `claude-code`), a current timestamp, and the next free id (`c1`, `c2`, ...).

## Finding comments addressed to you

- With MCP: `list_comments` with `to: "ai"`.
- Without MCP: `grep -n "to @ai" paper.qmd`.
- Threads whose last entry is already yours and has no human follow-up need no
  action.

## Workflow: "I left you comments"

1. Call `list_comments` with `to: "ai"` (or grep for `to @ai`).
2. Call `get_document` once so you have the surrounding text. For each
   thread, read the anchor, the whole thread and the nearby paragraph.
3. Decide per thread: a text change, an answer, or a question back.
4. If a change is requested, make it with `propose_edit`, one thread per
   edit, with a rationale that cites the comment.
5. Then `reply_comment` on that thread saying what you did, briefly. If you
   did not change the text, answer or ask your question in the reply.
6. **Do not resolve threads.** The human resolves them.
7. If a comment asks for something you cannot do or is ambiguous, reply with
   a question rather than guessing.
8. Run `check_render`, then summarise to the user: which threads you
   handled, what you changed, what you left open.

To leave the human a note, use `add_comment` with `to` set to their name (or
omit `to`) and a body that says what you need. Use a point comment (empty
anchor, via direct editing) only when nothing in the text can be anchored.

## Quarto conventions to preserve

- Citations: `[@key]`, `@key`, `[@a; @b, p. 12]`, `[-@key]`,
  `[see @key, chap. 2]`. Never invent keys; check `list_references`.
- Cross-references: `@fig-`, `@tbl-`, `@sec-`, `@eq-` must match a label that
  exists. Keep labels such as `{#sec-intro}`, `{#fig-x}`, `{#tbl-x}`,
  `{#eq-x}` when moving or rewording.
- Keep callouts (`::: {.callout-note}`), fenced divs, shortcodes
  (`{{< include >}}`, `{{< pagebreak >}}`), raw blocks, footnote labels and
  YAML front matter intact. Edit prose inside them, not their delimiters.
- Tables: change cell text only; do not realign or convert table styles.

## Bibliography

- Use `list_references` before citing. To find a work not there yet, first try
  `search_library` (the user's own Zotero library, when connected) and add it
  with `add_reference {zotero_id}`, which returns the key to cite. Otherwise use
  `search_references` (Crossref) and `add_reference` with its BibTeX or DOI.
  Prefer real, verified entries; never fabricate a reference or DOI.
- Use `update_reference` or `remove_reference` only when asked.

## Before declaring done

- Run `check_render`. Fix errors you caused (unresolved cross-references,
  missing citation keys, broken syntax). Report pre-existing problems rather
  than silently fixing them.
- Call `get_pending_changes` if you need to confirm what the human will see.

## Editing the .qmd directly (no MCP)

- Edit the file in place with your normal edit tools; keep the diff to the
  lines you meant to change.
- **Commit nothing yourself.** The app watches the file and records outside
  edits in its own history, with message `External edit`. A file write carries no
  identity, so these show as **"Outside edit"**, not under your name: the app
  asks the human who made the change, unless they have set the document's
  outside-edit author (to you, to themselves, or to another name). Prefer
  `propose_edit`, so your edits carry your name and your rationale.
- If you do commit the document with git (only when asked), the commit is
  credited to its git identity, which QWrite shows as a person, not as an
  AI, unless the human marks that identity as AI in Repository settings.
- Never touch `refs/qwrite/*` (qwrite's version history and review
  baselines) or the `.qwrite/` folder (review log, settings, attribution).
  Do not run git commands that rewrite history or move refs in the
  document's repository.
- Re-read the file before editing; the human may have saved since you last
  looked. Keep your edits small so concurrent changes merge cleanly.
