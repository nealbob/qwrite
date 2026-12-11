/**
 * QWrite's own spell checker (Hunspell en-AU dictionary, via nspell). Chromium's checker only looks
 * at the paragraph being typed in, so text that is pasted, loaded, switched into from the other
 * mode or changed in place goes unchecked; both editors draw their own underlines from this instead.
 *
 * The dictionary loads on first use (a fetch and ~0.1 s to build); until then every word passes, and
 * `spellState.n` moves when it arrives or the word list changes so the editors re-check.
 */
import nspell, { type NSpell } from 'nspell';
import affUrl from 'qw-dict/index.aff?url';
import dicUrl from 'qw-dict/index.dic?url';
import { Store } from '../state/store';
import { rankSuggestions } from './words';

const KEY = 'qwrite.spell.words';

/** `n` changes whenever answers may have changed (dictionary loaded, a word added). */
export const spellState = new Store<{ n: number; ready: boolean }>({ n: 0, ready: false });

let spell: NSpell | null = null;
let loading: Promise<void> | null = null;
const cache = new Map<string, boolean>();

function personal(): string[] {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(j) ? j.filter((w): w is string => typeof w === 'string') : [];
  } catch {
    return [];
  }
}

/** Start loading the dictionary (idempotent). */
export function loadSpelling(): Promise<void> {
  if (!loading)
    loading = (async () => {
      const [aff, dic] = await Promise.all([fetch(affUrl).then((r) => r.text()), fetch(dicUrl).then((r) => r.text())]);
      const s = nspell(aff, dic);
      for (const w of personal()) s.add(w);
      spell = s;
      cache.clear();
      spellState.set((st) => ({ n: st.n + 1, ready: true }));
    })().catch((e) => {
      console.warn('QWrite spelling: dictionary not loaded', e);
    });
  return loading;
}

/** Whether `word` is spelt right (true until the dictionary has loaded). */
export function isCorrect(word: string): boolean {
  if (!spell) {
    void loadSpelling();
    return true;
  }
  const known = cache.get(word);
  if (known !== undefined) return known;
  const ok = spell.correct(word);
  if (cache.size > 50000) cache.clear();
  cache.set(word, ok);
  return ok;
}

/** Up to `max` corrections, closest first. */
export function suggestions(word: string, max = 6): string[] {
  if (!spell) return [];
  return rankSuggestions(word, spell.suggest(word)).slice(0, max);
}

/** Add a word to the user's own list (kept in this app, all documents). */
export function addWord(word: string): void {
  const list = personal();
  if (!list.includes(word)) {
    list.push(word);
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
      /* storage unavailable: this session only */
    }
  }
  spell?.add(word);
  cache.set(word, true);
  spellState.set((st) => ({ n: st.n + 1 }));
}
