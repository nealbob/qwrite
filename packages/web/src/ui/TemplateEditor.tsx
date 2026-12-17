/**
 * The Styles tab of the left pane: the open document's own styles (`_extensions/qwrite/qwrite-template.yml`; an
 * older document's project template). The form edits the spec as written ("raw", see templateRaw.ts). A change
 * is checked with core's `normalizeTemplateSpec`, shown on the page at once (setTemplateDraft) and saved a
 * moment later, which also regenerates the Word, Typst and HTML files. Undo and "Reset to template" at the top.
 *
 * A setting in the document's YAML (`mainfont:`, `margin:`) wins over the styles: its row says so, and can move
 * it here. Settings on the cover block (`::: {.cover color="…"}`) are moved here by the first change.
 */
import { ChevronDown, RotateCcw, Undo2 } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { COVER_ATTRS, COVER_IMAGES, coverSpecKey, coverWithAttrs, deepMerge, defaultCover, defaultTemplateSpec, normalizeTemplateSpec, SECTION_ALIGNS, settingsFromMeta, splitExtensionFormat, TEMPLATE_PLACEHOLDERS, unifyTitleSizes } from '@qwrite/core';
import type { FontsResponse, TemplateSpec, TemplateSpecFile } from '@qwrite/core/types';
import { isLocalPicture } from '../editor/pictures';
import { filePath } from '../editor/schema';
import { coverPicture, coverUi, findCover, setCoverAttr, setCoverPicture } from '../editor/cover';
import { openApplyTemplate } from '../files/ApplyTemplate';
import { moveToOwnFolder, openFileDialog } from '../files/store';
import { COPY } from '../copy';
import { api } from '../api';
import type { DocController } from '../editor/controller';
import { Store, useStore } from '../state/store';
import { useAppState, useController } from './context';
import { dragPaneWidth, endPaneResize, panes, setPanes } from './panes';
import { refreshTemplates, setTemplateDraft, templateStatusNow, useTemplateStatus } from './templateStatus';
import { Modal } from './Dialogs';
import { CurrentSlideSettings, addPicture } from './SlidesTab';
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
  /** The styles being edited: the folder they are in (every document's own are called `qwrite`) and its name. */
  dir: string | null;
  name: string | null;
  file: TemplateSpecFile | null;
  /** Changes not saved yet: the whole raw spec as edited (null: none). */
  draft: Raw | null;
  /** Earlier versions of the spec, for Undo. */
  undo: Raw[];
  loading: boolean;
  msg: { text: string; error?: boolean } | null;
}

const EMPTY: EditorState = { dir: null, name: null, file: null, draft: null, undo: [], loading: false, msg: null };
const editor = new Store<EditorState>(EMPTY);
/** Folders whose shared styles the user chose to change for every document that uses them. */
const sharedOk = new Set<string>();

const SAVE_AFTER = 600;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastEdit = 0;
let saving: Promise<void> = Promise.resolve();

const rawOf = (f: TemplateSpecFile | null): Raw | null => (f?.raw ? unifyTitleSizes(f.raw) : null);

async function load(dir: string, name: string) {
  editor.set({ ...EMPTY, dir, name, loading: true });
  try {
    const file = await api.templateSpec(name);
    if (editor.get().dir === dir) editor.set({ file, loading: false });
  } catch (e) {
    if (editor.get().dir === dir) editor.set({ loading: false, msg: { text: (e as Error).message, error: true } });
  }
}

/** Read the file again in the background (edited in another program?); kept only while nothing is unsaved. */
async function refresh() {
  const { dir, name, draft, loading } = editor.get();
  if (!dir || !name || draft || loading) return;
  try {
    const file = await api.templateSpec(name);
    const now = editor.get();
    if (now.dir === dir && file.dir === dir && !now.draft && file.text !== now.file?.text) editor.set({ file });
  } catch {
    /* keep what is shown */
  }
}

/** A template was applied: show its styles. Undo gives the old ones back. */
export async function stylesReplaced(): Promise<void> {
  const s = editor.get();
  const old = rawOf(s.file);
  await refreshTemplates();
  await refresh();
  if (old && editor.get().file !== s.file) editor.set({ undo: [...s.undo.slice(-49), old], msg: null });
}

