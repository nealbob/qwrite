/**
 * Derive the page's visual style from the document's front matter.
 *
 * Follows Quarto's option names and precedence: an option set under the format
 * being previewed (`format.typst`, `format.pdf`, `format.docx`, `format.html`)
 * overrides the same option at the top level. Pure: no DOM, no I/O.
 *
 * Defaults are what Quarto 1.8 produces when nothing is set (checked by
 * rendering fixtures/report-basic.qmd):
 *  - Typst: `papersize` us-letter, margin 1.25in x/y, Libertinus Serif 11pt,
 *    justified, leading 0.65em, paragraph spacing 1.2em, headings bold at
 *    1.4em / 1.2em / 1em, no page numbers (`page-numbering` unset).
 *  - DOCX (Pandoc reference.docx): letter, 1in margins, Aptos 12pt, left
 *    aligned, 9pt between paragraphs (Word uses the larger of after/before),
 *    Aptos Display headings 20/16/14pt in colour #0F4761. `papersize` and
 *    `margin` are NOT honoured by Quarto's docx writer.
 *  - PDF via LaTeX (KOMA scrartcl): letter, 11pt, justified, no indent with
 *    half-line paragraph spacing, sans-serif headings; margins from KOMA's DIV
 *    (approximate, not verified against a TeX run).
 *  - HTML: Bootstrap: system sans 16px, line-height 1.5, ragged right,
 *    continuous (no pages).
 */
import { parseFontSize, parseLength } from './lengths';
import { paperSize, type Paper } from './paper';
import type { ReferenceDocStyle, SectionAlign, TableBorders, TemplateCover, TemplateHeaderFooter, TemplateSpec } from '@qwrite/core/types';
import { defaultCover, fontLineMetrics, isSlideFormat, splitExtensionFormat } from '@qwrite/core';

export type PreviewTarget = 'pdf' | 'docx' | 'html';
export type Engine = 'typst' | 'latex' | 'docx' | 'html' | 'slides';

export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PageStyle {
  target: PreviewTarget;
  engine: Engine;
  /** Whether the target has pages (HTML does not). */
  paged: boolean;
  paper: Paper;
  /** Page margins in mm. For HTML these are the content padding. */
  margins: Margins;
  fontSizePt: number;
  bodyFont: string;
  headingFont: string;
  monoFont: string;
  /** Unitless line height (already multiplied by `linestretch`). */
  lineHeight: number;
  justify: boolean;
  /** Space between paragraphs, in em. */
  paragraphGapEm: number;
  /** First-line indent, in em (0 = none). */
  paragraphIndentEm: number;
  headings: {
    /** Font size per level 1-6, in em of the body size. */
    scale: number[];
    weight: number;
    /** Font weight per level 1-6 (e.g. 700 or 400). */
    weights?: number[];
    color: string | null;
    italicFrom: number;
    /** Font style per level 1-6 ('normal' or 'italic'). */
    styles?: Array<'normal' | 'italic'>;
    marginTopEm: number;
    marginBottomEm: number;
    /** Space before and after each level 1-6, in em of that heading's size (a template's levels; else the above for all). */
    marginsEm?: Array<[number, number]>;
  };
  sectionNumbers: { enabled: boolean; depth: number };
  toc: { enabled: boolean; depth: number; title: string };
  columns: number;
  lang: string;
  /** Where figure and table captions sit (`fig-cap-location` / `tbl-cap-location` / `cap-location`, else the template's). */
  captions: { figure: CaptionPlace; table: CaptionPlace };
  /** Title-block presentation when the user asks to see it. */
  titleStyle: 'center' | 'left';
  /** The title's own style, when a Word reference document defines it (otherwise the CSS default for the engine). */
  title?: { sizePt: number; weight: number; font: string; color: string | null; align: 'left' | 'center' | 'right' | 'justify'; spaceAfterPt: number };
  /** The abstract's text size (a qwrite template's sizes.abstract). */
  abstractPt?: number;
  /** Footnote text size (a qwrite template's sizes.footnote). */
  footnotePt?: number;
  /** Figure and table caption text size (template or reference doc). */
  captionPt?: number;
  /** Sizes of a `::: {.title-block}`'s title, subtitle and notes (a qwrite template's title, subtitle and caption sizes). */
  titleBlockPt?: { title: number; subtitle: number; note: number };
  /** Table text and borders, from the template or Word reference document (otherwise editor defaults). */
  table?: { fontPt: number | null; lineHeight: number | null; padTopPt: number | null; padBottomPt: number | null; borders?: TableBorders };
  /**
   * How a `::: {.cover}` div is drawn: the template's cover (or the default one) when the previewed format
   * comes from a qwrite template, whose filter makes the div a cover page; null otherwise (a plain div).
   */
  cover?: TemplateCover | null;
  /** A deck (docs/SLIDES_PLAN.md): the sheet is one slide, slides start at headings and `---`. Null for a document. */
  slides?: SlideView | null;
  /**
   * A template's header and footer (text with `{page}` etc.) and their size, drawn in the page margins as Word and
   * Typst print them. Undefined / null: only a page number at the foot (no template).
   */
  running?: { header: TemplateHeaderFooter; footer: TemplateHeaderFooter; sizePt: number } | null;
}

