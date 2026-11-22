/**
 * Inline `@` suggestions: typing @ followed by letters offers citation keys
 * from the bibliography and cross-reference labels present in the document.
 */
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { BibEntry } from '@qwrite/core/types';
import type { XrefTarget } from './derived';
import { XREF_NAMES } from './derived';
import { bibAuthorYear, bibTitle } from '../ui/bibFormat';

export interface SuggestItem {
  key: string;
  kind: 'cite' | 'xref';
  label: string;
  detail: string;
}

const TRIGGER_RE = /(?:^-?|[\s([;]-?)@([\w:.#$%&\-+?<>~/]*)$/;

export interface SuggestMatch {
  query: string;
  from: number;
  to: number;
  /**
   * Inside an open `[`: a bracketed citation being typed. Picking then writes `@key` as text, and
   * the closing `]` turns the whole bracket into a citation (with its prefixes and suffixes).
   */
  bracket: boolean;
}

/** The @query just before the cursor, if any. */
export function findSuggestMatch(state: EditorState): SuggestMatch | null {
  const sel = state.selection;
  if (!sel.empty) return null;
  const $from = sel.$from;
  if (!$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 80), $from.parentOffset, undefined, '￼');
  const m = TRIGGER_RE.exec(before);
  if (!m) return null;
  const query = m[1];
  const head = before.slice(0, m.index + m[0].length - query.length - 1);
  const bracket = head.lastIndexOf('[') > head.lastIndexOf(']') && !/\^\[[^\]]*$/.test(head);
  // `-@key` (year only) means something only inside brackets.
  if (!bracket && head.endsWith('-')) return null;
  return { query, from: sel.from - query.length - 1, to: sel.from, bracket };
}

/**
 * Does a cross-reference target match the search text? Every word of the query must occur in the
 * label, the kind ("figure"), the number ("2.1", "Figure 2") or the caption / heading text.
 */
export function matchXref(x: XrefTarget, query: string): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = `${x.label} ${XREF_NAMES[x.kind]} ${x.kind} ${x.number} ${XREF_NAMES[x.kind]} ${x.number} ${x.text}`.toLowerCase();
  return terms.every((t) => hay.includes(t.replace(/^@/, '')));
}

export function suggestItems(query: string, bib: BibEntry[], xrefs: Record<string, XrefTarget>, limit = 12): SuggestItem[] {
  const q = query.toLowerCase();
  const out: SuggestItem[] = [];
  for (const x of Object.values(xrefs)) {
    if (matchXref(x, query))
      out.push({ key: x.label, kind: 'xref', label: x.label, detail: `${XREF_NAMES[x.kind]} ${x.number}${x.text ? ' · ' + x.text : ''}` });
  }
  for (const e of bib) {
    const hay = `${e.id} ${bibAuthorYear(e)} ${bibTitle(e)}`.toLowerCase();
    if (q.split(/\s+/).filter(Boolean).every((t) => hay.includes(t))) out.push({ key: e.id, kind: 'cite', label: e.id, detail: `${bibAuthorYear(e)} — ${bibTitle(e)}` });
  }
  out.sort((a, b) => Number(!a.key.toLowerCase().startsWith(q)) - Number(!b.key.toLowerCase().startsWith(q)));
  return out.slice(0, limit);
}

export const suggestKey = new PluginKey('qwSuggest');

export interface SuggestHooks {
  onChange(match: SuggestMatch | null, view: EditorView): void;
  onKeyDown(event: KeyboardEvent): boolean;
}

export function suggestPlugin(hooks: SuggestHooks): Plugin {
  return new Plugin({
    key: suggestKey,
    view: () => ({
      update: (view) => hooks.onChange(findSuggestMatch(view.state), view),
    }),
    props: {
      handleKeyDown: (_view, event) => hooks.onKeyDown(event),
    },
  });
}
