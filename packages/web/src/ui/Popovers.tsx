import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PandocAttr } from '@qwrite/core/types';
import { api } from '../api';
import { renderTex } from '../editor/katex';
import { EMPTY_ATTR } from '../editor/schema';
import { setKv } from '../editor/nodeviews/attr';
import { filePath } from '../editor/schema';
import { inCover } from '../editor/cover';
import { openCoverSettings } from '../editor/nodeviews/CoverView';
import { KIND_NAME, KIND_PREFIX, collectLabels, labelKind, labelOf, referencesTo, renameReferences, setLabelOn, validateLabel, withPrefix } from '../editor/labels';
import type { DocController } from '../editor/controller';
import type { PopoverTarget } from '../state/app';
import { useAppState, useController } from './context';
import { placeBox } from './placement';
import { externalUrl } from './links';
import { CiteFields, CitePreview, LibraryHits, useLibraryHits } from './CiteFields';
import { parseCite, type CiteModel } from '../editor/citeModel';
import { suggestItems } from '../editor/suggest';

function nodeAt(c: DocController, pos: number, type: string) {
  const n = c.editor?.state.doc.nodeAt(pos);
  return n && n.type.name === type ? n : null;
}

function updateNode(c: DocController, pos: number, type: string, attrs: Record<string, unknown>) {
  const editor = c.editor;
  const n = editor && nodeAt(c, pos, type);
  if (!editor || !n) return;
  editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...n.attrs, ...attrs }));
}

function deleteNode(c: DocController, pos: number, type: string) {
  const editor = c.editor;
  const n = editor && nodeAt(c, pos, type);
  if (!editor || !n) return;
  editor.view.dispatch(editor.state.tr.delete(pos, pos + n.nodeSize));
}

/**
 * Floating panel next to its anchor, kept inside the viewport (shifted, flipped, scrolling).
 * Closed by Escape or a click outside (closing also discards a new, still empty equation or footnote).
 */
function Shell({ target, children, wide, fit, className }: { target: PopoverTarget; children: React.ReactNode; wide?: boolean; fit?: boolean; className?: string }) {
  const c = useController();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) c.openPopover(null);
    };
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        c.openPopover(null);
        c.editor?.commands.focus();
      }
    };
    const t = setTimeout(() => window.addEventListener('mousedown', h), 0);
    window.addEventListener('keydown', k);
    return () => {
      clearTimeout(t);
      window.removeEventListener('mousedown', h);
      window.removeEventListener('keydown', k);
    };
  }, [c]);
  const place = () => {
    const el = ref.current;
    if (!el) return;
    el.style.maxHeight = 'none';
    const p = placeBox(target.rect, { width: el.offsetWidth, height: el.scrollHeight + 2 }, { width: window.innerWidth, height: window.innerHeight }, 8, 6);
    el.style.left = `${p.left}px`;
    el.style.top = `${p.top}px`;
    el.style.maxHeight = `${p.maxHeight}px`;
    el.style.visibility = 'visible';
  };
  useLayoutEffect(place);
  // A popover sized by its content (the math box) follows the user resizing it, staying on screen.
  useEffect(() => {
    const el = ref.current;
    if (!fit || !el || typeof ResizeObserver === 'undefined') return;
    let w = el.offsetWidth;
    const ro = new ResizeObserver(() => {
      if (el.offsetWidth !== w) {
        w = el.offsetWidth;
        place();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  const width = Math.min(wide ? 440 : 340, window.innerWidth - 16);
  return (
    <div className={`qw-popover${className ? ' ' + className : ''}`} ref={ref} role="dialog" style={{ left: 8, top: 8, width: fit ? 'max-content' : width, maxWidth: 'calc(100vw - 16px)', visibility: 'hidden', overflowY: 'auto' }}>
      {children}
    </div>
  );
}

/** Close after a successful edit and give the focus back to the document. */
function close(c: DocController) {
  c.openPopover(null);
  c.editor?.commands.focus();
}

const MATH_MAX_ROWS = 18;

function MathPopover({ target, display }: { target: PopoverTarget; display: boolean }) {
  const c = useController();
  const type = display ? 'equation' : 'mathInline';
  const node = nodeAt(c, target.pos, type);
  const [tex, setTex] = useState<string>(node?.attrs.tex ?? '');
  const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ta.current?.focus();
    ta.current?.select();
  }, []);
  if (!node) return null;
  const done = () => {
    if (!tex.trim()) {
      // nothing typed: a new equation is dropped, an existing one keeps its TeX
      if (!node.attrs.tex) c.openPopover(null);
      else close(c);
      return;
    }
    updateNode(c, target.pos, type, { tex: tex.trim() });
    close(c);
  };
  return (
    <Shell target={target} fit className="qw-pop-math">
      <div className="qw-pop-title">{display ? 'Display equation' : 'Inline math'} (TeX)</div>
      <textarea
        ref={ta}
        className="qw-input qw-math-input"
        autoFocus
        rows={Math.min(MATH_MAX_ROWS, Math.max(display ? 8 : 3, tex.split('\n').length + 1))}
        style={{ width: display ? 'min(640px, 90vw)' : 'min(420px, 90vw)', maxWidth: '90vw' }}
        placeholder={display ? '\\int_0^1 x^2\\,dx' : 'x^2 + y^2'}
        value={tex}
        onChange={(e) => setTex(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || e.shiftKey || !display)) {
            e.preventDefault();
            done();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            c.openPopover(null);
          }
        }}
      />
      <div className="qw-math-preview" dangerouslySetInnerHTML={{ __html: tex.trim() ? renderTex(tex, display) : '<span class="qw-muted">preview</span>' }} />
      <div className="qw-row">
        <button className="qw-btn qw-btn-primary" title="Shift+Enter" onClick={done}>
          Done
        </button>
        <button
          className="qw-btn"
          onClick={() => {
            // Emptied, then discarded as the popover closes (an empty paragraph goes back where
            // the equation replaced one).
            updateNode(c, target.pos, type, { tex: '' });
            c.openPopover(null);
            c.editor?.commands.focus();
          }}
        >
          Delete
        </button>
        <span className="qw-muted qw-small">{display ? 'Shift+Enter applies' : 'Enter applies'} · Esc cancels</span>
      </div>
    </Shell>
  );
}