export type CaptionPlace = 'above' | 'below';

/** The front matter over the template over Quarto's defaults (figures below, tables above). `margin` keeps the default. */
function captionPlaces(s: Scope, spec: TemplateSpec | undefined): PageStyle['captions'] {
  const place = (kind: 'fig' | 'tbl', dflt: CaptionPlace): CaptionPlace => {
    const v = opt(s, `${kind}-cap-location`) ?? opt(s, 'cap-location');
    return v === 'top' ? 'above' : v === 'bottom' ? 'below' : dflt;
  };
  return { figure: place('fig', spec?.captions.figure ?? 'below'), table: place('tbl', spec?.captions.table ?? 'above') };
}

export interface SlideView {
  /** Headings at or above this level start a slide (Quarto's `slide-level`, 2 by default). */
  level: number;
  number: boolean;
  footer: string;
  /** Logo picture (a path as written), or null. */
  logo: string | null;
  /** Lists build one item at a time unless marked `.nonincremental`. */
  incremental: boolean;
  /** Slide background and text colour (null: white and the default text colour). */
  background: string | null;
  color: string | null;
  sectionAlign: SectionAlign;
  titleSlide: { background: string | null; color: string | null; image: string | null };
}

type Meta = Record<string, unknown>;
const isObj = (v: unknown): v is Meta => !!v && typeof v === 'object' && !Array.isArray(v);

/** `format:` normalised to an ordered list of [formatName, options]. */
export function listFormats(meta: Meta | null | undefined): Array<[string, Meta]> {
  const f = meta?.format;
  if (typeof f === 'string') return [[f, {}]];
  const out: Array<[string, Meta]> = [];
  const add = (k: string, v: unknown) => out.push([k, isObj(v) ? v : {}]);
  if (Array.isArray(f)) {
    for (const e of f) {
      if (typeof e === 'string') add(e, null);
      else if (isObj(e)) for (const [k, v] of Object.entries(e)) add(k, v);
    }
  } else if (isObj(f)) for (const [k, v] of Object.entries(f)) add(k, v);
  return out;
}

/** `jqas-docx` (a Quarto extension format) -> `docx`; other names unchanged (lower case). */
export function baseFormat(name: string): string {
  const n = name.toLowerCase();
  return splitExtensionFormat(n)?.base ?? n;
}

export function targetOfFormat(name: string): PreviewTarget {
  const n = baseFormat(name);
  if (n === 'typst' || n === 'pdf' || n === 'beamer' || n === 'latex') return 'pdf';
  if (n === 'docx' || n === 'odt' || n === 'rtf') return 'docx';
  return 'html';
}

