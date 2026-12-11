/**
 * Citations in source mode: `@` autocompletion from the bibliography and the
 * document's cross-reference labels, a hover card for a key, and a wavy
 * underline on keys that are not in the bibliography.
 *
 * The bibliography and labels live in the app store; the editor gets them
 * through a state field, updated with `setCiteContext`.
 */
import { autocompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, hoverTooltip, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import type { BibEntry, ZoteroHit } from '@qwrite/core/types';
import { libraryItems, suggestItems } from '../editor/suggest';
import { keyRef } from '../editor/citeModel';
import { XREF_NAMES, xrefKind, type XrefTarget } from '../editor/derived';
import { bibAuthorYear, bibTitle } from '../ui/bibFormat';

export interface CiteContext {
  bib: BibEntry[];
  xrefs: Record<string, XrefTarget>;
  /** The bibliography has been loaded (until then no key is flagged as missing). */
  loaded: boolean;
  /** Search the connected Zotero library ([] when none). */
  searchLibrary?: (q: string) => Promise<ZoteroHit[]>;
  /** Import a Zotero item into the bibliography; its citation key, or null. */
  importFromLibrary?: (id: string) => Promise<string | null>;
}

export const EMPTY_CITE_CONTEXT: CiteContext = { bib: [], xrefs: {}, loaded: false };

export const setCiteContext = StateEffect.define<CiteContext>();

interface Ctx extends CiteContext {
  ids: Set<string>;
}

const withIds = (c: CiteContext): Ctx => ({ ...c, ids: new Set(c.bib.map((e) => e.id)) });

const citeContextField = StateField.define<Ctx>({
  create: () => withIds(EMPTY_CITE_CONTEXT),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setCiteContext)) return withIds(e.value);
    return value;
  },
});

/** Labels Quarto treats as cross-references (never looked up in the bibliography). */
const XREF_LABEL = /^(fig|tbl|eq|sec|lst|thm|lem|cor|prp|cnj|def|exm|exr|nte)-/;

