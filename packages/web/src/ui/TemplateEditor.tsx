/**
 * The Template tab of the left pane. The drop-down at the top picks the document's template (the project's
 * own, or a bundled one, copied in first); below it a form over that template's `qwrite-template.yml`. The
 * form edits the spec as written ("raw", see templateRaw.ts); every change is checked with core's
 * `normalizeTemplateSpec` and shown on the page at once (setTemplateDraft). At the bottom: "Modify current
 * template" writes the changed keys back (comments kept) and regenerates the template's Word, Typst and
 * HTML files; "Create new template…" saves them as a new template, which the document then uses;
 * "Discard changes".
 *
 * The state lives in a module store, so switching tabs keeps unsaved changes.
 */
import { ChevronDown } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { COVER_ATTRS, defaultCover, defaultTemplateSpec, normalizeTemplateSpec, TEMPLATE_PLACEHOLDERS } from '@qwrite/core';
import type { FontsResponse, TemplateCover, TemplateSpec, TemplateSpecFile } from '@qwrite/core/types';
import { coverPicture, coverUi, findCover, setCoverAttr, setCoverPicture } from '../editor/cover';
import { coverAttrStyle } from '../editor/nodeviews/CoverView';
import { openFileDialog } from '../files/store';
import { api } from '../api';
import type { DocController } from '../editor/controller';
import { Store, useStore } from '../state/store';
import { useController } from './context';
import { dragPaneWidth, endPaneResize, panes, setPanes } from './panes';
import { applyTemplateToDocument, refreshTemplates, setTemplateDraft, useTemplateStatus } from './templateStatus';
import { Modal } from './Dialogs';
import {
  errorsAt,
  fieldText,
  fieldValue,
  fmtPt,
  getAt,
  HEADING_STYLES,
  headingStyleOf,
  marginsPerSide,
  ptToCm,
  setAt,
  setHeaderFooter,
  setHeadingLevel,
  setMarginSide,
  setMarginsPerSide,
  SIDES,
  type Raw,
  type Slot,
} from './templateRaw';

interface EditorState {
  /** The template being edited (a project template's folder name). */
  name: string | null;
  file: TemplateSpecFile | null;
  /** Unsaved changes: the whole raw spec as edited (null: none). */
  draft: Raw | null;
  loading: boolean;
  busy: boolean;
  msg: { text: string; error?: boolean } | null;
}

const editor = new Store<EditorState>({ name: null, file: null, draft: null, loading: false, busy: false, msg: null });

/** The Template tab's unsaved changes (the whole raw spec) for the template `name`, or null: Save as template includes them. */
export function unsavedTemplateDraft(name: string | null): Raw | null {
  const s = editor.get();
  return s.draft && s.name && (!name || s.name === name) ? s.draft : null;
}

async function load(name: string) {
  editor.set({ name, loading: true, msg: null });
  try {
    const file = await api.templateSpec(name);
    if (editor.get().name === name) editor.set({ file, draft: null, loading: false });
  } catch (e) {
    if (editor.get().name === name) editor.set({ file: null, draft: null, loading: false, msg: { text: (e as Error).message, error: true } });
  }
}

/** Read the file again in the background (edited in another program?); kept only while nothing is unsaved. */
async function refresh() {
  const { name, draft, busy, loading } = editor.get();
  if (!name || draft || busy || loading) return;
  try {
    const file = await api.templateSpec(name);
    const now = editor.get();
    if (now.name === name && !now.draft && !now.busy && file.text !== now.file?.text) editor.set({ file });
  } catch {
    /* keep what is shown */
  }
}

/** Pick template `name` for editing (dropping unsaved changes to another one). */
export function editTemplate(name: string): void {
  const s = editor.get();
  if (s.name === name && s.file) return;
  setTemplateDraft(null);
  void load(name);
}

/** Show the Template tab (widening the left pane if it is narrow), editing `name` when given. */
export function openTemplateEditor(c: DocController, name?: string): void {
  if (name) editTemplate(name);
  c.store.set({ leftTab: 'template' });
  setPanes({ left: true });
  if (panes.get().leftWidth < 360) {
    dragPaneWidth('left', 360);
    endPaneResize();
  }
}

// --- fonts (asked once per session) ------------------------------------------------------------

let fontList: Promise<FontsResponse> | null = null;
function useFonts(): FontsResponse | null {
  const [f, setF] = useState<FontsResponse | null>(null);
  useEffect(() => {
    fontList ??= api.fonts().catch(() => ((fontList = null), { fonts: [], source: 'none' as const }));
    let live = true;
    void fontList.then((r) => live && setF(r));
    return () => {
      live = false;
    };
  }, []);
  return f;
}

// --- fields --------------------------------------------------------------------------------------

function Errors({ list }: { list: string[] }) {
  return (
    <>
      {list.map((e) => (
        <div key={e} className="qw-error-text">
          {e}
        </div>
      ))}
    </>
  );
}

/**
 * A text field for a number or length. Keeps its own text while typing ("2.0" stays "2.0" though it is
 * stored as 2) and takes the stored value again when it changes from elsewhere.
 */
