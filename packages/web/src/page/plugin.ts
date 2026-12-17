/**
 * The page-view decoration plugin: page gaps between sheets and section
 * numbers on headings. Decorations only; the document is never changed, so
 * saving is unaffected.
 *
 * Layout is measured from the rendered blocks on idle (debounced; never during
 * a burst of typing) and the resulting page breaks are widget decorations
 * placed before the first block of each page. Between layouts the widgets are
 * mapped through edits so they follow their blocks.
 */
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { tableStore } from '../table/store';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { DocController } from '../editor/controller';
import { Store } from '../state/store';
import { MIN_LINES, listUnits, paginate, type BlockMeasure, type FootnoteRef, type PageBreak } from './paginate';
import { SHEET_GAP_PX } from './css';
import { isSectionHeading, layoutSlides, startsSlide, type Slide, type SlideBlock } from './slides';
import { rectOf } from '../editor/nodeviews/common';
import type { SectionAlign } from '@qwrite/core/types';

export interface PageConfig {
  /** Show page breaks (paged target, breaks on, single column). */
  paging: boolean;
  contentHpx: number;
  /** 0 = no section numbers; otherwise the deepest numbered level. */
  secDepth: number;
  /** A deck: headings at or above this level start a slide (0 = a document, laid out in pages). */
  slideLevel: number;
  /** A deck shows slide numbers. */
  slideNumbers: boolean;
  /** A deck's footer on every slide ('' for none), meta fields resolved. */
  slideFooter: string;
  /** A deck's logo, as a URL the page can load, or null. */
  slideLogo: string | null;
  /** A deck's lists build one item at a time (`incremental: true`). */
  incremental: boolean;
  /** Vertical position of section-divider slides (`#` headings above `slide-level`). */
  sectionAlign: SectionAlign;
  /** A template's header and footer, drawn in every page's margins; null: just the page number. */
  running: Running | null;
}

/** Header and footer text as the template gives it (with `{page}` etc.), and the values of its fields. */
export interface Running {
  header: { left: string; center: string; right: string };
  footer: { left: string; center: string; right: string };
  title: string;
  author: string;
  /** May the user edit them here (the document uses a QWrite template)? */
  editable: boolean;
}

export type RunningSlot = 'left' | 'center' | 'right';
const SLOTS: RunningSlot[] = ['left', 'center', 'right'];
const SLOT_LABEL: Record<RunningSlot, string> = { left: 'Left', center: 'Centre', right: 'Right' };

/** `{page}`, `{pages}`, `{title}`, `{author}` filled in (other braces stay as typed). */
export function resolveRunning(text: string, r: Pick<Running, 'title' | 'author'>, page: number, pages: number): string {
  return text.replace(/\{(page|pages|title|author)\}/g, (_m, f: string) => (f === 'page' ? String(page) : f === 'pages' ? String(pages) : f === 'title' ? r.title : r.author));
}

/**
 * Draw (again) the header or footer placeholder `el` (`data-hf` header|footer, `data-page`): its three slots with
 * the fields filled in, or just the page number when the document has no template header/footer.
 */
export function fillRunning(el: HTMLElement): void {
  const r = pageConfig.get().running;
  const which = el.dataset.hf as 'header' | 'footer';
  const page = Number(el.dataset.page) || 1;
  const pages = Math.max(page, pageLayout.get().pages);
  const quiet = !!r && !!pageLayout.get().quiet?.includes(page);
  const sig = r ? JSON.stringify([r[which], r.title, r.author, r.editable, page, pages, quiet]) : `n${page}`;
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  el.replaceChildren();
  const extra = el.dataset.extra ? ` ${el.dataset.extra}` : '';
  // The cover page and the imprint page have none (as exported).
  if (quiet) {
    el.className = `qw-hf qw-hf-${which} is-quiet${extra}`;
    return;
  }
  if (!r) {
    el.className = `qw-hf qw-hf-plain${extra}`;
    if (which === 'footer') {
      const num = document.createElement('span');
      num.className = 'qw-pgb-num';
      num.textContent = String(page);
      el.appendChild(num);
    }
    return;
  }
  const has = SLOTS.some((k) => r[which][k]);
  el.className = `qw-hf qw-hf-${which}${has ? '' : ' is-empty'}${r.editable ? ' is-editable' : ''}${extra}`;
  for (const k of SLOTS) {
    const span = document.createElement('span');
    span.className = `qw-hf-slot qw-hf-${k}`;
    span.dataset.hf = which;
    span.dataset.slot = k;
    span.dataset.label = `${which === 'header' ? 'Header' : 'Footer'} · ${SLOT_LABEL[k]}`;
    span.textContent = resolveRunning(r[which][k], r, page, pages);
    if (r.editable) span.title = `${span.dataset.label}: click to edit (the document's styles; every page)`;
    el.appendChild(span);
  }
}

/** A header or footer placeholder for page `page`, filled in now. */
export function runningDom(which: 'header' | 'footer', page: number): HTMLElement {
  const el = document.createElement('div');
  el.dataset.hf = which;
  el.dataset.page = String(page);
  fillRunning(el);
  return el;
}

/** Fill in every header and footer under `root` again (the text, a field or the page count changed). */
export function refreshRunning(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>('div[data-hf]').forEach(fillRunning);
}

export const pageConfig = new Store<PageConfig>({ paging: false, contentHpx: 0, secDepth: 0, slideLevel: 0, slideNumbers: false, slideFooter: '', slideLogo: null, incremental: false, sectionAlign: 'middle', running: null });

const classesOf = (n: PMNode): string[] => (((n.attrs.pattr as [string, string[], unknown] | undefined)?.[1] ?? []) as string[]);

/**
 * Build steps of one slide's blocks, as Reveal.js shows them: a `::: {.fragment}` div is a step, and in
 * `::: {.incremental}` (or a deck with `incremental: true`, unless `.nonincremental`) each item of a list is
 * one. Returns [position, step] for each node that appears on a click, in order.
 */
