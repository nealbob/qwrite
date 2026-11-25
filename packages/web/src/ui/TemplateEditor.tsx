/**
 * The Template tab of the left pane: a form over a project template's `qwrite-template.yml`. The form
 * edits the spec as written ("raw", see templateRaw.ts); every change is checked with core's
 * `normalizeTemplateSpec` and shown on the page at once (setTemplateDraft), and Save writes the changed
 * keys back (comments kept) and regenerates the template's Word, Typst and HTML files.
 *
 * The state lives in a module store, so switching tabs keeps unsaved changes.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { defaultTemplateSpec, normalizeTemplateSpec, TEMPLATE_PLACEHOLDERS } from '@qwrite/core';
import type { FontsResponse, TemplateSpec, TemplateSpecFile } from '@qwrite/core/types';
import { api } from '../api';
import type { DocController } from '../editor/controller';
import { Store, useStore } from '../state/store';
import { useController } from './context';
import { dragPaneWidth, endPaneResize, panes, setPanes } from './panes';
import { applyTemplateToDocument, openTemplateDialog, refreshTemplates, setTemplateDraft, stopTemplateForDocument, useTemplateStatus } from './TemplateDialog';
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
        ▾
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

export function TemplateTab() {
  const c = useController();
  const s = useStore(editor, (x) => x);
  const st = useTemplateStatus();
  const fonts = useFonts();
  // The form needs room: widen a narrow left pane when the tab opens (the user can drag it back).
  useEffect(() => {
    if (panes.get().leftWidth < 340) {
      dragPaneWidth('left', 360);
      endPaneResize();
    }
  }, []);

  // Templates that can be edited: the ones in the document's project (_extensions/).
  const editable = useMemo(() => {
    const out: Array<{ name: string; title: string; used: boolean }> = [];
    for (const u of st?.used ?? []) out.push({ name: u.name, title: u.spec.title, used: true });
    for (const t of st?.available ?? []) if (t.source === 'project' && !out.some((o) => o.name === t.name)) out.push({ name: t.name, title: t.title, used: false });
    return out;
  }, [st]);

  useEffect(() => {
    if (!st) void refreshTemplates();
  }, [st]);
  // Start with the template the document uses, and follow it when the document switches templates
  // (unless there are unsaved changes to the one being edited).
  const usedKey = (st?.used ?? []).map((u) => u.name).join(',');
  useEffect(() => {
    const x = editor.get();
    if (!x.name) {
      if (editable.length) editTemplate(editable[0].name);
      return;
    }
    const used = usedKey ? usedKey.split(',') : [];
    if (used.length && !used.includes(x.name) && !x.draft) editTemplate(used[0]);
  }, [usedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!s.name && editable.length) editTemplate(editable[0].name);
  }, [s.name, editable]);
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

  const docSwitch = async (fn: () => Promise<string>) => {
    if (s.draft && !window.confirm('Discard the unsaved changes to this template?')) return;
    setTemplateDraft(null);
    editor.set({ draft: null, busy: true, msg: { text: 'Switching the document…' } });
    try {
      editor.set({ busy: false, msg: { text: await fn() } });
    } catch (e) {
      editor.set({ busy: false, msg: { text: (e as Error).message, error: true } });
    }
  };
  const switchTo = (name: string) => docSwitch(() => applyTemplateToDocument(c, name));
  const stopUsing = (name: string) => docSwitch(() => stopTemplateForDocument(c, name));

  const set = (r: Raw) => editor.set({ draft: r, msg: null });
  const discard = () => {
    editor.set({ draft: null, msg: null });
    setTemplateDraft(null);
  };
  const save = async () => {
    if (!s.name || !s.draft) return;
    editor.set({ busy: true, msg: null });
    try {
      const r = await api.templateSave(s.name, s.draft);
      const w = r.generated.warnings.length ? ` Warnings: ${r.generated.warnings.join('; ')}` : '';
      editor.set({ file: r.file, draft: null, busy: false, msg: { text: `Saved.${r.generated.written.length ? ` Regenerated ${r.generated.written.join(', ')}.` : ''}${w}` } });
      await refreshTemplates();
      setTemplateDraft(null);
    } catch (e) {
      editor.set({ busy: false, msg: { text: (e as Error).message, error: true } });
    }
  };

  if (!st) return <p className="qw-muted">Loading…</p>;
  if (!editable.length)
    return (
      <div className="qw-te-empty">
        <p className="qw-small">This document does not use a QWrite template yet, and there are none in its project to edit.</p>
        <p className="qw-small qw-muted">Choose one (the bundled templates are copied next to the document), or make a new one from a bundled template, then edit it here.</p>
        <button className="qw-btn qw-btn-primary" onClick={() => openTemplateDialog(c)}>
          Choose or make a template…
        </button>
      </div>
    );

  const usedHere = editable.find((e) => e.name === s.name)?.used;
  return (
    <div className="qw-te">
      <div className="qw-te-head">
        <select
          className="qw-input"
          value={s.name ?? ''}
          aria-label="Template to edit"
          onChange={(e) => {
            if (s.draft && !window.confirm('Discard the unsaved changes to this template?')) return;
            setTemplateDraft(null);
            editor.set({ draft: null });
            void load(e.target.value);
          }}
        >
          {editable.map((t) => (
            <option key={t.name} value={t.name}>
              {t.title} ({t.name}){t.used ? ' · this document' : ''}
            </option>
          ))}
        </select>
        <div className="qw-row" style={{ marginTop: 6, gap: 6, flexWrap: 'wrap' }}>
          <button className="qw-btn qw-btn-sm" onClick={() => openTemplateDialog(c)}>
            Templates…
          </button>
          {s.name && (
            <button className="qw-btn qw-btn-sm" onClick={() => void api.templateReveal(s.name!).catch((e) => editor.set({ msg: { text: String(e), error: true } }))}>
              Show YAML file
            </button>
          )}
        </div>
        {s.name && !usedHere && (
          <div className="qw-te-notice">
            <span className="qw-small">This document does not use this template, so the page does not show it.</span>
            <button className="qw-btn qw-btn-sm qw-btn-primary" disabled={s.busy} onClick={() => void switchTo(s.name!)}>
              Use it for this document
            </button>
          </div>
        )}
        {s.name && usedHere && (
          <div className="qw-row" style={{ marginTop: 6 }}>
            <span className="qw-small qw-muted" style={{ flex: 1 }}>
              This document uses this template.
            </span>
            <button className="qw-btn qw-btn-sm" disabled={s.busy} onClick={() => void stopUsing(s.name!)} title="Go back to Quarto's plain docx / typst / html formats">
              Stop using
            </button>
          </div>
        )}
      </div>

      {s.loading && <p className="qw-muted">Loading…</p>}
      {!s.loading && s.file && !raw && (
        <p className="qw-error-text">
          {s.file.errors[0] ?? 'The template file is not valid YAML.'} Fix it in a text editor (Show YAML file), then come back.
        </p>
      )}
      {!s.loading && raw && parsed && <TemplateForm raw={raw} spec={parsed.spec} errors={parsed.errors} set={set} fonts={fonts} />}

      {raw && parsed && (
        <div className="qw-te-bar">
          {parsed.errors.length > 0 && <div className="qw-error-text">{parsed.errors.length === 1 ? 'Fix the error above to save.' : `Fix the ${parsed.errors.length} errors above to save.`}</div>}
          {parsed.warnings.length > 0 && !s.draft && <div className="qw-small qw-muted">{parsed.warnings.join('; ')}</div>}
          <div className="qw-row" style={{ marginTop: 4 }}>
            <button className="qw-btn qw-btn-primary" disabled={!s.draft || s.busy || parsed.errors.length > 0} onClick={() => void save()}>
              {s.busy && s.draft ? 'Saving…' : 'Save template'}
            </button>
            <button className="qw-btn" disabled={!s.draft || s.busy} onClick={discard}>
              Discard
            </button>
            <span className="qw-small qw-muted">{s.draft ? 'Unsaved changes' : ''}</span>
          </div>
          {s.msg && <div className={s.msg.error ? 'qw-error-text' : 'qw-small'} style={{ whiteSpace: 'pre-wrap' }}>{s.msg.text}</div>}
        </div>
      )}
      {!raw && s.msg && <div className="qw-error-text">{s.msg.text}</div>}
    </div>
  );
}
