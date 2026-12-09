/**
 * A deck's left pane and slide settings (docs/SLIDES_PLAN.md, phase 3 and slide UX):
 * - The Outline tab: a picture of every slide (drawn from the page view's own text), click to go, drag to move a
 *   slide with all its text, + to add one after the current slide.
 * - The Styles tab's "Current slide" section: the settings of the slide shown (transition, background colour and
 *   picture, auto-animate, speaker notes), written as attributes on its heading (`## Results {transition="fade"}`).
 */
import { GripVertical, Plus, StickyNote } from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { SLIDE_TRANSITIONS } from '@qwrite/core';
import { useAppState, useController } from './context';
import { useStore } from '../state/store';
import { pageLayout } from '../page/plugin';
import { deckSlideLevel } from '../page/style';
import { getPagePrefs } from '../page/prefs';
import { showSlide, shownSlide } from '../page/singleSlide';
import { deckHasCover, deckSlides, moveSlide, slideAt, slideOption, withSlideOption, type DeckSlide, type SlideKey } from '../page/deck';
import { resolveMetaFields } from '../pandoc/shortcode';
import { isLocalPicture } from '../editor/pictures';
import { filePath } from '../editor/schema';
import { openFileDialog } from '../files/store';
import { api } from '../api';
import { focusNotes } from './NotesPane';
import { slideBackground } from '../page/slideBackgrounds';
import { sourceHasCover, sourceSlides, sourceSlideAt } from '../source/slideOutline';
import { sourceTick } from '../source/state';
import { MenuView, type Open as MenuOpen } from './ContextMenu';

const NONE: number[] = [];

/** Re-render on every editor transaction (text and selection). */
function useEditorTick(editor: Editor | null) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!editor) return;
    editor.on('transaction', tick);
    return () => {
      editor.off('transaction', tick);
    };
  }, [editor]);
}

/** The slide shown: index into `slides`, or -1 for the title slide. */
function currentSlide(editor: Editor, slides: DeckSlide[], hasTitle: boolean, path: string, shown: number): number {
  if (hasTitle && shown === 0 && getPagePrefs(path).slideView === 'single') return -1;
  return slideAt(slides, editor.state.selection.from);
}

// --- thumbnails --------------------------------------------------------------------------------------------

/**
 * Pictures of the slides: copies of the page view's own DOM for each slide's blocks (notes left out), in a sheet
 * with the page's classes and style variables, scaled down. The title slide is a copy of the title block.
 */
function buildThumbs(editor: Editor, slides: DeckSlide[], hasTitle: boolean): HTMLElement[] {
  const view = editor.view;
  const article = view.dom.closest('article.qw-page') as HTMLElement | null;
  if (!article) return [];
  const sheet = () => {
    const s = document.createElement('div');
    s.className = `${article.className} qw-thumb-sheet`;
    s.setAttribute('style', article.getAttribute('style') ?? '');
    s.style.clipPath = '';
    return s;
  };
  const clean = (el: HTMLElement) => {
    el.querySelectorAll('.ProseMirror-widget, .qw-label-chip, .qw-title-remove, .qw-cover-btn').forEach((w) => w.remove());
    el.querySelectorAll('[contenteditable]').forEach((w) => w.removeAttribute('contenteditable'));
    el.querySelectorAll('[id]').forEach((w) => w.removeAttribute('id'));
    return el;
  };
  const out: HTMLElement[] = [];
  if (hasTitle) {
    const s = sheet();
    const tb = article.querySelector(':scope > .qw-titleblock');
    if (tb) s.appendChild(clean(tb.cloneNode(true) as HTMLElement));
    out.push(s);
  }
  const doc = view.state.doc;
  for (const sl of slides) {
    const s = sheet();
    const body = document.createElement('div');
    body.className = 'qw-doc';
    doc.forEach((node, offset) => {
      if (offset < sl.from || offset >= sl.to) return;
      if (node.type.name === 'div' && ((node.attrs.pattr?.[1] ?? []) as string[]).includes('notes')) return;
      const el = view.nodeDOM(offset) as HTMLElement | null;
      if (el && el.nodeType === 1) body.appendChild(clean(el.cloneNode(true) as HTMLElement));
    });
    s.appendChild(body);
    const head = sl.heading !== null ? doc.nodeAt(sl.heading) : null;
    const bg = slideBackground(head);
    if (bg.color) s.style.setProperty('--qw-page', bg.color);
    if (bg.image) {
      const pic = document.createElement('div');
      pic.className = 'qw-sl-bg-pic qw-thumb-pic';
      pic.style.backgroundImage = bg.image;
      if (bg.opacity) pic.style.opacity = bg.opacity;
      s.prepend(pic);
    }
    out.push(s);
  }
  return out;
}

