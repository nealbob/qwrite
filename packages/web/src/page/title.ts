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
 * The front-matter patch for committing `text` as the title: `set` when it changed, null when nothing
 * changes. An emptied field is not a change (the field goes back to the current title): only the
 * explicit "Remove title" button removes the key, so clearing it by mistake loses nothing.
 */
export function titlePatch(current: string | null, text: string): { set: Record<string, unknown>; unset: string[] } | null {
  const t = cleanTitle(text);
  if (!t) return null;
  if (t === current) return null;
  return { set: { title: t }, unset: [] };
}
