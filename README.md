# QWrite

QWrite is a local-first, Word-like editor for [Quarto](https://quarto.org) (`.qmd`)
documents, designed for a human and AI agents to write together. It keeps the
plain-text `.qmd` file as the single source of truth, shows who changed what as
word-level tracked changes derived from git, and exports to Word, PDF (Typst),
and HTML.

In the spirit of the Julia Programming Language, QWrite is all about being 'Greedy': why not have the best of Microsoft Word and the best of Quarto Markdown in one-place?

https://github.com/user-attachments/assets/bb749eb3-820c-4b5c-abcb-3c272b5d4844

> **Status:** Early alpha (`v0.1.0`). Expect rough edges and changing interfaces.
> Keep backups or commit to git—do not rely on it for the only copy of an important document.

## Download (Desktop App — Windows & macOS)

Download the latest installer from the [**Releases page**](https://github.com/nealbob/qwrite/releases/latest).

Two builds are available for each platform:

- **API build (`*-api.exe` / `*-api.dmg`) — Recommended for most users.** Connect directly to Anthropic, OpenAI, Gemini, or local Ollama by pasting an API key in **File > Settings… > AI**. No separate AI CLI required.
- **CLI build (`*-cli.exe` / `*-cli.dmg`)** — Runs your locally installed AI CLIs (`claude`, `gemini`, `codex`, or custom).

Both builds also expose QWrite's built-in MCP server so external agents (Claude Code, Claude Desktop, Cursor, etc.) can co-edit documents with you.

### Installing & prerequisites

- **Unsigned alpha warning (Windows):**
  - **Browser download blocked:** In Edge, hover over the download → **`...`** → **Keep** → **Show more** → **Keep anyway**. In Chrome, press `Ctrl+J` → **Keep dangerous file**.
  - **SmartScreen popup:** On *"Windows protected your PC"*, click **More info** → **Run anyway**.
- **Unsigned alpha warning (macOS):** Drag QWrite to Applications. If macOS says the app can't be opened or is from an unidentified developer, right-click **QWrite.app** → **Open** (or run `xattr -cr /Applications/QWrite.app` in Terminal).
- **Quarto (for exporting):** Install [Quarto](https://quarto.org/docs/get-started/) so QWrite can export to PDF, Word (`.docx`), and HTML. Editing, tracked changes, and AI co-writing work even before Quarto is installed.
- **Git:** Bundled with the Windows desktop app (if you already have `git` on your `PATH`, QWrite uses it so your existing credentials and SSH keys work automatically). On macOS, install Xcode Command Line Tools (`xcode-select --install`) if `git` is not already installed.

Once installed, open QWrite and click **Getting Started Guide** on the start screen to tour the editor, tracked changes, comments, and templates.

## Running from source

### Requirements

- Node.js 20 or later
- [Quarto](https://quarto.org) (which bundles Pandoc), on `PATH`
- git, on `PATH`

### Quick start

```sh
npm install
npm run build
npm start -- path/to/paper.qmd
```

This starts the local server on port 4777 and opens the editor in a browser
tab. If the document is not in a git repository, QWrite runs `git init` in its
folder on first open.

You can also start with no file (`npm start`): the editor shows a start screen
(New, Open, recent documents), and **File** has New, Open, Open recent, Save a
copy as, Export, Show in folder and Close. A browser page has no native file
paths, so QWrite has its own file dialog, backed by `/api/fs/*` on the local
server (it lists folders and only opens or creates `.qmd` / `.md` files).
Recent documents are kept in `~/.qwrite/recent.json`. The formatting toolbar
works in both Visual and Source mode (in Source it edits the markdown); the
**View** menu holds the source colour scheme, line numbers and soft wrap (also in File > **Settings… > Editor**, which stays in sync with it; Zotero lives in Settings > Zotero).
Document metadata is edited in the Details (yaml) tab; in the text, reference it with
`{{< meta title >}}` (shown as a chip in the visual editor).

**Templates.** A QWrite template is one small YAML file,
`_extensions/<name>/qwrite-template.yml`: paper, margins, fonts, sizes,
spacing, heading and caption styles, header and footer. From it QWrite
generates a Quarto extension beside it (a Word `reference.docx`, Typst
settings, HTML CSS and `_brand.yml`), so the document uses
`format: { <name>-docx: default, <name>-typst: default }` and still renders
with plain `quarto render`; the page preview follows the same spec. **File >
New from template…** starts a document from one; **File > Apply template…**
gives an open document another's styles, and its cover or whole text if you
ask. Each document keeps its own copy, in `_extensions/qwrite/`: the **Styles**
tab of the left pane has every setting, with the installed fonts to pick from
(Quarto's Typst list), and saves as you change them. The YAML can still be
edited in a text editor; exports
regenerate the files when it changed (or run `qwrite template
_extensions/<name>`). Commit the `_extensions` folder.

Development mode, with hot reload for the web UI (Vite on port 5173,
proxying to the server):

```sh
npm run dev -w @qwrite/server -- paper.qmd
npm run dev -w @qwrite/web
```

## Code in documents

Quarto runs a document's code chunks (`{python}`, `{r}`) and inline
expressions when it renders, so exporting such a document runs its code and
puts the output in the PDF, Word or HTML file. **Settings > Code** shows what
code the document has and lets you:

- switch running code off (also **Run … code** in File > Export); the code is
  then shown without its output;
- choose the Python (a `python.exe` or an environment folder) and the R that
  Quarto uses, with a **Check** button;
- let AI agents run code when they check the render (off by default).

These settings stay on this computer, never in the document or its repository.

## How tracked changes and comments work

Tracked changes are never written into the file. Each save by the human is
recorded as a version by the human, each edit by an AI agent is recorded
under that agent's name (Claude, Claude Code, Cursor, ...) with its rationale
as the message, and edits made to the file outside the app are recorded as
**"Outside edit"** (see below). These versions are kept in qwrite's own git
history, not on your branch (see [Working with git](#working-with-git)). The app compares the document with
a baseline (the last state you reviewed), attributes each word to its author,
and displays the differences as a redline. Accepting a change moves the
baseline; rejecting a change rewrites the file and records the decision in
`.qwrite/review-log.jsonl`. Word export can include pending changes as native
tracked changes.

Comments are stored in the file as CriticMarkup, for example
`{==anchored text==}{>>@neal to @ai (2026-11-13T10:22) #c1: tighten this<<}`.
A comment may be addressed to the AI, can hold replies from either side, and
is resolved by the human. The editor saves only the lines you change, so
paragraph wrapping, list markers and other formatting choices in the file are
left as they were. The `fixtures/` folder holds documents in varied styles
that are used to test this.

## Working with git

QWrite needs the document to be in a git repository (it runs `git init` if
it is not). It works well in a repository that also holds code.

**What QWrite records, and where.** Every version of the document (your
autosaves, each AI edit, each outside edit, each reject) is recorded on a
private ref, `refs/qwrite/work/<document>/<branch>`, holding only the
document. Your branch, your index and anything you have staged are never
touched: in `git status` the document is simply a modified file until you
commit it. The last reviewed state is `refs/qwrite/base/<document>/<branch>`.
Each branch has its own history and review state; on a branch QWrite has not
seen before, it starts fresh (nothing pending). Beside the document, the
`.qwrite/` folder holds the review log, the document's settings and author
corrections.

**Committing.** The indicator next to "Saved" shows the branch and whether the
document is *Uncommitted* or *Committed*. File > **Commit to branch…** makes one
normal commit on the checked-out branch, as you, with a message you edit (a
suggestion is built from the rationales of the edits since your last commit).
It contains only the document, its `.qwrite/` files and its bibliography if
they changed, never other files you have staged or modified. Your hooks run
and your signing settings apply; if a hook refuses, nothing is committed and
the hook's output is shown. Committing does not accept anything: pending
changes stay pending until you review them. You can also commit with git
yourself; QWrite notices.

**Syncing.** File > **Sync** (or the Sync button) commits first if needed, then
fetches, brings in the remote's commits (a fast-forward, or a merge commit;
never a rebase) and pushes. It uses your existing git sign-in; QWrite never
asks for or stores passwords, and if git needs you to sign in it says so (run
`git push` once in a terminal). If the remote's commits conflict with yours, or
other uncommitted files are in the way, QWrite changes nothing and tells you to
merge outside qwrite. A branch that is not on the remote yet can be published
from the same dialog. The badge on the Sync button shows commits to send (↑)
and to receive (↓) as of the last fetch; QWrite only fetches when you sync,
press "Fetch now", or turn on the background check in Settings > Repository.

**Collaborators.** Edits that arrive by sync appear as tracked changes by the
person who committed them, in their own colour. Anyone committing with a git
identity other than yours is shown as a person (not as an AI, and not as
you): their changes are always tracked, even when "Track changes" is off.
In File > **Settings… > Repository** you can mark an identity as AI (an agent
committing with git), keep `.qwrite/` out of git on this computer (it is then
listed in `.git/info/exclude`, not in your `.gitignore`), and share the
review state through the remote, so that pending changes and their authors
appear on another computer after a sync.

**Clone.** File > **Clone repository…** clones an https or ssh URL (or a local
repository) into a new folder and then lets you open or create a document in it.

**What QWrite never does.** It never commits to your branch on its own, never
pushes or pulls unless you press Sync, never rebases, never rewrites your
history, never stores credentials, and never lets an AI agent commit or push
through its tools. The older behaviour, a commit on the branch for every save,
is still available as "Directly on the branch" in Settings > Repository;
documents edited that way are moved to qwrite's own history when opened, with
their pending changes kept.

## Starting QWrite from an icon (Windows)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-shortcut.ps1
```

creates a QWrite shortcut on the Desktop and in the Start menu. It starts the
app without a console window and opens the start screen; if QWrite is already
running it just opens a tab on it. The app keeps running in the background
until File > Quit QWrite or `qwrite stop`. From a terminal, `qwrite
--background [file.qmd]` does the same, and a second `qwrite file.qmd` opens
the file in the running app instead of starting another one.

## Connecting Claude

`qwrite mcp` is a stdio MCP server that forwards to the app and **starts the
app in the background if it is not running**, so Claude connects whether or
not QWrite was opened first. It also offers `open_document`, so you can ask
Claude to open a file in qwrite.

Claude Code (all projects):

```sh
claude mcp add -s user qwrite -- node /path/to/qwrite/packages/server/dist/cli.js mcp
```

The running app also serves the tools over HTTP at
`http://127.0.0.1:4777/mcp` (`claude mcp add --transport http qwrite
http://127.0.0.1:4777/mcp`); that form only connects while the app is running.

Claude Desktop: add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "qwrite": {
      "command": "qwrite",
      "args": ["mcp"]
    }
  }
}
```

If `qwrite` is not on your `PATH`, use `npx` or the full path to the built
CLI as the command.

### Who made which edit

Every author gets their own colour (you are blue; each AI, each collaborator
and "Outside edit" has a stable colour of its own), in the redlines, change cards, comments, the
status bar and the authorship view. The Changes tab filters by author.

- **MCP clients are named automatically** from the name the client sends when
  it connects: Claude Desktop / claude.ai shows as `Claude`, Claude Code as
  `Claude Code`, other clients under their own name. To choose the name
  yourself:
  - HTTP clients: add `?author=<name>` to the URL
    (`http://127.0.0.1:4777/mcp?author=Cursor`) or send the header
    `X-Qwrite-Author: <name>` (URI-encode non-ASCII names);
  - stdio clients: `"args": ["mcp", "--author", "My Assistant"]` (without
    `--author`, `qwrite mcp` passes on the name of the client that started it);
  - an agent can also pass `author` on each tool call.
- **Editing the .qmd in another editor (or by an agent writing the file).** A
  file write carries no identity, so QWrite cannot tell who made it. If the
  new text is already committed in git (you or an agent ran `git commit`),
  the commit's author is used. Otherwise the edit is credited to the neutral
  author "Outside edit" and QWrite asks: *"The file was changed outside
  qwrite. Who made this change?"* — Me, one of the AI authors seen in the
  document, or another name, optionally "Always use this for this document".
  The per-document setting `outsideEditAuthor` (`ask`, `me` or a name, in
  `.qwrite/settings.json`) stores that choice. Edits credited to you follow
  "Track changes" like your own typing.
- **Correcting a mistake:** "Change author…" on any change card. The
  correction is stored in `.qwrite/attribution.json`; git history is never
  rewritten.

To teach an agent how to work in a QWrite document, install the skill by
copying `skill/qwrite` into `~/.claude/skills/` (so that
`~/.claude/skills/qwrite/SKILL.md` exists). Copy `skill/seed-memory` the same
way to let an agent seed your writing memory from past work.

## Writing memory

Assistants read what QWrite knows about your writing with `get_memory` before
drafting, and suggest additions with `propose_memory_update`. Nothing is kept
until you accept it under File > Writing memory…, where you can edit a
proposal first, reject it, or delete memories. Memory lives in three places:

- **You:** `~/.qwrite/memory/` — your own voice and preferences.
- **Template:** `<template>/memory/` — a venue's house style (a journal, an
  organisation), so it travels with the template.
- **Project:** `.qwrite/memory/` beside the document — decisions for this work.

Each memory is a Markdown file with front matter (`kind`, `applies_to` genre /
venue / audience, `evidence`). A document's tags come from its template
(`memory:` in `qwrite-template.yml`) and its front matter
(`qwrite: {genre: report, venue: abares}`). To seed memory from past work, give
an agent with the `seed-memory` skill a few papers and say which were mostly
yours. See [docs/WRITING_MEMORY.md](docs/WRITING_MEMORY.md).

## Documentation

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design, document
pipeline, git model, HTTP API and MCP tools.

## Licence policy

QWrite is released under the MIT licence. Every dependency that is linked
or bundled must be permissively licensed (MIT, Apache-2.0, BSD or ISC).
Pandoc and Quarto are GPL-licensed and are used only as external programs
that QWrite invokes; they are not linked or bundled.

## Roadmap

- v0.1 to v0.3 (in progress): visual editor with minimal-diff saving,
  git-derived tracked changes, comments, MCP server, bibliography and
  citation support, export.
- v0.4: tables and a page view.
- v0.5: writing memory (`get_memory`, `propose_memory_update`, seeding from
  past work); next, history digests and agent feedback (docs/WRITING_MEMORY.md).
- Later: richer table editing, more citation styles in the editor, and
  support for multi-file projects.
