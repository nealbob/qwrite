---
name: seed-memory
description: Seed QWrite's writing memory from an author's past work. Use when the author shares (or points to) past papers, reports, op-eds or drafts and asks you to learn their writing style, set up or "seed" their writing memory, or summarise how they write for a venue (a journal, an organisation such as ABARES). Needs the QWrite MCP tools (get_memory, record_writing_samples, propose_memory_update).
---

# Seeding writing memory from past work

QWrite keeps a writing memory: one fact per memory, which assistants read with
`get_memory` before drafting. You turn the author's past work into proposed
memories. **Nothing is saved until the author accepts it** in QWrite
(File > Writing memory…), so propose freely but carefully, and never write the
memory files yourself.

## 1. Gather the samples and the author's tags

Read the documents the author gives you (uploads, file paths, a folder). Then
ask, in one message, for anything you were not told about each sample:

- **genre** — journal-article, report, op-ed, referee-report, brief, blog, ...
- **venue** — the journal or organisation (jqas, abares, ...), if any
- **audience** — economists, policymakers, general public, ...
- **authorship** — `sole`, `lead-mostly-mine`, `co-written` or `mostly-others`
- **stage** — `draft`, `cleared` (been through review or an organisation's
  clearance) or `published`
- **notes** — anything else ("a co-author rewrote the discussion", "this is the
  pre-clearance draft of the cleared version I also sent")

**Never guess authorship.** The author knows which work was mostly theirs;
you do not. If they do not say, ask. Record the answers with
`record_writing_samples` (ids are short slugs: `afl-2024`, `abares-wm-draft`).
Link a draft and its cleared version with `pair`.

Call `get_memory` with `all: true` first: if memories exist already, update
them (reuse their `name`) rather than adding duplicates.

## 2. Attribute, don't discount

Text shaped by co-authors, editors or a clearance process is not noise: it
shows a venue's house style rather than the author's own voice.

| Samples | Go to | Scope |
| --- | --- | --- |
| `sole` or `lead-mostly-mine` | The author's personal voice and habits | `user` (with `applies_to` when a rule holds only for some genres) |
| `cleared` / `published` organisational or journal text | What that venue's final text looks like | `template` if a document using that venue's template is open; otherwise `user` with `applies_to: {venue: [...]}` |
| `co-written`, `mostly-others` | Venue conventions only, never personal voice | as above |

**Draft/cleared pairs are the most valuable samples.** Compare them
paragraph by paragraph: what clearance changed (hedging added, terms
replaced, sentences shortened, claims softened, headings renamed) is exactly
what drafting for that venue should do from the start. Record those as venue
memories with the pair as evidence.

## 3. What makes a good memory

- **One fact per memory**, named with a lower-case slug
  (`claim-first-paragraphs`, `australian-spelling`, `abares-hedging`).
- **Specific and checkable**, never adjectives. Not "clear and concise" but
  "Opens each paragraph with its claim; evidence follows."
- **Voice needs a quoted example** (one short sentence from a sample, with its
  id). Mechanics do not: "Australian spelling (-ise, -our); serial comma; '%'
  not 'per cent' in tables."
- **kind**: `mechanics` (spelling, punctuation, numbers, citations),
  `voice` (tone, person, sentence rhythm, hedging), `structure` (section
  order, paragraph shape, abstract form), `terminology` (preferred and
  avoided terms), `dislike` (things the author avoids or removes), `other`.
- **applies_to** only where a rule is genre-, venue- or audience-specific.
  Leave it out for rules that hold everywhere. Tags are lower-case slugs.
- **evidence**: the sample ids it came from (`sample:afl-2024`). A rule seen
  in one sample only is weak: say so in the rationale, or leave it out.
- **rationale**: one sentence on why ("seen in all four sole-authored
  papers; absent from the co-written one").

Aim for roughly 10–30 memories for a first seeding, not 100. Prefer a few
rules the author will recognise as true over many that are merely plausible.

## 4. Work in batches

With many samples, work one genre (or venue) at a time: read that group,
draft its memories, then move on. Merge at the end: a rule that appears in
every group becomes one memory without `applies_to`, not one per genre.

## 5. Propose and hand over

Call `propose_memory_update` once per memory (`scope`, `name`, `kind`,
`text`, `applies_to`, `evidence`, `rationale`). Then tell the author, briefly:

- how many memories you proposed, grouped by scope and genre/venue;
- which samples you used for personal voice and which for venue style;
- anything you were unsure of, and anything you left out on purpose;
- that they review them in QWrite under File > Writing memory…, where they
  can edit a proposal's text before accepting it.

## Tags on documents

A document's tags come from its template's `memory:` key in
`qwrite-template.yml` and from its front matter:

```yaml
qwrite:
  genre: report
  venue: abares
  audience: policymakers
```

Memories whose `applies_to` matches are given to assistants working on that
document. If the author's templates have no `memory:` tags yet, suggest the
tags to add (do not edit the template yourself unless asked).
