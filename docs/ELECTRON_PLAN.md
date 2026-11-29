# QWrite desktop (Electron): plan

Status: proposal, nothing built. Date: 2026-11-27.

## Goal

A QWrite you install and double-click: a window instead of a browser tab, `.qmd`
file association, native dialogs, git bundled, Quarto found or installed on first
run, and a one-step way to connect Claude. The editor, server and core are
unchanged; the browser/CLI mode keeps working from the same code.

Not goals for the first release: live multi-user editing, an in-app AI chat
(principle 3 stands: AI is a client), a Mac App Store or Microsoft Store build.

## What we already have

The existing design does most of the work:

- **One app per machine.** `launch.ts` already has `probe` (`/api/health`),
  `startDetached`, `openInApp`, `stopApp` and a build stamp that restarts an
  outdated server. A second `qwrite file.qmd` hands its file to the running app.
- **`qwrite mcp`** is a stdio forwarder that starts the app when an MCP client
  launches before it. Agents already have one fixed address: `127.0.0.1:4777/mcp`.
- **The UI is served by the server.** An Electron window just loads
  `http://127.0.0.1:4777/`; its origin is the server's own, so the Host/Origin
  checks in `app.ts` pass unchanged.
- **External programs go through one function**, `run()` in `server/src/util.ts`
  (`git`, `quarto`, `pandoc` by name on PATH), so pointing them at bundled or
  discovered binaries is a small change.
- **No native Node modules** in the server's dependencies, so packaging is simple.

## Architecture

```
QWrite.exe (Electron main process: supervisor)
├─ utilityProcess: the existing server (createQwriteApp + listen on 4777)
├─ BrowserWindow → http://127.0.0.1:4777/   (preload: small `qwriteDesktop` API)
└─ tray icon (Open QWrite, open document name, Quit)

Claude Desktop / Claude Code ──stdio──► `QWrite.exe mcp` (no window) ──HTTP──► :4777/mcp
```

- **Main process** owns the lifecycle: single-instance lock, starting and
  stopping the server, windows, tray, menus, file association, native dialogs.
- **Server in an Electron `utilityProcess`**, not in the main process, so a
  Pandoc or git hang cannot freeze the window, and a server crash can be
  restarted without losing the window.
- **New workspace `packages/desktop`**: `main.ts`, `preload.ts`, `tools.ts`
  (finding git and Quarto), `tray.ts`, builder config. The server learns
  nothing about Electron; the desktop app passes settings through env vars
  (`QWRITE_GIT`, `QWRITE_QUARTO`, `QWRITE_DESKTOP=1`).

## Decisions

Recommendations first; the ones marked **(you)** need your call.

1. **How agents reach the app: one server per machine, fixed port 4777.**
   Keep today's model. If 4777 is taken by something that is not QWrite, use the
   next free port and write `~/.qwrite/server.json` `{ port, pid, build }`;
   `qwrite mcp` reads that file before falling back to 4777. Small server change.
2. **One document at a time in v1** (as the server is now). Several windows /
   documents is a later phase (below) because it changes the server and every
   MCP tool.
3. **Closing the window: decided (2026-11-29), stay in the tray.** The window
   closes, the app stays in the tray so agents can keep working, and the first
   time it says so. Tray > Quit stops everything.
4. **When an agent starts first.** `QWrite.exe mcp` starts the app *in the tray,
   without a window* if it is not running (as `startDetached` does today), and
   `open_document` / the tray opens a window when needed.
5. **Git: bundle it** (`dugite-native`, MIT, the git build GitHub Desktop
   ships, roughly 30–50 MB). Without git nothing works, and many Windows users
   do not have it. A git already on PATH is not used unless the user picks it,
   so behaviour is the same on every machine (setting: "Use system git").
6. **Quarto: find it, don't bundle it in v1.** Look in, in order: the user's
   setting, PATH, the standard install folders (Windows
   `%LOCALAPPDATA%\Programs\Quarto\bin`, `C:\Program Files\Quarto\bin`; macOS
   `/Applications/quarto/bin`), and the copies inside RStudio and Positron (many
   R users have Quarto only that way). Not found: a first-run screen with the
   download link and a "Locate…" button. Quarto includes Pandoc, which covers
   `pandoc.ts`.
