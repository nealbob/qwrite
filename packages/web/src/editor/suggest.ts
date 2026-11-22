/**
 * Inline `@` suggestions: typing @ followed by letters offers citation keys
 * from the bibliography and cross-reference labels present in the document.
 */
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { BibEntry, ZoteroHit } from '@qwrite/core/types';
import type { XrefTarget } from './derived';
import { XREF_NAMES, isUnnumberedSec } from './derived';
import { bibAuthorYear, bibTitle } from '../ui/bibFormat';

export interface SuggestItem {
  /** Citation key or label; for 'library' the Zotero item id (imported when picked). */
  key: string;
  kind: 'cite' | 'xref' | 'library';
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

/** What the list shows beside a label: "Figure 2 · caption", or for an unnumbered heading its text (it is inserted as a link). */
export function xrefDetail(x: XrefTarget): string {
  if (isUnnumberedSec(x)) return `Link: ${x.text || x.label} (unnumbered section)`;
  return `${XREF_NAMES[x.kind]} ${x.number}${x.text ? ' · ' + x.text : ''}`;
}

export function suggestItems(query: string, bib: BibEntry[], xrefs: Record<string, XrefTarget>, limit = 12): SuggestItem[] {
  const q = query.toLowerCase();
  const out: SuggestItem[] = [];
  for (const x of Object.values(xrefs)) {
    if (matchXref(x, query))
      out.push({ key: x.label, kind: 'xref', label: x.label, detail: xrefDetail(x) });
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

/**
 * Zotero matches as suggestions, after the bibliography's own: only items not already in the
 * bibliography (an imported one is offered under its key by `suggestItems`).
 */
export function libraryItems(hits: ZoteroHit[], local: SuggestItem[], limit = 6): SuggestItem[] {
  const keys = new Set(local.map((l) => l.key));
  return hits
    .filter((h) => !h.inBib && !(h.citationKey && keys.has(h.citationKey)))
    .slice(0, limit)
    .map((h) => ({
      key: h.id,
      kind: 'library' as const,
      label: h.citationKey ?? [h.authors, h.year].filter(Boolean).join(' '),
      // The label is the author and year unless the item has its own key: then they go here.
      detail: h.citationKey ? `${[h.authors, h.year].filter(Boolean).join(' ')} — ${h.title}` : h.title,
    }));
}

/** Everything the inline @ list shows: bibliography and labels, then Zotero (when its hits are for this query). */
export function allSuggestions(query: string, bib: BibEntry[], xrefs: Record<string, XrefTarget>, library: { query: string; hits: ZoteroHit[] }): SuggestItem[] {
  const local = suggestItems(query, bib, xrefs);
  return library.query === query ? [...local, ...libraryItems(library.hits, local)] : local;
}
