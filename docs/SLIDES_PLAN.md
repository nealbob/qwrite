# QWrite slides: plan

Status: phase 1 built (2026-12-07), see "Progress". Date: 2026-12-07.
Related: `TEMPLATES_PLAN.md` (templates as kinds of document), `DOCUMENT_FORMAT_PLAN.md`, `ARCHITECTURE.md`
("Page view", "Templates", "Proof pane").

## Progress

**Phase 1, done (2026-12-07):**

- Spec: `kind: slides` and `slides:` (aspect, slide-number, footer, logo, transition, incremental, background,
  color, title-slide) in `core/src/template.ts`; a deck's `page` is the slide (1 pt = 1 Reveal.js px, 960 x 540
  for 16:9) and its margins the slide padding; slide-sized type defaults. Every template now also contributes a
  `<name>-revealjs` format and `qwrite-slides.scss` (a Quarto Reveal.js theme from the spec;
  `server/src/template.ts` `revealScss` / `revealFormat`). Formats `revealjs` / `pptx` follow a template switch;
  a deck's HTML export and proof are its Reveal.js slides.
- Page view: a document whose first format is a slide format is a deck (`isDeck`, `deriveSlideStyle` in
  `web/src/page/style.ts`). One sheet per slide, broken at headings at or above `slide-level` and at `---`
  (`page/slides.ts`, the plugin's `runSlides`); a slide too long is shaded below its edge and counted in the
  status bar ("Slide 3 of 11 · 1 too long"); the title block is the title slide, in its colours.
- `::: notes` drawn as speaker notes; at the end of a slide they sit under its sheet. `:::: columns` /
  `::: {.column width=...}` side by side (in documents too).
- Present (toolbar, decks only): renders the slides and shows them full screen (desktop: a window on the other
  display when there is one, Esc ends, S opens Reveal.js's presenter view; browser: a new tab).
- Bundled `talk` and `talk-dark` templates with a starter deck; a deck's gallery picture is its title slide
  drawn with Typst (`titleSlideTyp`).

Phase 1's two loose ends were done in phase 3: the Styles tab shows slide settings for a deck, and the footer
and logo are drawn on every sheet.

**Phase 2, done (2026-12-07):**

- `reference.pptx` for deck templates (`server/src/pptx.ts`, `buildReferencePptx`): Pandoc's default with the
  spec's heading and body fonts, text, background, heading and link colours, type sizes (px on the slide taken to
  points on PowerPoint's 720 pt slide, so proportions match the page view and Reveal.js), the slide size for the
  aspect (shapes scaled to fit), the title slide's background and colours, and section headers without all caps.
  Layout names are kept. A deck template's `_extension.yml` gains `pptx: {reference-doc: reference.pptx}`.
- Export (`ExportFormat` gains `pptx`): `exportFormatKey` gives a deck's PowerPoint as its own `-pptx` format,
  else its template's (`qwrite-revealjs` -> `qwrite-pptx`); a deck's PDF is Beamer when it lists Beamer, else its
  Reveal.js slides rendered self-contained and printed by headless Edge or Chrome in `?print-pdf` mode
  (`server/src/deckPdf.ts`; `QWRITE_CHROME` names another Chromium browser). Not Electron's `printToPDF` as first
  planned: the browser works for the server on its own too, and Edge is always on Windows.
- Proof pane and File > Export offer Slides / PowerPoint / PDF for a deck. The PowerPoint proof is the `.pptx`
  laid out by PowerPoint (automation, as Word is for the Word proof), else LibreOffice.

**Phase 3, done (2026-12-07):**

- **Slide menu** (decks only, `ui/Toolbar.tsx` `SlideMenu`): New slide / New section (a heading at or above the
  slide level), Appears on a click (`::: {.fragment}`), List one item at a time (`::: {.incremental}`; again to
  remove), Two columns, Speaker notes (the slide's `::: notes`, added at its end), Slide settings. Source mode
  gets the same text (`source/commands.ts` `wrapBlocks`, `inserts.slide/columns/notes`).
- **Builds in the page view**: build divs drawn with a quiet bar and label (`BlockViews.tsx`), and the steps
  numbered in the margin as Reveal.js will show them (`page/plugin.ts` `slideSteps`; `incremental: true` decks
  number every list's items).
- **Slides tab** (left pane, in place of the outline; `ui/SlidesTab.tsx`, `page/deck.ts`): the slide holding the
  cursor (transition, background colour and picture, auto-animate, notes), written as attributes on its heading
  (`## Results {transition="fade"}`); and the slide list, with section slides, notes and too-long marks: click
  to go, drag to move a slide with all its text (one undo step). Visual mode only; in Source the attributes
  are the text.
- **Styles tab** for a deck: a Slides section (shape, padding, numbers, footer, logo, transition, lists,
  colours) and a Title slide section in place of Page, Cover, Header and Footer; paragraph indent, justify,
  heading numbers and captions are hidden.
- **Footer and logo** drawn at the foot of every sheet (meta fields resolved).
- **Statistics** for a deck: slides, talk time (notes, else slide text, at 130 words a minute), slides without
  notes or too long, and a Slides table (words per slide, notes) in place of Sections.
- **Writing memory**: the talk templates tag decks `genre: talk` and carry two memories (few words per slide;
  notes carry the detail).
- **MCP**: `get_document` on a deck lists its slides (number, line, title, notes, builds, words) with a short
  note on deck syntax (core `deckOutline`).

**Slide UX pass, done (2026-12-08):**

- **One slide at a time** (View > One slide at a time, on by default): the desk shows only the current slide, clipped
  and centred (`page/singleSlide.ts`); the wheel and Page Up / Page Down move between slides (the cursor goes with
  them). Zoom "Fit slide" fills the desk, also above 100%. No shadow lines between slides.
- **Too long**: the slide's edge is a red line and what runs past it is shaded on the desk colour (no label).
- **Speaker notes pane** under the page (`ui/NotesPane.tsx`, `page/notes.ts`): the current slide's `::: notes` as
  plain text (paragraphs at blank lines; unchanged paragraphs keep their formatting); click the bar to fold, drag to
  size. Notes are no longer drawn on the sheet.
- **Outline tab** for a deck: pictures of the slides (copies of the page view's DOM, scaled), click, drag to move,
  and **+ New slide** (an empty heading at the slide level after the current slide).
- **Styles > Current slide** holds the per-slide settings; slide background, logo and title-slide pictures have
  Choose… (copied beside the document).
- Toolbar: Visual editor / Source editor, a Proof switch, Page break becomes New slide in a deck; the status bar
  has Presentation mode (a deck) or Reading view (a document: its HTML full screen). File > New document / New
  slide deck; the start screen and template gallery filter All / Documents / Slide decks (`kind` on templates and
  recent documents).

Not done: the page view does not draw a slide's own background colour or picture (they show in the proof and
the outputs); the slide list is a list of titles, not pictures of the slides; a "draft a deck from a paper"
tool.

## Goal

Let a writer make a presentation in QWrite with the same editor, review, comments, citations, git history and
writing memory as a document, and get a good deck out of it: Reveal.js for presenting, PowerPoint for people who
need a `.pptx`, PDF for handouts.

Not goals: a PowerPoint clone, a free-form canvas where boxes go anywhere, an animation timeline. QWrite decks are
structured and markdown-first, for research and report talks; a deck is the talk that goes with a paper, not a
poster.

## Decision: one app, slides are a kind of template

Decided in discussion (2026-12-07). Slides are not a separate app or a mode switch. A template says what kind of
document it makes (`kind: document` by default, or `kind: slides`), and the editor, outputs and settings follow from
that. This continues the templates plan's idea that a template is "a starting point for a whole kind of document".

Why:

- Everything that is not layout carries over unchanged: the source is still a `.qmd`, so comments, review, track
  changes, git, citations, cross-references, code chunks, writing memory and the MCP tools work on a deck as on a
  paper.
- A deck stays plain Quarto: `quarto render` gives the same Reveal.js and PowerPoint output.
- One gallery: "New from a template" lists deck templates next to report and CV templates.

## What Quarto offers

| Document output | Slides equivalent | Notes |
|---|---|---|
| HTML (`<name>-html`) | **Reveal.js** (`<name>-revealjs`) | Quarto's best slide format: builds (`.incremental`, `.fragment`), transitions, auto-animate, backgrounds, speaker notes, columns, `.absolute` placement, presenter view, print to PDF. |
| Word (`<name>-docx`) | **PowerPoint** (`<name>-pptx`) | Layouts and theme from a `reference.pptx`. Keeps speaker notes, columns (Two Content / Comparison layouts), tables, pictures. No builds or transitions. |
| PDF (`<name>-typst`) | **PDF printed from Reveal.js** | Quarto's built-in PDF slides use Beamer (LaTeX), which QWrite does not use. Quarto has no built-in Typst slide format. Electron's `printToPDF` on Reveal.js's `?print-pdf` view gives one page per slide (optionally with notes). |

The three exports map one for one: HTML → Slides, Word → PowerPoint, PDF → PDF. The export menu and proof pane keep
three entries and relabel them for a deck.

Slide structure is Quarto's: `#` starts a section (a section-title slide), `##` starts a slide, `---` starts a slide
with no title (`slide-level` changes this). Speaker notes are a `::: notes` div. Columns are `:::: columns` with
`::: {.column width="50%"}`.

## Principles

1. **Plain Quarto underneath.** Every slide GUI element writes ordinary Quarto syntax (heading attributes, classes,
   fenced divs) visible in source mode. No hidden slide state.
2. **One spec, every format.** Fonts, colours and sizes from `qwrite-template.yml` drive the page view, the Reveal.js
   theme and the `reference.pptx`, so they agree.
3. **Degrade plainer, never wrong.** What PowerPoint cannot do (builds, transitions, auto-animate, `.absolute`) is
   dropped in the `.pptx`, and the editor says so where it matters (a note in the slide inspector, not an error).
4. **A slide has a fixed size.** A document flows; a slide does not. Content that does not fit is flagged, never
   moved to another slide.

## Template spec

`kind: slides` and a `slides:` section in `qwrite-template.yml` (`core/src/template.ts`):

```yaml
name: talk
title: Talk (16:9)
kind: slides
slides:
  aspect: 16:9            # 16:9 | 4:3 | 16:10; sets width/height (1920x1080 etc.)
  slide-number: true      # c/t, or false
  footer: "{{< meta title >}}"
  logo: assets/logo.png
  transition: none        # none | fade | slide | convex | zoom (Reveal.js only)
  incremental: false      # lists build one item at a time by default
  title-slide:            # replaces cover: for decks
    image: assets/title.jpg
    background: "#1c2b39"
    color: "#ffffff"
    align: left
fonts: { body: ..., heading: ..., mono: ... }
sizes: { body: 28pt, title: 54pt, h1: 48pt, h2: 40pt, ... }
colors: { heading: ..., link: ..., accent: ..., background: ... }
```

Carried over as they are: `fonts`, `sizes` (with slide-sized defaults), `colors`, `memory`, `csl`.
Not used for slides (ignored, hidden in the Styles tab): `page.paper` / `orientation` (from `aspect`), `margins`
(a fixed slide padding instead), `spacing.indent`, `headings.numbered`, `captions` numbering, `header` (the footer
and slide number take its place), `cover` (becomes `slides.title-slide`).

### Generated files

Generated from the spec beside the existing ones (`server/src/template.ts`, `OUTPUTS`):

- `qwrite-slides.scss`: a Reveal.js theme (`$body-bg`, `$main-font`, `$heading-font`, `$main-color`,
  `$link-color`, sizes), and a `<name>-revealjs` format in `_extension.yml` with `theme: [default, qwrite-slides.scss]`,
  `width`/`height`, `slide-number`, `footer`, `logo`, `transition`, `incremental`.
- `reference.pptx`: Pandoc's default (`quarto pandoc --print-default-data-file reference.pptx`) patched with the
  theme fonts and colours, slide size and master background, the same way `buildReferenceDocx` patches
  `reference.docx`. Pandoc picks layouts by name (Title Slide, Title and Content, Section Header, Two Content,
  Comparison, Content with Caption, Blank), so the patch must keep those names. This is the largest new generator.
- `<name>-pptx` format in `_extension.yml` with `reference-doc: reference.pptx`, `slide-level`.

## Editor

### Slides in the page view

The page view (`web/src/page/`) draws a deck as a column of slide-sized sheets instead of pages.

- `pageTarget` / `derivePageStyle` gain a slide target: sheet size from `slides.aspect`, scaled to fit the column
  width; padding, fonts and sizes from the spec.
- Breaks come from structure, not height: a new sheet before every `#` and `##` (at `slide-level`) and every `---`.
  `paginate.ts` gets a slide mode in which `breakAfter` / heading levels decide breaks and nothing is moved.
- **Overflow**: a slide whose content is taller than the sheet gets a red edge and a status note ("Slide 7 is 30%
  too long"), and the part below the edge is faded. Content is never moved to the next sheet.
- Section headers (`#`) are drawn as section-title slides; the title block (title, subtitle, authors, date) as the
  title slide, styled from `slides.title-slide`.
- Footer, slide number and logo drawn on each sheet, as page numbers are now.
- "Show page breaks" off becomes an outline-like continuous read (useful for writing the talk before laying it out).

### Slide-only GUI

Each writes Quarto syntax; source mode shows exactly what changed.

| Element | Writes | Outputs |
|---|---|---|
| **Slide thumbnails** in the sidebar in place of the outline; click to go, drag to reorder (moves the whole slide's source). | Moves text | All |
| **Speaker notes** panel under each sheet, edits the slide's `::: notes` div (made on first keystroke). | `::: notes` | Reveal.js, PowerPoint, PDF (optional) |
| **Builds**: a toggle on a list (`.incremental`) or any block (`.fragment`, with a type: fade-in, highlight…); step numbers shown as small badges on the sheet. | Classes on divs/lists | Reveal.js only |
| **Slide inspector** (Styles-tab-like panel for the current slide): transition, background colour / image / video, auto-animate, "no title". | Attributes on the slide heading, e.g. `## Results {background-color="#000" transition="fade"}` | Reveal.js (PowerPoint: background image and colour only) |
| **Layouts** inserted from the toolbar: two columns, title + picture, picture full slide, comparison. | `:::: columns`, `{background-image=...}` | All (PowerPoint maps columns to Two Content / Comparison) |
| **Present**: opens the Reveal.js render full-screen in a new Electron window, presenter view on a second screen when there is one; starts at the current slide. | Nothing | — |

Things that do not apply to a deck are hidden or renamed: table of contents, heading numbers, page breaks,
captions numbering, the Word track-changes export, Cover settings (become Title slide settings). Document
statistics show slide count, words per slide and the longest slides instead of reading time.

### Not built

- Free placement by dragging. Reveal.js's `.absolute` (`{.absolute top=... left=...}`) stays available in source
  mode as an escape hatch; the page view draws it, PowerPoint ignores it.
- An animation timeline, motion paths, PowerPoint-native animations.
- Editing a `.pptx` as input. Importing one (text and notes into a `.qmd`) could come later.

## Proof pane and export

- The proof pane offers **Slides / PowerPoint / PDF** for a deck. Slides shows the Reveal.js render (navigable);
  PowerPoint is converted to PDF as Word is now (PowerPoint automation, else LibreOffice); PDF is the printed
  Reveal.js.
- Export: `exportFormatKey` learns `revealjs` and `pptx` keys (`<name>-revealjs`, `<name>-pptx`); `html` export of a
  deck is the self-contained Reveal.js file (`embed-resources: true`, as now). PDF export renders Reveal.js, then
  prints it with headless Edge or Chrome (`deckPdf.ts`).
- The docx-only post-processing (cover, table notes, floats) does not run for pptx; the existing Lua filters are
  checked one by one for Reveal.js and pptx output.

## Writing memory and MCP

- Template memory for decks (`memory.genre: talk`): short bullets, one idea per slide, notes carry the detail.
  Review can flag wordy slides and slides without notes.
- `create_document { template: "talk" }` works as now. Later: a tool or skill to draft a deck from a paper (one
  slide per section, figures reused, notes from the text), and `get_document` reporting slide boundaries.

## Phases

1. **Decks that present.** `kind: slides` and `slides:` in the spec (core validation, Styles tab hides what does not
   apply); Reveal.js theme and format generated; slide-sized sheets with structural breaks and overflow marking;
   speaker notes panel; Present; one or two bundled deck templates (`talk`, `talk-dark`) with starters and
   thumbnails in the gallery.
2. **All three outputs.** PDF printed from Reveal.js (headless Edge/Chrome); generated `reference.pptx` and the `pptx` format;
   Slides / PowerPoint / PDF in the proof pane and export menu.
3. **Slide tools.** Builds with step badges, the slide inspector, layout blocks, drag-to-reorder slide list,
   slide statistics, deck writing memory, MCP deck tools.

## Open questions

- Does Quarto's `pptx` writer honour `.incremental` at all in the current Pandoc? (Believed not; check before
  promising anything in the inspector.)
- One template giving both a paper and its deck (two `kind`s from one spec, shared fonts and colours), or keep them
  as separate templates that share a look? Separate first.
- A community Typst slide package (e.g. Touying) as a better PDF path later, if one becomes a stable Quarto format.