/** Targets the document declares, in order (may be empty). */
export function availableTargets(meta: Meta | null | undefined): PreviewTarget[] {
  const out: PreviewTarget[] = [];
  for (const [k] of listFormats(meta)) {
    const t = targetOfFormat(k);
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

/** The first format listed (PDF when the document lists none). The proof pane's first choice. */
export function defaultTarget(meta: Meta | null | undefined): PreviewTarget {
  return availableTargets(meta)[0] ?? 'pdf';
}

/**
 * What the page view lays its sheet out as: the first paged format listed (PDF or Word), else PDF. The page view
 * is always a sheet (HTML has no page to draw a cover or margins on); the proof pane shows each real output.
 */
export function pageTarget(meta: Meta | null | undefined): Exclude<PreviewTarget, 'html'> {
  return availableTargets(meta).find((t): t is Exclude<PreviewTarget, 'html'> => t !== 'html') ?? 'pdf';
}

/** A deck: the first format listed is a slide format (Reveal.js, PowerPoint, Beamer). */
export function isDeck(meta: Meta | null | undefined): boolean {
  const first = listFormats(meta)[0];
  return !!first && isSlideFormat(first[0]);
}

/** A deck's slide level: headings at or above it start a slide (`slide-level`, 2 by default). */
export function deckSlideLevel(meta: Meta | null | undefined): number {
  return deriveSlideStyle(meta).slides?.level ?? 2;
}

/** Reveal.js's slide size when neither the front matter nor a template gives one. */
const REVEAL_DEFAULT = { width: 1050, height: 700, fontPx: 40 };

/**
 * The page view of a deck: the sheet is one slide, in Reveal.js pixels taken as points (so the type sizes of
 * a template, also in points, keep their proportions). The slide size, fonts and colours come from the
 * front matter (`width`, `height`, `slide-level` under the slide format or at the top level) over the template.
 */
export function deriveSlideStyle(metaIn: Meta | null | undefined, templates?: Record<string, TemplateSpec> | null): PageStyle {
  const meta = isObj(metaIn) ? metaIn : {};
  const formats = listFormats(meta);
  const hit = formats.find(([k]) => isSlideFormat(k));
  const s: Scope = { engine: 'html', key: hit?.[0] ?? null, fmt: hit?.[1] ?? {}, top: meta };
  const tname = s.key ? splitExtensionFormat(s.key)?.template : undefined;
  const spec = tname ? templates?.[tname] : undefined;
  let style = derivePlain(meta, s, 'html');
  if (spec) style = applyTemplate(style, spec, s);
  const sl = spec?.slides ?? null;
  const n = (v: unknown) => {
    const x = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN;
    return Number.isFinite(x) && x > 100 && x < 10000 ? x : null;
  };
  const w = n(opt(s, 'width')) ?? sl?.widthPx ?? REVEAL_DEFAULT.width;
  const h = n(opt(s, 'height')) ?? sl?.heightPx ?? REVEAL_DEFAULT.height;
  const m = spec ? spec.page.margins : { top: 30, right: 40, bottom: 30, left: 40 };
  const lv = Number(opt(s, 'slide-level'));
  const fontSizePt = has(s, 'fontsize') ? style.fontSizePt : spec ? spec.sizes.body : REVEAL_DEFAULT.fontPx;
  return {
    ...style,
    captions: captionPlaces(s, spec),
    engine: 'slides',
    paged: true,
    paper: { name: 'slides', widthMm: w * PT_MM, heightMm: h * PT_MM },
    margins: { top: m.top * PT_MM, right: m.right * PT_MM, bottom: m.bottom * PT_MM, left: m.left * PT_MM },
    fontSizePt,
    justify: false,
    paragraphIndentEm: 0,
    toc: { ...style.toc, enabled: false },
    columns: 1,
    cover: null,
    titleStyle: 'center',
    titleBlockPt: spec ? { title: spec.sizes.title, subtitle: spec.sizes.subtitle, note: spec.sizes.body } : { title: fontSizePt * 2.2, subtitle: fontSizePt * 1.2, note: fontSizePt },
    slides: {
      level: Number.isFinite(lv) && lv >= 1 && lv <= 6 ? Math.floor(lv) : 2,
      number: has(s, 'slide-number') ? opt(s, 'slide-number') !== false && opt(s, 'slide-number') !== 'false' : (sl?.slideNumber ?? false),
      footer: str(opt(s, 'footer')) || sl?.footer || '',
      logo: str(opt(s, 'logo')) || sl?.logo || null,
      incremental: has(s, 'incremental') ? truthy(opt(s, 'incremental')) : (sl?.incremental ?? false),
      background: sl?.background ?? null,
      color: sl?.color ?? null,
      sectionAlign: sl?.sectionAlign ?? 'middle',
      titleSlide: sl?.titleSlide ?? { background: null, color: null, image: null },
    },
  };
}

interface Scope {
  engine: Engine;
  /** The format key the options come from (e.g. `typst`, `jqas-docx`), or null when the document lists none for the target. */
  key: string | null;
  /** Options under the active format, or {} */
  fmt: Meta;
  top: Meta;
}

function scopeFor(meta: Meta, target: PreviewTarget): Scope {
  const formats = listFormats(meta);
  let engine: Engine = target === 'pdf' ? 'typst' : target;
  let fmt: Meta = {};
  const pick = (names: string[]) => formats.find(([k]) => names.includes(baseFormat(k)));
  let hit: [string, Meta] | undefined;
  if (target === 'pdf') {
    hit = pick(['typst', 'pdf', 'beamer', 'latex']);
    if (hit) engine = baseFormat(hit[0]) === 'typst' ? 'typst' : 'latex';
  } else if (target === 'docx') {
    hit = pick(['docx', 'odt', 'rtf']);
  } else {
    hit = pick(['html', 'html5', 'revealjs', 'epub']);
  }
  if (hit) fmt = hit[1];
  return { engine, key: hit?.[0] ?? null, fmt, top: meta };
}

function opt(s: Scope, name: string): unknown {
  return name in s.fmt ? s.fmt[name] : s.top[name];
}

const truthy = (v: unknown): boolean => v === true || v === 'true' || v === 'yes';

function str(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return '';
}

/** Keep a font family name safe to embed in a CSS declaration. */
function cleanFont(name: string): string {
  return name.replace(/["'\\;{}<>]/g, '').trim();
}

export const SERIF_FALLBACK = "Cambria, 'Palatino Linotype', 'Book Antiqua', Palatino, Georgia, 'Times New Roman', serif";
export const SANS_FALLBACK = "Calibri, 'Segoe UI', system-ui, -apple-system, Roboto, 'Helvetica Neue', Arial, sans-serif";
export const MONO_FALLBACK = "'Cascadia Mono', Consolas, 'SFMono-Regular', 'Liberation Mono', 'Courier New', monospace";

function genericFor(name: string, dflt: 'serif' | 'sans' | 'mono'): string {
  const n = name.toLowerCase();
  if (/mono|courier|consolas|code|typewriter/.test(n)) return MONO_FALLBACK;
  if (/sans|arial|helvet|calibri|aptos|verdana|segoe|roboto|inter\b|tahoma|open sans|lato|gothic/.test(n)) return SANS_FALLBACK;
  if (/serif|times|georgia|garamond|palatino|cambria|libertin|charter|minion|baskerville|computer modern|latin modern|cmu/.test(n)) return SERIF_FALLBACK;
  return dflt === 'serif' ? SERIF_FALLBACK : dflt === 'mono' ? MONO_FALLBACK : SANS_FALLBACK;
}

/** `"Name", fallbacks`: the named font if installed, else a close system font. */
export function fontStack(name: unknown, dflt: 'serif' | 'sans' | 'mono', fallbackDefault: string): string {
  const raw = Array.isArray(name) ? str(name[0]) : str(name);
  const n = cleanFont(raw);
  if (!n) return fallbackDefault;
  return `"${n}", ${genericFor(n, dflt)}`;
}

function flagsOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(flagsOf);
  if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter(Boolean);
  return [];
}

export interface Geometry {
  margins: Partial<Margins>;
  paper?: string;
  landscape: boolean;
}

/** LaTeX `geometry`: "margin=2.5cm", "left=3cm,right=2cm", ["top=30mm","landscape","a4paper"]. */
export function parseGeometry(v: unknown, fontPt = 11): Geometry {
  const g: Geometry = { margins: {}, landscape: false };
  const ctx = { fontPt, bare: 'pt' as const };
  for (const tok of flagsOf(v)) {
    const eq = tok.indexOf('=');
    const key = (eq < 0 ? tok : tok.slice(0, eq)).trim().toLowerCase();
    const val = eq < 0 ? '' : tok.slice(eq + 1).trim();
    const len = parseLength(val, ctx);
    if (eq < 0) {
      if (key === 'landscape') g.landscape = true;
      else if (/paper$/.test(key)) g.paper = key;
      continue;
    }
    if (key === 'paper' || key === 'papername') g.paper = val;
    else if (key === 'margin' && len != null) g.margins = { top: len, right: len, bottom: len, left: len };
    else if (key === 'hmargin' && len != null) g.margins = { ...g.margins, left: len, right: len };
    else if (key === 'vmargin' && len != null) g.margins = { ...g.margins, top: len, bottom: len };
    else if ((key === 'left' || key === 'lmargin' || key === 'inner') && len != null) g.margins.left = len;
    else if ((key === 'right' || key === 'rmargin' || key === 'outer') && len != null) g.margins.right = len;
    else if ((key === 'top' || key === 'tmargin') && len != null) g.margins.top = len;
    else if ((key === 'bottom' || key === 'bmargin') && len != null) g.margins.bottom = len;
  }
  return g;
}

/** Typst/Quarto `margin: {x, y, top, ...}` (also accepts a single length). */
function typstMargins(v: unknown, paper: Paper, fontPt: number): Partial<Margins> {
  const ctxX = { fontPt, basisMm: paper.widthMm, bare: 'pt' as const };
  const ctxY = { fontPt, basisMm: paper.heightMm, bare: 'pt' as const };
  const out: Partial<Margins> = {};
  if (!isObj(v)) {
    const all = parseLength(v, ctxX);
    return all == null ? out : { top: all, right: all, bottom: all, left: all };
  }
  const x = parseLength(v.x, ctxX);
  const y = parseLength(v.y, ctxY);
  const rest = parseLength(v.rest, ctxX);
  if (rest != null) Object.assign(out, { top: rest, right: rest, bottom: rest, left: rest });
  if (x != null) Object.assign(out, { left: x, right: x });
  if (y != null) Object.assign(out, { top: y, bottom: y });
  const inside = parseLength(v.inside, ctxX);
  const outside = parseLength(v.outside, ctxX);
  if (inside != null) out.left = inside;
  if (outside != null) out.right = outside;
  for (const k of ['top', 'right', 'bottom', 'left'] as const) {
    const n = parseLength(v[k], k === 'top' || k === 'bottom' ? ctxY : ctxX);
    if (n != null) out[k] = n;
  }
  return out;
}

/** KOMA-Script scrartcl with DIV=11 on the given paper (approximate; see header). */
function komaMargins(p: Paper): Margins {
  const div = 11;
  const side = p.widthMm / div;
  return { left: side, right: side, top: p.heightMm / div, bottom: (2 * p.heightMm) / div };
}

const inch = 25.4;

export function derivePageStyle(
  metaIn: Meta | null | undefined,
  target: PreviewTarget,
  /** The Word reference document's page and styles (`reference-doc:`), when set and readable. */
  refDoc?: ReferenceDocStyle | null,
  /**
   * qwrite templates by name (`_extensions/<name>/qwrite-template.yml`, parsed by the server). Used when
   * the previewed format is `<name>-docx` / `<name>-typst` / `<name>-html`, beneath the front matter.
   */
  templates?: Record<string, TemplateSpec> | null,
): PageStyle {
  const meta = isObj(metaIn) ? metaIn : {};
  const s = scopeFor(meta, target);
  const engine = s.engine;
  const tname = s.key ? splitExtensionFormat(s.key)?.template : undefined;
  const spec = tname ? templates?.[tname] : undefined;
  const style = { ...derivePlain(meta, s, target), captions: captionPlaces(s, spec) };
  // qwrite's export draws the Word cover as Typst does (cover.ts), so every format shows the same cover.
  const cover = spec ? (spec.cover ?? defaultCover(spec)) : null;
  if (engine === 'docx') {
    // A `reference-doc:` in the front matter replaces the template's (as in Quarto).
    const ref = refDoc ?? (spec ? templateReferenceStyle(spec) : null);
    const out = ref ? applyReferenceDoc(style, ref) : style;
    // The template's header and footer are in its reference.docx; a reference-doc of the front matter has its own.
    const running = spec && !refDoc ? { header: spec.header, footer: spec.footer, sizePt: spec.sizes.headerFooter } : null;
    const withBorders = spec && out.table ? { ...out, table: { ...out.table, borders: spec.tables?.borders ?? 'booktabs' } } : out;
    return { ...(spec && !has(s, 'number-sections') ? { ...withBorders, sectionNumbers: { ...withBorders.sectionNumbers, enabled: spec.headings.numbered } } : withBorders), ...(spec ? { footnotePt: spec.sizes.footnote } : {}), cover, running };
  }
  // Typst: a `page-numbering` in the front matter replaces the template's footer with Quarto's page number.
  const running =
    spec && engine === 'typst'
      ? { header: spec.header, footer: !has(s, 'page-numbering') ? spec.footer : [false, 'false', null, ''].includes(opt(s, 'page-numbering') as never) ? { left: '', center: '', right: '' } : { left: '', center: '{page}', right: '' }, sizePt: spec.sizes.headerFooter }
      : null;
  return { ...(spec && (engine === 'typst' || engine === 'html') ? applyTemplate(style, spec, s) : style), cover, running };
}

const has = (s: Scope, name: string) => opt(s, name) != null;
const PT_MM = 25.4 / 72;

/** What a template's generated reference.docx holds, in the reference-document shape the Word preview reads. */
export function templateReferenceStyle(spec: TemplateSpec): ReferenceDocStyle {
  const sz = spec.sizes;
  const sp = spec.spacing;
  const color = spec.colors.heading.toUpperCase() === '#000000' ? null : spec.colors.heading;
  const para = (o: Partial<ReferenceDocStyle['body']>): ReferenceDocStyle['body'] => ({
    font: spec.fonts.body,
    sizePt: sz.body,
    bold: false,
    italic: false,
    color: null,
    spaceBeforePt: 0,
    spaceAfterPt: 0,
    lineMultiple: 1,
    lineExactPt: null,
    align: 'left',
    firstLineIndentPt: 0,
    ...o,
  });
  const hs = [sz.h1, sz.h2, sz.h3, sz.h4, sz.h5, sz.h6];
  const m = spec.page.margins;
  return {
    paper: { widthMm: spec.page.widthMm, heightMm: spec.page.heightMm, landscape: spec.page.landscape },
    margins: { top: m.top * PT_MM, right: m.right * PT_MM, bottom: m.bottom * PT_MM, left: m.left * PT_MM },
    body: para({
      spaceBeforePt: sp.beforePt,
      spaceAfterPt: sp.afterPt,
      lineMultiple: sp.lineExactPt != null ? null : (sp.line ?? 1),
      lineExactPt: sp.lineExactPt,
      align: spec.justify ? 'justify' : 'left',
      firstLineIndentPt: sp.indentPt,
    }),
    headings: spec.headings.levels.map((l, i) =>
      para({ font: spec.fonts.heading, sizePt: hs[i], bold: l.bold, italic: l.italic, color, spaceBeforePt: l.beforePt, spaceAfterPt: l.afterPt }),
    ),
    title: para({ font: spec.fonts.heading, sizePt: sz.title, bold: true, align: 'center', spaceAfterPt: 18 }),
    caption: para({ sizePt: sz.caption, spaceAfterPt: 6 }),
    tableSizePt: sz.table,
    tableLineMultiple: sp.tableLine,
    tableLineExactPt: null,
    tablePadTopPt: sp.tablePaddingPt,
    tablePadBottomPt: sp.tablePaddingPt,
  };
}

/**
 * Typst and HTML with a template: the spec gives what the front matter leaves unset (`papersize`,
 * `margin`, `fontsize`, `mainfont`, `linestretch`, `number-sections`...), and everything the front
 * matter cannot say (heading sizes and styles, spacing, justification, tables).
 */
function applyTemplate(base: PageStyle, spec: TemplateSpec, s: Scope): PageStyle {
  const out: PageStyle = { ...base };
  const m = spec.page.margins;
  if (base.engine === 'typst') {
    if (!has(s, 'papersize')) out.paper = { name: spec.page.paper, widthMm: spec.page.widthMm, heightMm: spec.page.heightMm };
    if (!has(s, 'margin')) out.margins = { top: m.top * PT_MM, right: m.right * PT_MM, bottom: m.bottom * PT_MM, left: m.left * PT_MM };
  }
  if (!has(s, 'fontsize')) out.fontSizePt = spec.sizes.body;
  const body = out.fontSizePt;
  if (!has(s, 'mainfont')) out.bodyFont = fontStack(spec.fonts.body, 'serif', base.bodyFont);
  if (!has(s, 'heading-family')) out.headingFont = fontStack(spec.fonts.heading, 'serif', base.headingFont);
  if (!has(s, 'monofont')) out.monoFont = fontStack(spec.fonts.mono, 'mono', base.monoFont);
  const wordSingle = fontLineMetrics(spec.fonts.body).wordSingle;
  if (!has(s, 'linestretch')) out.lineHeight = spec.spacing.lineExactPt != null ? spec.spacing.lineExactPt / body : wordSingle * (spec.spacing.line ?? 1);
  out.justify = spec.justify;
  out.paragraphGapEm = Math.max(spec.spacing.beforePt, spec.spacing.afterPt) / body;
  out.paragraphIndentEm = spec.spacing.indentPt / body;
  const levels = spec.headings.levels;
  const hs = [spec.sizes.h1, spec.sizes.h2, spec.sizes.h3, spec.sizes.h4, spec.sizes.h5, spec.sizes.h6];
  const italic = levels.findIndex((l) => l.italic);
  out.headings = {
    scale: hs.map((h) => h / body),
    weight: levels[0].bold ? 700 : 400,
    weights: levels.map((l) => (l.bold ? 700 : 400)),
    color: spec.colors.heading.toUpperCase() === '#000000' ? null : spec.colors.heading,
    italicFrom: italic >= 0 ? italic + 1 : 99,
    styles: levels.map((l) => (l.italic ? 'italic' : 'normal')),
    marginTopEm: levels[0].beforePt / hs[0],
    marginBottomEm: levels[0].afterPt / hs[0],
    marginsEm: hs.map((h, i) => [(levels[i] ?? levels[0]).beforePt / h, (levels[i] ?? levels[0]).afterPt / h]),
  };
  if (!has(s, 'number-sections')) out.sectionNumbers = { ...base.sectionNumbers, enabled: spec.headings.numbered };
  if (base.engine === 'typst') out.title = { sizePt: spec.sizes.title, weight: 700, font: out.headingFont, color: null, align: 'center', spaceAfterPt: 18 };
  out.abstractPt = spec.sizes.abstract;
  out.footnotePt = spec.sizes.footnote;
  out.captionPt = spec.sizes.caption;
  out.titleBlockPt = { title: spec.sizes.title, subtitle: spec.sizes.subtitle, note: spec.sizes.caption };
  out.table = { fontPt: spec.sizes.table, lineHeight: wordSingle * spec.spacing.tableLine, padTopPt: spec.spacing.tablePaddingPt, padBottomPt: spec.spacing.tablePaddingPt, borders: spec.tables?.borders ?? 'booktabs' };
  return out;
}

/**
 * Word export with a reference document: Pandoc copies its page setup and styles, so the preview
 * follows them instead of Pandoc's defaults. Front-matter `fontsize`/`mainfont`/`linestretch` are
 * ignored by Quarto's Word writer and so are ignored here too.
 */
export function applyReferenceDoc(base: PageStyle, ref: ReferenceDocStyle): PageStyle {
  const { body } = ref;
  const bodyPt = body.sizePt > 0 ? body.sizePt : base.fontSizePt;
  const font = (name: string | null, dflt: 'serif' | 'sans', fallback: string) => (name ? fontStack(name, dflt, fallback) : fallback);
  const wordSingle = fontLineMetrics(body.font).wordSingle;
  const lineHeight = body.lineMultiple != null ? wordSingle * body.lineMultiple : body.lineExactPt != null ? body.lineExactPt / bodyPt : base.lineHeight;
  const h1 = ref.headings[0] ?? body;
  const italicLevel = ref.headings.findIndex((h) => h.italic);
  // Word puts the larger of one paragraph's space after and the next one's space before between them.
  const gapPt = Math.max(body.spaceAfterPt, body.spaceBeforePt);
  return {
    ...base,
    paper: { name: 'reference-doc', widthMm: ref.paper.widthMm, heightMm: ref.paper.heightMm },
    margins: { ...ref.margins },
    table: {
      fontPt: ref.tableSizePt,
      lineHeight:
        ref.tableLineMultiple != null
          ? wordSingle * ref.tableLineMultiple
          : ref.tableLineExactPt != null
            ? ref.tableLineExactPt / (ref.tableSizePt ?? bodyPt)
            : null,
      padTopPt: ref.tablePadTopPt,
      padBottomPt: ref.tablePadBottomPt,
    },
    captionPt: ref.caption.sizePt > 0 ? ref.caption.sizePt : undefined,
    title: {
      sizePt: ref.title.sizePt > 0 ? ref.title.sizePt : bodyPt,
      weight: ref.title.bold ? 700 : 400,
      font: font(ref.title.font, 'sans', font(h1.font, 'sans', base.headingFont)),
      color: ref.title.color,
      align: ref.title.align,
      spaceAfterPt: ref.title.spaceAfterPt,
    },
    fontSizePt: bodyPt,
    bodyFont: font(body.font, 'sans', base.bodyFont),
    headingFont: font(h1.font, 'sans', base.headingFont),
    lineHeight,
    justify: body.align === 'justify',
    paragraphGapEm: gapPt / bodyPt,
    paragraphIndentEm: Math.max(0, body.firstLineIndentPt / bodyPt),
    headings: {
      scale: ref.headings.map((h) => (h.sizePt > 0 ? h.sizePt / bodyPt : 1)),
      weight: h1.bold ? 700 : 400,
      weights: ref.headings.map((h) => (h.bold ? 700 : 400)),
      color: h1.color,
      italicFrom: italicLevel >= 0 ? italicLevel + 1 : 99,
      styles: ref.headings.map((h) => (h.italic ? 'italic' : 'normal')),
      marginTopEm: h1.spaceBeforePt / (h1.sizePt || bodyPt),
      marginBottomEm: h1.spaceAfterPt / (h1.sizePt || bodyPt),
      marginsEm: ref.headings.map((h) => [h.spaceBeforePt / (h.sizePt || bodyPt), h.spaceAfterPt / (h.sizePt || bodyPt)]),
    },
  };
}

function derivePlain(meta: Meta, s: Scope, target: PreviewTarget): PageStyle {
  const engine = s.engine;

  // --- font size ---------------------------------------------------------
  const defPt = engine === 'docx' || engine === 'html' ? 12 : 11;
  let fontSizePt = parseFontSize(opt(s, 'fontsize'), defPt) ?? defPt;
  if (engine === 'latex') {
    // LaTeX classes only offer a few sizes.
    fontSizePt = [10, 11, 12].reduce((a, b) => (Math.abs(b - fontSizePt) < Math.abs(a - fontSizePt) ? b : a));
  }

  // --- paper, orientation, margins ---------------------------------------
  const geom = engine === 'latex' ? parseGeometry(opt(s, 'geometry'), fontSizePt) : null;
  const classOpts = flagsOf(opt(s, 'classoption'));
  const fixedPaper = engine === 'docx' || engine === 'html';
  const landscape = fixedPaper ? false : truthy(opt(s, 'landscape')) || !!geom?.landscape || classOpts.includes('landscape');
  const paperName = fixedPaper ? 'letter' : (opt(s, 'papersize') ?? geom?.paper);
  const paper = paperSize(paperName, landscape) ?? paperSize('letter', landscape)!;

  let margins: Margins;
  if (engine === 'html') {
    margins = { top: 16, right: 16, bottom: 16, left: 16 };
  } else if (engine === 'docx') {
    margins = { top: inch, right: inch, bottom: inch, left: inch };
  } else if (engine === 'typst') {
    const m = typstMargins(opt(s, 'margin'), paper, fontSizePt);
    margins = { top: 1.25 * inch, right: 1.25 * inch, bottom: 1.25 * inch, left: 1.25 * inch, ...m };
  } else {
    margins = { ...komaMargins(paper), ...(geom?.margins ?? {}) };
  }
  // Never let margins swallow the sheet.
  const maxX = paper.widthMm * 0.4;
  const maxY = paper.heightMm * 0.4;
  margins.left = Math.min(Math.max(margins.left, 0), maxX);
  margins.right = Math.min(Math.max(margins.right, 0), maxX);
  margins.top = Math.min(Math.max(margins.top, 0), maxY);
  margins.bottom = Math.min(Math.max(margins.bottom, 0), maxY);

  // --- fonts -------------------------------------------------------------
  const serifish = engine === 'typst' || engine === 'latex';
  const mainfont = opt(s, 'mainfont');
  const heading = opt(s, 'heading-family') ?? (engine === 'latex' ? opt(s, 'sansfont') : undefined);
  const bodyDefault = serifish ? `"Libertinus Serif", "Linux Libertine O", ${SERIF_FALLBACK}` : SANS_FALLBACK;
  const bodyFont = mainfont ? fontStack(mainfont, serifish ? 'serif' : 'sans', bodyDefault) : bodyDefault;
  let headingDefault: string;
  if (engine === 'latex') headingDefault = `"Latin Modern Sans", "CMU Sans Serif", ${SANS_FALLBACK}`;
  else if (engine === 'docx') headingDefault = `"Aptos Display", ${SANS_FALLBACK}`;
  else headingDefault = bodyFont;
  const headingFont = heading ? fontStack(heading, 'sans', headingDefault) : headingDefault;
  const monoFont = fontStack(opt(s, 'monofont'), 'mono', MONO_FALLBACK);

  // --- spacing / alignment -----------------------------------------------
  const stretch = Number(opt(s, 'linestretch'));
  const k = Number.isFinite(stretch) && stretch > 0.5 && stretch < 4 ? stretch : 1;
  const base = { typst: 1.31, latex: 1.236, docx: 1.22, html: 1.5, slides: 1.3 }[engine];
  const lineHeight = base * k;
  const justify = serifish;
  const indent = engine === 'latex' && truthy(opt(s, 'indent')) ? 1.5 : 0;
  const paragraphGapEm = { typst: 0.55, latex: indent ? 0 : 0.62, docx: 0.75, html: 1, slides: 0.6 }[engine];

  const headings =
    engine === 'typst'
      ? { scale: [1.4, 1.2, 1, 1, 1, 1], weight: 700, color: null, italicFrom: 99, marginTopEm: 0.75, marginBottomEm: 0.6 }
      : engine === 'latex'
        ? { scale: [1.31, 1.09, 1, 1, 1, 1], weight: 700, color: null, italicFrom: 99, marginTopEm: 1.4, marginBottomEm: 0.6 }
        : engine === 'docx'
          ? { scale: [20 / 12, 16 / 12, 14 / 12, 1, 1, 1], weight: 400, color: '#0F4761', italicFrom: 4, marginTopEm: 1.2, marginBottomEm: 0.35 }
          : { scale: [2, 1.5, 1.25, 1, 0.9, 0.85], weight: 500, color: null, italicFrom: 99, marginTopEm: 1.2, marginBottomEm: 0.5 };

  // --- numbering, toc, columns, lang --------------------------------------
  const depthRaw = Number(opt(s, 'number-depth'));
  const sectionNumbers = {
    enabled: truthy(opt(s, 'number-sections')),
    depth: Number.isFinite(depthRaw) && depthRaw >= 1 ? Math.min(6, Math.floor(depthRaw)) : 6,
  };
  const tdRaw = Number(opt(s, 'toc-depth'));
  const toc = {
    enabled: truthy(opt(s, 'toc')),
    depth: Number.isFinite(tdRaw) && tdRaw >= 1 ? Math.min(6, Math.floor(tdRaw)) : 3,
    title: str(opt(s, 'toc-title')) || 'Table of contents',
  };
  let columns = 1;
  if (engine === 'typst') {
    const c = Number(opt(s, 'columns'));
    if (Number.isFinite(c) && c >= 2) columns = Math.min(4, Math.floor(c));
  } else if (engine === 'latex' && classOpts.includes('twocolumn')) columns = 2;
  const lang = str(opt(s, 'lang')) || 'en';

  return {
    target,
    engine,
    paged: engine !== 'html',
    paper,
    margins,
    fontSizePt,
    bodyFont,
    headingFont,
    monoFont,
    lineHeight,
    justify,
    paragraphGapEm,
    paragraphIndentEm: indent,
    headings,
    sectionNumbers,
    toc,
    columns,
    lang,
    captions: captionPlaces(s, undefined),
    titleStyle: engine === 'html' ? 'left' : 'center',
  };
}
