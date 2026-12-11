/** Source-mode view preferences (colour scheme, line numbers, soft wrap, font size), persisted in localStorage. */
import { Store, useStore } from '../state/store';
import { DEFAULT_SCHEME, SCHEMES } from './themes';

export interface SourcePrefs {
  scheme: string;
  lineNumbers: boolean;
  wrap: boolean;
  vim: boolean;
  /** Editor font size in px (Ctrl+= / Ctrl+- in source mode). */
  fontSize: number;
  /** Check spelling (prose only: code, YAML, citations, math and markup are skipped). */
  spellcheck: boolean;
  /** Collapse CriticMarkup comments to markers (right-click > Hide comments). */
  hideComments: boolean;
}

/** The source font sizes offered, and stepped through by the zoom keys. */
export const SOURCE_FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28];
export const DEFAULT_SOURCE_FONT_SIZE = 14;

/** The next size up (dir 1) or down (dir -1) from `size`, clamped to the list. */
export function stepSourceFontSize(size: number, dir: 1 | -1): number {
  const l = SOURCE_FONT_SIZES;
  if (dir > 0) return l.find((s) => s > size) ?? l[l.length - 1];
  return [...l].reverse().find((s) => s < size) ?? l[0];
}

const KEY = 'qwrite.source.prefs';
const DEFAULTS: SourcePrefs = { scheme: DEFAULT_SCHEME, lineNumbers: true, wrap: true, vim: false, fontSize: DEFAULT_SOURCE_FONT_SIZE, spellcheck: true, hideComments: false };

function load(): SourcePrefs {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return {
      scheme: SCHEMES.some((s) => s.id === j.scheme) ? j.scheme : DEFAULTS.scheme,
      lineNumbers: typeof j.lineNumbers === 'boolean' ? j.lineNumbers : DEFAULTS.lineNumbers,
      wrap: typeof j.wrap === 'boolean' ? j.wrap : DEFAULTS.wrap,
      vim: typeof j.vim === 'boolean' ? j.vim : DEFAULTS.vim,
      fontSize: SOURCE_FONT_SIZES.includes(j.fontSize) ? j.fontSize : DEFAULTS.fontSize,
      spellcheck: typeof j.spellcheck === 'boolean' ? j.spellcheck : DEFAULTS.spellcheck,
      hideComments: typeof j.hideComments === 'boolean' ? j.hideComments : DEFAULTS.hideComments,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export const sourcePrefs = new Store<SourcePrefs>(load());

export function setSourcePrefs(patch: Partial<SourcePrefs>): void {
  sourcePrefs.set(patch);
  try {
    localStorage.setItem(KEY, JSON.stringify(sourcePrefs.get()));
  } catch {
    /* storage unavailable: keep the choice for this session */
  }
}

export const useSourcePrefs = <S,>(select: (p: SourcePrefs) => S): S => useStore(sourcePrefs, select);