export function slideSteps(nodes: Array<{ node: PMNode; pos: number }>, incremental: boolean): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  let step = 0;
  const walk = (node: PMNode, pos: number, inc: boolean) => {
    const name = node.type.name;
    if (name === 'div' || name === 'callout') {
      const cls = classesOf(node);
      if (cls.includes('notes')) return;
      if (cls.includes('fragment')) out.push([pos, pos + node.nodeSize, ++step]);
      const nextInc = cls.includes('nonincremental') ? false : cls.includes('incremental') ? true : inc;
      node.forEach((child, off) => walk(child, pos + 1 + off, nextInc));
      return;
    }
    if ((name === 'bulletList' || name === 'orderedList') && inc) {
      node.forEach((li, off) => {
        out.push([pos + 1 + off, pos + 1 + off + li.nodeSize, ++step]);
      });
      return;
    }
  };
  for (const { node, pos } of nodes) walk(node, pos, incremental);
  return out;
}

export interface PageLayout {
  pages: number;
  /** Slides (1-based) whose content is too tall for the sheet (a deck only). */
  over?: number[];
  /** Document positions where every page after the first starts: a block's start, or a position inside a split paragraph. */
  starts: number[];
  /** Pages (1-based) drawn with no header or footer: the cover's and the imprint's. */
  quiet?: number[];
  /** Footnote indices (0-based) placed at the bottom of the last page. */
  lastFootnotes?: number[];
}

export const pageLayout = new Store<PageLayout>({ pages: 1, starts: [] });

/** Page (1-based) on which document position `pos` lies (a block start gives the page the block starts on). */
export function pageAt(layout: PageLayout, blockStart: number): number {
  let n = 1;
  for (const s of layout.starts) if (s <= blockStart) n++;
  return n;
}

interface PState {
  breaks: DecorationSet;
  nums: DecorationSet;
  all: DecorationSet;
  sig: string;
}

export const pageKey = new PluginKey<PState>('qwPage');

type Msg = { breaks: DecorationSet; sig: string } | { nums: DecorationSet };

/** A block already at the top of a page is pulled back only if it fits with this much to spare (about one line). */
const STICKY_SLACK_PX = 28;
/** Wait for typing to pause this long before re-paginating, so the caret's paragraph does not jump mid-word. */
const EDIT_DEBOUNCE_MS = 500;

const PAGEBREAK_RE = /^\{\{<\s*pagebreak\s*>\}\}$/;

export function isPageBreakBlock(node: PMNode): boolean {
  if (node.type.name === 'pageBreak') return true;
  if (node.type.name !== 'paragraph' || node.childCount !== 1) return false;
  const c = node.firstChild!;
  return c.type.name === 'shortcode' && PAGEBREAK_RE.test(String(c.attrs.text ?? '').trim());
}

function numberDecorations(c: DocController, doc: PMNode, depth: number): DecorationSet {
  if (!depth) return DecorationSet.empty;
  const out: Decoration[] = [];
  for (const h of c.store.get().derived.outline) {
    if (!h.number || h.level > depth) continue;
    const n = h.pos < doc.content.size ? doc.nodeAt(h.pos) : null;
    if (n && n.type.name === 'heading') out.push(Decoration.node(h.pos, h.pos + n.nodeSize, { 'data-secnum': h.number }));
  }
  return DecorationSet.create(doc, out);
}

/** Height reserved for the footnote separator rule + top spacing on any page with footnotes, in px. */
const FN_RULE_H_PX = 16;

export interface PageFootnoteItem {
  id: number;
  pos: number;
  el: HTMLElement;
}

function buildFootnotesDom(fns: PageFootnoteItem[], onClick: (pos: number, el: HTMLElement) => void): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'qw-pgb-fns';
  for (const f of fns) {
    const clone = f.el.cloneNode(true) as HTMLElement;
    clone.addEventListener('mousedown', (e) => e.preventDefault());
    clone.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(f.pos, clone);
    });
    wrap.appendChild(clone);
  }
  return wrap;
}

/** The DOM of one page gap: optional footnotes + bottom margin + footer of the page above, gap, top margin of the next. */
export function breakDom(page: number, fill: number, fnH = 0, fns: PageFootnoteItem[] = [], onFnClick?: (pos: number, el: HTMLElement) => void): HTMLElement {
  const el = document.createElement('div');
  el.className = 'qw-pgbreak';
  el.contentEditable = 'false';
  el.dataset.sig = `${page}:${Math.round(fill)}:${Math.round(fnH)}`;
  el.style.setProperty('--fill', `${fill.toFixed(1)}px`);
  if (fnH > 0) el.style.setProperty('--fnh', `${fnH.toFixed(1)}px`);
  el.style.setProperty('--gap', `${SHEET_GAP_PX}px`);
  const end = document.createElement('div');
  end.className = 'qw-pgb-end';
  if (fns.length && onFnClick) end.appendChild(buildFootnotesDom(fns, onFnClick));
  end.appendChild(runningDom('footer', page));
  const gap = document.createElement('div');
  gap.className = 'qw-pgb-gap';
  const top = document.createElement('div');
  top.className = 'qw-pgb-top';
  top.appendChild(runningDom('header', page + 1));
  el.append(end, gap, top);
  return el;
}

/** Attributes of the list item that starts a page: it is padded down by the break stack, which CSS draws (page.css). */
export function liBreakAttrs(page: number, fill: number, gap: number, off: number, fnH = 0): Record<string, string> {
  return {
    class: 'qw-li-brk',
    'data-pgnum': String(page),
    style: [
      `--fill:${fill.toFixed(1)}px`,
      `--fnh:${fnH.toFixed(1)}px`,
      `--gap:${SHEET_GAP_PX}px`,
      `--lig:${gap.toFixed(1)}px`,
      `--lioff:${off.toFixed(1)}px`,
    ].join(';'),
  };
}

/** Attributes of a table row that starts a new page: its cells are padded down by the break stack + optional repeated header height (page.css). */
export function trBreakAttrs(page: number, fill: number, off: number, fnH = 0, repH = 0): Record<string, string> {
  return {
    class: 'qw-tr-brk',
    'data-pgnum': String(page),
    style: [
      `--fill:${fill.toFixed(1)}px`,
      `--fnh:${fnH.toFixed(1)}px`,
      `--gap:${SHEET_GAP_PX}px`,
      `--troff:${off.toFixed(1)}px`,
      `--rep-h:${repH.toFixed(1)}px`,
    ].join(';'),
  };
}

const isNotes = (n: PMNode) => n.type.name === 'div' && classesOf(n).includes('notes');