function ValueInput({ value, placeholder, onChange, width, title }: { value: unknown; placeholder?: string; onChange: (v: unknown) => void; width?: number; title?: string }) {
  const [text, setText] = useState(fieldText(value));
  const mine = useRef(value);
  useEffect(() => {
    if (value !== mine.current) setText(fieldText(value));
    mine.current = value;
  }, [value]);
  return (
    <input
      className="qw-input"
      style={width ? { width } : undefined}
      value={text}
      placeholder={placeholder}
      title={title}
      onChange={(e) => {
        setText(e.target.value);
        const v = fieldValue(e.target.value);
        mine.current = v;
        onChange(v);
      }}
    />
  );
}

function Row({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="qw-te-row">
      <span className="qw-te-label" title={hint}>
        {label}
      </span>
      <div className="qw-te-control">{children}</div>
    </div>
  );
}

/** How an option value reads in a drop-down: "portrait" → "Portrait", "a4" → "A4" (the YAML keeps the value). */
const optionLabel = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);

function Select<T extends string>({ value, options, dflt, onChange }: { value: unknown; options: readonly T[]; dflt: string; onChange: (v: T | undefined) => void }) {
  return (
    <select className="qw-input" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange((e.target.value || undefined) as T | undefined)}>
      <option value="">Default ({optionLabel(dflt)})</option>
      {options.map((o) => (
        <option key={o} value={o}>
          {optionLabel(o)}
        </option>
      ))}
    </select>
  );
}

/** A font name: type, or pick from the fonts on this computer (each shown in its own face). */
function FontInput({ value, placeholder, onChange, fonts }: { value: unknown; placeholder: string; onChange: (v: string | undefined) => void; fonts: FontsResponse | null }) {
  const text = typeof value === 'string' ? value : '';
  const [open, setOpen] = useState(false);
  // Typed since the list opened: filter by the text; otherwise the whole list, at the current font.
  const [typed, setTyped] = useState(false);
  const [hi, setHi] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const list = fonts?.fonts ?? [];
  const name = text.trim() || placeholder;
  const q = typed ? text.trim().toLowerCase() : '';
  const shown = useMemo(() => {
    if (!q) return list;
    const starts = list.filter((f) => f.toLowerCase().startsWith(q));
    return [...starts, ...list.filter((f) => !f.toLowerCase().startsWith(q) && f.toLowerCase().includes(q))];
  }, [list, q]);
  const known = !list.length || list.some((f) => f.toLowerCase() === name.toLowerCase());
  const show = () => {
    setTyped(false);
    setHi(Math.max(0, list.findIndex((f) => f.toLowerCase() === name.toLowerCase())));
    setOpen(true);
  };
  // Keep the highlighted font in view (the current one when the list opens).
  useEffect(() => {
    const ul = listRef.current;
    const el = ul?.querySelector<HTMLElement>('.is-selected');
    if (!open || !ul || !el) return;
    // Scroll the list only (scrollIntoView would move the pane too).
    if (el.offsetTop < ul.scrollTop || el.offsetTop + el.offsetHeight > ul.scrollTop + ul.clientHeight)
      ul.scrollTop = typed ? el.offsetTop - ul.clientHeight + el.offsetHeight : el.offsetTop - ul.clientHeight / 2;
  }, [open, hi, typed]);
  const pick = (f: string) => {
    onChange(f);
    setOpen(false);
  };
  return (
    <div className="qw-te-font">
      <input
        ref={inputRef}
        className="qw-input"
        value={text}
        placeholder={placeholder}
        style={{ fontFamily: `"${name}", var(--qw-sans)` }}
        role="combobox"
        aria-expanded={open}
        onFocus={show}
        onMouseDown={() => !open && show()}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          onChange(e.target.value || undefined);
          setTyped(true);
          setOpen(true);
          setHi(0);
        }}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            show();
            return;
          }
          if (!open || !shown.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setHi((h) => (h + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            pick(shown[hi]);
          } else if (e.key === 'Escape') setOpen(false);
        }}
      />
      <button
        type="button"
        className="qw-te-font-toggle"
        tabIndex={-1}
        aria-label="Show the installed fonts"
        title={list.length ? 'Show the installed fonts' : fonts ? 'No font list' : 'Loading the font list…'}
        onMouseDown={(e) => {
          e.preventDefault();
          if (open) setOpen(false);
          else {
            inputRef.current?.focus();
            show();
          }
        }}
      >
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && !fonts && <div className="qw-te-font-list qw-small qw-muted" style={{ padding: '6px 8px' }}>Loading the font list…</div>}
      {open && shown.length > 0 && (
        <ul className="qw-te-font-list" role="listbox" ref={listRef}>
          {shown.map((f, i) => (
            <li
              key={f}
              role="option"
              aria-selected={i === hi}
              className={`${i === hi ? 'is-selected' : ''}${f.toLowerCase() === name.toLowerCase() ? ' is-current' : ''}`}
              style={{ fontFamily: `"${f}", var(--qw-sans)` }}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(f);
              }}
              onMouseEnter={() => setHi(i)}
            >
              {f}
            </li>
          ))}
        </ul>
      )}
      {!known && fonts && !open && (
        <div className="qw-small qw-te-warn">
          {fonts.source === 'typst'
            ? `Typst cannot find "${name}" on this computer: PDF output would use a fallback font. Word shows it only where it is installed.`
            : `"${name}" is not installed on this computer.`}
        </div>
      )}
    </div>
  );
}