7. **Platforms: decided (2026-11-29), Windows first** (x64 and arm64), macOS
   in the release phase. Linux: an AppImage later if anyone asks.
8. **Packaging: electron-builder** (NSIS installer on Windows, dmg on macOS,
   `electron-updater` with GitHub Releases). Simpler than Electron Forge for
   auto-update.
9. **Menus: keep the in-app menus.** Add only a minimal native menu: on macOS
   the app and Edit menus are required for Cmd+C/V/Z to work at all. Native
   File menu later if it feels missing.
10. **Distribution: open.** GitHub Releases needs the repository (or a releases
    repository) to be public. Not needed until the release phase; test builds
    can be shared as files meanwhile.

## Changes outside `packages/desktop`

Small, and each keeps browser mode working (the web app detects
`window.qwriteDesktop`; without it, nothing changes):

| Where | Change |
| --- | --- |
| `server/src/util.ts` | `run()` maps `git` / `quarto` / `pandoc` to `QWRITE_GIT` / `QWRITE_QUARTO` when set |
| `server/src/launch.ts`, `cli.ts` | write and read `~/.qwrite/server.json`; `qwrite mcp` uses it; when `QWRITE_DESKTOP` is set, "start the app" means start QWrite.exe, not a detached Node server |
| `server/src/app.ts` | count connected `qwrite mcp` forwarders in `/api/health` (only if decision 3 takes the alternative) |
| `web/src/files/` | Open / New / Save a copy as use native dialogs when `qwriteDesktop` exists; the in-app `FileDialog` stays for browser mode |
| `web/src/ui/App.tsx` | `beforeunload`: Electron does not show a "leave page?" prompt, it silently refuses to close. The desktop app handles closing instead: main asks the page to flush, waits, then closes |
| `web/src/ui/links.ts`, `Toolbar.tsx` | external links → default browser; exports and `files/` links → `shell.openPath` (an exported .docx opens in Word, not a browser download) |
| `ui/` File menu | "Quit QWrite" calls the desktop app's quit when present; "Show in folder" uses `shell.showItemInFolder` |

## Phases

### 0. Spike (1–2 days): find out what bites

Throwaway branch. Check the things that could change the plan:

- The ESM server (`"type": "module"`) runs in `utilityProcess` from inside an
  asar archive, including `buildStamp`, the bundled templates folder (likely
  needs `asarUnpack`) and the web `dist`.
- `QWrite.exe mcp` works as a stdio server when Claude Desktop and Claude Code
  launch it (Electron is a GUI-subsystem program on Windows; pipes should work,
  but this must be seen working). Fallback: ship a small `qwrite-mcp.js` run
  with `ELECTRON_RUN_AS_NODE=1`.
- git (dugite) and Quarto spawned from the packaged app; long Windows paths and
  paths with spaces.
- An unsigned build installs and runs on a clean Windows machine or VM.

Done when: a window shows a real document from a packaged build, and Claude
Code edits it through `QWrite.exe mcp`.

**Result (2026-11-27, branch `spike/electron`, `packages/desktop`).** Done, on
Windows 11 arm64, Electron 45.5, electron-builder 26.18, tested on port 4790
with a scratch `QWRITE_HOME` so the real app on 4777 was untouched.

- *Server in `utilityProcess`*: works unchanged, in dev and from inside
  `app.asar` (ESM, `buildStamp`, web `dist`, git auto-init, changes). The window
  connects (`viewers: 1`). File > Quit (`/api/quit`) ends the server and the app
  quits with it.
- *Templates in asar*: read and copied out of the archive fine (`template/use`
  wrote all files incl. `reference.docx`); `asarUnpack` of `templates/` is not
  needed so far but kept.
- *Quarto and git from the packaged app*: found on PATH; a Word export with
  tracked changes worked (`<w:ins w:author="Spike test">`). Bundled git
  (dugite) not tried yet: phase 2.
