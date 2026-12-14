/** PageStyle -> CSS custom properties on the sheet element (physical units: mm / pt). */
import type { PageStyle } from './style';

export const PX_PER_MM = 96 / 25.4;
/** Visible gap between two sheets, in px. */
export const SHEET_GAP_PX = 28;

export interface SheetGeometry {
  pageHpx: number;
  contentHpx: number;
  widthPx: number;
}

export function sheetGeometry(s: PageStyle): SheetGeometry {
  const pageHpx = s.paper.heightMm * PX_PER_MM;
  return {
    pageHpx,
    contentHpx: pageHpx - (s.margins.top + s.margins.bottom) * PX_PER_MM,
    widthPx: s.paged ? s.paper.widthMm * PX_PER_MM : 0,
  };
}

const mm = (n: number) => `${+n.toFixed(2)}mm`;

export function styleToVars(s: PageStyle, paged: boolean): Record<string, string> {
  const v: Record<string, string> = {
    '--pv-w': s.paged ? mm(s.paper.widthMm) : 'min(100%, 50rem)',
    '--pv-h': s.paged ? mm(s.paper.heightMm) : 'auto',
    '--pv-mt': mm(s.margins.top),
    '--pv-mr': mm(s.margins.right),
    '--pv-mb': mm(s.margins.bottom),
    '--pv-ml': mm(s.margins.left),
    '--pv-fs': `${+s.fontSizePt.toFixed(2)}pt`,
    '--pv-body': s.bodyFont,
    '--pv-head': s.headingFont,
    '--pv-mono': s.monoFont,
    '--pv-lh': String(+s.lineHeight.toFixed(3)),
    '--pv-pgap': `${s.paragraphGapEm}em`,
    '--pv-indent': `${s.paragraphIndentEm}em`,
    '--pv-align': s.justify ? 'justify' : 'left',
    '--pv-hweight': String(s.headings.weight),
    '--pv-hcolor': s.headings.color ?? 'inherit',
    '--pv-hmt': `${s.headings.marginTopEm}em`,
    '--pv-hmb': `${s.headings.marginBottomEm}em`,
    '--pv-cols': String(s.columns),
    '--pv-pgbreaks': paged && s.paged && s.columns === 1 ? '1' : '0',
  };
  if (s.running) v['--pv-hf-size'] = `${+s.running.sizePt.toFixed(2)}pt`;
  s.headings.scale.forEach((x, i) => (v[`--pv-h${i + 1}`] = `${+x.toFixed(3)}em`));
  s.headings.weights?.forEach((w, i) => (v[`--pv-h${i + 1}-weight`] = String(w)));
  s.headings.styles?.forEach((st, i) => (v[`--pv-h${i + 1}-style`] = st));
  s.headings.marginsEm?.forEach(([t, b], i) => {
    v[`--pv-h${i + 1}-mt`] = `${+t.toFixed(3)}em`;
    v[`--pv-h${i + 1}-mb`] = `${+b.toFixed(3)}em`;
  });
  if (s.table) {
    const pt = (n: number) => `${+n.toFixed(2)}pt`;
    if (s.table.fontPt) v['--pv-table-fs'] = pt(s.table.fontPt);
    if (s.table.lineHeight) v['--pv-table-lh'] = String(+s.table.lineHeight.toFixed(3));
    if (s.table.padTopPt != null) v['--pv-table-pt'] = pt(s.table.padTopPt);
    if (s.table.padBottomPt != null) v['--pv-table-pb'] = pt(s.table.padBottomPt);
  }
  if (s.abstractPt) v['--pv-abstract-fs'] = `${+s.abstractPt.toFixed(2)}pt`;
  if (s.footnotePt) v['--pv-fn-fs'] = `${+s.footnotePt.toFixed(2)}pt`;
  if (s.captionPt) v['--pv-cap-fs'] = `${+s.captionPt.toFixed(2)}pt`;
  if (s.titleBlockPt) {
    v['--pv-tb-title'] = `${+s.titleBlockPt.title.toFixed(2)}pt`;
    v['--pv-tb-subtitle'] = `${+s.titleBlockPt.subtitle.toFixed(2)}pt`;
    v['--pv-tb-note'] = `${+s.titleBlockPt.note.toFixed(2)}pt`;
  }
  if (s.cover) {
    const c = s.cover;
    const pt = (n: number) => `${+n.toFixed(2)}pt`;
    v['--cv-top'] = pt(c.topPt);
    v['--cv-bg'] = c.background ?? 'transparent';
    v['--cv-color'] = c.color ?? 'inherit';
    v['--cv-title-color'] = c.color ?? s.headings.color ?? 'inherit';
    v['--cv-align'] = c.align;
    v['--cv-title'] = pt(c.sizes.title);
    v['--cv-subtitle'] = pt(c.sizes.subtitle);
    v['--cv-note'] = pt(c.sizes.note);
  }
  if (s.title) {
    v['--pv-title-fs'] = `${+s.title.sizePt.toFixed(2)}pt`;
    v['--pv-title-weight'] = String(s.title.weight);
    v['--pv-title-font'] = s.title.font;
    v['--pv-title-color'] = s.title.color ?? 'inherit';
    v['--pv-title-align'] = s.title.align;
    v['--pv-title-mb'] = `${+s.title.spaceAfterPt.toFixed(2)}pt`;
  }
  return v;
}
