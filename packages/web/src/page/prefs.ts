/** Page-view preferences, persisted in localStorage per document path. */
import { Store, useStore } from '../state/store';

export type Zoom = 'fit' | 0.5 | 0.67 | 0.75 | 0.9 | 1 | 1.1 | 1.25 | 1.5 | 1.75 | 2;
export const ZOOMS: Zoom[] = ['fit', 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const SCALES = ZOOMS.filter((z): z is Exclude<Zoom, 'fit'> => z !== 'fit');

/** The scale "Fit width" works out to at the moment (set by the page view), so zooming from it steps from there. */
export const fitScale = new Store<{ v: number }>({ v: 1 });

/** One zoom step in (dir 1) or out (dir -1) from `zoom` (Ctrl+= / Ctrl+- / Ctrl+wheel). */
export function stepZoom(zoom: Zoom, dir: 1 | -1, fit = fitScale.get().v): Zoom {
  const cur = zoom === 'fit' ? fit : zoom;
  const eps = 0.005;
  if (dir > 0) return SCALES.find((z) => z > cur + eps) ?? SCALES[SCALES.length - 1];
  return [...SCALES].reverse().find((z) => z < cur - eps) ?? SCALES[0];
}

export interface PagePrefs {
  zoom: Zoom;
  /** Off: one continuous column, as a web page reads (the sheet keeps its width and margins). */
  pageBreaks: boolean;
  titleBlock: boolean;
  /** Show `<!-- -->` comments (hidden by default). */
  htmlComments: boolean;
  /** Show formatting marks and non-content overlays (paragraph marks, page breaks, labels, field boxes). */
  formattingMarks: boolean;
  /** Automatic hyphenation (off by default: words never split across lines). */
  hyphenate: boolean;
  /** A deck: one slide at a time, filling the desk (the default), or all slides scrolling. */
  slideView: 'single' | 'scroll';
}

// The title block as printed (authors, date, abstract) is shown unless turned off: an abstract only in the front
// matter was otherwise invisible on the page.
export const DEFAULT_PREFS: PagePrefs = { zoom: 'fit', pageBreaks: true, titleBlock: true, htmlComments: false, formattingMarks: false, hyphenate: false, slideView: 'single' };
const PREFIX = 'qwrite.page.prefs:';

export function sanitizePrefs(j: any): PagePrefs {
  const d = DEFAULT_PREFS;
  return {
    zoom: ZOOMS.includes(j?.zoom) ? j.zoom : d.zoom,
    pageBreaks: typeof j?.pageBreaks === 'boolean' ? j.pageBreaks : d.pageBreaks,
    titleBlock: typeof j?.titleBlock === 'boolean' ? j.titleBlock : d.titleBlock,
    htmlComments: typeof j?.htmlComments === 'boolean' ? j.htmlComments : d.htmlComments,
    formattingMarks: typeof j?.formattingMarks === 'boolean' ? j.formattingMarks : d.formattingMarks,
    hyphenate: typeof j?.hyphenate === 'boolean' ? j.hyphenate : d.hyphenate,
    slideView: j?.slideView === 'scroll' || j?.slideView === 'single' ? j.slideView : d.slideView,
  };
}

const cache = new Map<string, PagePrefs>();
/** Bumped on every change so React subscribers re-read. */
const version = new Store<{ v: number }>({ v: 0 });

export function getPagePrefs(path: string): PagePrefs {
  let p = cache.get(path);
  if (!p) {
    try {
      p = sanitizePrefs(JSON.parse(localStorage.getItem(PREFIX + path) ?? '{}'));
    } catch {
      p = { ...DEFAULT_PREFS };
    }
    cache.set(path, p);
  }
  return p;
}

export function setPagePrefs(path: string, patch: Partial<PagePrefs>): void {
  const next = sanitizePrefs({ ...getPagePrefs(path), ...patch });
  cache.set(path, next);
  try {
    localStorage.setItem(PREFIX + path, JSON.stringify(next));
  } catch {
    /* storage unavailable: keep the choice for this session */
  }
  version.set((s) => ({ v: s.v + 1 }));
}

export function usePagePrefs(path: string): PagePrefs {
  useStore(version, (s) => s.v);
  return getPagePrefs(path);
}
