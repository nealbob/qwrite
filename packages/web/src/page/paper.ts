/** Paper sizes by the names Quarto/Typst/LaTeX use. Dimensions in mm, portrait. */

const SIZES: Record<string, [number, number]> = {
  a0: [841, 1189],
  a1: [594, 841],
  a2: [420, 594],
  a3: [297, 420],
  a4: [210, 297],
  a5: [148, 210],
  a6: [105, 148],
  a7: [74, 105],
  a8: [52, 74],
  b3: [353, 500],
  b4: [250, 353],
  b5: [176, 250],
  b6: [125, 176],
  letter: [215.9, 279.4],
  legal: [215.9, 355.6],
  executive: [184.15, 266.7],
  tabloid: [279.4, 431.8],
  ledger: [431.8, 279.4],
  statement: [139.7, 215.9],
  folio: [215.9, 330.2],
};

export interface Paper {
  name: string;
  widthMm: number;
  heightMm: number;
}

/** Normalise "a4paper", "us-letter", "US Letter" to a table key; null when unknown. */
export function paperKey(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  let k = name.trim().toLowerCase().replace(/[\s_]+/g, '-');
  k = k.replace(/-?paper$/, '').replace(/^us-?/, '').replace(/-landscape$/, '');
  return k in SIZES ? k : null;
}

export function paperSize(name: unknown, landscape = false): Paper | null {
  const k = paperKey(name);
  if (!k) return null;
  const [w, h] = SIZES[k];
  const land = landscape || (typeof name === 'string' && /landscape/i.test(name));
  const [pw, ph] = land && h > w ? [h, w] : [w, h];
  return { name: k, widthMm: pw, heightMm: ph };
}
