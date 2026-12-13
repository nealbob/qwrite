# Writing memory and document history — plan (v0.5)

Status: pieces 1 (memory format, stores, `get_memory` /
`propose_memory_update`, review in Settings > Writing memory) and 2 (the
`seed-memory` skill and `record_writing_samples`) are built; the rest is
planned and consolidated with the in-app AI runner, copyediting, and
transparency roadmap in [AI_PLAN.md](AI_PLAN.md). Not yet built from piece 1: a per-scope index file (the server lists
the store instead). This note covers six pieces that share one memory format
and one store.

## What we already record

QWrite keeps more history than the agent can see:

| Record | Where | Contents |
| --- | --- | --- |
| Review log | `.qwrite/review-log.jsonl` (`server/src/review.ts`) | Every accept/reject: the change (deleted and inserted text), author, author kind, AI rationale, reviewer, time |
| Resolved comments | `.qwrite/resolved-comments.jsonl` (`core/src/doc.ts`) | Whole threads with anchor, entries, who resolved them and when |
| Version history | git, `refs/qwrite/work/<doc>/<branch>` in side mode (`server/src/git.ts`) | One commit per AI edit and review action; AI commits carry the rationale and `Qwrite-Author-Kind: ai` |
| Attribution overrides | `.qwrite/attribution.json` | Re-attributed commits |

`get_document` returns only the current text, pending changes and open comments
(`server/src/mcp.ts`). Past accepts, rejects and resolved threads are not
available through any MCP tool, so an agent can re-propose an edit the author
already rejected.

**Principles:**

- Agents read curated summaries built by the server from these files. They
  never read git or the raw logs themselves. The server uses the git side
  history in one place: to find AI edits the author later rewrote by hand.
- QWrite owns the memory format, where memory is stored, and the author's review
  of it. The model work (reading samples, drafting memories) is done by the
  agent, the MCP client. QWrite makes no model calls of its own.

## 1. Memory: scopes, storage and format

### Scopes

| Scope | Location | Contents | Shared? |
| --- | --- | --- | --- |
| **User** | `~/.qwrite/memory/`, `~/.qwrite/samples.yaml` | Personal voice, preferences, spelling variant (e.g. Australian English), field, writing samples | No: the author's own |
| **Venue** | With the template (see below) | House style of a journal or organisation: JQAS, ABARES, an op-ed page | With the template |
| **Project** | `<project>/.qwrite/memory/` | Audience, agreed terminology, decisions made with co-authors | Yes, in the repo |
| **Document** | `.qwrite/` logs beside the document | Rejections, resolved threads, hand rewrites (derived, not stored separately) | Yes, if `.qwrite/` is pushed |

- **No accounts.** `~/.qwrite/` belongs to the logged-in user on the machine;
  that folder is the profile. To use it on several machines, make
  `~/.qwrite/memory/` its own small private git repo or a synced folder.
- **Co-authored documents.** Each collaborator has their own user memory;
  project memory is shared. The agent applies the style of the person who asked,
  or of whoever wrote the section (git identity on commits tells QWrite who
  wrote what).
- **Venue memory lives with templates.** QWrite's YAML templates already
  describe a venue's formatting; its house style, word limits and reviewer
  tendencies belong alongside. A document using the JQAS template then loads
  JQAS venue memory automatically.
- **Precedence.** Where rules conflict: project, then venue, then user. An
  ABARES report follows ABARES house style over personal voice; an op-ed follows
  personal voice within the outlet's limits.

### Format

One fact per Markdown file, with frontmatter, plus an index per scope (like
Claude Code memory). Readable and editable by the author.

```yaml
---
name: claim-first-paragraphs
kind: voice          # mechanics | voice | structure | terminology | dislike
applies_to:
  genre: [journal-article, report]   # journal-article, report, op-ed, referee-report, ...
  venue: [JQAS]                      # optional
  audience: [economists]             # optional
evidence: [sample:afl-2024, review:2026-11-12#c41]
---
Leads paragraphs with the claim, then the evidence.
> "Water prices rose because ... " (afl-2024, §3)
```

- **Genre, venue and audience are separate tags**, so a JQAS article for
  economists and an ABARES report for policymakers can share voice rules but
  differ on mechanics and structure. QWrite suggests a starting tag list; the
  author can add their own.
- **The template supplies the tags.** The agent loads memories whose
  `applies_to` matches the document's template; there is no picking a style by
  hand.
- **Mechanics are rules; voice is examples.** "Australian spelling, serial
  comma" can be listed and checked (in the manner of a copyeditor's style
  sheet). Voice needs quoted examples, as in brand voice guides' do/don't pairs.