function ColorInput({ value, dflt, onChange }: { value: unknown; dflt: string; onChange: (v: string | undefined) => void }) {
  const text = typeof value === 'string' ? value : '';
  const ok = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.test(text.trim());
  const swatch = ok ? (text.trim().startsWith('#') ? text.trim() : `#${text.trim()}`) : dflt;
  const full = swatch.length === 4 ? `#${swatch.slice(1).replace(/./g, (c) => c + c)}` : swatch;
  return (
    <div className="qw-row" style={{ marginTop: 0, gap: 6 }}>
      <input type="color" className="qw-te-swatch" value={full.toLowerCase()} onChange={(e) => onChange(e.target.value.toUpperCase())} aria-label="Pick a colour" />
      <input className="qw-input" value={text} placeholder={dflt} onChange={(e) => onChange(e.target.value || undefined)} style={{ width: 100 }} />
    </div>
  );
}

function Section({ title, children, open = false }: { title: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details className="qw-te-section" open={open}>
      <summary>{title}</summary>
      <div className="qw-te-body">{children}</div>
    </details>
  );
}

// --- cover page: for this document, or the template ---------------------------------------------------

/** A text field for one cover setting of this document: blank = the template's. */
function CoverAttrField({ value, placeholder, width, onCommit }: { value: string; placeholder: string; width?: number; onCommit: (v: string | null) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => text.trim() !== value && onCommit(text.trim() || null);
  return (
    <input
      className="qw-input"
      style={width ? { width } : undefined}
      value={text}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), commit())}
    />
  );
}

/** The open document's cover: its own settings (attributes on its cover block) and its picture. */
function CoverDocFields({ base, headingColor }: { base: TemplateCover; headingColor: string }) {
  const c = useController();
  const [, bump] = useState(0);
  useEffect(() => {
    const ed = c.editor;
    if (!ed) return;
    const f = () => bump((x) => x + 1);
    ed.on('transaction', f);
    return () => {
      ed.off('transaction', f);
    };
  }, [c.editor]);
  const ed = c.editor;
  const cover = findCover(ed);
  if (!ed || !cover)
    return (
      <p className="qw-small qw-muted">
        This document has no cover. A <code>::: {'{.cover}'}</code> block at its top becomes one (the templates&apos; starter documents have one).
      </p>
    );
  const get = (k: string) => cover.pattr[2].find(([x]) => x === k)?.[1] ?? '';
  const put = (k: string) => (v: string | null) => setCoverAttr(ed, k, v);
  const pic = coverPicture(ed);
  const { errors } = coverAttrStyle(cover.pattr[2]);
  const own = cover.pattr[2].some(([k]) => (COVER_ATTRS as readonly string[]).includes(k));
  const sel = (k: string, options: Array<[string, string]>, dflt: string) => (
    <select className="qw-input" value={get(k)} onChange={(e) => put(k)(e.target.value || null)}>
      <option value="">Template&apos;s ({dflt})</option>
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
  return (
    <>
      <p className="qw-small qw-muted" style={{ margin: '0 0 6px' }}>
        Changes apply to this document at once. Blank fields use the template&apos;s settings.
      </p>
      <Row label="Picture file" hint="A picture beside the document, such as assets/cover.png">
        {pic ? (
          <div className="qw-row" style={{ marginTop: 0, gap: 6 }}>
            <CoverAttrField value={pic.src} placeholder="assets/cover.png" onCommit={(v) => v && setCoverPicture(ed, v)} />
            <button className="qw-btn qw-btn-sm" onClick={() => openFileDialog('image', { onFile: (p) => setCoverPicture(ed, p) })}>
              Choose…
            </button>
          </div>
        ) : (
          <span className="qw-small qw-muted">No picture on the cover (insert one inside the cover block).</span>
        )}
      </Row>
      <Row label="Picture">{sel('image', [['full-bleed', 'Whole page, behind the text'], ['full-width', 'Across the text width']], base.image === 'full-bleed' ? 'whole page' : 'text width')}</Row>
      <Row label="Background">
        <ColorInput value={get('background')} dflt={base.background ?? '#FFFFFF'} onChange={(v) => put('background')(v ?? null)} />
      </Row>
      <Row label="Text colour">
        <ColorInput value={get('color')} dflt={base.color ?? headingColor} onChange={(v) => put('color')(v ?? null)} />
      </Row>
      <Row label="Alignment">{sel('align', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], base.align)}</Row>
      <Row label="Text starts at" hint="From the top of the page, with a unit: 8cm, 3in">
        <CoverAttrField value={get('top')} placeholder={ptToCm(base.topPt)} width={90} onCommit={put('top')} />
      </Row>
      <Row label="Title size">
        <CoverAttrField value={get('title-size')} placeholder={`${base.sizes.title}`} width={70} onCommit={put('title-size')} />
        <span className="qw-small qw-muted"> pt</span>
      </Row>
      <Row label="Subtitle size">
        <CoverAttrField value={get('subtitle-size')} placeholder={`${base.sizes.subtitle}`} width={70} onCommit={put('subtitle-size')} />
        <span className="qw-small qw-muted"> pt</span>
      </Row>
      <Row label="Note size">
        <CoverAttrField value={get('note-size')} placeholder={`${base.sizes.note}`} width={70} onCommit={put('note-size')} />
        <span className="qw-small qw-muted"> pt</span>
      </Row>
      <Errors list={errors} />
      <button className="qw-btn qw-btn-sm" disabled={!own} onClick={() => COVER_ATTRS.forEach((k) => setCoverAttr(ed, k, null))}>
        Use the template&apos;s settings
      </button>
    </>
  );
}

