/**
 * Approximate pagination from measured block heights. Pure.
 *
 * Blocks are never split: a block that does not fit moves to the next page,
 * headings stay with the following block, and a block taller than a page
 * overflows (the next break follows it).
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
}

export interface PageBreak {
  /** Index of the block that starts the new page. */
  index: number;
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

/** `startY`: height already used on page 1 above the first block (title block, table of contents). */
export function paginate(blocks: BlockMeasure[], contentH: number, startY = 0): Pagination {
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
    // Height of this block plus the blocks it must stay with (headings).
    let need = (atTop ? 0 : b.gapBefore) + b.h;
    for (let j = i; j < blocks.length - 1 && blocks[j].keepWithNext && !blocks[j].breakAfter; j++) {
      need += blocks[j + 1].gapBefore + blocks[j + 1].h;
    }
    if (!atTop || y > 0) {
      const groupFitsAPage = need <= contentH + EPS;
      if (forced) newPage(i);
      else if (y + need > contentH + EPS && groupFitsAPage) newPage(i);
      else if (y + b.gapBefore + b.h > contentH + EPS) newPage(i);
    }
    y += (atTop ? 0 : b.gapBefore) + b.h;
    atTop = false;
    pageOf[i] = page;
    if (b.breakAfter && i < blocks.length - 1) forced = true;
  }
  return { breaks, pages: page, trail: Math.max(0, contentH - y), pageOf };
}