- *stdio MCP*: running the forwarder **in the Electron main process fails**:
  Chromium starts GPU and network processes, they clash with the running
  window's profile cache, and the process crashes before answering
  initialize. **Fix in place**: `QWrite.exe mcp` immediately spawns itself with
  `ELECTRON_RUN_AS_NODE=1` running `cli.js mcp`, stdio inherited (and a separate
  userData, no GPU, for the brief parent). Tested with a stdio client against
  the packaged exe: initialize, 20 tools, `get_document`, `propose_edit` (shows
  as a tracked change by its author). So the Claude config is just
  `"command": "…\\QWrite.exe", "args": ["mcp"]`; no env vars.
- *Agent first*: with no app running, `QWrite.exe mcp` starts a **headless**
  server (the existing `startDetached`, now plain-Node QWrite.exe). Opening the
  GUI later attaches to it. Phase 1 should make this start the tray app
  instead, so there is one kind of running QWrite.
- *Size*: 375 MB unpacked without git (`app.asar` 19 MB, the rest is
  Electron), 475 MB with git.

**Second round (2026-11-29).**

- *Bundled git (dugite-native 2.56.1)*: works with git removed from PATH:
  init, status, side history, Commit to branch, all through the bundled
  `resources/git/cmd/git.exe` (the server's `run()` now takes `QWRITE_GIT`,
  `QWRITE_QUARTO`, `QWRITE_PANDOC`: `programFor` in `util.ts`; the desktop app
  sets `QWRITE_GIT`, `QWRITE_USE_SYSTEM_GIT=1` opts out). It reads the user's
  global config (identity found) and ships Git Credential Manager and ssh, so
  Sync should work for https and ssh remotes. Not tried: a real push. It is
  100 MB unpacked, twice the estimate. Its default branch is `master` unless
  the user's config says otherwise (same as Git for Windows).
- *Per-architecture git*: `scripts/fetch-git.mjs` downloads dugite's git for
  x64 and arm64 into `vendor/git-<arch>` (`npm_config_arch`); electron-builder
  bundles `vendor/git-${arch}`.
- *x64 build*: built on this arm64 machine (`--x64`) and run under Windows'
  x64 emulation with its x64 git: window, git, `QWrite.exe mcp` and a Quarto
  export all work.
- *NSIS installer* (arm64, test build without the `.qmd` association and
  shortcuts): 153 MB. Silent per-user install (`/S /D=…`) needs no admin and
  writes only the HKCU uninstall entry; the installed app runs with its own
  git; the silent uninstall removes the folder and the entry (it finishes in
  the background a few seconds after the command returns) and leaves
  `%APPDATA%\QWrite` (window profile, logs), as configured. **The install took
  about 3 minutes** with only 605 files: probably extracting the 150 MB
  archive plus Defender. To look at in phase 2 (compression level, or
  shipping git as one archive unpacked on first run).
