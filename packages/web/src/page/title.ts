/**
 * The document title at the top of the page (visual mode). It is the YAML `title:` field, edited in
 * place; the front matter is changed through `PATCH /api/doc/frontmatter`. No title = no `title` key.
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

/**
 * The front-matter patch for committing `text` as the title: `set` when it changed, `unset` when it
 * was emptied (the key is removed, not left blank), null when nothing changes.
 */
export function titlePatch(current: string | null, text: string): { set: Record<string, unknown>; unset: string[] } | null {
  const t = cleanTitle(text);
  if (!t) return current === null ? null : { set: {}, unset: ['title'] };
  if (t === current) return null;
  return { set: { title: t }, unset: [] };
}
