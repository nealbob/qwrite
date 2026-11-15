/**
 * Column-width arithmetic for dragging a table border. Pure numbers; no DOM, no ProseMirror.
 *
 * Dragging the border between columns `i` and `i + 1` changes only those two columns, by the same
 * amount in opposite directions, so the table keeps its width and every other column stays put.
 */

/** Narrowest a column may be dragged (px). */
export const MIN_COL = 44;

/** Widths after moving border `i` (between column i and i+1) by `dx` px. The sum never changes. */
export function dragBorder(widths: number[], i: number, dx: number, min = MIN_COL): number[] {
  const out = widths.slice();
  if (i < 0 || i + 1 >= widths.length) return out;
  const a = widths[i];
  const b = widths[i + 1];
  // a column that is already narrower than the minimum is not forced wider
  const lo = Math.min(min, a);
  const hi = a + b - Math.min(min, b);
  const na = Math.max(lo, Math.min(hi, a + dx));
  out[i] = na;
  out[i + 1] = a + b - na;
  return out;
}

/** Double-click on a border: column `i` takes its natural (content) width, borrowing from or giving to column i+1. */
export function fitBorder(widths: number[], i: number, natural: number, min = MIN_COL): number[] {
  return dragBorder(widths, i, natural - widths[i], min);
}

/** Scale widths so they add up to `total` (the table fills the text width once it has explicit widths). */
export function scaleTo(widths: number[], total: number): number[] {
  const sum = widths.reduce((s, w) => s + w, 0);
  if (!sum || !total) return widths.slice();
  return widths.map((w) => (w * total) / sum);
}

/**
 * The px widths to store on the cells after a drag. `attrPx` are the widths the document has now
 * (null where a column has none), `before` / `after` the measured widths (in the same space as
 * the drag) of the two columns around border `i`. Columns that did not move keep their stored
 * widths exactly (so nothing else is rewritten); the two that moved split their stored sum in the
 * measured proportion. With no stored widths, the measured ones are used for every column.
 */
export function commitWidths(attrPx: Array<number | null>, measured: number[], i: number, after: [number, number]): number[] {
  if (attrPx.some((x) => x == null)) {
    const out = measured.slice();
    out[i] = after[0];
    out[i + 1] = after[1];
    return out.map((x) => Math.round(x));
  }
  const out = (attrPx as number[]).slice();
  const sumStored = out[i] + out[i + 1];
  const sumMeasured = measured[i] + measured[i + 1];
  const first = Math.round((after[0] / (sumMeasured || 1)) * sumStored);
  out[i] = first;
  out[i + 1] = sumStored - first;
  return out;
}
