/**
 * The template editor's model: the parsed `qwrite-template.yml` as written ("raw": lengths keep their
 * units, keys left out mean the default). These helpers read and change it immutably; the editor
 * validates it with core's `normalizeTemplateSpec`, and the server writes back only the keys that changed.
 */
import type { TemplateSpec } from '@qwrite/core/types';

export type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);

export function getAt(raw: Raw | null | undefined, path: string[]): unknown {
  let v: unknown = raw;
  for (const k of path) {
    if (!isObj(v)) return undefined;
    v = v[k];
  }
  return v;
}

/**
 * `raw` with `path` set to `value`; `undefined` removes the key (back to the default), and a section
 * left empty by that goes too. A scalar in the way of a deeper path is replaced by a mapping.
 */
export function setAt(raw: Raw, path: string[], value: unknown): Raw {
  const [k, ...rest] = path;
  const out: Raw = { ...raw };
  if (!rest.length) {
    if (value === undefined) delete out[k];
    else out[k] = value;
    return out;
  }
  const child = setAt(isObj(raw[k]) ? (raw[k] as Raw) : {}, rest, value);
  if (Object.keys(child).length) out[k] = child;
  else delete out[k];
  return out;
}

/** What a typed number/length field stores: blank = default (undefined), a bare number as a number, else the text. */
export function fieldValue(text: string): string | number | undefined {
  const t = text.trim();
  if (!t) return undefined;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t;
}

/** A raw value as field text. */
export function fieldText(v: unknown): string {
  if (v == null || typeof v === 'object') return '';
  return String(v);
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
export const ptToCm = (pt: number) => `${round((pt / 72) * 2.54)}cm`;
export const fmtPt = (pt: number) => `${round(pt)}pt`;

/** The errors (from normalizeTemplateSpec) about a key: `"page.margins…` for ["page", "margins"]. */
export function errorsAt(errors: string[], path: string[]): string[] {
  const key = `"${path.join('.')}`;
  return errors.filter((e) => e.startsWith(key) && ['"', '.', '['].includes(e.charAt(key.length)));
}

export type Side = 'top' | 'right' | 'bottom' | 'left';
export const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];

/** Margins are one length for all sides (a scalar, or nothing) unless written per side. */
export const marginsPerSide = (raw: Raw): boolean => isObj(getAt(raw, ['page', 'margins']));

/** Switch margins between one length and four sides, starting from what the page has now. */
export function setMarginsPerSide(raw: Raw, perSide: boolean, spec: TemplateSpec): Raw {
  const m = spec.page.margins;
  if (perSide) {
    const cur = getAt(raw, ['page', 'margins']);
    const all = (s: Side) => (cur != null && !isObj(cur) ? cur : ptToCm(m[s]));
    return setAt(raw, ['page', 'margins'], Object.fromEntries(SIDES.map((s) => [s, all(s)])));
  }
  return setAt(raw, ['page', 'margins'], ptToCm(m.top));
}

/** Set one side; `x` / `y` shorthands are written out as four sides first so each side is explicit. */
export function setMarginSide(raw: Raw, side: Side, value: unknown, spec: TemplateSpec): Raw {
  const cur = getAt(raw, ['page', 'margins']);
  const o = isObj(cur) ? cur : {};
  const sides: Raw = {};
  for (const s of SIDES) sides[s] = o[s] ?? (o.x != null && (s === 'left' || s === 'right') ? o.x : o.y != null && (s === 'top' || s === 'bottom') ? o.y : ptToCm(spec.page.margins[s]));
  sides[side] = value;
  if (value === undefined) delete sides[side];
  return setAt(raw, ['page', 'margins'], sides);
}

export type HeadingStyle = 'normal' | 'bold' | 'italic' | 'bold italic';
export const HEADING_STYLES: HeadingStyle[] = ['normal', 'bold', 'italic', 'bold italic'];
export const headingStyleOf = (l: { bold: boolean; italic: boolean }): HeadingStyle =>
  l.bold && l.italic ? 'bold italic' : l.bold ? 'bold' : l.italic ? 'italic' : 'normal';

/**
 * Change one heading level's style or spacing. The spec's lists repeat their last entry for the levels
 * they leave out, so all six are written out (from what each level is now) before the change.
 */
export function setHeadingLevel(raw: Raw, spec: TemplateSpec, level: number, key: 'style' | 'space-before' | 'space-after', value: unknown): Raw {
  const levels = spec.headings.levels;
  const now: unknown[] =
    key === 'style' ? levels.map(headingStyleOf) : key === 'space-before' ? levels.map((l) => l.beforePt) : levels.map((l) => l.afterPt);
  const given = getAt(raw, ['headings', key]);
  const list = now.map((v, i) => (Array.isArray(given) && i < given.length ? given[i] : v));
  list[level] = value ?? now[level];
  return setAt(raw, ['headings', key], list);
}

export type Slot = 'left' | 'center' | 'right';

/** Set header/footer text; written as a mapping of the non-empty slots, or `false` for none. */
export function setHeaderFooter(raw: Raw, key: 'header' | 'footer', slot: Slot, text: string, spec: TemplateSpec): Raw {
  const cur = { ...spec[key], [slot]: text };
  const o = Object.fromEntries((['left', 'center', 'right'] as const).filter((s) => cur[s]).map((s) => [s, cur[s]]));
  return setAt(raw, [key], Object.keys(o).length ? o : false);
}
