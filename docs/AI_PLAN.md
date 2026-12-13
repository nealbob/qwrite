# QWrite AI Features — Master Plan

This plan extends [WRITING_MEMORY.md](WRITING_MEMORY.md) with the remaining work to finalize QWrite's AI co-writing experience: short-term document history, agent feedback, an in-app AI panel powered by local agent CLIs, automated copyediting, volume-triggered memory consolidation, clean publishing, and lightweight authorship transparency.

## Design decisions

- **Local agent CLIs, no API keys (for now).** QWrite invokes the user's installed local agent CLIs (`claude`, `gemini`, `codex`, or a custom command) headlessly against QWrite's local MCP server, using existing subscriptions and authentication. Direct API-key providers remain a possible later addition.
- **Right-pane `AI` tab.** Routine co-writing actions (agent/model selector, Copyedit, Respond to `@ai` comments, Consolidate memory, free-text prompt) live in a third tab in the right side panel alongside `Changes` and `Comments`. External desktop/agent apps remain ideal for long, multi-turn exploratory work.
- **Copyediting: on-demand by default, opt-in auto-copyedit backup.** Copyediting uses a fast, low-cost model profile under a distinct author name (`Copyeditor`), scoped strictly to mechanics, spelling, grammar, and terminology. Automatic idle copyediting (on blocks changed since the last pass) is available as an opt-in toggle.
- **Memory scopes stay cleanly separated.** Personal writing memory (`~/.qwrite/memory/`) is private to the author's computer and never enters a document repository. Only project memory (`.qwrite/memory/`), template/venue memory (`_extensions/<template>/memory/`), and document review logs live in the document repository.
- **Clean publishing via separate public repo (Option A).** The working repository stays private with full `.qwrite/` history; a "Publish…" action pushes a clean commit (document, bibliography, assets only — no `.qwrite/`, no CriticMarkup comments) onto a `publish` branch of a separate public remote.
- **Process transparency, not cryptographic proof (for now).** Lay the small, non-retroactive foundations now (hash-chained review log, typed-vs-pasted counts on editor saves, explicit disclosure of attribution overrides in the authorship report). Defer RFC 3161 external timestamping and standalone verification bundles until users or journals ask for them.

---

## Current status

- **Built (all 5 phases):**
  - MCP server ([mcp.ts](../packages/server/src/mcp.ts)) with 21 default tools (`get_history` and `read_linked_file` added; `report_gap` opt-in), automatic client attribution, document `Purpose` + allowlisted linked-file context, and one-click MCP client setup ([aiClients.ts](../packages/server/src/aiClients.ts)).
  - Writing memory v1 (Pieces 1–2 of [WRITING_MEMORY.md](WRITING_MEMORY.md)): `user` / `template` / `project` stores, `get_memory`, `propose_memory_update`, `record_writing_samples`, `seed-memory` skill, and review UI in File > Writing memory….
  - **Phase 1:** SHA-256 hash-chained `.qwrite/review-log.jsonl` + verifier, optional reject-reason chips in the Review UI, server-side history digest in `get_document`, `get_history`, git hand-rewrite detection, and rejected-span warnings in `propose_edit` ([history.ts](../packages/server/src/history.ts)).
  - **Phase 2:** Machine-level AI config & opt-in agent telemetry (`report_gap` + `~/.qwrite/usage.jsonl` + `~/.qwrite/agent-feedback.jsonl`, off by default) ([aiConfig.ts](../packages/server/src/aiConfig.ts)).
  - **Phase 3:** Headless local CLI runner (`claude`, `gemini`, `codex`, `custom` — no API keys), live `POST /api/ai/check` connection verification, dedicated **Settings > AI Agents** tab ([AiAgentsSettings.tsx](../packages/web/src/ui/AiAgentsSettings.tsx)), customizable **Quick Prompts** (`Copyedit`, `Rewrite`, `First draft`, `Respond to @ai comments`, `Update writing memory`, plus user-defined custom quick prompts with per-agent model selection, shortcuts, and copy-prompt export), right-pane **AI** tab ([AiTab.tsx](../packages/web/src/ai/AiTab.tsx)) with auto-adapting global scope (`Document` / `Section` / `Selection`), editor right-click `AI quick prompts` submenu, opt-in idle auto-copyedit on changed blocks, and free-text prompt ([aiRunner.ts](../packages/server/src/aiRunner.ts)).
  - **Phase 4:** Volume-triggered memory consolidation watermark, UI badge, `get_document` nudge, and one-click consolidation via the CLI runner ([consolidation.ts](../packages/server/src/consolidation.ts)).
  - **Phase 5:** Clean-branch **"Publish clean copy…"** to a separate public repository (Option A; strips `.qwrite/` and CriticMarkup comments) ([repo.ts](../packages/server/src/repo.ts)), lightweight editor typed-vs-pasted telemetry, and **Process & transparency** + suggested AI-use disclosure in the Authorship Report ([report.ts](../packages/web/src/stats/report.ts)).
- **Deferred (by design):** Direct API-key backends; RFC 3161 external timestamping and standalone verification bundles.

---

## Phase 1 — Short-term Document History & Review Signals

Gives agents awareness of recent document decisions so they stop re-introducing rejected edits, and starts hash-chaining the review log.

