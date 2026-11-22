/**
 * Approximate pagination from measured block heights. Pure.
 *
 * A block that does not fit moves to the next page, except a block with
 * measured `lines` (a paragraph), which is split between two lines as Word does,
 * with Word's widow/orphan control: at least MIN_LINES lines on each side of the
 * split, so a paragraph of fewer than 2 x MIN_LINES lines moves whole. Headings
 * stay with the following block, and a block taller than a page that cannot be
 * split overflows (the next break follows it).
 */

export interface BlockMeasure {
  /** Border-box height in px. */
  h: number;
  /** Margin between the previous block and this one, in px (dropped at a page top). */
  gapBefore: number;
  /** Keep this block on the same page as the next one (headings). */
  keepWithNext?: boolean;
  /** Start a new page after this block (explicit page break). */
  breakAfter?: boolean;
  /**
   * Line boxes of a block that may be split across pages, in document order, px relative to the block's
   * top (`top` of the first line is 0, `bottom` of the last is `h`).
   */
  lines?: Array<{ top: number; bottom: number }>;
}

/** Vertical extent of one item of a list, in the same coordinates for all items and the list itself. */
export interface ItemBox {
  top: number;
  bottom: number;
}

/**
 * Measure units for the items of a list so a page break can fall between two items. `list` is the list's own
 * box (its top and bottom bound the first and last item, so list padding is charged to them), `gapBefore` the
 * margin above the list. Gaps between items are the space between neighbouring boxes. Items are plain units
 * (never kept with the next one); a heading before the list keeps with the first item only.
 */
export function listUnits(list: ItemBox, items: ItemBox[], gapBefore: number): BlockMeasure[] {
  return items.map((it, i) => {
    const top = i === 0 ? list.top : it.top;
    const bottom = i === items.length - 1 ? list.bottom : it.bottom;
    return { h: bottom - top, gapBefore: i === 0 ? gapBefore : Math.max(0, it.top - items[i - 1].bottom) };
  });
}

export interface PageBreak {
  /** Index of the block that starts the new page (or that is split, when `line` is set). */
  index: number;
  /** Set when the block is split: index of its first line on the new page. */
  line?: number;
  /** Unused space below the last block of the page that ends here, in px. */
  fill: number;
  /** Page number of the page that ends here (1-based). */
  page: number;
}

export interface Pagination {
  breaks: PageBreak[];
  pages: number;
  /** Unused space at the bottom of the last page, in px. */
  trail: number;
  /** Page number (1-based) of each block. */
  pageOf: number[];
}

const EPS = 0.5;
/** Widow/orphan control: lines kept together at the bottom and the top of a split paragraph. */
export const MIN_LINES = 2;

/** `startY`: height already used on page 1 above the first block (title block, table of contents). */
export interface PaginateOpts {
  /** Indices of blocks that started a page in the previous layout. */
  sticky?: ReadonlySet<number>;
  /** Hysteresis, px: a sticky block is pulled back up only if it fits with this much to spare. */
  slack?: number;
}

export function paginate(blocks: BlockMeasure[], contentH: number, startY = 0, opts: PaginateOpts = {}): Pagination {
  const breaks: PageBreak[] = [];
  const pageOf: number[] = new Array(blocks.length).fill(1);
  let page = 1;
  let y = startY;
  let atTop = true;
  let forced = false;
  const newPage = (index: number) => {
    breaks.push({ index, fill: Math.max(0, contentH - y), page });
    page++;
    y = 0;
    atTop = true;
    forced = false;
  };
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    // Height of this block plus the blocks it must stay with (headings). As in Word, a heading only needs
    // the first MIN_LINES lines of a splittable paragraph after it on the same page, not the whole paragraph.
    let need = (atTop ? 0 : b.gapBefore) + b.h;
    for (let j = i; j < blocks.length - 1 && blocks[j].keepWithNext && !blocks[j].breakAfter; j++) {
      const nb = blocks[j + 1];
      const head = !nb.keepWithNext && !nb.breakAfter && nb.lines && nb.lines.length >= 2 * MIN_LINES ? nb.lines[MIN_LINES - 1].bottom : nb.h;
      need += nb.gapBefore + head;
    }
    let brk = false;
    // An explicit page break ends the page it is on, as in Word: it never moves to the next page itself
    // because it does not fit (that would leave a blank page). Only another break right before it does.
    if (b.breakAfter && !forced) {
      // nothing: it stays at the bottom of this page, possibly overhanging the margin by its own height
    } else if (!atTop || y > 0) {
      const groupFitsAPage = need <= contentH + EPS;
      // Hysteresis: a block that already sits at a page top stays there unless it fits with room to spare,
      // so a paragraph at the boundary does not flip between pages as it grows and shrinks by a line.
      const slack = opts.sticky?.has(i) ? (opts.slack ?? 0) : 0;
      if (forced) brk = true;
      else if (y + need > contentH + EPS - slack && groupFitsAPage) brk = true;
      else if (y + b.gapBefore + b.h > contentH + EPS) brk = true;
    }
    const lines = !b.keepWithNext && !b.breakAfter && b.lines && b.lines.length >= 2 * MIN_LINES ? b.lines : undefined;
    /** First line (>= from + MIN_LINES, leaving MIN_LINES after it) that starts the next page when the part from `top` gets `room` px; 0 = none. */
    const cut = (from: number, top: number, room: number): number => {
      if (!lines) return 0;
      let k = 0;
      for (let j = from + MIN_LINES; j <= lines.length - MIN_LINES; j++) {
        if (lines[j - 1].bottom - top <= room + EPS) k = j;
        else break;
      }
      return k;
    };
    let from = 0;
    let top = 0;
    let gap = atTop ? 0 : b.gapBefore;
    const split = (k: number) => {
      breaks.push({ index: i, line: k, fill: Math.max(0, contentH - (y + gap + lines![k - 1].bottom - top)), page });
      page++;
      from = k;
      top = lines![k].top;
      y = 0;
      gap = 0;
    };
    if (brk) {
      // Split rather than move when the block itself does not fit (not only its heading group or the hysteresis).
      const k = !forced && y + gap + b.h > contentH + EPS ? cut(0, 0, contentH - y - gap) : 0;
      if (k) split(k);
      else {
        newPage(i);
        gap = 0;
      }
    }
    // A part still taller than the rest of its page (a paragraph longer than a page) is split again.
    while (lines && y + gap + (b.h - top) > contentH + EPS) {
      const k = cut(from, top, contentH - y - gap);
      if (!k) break;
      split(k);
    }
    y += gap + (b.h - top);
    atTop = false;
    pageOf[i] = page;
    if (b.breakAfter && i < blocks.length - 1) forced = true;
  }
  return { breaks, pages: page, trail: Math.max(0, contentH - y), pageOf };
}