/** A citation key in the text: `@key`, `-@key` or `@{odd key}` (not an e-mail address). */
const KEY_RE = /(?<![\w@.])-?@(\{[^}\n]+\}|[A-Za-z0-9_](?:[\w:.#$%&\-+?<>~/]*[\w/])?)/g;

const SKIP_NODE = /Code|Frontmatter|FrontMatter|Comment|HTMLTag|URL/;

function inCode(state: EditorState, pos: number): boolean {
  for (let n: { name: string; parent: unknown } | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent as typeof n) {
    if (SKIP_NODE.test(n.name)) return true;
  }
  return false;
}

export interface KeyAt {
  key: string;
  from: number;
  to: number;
}

/** Every citation key in some text (positions relative to `offset`). */
export function findKeys(text: string, offset = 0): KeyAt[] {
  const out: KeyAt[] = [];
  KEY_RE.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = KEY_RE.exec(text)); ) {
    const at = m.index + m[0].indexOf('@');
    const key = m[1].startsWith('{') ? m[1].slice(1, -1) : m[1];
    out.push({ key, from: offset + at, to: offset + m.index + m[0].length });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Completion

export async function citeCompletions(context: CompletionContext): Promise<CompletionResult | null> {
  const word = context.matchBefore(/(?<![\w@.])-?@[\w:.#$%&\-+?<>~/]*$/);
  if (!word) return null;
  if (inCode(context.state, word.from)) return null;
  const at = word.text.indexOf('@');
  const query = word.text.slice(at + 1);
  const ctx = context.state.field(citeContextField);
  const items = suggestItems(query, ctx.bib, ctx.xrefs, 60);
  // Then the connected Zotero library: picking an item imports it into the bibliography.
  const hits = ctx.searchLibrary && query.length >= 2 ? await ctx.searchLibrary(query) : [];
  if (context.aborted) return null;
  const library = libraryItems(hits, items, 15);
  if (!items.length && !library.length) return null;
  const from = word.from + at;
  const importing = (id: string): Completion['apply'] => (view, _c, a, b) => {
    const typed = view.state.sliceDoc(a, b);
    void ctx.importFromLibrary?.(id).then((key) => {
      if (!key) return;
      const same = b <= view.state.doc.length && view.state.sliceDoc(a, b) === typed;
      const r = same ? { from: a, to: b } : view.state.selection.main;
      const insert = keyRef(key);
      view.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: { anchor: r.from + insert.length }, userEvent: 'input.complete' });
    });
  };
  return {
    from,
    filter: false,
    options: [
      ...items.map((it, i) => ({
        label: '@' + it.key,
        apply: keyRef(it.key),
        detail: it.detail,
        type: it.kind === 'xref' ? 'variable' : 'text',
        section: { name: it.kind === 'xref' ? 'Cross-references' : 'References', rank: it.kind === 'xref' ? 0 : 1 },
        boost: -i,
      })),
      ...library.map((it, i) => ({
        label: it.label,
        apply: importing(it.key),
        detail: it.detail,
        info: 'From your Zotero library: picking it adds it to the bibliography.',
        type: 'text',
        section: { name: 'From Zotero', rank: 2 },
        boost: -i,
      })),
    ],
  };
}

// ---------------------------------------------------------------------------
// Hover card

function keyAt(state: EditorState, pos: number): KeyAt | null {
  const line = state.doc.lineAt(pos);
  return findKeys(line.text, line.from).find((k) => pos >= k.from && pos <= k.to) ?? null;
}

function describe(ctx: Ctx, key: string): { head: string; body: string; missing: boolean } {
  const x = ctx.xrefs[key];
  if (x) return { head: `${XREF_NAMES[x.kind]} ${x.number}`, body: x.text, missing: false };
  if (xrefKind(key) || XREF_LABEL.test(key)) return { head: 'Cross-reference', body: 'No such label in the document (as last seen in Visual mode).', missing: true };
  const e = ctx.bib.find((b) => b.id === key);
  if (e) return { head: bibAuthorYear(e) || key, body: bibTitle(e), missing: false };
  return { head: key, body: ctx.loaded ? 'Not in the bibliography.' : 'Bibliography not loaded yet.', missing: ctx.loaded };
}

const citeHover = hoverTooltip((view, pos) => {
  const k = keyAt(view.state, pos);
  if (!k || inCode(view.state, k.from)) return null;
  return {
    pos: k.from,
    end: k.to,
    above: true,
    create: () => {
      const d = describe(view.state.field(citeContextField), k.key);
      const dom = document.createElement('div');
      dom.className = 'cm-qw-cite-tip';
      const head = document.createElement('div');
      head.className = d.missing ? 'cm-qw-cite-tip-head cm-qw-cite-tip-missing' : 'cm-qw-cite-tip-head';
      head.textContent = d.head;
      dom.appendChild(head);
      if (d.body) {
        const body = document.createElement('div');
        body.className = 'cm-qw-cite-tip-body';
        body.textContent = d.body;
        dom.appendChild(body);
      }
      return { dom };
    },
  };
});

// ---------------------------------------------------------------------------
// Missing keys

function missingDecorations(view: EditorView): DecorationSet {
  const ctx = view.state.field(citeContextField);
  const b = new RangeSetBuilder<Decoration>();
  if (!ctx.loaded || !ctx.ids.size) return b.finish();
  const mark = Decoration.mark({ class: 'cm-qw-cite-missing' });
  let last = 0;
  for (const { from, to } of view.visibleRanges) {
    // Visible ranges widened to whole lines can share a line (a fold): don't add its keys twice.
    const start = Math.max(view.state.doc.lineAt(from).from, last);
    const end = view.state.doc.lineAt(to).to;
    if (start >= end) continue;
    last = end;
    for (const k of findKeys(view.state.sliceDoc(start, end), start)) {
      if (XREF_LABEL.test(k.key) || ctx.ids.has(k.key) || inCode(view.state, k.from)) continue;
      b.add(k.from, k.to, mark);
    }
  }
  return b.finish();
}

const missingPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = missingDecorations(view);
    }
    update(u: ViewUpdate) {
      const ctxChanged = u.startState.field(citeContextField) !== u.state.field(citeContextField);
      if (u.docChanged || u.viewportChanged || ctxChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = missingDecorations(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

const citeTheme = EditorView.baseTheme({
  '.cm-qw-cite-missing': { textDecoration: 'underline wavy rgba(200,40,30,0.7)', textUnderlineOffset: '3px' },
  '.cm-qw-cite-tip': { padding: '5px 9px', maxWidth: '420px', fontFamily: 'var(--qw-sans, system-ui, sans-serif)', fontSize: '12.5px' },
  '.cm-qw-cite-tip-head': { fontWeight: '600' },
  '.cm-qw-cite-tip-missing': { color: '#b42318' },
  '.cm-qw-cite-tip-body': { opacity: '0.8', marginTop: '2px' },
  '.cm-tooltip-autocomplete .cm-completionDetail': { fontStyle: 'normal', opacity: '0.7', marginLeft: '0.8em' },
  '.cm-tooltip-autocomplete > ul': { maxWidth: 'min(640px, 90vw)' },
});

/** The citation extensions; `initial` is the bibliography and labels known when the state is made. */
export function citeExtensions(initial: CiteContext): Extension {
  return [
    citeContextField.init(() => withIds(initial)),
    autocompletion({ override: [citeCompletions], icons: false, activateOnTyping: true }),
    citeHover,
    missingPlugin,
    citeTheme,
  ];
}
