/** Source-mode view preferences (colour scheme, line numbers, soft wrap), persisted in localStorage. */
import { Store, useStore } from '../state/store';
import { DEFAULT_SCHEME, SCHEMES } from './themes';

export interface SourcePrefs {
  scheme: string;
  lineNumbers: boolean;
  wrap: boolean;
  vim: boolean;
}

const KEY = 'qwrite.source.prefs';
const DEFAULTS: SourcePrefs = { scheme: DEFAULT_SCHEME, lineNumbers: true, wrap: true, vim: false };

function load(): SourcePrefs {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return {
      scheme: SCHEMES.some((s) => s.id === j.scheme) ? j.scheme : DEFAULTS.scheme,
      lineNumbers: typeof j.lineNumbers === 'boolean' ? j.lineNumbers : DEFAULTS.lineNumbers,
      wrap: typeof j.wrap === 'boolean' ? j.wrap : DEFAULTS.wrap,
      vim: typeof j.vim === 'boolean' ? j.vim : DEFAULTS.vim,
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
