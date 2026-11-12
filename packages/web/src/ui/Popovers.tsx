import { useEffect, useRef, useState } from 'react';
import type { PandocAttr } from '@qwrite/core/types';
import { api } from '../api';
import { renderTex } from '../editor/katex';
import { EMPTY_ATTR } from '../editor/schema';
import { setKv } from '../editor/nodeviews/FigureView';
import type { DocController } from '../editor/controller';
import type { PopoverTarget } from '../state/app';
import { useAppState, useController } from './context';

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

function Shell({ target, children, wide }: { target: PopoverTarget; children: React.ReactNode; wide?: boolean }) {
  const c = useController();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) c.openPopover(null);
    };
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') c.openPopover(null);
    };
    const t = setTimeout(() => window.addEventListener('mousedown', h), 0);
    window.addEventListener('keydown', k);
    return () => {
      clearTimeout(t);
      window.removeEventListener('mousedown', h);
      window.removeEventListener('keydown', k);
    };
  }, [c]);
  const width = wide ? 440 : 340;
  const left = Math.max(8, Math.min(target.rect.left, window.innerWidth - width - 8));
  const below = target.rect.bottom + 6;
  const top = below + 260 > window.innerHeight ? Math.max(8, target.rect.top - 266) : below;
  return (
    <div className="qw-popover" ref={ref} style={{ left, top, width }}>
      {children}
    </div>
  );
}

function close(c: DocController) {
  c.openPopover(null);
  c.editor?.commands.focus();
}

function MathPopover({ target, display }: { target: PopoverTarget; display: boolean }) {
  const c = useController();
  const type = display ? 'equation' : 'mathInline';
  const node = nodeAt(c, target.pos, type);
  const [tex, setTex] = useState<string>(node?.attrs.tex ?? '');
  const [label, setLabel] = useState<string>(node?.attrs.label ?? '');
  if (!node) return null;
  const done = () => {
    if (!tex.trim() && !display) deleteNode(c, target.pos, type);
    else {
      const l = label.trim();
      updateNode(c, target.pos, type, display ? { tex, label: l ? (l.startsWith('eq-') ? l : `eq-${l}`) : null } : { tex });
    }
    close(c);
  };
  return (
    <Shell target={target} wide={display}>
      <div className="qw-pop-title">{display ? 'Display equation' : 'Inline math'} (TeX)</div>
      <textarea
        className="qw-input qw-mono"
        autoFocus
        rows={display ? 4 : 2}
        value={tex}
        onChange={(e) => setTex(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !display)) {
            e.preventDefault();
            done();
          }
        }}
      />
      <div className="qw-math-preview" dangerouslySetInnerHTML={{ __html: renderTex(tex, display) }} />
      {display && (
        <label className="qw-inline-label">
          Label
          <input className="qw-input" placeholder="eq-name (optional, for cross-references)" value={label} onChange={(e) => setLabel(e.target.value)} />
        </label>
      )}
      <div className="qw-row">
        <button className="qw-btn qw-btn-primary" onClick={done}>
          Done
        </button>
        <button
          className="qw-btn"
          onClick={() => {
            deleteNode(c, target.pos, type);
            close(c);
          }}
        >
          Delete
        </button>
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
      close(c);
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
      </div>
    </Shell>
  );
}

function FigureLabelPopover({ target }: { target: PopoverTarget }) {
  const c = useController();
  const node = nodeAt(c, target.pos, 'figure');
  const pattr = (node?.attrs.pattr ?? EMPTY_ATTR) as PandocAttr;
  const imgAttr = (node?.attrs.imgAttr ?? EMPTY_ATTR) as PandocAttr;
  const [label, setLabel] = useState(pattr[0]);
  const [src, setSrc] = useState<string>(node?.attrs.src ?? '');
  const [width, setWidth] = useState(imgAttr[2].find(([k]) => k === 'width')?.[1] ?? '');
  if (!node) return null;
  const done = () => {
    const l = label.trim();
    updateNode(c, target.pos, 'figure', {
      pattr: [l ? (l.startsWith('fig-') ? l : `fig-${l}`) : '', pattr[1], pattr[2]],
      src: src.trim(),
      imgAttr: setKv(imgAttr, 'width', width.trim() || null),
    });
    close(c);
  };
  return (
    <Shell target={target}>
      <div className="qw-pop-title">Figure</div>
      <label className="qw-inline-label">
        Label
        <input className="qw-input" autoFocus placeholder="fig-name" value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && done()} />
      </label>
      <label className="qw-inline-label">
        Image
        <input className="qw-input" value={src} onChange={(e) => setSrc(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && done()} />
      </label>
      <label className="qw-inline-label">
        Width
        <input className="qw-input" placeholder="e.g. 60%" value={width} onChange={(e) => setWidth(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && done()} />
      </label>
      <div className="qw-row">
        <button className="qw-btn qw-btn-primary" onClick={done}>
          Done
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
      return <FigureLabelPopover key={key} target={p} />;
    case 'link':
      return <LinkPopover key={key} target={p} />;
  }
}
