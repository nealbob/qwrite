/** CSS/Typst/LaTeX length parsing. Everything is converted to millimetres. */

const MM_PER: Record<string, number> = {
  mm: 1,
  cm: 10,
  in: 25.4,
  pt: 25.4 / 72,
  px: 25.4 / 96,
  pc: 25.4 / 6,
  bp: 25.4 / 72,
};

export interface LengthCtx {
  /** Current font size in points (for em / rem). */
  fontPt: number;
  /** What a percentage refers to, in mm (page width for x, page height for y). */
  basisMm?: number;
  /** Unit assumed for a bare number. */
  bare?: 'pt' | 'mm' | 'px';
}

export function parseLength(v: unknown, ctx: LengthCtx): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v * MM_PER[ctx.bare ?? 'pt'] : null;
  if (typeof v !== 'string') return null;
  const m = /^\s*(-?\d*\.?\d+)\s*(mm|cm|in|pt|px|pc|bp|em|rem|%)?\s*$/i.exec(v);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = (m[2] ?? ctx.bare ?? 'pt').toLowerCase();
  if (unit === 'em' || unit === 'rem') return n * ctx.fontPt * MM_PER.pt;
  if (unit === '%') return ctx.basisMm != null ? (n / 100) * ctx.basisMm : null;
  return n * MM_PER[unit];
}

/** A font size in points: 11, "11pt", "1.2em" (of `basePt`), "14px". */
export function parseFontSize(v: unknown, basePt: number): number | null {
  if (typeof v === 'number') return v > 0 ? v : null;
  if (typeof v !== 'string') return null;
  const m = /^\s*(\d*\.?\d+)\s*(pt|px|em|rem|%)?\s*$/i.exec(v);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = (m[2] ?? 'pt').toLowerCase();
  const pt = unit === 'px' ? n * 0.75 : unit === 'em' || unit === 'rem' ? n * basePt : unit === '%' ? (n / 100) * basePt : n;
  return pt > 0 ? pt : null;
}
