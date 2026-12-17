import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { EditorContent } from '@tiptap/react';
import { Selection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import { useAppState, useController } from './context';
import { authorNamePatch, cleanTitle, editableAuthorName, metaFieldPatch, requestTitle, titlePatch, titleUi, type FmPatch } from '../page/title';
import { analyzeFrontMatter, yamlInner } from '../page/frontmatter';
import { useStore } from '../state/store';
import { derivePageStyle, deriveSlideStyle, isDeck, pageTarget } from '../page/style';
import { sheetGeometry, styleToVars } from '../page/css';
import { fitScale, getPagePrefs, setPagePrefs, stepZoom, usePagePrefs } from '../page/prefs';
import { fillRunning, pageAt, pageConfig, pageLayout, refreshRunning, type Running } from '../page/plugin';
import { RunningEditor } from './RunningEditor';
import { installLinkClicks } from './links';
import { api } from '../api';
import type { PandocBlock, ReferenceDocStyle } from '@qwrite/core/types';
import type { OutlineItem } from '../editor/derived';
import { stringify } from '../pandoc/text';
import { resolveMetaFields } from '../pandoc/shortcode';
import { rectOf } from '../editor/nodeviews/common';
import { fileUrl } from '../editor/schema';
import { useTemplateSpecs, useTemplateStatus } from './templateStatus';
import { isMac } from './modeKey';
import { setPanes } from './panes';
import { installSingleSlide } from '../page/singleSlide';
import { installSlideBackgrounds } from '../page/slideBackgrounds';
import { deckHasCover } from '../page/deck';
import { metaFieldChanged, registerMetaField } from '../find/metaFind';
import { exitTrailingColumns } from '../editor/columns';
import { exitTrailingTable } from '../table/commands';
import { tocEnabled } from '../page/frontmatter';
import { MenuView, type MenuItem } from './ContextMenu';
import { useReview } from '../review/ui';
import { metaFieldSegments } from '../review/metaChanges';
import { Settings2 } from 'lucide-react';
import '../page/page.css';

const mod = isMac ? '⌘' : 'Ctrl';

export function metaString(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(metaString).join(', ');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return metaString(o.name ?? o.text ?? o.literal ?? '');
  }
  return '';
}

export function metaAuthors(v: unknown): string[] {
  if (v == null) return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr.map((a) => metaString(a)).filter(Boolean);
}

/** Authors with their first affiliation (and place in the `author:` list), for the exported title block. */
function authorsDetailed(v: unknown): Array<{ name: string; affiliation: string; index: number }> {
  if (v == null) return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr
    .map((a, index) => {
      const o = a && typeof a === 'object' ? (a as Record<string, unknown>) : null;
      const aff = o ? o.affiliations ?? o.affiliation : undefined;
      return { name: metaString(a), affiliation: metaString(Array.isArray(aff) ? aff[0] : aff), index };
    })
    .filter((a) => a.name);
}

const REFS_TITLE = 'References';

/**
 * The heading generated above the reference list: its text (`reference-section-title`) and level; null when there
 * is none (a heading of the writer's stands there, the title is set to empty, or the document is a deck).
 * The exports print the same one (server: refsList.ts).
 */
export function useRefsHeading(): { title: string; level: number } | null {
  const level = useAppState((s) => s.derived.refsLevel);
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  if (level === null || isDeck(meta)) return null;
  const v = meta?.['reference-section-title'];
  const title = v == null ? REFS_TITLE : metaString(v);
  return title ? { title, level } : null;
}

/** The headings, with the one generated above the reference list in its place (as in an exported table of contents). */
export function useOutlineWithRefs(): OutlineItem[] {
  const outline = useAppState((s) => s.derived.outline);
  const refsPos = useAppState((s) => s.derived.refsPos);
  const cited = useAppState((s) => !!s.bibliographyHtml);
  const head = useRefsHeading();
  if (!head || !cited) return outline;
  const pos = refsPos ?? Number.MAX_SAFE_INTEGER;
  const at = outline.findIndex((h) => h.pos > pos);
  const item = { level: head.level, text: head.title, pos, number: '' };
  return at < 0 ? [...outline, item] : [...outline.slice(0, at), item, ...outline.slice(at)];
}

/** Show the reference list (it has no text position of its own to put the cursor in). */
export function showReferences(): void {
  document.querySelector('.qw-refs-head')?.scrollIntoView({ block: 'center' });
}

/** Handle exposed by EditableHeading so menu actions (e.g. TOC "Rename…") can focus and select it. */
interface EditableHeadingHandle {
  focusAndSelect(): void;
}

/**
 * A generated heading (`toc-title` or `reference-section-title`), edited in place like a metadata field:
 * single-click to edit, Enter or leaving saves to YAML front matter, Escape cancels.
 */
const EditableHeading = forwardRef<
  EditableHeadingHandle,
  { value: string; placeholder: string; label: string; onCommit: (v: string) => void }
>(function EditableHeading({ value, placeholder, label, onCommit }, fwdRef) {
  const ref = useRef<HTMLSpanElement>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el && el.textContent !== value) el.textContent = value;
  }, [value]);
  useImperativeHandle(fwdRef, () => ({
    focusAndSelect() {
      const el = ref.current;
      if (!el) return;
      el.focus();
      const r = document.createRange();
      r.selectNodeContents(el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    },
  }));
  return (
    <span
      ref={ref}
      className="qw-title-field qw-meta-head-field"
      contentEditable={'plaintext-only' as unknown as boolean}
      suppressContentEditableWarning
      spellCheck
      role="textbox"
      aria-label={label}
      title={label}
      data-placeholder={placeholder}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onFocus={() => {
        cancelled.current = false;
      }}
      onBlur={() => {
        const el = ref.current;
        if (!el) return;
        if (cancelled.current) {
          cancelled.current = false;
          el.textContent = value;
          return;
        }
        const t = cleanTitle(el.textContent ?? '');
        if (!t) el.textContent = placeholder;
        else if (el.textContent !== t) el.textContent = t;
        onCommit(t);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          ref.current?.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancelled.current = true;
          ref.current?.blur();
        }
      }}
      onPaste={(e) => {
        e.preventDefault();
        e.stopPropagation();
        document.execCommand('insertText', false, cleanTitle(e.clipboardData.getData('text/plain')));
      }}
    />
  );
});

