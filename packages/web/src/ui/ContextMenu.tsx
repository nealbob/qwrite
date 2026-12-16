/**
 * The right-click menu.
 *
 * Spelling in both editors comes from QWrite's own checker (spell/), so its corrections lead the
 * menu on an underlined word, in the browser and the desktop app alike.
 *
 * Desktop app: shown on every right-click. Electron draws no menu of its own and passes the page
 * what only it knows (edit flags; spelling in other text fields) via desktop.onContextMenu. In the visual editor
 * it fits what was clicked (spelling, a citation, link, figure, equation, footnote, tracked change
 * or comment, then the clipboard, then Insert / Paragraph style); anywhere else that takes text
 * (source mode, a comment box, a field) it is a short Cut / Copy / Paste menu.
 *
 * Browser: a page cannot add to the browser's menu, so this menu appears only when it adds
 * something (a misspelling, inside a selection, or on one of the things above) and the
 * browser's own menu opens everywhere else. Shift+right-click always gets the browser menu.
 *
 * Left-click on an object still opens its editor directly; here that same action comes first ("Edit
 * citation…"). Table cells keep their own menu (table/TableUI.tsx).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getMarkRange, type Editor } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { ChevronRight } from 'lucide-react';
import { useAppState, useController } from './context';
import { desktop, type DesktopContextMenu } from '../desktop';
import { citeData, isXrefCite } from '../editor/derived';
import { misspeltAtPM } from '../spell/pm';
import { addWord, suggestions } from '../spell/checker';
import { headingPos } from '../editor/xrefLinks';
import { applyStyle, styleLabel } from '../editor/paraStyle';
import { openInsertTable } from '../table/TableUI';
import { setPanes } from './panes';
import { isMac } from './modeKey';
import { setSourcePrefs, sourcePrefs } from '../source/prefs';
import { inCover } from '../editor/cover';
import { lookupMeta, metaKeys } from '../pandoc/shortcode';
import { openCoverSettings } from '../editor/nodeviews/CoverView';
import { usesQwriteStyles } from './Page';
import { isDeck } from '../page/style';
import { tocEnabled } from '../page/frontmatter';
import { aiUi, openAiPrompt, startAiRun } from '../ai/store';
import type { DocController } from '../editor/controller';
import type { PopoverTarget } from '../state/app';

export type MenuItem = { label: string; hint?: string; run?: () => void; disabled?: boolean; strong?: boolean; sub?: MenuItem[] } | 'sep';

const mod = isMac ? '⌘' : 'Ctrl+';
type EditCmd = 'cut' | 'copy' | 'paste' | 'pasteAndMatchStyle' | 'selectAll';
const PARA_STYLES = ['0', '1', '2', '3', '4', '1u', '2u', '3u', 'note', 'tb-title', 'tb-subtitle'];
/** Node types with an editor of their own (left-click opens it). */
const OBJECTS = new Set(['cite', 'footnote', 'mathInline', 'equation', 'figure', 'image']);

/** What a right-click in the visual editor landed on. */
export interface EditorHit {
  pos: number;
  inSelection: boolean;
  /** A node with its own editor, and its position. */
  node: { node: PMNode; pos: number; el: HTMLElement } | null;
  link: { href: string; from: number; to: number } | null;
  changeId: string | null;
  threadId: string | null;
}

/**
 * The document position under the pointer. The browser's caret-from-point first: it follows the
 * same hit-testing as the click, which stays right when the page is zoomed (CSS zoom), where
 * ProseMirror's coordinate lookup can drift by a line.
 */
function clickPos(view: Editor['view'], e: MouseEvent): number | null {
  const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
  // Not inside a widget (a slide's number, a page break): its text maps to the position next to it, not under the pointer.
  const host = r?.startContainer.nodeType === 1 ? (r.startContainer as Element) : r?.startContainer.parentElement;
  if (r && view.dom.contains(r.startContainer) && !host?.closest('[contenteditable="false"]')) {
    try {
      return view.posAtDOM(r.startContainer, r.startOffset);
    } catch {
      /* fall through */
    }
  }
  return view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos ?? null;
}