function FootnotePopover({ target }: { target: PopoverTarget }) {
  const c = useController();
  const node = nodeAt(c, target.pos, 'footnote');
  const [md, setMd] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const blocks = node?.attrs.blocks ?? [];
    if (!blocks.length) {
      setMd('');
      return;
    }
    api
      .write(blocks)
      .then((r) => setMd(r.markdown.replace(/\s+$/, '')))
      .catch((e) => {
        setErr(String(e.message ?? e));
        setMd('');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.pos]);
  if (!node) return null;
  const done = async () => {
    if (md === null) return;
    setBusy(true);
    try {
      const blocks = md.trim() ? (await api.parse(md)).blocks : [];
      updateNode(c, target.pos, 'footnote', { blocks });
      if (blocks.length) close(c);
      else c.openPopover(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell target={target} wide>
      <div className="qw-pop-title">Footnote (markdown)</div>
      {md === null ? (
        <p className="qw-muted">Loading…</p>
      ) : (
        <textarea
          className="qw-input"
          autoFocus
          rows={5}
          value={md}
          onChange={(e) => setMd(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void done();
            }
          }}
        />
      )}
      {err && <p className="qw-error-text">{err}</p>}
      <div className="qw-row">
        <button className="qw-btn qw-btn-primary" disabled={busy || md === null} onClick={() => void done()}>
          {busy ? 'Saving…' : 'Done'}
        </button>
        <button
          className="qw-btn"
          onClick={() => {
            deleteNode(c, target.pos, 'footnote');
            close(c);
          }}
        >
          Delete footnote
        </button>
        <span className="qw-muted qw-small">Ctrl+Enter applies</span>
      </div>
    </Shell>
  );
}

/** Image path and width of a picture: a figure, or one without a caption (a figure's label has its own chip). */
function FigurePopover({ target }: { target: PopoverTarget }) {
  const c = useController();
  const figure = nodeAt(c, target.pos, 'figure');
  const node = figure ?? nodeAt(c, target.pos, 'image');
  const key = figure ? 'imgAttr' : 'pattr';
  const attr = (node?.attrs[key] ?? EMPTY_ATTR) as PandocAttr;
  const written: string = node?.attrs.src ?? '';
  const [src, setSrc] = useState(filePath(written));
  const [width, setWidth] = useState(attr[2].find(([k]) => k === 'width')?.[1] ?? '');
  if (!node) return null;
  const cover = !!c.editor && inCover(c.editor, target.pos);
  const done = () => {
    // An unchanged name stays as it is written (`%20` for a space).
    const next = src.trim() === filePath(written) ? written : src.trim();
    const w = /^\d+(\.\d+)?$/.test(width.trim()) ? `${width.trim()}%` : width.trim();
    updateNode(c, target.pos, node.type.name, { src: next, [key]: setKv(attr, 'width', w || null) });
    close(c);
  };
  return (
    <Shell target={target}>
      <div className="qw-pop-title">{figure ? 'Figure image' : cover ? 'Cover picture' : 'Picture'}</div>
      <label className="qw-inline-label">
        Image
        <input className="qw-input" autoFocus value={src} onChange={(e) => setSrc(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && done()} />
      </label>
      <label className="qw-inline-label">
        Width
        <input className="qw-input" placeholder="e.g. 60% of the text width" value={width} onChange={(e) => setWidth(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && done()} />
      </label>
      <div className="qw-row">
        <button className="qw-btn qw-btn-primary" onClick={done}>
          Done
        </button>
        {cover && (
          <button
            className="qw-btn"
            onClick={() => {
              close(c);
              openCoverSettings(c);
            }}
          >
            Cover settings…
          </button>
        )}
      </div>
    </Shell>
  );
}

/**
 * Set, rename or remove the label of a heading, figure, table, equation or labelled div. The
 * prefix for the kind is suggested, the name is validated (characters, uniqueness), and a rename
 * can carry the cross-references in the text along.
 */
function LabelPopover({ target }: { target: PopoverTarget }) {
  const c = useController();
  const editor = c.editor;
  const node = editor?.state.doc.nodeAt(target.pos) ?? null;
  const kind = labelKind(node);
  const current = node ? labelOf(node) : '';
  const prefix = kind ? KIND_PREFIX[kind] : '';
  const [v, setV] = useState(current || (prefix ? `${prefix}-` : ''));
  const [rename, setRename] = useState(true);
  const others = useMemo(() => (editor ? collectLabels(editor.state.doc) : []), [editor]);
  const refs = useMemo(() => (editor && current ? referencesTo(editor.state.doc, current).length : 0), [editor, current]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  if (!editor || !node || !kind) return null;
  const typed = v.trim() === `${prefix}-` && !current ? '' : withPrefix(v, kind);
  const error = validateLabel(typed, kind, others, target.pos);
  const unchanged = typed === current;
  const apply = () => {
    if (error || unchanged) return;
    const tr = editor.state.tr;
    setLabelOn(tr, target.pos, typed);
    if (current && typed && rename && refs) renameReferences(tr, current, typed);
    editor.view.dispatch(tr);
    close(c);
  };
  const remove = () => {
    const tr = editor.state.tr;
    setLabelOn(tr, target.pos, '');
    editor.view.dispatch(tr);
    close(c);
  };
  return (
    <Shell target={target}>
      <div className="qw-pop-title">{KIND_NAME[kind]} label</div>
      <input
        ref={input}
        className="qw-input qw-mono"
        aria-label="Label"
        placeholder={prefix ? `${prefix}-name` : 'label'}
        value={v}
        spellCheck={false}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            apply();
          }
        }}
      />
      {error ? (
        <p className="qw-error-text">{error}</p>
      ) : (
        <p className="qw-muted qw-small">{typed ? `Refer to it with @${typed}` : prefix ? `Starts with ${prefix}-, then a name (letters, digits, - _)` : 'Letters, digits, - _ . :'}</p>
      )}
      {current && typed && !unchanged && refs > 0 && (
        <label className="qw-small qw-check">
          <input type="checkbox" checked={rename} onChange={(e) => setRename(e.target.checked)} /> Also update {refs} cross-reference{refs > 1 ? 's' : ''} to @{current}
        </label>
      )}
      {current && !typed && refs > 0 && <p className="qw-small qw-muted">{refs} cross-reference{refs > 1 ? 's' : ''} to @{current} will show as missing.</p>}
      <div className="qw-row">
        <button className="qw-btn qw-btn-primary" disabled={!!error || unchanged || (!current && !typed)} onClick={apply}>
          {current ? (typed ? 'Rename' : 'Remove label') : 'Add label'}
        </button>
        {current && typed && (
          <button className="qw-btn" onClick={remove}>
            Remove label
          </button>
        )}
        <button className="qw-btn" onClick={() => c.openPopover(null)}>
          Cancel
        </button>
      </div>
    </Shell>
  );
}

function LinkPopover({ target }: { target: PopoverTarget }) {
  const c = useController();
  const editor = c.editor;
  const current = editor?.getAttributes('link') ?? {};
  const [href, setHref] = useState<string>(current.href ?? '');
  if (!editor) return null;
  const openUrl = externalUrl(href);
  const apply = () => {
    const url = href.trim();
    const chain = editor.chain().focus().extendMarkRange('link');
    if (!url) chain.unsetMark('link').run();
    else if (editor.state.selection.empty && !editor.isActive('link'))
      chain.insertContent({ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url, title: '', pattr: EMPTY_ATTR } }] }).run();
    else chain.setMark('link', { href: url, title: current.title ?? '', pattr: current.pattr ?? EMPTY_ATTR }).run();
    c.openPopover(null);
  };
  return (
    <Shell target={target}>
      <div className="qw-pop-title">Link</div>
      <input
        className="qw-input"
        autoFocus
        placeholder="https://…"
        value={href}
        onChange={(e) => setHref(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            apply();
          }
        }}
      />
      <div className="qw-row">
        <button className="qw-btn qw-btn-primary" onClick={apply}>
          Apply
        </button>
        {openUrl && (
          <a className="qw-btn" href={openUrl} target="_blank" rel="noopener noreferrer" title="Open the link in a new tab">
            Open
          </a>
        )}
        {editor.isActive('link') && (
          <button
            className="qw-btn"
            onClick={() => {
              editor.chain().focus().extendMarkRange('link').unsetMark('link').run();
              c.openPopover(null);
            }}
          >
            Remove link
          </button>
        )}
      </div>
    </Shell>
  );
}

