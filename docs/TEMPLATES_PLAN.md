# QWrite templates, covers and output proofs: plan

Status: first cut built (2026-11-30), see "Progress". Date: 2026-11-30.
Documents as folders, and the Styles tab in place of the Template tab: `DOCUMENT_FORMAT_PLAN.md`.

## Progress

First cut, 2026-11-30 (details in docs/ARCHITECTURE.md, "Templates"):

- **Phase 1, done:** `template.qmd` + `assets/` per template, `POST /api/fs/new
  { template }`, File > New from template, MCP `create_document { template }`
  (added with phase 1c).
- **Phase 1c, done (2026-12-01):** My templates (`~/.qwrite/templates`), File >
  Save as template… (spec folded from the template, the Template tab's
  unsaved changes, front-matter settings and cover attributes; starter with
  text or headings only; assets copied), cover block attributes as
  per-document overrides in every format and the page view (Cover settings
  panel), cover fields in the Template tab.
- **Phase 1b, mostly (2026-12-01):** the start screen is a gallery with
  Recent documents (cards from front matter, their template's picture) and
  New from a template; template cards show the starter's first page as
  rendered (thumbnail.png). Not yet: pictures of documents' own first pages,
  pinned documents, browsing a folder as cards.
- **From testing (2026-12-01):** starters' cover and imprint text linked to
  the front matter (`{{< meta >}}`, `date-format: "MMMM YYYY"`); front-matter
  fields labelled on hover and edited in place; template text credited to
  "Template: <title>" (no prompt); cover settings in one place (the Template
  tab, This document / The template); the title block shown by default.
- **Phase 3, done:** `cover:` in the spec, `.cover` / `.imprint` /
  `.toc-here` in Typst, Word, HTML and the page view. The Template editor has
  no cover fields yet.
- **Phase 4, mostly:** qwrite's Word export draws the full-bleed picture,
  the background and the cover text colour; page 1 has no header or footer
  (`titlePg`). Not yet: section breaks (roman numbering, body restarting at 1).
- **Templates:** eight new or updated bundled templates, two per kind: `cv`,
  `cv-modern`, `letter`, `letter-modern`, `report`, `brief`, `preprint`,
  `working-paper`, each with a starter document; generated cover art
  (`scripts/make-cover-art.mjs`).
- **Phase 5, first cut (2026-12-01):** the proof pane, a column beside the
  page (toolbar *Proof*, View menu): PDF (Typst), Word (converted to PDF by
  Microsoft Word through automation, else LibreOffice; Word fills in the
  table of contents) and HTML; Refresh, and Auto (3.5 s after edits settle),
  "out of date" while edits are newer; renders outside the document's folder.
  The format picked there is the page view's too. Not yet: removing View >
  "Preview as" (it stays for when the pane is closed), hiding identical modes,
  exact page breaks from the Typst render, scroll sync.
- Phases 2, 6 and 7: not started.

## Goal

Make a QWrite template more than formatting: a starting point for a whole kind of
document (a journal submission, an organisation's report, a CV), with its
structure, cover and imprint page, citation style and writing rules, that looks
right in the editor and in every export. And let the writer see the exact output
beside the editor when "close enough" is not enough.

Not goals: reproducing arbitrary Word or LaTeX templates exactly, camera-ready
journal layouts (two columns, publisher title pages), a free-form page designer.

## Principles

1. **QWrite-native templates.** The library is QWrite templates (a
   `qwrite-template.yml` spec plus generated files), not wrapped Quarto or Word
   templates. Existing templates are a *source* to draft from, not a format to
   run (see "Why not use the Quarto template ecosystem directly").
2. **Everything is in the document.** A cover, an imprint page, a contents
   position are ordinary content in the `.qmd`, visible and editable in the
   editor and under version control. No hidden Word parts.
3. **Still plain Quarto.** A document on a QWrite template keeps rendering with
   `quarto render`, and a template folder stays a valid Quarto extension (and a
   valid `quarto use template` source).
4. **One spec, every format.** The preview and the Word, Typst and HTML outputs
   are generated from the same spec, so they agree. Where a format cannot do
   something, it degrades to something plainer, never to something wrong.
5. **The editor is close, the proof pane is exact.** The page view stays an
   approximation that is fast to edit in; exactness comes from showing the real
   output, not from making the editor a typesetter.

## What we already have

- Templates are Quarto custom-format extensions generated from one YAML spec
  (`core/src/template.ts`, `server/src/template.ts`), with a Template dialog and
  editor, install into `<doc>/_extensions/`, regeneration on export, and bundled
  `jqas`, `article`, `cv`.
- Plain Quarto extensions without a spec are already listed (`missing`) and used
  by exports.
- Template-scoped writing memory: `<template dir>/memory/`.
- Fenced divs styled per format: `.table-note` becomes a Word paragraph style, a
  CSS rule and Typst content (`server/src/tableNote.ts`). Covers and imprint
  pages follow the same pattern.
- The page view already matches `{{< pagebreak >}}`, `toc`, section numbers and
  page geometry, and derives its style from the spec per format
  (`web/src/page/style.ts`).
- `check_render` and the export path already run real renders.

## Why not use the Quarto template ecosystem directly

Findings from the discussion, recorded so we don't revisit them:

- Most journal templates (`quarto-journals`: Elsevier, PLOS, ACS, JSS, AGU...)
  target PDF through LaTeX. QWrite has no `pdf`/LaTeX format.
- A foreign template has no spec, so the page view cannot show its look, and a
  Typst-only template gives Word export nothing (Quarto's default `docx`).
- Their layouts (`.cls`, `.typ` partials) cannot be converted mechanically; only
  the basic numbers (paper, margins, fonts, sizes, caption placement) can be read
  off. Camera-ready looks (two columns, styled title pages) are outside the spec.
- What *does* carry over: the starter `template.qmd` (front matter, author and
  affiliation fields, section structure) and the `.csl` citation style.
- Many journals typeset accepted papers themselves and want a clean manuscript
  following a few rules. That is QWrite's sweet spot, and the best source for it
  is the journal's author guidelines (as for JQAS), not its LaTeX template.

## How templates are made and changed

Decided in discussion (2026-12-01). A template is a **look** (the spec,
`qwrite-template.yml`) plus a **starting document** (`template.qmd` and its
`assets/`). Any document in progress can become a template, and the usual way
to make one is to start from the closest existing template, change the
document until it is right, and save it as a template.

**Two kinds of link, as now:**

- A document is linked to the copy of its template in its own folder
  (`_extensions/<name>/`). Editing that copy (the Template tab) changes every
  document *in that folder* on that template at its next export; other
  folders' copies and the bundled or library original are untouched.
- A document's own overrides (front matter such as `mainfont:` under its
  format; attributes on its cover block, see below) change that document only.

**Save as template** (File menu): a snapshot, like Word's "Save as template".
Existing documents, including the one it was made from, do not change.

1. Asks for a name and a description, and whether to keep the text as it is
   or keep the headings and clear the body text (a finished report usually
   should not become the next one's starter).
2. Writes a new template to the personal library, `~/.qwrite/templates/<name>/`
   ("My templates", from phase 1b, moved forward for this):
   - the spec: the folder's template with the document's overrides folded in
     (front-matter page and font options, cover block attributes);
   - the document as `template.qmd`, without comments or tracked-change
     history, its `format:` renamed to the new template's formats;
   - the pictures and bibliography it refers to, copied into `assets/` with the
     links rewritten.
3. The new template appears in the gallery under *My templates* at once, and
   *New from template* and *Use template* install from the library as they do
   from the bundled folder.

**Cover overrides in the document.** Attributes on the cover block override
the template's `cover:` for that document only, so a cover can be designed in
the document with the live preview:

    ::: {.cover background="#7A1F1F" image="full-width" color="#FFFFFF" top="8cm"}

The Typst cover function takes these as parameters, the Word export pass and
the HTML output read them from the block, the page view draws them. *Save as
template* folds them into the new template's spec. (This replaces the earlier
idea of a separate "Save as the template's cover" button.)

**The Template tab stays**, as the way to change the current folder's copy of
a template directly, and gains the cover fields it lacks (image placement,
background and text colour, alignment, top, sizes).

## Phases

Recommended order: 1, 1b, 3, 1c, 5, 4, 2, 6, 7. Each phase is useful on its
own. Phase 1c (authoring) comes before the proof pane: it is what makes the
templates the writer's own.

### Phase 1c: making templates from documents

- "My templates" library (`~/.qwrite/templates/`) listed by `listTemplates`
  (project, then library, then bundled), installable like a bundled one.
- File > Save as template… as described in "How templates are made and
  changed": spec merge (template + front-matter overrides + cover
  attributes), starter from the document (text kept or headings only), assets
  copied, links rewritten.
- Cover block attributes as per-document overrides, in every format and the
  page view.
- Cover fields in the Template tab.
- MCP: `create_document` takes a `template` (phase 1 left this out).

### Phase 1: starter documents and *New from template*

- A template folder may hold a **`template.qmd`** (Quarto's own name for a
  starter document) and an **`assets/`** folder (images, a `.bib`, a `.csl`).
- **File > New from template…**: pick a template (project or bundled), a folder
  and a file name. QWrite copies `template.qmd` as `<name>.qmd`, copies
  `assets/` beside it, installs the template into `_extensions/` (as *Use
  template* does) and opens the new document.
- Bundled starters:
  - `jqas`: title, abstract, keywords, Introduction / Data / Methods / Results /
    Discussion, data availability statement, `::: {#refs}`; no author block
    (double-anonymised submission).
  - `article`: title, authors with affiliations, abstract, sections, references.
  - `cv`: name, contact line, sections.
- Templates can bring a citation style: `csl:` in the starter's front matter,
  pointing at `assets/<style>.csl`.
- **Preview resolves `{{< meta key >}}`** from the front matter (needed by
  phase 3; QWrite already has the parsed meta).
- MCP: `create_document` gains an optional `template` argument, so an agent can
  start a document from a template.

Open: whether the starter lives in the template folder only (copied on use) or
also as a template-level "new document" in the bundled list without installing
anything until the first save. Recommendation: copy and install at once; it is
simpler and the document renders immediately.

### Phase 1b: gallery start screen

The start screen (`web/src/files/StartScreen.tsx`: New, Open, a text list of
up to 12 recent documents) becomes a gallery with two tabs, also reachable
with a document open (File > New from template…, File > Open…, as an overlay):

- **New:** a grid of template cards, grouped as *Bundled*, *My templates* and
  *This folder* (project `_extensions/`). A card shows the thumbnail, title and
  description; selecting it opens a larger preview with what the template
  brings (formats, cover, starter sections, citation style, rules) and
  **Create…** (folder and file name, then phase 1's *New from template*). A
  *Blank document* card comes first.
- **Open:** a grid (or list, a toggle) of documents: thumbnail, title, file
  name and folder, authors, date, template, last opened, last modified. Sources:
  recent documents (raised from 12 to about 50), pinned documents, and *Browse
  a folder…*, which shows every `.qmd` in a folder as cards. Search by title,
  author, file name or template; sort by last opened, modified or title.
  Missing files are dimmed with *Remove from list*. *Open…* (the file dialog)
  stays for anything else.

**Metadata** is read from each file's front matter when the gallery lists it
(title, subtitle, author names, date, `format:` and so the template), cached in
`~/.qwrite/gallery.json` keyed by path and file modification time, so a
gallery of 50 files does not re-parse unchanged ones. Word count is cached the
same way from the last time the document was open.

**Document thumbnails:**

- Made from the page view's first page, which the editor already draws: in the
  desktop app with Electron's `webContents.capturePage` on the first sheet
  (exact, cheap), when the document is saved, switched away from or closed, at
  most once a minute. Scaled to about 320 px wide, WebP.
- Stored in the app's own cache, `~/.qwrite/thumbs/<hash of path>.webp`, not
  next to the document: no clutter in the writer's folders, nothing new for git
  to see, and thumbnails of private documents stay on the machine.
- A file changed outside QWrite since its thumbnail keeps the old thumbnail with
  an "edited since" mark. Later, an offscreen window could redraw it without
  opening the document.
- Browser mode (no Electron): no page capture; cards show the synthetic page
  below, or none.

**Template thumbnails:**

- **Synthetic page from the spec,** drawn live as a small CSS page: paper
  ratio, margins, title in the title font and colour, a heading, grey lines for
  text, the cover background and image when the spec has a cover. Always
  current, nothing stored; the fallback for every template.
- **Captured page** for templates with a starter document: the first page of
  `template.qmd` in the page view, saved as `thumbnail.webp` in the template
  folder (so it travels with the template). Bundled templates get theirs from a
  build script; a user template gets one when it is saved in the Template
  editor.

**My templates.** Today templates live in a document's `_extensions/` or are
bundled, so a template made for one document is not offered for the next. Add a
user library, `~/.qwrite/templates/<name>/`: *Save to My templates* in the
Template dialog copies a project template there, and *Use template* / *New
from template* install from it like a bundled one.

**Server:** `GET /api/gallery/docs?source=recent|pinned|folder&dir=`
(metadata, thumbnail URL, `missing`, `stale`), `GET /api/gallery/templates`,
`GET /api/gallery/thumb?id=`, `POST /api/gallery/thumb { path, image }` (the
desktop app posts the capture), `POST /api/gallery/pin { path, pinned }`.

### Phase 2: title-block editor

Structured editing of the front matter that journals and reports lean on:
title, subtitle, authors (name, affiliations, ORCID, email, corresponding),
affiliations, abstract, keywords, date. Quarto's normalised author/affiliation
schema is the same for every journal, so one form serves all templates.

- Drawn on the page where the title block prints (abstract as an editable box,
  authors as a compact list with an editor popover), plus a side-panel form for
  the full detail.
- Writes through `PATCH /api/doc/frontmatter`, keeping other YAML verbatim.
- Shows only the fields the template or document uses, plus "Add field".

### Phase 3: covers and imprint pages, natively

A cover is content in the document, styled by the template:

```markdown
---
title: Australian crop report
subtitle: December 2026
format: agreport-docx
---

::: {.cover}
![](assets/cover.jpg)

[{{< meta title >}}]{.cover-title}

[{{< meta subtitle >}}]{.cover-subtitle}
:::

{{< pagebreak >}}

::: {.imprint}
© ... licence, citation, ISBN, contact ...
:::

{{< pagebreak >}}

::: {.toc-here}
:::

# Summary
```

- **Divs:** `.cover`, `.imprint`, and spans `.cover-title`, `.cover-subtitle`,
  `.cover-note` (date, report number). Each becomes a named Word style, a CSS
  class and Typst content, as `.table-note` does now.
- **Spec** (new optional section):

  ```yaml
  cover:
    image: full-width        # full-width | full-bleed | none
    top: 6cm                 # where the title starts
    align: left              # left | center
    background: "#1F3A5F"    # cover page only
    title:    { size: 32, color: "#FFFFFF", style: bold }
    subtitle: { size: 18, color: "#FFFFFF" }
    note:     { size: 12, color: "#FFFFFF" }
    page-number: false       # no header/footer on the cover
  imprint:
    size: 9
  ```

- **No second title.** When the document has a `.cover` div, the default title
  block is not printed: Typst through QWrite's generated `page.typ`, HTML and
  Word through a filter. The title stays in the metadata (document properties,
  `pagetitle`). Open: the Word filter must not lose the title from
  `docProps/core.xml`; if removing it from the meta does, set it back in the
  phase 4 pass.
- **Contents where the marker is.** `.toc-here` becomes a Word TOC field, a
  Typst `#outline()` and an HTML contents list; without a marker, `toc: true`
  behaves as now. (Name open: `.toc-here` is harmless in plain Quarto, which
  ignores unknown divs.)
- **Editor:** `.cover` is drawn as a cover page (image, title spans with their
  styles, background), `.imprint` in small type; the title spans show the
  resolved `{{< meta >}}` text and edit the front matter.
- Bundled: an example `report` template with a cover and imprint page (generic
  placeholder art, no real organisation's branding).

**What each format can do.** Text colour always works. The rest:

| | Typst / PDF | Word, phase 3 | Word, with phase 4 | HTML | Page view |
|---|---|---|---|---|---|
| Cover text colour | yes | yes (styles) | yes | yes | yes |
| Background colour, cover only | yes (`page(fill:)`) | no (page colour is whole-document and not printed by default) | yes (shape behind text) | yes | yes |
| Full-bleed image | yes | no (inline, inside the margins) | yes (anchored image) | full window width | yes |
| Text over the image | yes | no | yes | yes | yes |
| No page number on the cover | yes | yes ("different first page" in `reference.docx`) | yes | n/a | yes |
| No number on the imprint page; body restarts at 1 | yes | no (needs section breaks) | yes (section breaks) | n/a | yes |
| Print bleed (3 mm past trim) | possible | no | no | n/a | no |

Without phase 4, a Word cover degrades to: image inside the margins, coloured
title text, no background, page numbers running through. Usable, and everything
is in the right place. The page view shows what the format being previewed will
do (full-bleed for Typst, plainer for Word until phase 4).

### Phase 4: Word fix-up pass

Most Word gaps come from Pandoc, not from Word. After Pandoc writes the
`.docx`, QWrite edits it (unzip, change `word/document.xml`, rezip), as it
already builds `reference.docx` in code:

1. **Full-bleed cover image:** rewrite the cover's `<wp:inline>` image (Pandoc
   has already embedded the media and its relationship) as a `<wp:anchor>`
   positioned relative to the page, page size, behind text.
2. **Cover background:** a full-page rectangle anchored behind text (or the
   template bakes the colour into its image).
3. **Sections:** replace the page breaks after `.cover` and `.imprint` with
   section breaks: no header/footer on the cover, roman or no numbers on the
   front matter, the body restarting at 1, header/footer parts from the
   reference document.
4. **Contents:** fill in the TOC field (see phase 5) or leave it to update on
   open.

Prototype item 1 first: it is the one unknown. Also test whether images inside
`reference.docx` headers survive Pandoc (an alternative route to cover art).

Rejected alternative: a `cover.docx` designed in Word and merged in front of
the body. Pixel-exact, but the cover leaves the document (principle 2), the page
view cannot edit it, and it is Word-only. Keep it as an option for later only if
an organisation needs an exact match.

### Phase 5: proof pane, and one preview mode

A read-only pane beside the editor showing the real output.

- **PDF proof:** render with Quarto to Typst PDF into a temporary output folder
  (never over the user's own exports), shown with Chromium's PDF viewer
  (Electron `plugins: true`; the browser build works the same) or pdf.js if we
  want page sync later. Exact: it is the PDF.
- **Word proof:** render the `.docx`, then convert it to PDF and show that. Word
  cannot be embedded in the window (no supported way in Chromium, no Office
  viewer control), but its own conversion is exact.

  | Installed | Conversion | Fidelity | Label |
  |---|---|---|---|
  | Microsoft Word (Windows) | COM automation: invisible `Word.Application`, open, `ExportAsFixedFormat` PDF | exact | "Word proof (Microsoft Word)" |
  | LibreOffice | `soffice --headless --convert-to pdf` | close: font substitution, small spacing and field differences | "LibreOffice proof: may differ slightly from Word" |
  | ONLYOFFICE | unknown: check whether the desktop app has a usable command line | probably close | |
  | none | no Word proof; "Open in Word" and the PDF proof | | |

  Pandoc marks the TOC to update on open, which makes Word prompt and would
  block automation: the conversion clears `w:updateFields` in its working copy
  and updates the TOC through COM instead, so the proof shows real contents page
  numbers. Word automation must also survive Word already being open, a
  first-run dialog, and an unactivated install (time out and fall back to
  LibreOffice with a message).
- **HTML proof:** the rendered page in a frame.
- **When it refreshes:** on save and on a Refresh button, with an "out of date"
  badge in between, not on every pause: a proof is a full `quarto render`, which
  runs the document's R/Python code. One render at a time; a newer request
  cancels a queued one. Quarto's `freeze`/`cache` help documents with code.
- **Server:** `POST /api/proof { format }` returns `{ id, file, engine,
  warnings }`; `GET /api/proof/file?id=` serves the PDF; event `proof-updated`.
  Converters found once per process (Word ProgID in the registry, `soffice` on
  PATH and in its standard folders), shown in Settings.
- **One preview mode.** With the proof pane, the page view's View > "Preview as"
  goes: the page view has one look (the template's), and the proof pane picks
  PDF / Word / HTML. When formats' options differ (margins under `format: docx`,
  a `reference-doc:`, format-conditional content), the page view follows the
  format the proof pane shows, or the first format listed when the pane is
  closed.
- **Interim, before the proof pane (small, can go first):** derive the page
  style for each listed format and hide the "Preview as" switch when they come
  out the same; when they differ, show the switch and say why ("Word uses
  margins from `format: docx`").
- **Later:** exact page breaks in the editor. After a Typst proof render, find
  where each page starts (Typst can report positions) and place the page view's
  breaks there; line wrapping stays approximate, page content becomes exact,
  one render behind. Also scroll sync between editor and proof.

Rejected alternative: "PDF as previewed" (Electron `printToPDF` of the page
view). Exact to the preview by definition, but it makes Chromium a fourth
output engine with weaker typesetting, bakes the page view's simplifications
into the output, is not a Quarto render, and does nothing for Word.

### Phase 6: journal rules and the journal-to-template workflow

- **Template memory for rules.** A journal or report template carries its rules
  in `<template dir>/memory/`: word limits, required sections, anonymisation,
  table and figure rules, reference style. The JQAS notes now in comments at the
  top of its `qwrite-template.yml` move there. Agents read them through
  `get_memory` and can check a manuscript against them (a pre-submission
  checklist).
- **New template from journal…** (agent-driven): given a journal name or an
  author-guidelines URL, and optionally an existing Quarto template, Claude
  drafts the four parts: the layout spec (a plain manuscript layout from the
  guidelines), the starter `template.qmd`, the `.csl`, and the rules memory.
  QWrite generates it; the writer checks the page view and proof and adjusts it
  in the Template editor. Needs MCP tools to create a template and write its
  spec (wrapping `POST /api/template/new` and `PUT /api/template/spec`).
- **Licences:** CSL styles are CC BY-SA; check a source template's licence before
  copying its starter document into a bundled template.

### Phase 7 (optional): installing ecosystem templates

- **Get template…**: a short curated list (Typst templates first, since QWrite
  renders Typst) and a free-text `org/repo`, running `quarto use template
  org/repo --no-prompt` into a new folder (or `quarto add` for the open
  document). Extensions run Lua filters at render time: ask before installing,
  naming the repository.
- What the writer gets: the template's exact PDF (its own Typst layout) and its
  starter document; the page view in QWrite's default look; Word in Quarto's
  default styles. Say so in the dialog.
- **Adopting** one (optional): wrap it in a QWrite spec whose Typst output
  delegates to the foreign template, with an approximate spec (drafted by Claude
  from its `.typ` files) for the page view, Word and HTML.
- Untested: whether QWrite's export filters (`qwrite-typst.lua` and others)
  conflict with a foreign template's partials.

## Later (separate plans)

- **Slides.** Quarto decks are the same markdown (`##` / `---` per slide,
  `::: notes`, `:::: {.columns}`, `. incremental`). Needs a slide view (16:9
  frames, adapting `paginate.ts`, with an overflow warning), notes and columns
  drawn as such, revealjs export with a theme (`.scss`) generated from the spec,
  PowerPoint through a generated `reference.pptx` (Pandoc uses only a few
  standard layouts, so fidelity is rougher). Fits the one-document model.
- **Projects.** A file tree, several documents, a `_quarto.yml` editor,
  whole-project render and `quarto preview`, publishing. One investment that
  unlocks websites and wikis, books, and Quarto Manuscripts (the academic paper
  project type). Changes the one-document server and every MCP tool, like the
  multi-document phase in `ELECTRON_PLAN.md`; plan them together.
- **PDF through LaTeX** (TinyTeX installed on demand): only if writers ask for
  LaTeX-only journals. The page view would stay approximate for those.

## Decisions

Recommendations; the ones marked **(you)** need your call.

1. **QWrite-native template library, ecosystem as source material.** Decided in
   discussion (2026-11-30).
2. **Covers natively in the `.qmd` (phase 3), Word fix-up pass after
   (phase 4), no `cover.docx` merge.** Decided in discussion (2026-11-30).
3. **Proof pane instead of an exact editor**, and the page view's format switch
   folds into it. Decided in discussion (2026-11-30).
4. **Proof pane (5) before the rest of the Word fix-up pass (4).** Decided
   (2026-11-30, defaults accepted).
5. **Test cases: generic bundled templates**, two per kind (CV, letter, report,
   academic), with generated art. Decided (2026-11-30); built.
6. **ONLYOFFICE: not for now.** Decided (2026-11-30).
7. Proof refresh on save and on demand, not on pause (code execution cost).
8. Gallery thumbnails in the app cache (`~/.qwrite/thumbs/`), not beside the
   documents; template thumbnails in the template folder.
9. **The gallery opens on *Open* when there are recent documents, *New*
   otherwise.** Decided (2026-11-30, default accepted).
10. **Templates are made from documents** ("Save as template", a snapshot into
    "My templates"); a folder's template copy stays live for that folder's
    documents; cover settings can be overridden on the cover block. Decided
    (2026-12-01).

## Risks and unknowns

- Rewriting Pandoc's inline cover image as an anchored one (phase 4): expected
  to work, untested.
- Word COM automation on users' machines: dialogs, Word already open, licensing
  state, speed of the first launch.
- Suppressing the default title block in Word without losing the document
  title from its properties.
- How the editor round-trips `{{< meta >}}` inside spans and the new divs
  (likely fine: the editor keeps unknown shortcodes and divs).
- Render time for proofs of documents with heavy code.
- Capturing the first sheet with `capturePage` while the editor is scrolled
  elsewhere: the sheet must be in view, or the capture done in an offscreen
  copy of the page view.