function hitAt(editor: Editor, e: MouseEvent): EditorHit | null {
  const view = editor.view;
  const at = { pos: clickPos(view, e) };
  if (at.pos === null) return null;
  const doc = view.state.doc;
  const target = e.target as HTMLElement;
  const { selection } = view.state;
  // Objects are React node views: their wrapper's class names the node type (node-cite, node-figure…).
  let node: EditorHit['node'] = null;
  const wrap = target.closest('.react-renderer') as HTMLElement | null;
  const type = wrap && [...wrap.classList].find((k) => k.startsWith('node-'))?.slice(5);
  if (wrap && type && OBJECTS.has(type) && view.dom.contains(wrap) && (type !== 'figure' || target.closest('.qw-figure-img'))) {
    let p: number | null = null;
    try {
      p = view.posAtDOM(wrap, 0);
    } catch {
      p = null;
    }
    // An atom's wrapper maps to the position before it; a node with content (a figure) to just inside it.
    const pos = p === null ? null : doc.nodeAt(p)?.type.name === type ? p : p > 0 && doc.nodeAt(p - 1)?.type.name === type ? p - 1 : null;
    const n = pos === null ? null : doc.nodeAt(pos);
    const el = (target.closest('.qw-figure-img img, .qw-img img') as HTMLElement | null) ?? wrap;
    if (n && pos !== null) node = { node: n, pos, el };
  }
  let link: EditorHit['link'] = null;
  const anchor = target.closest('a[href]');
  if (!node && anchor && view.dom.contains(anchor)) {
    const type = view.state.schema.marks.link;
    let start: number | null = null;
    try {
      start = view.posAtDOM(anchor, 0);
    } catch {
      start = null;
    }
    const range = type && start !== null ? getMarkRange(doc.resolve(start), type) : undefined;
    const mark = range && doc.nodeAt(range.from)?.marks.find((m) => m.type === type);
    if (range && mark) link = { href: String(mark.attrs.href ?? ''), ...range };
  }
  const inSelection = !selection.empty && at.pos >= selection.from && at.pos <= selection.to;
  return {
    pos: node ? node.pos : at.pos,
    inSelection,
    node,
    link,
    changeId: target.closest('[data-change]')?.getAttribute('data-change') ?? null,
    threadId: target.closest('[data-cid]')?.getAttribute('data-cid') || null,
  };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const rectOf = (el: Element): PopoverTarget['rect'] => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, bottom: r.bottom, right: r.right };
};

/** The menu for a right-click in the visual editor. */
type Misspelt = { from: number; to: number; word: string };

/** Corrections for a misspelt word (QWrite's own checker), then Add to dictionary. */
function spellItems(m: Misspelt, replace: (text: string) => void): MenuItem[] {
  const list = suggestions(m.word, 5);
  const out: MenuItem[] = list.map((s) => ({ label: s, strong: true, run: () => replace(s) }));
  if (!list.length) out.push({ label: 'No spelling suggestions', disabled: true });
  out.push({ label: 'Add to dictionary', run: () => addWord(m.word) });
  return out;
}

