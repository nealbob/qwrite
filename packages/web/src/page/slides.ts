/**
 * Slide layout for a deck in the page view (docs/SLIDES_PLAN.md). Pure.
 *
 * A document flows from page to page; a slide does not. Slides start where Quarto starts them (a heading at or
 * above the slide level, a `---` rule), never because a page is full: a slide whose content is taller than the
 * sheet is marked as too long, and nothing moves. Speaker notes (`::: notes`) at the end of a slide are drawn
 * under the sheet, so they take no room on it.
 */

export interface SlideBlock {
  /** Border-box height in px (zoom taken out). */
  h: number;
  /** Margin between the previous block and this one, in px (dropped at the top of a slide). */
  gapBefore: number;
  /** This block starts a new slide (a heading at or above the slide level, or a horizontal rule). */
  starts: boolean;
  /** A section divider heading (above the slide level, e.g. `#` when `slide-level: 2`). */
  section?: boolean;
  /** A `::: notes` div. */
  notes: boolean;
}

export interface Slide {
  /** Index of the slide's first block (-1 for the title slide, which is the title block above the text). */
  first: number;
  /** Index after its last block on the sheet: the first trailing notes block, or the next slide's first block. */
  end: number;
  /** Height its content takes on the sheet, px. */
  used: number;
  /** Empty space placed above the content on a section divider slide (middle / bottom alignment), px. */
  topFill: number;
  /** Empty space left at the bottom of the sheet (0 when too long), px. */
  fill: number;
  /** How far the content runs past the bottom of the sheet, px (0 when it fits). */
  over: number;
}

/**
 * Split blocks into slides. `title`: the title block is a slide of its own before the text (it fills its sheet).
 * `contentH`: the height a slide's content may take, px.
 */
export function layoutSlides(blocks: SlideBlock[], contentH: number, title: boolean, sectionAlign: 'top' | 'middle' | 'bottom' = 'top'): Slide[] {
  const slides: Slide[] = [];
  if (title) slides.push({ first: -1, end: 0, used: contentH, topFill: 0, fill: 0, over: 0 });
  let i = 0;
  while (i < blocks.length) {
    const first = i;
    let j = i + 1;
    while (j < blocks.length && !blocks[j].starts) j++;
    // Trailing notes go under the sheet.
    let end = j;
    while (end > first + 1 && blocks[end - 1].notes) end--;
    if (end === first + 1 && blocks[first].notes && !blocks[first].starts) end = first;
    let used = 0;
    for (let k = first; k < end; k++) used += (k === first ? 0 : blocks[k].gapBefore) + blocks[k].h;
    const rawFill = Math.max(0, contentH - used);
    const isSection = !!blocks[first]?.section;
    const topFill = isSection && sectionAlign === 'middle' ? rawFill / 2 : isSection && sectionAlign === 'bottom' ? rawFill : 0;
    slides.push({ first, end, used, topFill, fill: rawFill - topFill, over: Math.max(0, used - contentH) });
    i = j;
  }
  return slides;
}

/** Does this block start a slide? Headings at or above `level`, and horizontal rules (`---`). */
export function startsSlide(type: string, headingLevel: number | undefined, level: number): boolean {
  if (type === 'horizontalRule') return true;
  return type === 'heading' && headingLevel != null && headingLevel <= level;
}

/** Is this block a section-divider heading (strictly above `level`, e.g. `#` when `slide-level: 2`)? */
export function isSectionHeading(type: string, headingLevel: number | undefined, level: number): boolean {
  return type === 'heading' && headingLevel != null && headingLevel < level;
}
