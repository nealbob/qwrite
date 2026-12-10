/**
 * Code blocks in the visual editor: a language box on each block (the fence's language class) and
 * syntax highlighting with the same Lezer parsers the source editor uses (../source/language.ts).
 */
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';
import { Decoration, DecorationSet, type EditorView, type NodeView } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { LanguageDescription } from '@codemirror/language';
import { highlightTree, classHighlighter } from '@lezer/highlight';
import type { PandocAttr } from '@qwrite/core/types';
import { codeLanguages } from '../source/language';

const CHUNK_CLASS = 'qw-chunk';

/** The block's language: its first class that is not a qwrite marker. */
export function codeLang(attr: PandocAttr): string {
  return attr[1].find((c) => !c.startsWith('qw-')) ?? '';
}

/** `attr` with its language class set to `lang` (or removed when empty); other classes kept. */
export function withCodeLang(attr: PandocAttr, lang: string): PandocAttr {
  const old = codeLang(attr);
  const rest = attr[1].filter((c) => c !== old);
  return [attr[0], lang ? [lang, ...rest] : rest, attr[2]];
}

const COMMON = ['python', 'r', 'julia', 'javascript', 'typescript', 'bash', 'sql', 'json', 'yaml', 'html', 'css', 'latex', 'markdown', 'cpp', 'java', 'rust', 'go'];
let datalist: HTMLDataListElement | null = null;
function languageList(): string {
  if (!datalist) {
    datalist = document.createElement('datalist');
    datalist.id = 'qw-code-langs';
    for (const l of COMMON) datalist.append(new Option(l));
    document.body.append(datalist);
  }
  return datalist.id;
}

/** pre > code holds the text; a language box sits over its top-right corner. */
export function codeBlockView(node: PMNode, view: EditorView, getPos: () => number | undefined): NodeView {
  const dom = document.createElement('div');
  dom.className = 'qw-code';
  const pre = document.createElement('pre');
  pre.spellcheck = false;
  const code = document.createElement('code');
  pre.append(code);
  const box = document.createElement('input');
  box.className = 'qw-code-lang';
  box.placeholder = 'language';
  box.spellcheck = false;
  box.setAttribute('list', languageList());
  box.contentEditable = 'false';
  dom.append(pre, box);

  let cur = node;
  const chunk = () => (cur.attrs.pattr as PandocAttr)[1].includes(CHUNK_CLASS);
  const show = () => {
    const attr = cur.attrs.pattr as PandocAttr;
    const info = attr[2].find(([k]) => k === 'qw-info')?.[1];
    // Executable chunk options (`{r, echo=FALSE}`) are edited in source; the box only shows them.
    box.readOnly = chunk();
    box.title = chunk() ? 'Executable chunk (edit its options in source view)' : 'Code language (for syntax highlighting)';
    if (document.activeElement !== box) box.value = chunk() ? info ?? `{${codeLang(attr)}}` : codeLang(attr);
    box.classList.toggle('is-empty', !box.value);
  };
  const commit = () => {
    const pos = getPos();
    if (pos === undefined || chunk()) return;
    const lang = box.value.trim().replace(/^\{?\.?/, '').replace(/\}$/, '').replace(/[^\w+#-]/g, '');
    const attr = cur.attrs.pattr as PandocAttr;
    if (lang === codeLang(attr)) return show();
    view.dispatch(view.state.tr.setNodeAttribute(pos, 'pattr', withCodeLang(attr, lang)));
  };
  box.addEventListener('change', commit);
  box.addEventListener('blur', () => {
    commit();
    show();
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      if (e.key === 'Escape') box.value = codeLang(cur.attrs.pattr as PandocAttr);
      commit();
      view.focus();
    }
  });
  show();

  return {
    dom,
    contentDOM: code,
    update(n) {
      if (n.type !== cur.type) return false;
      cur = n;
      show();
      return true;
    },
    stopEvent: (e) => e.target === box,
    ignoreMutation: (m) => m.target === box || (m.type !== 'selection' && !code.contains(m.target)),
  };
}

const key = new PluginKey<DecorationSet>('qwCodeHighlight');

/** Highlight decorations, cached per (immutable) node so unchanged blocks are not re-parsed. */
const cache = new WeakMap<PMNode, Array<[number, number, string]>>();
const loading = new Set<LanguageDescription>();

function tokens(node: PMNode, onLoad: () => void): Array<[number, number, string]> | null {
  const hit = cache.get(node);
  if (hit) return hit;
  const lang = codeLang(node.attrs.pattr as PandocAttr);
  const desc = lang ? codeLanguages(lang) : null;
  if (!desc) return null;
  if (!desc.support) {
    if (!loading.has(desc)) {
      loading.add(desc);
      desc.load().then(onLoad, () => {
        loading.delete(desc);
      });
    }
    return null;
  }
  const out: Array<[number, number, string]> = [];
  try {
    const tree = desc.support.language.parser.parse(node.textContent);
    highlightTree(tree, classHighlighter, (from, to, cls) => out.push([from, to, cls]));
  } catch {
    /* a parser that cannot run outside CodeMirror: leave the block plain */
  }
  cache.set(node, out);
  return out;
}

/** True when `tr` only edits inline content inside a non-codeBlock textblock (existing highlights just map). */
function isOutsideCodeEdit(tr: Transaction, oldDoc: PMNode): boolean {
  if (!tr.steps.length) return true;
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i];
    if (!(step instanceof ReplaceStep)) return false;
    const slice = step.slice;
    if (slice.openStart !== 0 || slice.openEnd !== 0) return false;
    for (let j = 0; j < slice.content.childCount; j++) {
      if (!slice.content.child(j).isInline) return false;
    }
    const docBefore = tr.docs[i] ?? oldDoc;
    const $from = docBefore.resolve(step.from);
    const $to = docBefore.resolve(step.to);
    if (!$from.sameParent($to) || !$from.parent.isTextblock || $from.parent.type.name === 'codeBlock') return false;
  }
  return true;
}

function decorate(doc: PMNode, onLoad: () => void): DecorationSet {
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return !node.isTextblock;
    for (const [from, to, cls] of tokens(node, onLoad) ?? []) decos.push(Decoration.inline(pos + 1 + from, pos + 1 + to, { class: cls }));
    return false;
  });
  return DecorationSet.create(doc, decos);
}

export function codeHighlightPlugin(): Plugin {
  let view: EditorView | null = null;
  const onLoad = () => view && !view.isDestroyed && view.dispatch(view.state.tr.setMeta(key, true));
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_c, state) => decorate(state.doc, onLoad),
      apply: (tr, set, old) => {
        if (tr.getMeta(key)) return decorate(tr.doc, onLoad);
        if (!tr.docChanged) return set;
        if (isOutsideCodeEdit(tr, old.doc)) return set.map(tr.mapping, tr.doc);
        return decorate(tr.doc, onLoad);
      },
    },
    view(v) {
      view = v;
      return { destroy: () => (view = null) };
    },
    props: { decorations: (state) => key.getState(state) },
  });
}
