/**
 * `::: {.cover}`: with a qwrite template, the document's cover page (page.css `.qw-cover-on`); without one,
 * a plain div. The block's own attributes override the template's cover for this document
 * (`background="#7A1F1F" image="full-width" color="#FFFFFF" align="center" top="8cm" title-size="40"`,
 * core's COVER_ATTRS), shown here as CSS variables over the sheet's, and set with the Cover settings panel.
 * The exports read the same attributes (server/src/cover.ts).
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { COVER_ATTRS, coverWithAttrs, defaultCover, defaultTemplateSpec } from '@qwrite/core';
import type { PandocAttr } from '@qwrite/core/types';
import { LabelChip } from '../../ui/LabelChip';
import { setKv } from './FigureView';

const BASE = defaultCover(defaultTemplateSpec());

/** The cover block's valid overrides as CSS variables (page.css), and its picture placement. */
export function coverAttrStyle(kv: Array<[string, string]>): { style: CSSProperties; image: string | null; errors: string[] } {
  const style: Record<string, string> = {};
  const errors: string[] = [];
  let image: string | null = null;
  for (const [k, v] of kv) {
    if (!(COVER_ATTRS as readonly string[]).includes(k)) continue;
    const r = coverWithAttrs(BASE, { [k]: v }, 2000);
    if (r.errors.length) {
      errors.push(...r.errors);
      continue;
    }
    const c = r.cover;
    if (k === 'image') image = c.image;
    else if (k === 'background') style['--cv-bg'] = c.background ?? 'transparent';
    else if (k === 'color') {
      style['--cv-color'] = c.color ?? 'inherit';
      if (c.color) style['--cv-title-color'] = c.color;
    } else if (k === 'align') style['--cv-align'] = c.align;
    else if (k === 'top') style['--cv-top'] = `${c.topPt}pt`;
    else if (k === 'title-size') style['--cv-title'] = `${c.sizes.title}pt`;
    else if (k === 'subtitle-size') style['--cv-subtitle'] = `${c.sizes.subtitle}pt`;
    else if (k === 'note-size') style['--cv-note'] = `${c.sizes.note}pt`;
  }
  return { style: style as CSSProperties, image, errors };
}

function ColorField({ value, onChange }: { value: string; onChange: (v: string | null) => void }) {
  const ok = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.test(value.trim());
  const full = ok ? (value.trim().startsWith('#') ? value.trim() : `#${value.trim()}`) : '#ffffff';
  const six = full.length === 4 ? `#${full.slice(1).replace(/./g, (c) => c + c)}` : full;
  return (
    <span className="qw-cover-field">
      <input type="color" className="qw-te-swatch" value={six.toLowerCase()} onChange={(e) => onChange(e.target.value.toUpperCase())} aria-label="Pick a colour" />
      <input className="qw-input" value={value} placeholder="Template's" onChange={(e) => onChange(e.target.value || null)} style={{ width: 92 }} />
    </span>
  );
}

/** The cover's settings for this document: blank = the template's. */
function CoverSettings({ pattr, set, onClose }: { pattr: PandocAttr; set: (key: string, value: string | null) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Closes on Escape and on a click outside it (the Cover settings button toggles it itself).
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const down = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (ref.current && t && !ref.current.contains(t) && !t.closest('.qw-cover-btn')) onClose();
    };
    window.addEventListener('keydown', key);
    window.addEventListener('mousedown', down);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('mousedown', down);
    };
  }, [onClose]);
  const get = (k: string) => pattr[2].find(([x]) => x === k)?.[1] ?? '';
  const { errors } = coverAttrStyle(pattr[2]);
  const any = pattr[2].some(([k]) => (COVER_ATTRS as readonly string[]).includes(k));
  return (
    <div ref={ref} className="qw-cover-settings" contentEditable={false} onMouseDown={(e) => e.stopPropagation()}>
      <div className="qw-cover-settings-head">
        <strong>Cover settings</strong>
        <span className="qw-small qw-muted">this document only; blank = the template&apos;s</span>
      </div>
      <label>
        Picture
        <select className="qw-input" value={get('image')} onChange={(e) => set('image', e.target.value || null)}>
          <option value="">Template&apos;s</option>
          <option value="full-bleed">Whole page, behind the text</option>
          <option value="full-width">Across the text width</option>
        </select>
      </label>
      <label>
        Background
        <ColorField value={get('background')} onChange={(v) => set('background', v)} />
      </label>
      <label>
        Text colour
        <ColorField value={get('color')} onChange={(v) => set('color', v)} />
      </label>
      <label>
        Alignment
        <select className="qw-input" value={get('align')} onChange={(e) => set('align', e.target.value || null)}>
          <option value="">Template&apos;s</option>
          <option value="left">Left</option>
          <option value="center">Centre</option>
          <option value="right">Right</option>
        </select>
      </label>
      <label title="From the top of the page to the first line, with a unit: 8cm, 3in">
        Text starts at
        <input className="qw-input" value={get('top')} placeholder="e.g. 8cm" onChange={(e) => set('top', e.target.value || null)} style={{ width: 92 }} />
      </label>
      <label title="Points">
        Title size
        <input className="qw-input" value={get('title-size')} placeholder="pt" onChange={(e) => set('title-size', e.target.value || null)} style={{ width: 60 }} />
      </label>
      {errors.map((e) => (
        <div key={e} className="qw-error-text">
          {e}
        </div>
      ))}
      <div className="qw-row" style={{ justifyContent: 'space-between' }}>
        <button className="qw-btn qw-btn-sm" disabled={!any} onClick={() => COVER_ATTRS.forEach((k) => set(k, null))}>
          Use the template&apos;s
        </button>
        <button className="qw-btn qw-btn-sm qw-btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}

export function CoverView(props: NodeViewProps) {
  const pattr = props.node.attrs.pattr as PandocAttr;
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { style, image } = coverAttrStyle(pattr[2]);
  const label = [...pattr[1].map((c) => `.${c}`), ...pattr[2].map(([k, v]) => `${k}="${v}"`)].join(' ');
  // Several settings in one go would each be an undo step; the panel's changes are small, so one per field.
  const set = (key: string, value: string | null) => props.updateAttributes({ pattr: setKv(props.node.attrs.pattr as PandocAttr, key, value) });
  return (
    <NodeViewWrapper className="qw-div qw-cover" style={style} data-image={image ?? undefined} title="Cover page (::: {.cover})">
      {pattr[0] && <LabelChip label={pattr[0]} props={props} />}
      <div className="qw-div-label" contentEditable={false}>
        {label}
      </div>
      <button type="button" className="qw-cover-btn" contentEditable={false} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen((o) => !o)} title="Cover settings for this document">
        Cover settings
      </button>
      {open && <CoverSettings pattr={pattr} set={set} onClose={close} />}
      <NodeViewContent className="qw-cover-body" />
    </NodeViewWrapper>
  );
}