/** Rebuild the pictures a moment after the text or the layout changes. */
function useThumbs(editor: Editor | null, level: number, hasTitle: boolean): HTMLElement[] {
  const [thumbs, setThumbs] = useState<HTMLElement[]>([]);
  useEffect(() => {
    if (!editor) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const run = (ms: number) => {
      clearTimeout(t);
      t = setTimeout(() => setThumbs(buildThumbs(editor, deckSlides(editor.state.doc, level), hasTitle)), ms);
    };
    const onUpdate = () => run(500);
    editor.on('update', onUpdate);
    const un = pageLayout.subscribe(() => run(150));
    run(300);
    return () => {
      clearTimeout(t);
      editor.off('update', onUpdate);
      un();
    };
  }, [editor, level, hasTitle]);
  return thumbs;
}

/** One slide's picture, scaled to the width of its box. */
function Thumb({ sheet }: { sheet: HTMLElement | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!sheet) {
      el.replaceChildren();
      return;
    }
    el.replaceChildren(sheet);
    const fit = () => {
      const w = sheet.offsetWidth;
      const h = sheet.offsetHeight;
      if (!w || !h) return;
      const s = el.clientWidth / w;
      sheet.style.transform = `scale(${s})`;
      el.style.height = `${h * s}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sheet]);
  return <div ref={box} className="qw-thumb" aria-hidden />;
}

// --- the Outline tab ---------------------------------------------------------------------------------------

export function SlideOutline() {
  const c = useController();
  const mode = useAppState((s) => s.mode);
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const path = useAppState((s) => s.payload?.path ?? '');
  const shown = useStore(shownSlide, (s) => s.k);
  const editor = c.editor;
  useEditorTick(editor);
  const level = deckSlideLevel(meta);
  // A cover block first in the text is the title slide (slide 1), in place of the one made from the front matter.
  const cover = mode === 'source' ? sourceHasCover(c.sourceText) : !!editor && deckHasCover(editor.state.doc);
  const hasTitle = meta?.title !== undefined && meta?.title !== null && !cover;
  const over = useStore(pageLayout, (l) => l.over) ?? NONE;
  const thumbs = useThumbs(mode === 'visual' ? editor : null, level, hasTitle);
  if (mode === 'source') return <SourceOutline level={level} meta={meta} hasTitle={hasTitle} cover={cover} />;
  if (!editor) return null;
  const slides = deckSlides(editor.state.doc, level);
  const cur = currentSlide(editor, slides, hasTitle, path, shown);
  return (
    <div className="qw-slides-tab">
      <SlideList editor={editor} slides={slides} cur={cur} level={level} over={over} meta={meta} hasTitle={hasTitle} cover={cover} thumbs={thumbs} />
      {slides.length === 0 && (
        <button
          className="qw-btn qw-slide-add"
          onClick={() => addSlide(editor, slides, cur, level)}
          title={`Add a slide (a heading ${'#'.repeat(level)}: type its title)`}
        >
          <Plus size={14} aria-hidden /> New slide
        </button>
      )}
      <p className="qw-small qw-muted qw-slide-hint">+ between slides adds one there; Delete or right-click removes one.</p>
    </div>
  );
}

/**
 * The Outline in Source mode: the slides read from the text (no pictures: those need the page view). Click one
 * to put the cursor on its first line.
 */
function SourceOutline({ level, meta, hasTitle, cover }: { level: number; meta: Record<string, unknown> | undefined; hasTitle: boolean; cover: boolean }) {
  const c = useController();
  const tick = useStore(sourceTick, (t) => t);
  const slides = useMemo(() => sourceSlides(c.sourceText, level), [c.sourceText, level, tick.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const cur = sourceSlideAt(slides, tick.cursor);
  const t0 = hasTitle ? 1 : 0;
  const onTitle = hasTitle && (cur < 0 || (cur === 0 && slides[0]?.pos > tick.cursor));
  return (
    <div className="qw-slides-tab">
      <ol className="qw-slide-list is-text">
        {hasTitle && (
          <li className={`qw-slide-row is-title${onTitle ? ' is-current' : ''}`}>
            <button
              className="qw-slide-go"
              onClick={() => c.sourceView?.goTo(0)}
              title="Slide 1: the title slide (the title, subtitle, authors and date in the front matter)"
            >
              <span className="qw-slide-num">1</span>
              <span className="qw-slide-title">{resolveMetaFields(String(meta?.title ?? ''), meta) || 'Title slide'}</span>
            </button>
          </li>
        )}
        {slides.map((s, i) => (
          <li key={`${i}:${s.pos}`} className={`qw-slide-row${i === cur ? ' is-current' : ''}${s.level && s.level < level ? ' is-section' : ''}`}>
            <button className="qw-slide-go" onClick={() => c.sourceView?.goTo(s.pos)} title={`Slide ${i + 1 + t0}: line ${s.line}`}>
              <span className="qw-slide-num">{i + 1 + t0}</span>
              <span className="qw-slide-title">
                {s.title ? resolveMetaFields(s.title, meta) : <em>{s.rule ? '(no title)' : cover && i === 0 ? 'Cover (title slide)' : '(before the first slide)'}</em>}
                {s.hasNotes && (
                  <span className="qw-slide-notes" title="Has speaker notes">
                    <StickyNote size={11} aria-label="has speaker notes" />
                  </span>
                )}
              </span>
            </button>
          </li>
        ))}
      </ol>
      <p className="qw-small qw-muted">
        A slide starts at a heading (<code>{'#'.repeat(level)} Title</code>) or a <code>---</code> line. Slide pictures show in the Visual editor.
      </p>
    </div>
  );
}

/**
 * Add a slide after slide `cur` (-1: the title slide, so first): an empty heading at the slide level, with the
 * cursor in it. A heading rather than `---`: most slides have a title, and the Slide settings need a heading.
 */
function addSlide(editor: Editor, slides: DeckSlide[], cur: number, level: number) {
  const st = editor.state;
  const at = cur < 0 ? 0 : (slides[cur]?.to ?? st.doc.content.size);
  const tr = st.tr.insert(at, st.schema.nodes.heading.create({ level }));
  editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView());
  editor.view.focus();
}

/** Delete slide `i` with all its text (notes included); the cursor goes to the slide before (or the next). */
function deleteSlide(editor: Editor, slides: DeckSlide[], i: number) {
  const s = slides[i];
  if (!s) return;
  const st = editor.state;
  let tr = st.tr;
  // The document must keep a block: the last slide leaves an empty paragraph.
  if (slides.length === 1 && s.from === 0 && s.to === st.doc.content.size) tr = tr.replaceWith(0, s.to, st.schema.nodes.paragraph.create());
  else tr = tr.delete(s.from, s.to);
  const at = Math.max(0, Math.min(i > 0 ? slides[i - 1].from + 1 : s.from + 1, tr.doc.content.size));
  editor.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(at))).scrollIntoView());
}

/** The + between two slides: a new slide after slide `after` (-1: before the first). */
function InsertGap({ onAdd, title }: { onAdd: () => void; title: string }) {
  return (
    <li className="qw-slide-ins" aria-hidden={false}>
      <button className="qw-slide-ins-btn" onClick={onAdd} title={title} aria-label={title}>
        <Plus size={12} aria-hidden />
      </button>
    </li>
  );
}

function SlideList(props: {
  editor: Editor;
  slides: DeckSlide[];
  cur: number;
  level: number;
  over: number[];
  meta: Record<string, unknown> | undefined;
  hasTitle: boolean;
  cover: boolean;
  thumbs: HTMLElement[];
}) {
  const c = useController();
  const { editor, slides, cur, level, over, meta, hasTitle, cover, thumbs } = props;
  const path = useAppState((s) => s.payload?.path ?? '');
  const first = hasTitle ? 2 : 1;
  const title = hasTitle ? resolveMetaFields(String(meta?.title ?? ''), meta) : null;
  const [drag, setDrag] = useState<number | null>(null);
  const [drop, setDrop] = useState<number | null>(null);
  const [menu, setMenu] = useState<MenuOpen | null>(null);
  const addTitle = `New slide here (a heading ${'#'.repeat(level)}: type its title)`;
  const add = (after: number) => addSlide(editor, slides, after, level);
  const rowMenu = (e: React.MouseEvent, i: number) => {
    e.preventDefault();
    const n = i + (hasTitle ? 2 : 1);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: 'New slide before', run: () => add(i - 1) },
        { label: 'New slide after', run: () => add(i) },
        'sep',
        {
          label: `Delete slide ${n}`,
          hint: 'Del',
          run: () => deleteSlide(editor, slides, i),
        },
      ],
    });
  };
  const end = () => {
    setDrag(null);
    setDrop(null);
  };
  const onDrop = () => {
    if (drag !== null && drop !== null) {
      const tr = moveSlide(editor.state.tr, slides, drag, drop);
      if (tr) editor.view.dispatch(tr.scrollIntoView());
    }
    end();
  };
  const t0 = hasTitle ? 1 : 0;
  return (
    <>
      {menu && <MenuView menu={menu} onClose={() => setMenu(null)} />}
      <ol className="qw-slide-list" onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDrop(null)}>
        {title !== null && (
          <li className={`qw-slide-row is-title${cur === -1 ? ' is-current' : ''}`}>
            <button className="qw-slide-go" onClick={() => showSlide(0)} title="Slide 1: the title slide (from the title, subtitle, authors and date)">
              <span className="qw-slide-num">1</span>
              <span className="qw-slide-card">
                <Thumb sheet={thumbs[0]} />
                <span className="qw-slide-title">{title || 'Title slide'}</span>
              </span>
            </button>
          </li>
        )}
        {!cover && <InsertGap onAdd={() => add(-1)} title={addTitle} />}
        {slides.map((s, i) => {
          const num = i + first;
          const section = s.heading !== null && s.level < level;
          const cls = [
            'qw-slide-row',
            i === cur ? 'is-current' : '',
            section ? 'is-section' : '',
            drag === i ? 'is-dragging' : '',
            drop === i ? 'drop-before' : '',
            drop === slides.length && i === slides.length - 1 ? 'drop-after' : '',
          ].join(' ');
          return (
            <Fragment key={`${i}:${s.from}`}>
              <li
                className={cls}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(num));
                  setDrag(i);
                }}
                onDragOver={(e) => {
                  if (drag === null) return;
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  setDrop(e.clientY > r.top + r.height / 2 ? i + 1 : i);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  onDrop();
                }}
                onDragEnd={end}
                onContextMenu={(e) => rowMenu(e, i)}
              >
                <button
                  className="qw-slide-go"
                  onKeyDown={(e) => {
                    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
                    e.preventDefault();
                    deleteSlide(editor, slides, i);
                  }}
                  onClick={() => (getPagePrefs(path).slideView === 'single' ? showSlide(i + t0) : c.goTo(s.heading ?? s.from))}
                  title={`Slide ${num}: click to show it, drag to move it with all its text`}
                >
                  <span className="qw-slide-num">
                    {num}
                    <GripVertical size={12} className="qw-slide-grip" aria-hidden />
                  </span>
                  <span className="qw-slide-card">
                    <Thumb sheet={thumbs[i + t0]} />
                    <span className="qw-slide-title">
                      {s.title ? resolveMetaFields(s.title, meta) : <em>{s.rule ? '(no title)' : cover && i === 0 ? 'Cover (title slide)' : '(before the first slide)'}</em>}
                      {s.hasNotes && (
                        <span className="qw-slide-notes" title={`Has speaker notes (${s.notesWords} words)`}>
                          <StickyNote size={11} aria-label="has speaker notes" />
                        </span>
                      )}
                      {over.includes(num) && (
                        <span className="qw-slide-over" title="Too long for the slide">
                          long
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              </li>
              <InsertGap onAdd={() => add(i)} title={addTitle} />
            </Fragment>
          );
        })}
      </ol>
    </>
  );
}

// --- the Styles tab's "Current slide" section --------------------------------------------------------------

const TRANSITION_LABEL: Record<string, string> = {
  '': 'Deck default',
  none: 'None',
  fade: 'Fade',
  slide: 'Slide',
  convex: 'Convex',
  concave: 'Concave',
  zoom: 'Zoom',
};

/** The title slide's own controls (they live in the template: `slides: title-slide:`), drawn by the Styles tab. */
export interface TitleSlideControls {
  background: ReactNode;
  image: ReactNode;
  color: ReactNode;
}

const HTML_ONLY = 'HTML slides only: PowerPoint and PDF show the slide plain.';
const TITLE_ONLY = 'Only the title slide can have its own text colour; the others take the deck’s (Slides below).';
const NOT_TITLE = 'Not for the title slide.';

/** One row of the Current slide section: a label and its control; `off` greys it out, with `hint` on hover. */
function Field({ label, off, hint, children }: { label: string; off?: boolean; hint?: string; children: ReactNode }) {
  return (
    <div className={`qw-slide-field${off ? ' is-off' : ''}`} title={hint}>
      <span>{label}</span>
      {children}
    </div>
  );
}

/** The settings of the slide shown, for the Styles tab (decks only); the title slide's come from `title`. */
export function CurrentSlideSettings({ title: titleControls, deckColor }: { title: TitleSlideControls; deckColor: string }) {
  const c = useController();
  const meta = useAppState((s) => s.payload?.meta) as Record<string, unknown> | undefined;
  const path = useAppState((s) => s.payload?.path ?? '');
  const mode = useAppState((s) => s.mode);
  const shown = useStore(shownSlide, (s) => s.k);
  const editor = c.editor;
  useEditorTick(editor);
  if (mode === 'source')
    return (
      <p className="qw-small qw-muted">
        In Source, a slide&apos;s settings are attributes on its heading, as in <code>## Results {'{transition="fade"}'}</code>.
      </p>
    );
  if (!editor) return null;
  const level = deckSlideLevel(meta);
  const cover = deckHasCover(editor.state.doc);
  const hasTitle = meta?.title !== undefined && meta?.title !== null && !cover;
  const slides = deckSlides(editor.state.doc, level);
  const cur = currentSlide(editor, slides, hasTitle, path, shown);
  if (cur === -1 || (cover && cur === 0))
    return (
      <section className="qw-slide-settings" aria-label="Current slide settings">
        <div className="qw-small qw-slide-which">
          Slide 1 <span className="qw-muted"> · {cover ? 'the cover (::: {.cover}), as the title slide' : 'the title slide'}</span>
        </div>
        <Field label="Background colour">{titleControls.background}</Field>
        <Field label="Background image">{titleControls.image}</Field>
        <Field label="Text colour">{titleControls.color}</Field>
        <Field label="Transition" off hint={NOT_TITLE}>
          <select disabled value="">
            <option value="">Deck default</option>
          </select>
        </Field>
        <Field label="Auto-animate" off hint={NOT_TITLE}>
          <input type="checkbox" disabled checked={false} />
        </Field>
        {cover ? (
          <Field label="Speaker notes">
            <button className="qw-btn qw-btn-sm" onClick={focusNotes}>
              {slides[0]?.hasNotes ? `Edit notes (${slides[0].notesWords} words)` : 'Add notes'}
            </button>
          </Field>
        ) : (
          <Field label="Speaker notes" off hint="The title slide has no notes here: they go with the slides after it.">
            <button className="qw-btn qw-btn-sm" disabled>
              Add notes
            </button>
          </Field>
        )}
      </section>
    );
  const slide = slides[cur] ?? null;
  if (!slide) return <p className="qw-muted qw-small">No slides yet: Slide &gt; New slide starts one.</p>;
  const num = cur + (hasTitle ? 2 : 1);
  const head = slide.heading !== null ? editor.state.doc.nodeAt(slide.heading) : null;
  const set = (key: SlideKey, value: string) => {
    const pos = slide.heading;
    const node = pos !== null ? editor.state.doc.nodeAt(pos) : null;
    if (pos === null || !node) return;
    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        pattr: withSlideOption(node, key, value),
      }),
    );
  };
  return (
    <section className="qw-slide-settings" aria-label="Current slide settings">
      <div className="qw-small qw-slide-which">
        Slide {num}
        {slide.title && <span className="qw-muted"> · {resolveMetaFields(slide.title, meta)}</span>}
      </div>
      {!head ? (
        slide.rule ? (
          <p className="qw-small qw-muted">
            This slide starts with <code>---</code> and has no title. To set its options, give it a heading (it can be empty:{' '}
            <code>## {'{background-color="black"}'}</code>).
          </p>
        ) : (
          <p className="qw-small qw-muted">This text comes before the first slide heading.</p>
        )
      ) : (
        <Fields head={head} set={set} deckColor={deckColor} />
      )}
      <Field label="Speaker notes">
        <button className="qw-btn qw-btn-sm" onClick={focusNotes}>
          {slide.hasNotes ? `Edit notes (${slide.notesWords} words)` : 'Add notes'}
        </button>
      </Field>
    </section>
  );
}

/** Copy a picture the user picked into the document's folder (a URL is kept as it is): its path for the text. */
export function addPicture(p: string): Promise<string> {
  return (isLocalPicture(p) ? api.pictureAdd({ path: p }) : Promise.resolve({ src: p })).then((r) => r.src);
}

function Fields({
  head,
  set,
  deckColor,
}: {
  head: NonNullable<ReturnType<Editor['state']['doc']['nodeAt']>>;
  set: (key: SlideKey, value: string) => void;
  deckColor: string;
}) {
  const c = useController();
  const transition = slideOption(head, 'transition');
  const bg = slideOption(head, 'background-color');
  const img = slideOption(head, 'background-image');
  const anim = slideOption(head, 'auto-animate');
  const [imgDraft, setImgDraft] = useState(img);
  useEffect(() => setImgDraft(img), [img]);
  const hexBg = /^#[0-9a-f]{6}$/i.test(bg) ? bg : '#ffffff';
  const choose = () =>
    openFileDialog('image', {
      onFile: (p) =>
        void addPicture(p).then(
          (src) => set('background-image', filePath(src)),
          (e) => c.toast((e as Error).message),
        ),
    });
  return (
    <>
      <Field label="Background colour">
        <input type="color" value={hexBg} onChange={(e) => set('background-color', e.target.value)} aria-label="Background colour" />
        {bg ? (
          <button className="qw-link-btn qw-small" onClick={() => set('background-color', '')}>
            None
          </button>
        ) : (
          <span className="qw-small qw-muted">the deck&apos;s</span>
        )}
      </Field>
      <Field label="Background image">
        <input
          type="text"
          placeholder="None"
          value={imgDraft}
          onChange={(e) => setImgDraft(e.target.value)}
          onBlur={() => imgDraft.trim() !== img && set('background-image', imgDraft.trim())}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          aria-label="Background image (a file beside the document or a URL)"
        />
        <button className="qw-btn qw-btn-sm" onClick={choose}>
          Choose…
        </button>
        {img && (
          <button className="qw-link-btn qw-small" onClick={() => set('background-image', '')}>
            None
          </button>
        )}
      </Field>
      <Field label="Text colour" off hint={TITLE_ONLY}>
        <input type="color" disabled value={/^#[0-9a-f]{6}$/i.test(deckColor) ? deckColor : '#222222'} aria-label="Text colour" />
        <span className="qw-small qw-muted">the deck&apos;s</span>
      </Field>
      <Field label="Transition" hint={HTML_ONLY}>
        <select value={transition} onChange={(e) => set('transition', e.target.value)}>
          {['', ...SLIDE_TRANSITIONS, ...(transition && !(SLIDE_TRANSITIONS as readonly string[]).includes(transition) ? [transition] : [])].map((t) => (
            <option key={t} value={t}>
              {TRANSITION_LABEL[t] ?? t}
            </option>
          ))}
        </select>
      </Field>
      <label
        className="qw-slide-field qw-slide-check"
        title={`Moves matching text and pictures smoothly from the slide before (which needs auto-animate too). ${HTML_ONLY}`}
      >
        <input type="checkbox" checked={anim === 'true'} onChange={(e) => set('auto-animate', e.target.checked ? 'true' : '')} />
        <span>Auto-animate from the slide before</span>
      </label>
    </>
  );
}
