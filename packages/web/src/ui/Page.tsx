import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { EditorContent } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { useAppState } from './context';
import { useStore } from '../state/store';
import { derivePageStyle, defaultTarget, availableTargets, type PreviewTarget } from '../page/style';
import { sheetGeometry, styleToVars } from '../page/css';
import { getPagePrefs, setPagePrefs, usePagePrefs, ZOOMS, type Zoom } from '../page/prefs';
import { pageAt, pageConfig, pageLayout } from '../page/plugin';
import '../page/page.css';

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

/** Authors with their first affiliation, for the exported title block. */
function authorsDetailed(v: unknown): Array<{ name: string; affiliation: string }> {
  if (v == null) return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr
    .map((a) => {
      const o = a && typeof a === 'object' ? (a as Record<string, unknown>) : null;
      const aff = o ? o.affiliations ?? o.affiliation : undefined;
      return { name: metaString(a), affiliation: metaString(Array.isArray(aff) ? aff[0] : aff) };
    })
    .filter((a) => a.name);
}

/** Live reference list at the end of the page (not editable). */
export function ReferencesSection() {
  const html = useAppState((s) => s.bibliographyHtml);
  if (!html) return null;
  return (
    <section className="qw-references" contentEditable={false} aria-label="References">
      <h2>References</h2>
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </section>
  );
}

/** The title block as the selected format would print it (non-editable, off by default). */
function TitleBlock({ meta }: { meta: Record<string, unknown> }) {
  const title = metaString(meta.title);
  const subtitle = metaString(meta.subtitle);
  const authors = authorsDetailed(meta.author);
  const date = metaString(meta.date);
  const abstract = metaString(meta.abstract);
  if (!title && !authors.length && !date && !abstract) return null;
  return (
    <header className="qw-titleblock" contentEditable={false} aria-label="Title block (as exported)">
      {title && <div className="qw-tb-title">{title}</div>}
      {subtitle && <div className="qw-tb-subtitle">{subtitle}</div>}
      {authors.length > 0 && (
        <div className="qw-tb-authors">
          {authors.map((a, i) => (
            <div key={i} className="qw-tb-author">
              <div>{a.name}</div>
              {a.affiliation && <div className="qw-tb-aff">{a.affiliation}</div>}
            </div>
          ))}
        </div>
      )}
      {date && <div className="qw-tb-date">{date}</div>}
      {abstract && (
        <div className="qw-tb-abstract">
          <strong>Abstract</strong> {abstract}
        </div>
      )}
    </header>
  );
}