/**
 * The DOM between two slides, or part of it: `end` closes a slide (its empty space, bottom margin and number,
 * and how much it is too long), `start` opens the next (the gap between sheets and its top margin). Speaker
 * notes at the end of a slide sit between the two, under the sheet.
 */
export function slideBreakDom(part: 'both' | 'end' | 'start', num: number, fill: number, over: number, numbered: boolean, marks: { footer: string; logo: string | null } = { footer: '', logo: null }, topFill = 0): HTMLElement {
  const el = document.createElement('div');
  el.className = `qw-pgbreak qw-sl-brk qw-sl-${part}`;
  el.contentEditable = 'false';
  el.style.setProperty('--fill', `${fill.toFixed(1)}px`);
  el.style.setProperty('--gap', `${SHEET_GAP_PX}px`);
  if (part !== 'end' && topFill > 0.5) el.style.setProperty('--top-fill', `${topFill.toFixed(1)}px`);
  if (part !== 'start') {
    const end = document.createElement('div');
    end.className = 'qw-pgb-end';
    if (numbered && num > 0) {
      const n = document.createElement('span');
      n.className = 'qw-pgb-num qw-sl-num';
      n.textContent = String(num);
      end.appendChild(n);
    }
    if (marks.footer) {
      const f = document.createElement('span');
      f.className = 'qw-sl-footer';
      f.textContent = marks.footer;
      end.appendChild(f);
    }
    if (marks.logo) {
      const img = document.createElement('img');
      img.className = 'qw-sl-logo';
      img.src = marks.logo;
      img.alt = '';
      end.appendChild(img);
    }
    if (over > 0.5) {
      // The part of the slide's content below the bottom edge of the sheet, shaded, with a note.
      // The slide's edge is a red line; below it (off the slide) the desk shows through the overflowing text.
      const o = document.createElement('div');
      o.className = 'qw-sl-over';
      o.title = 'Too long for the slide';
      o.style.setProperty('--over', `${over.toFixed(1)}px`);
      end.appendChild(o);
    }
    el.appendChild(end);
  }
  if (part !== 'end') {
    const gap = document.createElement('div');
    gap.className = 'qw-pgb-gap';
    const top = document.createElement('div');
    top.className = 'qw-pgb-top';
    el.append(gap, top);
  }
  return el;
}

interface LineBox {
  /** Client coordinates at measuring time: top/bottom of the line's text, left edge of its first text. */
  top: number;
  bottom: number;
  left: number;
}

/**
 * The text lines of a paragraph, in client coordinates, skipping page-break widgets already inside it.
 * Lines are found from the rectangles of its text nodes (one per line fragment), clustered by height.
 */
function textLines(el: HTMLElement): LineBox[] {
  const out: LineBox[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => ((n.parentElement?.closest('.qw-pgbreak') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)),
  });
  const range = document.createRange();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.nodeValue) continue;
    range.selectNodeContents(n);
    for (const r of Array.from(range.getClientRects())) {
      if (r.height <= 0 || r.width <= 0) continue;
      const mid = (r.top + r.bottom) / 2;
      const last = out[out.length - 1];
      if (last && mid <= last.bottom) {
        last.top = Math.min(last.top, r.top);
        last.bottom = Math.max(last.bottom, r.bottom);
        last.left = Math.min(last.left, r.left);
      } else out.push({ top: r.top, bottom: r.bottom, left: r.left });
    }
  }
  return out;
}

function zoomOf(article: Element): number {
  const w = parseFloat(getComputedStyle(article).width);
  const r = article.getBoundingClientRect().width;
  return w > 0 && r > 0 ? r / w : 1;
}