/** The heading above the reference list; edited in place like a metadata field (`reference-section-title`). */
export function RefsHeading() {
  const c = useController();
  const head = useRefsHeading();
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  if (!head) return null;
  const done = (v: string) => {
    const t = v.trim();
    if (t === head.title) return;
    const save =
      !t || t === REFS_TITLE
        ? 'reference-section-title' in (meta ?? {})
          ? c.saveFrontMatter({}, ['reference-section-title'])
          : null
        : c.saveFrontMatter({ 'reference-section-title': t }, []);
    void save?.catch((e) => c.toast(e instanceof Error ? e.message : String(e)));
  };
  const Tag = `h${head.level}` as 'h1';
  return (
    <Tag className="qw-refs-head" contentEditable={false} data-key="reference-section-title">
      <EditableHeading
        value={head.title}
        placeholder={REFS_TITLE}
        label="Reference list heading (front matter reference-section-title:)"
        onCommit={done}
      />
    </Tag>
  );
}

/** Live reference list at the end of the page (not editable); a `::: {#refs}` div places it instead. */
export function ReferencesSection() {
  const html = useAppState((s) => s.bibliographyHtml);
  const placed = useAppState((s) => s.derived.refsPos !== null);
  const deck = useAppState((s) => isDeck(s.payload?.meta as Record<string, unknown> | undefined));
  if (!html || placed) return null;
  return (
    <section className="qw-references" contentEditable={false} aria-label="Reference list">
      {deck ? <h1>{REFS_TITLE}</h1> : <RefsHeading />}
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </section>
  );
}

/**
 * The footnotes' text, numbered. In continuous (HTML) mode they are listed at the end of the page; in
 * paged document mode this section stays hidden at the sheet's text width so `page/plugin.ts` can measure
 * each note's exact height and render it at the bottom of the page where it is referenced.
 */
export function FootnotesSection({ editor, paged }: { editor: Editor | null; paged?: boolean }) {
  const c = useController();
  const positions = useAppState((s) => s.derived.footnotes);
  if (!editor || !positions.length) return null;
  const doc = editor.state.doc;
  const notes = positions.map((pos) => {
    const n = pos < doc.content.size ? doc.nodeAt(pos) : null;
    return { pos, blocks: (n?.type.name === 'footnote' ? (n.attrs.blocks as PandocBlock[]) : []) ?? [] };
  });
  return (
    <section className={`qw-footnotes${paged ? ' is-paged-src' : ''}`} contentEditable={false} aria-label="Footnotes" aria-hidden={paged || undefined}>
      {!paged && <h2>Notes</h2>}
      {notes.map((n, i) => (
        <div
          key={n.pos}
          className="qw-fn-item"
          data-fn-idx={i}
          data-fn-pos={n.pos}
          title="Click to edit the footnote"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => c.openPopover({ kind: 'footnote', pos: n.pos, rect: rectOf(e.currentTarget) })}
        >
          <span className="qw-fn-num">{i + 1}</span>
          <span className="qw-fn-text">
            {n.blocks.length ? n.blocks.map((b, k) => <span key={k}>{b.t === 'Para' || b.t === 'Plain' ? stringify(b.c) : `[${b.t}]`} </span>) : <em className="qw-muted">Empty footnote</em>}
          </span>
        </div>
      ))}
    </section>
  );
}