/** Save the changes now (they are saved a moment after the last one). Nothing is written while there are errors. */
export function flushStyles(): Promise<void> {
  clearTimeout(timer);
  saving = saving.then(async () => {
    const { dir, name, draft } = editor.get();
    if (!dir || !name || !draft) return;
    if (normalizeTemplateSpec({ ...draft, name }, name).errors.length) return;
    try {
      const r = await api.templateSave(name, draft, dir);
      // The page shows the draft until it has the saved spec.
      await refreshTemplates();
      const now = editor.get();
      if (now.dir !== dir) return;
      editor.set({ file: r.file, draft: now.draft === draft ? null : now.draft, msg: r.generated.warnings.length ? { text: r.generated.warnings.join('; ') } : null });
    } catch (e) {
      if (editor.get().dir === dir) editor.set({ msg: { text: `Not saved: ${(e as Error).message}`, error: true } });
    }
  });
  return saving;
}

function change(next: Raw, undo: 'keep' | 'push' = 'push') {
  const s = editor.get();
  const cur = s.draft ?? rawOf(s.file);
  // Typing "12.5" is one step back, not four.
  const push = undo === 'push' && cur && (Date.now() - lastEdit > 1000 || !s.undo.length);
  lastEdit = undo === 'push' ? Date.now() : 0;
  editor.set({ draft: next, msg: null, undo: push ? [...s.undo.slice(-49), cur] : s.undo });
  clearTimeout(timer);
  timer = setTimeout(() => void flushStyles(), SAVE_AFTER);
}

function undoStyles() {
  const { undo } = editor.get();
  if (!undo.length) return;
  editor.set({ undo: undo.slice(0, -1) });
  change(undo[undo.length - 1], 'keep');
}

async function resetToTemplate() {
  await flushStyles();
  const s = editor.get();
  const cur = s.draft ?? rawOf(s.file);
  if (!s.name || !cur) return;
  try {
    const file = await api.templateReset(s.name);
    await refreshTemplates();
    lastEdit = 0;
    editor.set({ file, draft: null, undo: [...s.undo.slice(-49), cur], msg: null });
  } catch (e) {
    editor.set({ msg: { text: (e as Error).message, error: true } });
  }
}

/**
 * Set one part of the header or footer from the page (a click on it in the page margin), as the Styles tab's
 * Header / Footer fields do: saved to the document's styles, which every page (and the exports) take.
 * Returns an error to show, or null.
 */
export async function editHeaderFooter(which: 'header' | 'footer', slot: Slot, text: string): Promise<string | null> {
  if (!templateStatusNow()) await refreshTemplates();
  const used = templateStatusNow()?.used[0];
  if (!used) return 'This document has no styles of its own to keep a header or footer in.';
  if (used.sharedWith.length && !sharedOk.has(used.dir)) {
    const n = used.sharedWith.length;
    if (!window.confirm(`These styles are shared with ${n} other document${n > 1 ? 's' : ''}; the ${which} will change there too. Go ahead?`)) return null;
    sharedOk.add(used.dir);
  }
  if (editor.get().dir !== used.dir || !editor.get().file) await load(used.dir, used.name);
  const s = editor.get();
  const raw = s.draft ?? rawOf(s.file);
  if (!raw || !s.name) return s.msg?.text ?? 'The styles could not be read.';
  const spec = normalizeTemplateSpec({ ...raw, name: s.name }, s.name).spec;
  if (spec[which][slot] === text) return null;
  const next = setHeaderFooter(raw, which, slot, text, spec);
  change(next);
  // Shown on the page at once (the Styles tab does this itself when it is open).
  setTemplateDraft({ name: s.name, spec: normalizeTemplateSpec({ ...next, name: s.name }, s.name).spec });
  await flushStyles();
  const after = editor.get();
  if (after.msg?.error) return after.msg.text;
  if (!after.draft) setTemplateDraft(null);
  return null;
}

/** Show the Styles tab (widening the left pane if it is narrow). */
export function openTemplateEditor(c: DocController): void {
  c.store.set({ leftTab: 'template' });
  setPanes({ left: true });
  if (panes.get().leftWidth < 360) {
    dragPaneWidth('left', 360);
    endPaneResize();
  }
}

// --- settings in the document's YAML, which win over the styles -----------------------------------------

const YAML_KEYS: Record<string, string> = {
  papersize: 'page.paper',
  margin: 'page.margins',
  mainfont: 'fonts.body',
  monofont: 'fonts.mono',
  fontsize: 'sizes.body',
  linestretch: 'spacing.line',
  'number-sections': 'headings.numbered',
};

