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
import { paginate, type BlockMeasure } from './paginate';
import { SHEET_GAP_PX } from './css';

export interface PageConfig {
  /** Show page breaks (paged target, breaks on, single column). */
  paging: boolean;
  contentHpx: number;
  /** 0 = no section numbers; otherwise the deepest numbered level. */
  secDepth: number;
}

export const pageConfig = new Store<PageConfig>({ paging: false, contentHpx: 0, secDepth: 0 });

export interface PageLayout {
  pages: number;
  /** Document positions of the first block of every page after the first. */
  starts: number[];
}

export const pageLayout = new Store<PageLayout>({ pages: 1, starts: [] });

/** Page (1-based) containing the top-level block that starts at or contains `pos`. */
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

const PAGEBREAK_RE = /^\{\{<\s*pagebreak\s*>\}\}$/;

export function isPageBreakBlock(node: PMNode): boolean {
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

/** The DOM of one page gap: bottom margin + footer of the page above, gap, top margin of the next. */
export function breakDom(page: number, fill: number): HTMLElement {
  const el = document.createElement('div');
  el.className = 'qw-pgbreak';
  el.contentEditable = 'false';
  el.dataset.sig = `${page}:${Math.round(fill)}`;
  el.style.setProperty('--fill', `${fill.toFixed(1)}px`);
  el.style.setProperty('--gap', `${SHEET_GAP_PX}px`);
  const end = document.createElement('div');
  end.className = 'qw-pgb-end';
  const num = document.createElement('span');
  num.className = 'qw-pgb-num';
  num.textContent = String(page);
  end.appendChild(num);
  const gap = document.createElement('div');
  gap.className = 'qw-pgb-gap';
  const top = document.createElement('div');
  top.className = 'qw-pgb-top';
  el.append(end, gap, top);
  return el;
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
      let lastDepth = pageConfig.get().secDepth;
      let lastPaging = pageConfig.get().paging;
      let lastContentH = pageConfig.get().contentHpx;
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

      // Breaks inside reference lists (end of page, or an in-flow `::: {#refs}` block) are plain DOM, not decorations.
      const clearRefs = (article: Element | null) =>
        article?.querySelectorAll('.qw-references .qw-pgbreak, .qw-refs-block .qw-pgbreak').forEach((e) => e.remove());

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
          if (pageLayout.get().pages !== 1 || pageLayout.get().starts.length) pageLayout.set({ pages: 1, starts: [] });
          return;
        }
        const z = zoomOf(article);
        const doc = view.state.doc;
        clearRefs(article);
        const blocks: BlockMeasure[] = [];
        // Per measured unit: the document offset of a top-level block (break = widget decoration),
        // or an element inside a reference list (break = DOM inserted before it).
        const targets: Array<number | HTMLElement> = [];
        const mbs: number[] = [];
        let prevEl: HTMLElement | null = null;
        let prevMb = 0;
        let prevBottom = 0;
        doc.forEach((node, offset) => {
          const el = view.nodeDOM(offset) as HTMLElement | null;
          if (!el || el.nodeType !== 1) return;
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          const mt = Math.max(0, parseFloat(cs.marginTop) || 0);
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
          } else {
            blocks.push({ h: r.height / z, gapBefore: gap, keepWithNext: node.type.name === 'heading', breakAfter: isPageBreakBlock(node) });
            targets.push(offset);
            mbs.push(mb);
            prevBottom = r.bottom;
          }
          prevEl = el;
          prevMb = mb;
        });
        // The generated reference list continues the flow after the editor.
        const refs = article.querySelector('.qw-references');
        if (refs) {
          const items = Array.from(refs.querySelectorAll<HTMLElement>(':scope > h2, .csl-entry'));
          for (const el of items) {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            const gap = prevEl ? Math.max(0, (r.top - prevBottom) / z) : 0;
            blocks.push({ h: r.height / z, gapBefore: gap, keepWithNext: el.tagName === 'H2' });
            mbs.push(Math.max(0, parseFloat(cs.marginBottom) || 0));
            prevEl = el;
            prevBottom = r.bottom;
            targets.push(el);
          }
        }
        // Space above the editor (title block, table of contents) uses up page 1.
        const pad = parseFloat(getComputedStyle(article).paddingTop) || 0;
        const aTop = article.getBoundingClientRect().top;
        const startY = Math.max(0, (view.dom.getBoundingClientRect().top - aTop) / z - pad);
        const pg = paginate(blocks, cfg.contentHpx, startY);
        const pmBreaks = pg.breaks.filter((b) => typeof targets[b.index] === 'number');
        const refBreaks = pg.breaks.filter((b) => typeof targets[b.index] !== 'number');
        const offsetOf = (b: { index: number }) => targets[b.index] as number;
        const fillOf = (b: { index: number; fill: number }) => Math.max(0, b.fill - (mbs[b.index - 1] ?? 0));
        const sig = pmBreaks.map((b) => `${offsetOf(b)}:${b.page}:${Math.round(fillOf(b))}`).join('|');
        if (sig !== (pageKey.getState(view.state)?.sig ?? '')) {
          const decos = pmBreaks.map((b) => {
            const fill = fillOf(b);
            return Decoration.widget(offsetOf(b), () => breakDom(b.page, fill), {
              side: -1,
              key: `pg${b.page}:${Math.round(fill)}`,
              ignoreSelection: true,
              stopEvent: () => true,
            });
          });
          send({ breaks: DecorationSet.create(doc, decos), sig });
        }
        for (const b of refBreaks) (targets[b.index] as HTMLElement).before(breakDom(b.page, fillOf(b)));
        (article as HTMLElement).style.setProperty('--pv-trail', `${pg.trail.toFixed(1)}px`);
        const starts = pmBreaks.map(offsetOf);
        const prev = pageLayout.get();
        if (prev.pages !== pg.pages || prev.starts.join() !== starts.join()) pageLayout.set({ pages: pg.pages, starts });
        lastSize = article.getBoundingClientRect().height;
      };

      // Re-layout when config or derived data change.
      const unsubCfg = pageConfig.subscribe(() => {
        const cfg = pageConfig.get();
        if (cfg.secDepth !== lastDepth) {
          lastDepth = cfg.secDepth;
          refreshNums();
        }
        if (cfg.paging !== lastPaging || cfg.contentHpx !== lastContentH) {
          lastPaging = cfg.paging;
          lastContentH = cfg.contentHpx;
          schedule(30);
        }
      });
      const unsubStore = c.store.subscribe(() => {
        const o = c.store.get().derived.outline;
        if (o !== lastOutline) {
          lastOutline = o;
          if (pageConfig.get().secDepth) refreshNums();
          schedule();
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
          if (v.state.doc !== prev.doc) schedule();
        },
        destroy() {
          destroyed = true;
          clearTimeout(timer);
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