- **Every memory cites its evidence**, so the author can see why QWrite believes
  it and consolidation can drop rules nothing supports any more.

### Tools

- `get_memory {scope?, applies_to?}`: matching memories for the open document.
- `propose_memory_update {scope, name, text, applies_to, evidence}`: shows in
  the same review interface as edits. The author accepts or rejects what QWrite
  learns about them.

## 2. Seeding memory from past writing (a skill, not a feature)

Before any QWrite history exists, memory can be seeded from the author's past
work. QWrite does no text extraction: Claude already reads .docx, PDF and
Markdown. The work is a `seed-memory` skill next to `skill/qwrite/SKILL.md`.

1. The author gives Claude (Code or Desktop) a set of documents and tags each
   one:
   - **genre, venue, audience**;
   - **authorship**: sole / lead and mostly mine / co-written / mostly others';
   - **stage**: draft / cleared or reviewed / published;
   - **notes**: tips the author would give anyway ("a co-author rewrote the
     discussion section").
   The author supplies authorship; the AI does not infer it.
2. **Attribute, don't discount.** Text shaped by co-authors or a clearance
   process tells you about house style, not about the author:
   - sole or mostly-mine samples → **user memory** (personal voice);
   - cleared or published organisational text (e.g. ABARES) → **venue memory**
     (what the final house style looks like after clearance).
   Drafting to the cleared style should save clearance rounds; drafting an op-ed
   wants the personal voice. Template-based loading picks the right mix.
3. **Draft/cleared pairs are the best samples.** A pre-clearance draft and its
   published version show exactly what clearance changes: the same kind of
   signal as rejected AI edits, from a different reviewer.
4. The skill asks for specific, checkable rules with quoted examples ("uses
   'we' in methods; avoids 'utilise'"), not adjectives ("clear, concise"), and
   groups them by genre and venue.
5. With large batches, work one genre at a time, then merge.
6. Output: memory files via `propose_memory_update` (plain files until it
   exists), and `~/.qwrite/samples.yaml` listing each sample's path and tags, so
   later sessions can reread a sample when they need an example.

Seeding first is also the cheapest test of the memory format before building
any interface for it.

## 3. Short-term memory (per document)

- **History digest in `get_document`.** A short block, newest first, limited to
  text that still exists: recently rejected edits (with rationale and reason),
  decisions from resolved threads, and AI edits the author rewrote by hand (AI
  version vs final version).
- **Rejected-span warning.** When `propose_edit` overlaps text where an AI edit
  was rejected, the result carries a note ("rejected a similar change here on
  12 Nov: …"). A nudge, not a block. It works even when the agent skipped the
  digest.
- **Reject reasons.** Optional one-click chips on reject: *meaning wrong*,
  *style*, *keep original*, *not now*, plus free text. Stored in the review
  log. "Reject all" is logged as a bulk action and treated as a weak signal.
- Possible tool: `get_history {section?, limit?}` for the full list when the
  digest is not enough.

## 4. Consolidation (long-term memory from use)

- A periodic or on-demand pass reads the review log, hand rewrites and resolved
  threads, and drafts memory updates with the evidence behind each, through
  `propose_memory_update`.
- **Who runs it.** The agent. QWrite prepares the evidence (`get_history`,
  review-log digest) and flags when a pass is due ("12 new reviews since the
  last consolidation" in `get_document`). It can also run on a schedule from
  the client. Later options: a direct API call from QWrite (needs an API key,
  billed per token), or MCP sampling, where the server asks the client's model
  to run the pass (client support varies).
- Past work (2) shows what the author produces; review history shows what they
  reject. Consolidation refines seeded memories with the second.

## 5. Agent feedback tool (development aid)

QWrite is still being built, and agents using it can see where context is
missing.

- **Tool:** `report_gap {task, missing, what_i_did_instead, would_have_helped}`.
  The description says: call only when you hit a real gap, guessed, or worked
  around a missing capability; most tasks should produce no note. The required
  `what_i_did_instead` field filters out vague notes.
- **Usage log.** The server records the sequence of MCP calls per session (tool,
  arguments summary, result size). It shows needs directly: re-reading whole
  documents, digging through resolved comments, edits later rejected.
- **Storage:** `~/.qwrite/agent-feedback.jsonl` and `~/.qwrite/usage.jsonl`,
  with the document path on each line. Never in the document's repo.
- **Off by default;** a setting turns it on.
- **Analysis:** treat notes as hypotheses. Act on a gap when the same specific
  need recurs across sessions and the usage log backs it up.

## 6. Sharing and publishing history

### What is shared today

- `companionFiles: 'commit'` (default): "Commit to branch" includes
  `review-log.jsonl`, `resolved-comments.jsonl` and `settings.json`
  (`server/src/repo.ts`).
- `syncReviewState: false` (default): the side-history refs and baselines stay
  local.
- `historyMode: 'direct'`: every autosave is on the branch and is pushed with
  it.
- `companionFiles: 'ignore'` writes only to the local `.git/info/exclude`, so a
  collaborator still on `'commit'` commits their own logs.

What the history contains: rejected text and AI rationales, frank comment
threads, names, timestamps, and a full record of how much AI wrote. Once pushed
to a public remote it cannot be fully withdrawn.

### Proposed default: share everything with collaborators

The working repo's remote is assumed private to collaborators. By default,
commit `.qwrite/` and push the side history too (`syncReviewState: true`), so
every collaborator and agent shares the same review state, digest and project
memory. User memory (`~/.qwrite/`) is never shared.

Cost: the side refs grow with every save. They are text-only trees, so this is
probably acceptable; check on a long document.

### Options for publishing a clean version later

**A. Publish action → clean branch on a separate public repo.** *(recommended
first step)*
"Publish…" builds a commit containing only the document, bibliography and
assets (no `.qwrite/`, no CriticMarkup comments), on a `publish` branch with its
own short history (one commit per release, parent = previous release). It pushes
that branch only, to a second, public repository added as a remote such as
`public`. (GitHub visibility is per repository: a private repo cannot have one
public branch.) The private repo keeps everything. Later, a GitHub Action in the
private repo could do the push.
Simple and safe, and needs no history rewriting. The working repo itself can
never become public, because its branches contain the `.qwrite/` history.

**B. Keep history off branches altogether.**
Store `.qwrite/` logs and memory on a ref (`refs/qwrite/meta/<doc>`) instead of
in the working tree, like the side history. Branches then never contain
history. Sharing becomes a question of which remotes receive `refs/qwrite/*`:
the private remote gets them, the public one does not.
Cleaner model, and the same repo could go public provided its history refs were
never pushed to that remote. A bigger change: companion files, merge (union
merge of JSONL needs a custom merge on refs) and plain-git collaborators who
expect files.

**C. Rewrite history before publishing** (`git filter-repo` to strip
`.qwrite/`).
Not recommended: it breaks every collaborator's clone, and copies already pushed
stay public. Keep it documented as a last resort only.

**D. Publish a summary instead of the raw history.**
Combine with A or B: the public release carries the authorship report or AI-use
disclosure (piece 7) but not the logs. Redaction levels: *statistics only*,
*statistics + per-section breakdown*, *full log*.

**Per-file sharing.** Whichever option: let each record be set separately, for
example share the review log but keep resolved comments private, or share
project memory but not the feedback log.

### Decisions needed

1. Default `syncReviewState: true` (share side history) — yes or no?
2. Start with A (Publish action), and consider B later?
3. Which records get per-file sharing settings?

## 7. Authorship report

- **Measures:**
  - Final-text attribution: character-level blame — who last inserted each
    surviving character.
  - Origin vs revision: AI-drafted then human-edited vs human-drafted then
    AI-polished, using the similarity between the AI's version and the final
    text.
  - Kind of AI contribution: copyediting (small, local edits) vs drafting (new
    sentences or arguments).
  - Review behaviour: accept/reject rates; how much accepted AI text was later
    rewritten.
  - Per-section breakdown, shown as a heatmap over the outline.
- **Summary:** an AI-written paragraph built from the computed numbers, usable
  as a journal AI-use disclosure.
- **Integrity:** a transparency record, not proof. Git history, author identity,
  `attribution.json` and the JSONL logs are all editable, and AI text pasted or
  typed in from elsewhere counts as human. Ways to make tampering visible:
  - hash-chain the review log (each line includes the previous line's hash);
  - signed commits for human edits;
  - third-party timestamping, or pushing to a remote the author does not
    control;
  - flagging implausible input, such as large insertions with no typing time
    (`outsideEditAuthor` already covers edits made outside the editor).

## Suggested order

1. **Memory format and seeding skill** (1, 2): `get_memory`,
   `propose_memory_update`, template tags, and the `seed-memory` skill. Gives
   memory useful content on day one and tests the format.
2. **Agent feedback tool and usage log** (5): small; collects evidence during
   normal use.
3. **Short-term memory** (3): digest, rejected-span warning, reject reasons.
   Add hash-chaining to the review log here, since it cannot be added
   retroactively.
4. **Sharing decisions and the Publish action** (6): settle before project
   memory starts to travel between collaborators.
5. **Consolidation** (4), shaped by what 2–3 show.
6. **Authorship report** (7).