- *Real Claude Code*: works. A one-off `claude -p --mcp-config …
  --strict-mcp-config` run (no change to the Claude config) with
  `"command": "…/QWrite.exe", "args": ["mcp"]` read the document and made
  the edit through the packaged app; QWrite credited it to "Claude Code"
  automatically (from the client's name). Phase 0 is complete.
- *Still not tried*: Claude Desktop registration, a clean machine, the
  `.qmd` file association (registering it may make QWrite the default opener:
  check what electron-builder writes before shipping it).
- *Spike shortcuts to replace in phase 1*: unsaved-edits close waits a fixed
  1.5 s after the page's `beforeunload` starts a flush; window close quits the
  app (no tray); exports open via the URL in the default browser.

Try it: `cd packages/desktop && npm install && npm start` (dev), or
`npm run pack` (stages, fetches git, packs) then `release/win-arm64-unpacked/QWrite.exe`; `npm run dist` builds x64 and arm64 installers.

### 1. Minimal shell (3–5 days)

- `packages/desktop` workspace; `npm run dev:desktop` (Electron on the Vite dev
  server) and `npm run build:desktop`.
- Single-instance lock; a second launch with a file → `openInApp` and focus.
- Server in `utilityProcess`, restarted if it dies; the window shows
  "Reconnecting…" (the websocket already reconnects).
- If a CLI-started QWrite already holds 4777: reuse it when the build stamp
  matches, else stop it and start our own (the existing rule).
- Window: size and position remembered; title = document name; close follows
  decision 3; tray icon.
- Security: `contextIsolation`, `sandbox`, no `nodeIntegration`; navigation
  limited to the server origin (`will-navigate`, `setWindowOpenHandler`);
  permissions denied except clipboard read for that origin (the table paste in
  `review/contextMenu.tsx` uses it).
- Preload API: `pickOpen`, `pickSave`, `pickFolder`, `showInFolder`, `openPath`,
  `quit`. Web app uses it where listed above.
- Minimal native menu (macOS needs it; Windows: hidden menu bar).

Done when: you use the desktop app instead of the browser for a week of real
writing.

**Status (2026-11-29): built, on `spike/electron`; the week of real use is next.**

- *Tray and closing*: closing the window saves, hides it and keeps QWrite in
  the tray (a one-time balloon says so); tray click or a second launch shows
  it again; Tray > Quit / File > Quit save, stop the server and exit. A
  deliberate server stop (exit 0: `/api/quit`, `qwrite stop`) ends the app; a
  crash restarts the server on the same document (at most 3 times a minute).
- *Save before hide / quit*: main sends `qwrite:flush`, the page runs
  `controller.flush()` and answers (8 s limit); the page's `beforeunload`
  guard is off in the desktop app. Tested: text typed through the debug port
  and the app quit at once (no autosave possible) was on disk.
- *Agent first*: `QWrite.exe mcp` passes `QWRITE_DESKTOP_EXE`; the server's
  `startDetached` then starts `QWrite.exe --background` (tray, no window)
  instead of a bare server. Tested. It starts on the start screen; reopening
  the last document there might be friendlier.
- *Bridge* (`preload.cjs`, typed in `web/src/desktop.ts`): `pick` (native
  open / save / folder dialogs: the in-app `FileDialog` runs them instead of
  its chooser), `openPath` (exports open in their default app: a .docx in
  Word), `quit`, `onFlushRequest`. Browser mode unchanged.
- *Window*: size, position and maximised state remembered (kept on screen);
  title = document name (`document.title`, also in browser tabs).
- *Not tested by me*: the native dialogs and an export opening in Word (they
  need someone at the window), Tray > Quit by mouse (the same `quitAll` as
  the tested path).
- *Noise*: a second launch prints Chromium cache warnings before the
  single-instance lock hands over; harmless, no console in normal use.

### 2. Installable (about a week)

- `tools.ts`: find git (bundled) and Quarto (decision 6); pass them to the
  server; Settings > Tools shows what was found and lets you change it.
  Bundled git is a private copy in QWrite's folder: never on PATH, never
  replacing the user's git, sharing their `~/.gitconfig`; "Use system git"
  (today `QWRITE_USE_SYSTEM_GIT=1`) becomes a setting.
- **Quarto missing**: download link and "Locate…", plus an optional one-click
  install (e.g. `winget install Posit.Quarto`) after the user confirms.
- First-run check, a short screen before the start screen: Quarto found (and
  version), git identity set (if not, a form for name and email; QWrite writes
  `git config --global` only after the user presses Save), AI apps (below),
  and one optional line for code (below). The installer itself asks nothing:
  people install AI apps and Pythons later, so these steps must be reachable
  again from Settings anyway.
- **Connect AI apps** (first-run step and Settings > AI apps; replaces the
  Claude-only helper). Detect, then let the user confirm; never change another
  app's settings without that.
  - Detection: each app leaves traces. Claude Code (`claude` on PATH,
    `~/.claude.json`), Claude Desktop (config in `%APPDATA%\Claude\`), Codex
    CLI (`codex` on PATH, `~/.codex/`), Gemini CLI (`gemini` on PATH,
    `~/.gemini/`), Cursor and VS Code (their settings folders).
  - Screen: "Found on this computer: … Connect QWrite to: [x] … [ ] Gemini
    (not found)", detected apps ticked; which apps need a restart.
  - Connecting: the app's own command where it has one (`claude mcp add -s
    user qwrite -- "<path>\QWrite.exe" mcp`, `codex mcp add …`, Gemini's MCP
    add), else its config file (Claude Desktop JSON or the `.mcpb` Desktop
    extension once it exists, Codex `config.toml`, Gemini `settings.json`,
    Cursor / VS Code MCP files), with a backup of any file edited. Every app
    also gets "Copy the command" for doing it by hand or for apps QWrite does
    not know. Check each app's current commands and formats when building.
  - All apps run the same `QWrite.exe mcp`; authorship comes from each
    client's own name (`clientDisplayName` in `mcp.ts`): check Codex, Gemini,
    Cursor and unknown clients come out as readable names.
  - **Agent instructions for every app**: the QWrite skill
    (`skill/qwrite/SKILL.md`) is Claude-only; Codex reads `AGENTS.md`, Gemini
    `GEMINI.md`. Put the core guidance in the MCP server's `instructions`
    (sent to every client on connect) and keep the Claude skill for extras.
- **Python and R: not checked at install** (only documents with code need
  them).
  - On demand: opening a document with code chunks while "run code" is on
    checks for a working interpreter (`analyzeCode` already knows the
    languages); if none, a one-line note ("This document runs Python code,
    but no Python with Jupyter was found: Settings > Code, or export without
    running code") instead of a failed export.
  - A machine-wide default Python and R (new), used when a document has no
    choice of its own; the per-document setting in Settings > Code overrides
    it.
  - First run: one optional, skippable step ("Do you write documents that run
    code? Choose your usual Python and/or R") listing what QWrite finds (PATH,
    the `py` launcher, conda / Miniforge environments, R installs) with
    version and missing Quarto packages. The same picker opens from the note
    above, with "Use for this document" or "Make it my default".
- **Faster install**: the test installer took about 3 minutes (see phase 0):
  try a lower compression level, or ship git as one archive unpacked on first
  run.
- electron-builder NSIS installer: per-user install (no admin), `.qmd`
  association ("Open with QWrite", not the default unless the user picks it),
  Start-menu entry, optional `qwrite` command on PATH for terminal users.
- Logs: server and main-process logs to `%APPDATA%\QWrite\logs`, with
  Help > "Open logs folder".

Done when: 5–10 people who write in Quarto install it from the installer alone
and connect their AI app without asking you. This is the usage test from the earlier
discussion.

### 3. Several documents (1–2 weeks, only if the test says people want it)

- Server holds a set of open documents: `openServices` per path in a map,
  routes take the document from the URL (`/d/<id>/api/...`) or a header, the
  websocket subscribes per document.
- MCP tools take an optional `path`; without it they use the most recently
  focused document (what agents do today keeps working).
- One window per document; the tray lists them.

### 4. Public release (about a week, plus waiting for certificates)

- Windows signing (Azure Trusted Signing is the cheap route; an unsigned app
  shows SmartScreen warnings and auto-update is unreliable).
- macOS build, Apple Developer account ($99/yr), hardened runtime and
  notarization; Quarto paths and login-shell PATH on macOS (apps started from
  Finder do not see the shell's PATH).
- Auto-update via `electron-updater` and GitHub Releases, with release notes in
  the app.
- Crash reporting: local only by default; anything sent off the machine is
  opt-in.
- Claude Desktop extension (`.mcpb`) and a Claude Code plugin (skill + MCP
  config), so "Connect Claude" becomes one click.

## Risks

- **stdio from the Electron executable** (phase 0 settles it; fallback ready).
- **asar and file paths**: anything the server reads as a folder (templates,
  web `dist`) or passes to Quarto must be unpacked. Phase 0 finds them.
- **Two QWrites**: a CLI dev server and the desktop app on one machine. Dev
  stays on another port (as now); the build-stamp rule handles the rest.
- **Size**: Electron (~100 MB) plus git (~40 MB). Acceptable for a desktop
  app; Quarto stays a separate install.
- **Antivirus and SmartScreen** on unsigned Windows builds during testing:
  expected; tell testers how to proceed.

## Rough total

Phases 0–2, enough for real users to test: about 2–3 weeks. Phases 3 and 4
depend on what that test shows.