/**
 * The Cover page section: the one place for cover settings. "This document" edits the open document's cover
 * block (attributes that override the template); "The template" edits the template's `cover:` (all its
 * documents, saved with Modify current template). The cover's button, picture and right-click open it here.
 */
function CoverSection({ raw, spec, errors, set }: { raw: Raw; spec: TemplateSpec; errors: string[]; set: (r: Raw) => void }) {
  const scope = useStore(coverUi, (s) => s.scope);
  const reveal = useStore(coverUi, (s) => s.reveal);
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!reveal || !ref.current) return;
    ref.current.open = true;
    ref.current.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [reveal]);
  const at = (...p: string[]) => getAt(raw, p);
  const put = (p: string[]) => (v: unknown) => set(setAt(raw, p, v));
  const err = (...p: string[]) => <Errors list={errorsAt(errors, p)} />;
  return (
    <details className="qw-te-section" ref={ref}>
      <summary>Cover page</summary>
      <div className="qw-te-body">
        <div className="qw-te-scope" role="radiogroup" aria-label="Cover settings for">
          <button role="radio" aria-checked={scope === 'document'} className={scope === 'document' ? 'is-active' : ''} onClick={() => coverUi.set({ scope: 'document' })}>
            This document
          </button>
          <button role="radio" aria-checked={scope === 'template'} className={scope === 'template' ? 'is-active' : ''} onClick={() => coverUi.set({ scope: 'template' })}>
            The template (all documents)
          </button>
        </div>
        {scope === 'document' ? (
          <CoverDocFields base={spec.cover ?? defaultCover(spec)} headingColor={spec.colors.heading} />
        ) : (
          <>
            <p className="qw-small qw-muted" style={{ margin: '0 0 6px' }}>
              How a <code>::: {'{.cover}'}</code> block at the top of a document is drawn, for every document on this template (saved with Modify current template).
            </p>
            <label className="qw-te-check qw-small">
              <input
                type="checkbox"
                checked={!!spec.cover}
                // Not an empty mapping: saving drops empty sections.
                onChange={(e) => set(setAt(raw, ['cover'], e.target.checked ? (getAt(raw, ['cover']) ?? { image: 'full-width' }) : undefined))}
              />{' '}
              This template has its own cover settings
            </label>
            {spec.cover && (
              <>
                <Row label="Picture">
                  <Select value={at('cover', 'image')} options={['full-bleed', 'full-width'] as const} dflt="full-width" onChange={put(['cover', 'image'])} />
                </Row>
                <Row label="Background" hint="The cover page only; blank for none">
                  <ColorInput value={at('cover', 'background')} dflt="#FFFFFF" onChange={put(['cover', 'background'])} />
                </Row>
                <Row label="Text colour" hint="Blank: the heading colour for the title, the text colour for the rest">
                  <ColorInput value={at('cover', 'color')} dflt={spec.colors.heading} onChange={put(['cover', 'color'])} />
                </Row>
                <Row label="Alignment">
                  <Select value={at('cover', 'align')} options={['left', 'center', 'right'] as const} dflt="left" onChange={put(['cover', 'align'])} />
                </Row>
                <Row label="Text starts at" hint="From the top of the page, with a unit: 9cm, 3in">
                  <ValueInput value={at('cover', 'top')} placeholder={ptToCm(spec.cover.topPt)} onChange={put(['cover', 'top'])} width={90} />
                </Row>
                <Row label="Title size">
                  <ValueInput value={at('cover', 'title')} placeholder={`${spec.cover.sizes.title}`} onChange={put(['cover', 'title'])} width={70} />
                  <span className="qw-small qw-muted"> pt</span>
                </Row>
                <Row label="Subtitle size">
                  <ValueInput value={at('cover', 'subtitle')} placeholder={`${spec.cover.sizes.subtitle}`} onChange={put(['cover', 'subtitle'])} width={70} />
                  <span className="qw-small qw-muted"> pt</span>
                </Row>
                <Row label="Note size">
                  <ValueInput value={at('cover', 'note')} placeholder={`${spec.cover.sizes.note}`} onChange={put(['cover', 'note'])} width={70} />
                  <span className="qw-small qw-muted"> pt</span>
                </Row>
              </>
            )}
            {err('cover')}
          </>
        )}
      </div>
    </details>
  );
}

// --- the form ------------------------------------------------------------------------------------

const PAPERS = ['a4', 'a5', 'a3', 'letter', 'legal'] as const;
const DEFAULTS = defaultTemplateSpec();

