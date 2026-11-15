/** Placing a floating box (menu, popover) next to an anchor so that it stays inside the viewport. */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Placement {
  left: number;
  top: number;
  /** Height available at `top`; the box scrolls beyond it. */
  maxHeight: number;
  /** Width available (only smaller than the box on very narrow windows). */
  maxWidth: number;
}

/**
 * The box (natural size `size`) goes below the anchor, left-aligned with it; it is shifted left
 * to fit, flipped above the anchor when there is more room there, and its height is capped to the
 * room that is left (the caller makes it scroll).
 */
export function placeBox(anchor: Rect, size: { width: number; height: number }, view: { width: number; height: number }, margin = 8, gap = 2): Placement {
  const maxWidth = Math.max(80, view.width - 2 * margin);
  const width = Math.min(size.width, maxWidth);
  const left = Math.max(margin, Math.min(anchor.left, view.width - margin - width));
  const below = Math.max(60, view.height - anchor.bottom - gap - margin);
  const above = Math.max(60, anchor.top - gap - margin);
  if (size.height <= below || below >= above) return { left, top: anchor.bottom + gap, maxHeight: below, maxWidth };
  const h = Math.min(size.height, above);
  return { left, top: anchor.top - gap - h, maxHeight: above, maxWidth };
}