1. **Hash-chained review log & reject metadata** (`packages/core`, `packages/server/src/review.ts`, `packages/server/src/history.ts`):
   - Add SHA-256 hash chaining (`prevHash`, `hash`) to every new line in `.qwrite/review-log.jsonl` plus a verifier (`verifyReviewLog`).
   - Record optional `reason` (`meaning` | `style` | `keep-original` | `not-now`), optional `note`, `bulk: true` on bulk actions (`rejectAll` / `acceptAll` with multiple changes), and short surrounding `contextBefore` / `contextAfter` snippets so pure-insertion rejections can still be located later.
2. **Reject-reason UI chips** (`packages/web/src/review/`):
   - Preserve 1-click `Reject` speed; add a compact `Reject ▾` reason picker offering 1-click chips (*Meaning wrong*, *Style*, *Keep original*, *Not now*) and an optional short note.
3. **Server-side history digest & git hand-rewrite detection** (`packages/server/src/history.ts`):
   - Build a curated, newest-first digest limited to text/anchors still present in the current document (or requested section): recent non-bulk rejected edits, AI edits later rewritten by hand (detected from git history, excluding review rejects), and resolved comment threads.
   - Include a compact history digest block in `get_document`.
4. **Rejected-span guardrail & `get_history` MCP tool** (`packages/server/src/mcp.ts`):
   - On `propose_edit`, check whether the target span overlaps a surviving previously rejected AI edit and append a clear nudge/warning to the tool response.
   - Register `get_history` (`{ section?, kind?, include_bulk?, surviving_only?, limit? }`) for deeper inspection and later memory consolidation.
   - Update `QWRITE_MCP_INSTRUCTIONS` and [skill/qwrite/SKILL.md](../skill/qwrite/SKILL.md).

## Phase 2 — Agent Feedback & Usage Telemetry

Low-effort development aid (Piece 5 of [WRITING_MEMORY.md](WRITING_MEMORY.md)), off by default:

1. Add opt-in `report_gap { task, missing, what_i_did_instead, would_have_helped }` MCP tool writing to `~/.qwrite/agent-feedback.jsonl` (never inside the document repo).
2. Log MCP call summaries (tool name, argument summary, result size, duration, document path) to `~/.qwrite/usage.jsonl` when enabled in Settings.

## Phase 3 — Right-Pane `AI` Tab, Local CLI Runner & Copyediting

Brings routine AI editing directly into QWrite without API keys or chat-window bloat.

1. **Headless CLI runner** (`packages/server/src/aiRunner.ts`):
   - Adapters for detected local CLIs: Claude Code (`claude -p`), Gemini CLI (`gemini -p`), Codex (`codex exec`), and optional custom command.
   - Runs against the active QWrite MCP server with MCP-scoped tool permissions, streaming progress/status over WebSocket, with cancellation and timeout handling.
2. **Task profiles** (Settings > Connections / AI):
   - Map `assistant`, `copyedit`, and `consolidation` profiles to a detected CLI + model flag (e.g. cheap/fast model for `copyedit`, main model for `assistant`).
3. **Right-pane `AI` tab** (`packages/web/src/ui/SidePanel.tsx`, `packages/web/src/ai/`):
   - Agent/model selector at the top.
   - **Copyedit** action (Selection / Section / Document) attributing edits to `Copyeditor`, restricted by prompt to mechanics, spelling, grammar, punctuation, and `mechanics`/`terminology`/`dislike` memories.
   - **Auto-copyedit** opt-in toggle (backup option): after idle pause, runs `copyedit` strictly on blocks modified since the last copyedit commit SHA (excluding the active cursor paragraph).
   - **Respond to `@ai` comments** action showing live count of open `@ai` threads.
   - **Consolidate memory** action (wired to Phase 4).
   - **Prompt box** with scope chip (`Selection` / `Section` / `Document`) and live activity/cancel bar.

## Phase 4 — Volume-Triggered Memory Consolidation

Turns accumulated review history into durable writing-memory proposals without relying solely on ad-hoc agent discretion.

1. Track a consolidation watermark (`lastConsolidatedAt`, review count, rejection/rewrite count) per document/user store.
2. Surface a quiet UI badge on the `AI` tab / Writing memory menu and a one-line hint in `get_document` once the volume threshold is crossed (e.g. 15+ new review decisions or 5+ rejections/hand rewrites).
3. Wire **"Consolidate memory"** to invoke the Phase 3 `consolidation` profile with `get_history` + `get_memory(all: true)`, submitting candidate rules through `propose_memory_update` for human accept/edit/reject in File > Writing memory….

## Phase 5 — Sharing, Clean Publishing & Authorship Transparency

1. **Sharing & Publish action** (Piece 6 of [WRITING_MEMORY.md](WRITING_MEMORY.md)):
   - Decide/expose `syncReviewState` default and per-file `.qwrite/` sharing settings.
   - Add **"Publish…"** action that creates a clean commit (document, bibliography, assets only — no `.qwrite/`, no CriticMarkup comments) on a `publish` branch and pushes to a separate public remote.
2. **Lean authorship transparency** (Piece 7 of [WRITING_MEMORY.md](WRITING_MEMORY.md)):
   - Record lightweight `charsTyped` / `charsPasted` / `pasteCount` counters on editor saves.
   - Surface a transparent **Provenance & Integrity** block in [report.ts](../packages/web/src/stats/report.ts): typed vs. pasted share, manual attribution overrides, outside edits, pre-existing text, and `.qwrite/review-log.jsonl` hash-chain status.
   - Optional AI-drafted journal AI-use disclosure paragraph built from the computed stats.
   - *(Deferred: RFC 3161 external timestamping and standalone verification bundles.)*