export function editorItems(c: DocController, editor: Editor, hit: EditorHit, spell: Misspelt | null): MenuItem[] {
  const view = editor.view;
  const out: MenuItem[] = [];
  const sep = () => out.length && out[out.length - 1] !== 'sep' && out.push('sep');
  const focus = () => view.focus();

  if (spell) {
    out.push(
      ...spellItems(spell, (text) => {
        view.dispatch(view.state.tr.insertText(text, spell.from, spell.to));
        focus();
      }),
    );
    sep();
  }

  // On the cover page: its settings (picture, placement, colours), in the Styles tab.
  if (inCover(editor, hit.pos)) {
    out.push({ label: 'Cover settings…', strong: true, run: () => openCoverSettings(c) });
    sep();
  }

  const obj = hit.node;
  if (obj) {
    const { node, pos, el } = obj;
    const pop = (kind: PopoverTarget['kind'], anchor: Element = el) => () => c.openPopover({ kind, pos, rect: rectOf(anchor) });
    const name = node.type.name;
    if (name === 'cite' && isXrefCite(node.attrs.data)) {
      const keys = citeData(node.attrs.data).citations.map((x) => x.citationId);
      for (const k of keys.slice(0, 3)) {
        const t = c.store.get().derived.xrefs[k];
        out.push({ label: keys.length > 1 ? `Go to ${k}` : 'Go to target', disabled: !t, run: () => t && c.scrollToPos(t.pos) });
      }
    } else if (name === 'cite') {
      out.push({ label: 'Edit citation…', strong: true, run: pop('cite') });
      const keys = citeData(node.attrs.data).citations.map((x) => x.citationId);
      for (const k of keys.slice(0, 3)) {
        const entry = document.getElementById(`ref-${k}`);
        out.push({
          label: keys.length > 1 ? `Go to reference: ${k}` : 'Go to reference entry',
          disabled: !entry,
          run: () => document.getElementById(`ref-${k}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
        });
      }
    } else if (name === 'footnote') out.push({ label: 'Edit footnote…', strong: true, run: pop('footnote') });
    else if (name === 'mathInline' || name === 'equation') {
      out.push({ label: name === 'equation' ? 'Edit equation…' : 'Edit math…', strong: true, run: pop(name === 'equation' ? 'equation' : 'math') });
      out.push({ label: 'Copy LaTeX', run: () => void navigator.clipboard.writeText(String(node.attrs.tex ?? '')).catch((e) => c.toast(errText(e))) });
    } else if (name === 'figure') out.push({ label: 'Edit figure…', strong: true, run: pop('figureLabel') });
    else if (name === 'image') out.push({ label: 'Edit picture…', strong: true, run: pop('figureLabel') });
    out.push({
      label: 'Delete',
      run: () => {
        const cur = view.state.doc.nodeAt(pos);
        if (cur) view.dispatch(view.state.tr.delete(pos, pos + cur.nodeSize));
        focus();
      },
    });
    sep();
  }

  const link = hit.link;
  if (link) {
    const internal = link.href.startsWith('#');
    out.push({
      label: internal ? 'Go to link target' : 'Open link',
      strong: true,
      run: () => {
        if (!internal) return void window.open(link.href, '_blank', 'noopener');
        const p = headingPos(view.state.doc, link.href.slice(1));
        if (p !== null) c.scrollToPos(p);
        else document.getElementById(link.href.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      },
    });
    out.push({
      label: 'Edit link…',
      run: () => {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, link.from, link.to)));
        const r = view.coordsAtPos(link.from);
        c.openPopover({ kind: 'link', pos: link.from, rect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right } });
      },
    });
    out.push({ label: 'Copy link address', run: () => void navigator.clipboard.writeText(link.href).catch((e) => c.toast(errText(e))) });
    out.push({
      label: 'Remove link',
      run: () => {
        view.dispatch(view.state.tr.removeMark(link.from, link.to, view.state.schema.marks.link));
        focus();
      },
    });
    sep();
  }

  if (hit.changeId) {
    const id = hit.changeId;
    out.push({ label: 'Accept change', run: () => void c.review.accept(id) });
    out.push({ label: 'Reject change', run: () => void c.review.reject(id) });
    sep();
  }
  if (hit.threadId) {
    const id = hit.threadId;
    out.push({
      label: 'Reply to comment…',
      run: () => {
        c.store.set({ sideTab: 'comments' });
        setPanes({ right: true });
        c.review.activateThread(id);
      },
    });
    out.push({ label: 'Resolve comment', run: () => void c.review.resolve(id) });
    sep();
  }

  const hasSel = !view.state.selection.empty;
  const clip = (cmd: 'cut' | 'copy') => () => {
    focus();
    if (desktop?.edit) desktop.edit(cmd);
    else if (!document.execCommand(cmd)) c.toast(`Could not ${cmd}: use ${mod}${cmd === 'cut' ? 'X' : 'C'}.`);
  };
  const pastePlain = async () => {
    focus();
    try {
      const text = await navigator.clipboard.readText();
      if (text) view.pasteText(text);
    } catch {
      c.toast(`Clipboard access was blocked: use ${mod}V.`);
    }
  };
  out.push({ label: 'Cut', hint: `${mod}X`, disabled: !hasSel, run: clip('cut') });
  out.push({ label: 'Copy', hint: `${mod}C`, disabled: !hasSel, run: clip('copy') });
  if (desktop?.edit) {
    out.push({ label: 'Paste', hint: `${mod}V`, run: () => (focus(), desktop?.edit?.('paste')) });
    out.push({ label: 'Paste as plain text', hint: isMac ? '⌘⇧V' : 'Ctrl+Shift+V', run: () => void pastePlain() });
  } else out.push({ label: 'Paste', hint: `${mod}V`, run: () => void pastePlain() });
  sep();

  // With nothing selected, the comment is placed where the pointer is.
  if (!obj) {
    out.push({ label: 'Comment', hint: isMac ? '⌘⌥M' : 'Ctrl+Alt+M', run: () => c.review.openComposer() });
    // Context-aware AI quick prompts submenu: Selection -> Section (if right-clicked on a heading) -> Document.
    const hitParent = view.state.doc.resolve(hit.pos).parent;
    const hitHeading = !hasSel && hitParent.type.name === 'heading' ? hitParent.textContent.trim() : '';
    const ctxScope = hasSel ? 'selection' : hitHeading ? 'section' : 'document';
    const scopeHint = ctxScope === 'selection' ? 'Selection' : ctxScope === 'section' ? `Section: ${hitHeading.slice(0, 22)}` : 'Document';
    const quickPrompts = aiUi.get().config?.quickPrompts ?? [];
    const aiSub: MenuItem[] = quickPrompts.map((qp) => ({
      label: qp.label,
      hint: qp.shortcut,
      run: () => {
        c.store.set({ sideTab: 'ai' });
        setPanes({ right: true });
        if (qp.usesScope) aiUi.set({ scopeOverride: ctxScope });
        void c.flush().catch(() => {}).then(() =>
          startAiRun({
            quickPromptId: qp.id,
            ...(qp.usesScope ? { scope: ctxScope } : {}),
            ...(qp.usesScope && ctxScope === 'section' && hitHeading ? { section: hitHeading } : {}),
          }).catch(() => {}),
        );
      },
    }));
    if (aiSub.length) aiSub.push('sep');
    aiSub.push({
      label: 'Custom prompt…',
      run: () => {
        if (ctxScope === 'section' && hitHeading) {
          // Move caret onto the clicked heading so the AI tab picks up that exact section.
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, hit.pos)));
        }
        openAiPrompt(c, ctxScope);
      },
    });
    out.push({ label: 'AI actions', hint: scopeHint, sub: aiSub });
    if (hasSel && !link)
      out.push({
        label: 'Link…',
        hint: `${mod}K`,
        run: () => {
          const r = view.coordsAtPos(view.state.selection.from);
          c.openPopover({ kind: 'link', pos: view.state.selection.from, rect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right } });
        },
      });
  }
  if (!obj && !link) {
    const docMeta = c.store.get().payload?.meta as Record<string, unknown> | undefined;
    const deck = isDeck(docMeta);
    const derived = c.store.get().derived;
    // On a qwrite template the table of contents is placed here (::: {.toc-here}); otherwise Quarto's (toc: true).
    const tocItem: MenuItem = usesQwriteStyles(docMeta)
      ? { label: 'Table of contents', hint: derived.tocPos !== null ? 'go to existing' : undefined, run: () => c.insertToc() }
      : {
          label: 'Table of contents',
          hint: tocEnabled(docMeta) ? 'on' : undefined,
          disabled: tocEnabled(docMeta),
          run: () => void c.saveFrontMatter({ toc: true }, []).catch((e) => c.toast(errText(e))),
        };
    out.push({
      label: 'Insert',
      sub: [
        ...(deck
          ? []
          : [
              tocItem,
              { label: 'Reference list', hint: derived.refsPos !== null ? 'go to existing' : undefined, run: () => c.insertRefs() },
              'sep' as const,
            ]),
        { label: 'Citation…', run: () => c.store.set({ dialog: 'cite' }) },
        { label: 'Cross-reference…', run: () => c.store.set({ dialog: 'xref' }) },
        { label: 'Footnote', run: () => c.insertFootnote() },
        'sep',
        { label: 'Equation', run: () => c.insertMath(true) },
        { label: 'Inline math', run: () => c.insertMath(false) },
        { label: 'Image / figure…', run: () => c.store.set({ dialog: 'figure' }) },
        { label: 'Table…', run: openInsertTable },
        { label: 'Code block', run: () => c.insertCodeBlock() },
        { label: 'Page break', run: () => c.insertPageBreak() },
      ],
    });
    const meta = c.store.get().payload?.meta as Record<string, unknown> | undefined;
    const fields = metaKeys(meta);
    out.push({
      label: 'Insert metadata field',
      disabled: !fields.length,
      sub: fields.map((k) => ({ label: k, hint: (lookupMeta(meta, k) ?? '').slice(0, 24), run: () => c.insertMetaField(k) })),
    });
    out.push({
      label: 'Paragraph style',
      sub: PARA_STYLES.map((id) => ({
        label: styleLabel(id),
        run: () => {
          const tr = applyStyle(view.state, id);
          if (tr) view.dispatch(tr.scrollIntoView());
          focus();
        },
      })),
    });
  }
  while (out[out.length - 1] === 'sep') out.pop();
  return out;
}

/** The short menu for any other text field (desktop app). */
function fieldItems(p: DesktopContextMenu): MenuItem[] {
  const out: MenuItem[] = [];
  const edit = (cmd: EditCmd) => () => desktop?.edit?.(cmd);
  if (p.misspelledWord) {
    for (const s of p.suggestions.slice(0, 5)) out.push({ label: s, strong: true, run: () => desktop?.replaceMisspelling?.(s) });
    if (!p.suggestions.length) out.push({ label: 'No spelling suggestions', disabled: true });
    out.push({ label: 'Add to dictionary', run: () => desktop?.addToDictionary?.(p.misspelledWord) });
    out.push('sep');
  }
  if (p.isEditable) {
    out.push({ label: 'Cut', hint: `${mod}X`, disabled: !p.editFlags.canCut, run: edit('cut') });
    out.push({ label: 'Copy', hint: `${mod}C`, disabled: !p.editFlags.canCopy, run: edit('copy') });
    out.push({ label: 'Paste', hint: `${mod}V`, disabled: !p.editFlags.canPaste, run: edit('paste') });
    out.push('sep');
    out.push({ label: 'Select all', hint: `${mod}A`, disabled: !p.editFlags.canSelectAll, run: edit('selectAll') });
  } else if (p.selectionText.trim()) out.push({ label: 'Copy', hint: `${mod}C`, run: edit('copy') });
  return out;
}

/** Source-mode extras: show or hide comment markup. */
function sourceItems(): MenuItem[] {
  const hidden = sourcePrefs.get().hideComments;
  return [{ label: hidden ? 'Show comments' : 'Hide comments', run: () => setSourcePrefs({ hideComments: !hidden }) }];
}

/** Puts the caret where the right-click landed when it was outside the selection (an object gets selected). */
function moveSelection(editor: Editor, hit: EditorHit) {
  if (hit.inSelection) return;
  const { state, view } = editor;
  const sel = hit.node ? NodeSelection.create(state.doc, hit.node.pos) : TextSelection.near(state.doc.resolve(hit.pos));
  view.dispatch(state.tr.setSelection(sel));
}

export interface Open {
  x: number;
  y: number;
  items: MenuItem[];
  foot?: string;
}

export function ContextMenu({ editor }: { editor: Editor | null }) {
  const c = useController();
  const mode = useAppState((s) => s.mode);
  const [menu, setMenu] = useState<Open | null>(null);

  useEffect(() => {
    // Desktop: the DOM event comes first and says where; Electron's message follows with the spelling.
    let pending: { x: number; y: number; build: (spell: DesktopContextMenu | null) => Open | null; timer: ReturnType<typeof setTimeout> } | null = null;
    const show = (p: DesktopContextMenu | null) => {
      const job = pending;
      pending = null;
      if (job) clearTimeout(job.timer);
      const m = job ? job.build(p) : p ? { x: p.x, y: p.y, items: fieldItems(p) } : null;
      if (m && m.items.length) setMenu(m);
    };
    const onMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return; // the table menu, or our own menu
      if (e.shiftKey && !desktop) return; // the browser's menu
      const target = e.target as HTMLElement;
      // Source editor: the text-field menu (spelling, clipboard) plus Hide / Show comments.
      if (c.store.get().mode === 'source' && target.closest?.('.qw-source .cm-content')) {
        const sv = c.sourceView;
        const sp = sv?.misspeltAt(e.clientX, e.clientY) ?? null;
        const spell: MenuItem[] = sp && sv ? [...spellItems(sp, (text) => sv.replace(sp.from, sp.to, text)), 'sep'] : [];
        const build = (p: DesktopContextMenu | null): Open => ({
          x: e.clientX,
          y: e.clientY,
          items: [...spell, ...(p ? fieldItems(p) : []), 'sep' as const, ...sourceItems()].filter((it, i, a) => it !== 'sep' || (i > 0 && a[i - 1] !== 'sep')),
          foot: desktop?.onContextMenu ? undefined : 'Shift+right-click for the browser menu',
        });
        if (desktop?.onContextMenu) {
          if (pending) clearTimeout(pending.timer);
          pending = { x: e.clientX, y: e.clientY, build, timer: setTimeout(() => show(null), 400) };
          return;
        }
        e.preventDefault();
        setMenu(build(null));
        return;
      }
      const inEditor = !!editor && c.store.get().mode === 'visual' && editor.view.dom.contains(target);
      if (!inEditor) {
        // Desktop: Electron's message follows; it alone says whether this is a text field.
        if (pending) clearTimeout(pending.timer);
        pending = null;
        return;
      }
      const hit = hitAt(editor, e);
      if (!hit) return;
      const spell = misspeltAtPM(editor.state, hit.pos);
      const build = (): Open => ({ x: e.clientX, y: e.clientY, items: editorItems(c, editor, hit, spell), foot: desktop?.onContextMenu ? undefined : 'Shift+right-click for the browser menu' });
      if (desktop?.onContextMenu) {
        moveSelection(editor, hit);
        if (pending) clearTimeout(pending.timer);
        // Should Electron's message not come, open without spelling.
        pending = { x: e.clientX, y: e.clientY, build, timer: setTimeout(() => show(null), 400) };
        return;
      }
      // Browser: only where this menu adds something; elsewhere the browser's (with spelling).
      if (!spell && !hit.inSelection && !hit.node && !hit.link && !hit.changeId && !hit.threadId) return;
      e.preventDefault();
      moveSelection(editor, hit);
      setMenu(build());
    };
    window.addEventListener('contextmenu', onMenu);
    const off = desktop?.onContextMenu?.((p) => show(p));
    return () => {
      window.removeEventListener('contextmenu', onMenu);
      off?.();
      if (pending) clearTimeout(pending.timer);
    };
  }, [editor, c]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('blur', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('blur', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  // Switching Visual/Source closes it.
  useEffect(() => setMenu(null), [mode]);

  if (!menu) return null;
  return <MenuView menu={menu} onClose={() => setMenu(null)} />;
}

/** Keyboard: Up/Down move, Right opens a submenu, Left closes it, Enter runs, Escape closes. */
export function MenuView({ menu, onClose }: { menu: Open; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: menu.x, top: menu.y });
  const [hl, setHl] = useState<number>(-1);
  const [sub, setSub] = useState<{ i: number; hl: number } | null>(null);
  const items = menu.items;
  const actionable = (list: MenuItem[]) => list.map((it, i) => (it !== 'sep' && !it.disabled ? i : -1)).filter((i) => i >= 0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    setPos({ left: Math.max(4, Math.min(menu.x, window.innerWidth - w - 6)), top: Math.max(4, Math.min(menu.y, window.innerHeight - h - 6)) });
  }, [menu]);

  const run = (it: MenuItem) => {
    if (it === 'sep' || it.disabled || !it.run) return;
    onClose();
    it.run();
  };

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      const step = (list: MenuItem[], cur: number, dir: 1 | -1) => {
        const a = actionable(list);
        if (!a.length) return -1;
        const k = a.indexOf(cur);
        return a[k < 0 ? (dir > 0 ? 0 : a.length - 1) : (k + dir + a.length) % a.length];
      };
      const subList = sub && items[sub.i] !== 'sep' ? (items[sub.i] as Exclude<MenuItem, 'sep'>).sub : undefined;
      let handled = true;
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        if (sub && subList) setSub({ i: sub.i, hl: step(subList, sub.hl, dir) });
        else setHl(step(items, hl, dir));
      } else if (e.key === 'ArrowRight') {
        const it = items[hl];
        if (!sub && it && it !== 'sep' && it.sub) setSub({ i: hl, hl: step(it.sub, -1, 1) });
      } else if (e.key === 'ArrowLeft') setSub(null);
      else if (e.key === 'Enter') {
        if (sub && subList) {
          if (sub.hl >= 0) run(subList[sub.hl]);
        } else {
          const it = items[hl];
          if (it && it !== 'sep' && it.sub) setSub({ i: hl, hl: step(it.sub, -1, 1) });
          else if (it) run(it);
        }
      } else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  });

  const flipSub = pos.left + 2 * 230 > window.innerWidth;
  const renderList = (list: MenuItem[], highlight: number, inSub: boolean) =>
    list.map((it, i) =>
      it === 'sep' ? (
        <hr key={`sep${i}`} />
      ) : (
        <div key={`${i}${it.label}`} className="qw-ctx-row" onMouseEnter={() => !inSub && setSub(it.sub ? { i, hl: -1 } : null)}>
          <button
            role="menuitem"
            className={[i === highlight ? 'is-hl' : '', it.strong ? 'qw-ctx-strong' : ''].filter(Boolean).join(' ') || undefined}
            disabled={it.disabled}
            aria-haspopup={it.sub ? 'menu' : undefined}
            aria-expanded={it.sub ? sub?.i === i : undefined}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => (inSub ? setSub((s) => (s ? { ...s, hl: i } : s)) : setHl(i))}
            onClick={() => (it.sub ? setSub({ i, hl: -1 }) : run(it))}
          >
            <span>{it.label}</span>
            {it.hint && <kbd>{it.hint}</kbd>}
            {it.sub && <ChevronRight className="qw-ctx-caret" aria-hidden />}
          </button>
          {!inSub && it.sub && sub?.i === i && (
            <div className={`qw-popover qw-ctxmenu qw-ctx-subl${flipSub ? ' is-left' : ''}`} role="menu">
              {renderList(it.sub, sub.hl, true)}
            </div>
          )}
        </div>
      ),
    );

  return (
    <div ref={ref} className="qw-popover qw-ctxmenu" role="menu" style={{ left: pos.left, top: pos.top }} onContextMenu={(e) => e.preventDefault()}>
      {renderList(items, hl, false)}
      {menu.foot && <div className="qw-ctx-foot">{menu.foot}</div>}
    </div>
  );
}