/** Footnotes referenced on the last page, drawn just above its bottom margin. */
function LastPageFootnotes({ editor }: { editor: Editor | null }) {
  const c = useController();
  const positions = useAppState((s) => s.derived.footnotes);
  const ids = useStore(pageLayout, (l) => l.lastFootnotes);
  if (!editor || !ids?.length) return null;
  const doc = editor.state.doc;
  return (
    <div className="qw-pgb-fns qw-pgb-last-fns" contentEditable={false}>
      {ids.map((i) => {
        const pos = positions[i];
        if (pos === undefined) return null;
        const n = pos < doc.content.size ? doc.nodeAt(pos) : null;
        const blocks = (n?.type.name === 'footnote' ? (n.attrs.blocks as PandocBlock[]) : []) ?? [];
        return (
          <div
            key={pos}
            className="qw-fn-item"
            title="Click to edit the footnote"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => c.openPopover({ kind: 'footnote', pos, rect: rectOf(e.currentTarget) })}
          >
            <span className="qw-fn-num">{i + 1}</span>
            <span className="qw-fn-text">
              {blocks.length ? blocks.map((b, k) => <span key={k}>{b.t === 'Para' || b.t === 'Plain' ? stringify(b.c) : `[${b.t}]`} </span>) : <em className="qw-muted">Empty footnote</em>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Is the caret in the last line of `el` (so Down leaves it)? */
function caretOnLastLine(el: HTMLElement | null): boolean {
  const sel = window.getSelection();
  if (!el || !sel || !sel.rangeCount) return true;
  const r = sel.getRangeAt(0).getBoundingClientRect();
  const box = el.getBoundingClientRect();
  return !r.height || r.bottom >= box.bottom - r.height * 0.75;
}

type Controller = ReturnType<typeof useController>;

/** Leave a title-block field for the start of the body text, as Enter in the title does. */
function focusBody(c: Controller) {
  const ed = c.editor;
  if (!ed) return;
  // At once, not on the next frame (TipTap's focus()): keys typed in between would go back into the field.
  ed.view.dispatch(ed.state.tr.setSelection(Selection.atStart(ed.state.doc)));
  ed.view.focus();
  ed.commands.scrollIntoView();
}

const saveErr = (c: Controller) => (e: unknown) => c.toast(e instanceof Error ? e.message : String(e));

/**
 * A front-matter text field (title, subtitle, date, abstract, an author's name), edited in place as
 * plain text. Leaving the field commits (`patch` says what to save, null = nothing), Escape cancels.
 * One-line fields: Enter, Tab or Down at the end go on to the body text. Multi-line (`multiline`):
 * Enter is a new line; Ctrl+Enter or Tab commits and goes on. Not part of the ProseMirror document.
 */
function MetaTextField(props: {
  field: string;
  value: string | null;
  className: string;
  placeholder: string;
  label: string;
  multiline?: boolean;
  patch: (text: string) => FmPatch | null;
  /** Shows a × that removes the field. */
  onRemove?: () => void;
  wrapClass?: string;
  focusPending?: boolean;
  onFocusTaken?: () => void;
  onFocusChange?: (focused: boolean, related: HTMLElement | null) => void;
  /** After a commit or cancel (e.g. to stop showing an added, still empty field). */
  onDone?: () => void;
}) {
  const { field, value, multiline, patch, onRemove, focusPending, onFocusTaken, onFocusChange, onDone } = props;
  const c = useController();
  const payload = useAppState((s) => s.payload);
  const reviewView = useReview((s) => s.view);
  const reviewFilter = useReview((s) => s.filter);
  const changes = useReview((s) => s.changes);
  const ref = useRef<HTMLDivElement>(null);
  const cancelled = useRef(false);
  const [focused, setFocused] = useState(false);
  const clean = (t: string) => (multiline ? t.replace(/\r\n?/g, '\n') : cleanTitle(t));
  const changeSegs = useMemo(
    () => (reviewView === 'markup' ? metaFieldSegments(payload, field, changes, reviewFilter, c.review.book()) : null),
    [reviewView, payload, field, changes, reviewFilter, c.review],
  );
  // Keep the DOM text (or tracked-change redlines) in step with the front matter while not being edited.
  useEffect(() => {
    const el = ref.current;
    if (!el || focused || document.activeElement === el) return;
    if (changeSegs) {
      el.textContent = '';
      for (const seg of changeSegs) {
        if (seg.kind === 'text') {
          el.appendChild(document.createTextNode(seg.text));
        } else {
          const sp = document.createElement('span');
          sp.className = `${seg.kind === 'del' ? 'qw-del' : 'qw-ins'} ${seg.cls}`;
          sp.dataset.change = seg.changeId;
          sp.title = `${seg.kind === 'del' ? 'Deleted' : 'Inserted'} by ${seg.author}`;
          sp.textContent = seg.text;
          el.appendChild(sp);
        }
      }
      return;
    }
    if (el.textContent !== (value ?? '') || el.childElementCount > 0) el.textContent = value ?? '';
  }, [value, focused, changeSegs]);
  useEffect(() => {
    const el = ref.current;
    if (!focusPending || !el) return;
    onFocusTaken?.();
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusPending]);
  const commit = () => {
    const el = ref.current;
    if (!el) return;
    const p = patch(el.textContent ?? '');
    onDone?.();
    if (!p) {
      el.textContent = value ?? '';
      return;
    }
    if (typeof p.set[field] === 'string') el.textContent = p.set[field] as string;
    void c.saveFrontMatter(p.set, p.unset).catch(saveErr(c));
  };
  // Find / replace and Select all take in the field (find/metaFind.ts).
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return registerMetaField({
      el,
      setText: (t) => {
        el.textContent = t;
        commitRef.current();
      },
    });
  }, []);
  useEffect(() => {
    metaFieldChanged();
  }, [value]);
  return (
    <div className={props.wrapClass ?? 'qw-meta-wrap'} data-key={field}>
      <div
        ref={ref}
        className={`${props.className} qw-title-field${multiline ? ' is-multiline' : ''}`}
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        spellCheck
        role="textbox"
        aria-multiline={multiline || undefined}
        aria-label={props.label}
        title={props.label}
        data-placeholder={props.placeholder}
        onFocus={() => {
          cancelled.current = false;
          setFocused(true);
          if (ref.current && ref.current.childElementCount > 0) ref.current.textContent = value ?? '';
          onFocusChange?.(true, null);
        }}
        onBlur={(e) => {
          setFocused(false);
          onFocusChange?.(false, e.relatedTarget as HTMLElement | null);
          if (cancelled.current) {
            cancelled.current = false;
            onDone?.();
            if (ref.current) ref.current.textContent = value ?? '';
            return;
          }
          commit();
        }}
        onKeyDown={(e) => {
          const ctrl = e.ctrlKey || e.metaKey;
          const toBody = multiline
            ? (e.key === 'Enter' && ctrl) || e.key === 'Tab'
            : e.key === 'Enter' || e.key === 'Tab' || (e.key === 'ArrowDown' && caretOnLastLine(ref.current));
          if (toBody && !e.shiftKey) {
            // Saves the field and goes on to the text below it, as in Word.
            e.preventDefault();
            ref.current?.blur();
            focusBody(c);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (multiline && !ctrl) document.execCommand('insertText', false, '\n');
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancelled.current = true;
            ref.current?.blur();
          }
        }}
        onMouseOver={(e) => {
          if (focused) return;
          const el = (e.target as HTMLElement | null)?.closest?.('[data-change]') as HTMLElement | null;
          if (!el) return;
          const id = el.dataset.change!;
          const cur = c.review.store.get().hover;
          if (cur?.pinned && cur.id !== id) return;
          if (cur?.id === id) return;
          const r = el.getBoundingClientRect();
          c.review.store.set({ hover: { id, rect: { left: r.left, top: r.top, bottom: r.bottom }, pinned: false } });
        }}
        onPaste={(e) => {
          e.preventDefault();
          document.execCommand('insertText', false, clean(e.clipboardData.getData('text/plain')));
        }}
      />
      {onRemove && (
        <button
          type="button"
          className="qw-title-remove"
          title={`Remove ${field}`}
          aria-label={`Remove ${field}`}
          contentEditable={false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onRemove}
        >
          ×
        </button>
      )}
    </div>
  );
}

/**
 * The document title (YAML `title:`), edited in place. Enter or leaving the field commits, Escape
 * cancels; × removes the `title` key (emptying it does not).
 */
function TitleField({ title }: { title: string | null }) {
  const c = useController();
  const focusPending = useStore(titleUi, (s) => s.focusPending);
  return (
    <MetaTextField
      field="title"
      value={title}
      className="qw-tb-title"
      wrapClass="qw-title-wrap"
      placeholder="Title"
      label="Document title (front matter title:)"
      patch={(t) => titlePatch(title, t)}
      focusPending={focusPending}
      onFocusTaken={() => titleUi.set({ focusPending: false })}
      onFocusChange={(focused, related) => {
        // The style dropdown keeps showing "Title" while it is open from here.
        if (focused) titleUi.set({ focused: true });
        else if (!related?.classList?.contains('qw-style-select')) titleUi.set({ focused: false });
      }}
      onDone={() => titleUi.set({ adding: false })}
      onRemove={() => {
        titleUi.set({ adding: false });
        if (title !== null) void c.saveFrontMatter({}, ['title']).catch(saveErr(c));
      }}
    />
  );
}

/** Faint "Add title" in the top margin, shown on hover when the document has no title (not printed). */
function AddTitle() {
  return (
    <button type="button" className="qw-title-add" contentEditable={false} onMouseDown={(e) => e.preventDefault()} onClick={requestTitle} title="Add a title (front matter title:)">
      Add title
    </button>
  );
}

/**
 * On a qwrite template the front matter's title is not printed (the exports agree): "Add title" writes a
 * `::: {.title-block}` with it into the text. Hidden once the document has a title block or a cover (page.css).
 */
function AddTitleBlock() {
  const c = useController();
  return (
    <button
      type="button"
      className="qw-title-add"
      contentEditable={false}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void c.insertTitleBlock()}
      title="Add a title block to the text: the title, authors and date from the front matter, as printed"
    >
      Add title
    </button>
  );
}

/**
 * The title block as the selected format would print it. The title itself is always shown (and
 * editable) when the front matter has one; the rest (subtitle, authors, date, abstract) only with
 * View > "Show authors and date (as printed)". Plain-text values are edited in place; the others
 * (structured or tagged YAML) open the Details tab on a click.
 */
function TitleBlock({ meta, showRest }: { meta: Record<string, unknown>; showRest: boolean }) {
  const adding = useStore(titleUi, (s) => s.adding);
  const yamlSrc = useAppState((s) => {
    const b = s.payload?.blocks[0];
    return b?.kind === 'yaml' ? b.source : '';
  });
  // Keys whose YAML uses tags or anchors are not edited here (a rewrite would lose them).
  const special = useMemo(() => new Set(analyzeFrontMatter(yamlInner(yamlSrc) ?? '').filter((f) => f.kind === 'special').map((f) => f.key)), [yamlSrc]);
  const [addingKey, setAddingKey] = useState<string | null>(null);
  const hasTitle = meta.title !== undefined && meta.title !== null;
  const title = hasTitle ? metaString(meta.title) : null;
  const subtitle = showRest ? metaString(meta.subtitle) : '';
  const authors = showRest ? authorsDetailed(meta.author) : [];
  const date = showRest ? metaString(meta.date) : '';
  const abstract = showRest ? metaString(meta.abstract) : '';
  const c = useController();
  const field = hasTitle || adding;
  if (!field && !subtitle && !authors.length && !date && !abstract) return <AddTitle />;
  // Front-matter fields: labelled on hover (the key), and a click opens them in the Details tab.
  const fm = (key: string) => ({
    'data-field': key,
    className: 'qw-fm-field',
    title: `From the front matter (${key}:). Click to edit it in Details.`,
    onClick: () => {
      c.store.set({ leftTab: 'details' });
      setPanes({ left: true });
    },
  });
  /** A plain string value (or none) that is edited in place. */
  const plain = (key: string) => !special.has(key) && (meta[key] == null || typeof meta[key] === 'string');
  const text = (key: string, opts: { className: string; placeholder: string; multiline?: boolean }) => (
    <MetaTextField
      field={key}
      value={typeof meta[key] === 'string' ? (meta[key] as string) : ''}
      className={opts.className}
      placeholder={opts.placeholder}
      label={`${opts.placeholder} (front matter ${key}:)`}
      multiline={opts.multiline}
      patch={(t) => metaFieldPatch(key, typeof meta[key] === 'string' ? (meta[key] as string) : null, t, opts.multiline)}
      onRemove={() => {
        setAddingKey(null);
        if (key in meta) void c.saveFrontMatter({}, [key]).catch(saveErr(c));
      }}
      focusPending={addingKey === key}
      onDone={() => setAddingKey((k) => (k === key ? null : k))}
    />
  );
  const authorList = meta.author == null ? [] : Array.isArray(meta.author) ? meta.author : [meta.author];
  const authorsEditable = !special.has('author');
  return (
    <header className="qw-titleblock" contentEditable={false} aria-label="Title block (as exported)">
      {!field && <AddTitle />}
      {field && <TitleField title={title} />}
      {(subtitle || addingKey === 'subtitle') &&
        (plain('subtitle') ? (
          text('subtitle', { className: 'qw-tb-subtitle', placeholder: 'Subtitle' })
        ) : (
          <div {...fm('subtitle')} className="qw-tb-subtitle qw-fm-field">
            {subtitle}
          </div>
        ))}
      {authors.length > 0 && (
        <div className="qw-tb-authors">
          {authors.map((a) => {
            const name = authorsEditable ? editableAuthorName(authorList[a.index]) : null;
            return (
              <div key={a.index} className="qw-tb-author">
                {name !== null ? (
                  <MetaTextField
                    field="author"
                    value={name}
                    className="qw-tb-author-name"
                    placeholder="Author"
                    label="Author name (front matter author:)"
                    patch={(t) => authorNamePatch(meta.author, a.index, t)}
                  />
                ) : (
                  <div {...fm('author')}>{a.name}</div>
                )}
                {a.affiliation && (
                  <div {...fm('author')} className="qw-tb-aff qw-fm-field">
                    {a.affiliation}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {date &&
        (plain('date') ? (
          text('date', { className: 'qw-tb-date', placeholder: 'Date' })
        ) : (
          <div {...fm('date')} className="qw-tb-date qw-fm-field">
            {date}
          </div>
        ))}
      {abstract && (
        <div className="qw-tb-abstract">
          <div className="qw-tb-abstract-title">{metaString(meta['abstract-title']) || 'Abstract'}</div>
          {plain('abstract') ? (
            text('abstract', { className: 'qw-tb-abstract-text', placeholder: 'Abstract', multiline: true })
          ) : (
            <div {...fm('abstract')} className="qw-tb-abstract-text qw-fm-field">
              {abstract}
            </div>
          )}
        </div>
      )}
    </header>
  );
}

/** Quarto's own default title (English), which the exports print. */
const TOC_TITLE = 'Table of contents';

/**
 * Does the document use qwrite styles (`<name>-docx` etc.)? Their filter places a `::: {.toc-here}` div, and
 * prints the title only where the document writes it (a cover or `::: {.title-block}`), never from the front matter.
 */
export function usesQwriteStyles(meta: Record<string, unknown> | undefined): boolean {
  const f = meta?.format;
  const keys = Array.isArray(f) ? f.flatMap((e) => (e && typeof e === 'object' ? Object.keys(e) : typeof e === 'string' ? [e] : [])) : f && typeof f === 'object' ? Object.keys(f) : typeof f === 'string' ? [f] : [];
  return keys.some((k) => /-(docx|typst|html|pdf)$/.test(k));
}

/**
 * A generated, clickable table of contents (uses the same outline and numbers as the side panel). Its settings
 * (levels, title, where it goes, off) are on the hover button and on right-click; a double-click renames it.
 * `placedAt`: the position of its `::: {.toc-here}` div, when it is placed in the text.
 */
function Toc({ editor, depth, title, numbered, withPages, placedAt }: { editor: Editor | null; depth: number; title: string; numbered: boolean; withPages: boolean; placedAt?: () => number | undefined }) {
  const c = useController();
  const outline = useOutlineWithRefs();
  const refsPos = useAppState((s) => s.derived.refsPos);
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const layout = useStore(pageLayout, (l) => l);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const titleRef = useRef<EditableHeadingHandle>(null);
  const items = outline.filter((h) => h.level <= depth);
  if (!items.length) return null;
  const go = (pos: number) =>
    pos === refsPos || pos === Number.MAX_SAFE_INTEGER ? showReferences() : editor?.chain().focus().setTextSelection(pos + 1).scrollIntoView().run();
  const save = (set: Record<string, unknown>, unset: string[] = []) =>
    void c.saveFrontMatter(set, unset).catch((e) => c.toast(e instanceof Error ? e.message : String(e)));
  /** Quarto's `toc:` off: at the top level here; under a format it is the writer's to change. */
  const tocOff = () => {
    if (!tocEnabled(meta)) return;
    if (meta && 'toc' in meta) save({}, ['toc']);
    else c.toast('The table of contents is turned on under format: in the front matter; remove toc: there.');
  };
  const placed = !!placedAt;
  const levels: MenuItem[] = [1, 2, 3, 4, 5].map((n) => ({
    label: `${n === depth ? '✓ ' : '\u2003'}${n === 1 ? 'Level 1 headings' : `Levels 1–${n}`}`,
    run: () => save({ 'toc-depth': n }),
  }));
  const menuItems: MenuItem[] = [
    { label: 'Levels shown', sub: levels },
    { label: 'Rename…', run: () => setTimeout(() => titleRef.current?.focusAndSelect(), 0) },
    'sep',
    ...(placed ? [{ label: 'Move to the cursor', hint: 'click there first', run: () => c.insertToc(true) }] : []),
    { label: 'Remove table of contents', run: () => (placed ? c.removeToc() : tocOff()) },
  ];
  const finishRename = (v: string) => {
    const t = v.trim();
    if (t === title) return;
    if (!t || t === TOC_TITLE) {
      if (meta && 'toc-title' in meta) save({}, ['toc-title']);
    } else save({ 'toc-title': t });
  };
  return (
    <nav
      className="qw-toc"
      contentEditable={false}
      aria-label="Table of contents (generated)"
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <div className="qw-toc-title" data-key="toc-title">
        <EditableHeading
          ref={titleRef}
          value={title}
          placeholder={TOC_TITLE}
          label="Table of contents heading (front matter toc-title:)"
          onCommit={finishRename}
        />
      </div>
      <button
        type="button"
        className="qw-toc-opts"
        title="Table of contents options (or right-click)"
        aria-label="Table of contents options"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: r.left, y: r.bottom + 2 });
        }}
      >
        <Settings2 aria-hidden size={14} />
      </button>
      <ul>
        {items.map((h, i) => (
          <li key={i} style={{ paddingLeft: `${(h.level - 1) * 1.5}em` }}>
            <a
              href="#"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                go(h.pos);
              }}
            >
              {numbered && h.number ? `${h.number} ` : ''}
              {resolveMetaFields(h.text, meta)}
              {withPages && <span className="qw-toc-page">{pageAt(layout, h.pos)}</span>}
            </a>
          </li>
        ))}
      </ul>
      {/* In the body: the page sheet is scaled (a transform), which would move a fixed menu. */}
      {menu && createPortal(<MenuView menu={{ ...menu, items: menuItems }} onClose={() => setMenu(null)} />, document.body)}
    </nav>
  );
}

/**
 * A `::: {.toc-here}` div: the table of contents where the writer put it (cover.ts makes it a Word TOC
 * field, Typst's outline, an HTML list). Depth and title from `toc-depth` / `toc-title`.
 */
export function PlacedToc({ editor, getPos }: { editor: Editor | null; getPos?: () => number | undefined }) {
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const paging = useStore(pageConfig, (c) => c.paging);
  // Numbers only when the previewed format numbers its sections (the page sheet sets secDepth).
  const numbered = useStore(pageConfig, (c) => c.secDepth > 0);
  const depth = Number(metaString(meta?.['toc-depth'])) || 3;
  const title = metaString(meta?.['toc-title']) || TOC_TITLE;
  return (
    <div className="qw-toc-placed" contentEditable={false}>
      <Toc editor={editor} depth={depth} title={title} numbered={numbered} withPages={paging} placedAt={getPos ?? (() => undefined)} />
    </div>
  );
}

/** The `reference-doc:` values in the front matter, as a change key ('' when none is set). */
function referenceDocKey(meta: Record<string, unknown> | undefined): string {
  const f = meta?.format;
  const fromFormat = f && typeof f === 'object' && !Array.isArray(f) ? (f as Record<string, any>).docx?.['reference-doc'] : Array.isArray(f) ? f.find((e) => e && typeof e === 'object' && 'docx' in e)?.docx?.['reference-doc'] : undefined;
  const v = fromFormat ?? meta?.['reference-doc'];
  return typeof v === 'string' ? v : '';
}

/**
 * The Word reference document's page and styles, for the Word preview. Read again when the front
 * matter names another file and when the window regains focus (the file may have been edited in Word).
 */
function useReferenceDoc(path: string, key: string, enabled: boolean): ReferenceDocStyle | null {
  const [style, setStyle] = useState<ReferenceDocStyle | null>(null);
  useEffect(() => {
    if (!enabled || !key) {
      setStyle(null);
      return;
    }
    let live = true;
    const load = () =>
      api.referenceDoc().then(
        (r) => {
          if (!live) return;
          if (r.error) console.warn(`qwrite: ${r.error}`);
          setStyle(r.style);
        },
        () => live && setStyle(null),
      );
    void load();
    window.addEventListener('focus', load);
    return () => {
      live = false;
      window.removeEventListener('focus', load);
    };
  }, [path, key, enabled]);
  return style;
}

/** The sheet: physical page size, margins and typography from the document's front matter. */
/** Does the deck open with a cover block (its title slide)? Follows the text as it is edited. */
function useDeckCover(editor: Editor | null, on: boolean): boolean {
  const [v, setV] = useState(false);
  useEffect(() => {
    if (!editor || !on) {
      setV(false);
      return;
    }
    const f = () => setV(deckHasCover(editor.state.doc));
    f();
    editor.on('update', f);
    return () => {
      editor.off('update', f);
    };
  }, [editor, on]);
  return v;
}

export function PageSheet({ editor, visible }: { editor: Editor | null; visible: boolean }) {
  const path = useAppState((s) => s.payload?.path ?? '');
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const prefs = usePagePrefs(path);
  const target = pageTarget(meta);
  const deck = isDeck(meta);
  const refDoc = useReferenceDoc(path, referenceDocKey(meta), target === 'docx' && !deck);
  const templates = useTemplateSpecs(path, meta);
  const style = useMemo(() => (deck ? deriveSlideStyle(meta, templates) : derivePageStyle(meta, target, refDoc, templates)), [deck, meta, target, refDoc, templates]);
  const geo = sheetGeometry(style);
  const paging = style.paged && prefs.pageBreaks && style.columns === 1;
  const secDepth = style.sectionNumbers.enabled ? style.sectionNumbers.depth : 0;
  const slideLevel = style.slides && paging ? style.slides.level : 0;
  const slideNumbers = !!style.slides?.number;
  const slideFooter = style.slides?.footer ? resolveMetaFields(style.slides.footer, meta) : '';
  const slideLogo = style.slides?.logo ? fileUrl(style.slides.logo) : null;
  const incremental = !!style.slides?.incremental;
  const sectionAlign = style.slides?.sectionAlign ?? 'middle';
  const pages = useStore(pageLayout, (l) => l.pages);
  const quietKey = useStore(pageLayout, (l) => (l.quiet ?? []).join());
  const wrapRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  // A template's header and footer, with the values of their {title} and {author} fields.
  const editableStyles = !!useTemplateStatus()?.used[0];
  const runningKey = style.running && !style.slides ? JSON.stringify([style.running.header, style.running.footer, metaString(meta?.title), metaAuthors(meta?.author).join(', '), editableStyles]) : '';
  const running = useMemo<Running | null>(() => {
    if (!runningKey) return null;
    const [header, footer, title, author, editable] = JSON.parse(runningKey);
    return { header, footer, title, author, editable };
  }, [runningKey]);
  const [fit, setFit] = useState(1);
  const single = !!style.slides && paging && prefs.slideView === 'single';

  useEffect(() => installLinkClicks(), []);

  useEffect(() => {
    pageConfig.set({ paging, contentHpx: geo.contentHpx, secDepth, slideLevel, slideNumbers, slideFooter, slideLogo, incremental, sectionAlign, running });
  }, [paging, geo.contentHpx, secDepth, slideLevel, slideNumbers, slideFooter, slideLogo, incremental, sectionAlign, running]);
  // The header and footer text, a field's value or the page count changed: draw them again on every page.
  useEffect(() => {
    const article = articleRef.current;
    if (article) refreshRunning(article);
  }, [running, pages, paging, quietKey]);

  // "Fit width": scale so the sheet fills the desk, never above 100%. A deck: "Fit slide", the whole slide in the
  // desk (as large as it fits, also above 100%).
  const slideFit = !!style.slides && paging;
  useEffect(() => {
    const desk = wrapRef.current?.parentElement;
    if (!desk) return;
    const calc = () => {
      if (slideFit) {
        const w = desk.clientWidth - 40;
        const h = desk.clientHeight - 40;
        setFit(geo.widthPx > 0 && w > 0 && h > 0 ? Math.max(0.25, Math.min(3, w / geo.widthPx, h / geo.pageHpx)) : 1);
        return;
      }
      const avail = desk.clientWidth - 48;
      setFit(geo.widthPx > 0 && avail > 0 ? Math.max(0.35, Math.min(1, avail / geo.widthPx)) : 1);
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(desk);
    return () => ro.disconnect();
  }, [geo.widthPx, geo.pageHpx, slideFit]);

  const zoom = prefs.zoom === 'fit' ? fit : prefs.zoom;
  // One slide at a time: the desk shows the current slide only (page/singleSlide.ts).
  // A deck that opens with a cover block has no title slide of its own: the cover is slide 1.
  const deckCover = useDeckCover(editor, !!style.slides);
  const hasTitle = meta?.title !== undefined && meta?.title !== null && !deckCover;
  useEffect(() => {
    const desk = wrapRef.current?.parentElement;
    const article = articleRef.current;
    if (!single || !visible || !editor || !desk || !article) return;
    return installSingleSlide(desk, article, editor, { level: slideLevel, title: hasTitle, zoom });
  }, [single, visible, editor, slideLevel, hasTitle, zoom]);
  // Per-slide background colours and pictures, behind the text (page/slideBackgrounds.ts).
  const deckBgs = !!style.slides;
  useEffect(() => {
    const article = articleRef.current;
    if (!deckBgs || !slideLevel || !visible || !editor || !article) return;
    return installSlideBackgrounds(article, editor, { level: slideLevel, title: hasTitle, zoom });
  }, [deckBgs, visible, editor, slideLevel, hasTitle, zoom]);
  useEffect(() => {
    if (visible) fitScale.set({ v: fit });
  }, [fit, visible]);
  const vars = styleToVars(style, prefs.pageBreaks) as CSSProperties;
  if (style.slides) {
    // A deck's colours: the sheet (and the space between slides' text and edges) takes the slide background.
    const v = vars as Record<string, string>;
    const sl = style.slides;
    if (sl.background) v['--qw-page'] = sl.background;
    if (sl.color) v['--sl-color'] = sl.color;
    v['--sl-title-bg'] = sl.titleSlide.background ?? sl.background ?? 'var(--qw-page)';
    if (sl.titleSlide.color) v['--sl-title-color'] = sl.titleSlide.color;
    // Absolute: a url() in a custom property resolves against the stylesheet that uses it (page.css), not the page.
    // A cover block (the deck's title slide) takes the title slide's colours; its own attributes override them.
    v['--cv-bg'] = 'transparent';
    v['--cv-color'] = sl.titleSlide.color ?? sl.color ?? 'inherit';
    v['--cv-title-color'] = sl.titleSlide.color ?? 'var(--pv-hcolor)';
    v['--cv-align'] = 'center';
    if (style.titleBlockPt) {
      v['--cv-title'] = `${style.titleBlockPt.title}pt`;
      v['--cv-subtitle'] = `${style.titleBlockPt.subtitle}pt`;
      v['--cv-note'] = `${style.titleBlockPt.note}pt`;
    }
    if (sl.titleSlide.image) v['--sl-title-image'] = `url("${new URL(fileUrl(sl.titleSlide.image), document.baseURI).href}")`;
  }
  const cls = [
    'qw-page',
    'qw-pv',
    `qw-pv-${style.engine}`,
    style.slides ? 'qw-slides' : '',
    paging ? 'is-paged' : 'is-continuous',
    style.columns > 1 ? 'is-columns' : '',
    style.captions.figure === 'above' ? 'qw-figcap-above' : '',
    style.captions.table === 'below' ? 'qw-tblcap-below' : '',
    prefs.htmlComments ? 'qw-show-comments' : '',
    prefs.formattingMarks ? 'qw-show-marks' : '',
    prefs.hyphenate ? 'qw-hyphenate' : '',
    // A template's `::: {.cover}` is drawn as its cover page (page.css); without a template it stays a plain div.
    style.cover && !style.slides ? 'qw-cover-on' : '',
    style.cover?.image === 'full-bleed' ? 'qw-cover-bleed' : '',
    style.cover?.image === 'page-width' ? 'qw-cover-wide' : '',
    style.table?.borders && style.table.borders !== 'booktabs' ? `qw-tbl-global-${style.table.borders}` : '',
  ].join(' ');
  return (
    <div ref={wrapRef} className="qw-zoom" style={{ zoom, display: visible ? undefined : 'none' }}>
      <article
        ref={articleRef}
        className={cls}
        style={vars}
        lang={meta?.lang || prefs.hyphenate ? style.lang : undefined}
        onMouseDown={(e) => {
          // A click on the empty page below the text puts the cursor at the end of the text (a new document is
          // one short empty line under the title, otherwise hard to hit).
          if (e.target !== e.currentTarget || !editor) return;
          const bottom = editor.view.dom.getBoundingClientRect().bottom;
          if (e.clientY < bottom) return;
          e.preventDefault();
          if (!exitTrailingColumns(editor.view) && !exitTrailingTable(editor.view)) editor.chain().focus('end').run();
        }}
      >
        {meta && !deckCover && (style.slides || !usesQwriteStyles(meta) ? <TitleBlock meta={meta} showRest={prefs.titleBlock} /> : <AddTitleBlock />)}
        {/* On a qwrite template only a ::: {.toc-here} div in the text makes a table of contents (the exports agree). */}
        {style.toc.enabled && (style.slides || !usesQwriteStyles(meta as Record<string, unknown> | undefined)) && (
          <Toc editor={editor} depth={style.toc.depth} title={style.toc.title} numbered={style.sectionNumbers.enabled} withPages={paging} />
        )}
        <EditorContent editor={editor} />
        <ReferencesSection />
        <FootnotesSection editor={editor} paged={paging && !style.slides} />
        {paging && !style.slides && running && <RunningSlot which="header" page={1} className="qw-hf-first" />}
        {paging && !style.slides && <LastPageFootnotes editor={editor} />}
        {paging && !style.slides && (
          <div className="qw-pgb-last" contentEditable={false}>
            <RunningSlot which="footer" page={pages} />
          </div>
        )}
      </article>
      {paging && running?.editable && <RunningEditor article={articleRef} />}
    </div>
  );
}

/** The first page's header or the last page's footer: filled in as the ones in the page breaks (page/plugin.ts). */
function RunningSlot({ which, page, className }: { which: 'header' | 'footer'; page: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const running = useStore(pageConfig, (c) => c.running);
  useEffect(() => {
    if (ref.current) fillRunning(ref.current);
  }, [which, page, className, running]);
  return <div ref={ref} data-hf={which} data-page={page} data-extra={className} contentEditable={false} />;
}

/** "Page X of Y" for the cursor, in the status bar. */
export function PageStatus({ editor }: { editor: Editor | null }) {
  const paging = useStore(pageConfig, (c) => c.paging);
  const slides = useStore(pageConfig, (c) => c.slideLevel > 0);
  const layout = useStore(pageLayout, (l) => l);
  const [page, setPage] = useState(1);
  useEffect(() => {
    if (!editor) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const { $from } = editor.state.selection;
        setPage(pageAt(pageLayout.get(), $from.pos));
      }, 120);
    };
    run();
    editor.on('selectionUpdate', run);
    editor.on('update', run);
    return () => {
      editor.off('selectionUpdate', run);
      editor.off('update', run);
      clearTimeout(t);
    };
  }, [editor, layout]);
  if (!paging) return null;
  if (slides) {
    const over = layout.over ?? [];
    return (
      <span title={over.length ? `Too long for the slide: ${over.join(', ')}` : 'Slides start at headings and at ---'}>
        {`Slide ${Math.min(page, layout.pages)} of ${layout.pages}`}
        {over.length > 0 && <span className="qw-sl-status-over">{` · ${over.length} too long`}</span>}
      </span>
    );
  }
  return <span title="Approximate: the PDF may paginate differently">{`Page ${Math.min(page, layout.pages)} of ${layout.pages}`}</span>;
}

/** View-menu entries for the page view (rendered inside the View menu). */
export function PageMenuItems() {
  const path = useAppState((s) => s.payload?.path ?? '');
  const deck = useAppState((s) => isDeck(s.payload?.meta as Record<string, unknown> | undefined));
  const prefs = usePagePrefs(path);
  const set = (p: Parameters<typeof setPagePrefs>[1]) => setPagePrefs(path, p);
  const keep = (e: React.MouseEvent) => e.preventDefault();
  return (
    <>
      {deck && (
        <button role="menuitemcheckbox" aria-checked={prefs.slideView === 'single'} title="Off: all the slides, one under another" onMouseDown={keep} onClick={() => set({ slideView: prefs.slideView === 'single' ? 'scroll' : 'single' })}>
          <span className="qw-menu-check">{prefs.slideView === 'single' ? '✓' : ''}</span>One slide at a time
          <span className="qw-menu-hint">PgUp / PgDn</span>
        </button>
      )}
      <button role="menuitemcheckbox" aria-checked={prefs.pageBreaks} title="Off: one continuous column, as a web page reads" onMouseDown={keep} onClick={() => set({ pageBreaks: !prefs.pageBreaks })}>
        <span className="qw-menu-check">{prefs.pageBreaks ? '✓' : ''}</span>Show page breaks
      </button>
      <button role="menuitemcheckbox" aria-checked={prefs.titleBlock} onMouseDown={keep} onClick={() => set({ titleBlock: !prefs.titleBlock })}>
        <span className="qw-menu-check">{prefs.titleBlock ? '✓' : ''}</span>Show authors and date (as printed)
      </button>
      <button role="menuitemcheckbox" aria-checked={prefs.hyphenate} title="Split long words across lines with a hyphen" onMouseDown={keep} onClick={() => set({ hyphenate: !prefs.hyphenate })}>
        <span className="qw-menu-check">{prefs.hyphenate ? '✓' : ''}</span>Hyphenate words
      </button>
      <button role="menuitemcheckbox" aria-checked={prefs.formattingMarks} title="Show paragraph marks, page breaks, cross-reference labels, metadata fields, and header/footer boxes" onMouseDown={keep} onClick={() => set({ formattingMarks: !prefs.formattingMarks })}>
        <span className="qw-menu-check">{prefs.formattingMarks ? '✓' : ''}</span>Show formatting marks
      </button>
      <button role="menuitemcheckbox" aria-checked={prefs.htmlComments} onMouseDown={keep} onClick={() => set({ htmlComments: !prefs.htmlComments })}>
        <span className="qw-menu-check">{prefs.htmlComments ? '✓' : ''}</span>Show HTML comments
      </button>
      <div className="qw-menu-head">Zoom{prefs.zoom !== 'fit' ? ` · ${Math.round(prefs.zoom * 100)}%` : ''}</div>
      <button role="menuitemradio" aria-checked={prefs.zoom === 'fit'} onMouseDown={keep} onClick={() => set({ zoom: 'fit' })}>
        <span className="qw-menu-check">{prefs.zoom === 'fit' ? '●' : ''}</span>{deck ? 'Fit slide' : 'Fit width'}
      </button>
      <button role="menuitemradio" aria-checked={prefs.zoom === 1} onMouseDown={keep} onClick={() => set({ zoom: 1 })}>
        <span className="qw-menu-check">{prefs.zoom === 1 ? '●' : ''}</span>Actual size (100%)
        <span className="qw-menu-hint">{mod}+0</span>
      </button>
      <button role="menuitem" onMouseDown={keep} onClick={() => set({ zoom: stepZoom(prefs.zoom, 1) })}>
        <span className="qw-menu-check" />Zoom in<span className="qw-menu-hint">{mod}+=</span>
      </button>
      <button role="menuitem" onMouseDown={keep} onClick={() => set({ zoom: stepZoom(prefs.zoom, -1) })}>
        <span className="qw-menu-check" />Zoom out<span className="qw-menu-hint">{mod}+−</span>
      </button>
      <div className="qw-menu-sep" />
    </>
  );
}

export { getPagePrefs };