/** A generated, clickable table of contents (uses the same outline and numbers as the side panel). */
function Toc({ editor, depth, title, numbered, withPages }: { editor: Editor | null; depth: number; title: string; numbered: boolean; withPages: boolean }) {
  const outline = useAppState((s) => s.derived.outline);
  const layout = useStore(pageLayout, (l) => l);
  const items = outline.filter((h) => h.level <= depth);
  if (!items.length) return null;
  const go = (pos: number) => editor?.chain().focus().setTextSelection(pos + 1).scrollIntoView().run();
  return (
    <nav className="qw-toc" contentEditable={false} aria-label="Table of contents (generated)">
      <div className="qw-toc-title">{title}</div>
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
              {h.text}
              {withPages && <span className="qw-toc-page">{pageAt(layout, h.pos)}</span>}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The sheet: physical page size, margins and typography from the document's front matter. */
export function PageSheet({ editor, visible }: { editor: Editor | null; visible: boolean }) {
  const path = useAppState((s) => s.payload?.path ?? '');
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const prefs = usePagePrefs(path);
  const target: PreviewTarget = prefs.target === 'auto' ? defaultTarget(meta) : prefs.target;
  const style = useMemo(() => derivePageStyle(meta, target), [meta, target]);
  const geo = sheetGeometry(style);
  const paging = style.paged && prefs.pageBreaks && style.columns === 1;
  const secDepth = style.sectionNumbers.enabled ? style.sectionNumbers.depth : 0;
  const pages = useStore(pageLayout, (l) => l.pages);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);

  useEffect(() => {
    pageConfig.set({ paging, contentHpx: geo.contentHpx, secDepth });
  }, [paging, geo.contentHpx, secDepth]);

  // "Fit width": scale so the sheet fills the desk, never above 100%.
  useEffect(() => {
    const desk = wrapRef.current?.parentElement;
    if (!desk) return;
    const calc = () => {
      const avail = desk.clientWidth - 48;
      setFit(geo.widthPx > 0 && avail > 0 ? Math.max(0.35, Math.min(1, avail / geo.widthPx)) : 1);
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(desk);
    return () => ro.disconnect();
  }, [geo.widthPx]);

  const zoom = prefs.zoom === 'fit' ? fit : prefs.zoom;
  const vars = styleToVars(style, prefs.pageBreaks) as CSSProperties;
  const cls = ['qw-page', 'qw-pv', `qw-pv-${style.engine}`, paging ? 'is-paged' : 'is-continuous', style.columns > 1 ? 'is-columns' : ''].join(' ');
  return (
    <div ref={wrapRef} className="qw-zoom" style={{ zoom, display: visible ? undefined : 'none' }}>
      <article className={cls} style={vars} lang={style.lang}>
        {prefs.titleBlock && meta && <TitleBlock meta={meta} />}
        {style.toc.enabled && <Toc editor={editor} depth={style.toc.depth} title={style.toc.title} numbered={style.sectionNumbers.enabled} withPages={paging} />}
        <EditorContent editor={editor} />
        <ReferencesSection />
        {paging && (
          <div className="qw-pgb-last" contentEditable={false}>
            <span className="qw-pgb-num">{pages}</span>
          </div>
        )}
      </article>
    </div>
  );
}

/** "Page X of Y" for the cursor, in the status bar. */
export function PageStatus({ editor }: { editor: Editor | null }) {
  const paging = useStore(pageConfig, (c) => c.paging);
  const layout = useStore(pageLayout, (l) => l);
  const [page, setPage] = useState(1);
  useEffect(() => {
    if (!editor) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const { $from } = editor.state.selection;
        setPage(pageAt(pageLayout.get(), $from.depth >= 1 ? $from.before(1) : 0));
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
  return <span title="Approximate: the PDF may paginate differently">{`Page ${Math.min(page, layout.pages)} of ${layout.pages}`}</span>;
}

const TARGET_LABEL: Record<PreviewTarget, string> = { pdf: 'PDF', docx: 'Word', html: 'HTML' };

/**
 * Plain-language hint under a "Preview as" choice: the format the document is set up for first is
 * its default; formats the front matter does not declare can still be previewed.
 */
export function targetHint(t: PreviewTarget, auto: PreviewTarget, listed: PreviewTarget[]): string {
  if (t === auto) return listed.includes(t) ? 'default for this document' : 'default (no output format set in this document)';
  return listed.includes(t) ? 'also set up in this document' : 'not set up in this document';
}

/** View-menu entries for the page view (rendered inside the View menu). */
export function PageMenuItems() {
  const path = useAppState((s) => s.payload?.path ?? '');
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const prefs = usePagePrefs(path);
  const auto = defaultTarget(meta);
  const target = prefs.target === 'auto' ? auto : prefs.target;
  const listed = availableTargets(meta);
  const set = (p: Parameters<typeof setPagePrefs>[1]) => setPagePrefs(path, p);
  const keep = (e: React.MouseEvent) => e.preventDefault();
  const paged = target !== 'html';
  return (
    <>
      <div className="qw-menu-head">Preview page layout as</div>
      {(['pdf', 'docx', 'html'] as PreviewTarget[]).map((t) => {
        const hint = targetHint(t, auto, listed);
        return (
          <button key={t} role="menuitemradio" aria-checked={target === t} title={hint ? `${TARGET_LABEL[t]}: ${hint}` : undefined} onMouseDown={keep} onClick={() => set({ target: t === auto && prefs.target === 'auto' ? 'auto' : t })}>
            <span className="qw-menu-check">{target === t ? '●' : ''}</span>
            {TARGET_LABEL[t]}
            {hint && <span className="qw-menu-hint">— {hint}</span>}
          </button>
        );
      })}
      <div className="qw-menu-sep" />
      <button role="menuitemcheckbox" aria-checked={prefs.pageBreaks && paged} disabled={!paged} title={paged ? undefined : 'HTML is one continuous page: no page breaks'} onMouseDown={keep} onClick={() => set({ pageBreaks: !prefs.pageBreaks })}>
        <span className="qw-menu-check">{prefs.pageBreaks && paged ? '✓' : ''}</span>Show page breaks
      </button>
      <button role="menuitemcheckbox" aria-checked={prefs.titleBlock} onMouseDown={keep} onClick={() => set({ titleBlock: !prefs.titleBlock })}>
        <span className="qw-menu-check">{prefs.titleBlock ? '✓' : ''}</span>Show title block (as printed)
      </button>
      <div className="qw-menu-head">Zoom</div>
      {ZOOMS.map((z: Zoom) => (
        <button key={String(z)} role="menuitemradio" aria-checked={prefs.zoom === z} onMouseDown={keep} onClick={() => set({ zoom: z })}>
          <span className="qw-menu-check">{prefs.zoom === z ? '●' : ''}</span>
          {z === 'fit' ? 'Fit width' : `${Math.round(z * 100)}%`}
        </button>
      ))}
      <div className="qw-menu-sep" />
    </>
  );
}

export { getPagePrefs };