/**
 * Edit a citation: its style (Author Year / Author (Year) / Year), and per reference a prefix and a
 * suffix (page or other locator), plus adding, removing and reordering references. Live preview.
 */
function CitePopover({ target }: { target: PopoverTarget }) {
  const c = useController();
  const node = nodeAt(c, target.pos, 'cite');
  const bib = useAppState((s) => s.bib);
  const [model, setModel] = useState<CiteModel>(() => parseCite(node?.attrs.data));
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  if (!node) return null;
  const add = (key: string) => {
    if (!model.items.some((it) => it.key === key)) setModel({ ...model, items: [...model.items, { key, prefix: '', suffix: '' }] });
    setAdding('');
  };
  const matches = adding.trim() ? suggestItems(adding, bib, {}, 8).filter((s) => s.kind === 'cite' && !model.items.some((it) => it.key === s.key)) : [];
  const library = useLibraryHits(adding);
  const apply = async () => {
    setBusy(true);
    await c.applyCiteModel(target.pos, model);
    setBusy(false);
    close(c);
  };
  return (
    <Shell target={target} wide>
      <div className="qw-pop-title">Citation</div>
      <CiteFields model={model} setModel={setModel} firstRef={first} onEnter={() => void apply()} />
      <div className="qw-cite-add">
        <input
          className="qw-input"
          aria-label="Add a reference"
          placeholder="Add a reference: search key, author, title…"
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && matches.length) {
              e.preventDefault();
              add(matches[0].key);
            }
          }}
        />
        {(matches.length > 0 || library.length > 0) && (
          <div className="qw-suggest qw-cite-matches">
            {matches.length > 0 && (
              <ul>
                {matches.map((m) => (
                  <li key={m.key} onMouseDown={(e) => e.preventDefault()} onClick={() => add(m.key)}>
                    <span className="qw-suggest-key">@{m.key}</span>
                    <span className="qw-suggest-detail">{m.detail}</span>
                  </li>
                ))}
              </ul>
            )}
            <LibraryHits hits={library} exclude={[...model.items.map((it) => it.key), ...matches.map((m) => m.key)]} onKey={add} />
          </div>
        )}
      </div>
      <CitePreview model={model} empty="No references left: Apply removes the citation." />
      <div className="qw-row">
        <button className="qw-btn qw-btn-primary" disabled={busy} onClick={() => void apply()}>
          {busy ? 'Applying…' : 'Apply'}
        </button>
        <button
          className="qw-btn"
          onClick={() => {
            deleteNode(c, target.pos, 'cite');
            close(c);
          }}
        >
          Delete citation
        </button>
        <span className="qw-muted qw-small">Enter applies · Esc cancels · Ctrl+Alt+C cycles the style</span>
      </div>
    </Shell>
  );
}

export function Popovers() {
  const p = useAppState((s) => s.popover);
  if (!p) return null;
  const key = `${p.kind}:${p.pos}`;
  switch (p.kind) {
    case 'math':
      return <MathPopover key={key} target={p} display={false} />;
    case 'equation':
      return <MathPopover key={key} target={p} display />;
    case 'footnote':
      return <FootnotePopover key={key} target={p} />;
    case 'figureLabel':
      return <FigurePopover key={key} target={p} />;
    case 'label':
      return <LabelPopover key={key} target={p} />;
    case 'link':
      return <LinkPopover key={key} target={p} />;
    case 'cite':
      return <CitePopover key={key} target={p} />;
  }
}
