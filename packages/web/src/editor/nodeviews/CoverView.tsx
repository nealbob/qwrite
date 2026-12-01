/**
 * `::: {.cover}`: with a qwrite template, the document's cover page (page.css `.qw-cover-on`); without one,
 * a plain div. The block's own attributes override the template's cover for this document
 * (`background="#7A1F1F" image="full-width" color="#FFFFFF" align="center" top="8cm" title-size="40"`,
 * core's COVER_ATTRS), shown here as CSS variables over the sheet's. They are edited in one place: the
 * Template tab's Cover page section ("This document"), which the Cover settings button, a click on the
 * cover picture and the cover's right-click menu open. The exports read the same attributes
 * (server/src/cover.ts).
 */
import type { CSSProperties } from 'react';
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { COVER_ATTRS, coverWithAttrs, defaultCover, defaultTemplateSpec } from '@qwrite/core';
import type { PandocAttr } from '@qwrite/core/types';
import { LabelChip } from '../../ui/LabelChip';
import { useController } from '../../ui/context';
import { openTemplateEditor } from '../../ui/TemplateEditor';
import { coverUi } from '../cover';
import type { DocController } from '../controller';

const BASE = defaultCover(defaultTemplateSpec());

/** The Template tab's Cover page section, for this document's cover. */
export function openCoverSettings(c: DocController): void {
  openTemplateEditor(c);
  coverUi.set({ scope: 'document', reveal: coverUi.get().reveal + 1 });
}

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

export function CoverView(props: NodeViewProps) {
  const c = useController();
  const pattr = props.node.attrs.pattr as PandocAttr;
  const { style, image } = coverAttrStyle(pattr[2]);
  const label = [...pattr[1].map((x) => `.${x}`), ...pattr[2].map(([k, v]) => `${k}="${v}"`)].join(' ');
  return (
    <NodeViewWrapper
      className="qw-div qw-cover"
      style={style}
      data-image={image ?? undefined}
      title="Cover page (::: {.cover}): right-click or click the picture for its settings"
      onClick={(e: React.MouseEvent) => {
        // The cover picture: its file and placement are in the cover settings.
        if ((e.target as HTMLElement).matches('img.qw-inline-img, img')) {
          e.preventDefault();
          openCoverSettings(c);
        }
      }}
    >
      {pattr[0] && <LabelChip label={pattr[0]} props={props} />}
      <div className="qw-div-label" contentEditable={false}>
        {label}
      </div>
      <button type="button" className="qw-cover-btn" contentEditable={false} onMouseDown={(e) => e.preventDefault()} onClick={() => openCoverSettings(c)} title="Cover settings (Template tab)">
        Cover settings
      </button>
      <NodeViewContent className="qw-cover-body" />
    </NodeViewWrapper>
  );
}