export function pagePlugin(c: DocController): Plugin<PState> {
  return new Plugin<PState>({
    key: pageKey,
    state: {
      init: (_, state) => {
        const nums = numberDecorations(c, state.doc, pageConfig.get().secDepth);
        return { breaks: DecorationSet.empty, nums, all: nums, sig: '' };
      },
      apply(tr, st) {
        const msg = tr.getMeta(pageKey) as Msg | undefined;
        let { breaks, nums, sig } = st;
        if (tr.docChanged) {
          breaks = breaks.map(tr.mapping, tr.doc);
          nums = nums.map(tr.mapping, tr.doc);
        }
        if (!msg && !tr.docChanged) return st;
        if (msg && 'breaks' in msg) {
          breaks = msg.breaks;
          sig = msg.sig;
        }
        if (msg && 'nums' in msg) nums = msg.nums;
        const all = breaks === DecorationSet.empty ? nums : nums === DecorationSet.empty ? breaks : breaks.add(tr.doc, nums.find());
        return { breaks, nums, all, sig };
      },
    },
    props: {
      decorations: (state) => pageKey.getState(state)?.all ?? DecorationSet.empty,
    },
    view(view) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let idle: number | undefined;
      let destroyed = false;
      let lastOutline = c.store.get().derived.outline;
      let lastFootnotes = c.store.get().derived.footnotes;
      let lastDepth = pageConfig.get().secDepth;
      let lastPaging = pageConfig.get().paging;
      let lastContentH = pageConfig.get().contentHpx;
      let lastLevel = pageConfig.get().slideLevel;
      let lastNums = '';
      let lastSize = 0;
      let observed: Element | null = null;

      const send = (m: Msg) => {
        if (destroyed) return;
        view.dispatch(view.state.tr.setMeta(pageKey, m).setMeta('addToHistory', false));
      };
      const refreshNums = () => send({ nums: numberDecorations(c, view.state.doc, pageConfig.get().secDepth) });

      const schedule = (delay = 220) => {
        clearTimeout(timer);
        if (idle !== undefined) (window as any).cancelIdleCallback?.(idle);
        timer = setTimeout(() => {
          const ric = (window as any).requestIdleCallback as undefined | ((cb: () => void, o: { timeout: number }) => number);
          if (ric) idle = ric(() => run(), { timeout: 600 });
          else run();
        }, delay);
      };

      // Breaks inside reference lists (end of page, or an in-flow `::: {#refs}` block) and overlays (footnotes, repeated table headers) are plain DOM, not decorations.
      const clearRefs = (article: Element | null) => {
        const list = article?.querySelectorAll('.qw-references .qw-pgbreak, .qw-refs-block .qw-pgbreak, .qw-footnotes .qw-pgbreak, .qw-fn-overlay, .qw-tr-head-overlay');
        if (list?.length) list.forEach((e) => e.remove());
      };

      const run = () => {
        if (destroyed || !view.dom.isConnected) return;
        // A table border is being dragged: measure once it is dropped.
        if (tableStore.get().resizing) return schedule(250);
        const cfg = pageConfig.get();
        const article = view.dom.closest('.qw-page');
        if (!article || !(article as HTMLElement).offsetWidth) return;
        if (observed !== article) {
          if (observed) ro.unobserve(observed);
          ro.observe(article);
          observed = article;
        }
        if (!cfg.paging || cfg.contentHpx <= 0) {
          if (pageKey.getState(view.state)?.sig) send({ breaks: DecorationSet.empty, sig: '' });
          clearRefs(article);
          (article as HTMLElement).style.removeProperty('--pv-trail');
          (article as HTMLElement).style.removeProperty('--pv-last-fnh');
          if (pageLayout.get().pages !== 1 || pageLayout.get().starts.length || pageLayout.get().lastFootnotes?.length) pageLayout.set({ pages: 1, starts: [] });
          return;
        }
        if (cfg.slideLevel > 0) return runSlides(article as HTMLElement, cfg);
        const z = zoomOf(article);
        const doc = view.state.doc;
        clearRefs(article);
        const viewDomRect = view.dom.getBoundingClientRect();
        const articleRect = article.getBoundingClientRect();
        const articlePadTop = parseFloat(getComputedStyle(article).paddingTop) || 0;
        // Measure paged footnotes from the hidden FootnotesSection (at exact sheet text width and font size).
        const fnByPos = new Map<number, { id: number; h: number; pos: number; el: HTMLElement }>();
        const fnById = new Map<number, PageFootnoteItem>();
        const fnSrc = article.querySelector('.qw-footnotes.is-paged-src');
        if (fnSrc) {
          for (const fel of Array.from(fnSrc.querySelectorAll<HTMLElement>('.qw-fn-item'))) {
            const id = Number(fel.dataset.fnIdx);
            const pos = Number(fel.dataset.fnPos);
            if (!Number.isFinite(id) || !Number.isFinite(pos)) continue;
            const fr = fel.getBoundingClientRect();
            const fmb = Math.max(0, parseFloat(getComputedStyle(fel).marginBottom) || 0);
            const h = fr.height / z + fmb;
            fnByPos.set(pos, { id, h, pos, el: fel });
            fnById.set(id, { id, pos, el: fel });
          }
        }
        const collectFns = (node: PMNode, offset: number, ls?: LineBox[], el?: HTMLElement): FootnoteRef[] | undefined => {
          if (!fnByPos.size) return undefined;
          const out: FootnoteRef[] = [];
          const domSups = ls && el ? Array.from(el.querySelectorAll<HTMLElement>('.qw-footnote')) : null;
          let supIdx = 0;
          node.descendants((child, rel) => {
            if (child.type.name !== 'footnote') return;
            const f = fnByPos.get(offset + 1 + rel);
            let line: number | undefined;
            if (ls && domSups && supIdx < domSups.length) {
              const sr = domSups[supIdx].getBoundingClientRect();
              const mid = (sr.top + sr.bottom) / 2;
              let best = 0;
              let bestDist = Infinity;
              for (let k = 0; k < ls.length; k++) {
                const lmid = (ls[k].top + ls[k].bottom) / 2;
                const d = Math.abs(mid - lmid);
                if (d < bestDist) {
                  bestDist = d;
                  best = k;
                }
              }
              line = best;
            }
            supIdx++;
            if (f) out.push(line !== undefined ? { id: f.id, h: f.h, line } : { id: f.id, h: f.h });
          });
          return out.length ? out : undefined;
        };
        const blocks: BlockMeasure[] = [];
        // Per measured unit: the document offset of a top-level block (break = widget decoration),
        // or an element inside a reference list (break = DOM inserted before it).
        const targets: Array<number | HTMLElement> = [];
        const mbs: number[] = [];
        // Splittable paragraphs, by measured-unit index: where their lines start (client coordinates now).
        const lineInfo = new Map<number, { offset: number; node: PMNode; boxes: LineBox[] }>();
        // Items of top-level lists after the first, by measured-unit index: the break is a node decoration on the <li>.
        const liAt = new Map<number, { from: number; to: number; gap: number; off: number }>();
        // Rows of top-level tables after the first, by measured-unit index: the break is a node decoration on the <tr>.
        const trAt = new Map<number, { from: number; to: number; off: number; repH: number; tableEl: HTMLTableElement | null; headRow: HTMLElement | null }>();
        let prevEl: HTMLElement | null = null;
        let prevMb = 0;
        let prevBottom = 0;
        doc.forEach((node, offset) => {
          const el = view.nodeDOM(offset) as HTMLElement | null;
          if (!el || el.nodeType !== 1) return;
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          // The space above a reference list is its heading's (the margins collapse through the node view).
          const head = node.type.name === 'refsBlock' ? el.querySelector('.qw-refs-head') : null;
          const mt = Math.max(0, parseFloat((head ? getComputedStyle(head) : cs).marginTop) || 0);
          const mb = Math.max(0, parseFloat(cs.marginBottom) || 0);
          let gap = prevEl ? Math.max(prevMb, mt) : 0;
          if (prevEl) {
            // Other widgets between the two blocks (redlines) take up room too.
            for (let s = el.previousElementSibling; s && s !== prevEl; s = s.previousElementSibling) {
              if (!s.classList.contains('qw-pgbreak')) gap += s.getBoundingClientRect().height / z;
            }
          }
          // An in-flow reference list (`::: {#refs}`) is paginated per entry, like the end-of-page one.
          const entries = node.type.name === 'refsBlock' ? Array.from(el.querySelectorAll<HTMLElement>('.csl-entry')) : [];
          // A top-level table with >= 3 rows and no rowspans is paginated per row so long tables split cleanly across pages.
          let tblNode: PMNode | null = null;
          let tblOff = 0;
          let trs: HTMLElement[] = [];
          if (node.type.name === 'qwTable') {
            let childPos = offset + 1;
            node.forEach((ch) => {
              if (ch.type.name === 'table') {
                tblNode = ch;
                tblOff = childPos;
              }
              childPos += ch.nodeSize;
            });
            if (tblNode && (tblNode as PMNode).childCount > 2) {
              let hasRowspan = false;
              (tblNode as PMNode).forEach((row) => {
                row.forEach((cell) => {
                  if ((Number(cell.attrs.rowspan) || 1) > 1) hasRowspan = true;
                });
              });
              if (!hasRowspan) {
                const found = Array.from(el.querySelectorAll<HTMLElement>('tbody > tr'));
                if (found.length === (tblNode as PMNode).childCount) trs = found;
              }
            }
          }
          if (entries.length > 1) {
            entries.forEach((en, i) => {
              const er = en.getBoundingClientRect();
              const last = i === entries.length - 1;
              const top = i === 0 ? r.top : er.top;
              const bottom = last ? r.bottom : er.bottom;
              const ecs = getComputedStyle(en);
              blocks.push({ h: (bottom - top) / z, gapBefore: i === 0 ? gap : Math.max(0, (er.top - prevBottom) / z), keepWithNext: false });
              targets.push(i === 0 ? offset : en);
              mbs.push(last ? mb : Math.max(0, parseFloat(ecs.marginBottom) || 0));
              prevBottom = bottom;
            });
          } else if (tblNode && trs.length > 2) {
            const trRects = trs.map((tr) => tr.getBoundingClientRect());
            // Row 0 never carries qw-tr-brk; use its first cell's paddingTop as the natural top cell padding.
            const baseCell = trs[0].firstElementChild as HTMLElement | null;
            const normalPt = baseCell ? parseFloat(getComputedStyle(baseCell).paddingTop) || 0 : 0;
            const naturalH = trs.map((tr, k) => {
              let h = trRects[k].height / z;
              if (k > 0 && tr.classList.contains('qw-tr-brk') && tr.firstElementChild) {
                const cellPt = parseFloat(getComputedStyle(tr.firstElementChild).paddingTop) || 0;
                h = Math.max(1, h - Math.max(0, cellPt - normalPt));
              }
              return h;
            });
            // Caption + table wrapper space above row 0 is charged to row 0 (kept with row 1).
            const topExtra = Math.max(0, (trRects[0].top - r.top) / z);
            const botExtra = Math.max(0, (r.bottom - trRects[trs.length - 1].bottom) / z);
            const isHeaderRow = trs[0].children.length > 0 && Array.from(trs[0].children).every((ch) => ch.tagName === 'TH');
            const repH = isHeaderRow ? naturalH[0] : 0;
            const tableEl = el.querySelector<HTMLTableElement>('table');
            let rowOff = tblOff + 1;
            (tblNode as PMNode).forEach((rowNode, _o, k) => {
              const last = k === trs.length - 1;
              const h = naturalH[k] + (k === 0 ? topExtra : 0) + (last ? botExtra : 0);
              const fns = collectFns(rowNode, rowOff);
              blocks.push({
                h,
                gapBefore: k === 0 ? gap : 0,
                keepWithNext: k === 0,
                ...(k > 0 && repH > 0 ? { repeatHeadH: repH } : {}),
                ...(fns ? { footnotes: fns } : {}),
              });
              targets.push(k === 0 ? offset : rowOff);
              if (k > 0) trAt.set(blocks.length - 1, { from: rowOff, to: rowOff + rowNode.nodeSize, off: (trRects[k].left - viewDomRect.left) / z, repH, tableEl, headRow: isHeaderRow ? trs[0] : null });
              mbs.push(last ? mb : 0);
              rowOff += rowNode.nodeSize;
            });
            prevBottom = r.bottom;
          } else if (
            (node.type.name === 'bulletList' || node.type.name === 'orderedList') &&
            node.childCount > 1 &&
            Array.from(el.children).filter((x) => x.tagName === 'LI').length === node.childCount
          ) {
            // Each item of a list is a unit, so a break can fall between two items. (Items of lists nested in
            // items, and lists in blockquotes, are not separate units: they stay whole.)
            const lis = Array.from(el.children).filter((x) => x.tagName === 'LI') as HTMLElement[];
            // A break already drawn above an item (class qw-li-brk: padding-top and a negative margin-top that
            // cancels the gap above it) is taken out, so boxes are in "natural" flow without the page gaps.
            const rects = lis.map((li) => li.getBoundingClientRect());
            const styles = lis.map((li) => getComputedStyle(li));
            const pad = styles.map((s) => Math.max(0, parseFloat(s.paddingTop) || 0));
            const lig = styles.map((s) => Math.max(0, -(parseFloat(s.marginTop) || 0)));
            const boxes: Array<{ top: number; bottom: number }> = [];
            let y = 0;
            rects.forEach((q, k) => {
              const top = k === 0 ? 0 : y + Math.max(0, (q.top - rects[k - 1].bottom) / z) + lig[k];
              const bottom = k === 0 ? (q.bottom - r.top) / z - pad[0] : top + q.height / z - pad[k];
              boxes.push({ top, bottom });
              y = bottom;
            });
            const listBottom = y + (r.bottom - rects[rects.length - 1].bottom) / z;
            const units = listUnits({ top: 0, bottom: listBottom }, boxes, gap);
            let childOff = offset + 1;
            node.forEach((child, _o, k) => {
              const u = units[k];
              const fns = collectFns(child, childOff);
              blocks.push(fns ? { ...u, footnotes: fns } : u);
              targets.push(k === 0 ? offset : childOff);
              if (k > 0) liAt.set(blocks.length - 1, { from: childOff, to: childOff + child.nodeSize, gap: u.gapBefore, off: (rects[k].left - viewDomRect.left) / z });
              mbs.push(k === lis.length - 1 ? mb : Math.max(0, parseFloat(styles[k].marginBottom) || 0));
              childOff += child.nodeSize;
            });
            prevBottom = r.bottom;
          } else {
            const pgb = isPageBreakBlock(node);
            // Page breaks already placed inside this paragraph (it was split) take up room: leave them out.
            const inner = Array.from(el.querySelectorAll<HTMLElement>(':scope .qw-pgbreak')).map((w) => w.getBoundingClientRect());
            const innerH = inner.reduce((a, w) => a + w.height, 0);
            const blockH = (r.height - innerH) / z;
            const m: BlockMeasure = { h: blockH, gapBefore: gap, keepWithNext: node.type.name === 'heading', breakAfter: pgb };
            // Skip expensive TreeWalker + Range.getClientRects() on short paragraphs that cannot reach 2 * MIN_LINES.
            const lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 14) * 1.2;
            let ls: LineBox[] | undefined;
            if (node.type.name === 'paragraph' && !pgb && blockH >= lh * (2 * MIN_LINES - 0.6)) {
              const found = textLines(el);
              if (found.length >= 2 * MIN_LINES) {
                ls = found;
                // Client y -> px from the block top with the inner breaks taken out.
                const at = (yc: number) => (yc - r.top - inner.reduce((a, w) => a + (w.bottom <= yc + 0.5 ? w.height : 0), 0)) / z;
                const mids = ls.map((l) => at((l.top + l.bottom) / 2));
                // Line boxes meet halfway between neighbouring lines' text; the first starts at 0, the last ends at h.
                m.lines = mids.map((c, k) => ({ top: k === 0 ? 0 : (mids[k - 1] + c) / 2, bottom: k === mids.length - 1 ? m.h : (c + mids[k + 1]) / 2 }));
                lineInfo.set(blocks.length, { offset, node, boxes: ls });
              }
            }
            const fns = collectFns(node, offset, ls, el);
            if (fns) m.footnotes = fns;
            blocks.push(m);
            targets.push(offset);
            mbs.push(mb);
            prevBottom = r.bottom;
          }
          prevEl = el;
          prevMb = mb;
        });
        // The generated reference list (and non-paged footnotes, if any) continue the flow after the editor.
        for (const refs of Array.from(article.querySelectorAll('.qw-references, .qw-footnotes:not(.is-paged-src)'))) {
          const items = Array.from(refs.querySelectorAll<HTMLElement>(':scope > h2, :scope > .qw-refs-head, .csl-entry, .qw-fn-item'));
          for (const el of items) {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            const gap = prevEl ? Math.max(0, (r.top - prevBottom) / z) : 0;
            blocks.push({ h: r.height / z, gapBefore: gap, keepWithNext: /^H\d$/.test(el.tagName) });
            mbs.push(Math.max(0, parseFloat(cs.marginBottom) || 0));
            prevEl = el;
            prevBottom = r.bottom;
            targets.push(el);
          }
        }
        // Space above the editor (title block, table of contents) uses up page 1.
        const startY = Math.max(0, (viewDomRect.top - articleRect.top) / z - articlePadTop);
        // Blocks that started a page last time (positions mapped through edits) get hysteresis.
        const prevBreaks = pageKey.getState(view.state)?.breaks.find() ?? [];
        const prevAt = new Set(prevBreaks.map((d) => d.from));
        const sticky = new Set<number>();
        targets.forEach((t, i) => {
          if (typeof t === 'number' && prevAt.has(t)) sticky.add(i);
        });
        const pg = paginate(blocks, cfg.contentHpx, startY, { sticky, slack: STICKY_SLACK_PX, fnRuleH: FN_RULE_H_PX });
        // A split paragraph's break goes at the document position where its first line on the new page starts.
        const splitPos = new Map<PageBreak, number>();
        for (const b of pg.breaks) {
          if (b.line === undefined) continue;
          const info = lineInfo.get(b.index);
          const box = info?.boxes[b.line];
          if (!info || !box) continue;
          const hit = view.posAtCoords({ left: box.left + 1, top: (box.top + box.bottom) / 2 });
          const lo = info.offset + 1;
          const hi = info.offset + info.node.nodeSize - 1;
          if (hit && hit.pos > lo && hit.pos < hi) splitPos.set(b, hit.pos);
        }
        // A split whose line could not be located is dropped (the paragraph then simply runs on).
        const pmBreaks = pg.breaks.filter((b) => typeof targets[b.index] === 'number' && (b.line === undefined || splitPos.has(b)));
        const refBreaks = pg.breaks.filter((b) => typeof targets[b.index] !== 'number');
        const offsetOf = (b: PageBreak) => splitPos.get(b) ?? (targets[b.index] as number);
        // The margin above a list item or table row is not subtracted from fill.
        const fillOf = (b: PageBreak) => Math.max(0, b.fill - (b.line !== undefined || liAt.has(b.index) || trAt.has(b.index) ? 0 : (mbs[b.index - 1] ?? 0)));
        const fnItemsOf = (b: PageBreak): PageFootnoteItem[] => (b.footnotes ?? []).map((id) => fnById.get(id)).filter((x): x is PageFootnoteItem => !!x);
        const onFnClick = (pos: number, el: HTMLElement) => c.openPopover({ kind: 'footnote', pos, rect: rectOf(el) });
        const sig = pmBreaks
          .map((b) => {
            const fnSig = b.footnotes?.length ? `f${b.footnotes.join(',')}:${Math.round(b.fnH ?? 0)}` : '';
            const kind = liAt.has(b.index) ? `i${Math.round(liAt.get(b.index)!.off)}` : trAt.has(b.index) ? `r${Math.round(trAt.get(b.index)!.off)}` : '';
            return `${offsetOf(b)}:${b.page}:${Math.round(fillOf(b))}${kind}${fnSig}`;
          })
          .join('|');
        // Also when a break was lost in mapping (a node replaced whole, such as a div whose attributes
        // changed, takes the break at its end with it) though the computed breaks are the same.
        const kept = pageKey.getState(view.state)?.breaks.find().length ?? 0;
        if (sig !== (pageKey.getState(view.state)?.sig ?? '') || kept !== pmBreaks.length) {
          const decos = pmBreaks.map((b) => {
            const fill = fillOf(b);
            const fnH = b.fnH ?? 0;
            const li = liAt.get(b.index);
            if (li) return Decoration.node(li.from, li.to, liBreakAttrs(b.page, fill, li.gap, li.off, fnH), { key: `pgli${b.page}` });
            const tr = trAt.get(b.index);
            if (tr) return Decoration.node(tr.from, tr.to, trBreakAttrs(b.page, fill, tr.off, fnH, tr.repH), { key: `pgtr${b.page}` });
            const fns = fnItemsOf(b);
            return Decoration.widget(offsetOf(b), () => breakDom(b.page, fill, fnH, fns, onFnClick), {
              side: -1,
              key: `pg${b.page}:${Math.round(fill)}:${Math.round(fnH)}:${(b.footnotes ?? []).join(',')}`,
              ignoreSelection: true,
              stopEvent: () => true,
            });
          });
          send({ breaks: DecorationSet.create(doc, decos), sig });
        }
        // If a list-item or table-row break has footnotes on its page, place them in a positioned overlay over that break's reserved fnH band.
        for (const b of pmBreaks) {
          if ((!liAt.has(b.index) && !trAt.has(b.index)) || !b.footnotes?.length || !b.fnH) continue;
          const fns = fnItemsOf(b);
          if (!fns.length) continue;
          const pos = liAt.get(b.index)?.from ?? trAt.get(b.index)?.from;
          const nodeEl = pos !== undefined ? (view.nodeDOM(pos) as HTMLElement | null) : null;
          if (!nodeEl) continue;
          const nr = nodeEl.getBoundingClientRect();
          const ar = article.getBoundingClientRect();
          const fill = fillOf(b);
          const ov = buildFootnotesDom(fns, onFnClick);
          ov.classList.add('qw-fn-overlay');
          ov.style.top = `${((nr.top - ar.top) / z + fill).toFixed(1)}px`;
          article.appendChild(ov);
        }
        // Render repeated table header overlays at the top of continuation pages (as Word and Typst do).
        const artCs = getComputedStyle(article);
        const artMt = parseFloat(artCs.paddingTop) || 0;
        const artMb = (cfg.contentHpx > 0 ? parseFloat(artCs.minHeight) - cfg.contentHpx - artMt : 0) || artMt;
        for (const b of pmBreaks) {
          const tr = trAt.get(b.index);
          if (!tr || !tr.repH || !tr.tableEl || !tr.headRow) continue;
          const rowEl = view.nodeDOM(tr.from) as HTMLElement | null;
          if (!rowEl) continue;
          const rr = rowEl.getBoundingClientRect();
          const trTbl = tr.tableEl.getBoundingClientRect();
          const ar = article.getBoundingClientRect();
          const fill = fillOf(b);
          const fnH = b.fnH ?? 0;
          const ov = document.createElement('div');
          ov.className = 'qw-tr-head-overlay';
          ov.contentEditable = 'false';
          ov.setAttribute('aria-hidden', 'true');
          ov.style.top = `${((rr.top - ar.top) / z + fill + fnH + artMb + SHEET_GAP_PX + artMt).toFixed(1)}px`;
          ov.style.left = `${((trTbl.left - ar.left) / z).toFixed(1)}px`;
          ov.style.width = `${(trTbl.width / z).toFixed(1)}px`;
          const tblClone = document.createElement('table');
          if (tr.tableEl.getAttribute('style')) tblClone.setAttribute('style', tr.tableEl.getAttribute('style')!);
          const colgroup = tr.tableEl.querySelector('colgroup');
          if (colgroup) tblClone.appendChild(colgroup.cloneNode(true));
          const tbody = document.createElement('tbody');
          const rowClone = tr.headRow.cloneNode(true) as HTMLElement;
          rowClone.querySelectorAll('.selectedCell').forEach((c) => c.classList.remove('selectedCell'));
          tbody.appendChild(rowClone);
          tblClone.appendChild(tbody);
          ov.appendChild(tblClone);
          article.appendChild(ov);
        }
        for (const b of refBreaks) (targets[b.index] as HTMLElement).before(breakDom(b.page, fillOf(b), b.fnH ?? 0, fnItemsOf(b), onFnClick));
        const trailVal = `${pg.trail.toFixed(1)}px`;
        if ((article as HTMLElement).style.getPropertyValue('--pv-trail') !== trailVal) (article as HTMLElement).style.setProperty('--pv-trail', trailVal);
        const lastFnVal = `${pg.lastFnH.toFixed(1)}px`;
        if ((article as HTMLElement).style.getPropertyValue('--pv-last-fnh') !== lastFnVal) (article as HTMLElement).style.setProperty('--pv-last-fnh', lastFnVal);
        const starts = pmBreaks.map(offsetOf);
        // Pages with no header or footer: the cover's and the imprint's (as in the exports).
        const quiet: number[] = [];
        doc.forEach((node, offset) => {
          if (node.type.name !== 'div') return;
          const cls = classesOf(node);
          if (!cls.includes('cover') && !cls.includes('imprint')) return;
          const p = pageAt({ pages: pg.pages, starts }, offset);
          if (!quiet.includes(p)) quiet.push(p);
        });
        const prev = pageLayout.get();
        if (
          prev.pages !== pg.pages ||
          prev.starts.join() !== starts.join() ||
          (prev.quiet ?? []).join() !== quiet.join() ||
          (prev.lastFootnotes ?? []).join() !== pg.lastFootnotes.join()
        ) {
          pageLayout.set({ pages: pg.pages, starts, quiet, lastFootnotes: pg.lastFootnotes });
        }
        lastSize = article.getBoundingClientRect().height;
      };

      // A deck: one sheet per slide; slides start at headings and rules, and a slide too long is marked, not split.
      const runSlides = (article: HTMLElement, cfg: PageConfig) => {
        const z = zoomOf(article);
        const doc = view.state.doc;
        clearRefs(article);
        article.style.removeProperty('--pv-trail');
        const blocks: SlideBlock[] = [];
        const offs: number[] = [];
        const nodes: PMNode[] = [];
        let prevMb = 0;
        let first = true;
        doc.forEach((node, offset) => {
          const el = view.nodeDOM(offset) as HTMLElement | null;
          if (!el || el.nodeType !== 1) return;
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          const mt = Math.max(0, parseFloat(cs.marginTop) || 0);
          const mb = Math.max(0, parseFloat(cs.marginBottom) || 0);
          // Speaker notes are not drawn on the sheet (the notes pane under the page shows them): no room taken.
          const notes = isNotes(node);
          blocks.push({
            h: notes ? 0 : r.height / z,
            gapBefore: first || notes ? 0 : Math.max(prevMb, mt),
            starts: startsSlide(node.type.name, node.attrs.level as number | undefined, cfg.slideLevel),
            section: isSectionHeading(node.type.name, node.attrs.level as number | undefined, cfg.slideLevel),
            notes,
          });
          offs.push(offset);
          nodes.push(node);
          if (!notes) {
            prevMb = mb;
            first = false;
          }
        });
        const title = !!article.querySelector(':scope > .qw-titleblock');
        // A cover block first in the text is the title slide: no number on it either.
        const coverFirst = !!nodes[0] && nodes[0].type.name === 'div' && classesOf(nodes[0]).includes('cover');
        const slides = layoutSlides(blocks, cfg.contentHpx, title, cfg.sectionAlign);
        const decos: Decoration[] = [];
        const sigParts: string[] = [];
        const widget = (pos: number, part: 'both' | 'end' | 'start', sl: Slide | null, num: number, side = -1, topFill = 0) => {
          const fill = sl?.fill ?? 0;
          const over = sl?.over ?? 0;
          const isTitle = (title || coverFirst) && num === 1;
          const isSection = !!sl && sl.first >= 0 && !!blocks[sl.first]?.section;
          const footer = isTitle || isSection ? '' : cfg.slideFooter;
          const key = `sl${part}${num}:${Math.round(fill)}:${Math.round(over)}:${Math.round(topFill)}:${cfg.slideNumbers ? 1 : 0}:${footer}:${cfg.slideLogo ?? ''}`;
          sigParts.push(`${pos}:${key}`);
          const marks = { footer, logo: cfg.slideLogo };
          decos.push(Decoration.widget(pos, () => slideBreakDom(part, num, fill, over, cfg.slideNumbers && !isTitle, marks, topFill), { side, key, ignoreSelection: true, stopEvent: () => true }));
        };
        slides.forEach((sl, k) => {
          const next = slides[k + 1];
          const num = k + 1;
          // If the very first slide (no title slide above it) is a vertically aligned section slide, pad above it.
          if (k === 0 && !title && sl.first >= 0 && sl.topFill > 0.5) {
            const topKey = `sltop:${Math.round(sl.topFill)}`;
            sigParts.push(`${offs[sl.first]}:${topKey}`);
            decos.push(
              Decoration.widget(
                offs[sl.first],
                () => {
                  const sp = document.createElement('div');
                  sp.className = 'qw-sl-sec-spacer';
                  sp.contentEditable = 'false';
                  sp.style.height = `${sl.topFill.toFixed(1)}px`;
                  return sp;
                },
                { side: -1, key: topKey, ignoreSelection: true, stopEvent: () => true },
              ),
            );
          }
          // Build steps: a numbered badge on what appears on a click (Reveal.js only).
          if (sl.first >= 0) {
            const on = [];
            for (let i = sl.first; i < sl.end; i++) on.push({ node: nodes[i], pos: offs[i] });
            for (const [from, to, n] of slideSteps(on, cfg.incremental)) {
              decos.push(Decoration.node(from, to, { class: 'qw-step', 'data-qw-step': String(n) }));
              sigParts.push(`s${from}:${n}`);
            }
          }
          // Speaker notes (anywhere in the slide): hidden on the sheet, edited in the notes pane.
          const notesTo = next ? next.first : blocks.length;
          for (let i = Math.max(0, sl.first); i < notesTo; i++) {
            if (!blocks[i].notes) continue;
            decos.push(Decoration.node(offs[i], offs[i] + nodes[i].nodeSize, { class: 'qw-sl-notes-off' }));
            sigParts.push(`n${offs[i]}`);
          }
          if (next) {
            if (sl.end === next.first) widget(offs[next.first], 'both', sl, num, -1, next.topFill);
            else {
              widget(offs[sl.end], 'end', sl, num);
              widget(offs[next.first], 'start', null, num + 1, -1, next.topFill);
            }
          } else if (sl.end < blocks.length) widget(offs[sl.end], 'end', sl, num);
          else widget(doc.content.size, 'end', sl, num, 1);
        });
        const sig = 'slides|' + sigParts.join('|');
        if (sig !== (pageKey.getState(view.state)?.sig ?? '')) send({ breaks: DecorationSet.create(doc, decos), sig });
        const starts = slides.filter((sl, k) => k > 0 && sl.first >= 0).map((sl) => offs[sl.first]);
        const over = slides.map((sl, k) => (sl.over > 0.5 ? k + 1 : 0)).filter(Boolean);
        const prev = pageLayout.get();
        const pages = Math.max(1, slides.length);
        if (prev.pages !== pages || prev.starts.join() !== starts.join() || (prev.over ?? []).join() !== over.join()) pageLayout.set({ pages, starts, over });
        lastSize = article.getBoundingClientRect().height;
      };

      // Re-layout when config or derived data change.
      const unsubCfg = pageConfig.subscribe(() => {
        const cfg = pageConfig.get();
        if (cfg.secDepth !== lastDepth) {
          lastDepth = cfg.secDepth;
          refreshNums();
        }
        const deckKey = `${cfg.slideNumbers}|${cfg.slideFooter}|${cfg.slideLogo}|${cfg.incremental}|${cfg.sectionAlign}`;
        if (cfg.paging !== lastPaging || cfg.contentHpx !== lastContentH || cfg.slideLevel !== lastLevel || deckKey !== lastNums) {
          lastPaging = cfg.paging;
          lastContentH = cfg.contentHpx;
          lastLevel = cfg.slideLevel;
          lastNums = deckKey;
          schedule(30);
        }
      });
      const unsubStore = c.store.subscribe(() => {
        const d = c.store.get().derived;
        if (d.outline !== lastOutline) {
          lastOutline = d.outline;
          if (pageConfig.get().secDepth) refreshNums();
          schedule();
        }
        if (d.footnotes !== lastFootnotes) {
          lastFootnotes = d.footnotes;
          schedule(100);
        }
      });
      const ro = new ResizeObserver(() => {
        const h = observed?.getBoundingClientRect().height ?? 0;
        if (Math.abs(h - lastSize) > 0.5) schedule();
      });
      const onFonts = () => schedule();
      document.fonts?.addEventListener?.('loadingdone', onFonts);
      schedule(60);

      return {
        update(v, prev) {
          if (v.state.doc !== prev.doc) schedule(v.hasFocus() ? EDIT_DEBOUNCE_MS : 220);
        },
        destroy() {
          destroyed = true;
          clearTimeout(timer);
          if (idle !== undefined) (window as any).cancelIdleCallback?.(idle);
          unsubCfg();
          unsubStore();
          ro.disconnect();
          document.fonts?.removeEventListener?.('loadingdone', onFonts);
        },
      };
    },
  });
}

export type { EditorView };