function HeaderFooterFields({ which, raw, spec, errors, set }: { which: 'header' | 'footer'; raw: Raw; spec: TemplateSpec; errors: string[]; set: (r: Raw) => void }) {
  const refs = useRef<Partial<Record<Slot, HTMLInputElement | null>>>({});
  const last = useRef<Slot>('center');
  const insert = (p: string) => {
    const slot = last.current;
    const el = refs.current[slot];
    const cur = spec[which][slot];
    const at = el && document.activeElement === el ? (el.selectionStart ?? cur.length) : cur.length;
    set(setHeaderFooter(raw, which, slot, `${cur.slice(0, at)}{${p}}${cur.slice(at)}`, spec));
  };
  return (
    <>
      {(['left', 'center', 'right'] as const).map((slot) => (
        <Row key={slot} label={slot === 'center' ? 'Centre' : slot === 'left' ? 'Left' : 'Right'}>
          <input
            ref={(el) => {
              refs.current[slot] = el;
            }}
            className="qw-input"
            value={spec[which][slot]}
            onFocus={() => (last.current = slot)}
            onChange={(e) => set(setHeaderFooter(raw, which, slot, e.target.value, spec))}
          />
        </Row>
      ))}
      <div className="qw-row qw-te-insert">
        <span className="qw-small qw-muted">Insert</span>
        {TEMPLATE_PLACEHOLDERS.map((p) => (
          <button key={p} className="qw-btn qw-btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(p)} title={`Insert {${p}} where the cursor is`}>
            {p === 'pages' ? 'page count' : p}
          </button>
        ))}
      </div>
      <Errors list={errorsAt(errors, [which])} />
    </>
  );
}

