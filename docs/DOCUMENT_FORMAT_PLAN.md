# QWrite document folders and styles: plan

Status: built (2026-12-04), see `ARCHITECTURE.md`, "Document folders and styles".
Replaces decision 10 and "How templates are made and changed" in `TEMPLATES_PLAN.md` where they differ.

## The idea

- A **document** is a folder holding everything it needs: text, styles, pictures, references, history.
- **Styles** belong to the document. The Styles panel shows them and edits them directly.
- A **template** is a starting point, kept centrally. Creating a document copies it; after that the
  two are independent.

## What is going wrong now

Checked on 2026-12-04 with Quarto 1.8.25, except where marked (code), which is from reading the code.

| Problem | Cause |
|---|---|
| A document made in a subfolder cannot use its template | QWrite looks for `_extensions/` in parent folders, finds one and so does not copy the template. Quarto looks only beside the document (unless there is a `_quarto.yml`), so export fails: "Unable to read the extension". `Documents\test\test.qmd` is in this state. |
| Save a copy loses the template and pictures (code) | Only the `.qmd` is copied. |
| Pictures from other folders do not show | The editor may only load files inside the document's folder. Word export works; PDF export fails ("cannot read file outside of project root"). |
| The title disappears in Word | A template with cover settings hides the normal title, even when the document has no cover. |
| The panel shows the wrong values after "Apply to this document only" (code) | The values are saved on the cover block, but the panel reads the template. |
| A collaborator who clones the repository gets no styles or pictures (code) | "Commit changes" includes the text, references and `.qwrite/`, but not `_extensions/` or pictures. |
| Documents in one folder affect each other (code) | They share `_extensions/`, `assets/` and, for two papers, one `references.bib`. |

## The document folder

```
Crop report/
  Crop report.qmd
  assets/               pictures, references.bib, citation style
  _extensions/qwrite/   this document's styles
  .qwrite/              settings, resolved comments, project memory
  .git/                 history (unless the folder is already in a project's repository)
```

It stays plain Quarto: `quarto render` works, and git sees ordinary files.

- **New document:** choosing `Documents\Crop report` makes the folder and the `.qmd` inside it. If the
  chosen folder is empty, that folder is used. Inside an existing Quarto project or document folder,
  only a `.qmd` is added.
- **In the desktop app**, New and Save a copy open a folder picker: the chosen folder (new or empty) is the
  document, and the `.qmd` takes its name (`folder: true` on `/api/fs/new` and `/api/fs/save-as`).
- **The styles folder is always called `qwrite`**, so every document says `format: qwrite-docx` and so on.
  Changing template then never touches the YAML, and several `.qmd` files in one folder share one look,
  which is what a multi-file project wants.
- **Save a copy** copies the folder, without its history.
- **History:** a document inside a repository with commits or a remote uses that repository. Otherwise it
  gets its own, so its history moves with it. (`Documents` is currently one repository that QWrite
  created, with no commits; new documents there should not join it.)
- **Commit changes** also includes the styles and the pictures the document uses.

### Pictures

Inserting, pasting or dropping a picture copies it into `assets/`. A file already in the folder is used
where it is.

The insert dialog has one option, **Keep updated from the original file**. The document always uses its own
copy, so it stays portable and PDF export works. QWrite refreshes the copy when the original changes. If
the original is missing (on a collaborator's computer, say), the copy stays as it is. If the copy was edited
by hand, QWrite asks before replacing it.

The link is recorded in `.qwrite/links.json` when the original is in the same repository, and only on this
computer otherwise, so private paths are not committed.

### Existing documents

They keep opening and exporting as they are. **File > Move to its own folder** converts one: it copies the
styles and pictures, updates the links, and carries its history across. Nothing is converted automatically.

If a style is edited in a document that shares its template with others in the folder, QWrite asks: move
this document to its own folder, or change them all.

## The Styles panel

- "Template" becomes **Styles** and shows the open document's real values.
- The top of the panel names the template the document came from: "Based on: Report", with "(modified)" once
  its styles have been changed. *Reset to template* and *Apply template…* sit beside it.
- Changes apply and save at once. The template drop-down and all four buttons at the bottom go.
- Because *Discard changes* goes too, the panel gets **Undo** and **Reset to template**.
- Reset uses an untouched copy of the template's styles kept in the document folder
  (`_extensions/qwrite/original.yml`, with the template's name), written when the document is created or a
  template is applied. It does not need the central template, which may have changed, been deleted, or not
  exist on a collaborator's computer. To get a template's newer styles, apply it again (Styles only).
- A font or margin set in the document's YAML overrides the styles. The panel shows that value, marked as
  coming from the YAML, with a button to move it into the styles.
- Cover settings saved on the cover block by "Apply to this document only" are moved into the styles.

**Titles and covers**

- One title size and one subtitle size, used on a cover, in a title block or as the normal title. For
  existing templates with a cover, the cover's sizes are kept.
- Text *colour* stays a cover setting. White text on a picture would be invisible on a plain page.
- The Cover section is always shown: picture placement, background, text colour, alignment, position. With no
  cover in the document it has no effect, which needs the Word title fix above.

## Templates

- **File > Save as template** (exists) saves the document and its styles centrally, and it appears in the
  gallery.
- Templates are stored in two places: the ones that come with QWrite in its program folder (`templates/`,
  never edited, replaced by updates), and the user's own in `~/.qwrite/templates/`, which updates leave alone.
- To change one of your own templates: start a document from it, edit, and save as template under the same
  name. A template that comes with QWrite has to be saved under a new name.
- **File > Apply template…**, also linked from the Styles panel, opens the gallery and then asks:

| Option | Changes | Keeps |
|---|---|---|
| 1. Styles only | Fonts, sizes, spacing, headers, cover settings | All text |
| 2. Styles, cover and imprint | Also replaces the cover, title block, imprint and contents, or adds them | The rest of the text |
| 3. Whole template | Also replaces all the text | Only the YAML |

The dialog names what will be lost ("your cover text and picture will be replaced"). Before 2 or 3, QWrite
saves the old text beside the document as `<name> (before template).qmd`. A template without a cover or
imprint does not offer option 2. Template pictures get a new name if one is taken.

Template covers print YAML fields the document may not have (the report's imprint uses `year`, `address`,
`city`, `email`). Options 2 and 3 add the missing ones with the template's example values, and never change
existing ones. Decided 2026-12-04.

## Order of work

1. **Fixes that stand alone** (small): find templates where Quarto does, and copy a missing one in when a
   document opens; show pictures from other folders; the Word title; include styles and pictures in commits.
2. **Document folders** (medium): New, New from template, Save a copy, agents' `create_document`, the
   history rule.
3. **Styles panel** (medium): live editing, undo, one set of title sizes, cover section.
4. **Apply template** (small to medium).
5. **Pictures** (medium): copy in, paste and drop, keep updated.
6. **Move to its own folder** (medium, the riskiest): history is stored by file path, so it has to be
   replayed at the new path. `git.ts` already does a similar replay when it migrates old documents.

Later: several `.qmd` files in one document (with a `_quarto.yml`; QWrite's exports were checked to work with
one), and **Share as zip** for sending a whole document as one file.
