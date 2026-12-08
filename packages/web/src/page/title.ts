/**
 * The document title at the top of the page (visual mode). It is the YAML `title:` field, edited in
 * place; the front matter is changed through `PATCH /api/doc/frontmatter`. No title = no `title` key.
 * Subtitle, date, abstract and author names are edited in place the same way (see metaFieldPatch).
 */
import { Store } from '../state/store';

export interface TitleUi {
  /** The title field has focus (the style dropdown then shows "Title"). */
  focused: boolean;
  /** Insert > Title on a document without a title: show an empty field until it is committed or left. */
  adding: boolean;
  /** The title field should take focus (cleared once it has). */
  focusPending: boolean;
}

export const titleUi = new Store<TitleUi>({ focused: false, adding: false, focusPending: false });

/** Show an (empty) title field and focus it. */
export function requestTitle(): void {
  titleUi.set({ adding: true, focusPending: true });
}

/** The title as plain one-line text (newlines from pasting become spaces). */
export function cleanTitle(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ').replace(/ /g, ' ').trim();
}

/** Multi-line text (the abstract): newlines kept, trailing spaces on lines and at the end dropped. */
export function cleanMultiline(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/ /g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/^\s*\n/, '')
    .replace(/\s+$/, '');
}

export interface FmPatch {
  set: Record<string, unknown>;
  unset: string[];
}

/**
 * The front-matter patch for committing `text` as the value of `key` (a plain string field: title,
 * subtitle, date, abstract): `set` when it changed, null when nothing changes. An emptied field is
 * not a change (the field goes back to the current value): only the explicit remove button removes
 * the key, so clearing it by mistake loses nothing.
 */
export function metaFieldPatch(key: string, current: string | null, text: string, multiline = false): FmPatch | null {
  if (!multiline) {
    const t = cleanTitle(text);
    return !t || t === current ? null : { set: { [key]: t }, unset: [] };
  }
  const t = cleanMultiline(text);
  if (!t || t === cleanMultiline(current ?? '')) return null;
  // A `|` block keeps its final newline (`|-` would be a change nobody asked for).
  return { set: { [key]: current?.endsWith('\n') ? t + '\n' : t }, unset: [] };
}

/** The front-matter patch for committing `text` as the title (see metaFieldPatch). */
export function titlePatch(current: string | null, text: string): FmPatch | null {
  return metaFieldPatch('title', current, text);
}

/**
 * The name of author `a` when it can be edited in place: a plain string, or a map whose `name` is a
 * plain string (its other fields are kept). null otherwise (e.g. `name: {given, family}`).
 */
export function editableAuthorName(a: unknown): string | null {
  if (typeof a === 'string') return a;
  if (a && typeof a === 'object' && !Array.isArray(a)) {
    const n = (a as Record<string, unknown>).name;
    if (typeof n === 'string') return n;
  }
  return null;
}

/** The patch renaming author `index` of the `author:` value to `text` (only its name changes), or null. */
export function authorNamePatch(author: unknown, index: number, text: string): FmPatch | null {
  const list = Array.isArray(author) ? author : author == null ? [] : [author];
  const cur = list[index];
  const old = editableAuthorName(cur);
  const name = cleanTitle(text);
  if (old === null || !name || name === old) return null;
  const next = typeof cur === 'string' ? name : { ...(cur as Record<string, unknown>), name };
  if (!Array.isArray(author)) return { set: { author: next }, unset: [] };
  return { set: { author: list.map((a, i) => (i === index ? next : a)) }, unset: [] };
}