function TemplateForm({ raw, spec, errors, set, fonts }: { raw: Raw; spec: TemplateSpec; errors: string[]; set: (r: Raw) => void; fonts: FontsResponse | null }) {
  const at = (...p: string[]) => getAt(raw, p);
  const put = (p: string[]) => (v: unknown) => set(setAt(raw, p, v));
  const err = (...p: string[]) => <Errors list={errorsAt(errors, p)} />;
  const perSide = marginsPerSide(raw);
  const levels = spec.headings.levels;
  const sizeKeys: Array<[string, keyof TemplateSpec['sizes'], string]> = [
    ['title', 'title', 'Title'],
    ['subtitle', 'subtitle', 'Subtitle'],
    ['abstract', 'abstract', 'Abstract'],
    ['caption', 'caption', 'Captions'],
    ['table', 'table', 'Tables'],
    ['table-note', 'tableNote', 'Table notes'],
    ['footnote', 'footnote', 'Footnotes'],
    ['header-footer', 'headerFooter', 'Header & footer'],
  ];
  const line = spec.spacing.line != null ? String(spec.spacing.line) : fmtPt(spec.spacing.lineExactPt ?? 0);

  return (
    <div className="qw-te-form">
      <Section title="About" open>
        <Row label="Title">
          <input className="qw-input" value={fieldText(at('title'))} placeholder={spec.name} onChange={(e) => put(['title'])(e.target.value || undefined)} />
        </Row>
        <Row label="Description">
          <textarea className="qw-input" rows={2} value={fieldText(at('description'))} onChange={(e) => put(['description'])(e.target.value || undefined)} />
        </Row>
        <Row label="Formats">
          <span className="qw-small qw-muted">
            {spec.name}-docx, {spec.name}-typst, {spec.name}-html
          </span>
        </Row>
      </Section>

      <Section title="Page" open>
        <Row label="Paper">
          <Select value={at('page', 'paper')} options={PAPERS} dflt={DEFAULTS.page.paper} onChange={put(['page', 'paper'])} />
        </Row>
        {err('page', 'paper')}
        <Row label="Orientation">
          <Select value={at('page', 'orientation')} options={['portrait', 'landscape'] as const} dflt="portrait" onChange={put(['page', 'orientation'])} />
        </Row>
        <Row label="Margins" hint="A length with a unit: 2.54cm, 25mm, 1in, 72pt">
          {perSide ? (
            <div className="qw-te-sides">
              {SIDES.map((s) => (
                <label key={s} className="qw-small">
                  {s}
                  <ValueInput value={getAt(raw, ['page', 'margins', s])} placeholder={ptToCm(spec.page.margins[s])} onChange={(v) => set(setMarginSide(raw, s, v, spec))} />
                </label>
              ))}
            </div>
          ) : (
            <ValueInput value={at('page', 'margins')} placeholder={ptToCm(spec.page.margins.top)} onChange={put(['page', 'margins'])} width={110} title="A length with a unit: 2.54cm, 25mm, 1in" />
          )}
          <label className="qw-te-check qw-small">
            <input type="checkbox" checked={perSide} onChange={(e) => set(setMarginsPerSide(raw, e.target.checked, spec))} /> Different on each side
          </label>
        </Row>
        {err('page', 'margins')}
      </Section>

      <Section title="Fonts" open>
        <Row label="Body">
          <FontInput value={at('fonts', 'body')} placeholder={DEFAULTS.fonts.body} onChange={put(['fonts', 'body'])} fonts={fonts} />
        </Row>
        <Row label="Headings">
          <FontInput value={at('fonts', 'heading')} placeholder={spec.fonts.body} onChange={put(['fonts', 'heading'])} fonts={fonts} />
        </Row>
        <Row label="Code">
          <FontInput value={at('fonts', 'mono')} placeholder={DEFAULTS.fonts.mono} onChange={put(['fonts', 'mono'])} fonts={fonts} />
        </Row>
        {err('fonts')}
        {fonts && fonts.source === 'none' && <p className="qw-small qw-muted">No font list: QWrite could not ask Quarto's Typst or the system. Type font names.</p>}
        <Row label="Body size" hint="Points">
          <ValueInput value={at('sizes', 'body')} placeholder={`${spec.sizes.body}`} onChange={put(['sizes', 'body'])} width={70} />
          <span className="qw-small qw-muted"> pt</span>
        </Row>
        {err('sizes', 'body')}
        <details className="qw-te-more">
          <summary className="qw-small">Other sizes</summary>
          {sizeKeys.map(([key, prop, label]) => (
            <Row key={key} label={label}>
              <ValueInput value={at('sizes', key)} placeholder={`${spec.sizes[prop]}`} onChange={put(['sizes', key])} width={70} />
              <span className="qw-small qw-muted"> pt</span>
            </Row>
          ))}
          {sizeKeys.map(([key]) => err('sizes', key))}
        </details>
      </Section>

      <Section title="Paragraphs">
        <Row label="Line spacing" hint="A multiple (1 single, 1.5, 2 double) or an exact length such as 14pt">
          <ValueInput value={at('spacing', 'line')} placeholder={line} onChange={put(['spacing', 'line'])} width={80} />
        </Row>
        {err('spacing', 'line')}
        <Row label="Space before">
          <ValueInput value={at('spacing', 'before')} placeholder={fmtPt(spec.spacing.beforePt)} onChange={put(['spacing', 'before'])} width={80} />
        </Row>
        <Row label="Space after">
          <ValueInput value={at('spacing', 'after')} placeholder={fmtPt(spec.spacing.afterPt)} onChange={put(['spacing', 'after'])} width={80} />
        </Row>
        <Row label="First-line indent" hint="0 for none; never after a heading">
          <ValueInput value={at('spacing', 'indent')} placeholder={fmtPt(spec.spacing.indentPt)} onChange={put(['spacing', 'indent'])} width={80} />
        </Row>
        {err('spacing', 'before')}
        {err('spacing', 'after')}
        {err('spacing', 'indent')}
        <Row label="Justify">
          <label className="qw-te-check qw-small">
            <input type="checkbox" checked={spec.justify} onChange={(e) => put(['justify'])(e.target.checked)} /> Justified text
          </label>
        </Row>
        <Row label="Table lines" hint="Line spacing in table cells: a multiple">
          <ValueInput value={at('spacing', 'table-line')} placeholder={`${spec.spacing.tableLine}`} onChange={put(['spacing', 'table-line'])} width={80} />
        </Row>
        <Row label="Cell padding" hint="Space above and below table cell text">
          <ValueInput value={at('spacing', 'table-padding')} placeholder={fmtPt(spec.spacing.tablePaddingPt)} onChange={put(['spacing', 'table-padding'])} width={80} />
        </Row>
        {err('spacing', 'table-line')}
        {err('spacing', 'table-padding')}
      </Section>

      <Section title="Headings">
        <label className="qw-te-check qw-small">
          <input type="checkbox" checked={spec.headings.numbered} onChange={(e) => put(['headings', 'numbered'])(e.target.checked)} /> Numbered (1, 1.1, 1.1.1)
        </label>
        <table className="qw-te-levels">
          <thead>
            <tr>
              <th>Level</th>
              <th title="Points">Size</th>
              <th>Style</th>
              <th title="Space before, points">Before</th>
              <th title="Space after, points">After</th>
            </tr>
          </thead>
          <tbody>
            {levels.map((l, i) => {
              const h = `h${i + 1}` as keyof TemplateSpec['sizes'];
              return (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>
                    <ValueInput value={at('sizes', h)} placeholder={`${spec.sizes[h]}`} onChange={put(['sizes', h])} />
                  </td>
                  <td>
                    <select className="qw-input" value={headingStyleOf(l)} onChange={(e) => set(setHeadingLevel(raw, spec, i, 'style', e.target.value))}>
                      {HEADING_STYLES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <ValueInput value={l.beforePt} onChange={(v) => set(setHeadingLevel(raw, spec, i, 'space-before', v))} />
                  </td>
                  <td>
                    <ValueInput value={l.afterPt} onChange={(v) => set(setHeadingLevel(raw, spec, i, 'space-after', v))} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {err('headings')}
        {[1, 2, 3, 4, 5, 6].map((n) => err('sizes', `h${n}`))}
        <Row label="Colour">
          <ColorInput value={at('colors', 'heading')} dflt={DEFAULTS.colors.heading} onChange={put(['colors', 'heading'])} />
        </Row>
        {err('colors', 'heading')}
      </Section>

      <Section title="Captions & links">
        <Row label="Table captions">
          <Select value={at('captions', 'table')} options={['above', 'below'] as const} dflt={DEFAULTS.captions.table} onChange={put(['captions', 'table'])} />
        </Row>
        <Row label="Figure captions">
          <Select value={at('captions', 'figure')} options={['above', 'below'] as const} dflt={DEFAULTS.captions.figure} onChange={put(['captions', 'figure'])} />
        </Row>
        <Row label="Label style" hint='How "Table 1" is set'>
          <Select value={at('captions', 'label')} options={['plain', 'bold', 'italic'] as const} dflt={DEFAULTS.captions.label} onChange={put(['captions', 'label'])} />
        </Row>
        <Row label="Separator" hint='What follows "Table 1", such as ": " or ". "'>
          <input className="qw-input" value={fieldText(at('captions', 'separator'))} placeholder="Quarto's" onChange={(e) => put(['captions', 'separator'])(e.target.value || undefined)} style={{ width: 80 }} />
        </Row>
        {err('captions')}
        <Row label="Link colour">
          <ColorInput value={at('colors', 'link')} dflt={DEFAULTS.colors.link} onChange={put(['colors', 'link'])} />
        </Row>
        {err('colors', 'link')}
      </Section>

      <CoverSection raw={raw} spec={spec} errors={errors} set={set} />

      <Section title="Header">
        <HeaderFooterFields which="header" raw={raw} spec={spec} errors={errors} set={set} />
      </Section>
      <Section title="Footer">
        <HeaderFooterFields which="footer" raw={raw} spec={spec} errors={errors} set={set} />
      </Section>
    </div>
  );
}

// --- the tab -------------------------------------------------------------------------------------

const NAME_OK = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** "Create new template": a name and title for a new template holding the form's changes. */
function NewTemplateDialog({ from, fromTitle, onCreate, onClose }: { from: string; fromTitle: string; onCreate: (name: string, title: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(`${from}-mine`);
  const [title, setTitle] = useState(`${fromTitle} (my version)`);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ok = NAME_OK.test(name.trim());
  const create = async () => {
    setBusy(true);
    setErr('');
    try {
      await onCreate(name.trim(), title.trim() || name.trim());
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="Create new template" onClose={onClose}>
      <form
        className="qw-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok && !busy) void create();
        }}
      >
        <p className="qw-small qw-muted">
          A new template with your changes, starting from “{fromTitle}”, which stays as it was. This document will use the new one.
        </p>
        <label>
          Title
          <input className="qw-input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </label>
        <label>
          Name <span className="qw-muted">(its folder in _extensions/, and formats {ok ? name.trim() : 'name'}-docx …)</span>
          <input className="qw-input" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!ok && name && <div className="qw-error-text">Use letters, digits, - and _ only.</div>}
        {err && <div className="qw-error-text">{err}</div>}
        <div className="qw-row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="qw-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="qw-btn qw-btn-primary" disabled={busy || !ok}>
            {busy ? 'Creating…' : 'Create template'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function TemplateTab() {
  const c = useController();
  const s = useStore(editor, (x) => x);
  const st = useTemplateStatus();
  const fonts = useFonts();
  const [creating, setCreating] = useState(false);
  // The form needs room: widen a narrow left pane when the tab opens (the user can drag it back).
  useEffect(() => {
    if (panes.get().leftWidth < 340) {
      dragPaneWidth('left', 360);
      endPaneResize();
    }
  }, []);

  useEffect(() => {
    if (!st) void refreshTemplates();
  }, [st]);
  // The template the document uses is the one the form edits; follow it when the document switches
  // (unless there are unsaved changes to the one being edited).
  const usedName = st?.used[0]?.name ?? null;
  useEffect(() => {
    const x = editor.get();
    if (usedName && x.name !== usedName && !x.draft) editTemplate(usedName);
  }, [usedName]);
  // The spec may have been edited in another program: read it again on focus when nothing is unsaved.
  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const raw = s.draft ?? s.file?.raw ?? null;
  const parsed = useMemo(() => (raw ? normalizeTemplateSpec({ ...raw, name: s.name }, s.name ?? 'template') : null), [raw, s.name]);
  useEffect(() => {
    setTemplateDraft(s.draft && parsed && s.name ? { name: s.name, spec: parsed.spec } : null);
  }, [s.draft, parsed, s.name]);

  // The choices: the project's templates, then the bundled ones not copied into the project yet.
  const project = (st?.available ?? []).filter((t) => t.source === 'project');
  const library = (st?.available ?? []).filter((t) => t.source === 'library' && !project.some((p) => p.name === t.name));
  const bundled = (st?.available ?? []).filter((t) => t.source === 'bundled' && !project.some((p) => p.name === t.name));
  const usedTitle = st?.used[0]?.spec.title ?? usedName ?? '';

  const choose = async (name: string) => {
    if (!name || name === usedName) return;
    if (s.draft && !window.confirm('Discard the unsaved changes to this template?')) return;
    setTemplateDraft(null);
    editor.set({ draft: null, busy: true, msg: { text: 'Switching the document…' } });
    try {
      const note = await applyTemplateToDocument(c, name);
      editTemplate(name);
      editor.set({ busy: false, msg: { text: note } });
    } catch (e) {
      editor.set({ busy: false, msg: { text: (e as Error).message, error: true } });
    }
  };

  const set = (r: Raw) => editor.set({ draft: r, msg: null });
  const discard = () => {
    editor.set({ draft: null, msg: null });
    setTemplateDraft(null);
  };
  /** "Modify current template": write the changes into the template the document uses. */
  const save = async () => {
    if (!s.name || !s.draft) return;
    editor.set({ busy: true, msg: null });
    try {
      const r = await api.templateSave(s.name, s.draft);
      const w = r.generated.warnings.length ? ` Warnings: ${r.generated.warnings.join('; ')}` : '';
      editor.set({ file: r.file, draft: null, busy: false, msg: { text: `Saved to “${usedTitle}”.${r.generated.written.length ? ` Regenerated ${r.generated.written.join(', ')}.` : ''}${w}` } });
      await refreshTemplates();
      setTemplateDraft(null);
    } catch (e) {
      editor.set({ busy: false, msg: { text: (e as Error).message, error: true } });
    }
  };
  /** "Create new template": a copy of the current one under a new name, with the changes, used by the document. */
  const createNew = async (name: string, title: string) => {
    if (!s.name || !s.draft) return;
    const changes: Raw = { ...s.draft, title };
    if ('name' in changes) changes.name = name;
    await api.templateNew({ name, from: s.name, title });
    await api.templateSave(name, changes);
    setTemplateDraft(null);
    editor.set({ draft: null, busy: true, msg: null });
    try {
      const note = await applyTemplateToDocument(c, name);
      editTemplate(name);
      editor.set({ busy: false, msg: { text: `Created “${title}” with your changes. ${note}` } });
    } catch (e) {
      editor.set({ busy: false, msg: { text: (e as Error).message, error: true } });
    }
  };

  if (!st) return <p className="qw-muted">Loading…</p>;
  const errors = parsed?.errors.length ?? 0;
  const canApply = !!s.draft && !s.busy && errors === 0;
  return (
    <div className="qw-te">
      <div className="qw-te-head">
        <select className="qw-input" value={usedName ?? ''} aria-label="Template this document uses" disabled={s.busy} onChange={(e) => void choose(e.target.value)}>
          {!usedName && <option value="">Choose a template…</option>}
          {usedName && !project.some((t) => t.name === usedName) && <option value={usedName}>{usedTitle}</option>}
          {project.length > 0 && (
            <optgroup label="In this project">
              {project.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.title}
                </option>
              ))}
            </optgroup>
          )}
          {library.length > 0 && (
            <optgroup label="My templates">
              {library.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.title}
                </option>
              ))}
            </optgroup>
          )}
          {bundled.length > 0 && (
            <optgroup label="Bundled with QWrite">
              {bundled.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.title}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        {!usedName && (
          <p className="qw-small qw-muted" style={{ margin: '6px 0 0' }}>
            This document uses Quarto's default formats. Choose a template to give it page, font and heading settings you can change here (a bundled one is copied
            next to the document first).
          </p>
        )}
      </div>

      {usedName && s.loading && <p className="qw-muted">Loading…</p>}
      {usedName && !s.loading && s.file && !raw && <p className="qw-error-text">{s.file.errors[0] ?? 'The template file is not valid YAML.'} Fix qwrite-template.yml in a text editor, then come back.</p>}
      {usedName && !s.loading && raw && parsed && <TemplateForm raw={raw} spec={parsed.spec} errors={parsed.errors} set={set} fonts={fonts} />}

      {usedName && raw && parsed && (
        <div className="qw-te-bar">
          {errors > 0 && <div className="qw-error-text">{errors === 1 ? 'Fix the error above first.' : `Fix the ${errors} errors above first.`}</div>}
          {parsed.warnings.length > 0 && !s.draft && <div className="qw-small qw-muted">{parsed.warnings.join('; ')}</div>}
          <span className="qw-small qw-muted">{s.draft ? 'Unsaved changes' : 'No changes'}</span>
          <div className="qw-te-actions">
            <button className="qw-btn qw-btn-primary" disabled={!canApply} onClick={() => void save()} title={`Save the changes to “${usedTitle}” (_extensions/${s.name}/)`}>
              {s.busy && s.draft ? 'Saving…' : 'Modify current template'}
            </button>
            <button className="qw-btn" disabled={!canApply} onClick={() => setCreating(true)} title="Save the changes as a new template, leaving the current one as it was">
              Create new template…
            </button>
            <button className="qw-btn" disabled={!s.draft || s.busy} onClick={discard}>
              Discard changes
            </button>
          </div>
          {s.msg && <div className={s.msg.error ? 'qw-error-text' : 'qw-small'} style={{ whiteSpace: 'pre-wrap' }}>{s.msg.text}</div>}
        </div>
      )}
      {(!usedName || !raw) && s.msg && <div className={s.msg.error ? 'qw-error-text' : 'qw-small'}>{s.msg.text}</div>}
      {creating && s.name && <NewTemplateDialog from={s.name} fromTitle={usedTitle} onCreate={createNew} onClose={() => setCreating(false)} />}
    </div>
  );
}