interface FromYaml {
  /** Spec path ("fonts.body") → the value the YAML gives it. */
  values: Record<string, unknown>;
  move: (path: string) => void;
}
const YamlContext = createContext<FromYaml>({ values: {}, move: () => {} });

/** A front matter's `format:` without option `key` in the formats of `template`. */
export function formatWithoutOption(format: unknown, template: string, key: string): unknown {
  if (!format || typeof format !== 'object' || Array.isArray(format)) return format;
  return Object.fromEntries(
    Object.entries(format as Raw).map(([k, v]) => {
      if (splitExtensionFormat(k)?.template !== template || !v || typeof v !== 'object' || !(key in v)) return [k, v];
      const { [key]: _drop, ...rest } = v as Raw;
      return [k, Object.keys(rest).length ? rest : 'default'];
    }),
  );
}

/** The cover block's own settings put into the spec. Ones with a bad value are left out. */
export function withCoverAttrs(raw: Raw, attrs: Array<[string, string]>): Raw {
  let out = raw;
  const base = defaultCover(DEFAULTS);
  for (const [k, v] of attrs) {
    if (!v || coverWithAttrs(base, { [k]: v }).errors.length) continue;
    const key = coverSpecKey(k);
    const val = /-size$/.test(k) ? Number(v.replace(/pt$/, '')) : v;
    if (getAt(out, ['cover']) === true) out = { ...out, cover: {} };
    out = setAt(out, key === 'title' || key === 'subtitle' ? ['sizes', key] : ['cover', key], val);
  }
  return out;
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

const yamlText = (v: unknown): string => (v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${k} ${String(x)}`).join(', ') : v === true ? 'yes' : v === false ? 'no' : String(v));

/** `path`: the spec key the row edits, when the document's YAML can set it too. */
function Row({ label, children, hint, path }: { label: string; children: React.ReactNode; hint?: string; path?: string }) {
  const yaml = useContext(YamlContext);
  if (path && path in yaml.values)
    children = (
      <div className="qw-te-yaml qw-small">
        <strong>{yamlText(yaml.values[path])}</strong> <span className="qw-muted">from the document&apos;s YAML</span>{' '}
        <button className="qw-link-btn" onClick={() => yaml.move(path)}>
          Move to styles
        </button>
      </div>
    );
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

/** Signature of the open document's cover block (presence, attrs, picture): only changes when the cover itself changes. */
function coverSignature(ed: DocController['editor']): string {
  if (!ed) return '';
  const cover = findCover(ed);
  if (!cover) return '';
  const pic = coverPicture(ed);
  return `${JSON.stringify(cover.pattr)}|${pic?.src ?? ''}`;
}

/** Re-render only when the document's cover block actually changes (not on every keystroke or cursor move). */
function useCoverWatch(ed: DocController['editor']): void {
  const [, setSig] = useState(() => coverSignature(ed));
  useEffect(() => {
    setSig(coverSignature(ed));
    if (!ed) return;
    const f = () => setSig(coverSignature(ed));
    ed.on('update', f);
    return () => {
      ed.off('update', f);
    };
  }, [ed]);
}

/** The open document's cover picture, and any settings it overrides (attributes on its cover block). */
function CoverDocPart() {
  const c = useController();
  useCoverWatch(c.editor);
  const ed = c.editor;
  const cover = findCover(ed);
  if (!ed || !cover)
    return (
      <p className="qw-small qw-muted">
        This document has no cover page, so these settings have no effect. File &gt; Apply template can add one.
      </p>
    );
  const pic = coverPicture(ed);
  const pick = (p: string) =>
    (isLocalPicture(p) ? api.pictureAdd({ path: p }) : Promise.resolve({ src: p })).then(
      (r) => setCoverPicture(ed, r.src),
      (e) => c.toast((e as Error).message),
    );
  return (
    <>
      <Row label="Picture file" hint="A picture beside the document, such as assets/cover.png">
        {pic ? (
          <div className="qw-row" style={{ marginTop: 0, gap: 6 }}>
            <CoverAttrField value={filePath(pic.src)} placeholder="assets/cover.png" onCommit={(v) => v && void pick(v)} />
            <button className="qw-btn qw-btn-sm" onClick={() => openFileDialog('image', { onFile: (p) => void pick(p) })}>
              Choose…
            </button>
          </div>
        ) : (
          <span className="qw-small qw-muted">No picture on the cover (insert one inside the cover block).</span>
        )}
      </Row>
    </>
  );
}

/** The Cover page section: the one place for cover settings. The cover's button, picture and right-click open it here. */
function CoverSection({ raw, spec, errors, set }: { raw: Raw; spec: TemplateSpec; errors: string[]; set: (r: Raw) => void }) {
  const reveal = useStore(coverUi, (s) => s.reveal);
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!reveal || !ref.current) return;
    ref.current.open = true;
    ref.current.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [reveal]);
  const cover = spec.cover ?? defaultCover(spec);
  const at = (...p: string[]) => getAt(raw, p);
  const put = (p: string[]) => (v: unknown) => set(setAt(raw, p, v));
  const err = (...p: string[]) => <Errors list={errorsAt(errors, p)} />;
  return (
    <details className="qw-te-section" ref={ref}>
      <summary>{COPY.stylesPane.sections.coverPage}</summary>
      <div className="qw-te-body">
        <CoverDocPart />
            <Row label="Picture" hint="full-bleed: the whole page, behind the text; page-width: edge to edge; full-width: margin to margin">
              <Select value={at('cover', 'image')} options={COVER_IMAGES} dflt="full-width" onChange={put(['cover', 'image'])} />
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
              <ValueInput value={at('cover', 'top')} placeholder={ptToCm(cover.topPt)} onChange={put(['cover', 'top'])} width={90} />
            </Row>
            <Row label="Note size">
              <ValueInput value={at('cover', 'note')} placeholder={`${cover.sizes.note}`} onChange={put(['cover', 'note'])} width={70} />
              <span className="qw-small qw-muted"> pt</span>
            </Row>
        {err('cover')}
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

/** A deck's slide settings (`slides:` in qwrite-template.yml): shape, numbers, footer, logo, builds, colours, title slide. */
function SlidesSection({ raw, spec, errors, set }: { raw: Raw; spec: TemplateSpec; errors: string[]; set: (r: Raw) => void }) {
  const c = useController();
  const at = (...p: string[]) => getAt(raw, p);
  const put = (p: string[]) => (v: unknown) => set(setAt(raw, p, v));
  const err = (...p: string[]) => <Errors list={errorsAt(errors, p)} />;
  const sl = spec.slides;
  if (!sl) return null;
  const text = (p: string[], placeholder: string) => (
    <input className="qw-input" value={fieldText(at(...p))} placeholder={placeholder} onChange={(e) => put(p)(e.target.value || undefined)} />
  );
  // A picture: its path, Choose… (copied beside the document), None.
  const picture = (p: string[]) => (
    <div className="qw-row" style={{ marginTop: 0, gap: 6 }}>
      {text(p, 'None')}
      <button
        className="qw-btn qw-btn-sm"
        onClick={() => openFileDialog('image', { onFile: (f) => void addPicture(f).then((src) => put(p)(filePath(src)), (e) => c.toast((e as Error).message)) })}
      >
        Choose…
      </button>
      {!!fieldText(at(...p)) && (
        <button className="qw-link-btn qw-small" onClick={() => put(p)(undefined)}>
          None
        </button>
      )}
    </div>
  );
  return (
    <>
      <Section title="Current slide" open>
        <CurrentSlideSettings
          deckColor={sl.color ?? '#222222'}
          title={{
            background: <ColorInput value={at('slides', 'title-slide', 'background')} dflt={sl.background ?? '#ffffff'} onChange={put(['slides', 'title-slide', 'background'])} />,
            image: picture(['slides', 'title-slide', 'image']),
            color: <ColorInput value={at('slides', 'title-slide', 'color')} dflt={sl.color ?? '#222222'} onChange={put(['slides', 'title-slide', 'color'])} />,
          }}
        />
      </Section>
      <Section title="Slides" open>
        <Row label="Shape" path="slides.aspect">
          <Select value={at('slides', 'aspect')} options={['16:9', '4:3', '16:10'] as const} dflt="16:9" onChange={put(['slides', 'aspect'])} />
        </Row>
        <Row label="Section headings" path="slides.section-align" hint="Vertical position of # section divider slides">
          <Select value={at('slides', 'section-align')} options={SECTION_ALIGNS} dflt="middle" onChange={put(['slides', 'section-align'])} />
        </Row>
        <Row label="Padding" path="page.margins" hint="Space between the slide's edges and its text: a length (30pt)">
          <ValueInput value={at('page', 'margins')} placeholder={fmtPt(spec.page.margins.top)} onChange={put(['page', 'margins'])} width={90} />
        </Row>
        {err('page', 'margins')}
        <Row label="Numbers" path="slides.slide-number">
          <label className="qw-te-check qw-small">
            <input type="checkbox" checked={sl.slideNumber} onChange={(e) => put(['slides', 'slide-number'])(e.target.checked)} /> Slide numbers
          </label>
        </Row>
        <Row label="Footer" path="slides.footer" hint="On every slide; {{< meta title >}} puts the title in">
          {text(['slides', 'footer'], 'None')}
        </Row>
        <Row label="Logo" path="slides.logo" hint="A picture beside the document, bottom right of every slide">
          {picture(['slides', 'logo'])}
        </Row>
        <Row label="Transition" path="slides.transition" hint="Between slides. HTML slides only: PowerPoint and PDF show the slides plain.">
          <Select value={at('slides', 'transition')} options={['none', 'fade', 'slide', 'convex', 'concave', 'zoom'] as const} dflt="none" onChange={put(['slides', 'transition'])} />
        </Row>
        <Row label="Lists" path="slides.incremental">
          <label className="qw-te-check qw-small">
            <input type="checkbox" checked={sl.incremental} onChange={(e) => put(['slides', 'incremental'])(e.target.checked)} /> One item at a time (HTML only)
          </label>
        </Row>
        <Row label="Background colour">
          <ColorInput value={at('slides', 'background')} dflt="#ffffff" onChange={put(['slides', 'background'])} />
        </Row>
        <Row label="Text colour">
          <ColorInput value={at('slides', 'color')} dflt="#222222" onChange={put(['slides', 'color'])} />
        </Row>
        <Row label="Link colour">
          <ColorInput value={at('colors', 'link')} dflt={DEFAULTS.colors.link} onChange={put(['colors', 'link'])} />
        </Row>
        {err('slides')}
        {err('colors', 'link')}
      </Section>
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
    ['abstract', 'abstract', 'Abstract'],
    ['caption', 'caption', 'Captions'],
    ['table', 'table', 'Tables'],
    ['table-note', 'tableNote', 'Table notes'],
    ['footnote', 'footnote', 'Footnotes'],
    ['header-footer', 'headerFooter', 'Header & footer'],
  ];
  const line = spec.spacing.line != null ? String(spec.spacing.line) : fmtPt(spec.spacing.lineExactPt ?? 0);
  // A deck (kind: slides): slide settings in place of the page; what does not apply to slides is left out.
  const deck = spec.kind === 'slides';

  return (
    <div className="qw-te-form">
      {deck && <SlidesSection raw={raw} spec={spec} errors={errors} set={set} />}
      {!deck && (
      <Section title={COPY.stylesPane.sections.page} open>
        <Row label="Paper" path="page.paper">
          <Select value={at('page', 'paper')} options={PAPERS} dflt={DEFAULTS.page.paper} onChange={put(['page', 'paper'])} />
        </Row>
        {err('page', 'paper')}
        <Row label="Orientation">
          <Select value={at('page', 'orientation')} options={['portrait', 'landscape'] as const} dflt="portrait" onChange={put(['page', 'orientation'])} />
        </Row>
        <Row label="Margins" path="page.margins" hint="A length with a unit: 2.54cm, 25mm, 1in, 72pt">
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
            <input type="checkbox" checked={perSide} onChange={(e) => set(setMarginsPerSide(raw, e.target.checked, spec))} /> {COPY.stylesPane.differentEachSide}
          </label>
        </Row>
        {err('page', 'margins')}
      </Section>
      )}

      <Section title={COPY.stylesPane.sections.fonts} open>
        <Row label="Body" path="fonts.body">
          <FontInput value={at('fonts', 'body')} placeholder={DEFAULTS.fonts.body} onChange={put(['fonts', 'body'])} fonts={fonts} />
        </Row>
        <Row label="Headings">
          <FontInput value={at('fonts', 'heading')} placeholder={spec.fonts.body} onChange={put(['fonts', 'heading'])} fonts={fonts} />
        </Row>
        <Row label="Code" path="fonts.mono">
          <FontInput value={at('fonts', 'mono')} placeholder={DEFAULTS.fonts.mono} onChange={put(['fonts', 'mono'])} fonts={fonts} />
        </Row>
        {err('fonts')}
        {fonts && fonts.source === 'none' && <p className="qw-small qw-muted">No font list: QWrite could not ask Quarto's Typst or the system. Type font names.</p>}
        <Row label="Body size" path="sizes.body" hint="Points">
          <ValueInput value={at('sizes', 'body')} placeholder={`${spec.sizes.body}`} onChange={put(['sizes', 'body'])} width={70} />
          <span className="qw-small qw-muted"> pt</span>
        </Row>
        {err('sizes', 'body')}
        <Row label="Title size" hint="Wherever the title appears: on a cover page or above the text">
          <ValueInput value={at('sizes', 'title')} placeholder={`${spec.sizes.title}`} onChange={put(['sizes', 'title'])} width={70} />
          <span className="qw-small qw-muted"> pt</span>
        </Row>
        {err('sizes', 'title')}
        <Row label="Subtitle size">
          <ValueInput value={at('sizes', 'subtitle')} placeholder={`${spec.sizes.subtitle}`} onChange={put(['sizes', 'subtitle'])} width={70} />
          <span className="qw-small qw-muted"> pt</span>
        </Row>
        {err('sizes', 'subtitle')}
        <details className="qw-te-more">
          <summary className="qw-small">{COPY.stylesPane.sections.otherSizes}</summary>
          {sizeKeys.map(([key, prop, label]) => (
            <Row key={key} label={label}>
              <ValueInput value={at('sizes', key)} placeholder={`${spec.sizes[prop]}`} onChange={put(['sizes', key])} width={70} />
              <span className="qw-small qw-muted"> pt</span>
            </Row>
          ))}
          {sizeKeys.map(([key]) => err('sizes', key))}
        </details>
      </Section>

      <Section title={COPY.stylesPane.sections.paragraphs}>
        <Row label="Line spacing" path="spacing.line" hint="A multiple (1 single, 1.5, 2 double) or an exact length such as 14pt">
          <ValueInput value={at('spacing', 'line')} placeholder={line} onChange={put(['spacing', 'line'])} width={80} />
        </Row>
        {err('spacing', 'line')}
        <Row label="Space before">
          <ValueInput value={at('spacing', 'before')} placeholder={fmtPt(spec.spacing.beforePt)} onChange={put(['spacing', 'before'])} width={80} />
        </Row>
        <Row label="Space after">
          <ValueInput value={at('spacing', 'after')} placeholder={fmtPt(spec.spacing.afterPt)} onChange={put(['spacing', 'after'])} width={80} />
        </Row>
        {!deck && (
          <Row label="First-line indent" hint="0 for none; never after a heading">
            <ValueInput value={at('spacing', 'indent')} placeholder={fmtPt(spec.spacing.indentPt)} onChange={put(['spacing', 'indent'])} width={80} />
          </Row>
        )}
        {err('spacing', 'before')}
        {err('spacing', 'after')}
        {err('spacing', 'indent')}
        {!deck && (
          <Row label="Justify">
            <label className="qw-te-check qw-small">
              <input type="checkbox" checked={spec.justify} onChange={(e) => put(['justify'])(e.target.checked)} /> {COPY.stylesPane.justifiedText}
            </label>
          </Row>
        )}
        <Row label="Table lines" hint="Line spacing in table cells: a multiple">
          <ValueInput value={at('spacing', 'table-line')} placeholder={`${spec.spacing.tableLine}`} onChange={put(['spacing', 'table-line'])} width={80} />
        </Row>
        <Row label="Cell padding" hint="Space above and below table cell text">
          <ValueInput value={at('spacing', 'table-padding')} placeholder={fmtPt(spec.spacing.tablePaddingPt)} onChange={put(['spacing', 'table-padding'])} width={80} />
        </Row>
        <Row label="Table borders" hint="Border style for all tables (overridable per table)">
          <Select value={at('tables', 'borders')} options={['booktabs', 'grid', 'horizontal', 'borderless'] as const} dflt={DEFAULTS.tables?.borders ?? 'booktabs'} onChange={put(['tables', 'borders'])} />
        </Row>
        {err('spacing', 'table-line')}
        {err('spacing', 'table-padding')}
        {err('tables', 'borders')}
      </Section>

      <Section title={COPY.stylesPane.sections.headings}>
        {!deck && (
          <Row label="Numbers" path="headings.numbered">
            <label className="qw-te-check qw-small">
              <input type="checkbox" checked={spec.headings.numbered} onChange={(e) => put(['headings', 'numbered'])(e.target.checked)} /> 1, 1.1, 1.1.1
            </label>
          </Row>
        )}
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

      {!deck && (
      <Section title={COPY.stylesPane.sections.captionsAndLinks}>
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
      )}

      {!deck && (
        <>
          <CoverSection raw={raw} spec={spec} errors={errors} set={set} />
          <Section title={COPY.stylesPane.sections.header}>
            <HeaderFooterFields which="header" raw={raw} spec={spec} errors={errors} set={set} />
          </Section>
          <Section title={COPY.stylesPane.sections.footer}>
            <HeaderFooterFields which="footer" raw={raw} spec={spec} errors={errors} set={set} />
          </Section>
        </>
      )}
    </div>
  );
}

// --- the tab -------------------------------------------------------------------------------------

/** Other documents use these styles too: change them all, or give this document its own first? */
function SharedDialog({ others, onAll, onMove, onClose }: { others: string[]; onAll: () => void; onMove: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <Modal title="Other documents use these styles" onClose={onClose}>
      <p>
        {others.slice(0, 5).join(', ')}
        {others.length > 5 ? ` and ${others.length - 5} more` : ''} {others.length === 1 ? 'uses' : 'use'} the same styles as this document.
      </p>
      <p className="qw-small qw-muted">Moving this document to its own folder takes its pictures, references and history with it, and gives it styles of its own.</p>
      {err && <div className="qw-error-text">{err}</div>}
      <div className="qw-row" style={{ justifyContent: 'flex-end' }}>
        <button className="qw-btn" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="qw-btn" onClick={onAll} disabled={busy}>
          Change them all
        </button>
        <button
          className="qw-btn qw-btn-primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            onMove().then(onClose, (e) => (setErr((e as Error).message), setBusy(false)));
          }}
        >
          {busy ? 'Moving…' : 'Move to its own folder'}
        </button>
      </div>
    </Modal>
  );
}

export function StylesTab() {
  const hasDoc = useAppState((x) => !!x.payload);
  if (!hasDoc) return null;
  return <StylesTabBody />;
}

function StylesTabBody() {
  const c = useController();
  const s = useStore(editor, (x) => x);
  const st = useTemplateStatus();
  const fonts = useFonts();
  const payload = useAppState((x) => x.payload);
  const [shared, setShared] = useState<Raw | null>(null);
  // Changed to redraw the form, whose fields keep what was typed in them.
  const [redraw, setRedraw] = useState(0);
  useCoverWatch(c.editor);
  useEffect(() => {
    c.flushHooks.add(flushStyles);
    return () => {
      c.flushHooks.delete(flushStyles);
    };
  }, [c]);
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
  const used = st?.used[0] ?? null;
  useEffect(() => {
    if (used && editor.get().dir !== used.dir) void load(used.dir, used.name);
  }, [used?.dir, used?.name]);
  // Styles replaced by something else than this form (an agent, another window).
  useEffect(() => void refresh(), [used]);
  // The spec may have been edited in another program: read it again on focus when nothing is unsaved.
  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  // The cover block's own settings are shown as the styles', and move there with the first change.
  const cover = findCover(c.editor);
  const attrs = (cover?.pattr[2] ?? []).filter(([k]) => (COVER_ATTRS as readonly string[]).includes(k)) as Array<[string, string]>;
  const saved = useMemo(() => rawOf(s.file), [s.file]);
  const raw = s.draft ?? saved;
  const shown = raw && attrs.length ? withCoverAttrs(raw, attrs) : raw;
  const parsed = shown ? normalizeTemplateSpec({ ...shown, name: s.name }, s.name ?? 'template') : null;
  useEffect(() => {
    setTemplateDraft(s.draft && s.name ? { name: s.name, spec: normalizeTemplateSpec({ ...s.draft, name: s.name }, s.name).spec } : null);
  }, [s.draft, s.name]);

  const apply = (next: Raw) => {
    if (attrs.length && c.editor) for (const [k] of attrs) setCoverAttr(c.editor, k, null);
    change(next);
  };
  const set = (next: Raw) => {
    if (used?.sharedWith.length && !sharedOk.has(used.dir)) setShared(next);
    else apply(next);
  };

  const meta = payload?.meta ?? {};
  const yaml = useMemo<FromYaml>(() => {
    const { patch } = settingsFromMeta(meta, used?.name ?? null);
    const values: Record<string, unknown> = {};
    for (const p of Object.values(YAML_KEYS)) {
      const v = getAt(patch, p.split('.'));
      if (v !== undefined) values[p] = v;
    }
    return {
      values,
      move: (p) => {
        const key = Object.keys(YAML_KEYS).find((k) => YAML_KEYS[k] === p)!;
        const now = editor.get().draft ?? rawOf(editor.get().file) ?? {};
        change(deepMerge(now, setAt({}, p.split('.'), values[p])));
        const format = formatWithoutOption(meta.format, used?.name ?? '', key);
        const changed = JSON.stringify(format) !== JSON.stringify(meta.format);
        void flushStyles()
          .then(() => c.saveFrontMatter(changed ? { format } : {}, key in meta ? [key] : []))
          .catch((e) => c.toast((e as Error).message));
      },
    };
  }, [meta, used?.name, c]);

  if (!st) return <p className="qw-muted">{COPY.stylesPane.loading}</p>;
  if (!used)
    return (
      <div className="qw-te">
        <p className="qw-small qw-muted">{COPY.stylesPane.noStylesYet}</p>
        <button className="qw-btn" onClick={() => openApplyTemplate()}>
          {COPY.stylesPane.changeTemplate}
        </button>
      </div>
    );
  const errors = parsed?.errors.length ?? 0;
  const modified = !!s.draft || !!used.basedOn?.modified;
  return (
    <YamlContext.Provider value={yaml}>
      <div className="qw-te">
        <div className="qw-te-head">
          <div className="qw-te-title">{COPY.stylesPane.templateLabel}</div>
          <div className="qw-te-name">
            {used.basedOn?.title ?? used.spec.title}
            {used.basedOn && modified && <span className="qw-muted">{COPY.stylesPane.modifiedBadge}</span>}
          </div>
          <div className="qw-te-tools">
            <button className="qw-btn qw-btn-sm" disabled={!s.undo.length} onClick={undoStyles} title={COPY.stylesPane.undoTitle}>
              <Undo2 size={13} aria-hidden /> {COPY.stylesPane.undo}
            </button>
            {used.basedOn && (
              <button className="qw-btn qw-btn-sm" disabled={!modified} onClick={() => void resetToTemplate()} title={COPY.stylesPane.resetToTemplateTitle(used.basedOn.title)}>
                <RotateCcw size={13} aria-hidden /> {COPY.stylesPane.resetToTemplate}
              </button>
            )}
            <button className="qw-btn qw-btn-sm" onClick={() => openApplyTemplate()}>
              {COPY.stylesPane.changeTemplate}
            </button>
          </div>
          {errors > 0 && <div className="qw-error-text">Not saved: fix the {errors === 1 ? 'error' : `${errors} errors`} below first.</div>}
          {s.msg && <div className={s.msg.error ? 'qw-error-text' : 'qw-small qw-muted'}>{s.msg.text}</div>}
        </div>
        {s.loading && <p className="qw-muted">Loading…</p>}
        {!s.loading && s.file && !raw && <p className="qw-error-text">{s.file.errors[0] ?? 'The styles file is not valid YAML.'} Fix qwrite-template.yml in a text editor, then come back.</p>}
        {!s.loading && shown && parsed && <TemplateForm key={redraw} raw={shown} spec={parsed.spec} errors={parsed.errors} set={set} fonts={fonts} />}
        {shared && (
          <SharedDialog
            others={used.sharedWith}
            onClose={() => (setShared(null), setRedraw(redraw + 1))}
            onAll={() => {
              sharedOk.add(used.dir);
              apply(shared);
              setShared(null);
            }}
            onMove={async () => {
              const next = shared;
              // Its cover settings are in `next`.
              for (const [k] of attrs) setCoverAttr(c.editor!, k, null);
              try {
                await moveToOwnFolder(c);
              } catch (e) {
                for (const [k, v] of attrs) setCoverAttr(c.editor!, k, v);
                throw e;
              }
              await api.templateSave('qwrite', next);
              await refreshTemplates();
              await refresh();
            }}
          />
        )}
      </div>
    </YamlContext.Provider>
  );
}
