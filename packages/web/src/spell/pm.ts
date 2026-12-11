/**
 * Spelling underlines in the visual editor, from QWrite's own checker (see checker.ts). Chromium's
 * is switched off there: it misses text that arrives by paste, load or mode switch, and is slow.
 *
 * The whole document is checked once; after that only the text blocks an edit touched. The word the
 * caret is typing stays clean until the caret leaves it.
 */
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { isCorrect, spellState } from './checker';
import { words } from './words';

interface SpellPM {
  decos: DecorationSet;
  typing: number | null;
}

export const spellKey = new PluginKey<SpellPM>('qwSpell');
const REFRESH = 'qwSpellRefresh';
const attrs = { class: 'qw-misspelt' };

function blockDecos(block: PMNode, pos: number, typing: number | null, out: Decoration[]) {
  if (block.type.spec.code) return;
  // One character per document position, so offsets map straight back.
  let text = '';
  block.forEach((child) => {
    if (child.isText && !child.marks.some((m) => m.type.spec.code)) text += child.text;
    else text += ' '.repeat(child.nodeSize);
  });
  const base = pos + 1;
  for (const w of words(text)) {
    const f = base + w.from;
    const t = base + w.to;
    if (typing !== null && f < typing && typing <= t) continue;
    if (!isCorrect(w.word)) out.push(Decoration.inline(f, t, attrs));
  }
}

function scanAll(doc: PMNode, typing: number | null): DecorationSet {
  const out: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      blockDecos(node, pos, typing, out);
      return false;
    }
    return !node.type.spec.code;
  });
  return DecorationSet.create(doc, out);
}

/** The text blocks (position, node) touching [from, to]. */
function blocksIn(doc: PMNode, from: number, to: number, into: Map<number, PMNode>) {
  const a = Math.max(0, Math.min(from, doc.content.size));
  const z = Math.max(a, Math.min(to, doc.content.size));
  doc.nodesBetween(a, z, (node, pos) => {
    if (node.isTextblock) {
      into.set(pos, node);
      return false;
    }
    return true;
  });
}

function typingAt(tr: Transaction, state: EditorState): number | null {
  const sel = state.selection;
  if (!tr.docChanged || !sel.empty || tr.getMeta('paste') || tr.getMeta('uiEvent') === 'drop') return null;
  const before = sel.$from.nodeBefore;
  return before?.isText && /\p{L}$/u.test(before.text ?? '') ? sel.from : null;
}

export function spellPlugin(): Plugin<SpellPM> {
  return new Plugin<SpellPM>({
    key: spellKey,
    state: {
      init: (_, state) => ({ decos: scanAll(state.doc, null), typing: null }),
      apply(tr, prev, _old, state) {
        if (tr.getMeta(REFRESH)) return { decos: scanAll(state.doc, prev.typing), typing: prev.typing };
        const typing = typingAt(tr, state);
        if (!tr.docChanged && !tr.selectionSet) return prev;
        if (!tr.docChanged && typing === prev.typing) return prev;
        const blocks = new Map<number, PMNode>();
        if (tr.docChanged) {
          tr.mapping.maps.forEach((map, i) =>
            map.forEach((_s, _e, from, to) => {
              const rest = tr.mapping.slice(i + 1);
              blocksIn(state.doc, rest.map(from, -1), rest.map(to, 1), blocks);
            }),
          );
        }
        const oldTyping = prev.typing === null ? null : tr.mapping.map(prev.typing);
        if (oldTyping !== null) blocksIn(state.doc, oldTyping, oldTyping, blocks);
        if (typing !== null) blocksIn(state.doc, typing, typing, blocks);
        let decos = prev.decos.map(tr.mapping, state.doc);
        if (blocks.size) {
          const out: Decoration[] = [];
          for (const [pos, node] of blocks) {
            decos = decos.remove(decos.find(pos, pos + node.nodeSize));
            blockDecos(node, pos, typing, out);
          }
          decos = decos.add(state.doc, out);
        }
        return { decos, typing };
      },
    },
    props: {
      decorations: (state) => spellKey.getState(state)?.decos,
    },
    view(view) {
      const off = spellState.subscribe(() =>
        queueMicrotask(() => {
          if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(REFRESH, true).setMeta('addToHistory', false));
        }),
      );
      return { destroy: off };
    },
  });
}

/** The underlined misspelling at `pos`, if any. */
export function misspeltAtPM(state: EditorState, pos: number): { from: number; to: number; word: string } | null {
  const d = spellKey.getState(state)?.decos.find(pos, pos)[0];
  return d ? { from: d.from, to: d.to, word: state.doc.textBetween(d.from, d.to).replace(/’/g, "'") } : null;
}
