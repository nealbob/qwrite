/**
 * qwrite templates: one small YAML spec (`qwrite-template.yml`) per template, the source of truth for
 * a Quarto extension's Word, Typst and HTML formats. This module turns the parsed YAML (any value) into
 * a complete, validated {@link TemplateSpec} with every default filled in. Pure: no YAML parser, no I/O
 * (the server parses the file; the web preview receives the normalised spec as JSON).
 *
 * Lengths are normalised to points. Paper is kept in millimetres (exact for the named sizes).
 */
import type { SectionAlign, SlideAspect, TableBorders, TemplateCover, TemplateHeaderFooter, TemplateHeadingLevel, TemplateSlides, TemplateSpec } from './types.js';
import { SECTION_ALIGNS, SLIDE_TRANSITIONS } from './types.js';

export interface TemplateParseResult {
  /** The spec with defaults filled in (always present: invalid values fall back to the default). */
  spec: TemplateSpec;
  /** Values that could not be used (the default was used instead). */
  errors: string[];
  /** Unknown keys and other things that do not stop the template from working. */
  warnings: string[];
}

const PAPERS: Record<string, [number, number]> = {
  a4: [210, 297],
  a5: [148, 210],
  a3: [297, 420],
  letter: [215.9, 279.4],
  legal: [215.9, 355.6],
};

/** Typst / Quarto `papersize` names for the supported papers. */
export const TYPST_PAPER: Record<string, string> = { a4: 'a4', a5: 'a5', a3: 'a3', letter: 'us-letter', legal: 'us-legal' };

/**
 * Calibrated vertical line metrics for common document fonts (fraction of font size):
 * - `wordSingle`: Microsoft Word's "Single" line-spacing pitch (from OS/2 metrics, e.g. ~1.16 for
 *   Times New Roman, ~1.15 for Georgia, ~1.22 for Calibri/Aptos).
 * - `typstBox`: Typst's default line-box height before `par.leading` is added (~0.68–0.70em).
 */
export interface FontLineMetrics {
  wordSingle: number;
  typstBox: number;
}

const FONT_METRICS: Array<[RegExp, FontLineMetrics]> = [
  [/times\s+new\s+roman|times\b/i, { wordSingle: 1.16, typstBox: 0.68 }],
  [/georgia/i, { wordSingle: 1.15, typstBox: 0.70 }],
  [/arial|helvetica/i, { wordSingle: 1.15, typstBox: 0.69 }],
  [/calibri|aptos/i, { wordSingle: 1.22, typstBox: 0.69 }],
  [/cambria/i, { wordSingle: 1.17, typstBox: 0.69 }],
  [/segoe\s+ui/i, { wordSingle: 1.33, typstBox: 0.72 }],
  [/computer\s+modern|latin\s+modern|libertinus|linux\s+libertine/i, { wordSingle: 1.20, typstBox: 0.68 }],
];

const DEFAULT_FONT_METRICS: FontLineMetrics = { wordSingle: 1.18, typstBox: 0.69 };

export function fontLineMetrics(fontName: string | null | undefined): FontLineMetrics {
  if (!fontName) return DEFAULT_FONT_METRICS;
  for (const [re, m] of FONT_METRICS) if (re.test(fontName)) return m;
  return DEFAULT_FONT_METRICS;
}

const PT_PER: Record<string, number> = { pt: 1, mm: 72 / 25.4, cm: 72 / 2.54, in: 72, pc: 12, px: 0.75 };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** "2.5cm", "1in", "12pt", 12 (bare: `bare` unit, or an error when null). Returns points, or null. */
export function lengthPt(v: unknown, bare: 'pt' | null = 'pt'): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && bare ? v * PT_PER[bare] : null;
  if (typeof v !== 'string') return null;
  const m = /^\s*(-?\d*\.?\d+)\s*(pt|mm|cm|in|pc|px)?\s*$/i.exec(v);
  if (!m) return null;
  const unit = m[2]?.toLowerCase() ?? bare;
  if (!unit) return null;
  return parseFloat(m[1]) * PT_PER[unit];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const KNOWN: Record<string, string[] | null> = {
  '': ['name', 'title', 'description', 'kind', 'slides', 'page', 'fonts', 'sizes', 'spacing', 'justify', 'headings', 'captions', 'tables', 'colors', 'header', 'footer', 'cover', 'memory'],
  cover: ['image', 'background', 'color', 'align', 'top', 'title', 'subtitle', 'note'],
  page: ['paper', 'orientation', 'margins'],
  'page.margins': ['top', 'right', 'bottom', 'left', 'x', 'y'],
  fonts: ['body', 'heading', 'mono'],
  sizes: ['body', 'title', 'subtitle', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'caption', 'table', 'footnote', 'table-note', 'abstract', 'header-footer'],
  spacing: ['line', 'before', 'after', 'indent', 'table-line', 'table-padding'],
  headings: ['numbered', 'style', 'space-before', 'space-after'],
  captions: ['table', 'figure', 'label', 'separator'],
  tables: ['borders'],
  colors: ['heading', 'link'],
  header: ['left', 'center', 'right'],
  footer: ['left', 'center', 'right'],
  slides: ['aspect', 'slide-number', 'footer', 'logo', 'transition', 'incremental', 'background', 'color', 'section-align', 'title-slide'],
  'slides.title-slide': ['background', 'color', 'image'],
  // Writing-memory tags for documents using the template (read by the server's MemoryService).
  memory: ['genre', 'venue', 'audience'],
};

/** Placeholders allowed in header/footer text. */
export const TEMPLATE_PLACEHOLDERS = ['page', 'pages', 'title', 'author'] as const;

export type TemplateTextPart = { text: string } | { field: (typeof TEMPLATE_PLACEHOLDERS)[number] };

/** Split header/footer text into literal text and `{page}`-style fields (unknown `{x}` stays text). */
export function splitPlaceholders(s: string): TemplateTextPart[] {
  const out: TemplateTextPart[] = [];
  let last = 0;
  for (const m of s.matchAll(/\{(\w+)\}/g)) {
    const f = m[1] as (typeof TEMPLATE_PLACEHOLDERS)[number];
    if (!TEMPLATE_PLACEHOLDERS.includes(f)) continue;
    if (m.index! > last) out.push({ text: s.slice(last, m.index) });
    out.push({ field: f });
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/** Defaults: a plain A4 article (see templates/article for the bundled one). */
export function defaultTemplateSpec(name = 'template'): TemplateSpec {
  const body = 11;
  return {
    name,
    title: name,
    description: '',
    page: { paper: 'a4', widthMm: 210, heightMm: 297, landscape: false, margins: { top: 72, right: 72, bottom: 72, left: 72 } },
    fonts: { body: 'Times New Roman', heading: 'Times New Roman', mono: 'Courier New' },
    sizes: sizesFor(body, {}),
    spacing: { line: 1.15, lineExactPt: null, beforePt: 0, afterPt: 6, indentPt: 0, tableLine: 1, tablePaddingPt: 2 },
    justify: false,
    headings: { numbered: false, levels: headingLevels([], [], []) },
    captions: { table: 'above', figure: 'below', label: 'plain', separator: null },
    tables: { borders: 'booktabs' },
    colors: { heading: '#000000', link: '#000000' },
    header: { left: '', center: '', right: '' },
    footer: { left: '', center: '{page}', right: '' },
    cover: null,
    kind: 'document',
    slides: null,
  };
}

/** Slide sizes by aspect ratio, in Reveal.js px (= points: 960 x 540 is PowerPoint's 13.33 x 7.5 in widescreen slide). */
export const SLIDE_SIZES: Record<SlideAspect, [number, number]> = { '16:9': [960, 540], '4:3': [720, 540], '16:10': [864, 540] };

const PT_TO_MM = 25.4 / 72;

/** Defaults for `kind: slides`: a white 16:9 deck in a sans-serif face, slide-sized type. */
export function defaultSlidesSpec(name = 'template'): TemplateSpec {
  const spec = defaultTemplateSpec(name);
  const [w, h] = SLIDE_SIZES['16:9'];
  const pad = 36;
  spec.kind = 'slides';
  spec.page = { paper: 'slides', widthMm: round2(w * PT_TO_MM), heightMm: round2(h * PT_TO_MM), landscape: true, margins: { top: pad, right: pad * 1.5, bottom: pad, left: pad * 1.5 } };
  spec.fonts = { body: 'Arial', heading: 'Arial', mono: 'Consolas' };
  spec.sizes = slideSizesFor(28, {});
  spec.spacing = { ...spec.spacing, line: 1.1, afterPt: 10 };
  spec.headings = { numbered: false, levels: headingLevels(['bold'], [0], [16]) };
  spec.footer = { left: '', center: '', right: '' };
  spec.slides = {
    aspect: '16:9',
    widthPx: w,
    heightPx: h,
    slideNumber: true,
    footer: '',
    logo: null,
    transition: 'none',
    incremental: false,
    background: null,
    color: null,
    sectionAlign: 'middle',
    titleSlide: { background: null, color: null, image: null },
  };
  return spec;
}

/** Type sizes for slides from the body size: slide titles (h2) and section titles (h1) well above the text. */
function slideSizesFor(body: number, given: Partial<TemplateSpec['sizes']>): TemplateSpec['sizes'] {
  const r = (k: number) => Math.round(body * k * 2) / 2;
  const s = {
    body,
    title: r(2),
    subtitle: r(1.15),
    h1: r(1.7),
    h2: r(1.4),
    h3: r(1.15),
    h4: body,
    h5: body,
    h6: body,
    caption: r(0.75),
    table: r(0.8),
    footnote: r(0.65),
    tableNote: r(0.65),
    abstract: r(0.85),
    headerFooter: r(0.55),
  };
  return { ...s, ...given };
}

/** The cover a bare `cover:` (or `cover: true`) gives, for a spec's page and sizes. */
export function defaultCover(spec: Pick<TemplateSpec, 'page' | 'sizes'>): TemplateCover {
  const s = spec.sizes;
  return {
    image: 'full-width',
    background: null,
    color: null,
    align: 'left',
    topPt: round2(((spec.page.heightMm / 25.4) * 72) * 0.3),
    sizes: { title: s.title, subtitle: s.subtitle, note: s.body },
  };
}

function sizesFor(body: number, given: Partial<TemplateSpec['sizes']>): TemplateSpec['sizes'] {
  const r = (k: number) => Math.round(body * k * 2) / 2;
  const s = {
    body,
    title: r(1.5),
    subtitle: r(1.2),
    h1: r(1.3),
    h2: r(1.15),
    h3: body,
    h4: body,
    h5: body,
    h6: body,
    caption: Math.max(6, body - 1),
    table: Math.max(6, body - 1),
    footnote: Math.max(6, body - 2),
    tableNote: Math.max(6, body - 2),
    abstract: Math.max(6, body - 1),
    headerFooter: Math.max(6, body - 1),
  };
  const out = { ...s, ...given };
  // h5/h6 follow h4 unless given.
  if (given.h4 != null) {
    if (given.h5 == null) out.h5 = given.h4;
    if (given.h6 == null) out.h6 = out.h5;
  }
  return out;
}

const DEFAULT_STYLE = ['bold', 'bold', 'bold', 'italic', 'italic', 'italic'];
const DEFAULT_BEFORE = [18, 14, 12, 12, 12, 12];
const DEFAULT_AFTER = [6, 6, 3, 3, 3, 3];

function headingLevels(style: string[], before: number[], after: number[]): TemplateHeadingLevel[] {
  const pick = <T>(list: T[], dflt: T[], i: number): T => (i < list.length ? list[i] : list.length ? list[list.length - 1] : dflt[i]);
  return [0, 1, 2, 3, 4, 5].map((i) => {
    const st = pick(style, DEFAULT_STYLE, i).toLowerCase();
    return { bold: /\bbold\b/.test(st), italic: /\bitalic\b/.test(st), beforePt: pick(before, DEFAULT_BEFORE, i), afterPt: pick(after, DEFAULT_AFTER, i) };
  });
}

/**
 * There is one title size and one subtitle size, on a cover or not. Older specs gave the cover its own
 * (`cover: {title: 34}`): those become the sizes.
 */
export function unifyTitleSizes(raw: Obj): Obj {
  const cover = raw.cover;
  if (!isObj(cover) || (cover.title == null && cover.subtitle == null)) return raw;
  const { title, subtitle, ...rest } = cover;
  const sizes = { ...(isObj(raw.sizes) ? raw.sizes : {}), ...(title != null ? { title } : {}), ...(subtitle != null ? { subtitle } : {}) };
  return { ...raw, sizes, cover: Object.keys(rest).length ? rest : true };
}

/** Normalise the parsed YAML of a `qwrite-template.yml` (any value) into a complete spec. */
export function normalizeTemplateSpec(raw: unknown, fallbackName = 'template'): TemplateParseResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const slidesKind = isObj(raw) && raw.kind === 'slides';
  const spec = slidesKind ? defaultSlidesSpec(fallbackName) : defaultTemplateSpec(fallbackName);
  if (raw == null) return { spec, errors, warnings };
  if (isObj(raw) && raw.kind != null && raw.kind !== 'slides' && raw.kind !== 'document') errors.push('"kind" must be document or slides');
  if (!isObj(raw)) {
    errors.push('the template file must be a YAML mapping (key: value lines)');
    return { spec, errors, warnings };
  }
  raw = unifyTitleSizes(raw);
  if (!isObj(raw)) return { spec, errors, warnings };

  const checkKeys = (o: unknown, at: string) => {
    if (!isObj(o)) return;
    const known = KNOWN[at];
    if (!known) return;
    for (const k of Object.keys(o)) if (!known.includes(k)) warnings.push(`unknown key "${at ? `${at}.` : ''}${k}" (ignored)`);
  };
  const section = (key: string): Obj => {
    const v = raw[key];
    if (v == null) return {};
    if (!isObj(v)) {
      errors.push(`"${key}" must be a mapping`);
      return {};
    }
    checkKeys(v, key);
    return v;
  };
  checkKeys(raw, '');

  const text = (v: unknown, at: string): string | null => {
    if (v == null) return null;
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    errors.push(`"${at}" must be text`);
    return null;
  };
  const bool = (v: unknown, at: string): boolean | null => {
    if (v == null) return null;
    if (typeof v === 'boolean') return v;
    if (v === 'true' || v === 'yes') return true;
    if (v === 'false' || v === 'no') return false;
    errors.push(`"${at}" must be true or false`);
    return null;
  };
  const pt = (v: unknown, at: string, opts: { bare?: 'pt' | null; min?: number; max?: number } = {}): number | null => {
    if (v == null) return null;
    const n = lengthPt(v, opts.bare === undefined ? 'pt' : opts.bare);
    if (n == null) {
      errors.push(`"${at}": ${JSON.stringify(v)} is not a length${opts.bare === null ? ' (give a unit: cm, mm, in or pt)' : ' (a number of points, or with a unit: pt, cm, mm, in)'}`);
      return null;
    }
    if ((opts.min != null && n < opts.min) || (opts.max != null && n > opts.max)) {
      errors.push(`"${at}": ${JSON.stringify(v)} is out of range`);
      return null;
    }
    return round2(n);
  };
  const color = (v: unknown, at: string): string | null => {
    const s = text(v, at);
    if (s == null) return null;
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(s.trim());
    if (!m) {
      errors.push(`"${at}": ${JSON.stringify(s)} is not a colour (use "#RRGGBB")`);
      return null;
    }
    const hex = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
    return `#${hex.toUpperCase()}`;
  };
  const list = <T>(v: unknown, at: string, one: (x: unknown, at: string) => T | null): T[] => {
    if (v == null) return [];
    const arr = Array.isArray(v) ? v : [v];
    const out: T[] = [];
    arr.forEach((x, i) => {
      const r = one(x, `${at}[${i + 1}]`);
      if (r != null) out.push(r);
    });
    return out;
  };

  // --- identity -------------------------------------------------------------
  const name = text(raw.name, 'name');
  if (name != null) {
    if (/^[a-z0-9][a-z0-9_-]*$/i.test(name)) spec.name = name;
    else errors.push(`"name": ${JSON.stringify(name)} must be letters, digits, - and _ (it becomes the folder name and the format names <name>-docx, <name>-typst, <name>-html)`);
  }
  spec.title = text(raw.title, 'title') ?? spec.name;
  spec.description = text(raw.description, 'description') ?? '';

  // --- page -----------------------------------------------------------------
  const page = section('page');
  if (slidesKind && (page.paper != null || page.orientation != null)) warnings.push('"page.paper" and "page.orientation" do not apply to slides (use slides.aspect)');
  const paper = slidesKind ? null : text(page.paper, 'page.paper');
  if (paper != null) {
    const k = paper.trim().toLowerCase().replace(/^us-?/, '');
    if (k in PAPERS) spec.page.paper = k;
    else errors.push(`"page.paper": ${JSON.stringify(paper)} is not supported (use ${Object.keys(PAPERS).join(', ')})`);
  }
  const orient = slidesKind ? null : text(page.orientation, 'page.orientation');
  if (orient != null) {
    if (orient === 'portrait' || orient === 'landscape') spec.page.landscape = orient === 'landscape';
    else errors.push('"page.orientation" must be portrait or landscape');
  }
  if (!slidesKind) {
    const [pw, ph] = PAPERS[spec.page.paper];
    spec.page.widthMm = spec.page.landscape ? ph : pw;
    spec.page.heightMm = spec.page.landscape ? pw : ph;
  }
  const mar = page.margins;
  if (mar != null) {
    const lim = { bare: null, min: 0, max: 300 } as const;
    if (isObj(mar)) {
      checkKeys(mar, 'page.margins');
      const m = spec.page.margins;
      const x = pt(mar.x, 'page.margins.x', lim);
      const y = pt(mar.y, 'page.margins.y', lim);
      if (x != null) m.left = m.right = x;
      if (y != null) m.top = m.bottom = y;
      for (const k of ['top', 'right', 'bottom', 'left'] as const) {
        const n = pt(mar[k], `page.margins.${k}`, lim);
        if (n != null) m[k] = n;
      }
    } else {
      const n = pt(mar, 'page.margins', lim);
      if (n != null) spec.page.margins = { top: n, right: n, bottom: n, left: n };
    }
  }

  // --- fonts ----------------------------------------------------------------
  const fonts = section('fonts');
  const fontName = (v: unknown, at: string) => {
    const s = text(v, at);
    if (s == null) return null;
    const clean = s.replace(/["'\\;{}<>$#[\]]/g, '').trim();
    if (!clean) errors.push(`"${at}" is empty`);
    return clean || null;
  };
  const body = fontName(fonts.body, 'fonts.body');
  if (body) spec.fonts.body = spec.fonts.heading = body;
  const heading = fontName(fonts.heading, 'fonts.heading');
  if (heading) spec.fonts.heading = heading;
  const mono = fontName(fonts.mono, 'fonts.mono');
  if (mono) spec.fonts.mono = mono;

  // --- sizes ----------------------------------------------------------------
  const sizes = section('sizes');
  const size = (k: string) => pt(sizes[k], `sizes.${k}`, { min: 4, max: k === 'title' || k === 'subtitle' ? 144 : 96 });
  const given: Partial<TemplateSpec['sizes']> = {};
  const map: Array<[keyof TemplateSpec['sizes'], string]> = [
    ['title', 'title'],
    ['subtitle', 'subtitle'],
    ['h1', 'h1'],
    ['h2', 'h2'],
    ['h3', 'h3'],
    ['h4', 'h4'],
    ['h5', 'h5'],
    ['h6', 'h6'],
    ['caption', 'caption'],
    ['table', 'table'],
    ['footnote', 'footnote'],
    ['tableNote', 'table-note'],
    ['abstract', 'abstract'],
    ['headerFooter', 'header-footer'],
  ];
  for (const [k, y] of map) {
    const n = size(y);
    if (n != null) given[k] = n;
  }
  spec.sizes = slidesKind ? slideSizesFor(size('body') ?? spec.sizes.body, given) : sizesFor(size('body') ?? spec.sizes.body, given);

  // --- spacing --------------------------------------------------------------
  const sp = section('spacing');
  const lineOf = (v: unknown, at: string): { multiple: number | null; exact: number | null } | null => {
    if (v == null) return null;
    if (typeof v === 'number' || (typeof v === 'string' && /^\s*\d*\.?\d+\s*$/.test(v))) {
      const n = Number(v);
      if (n >= 0.5 && n <= 4) return { multiple: n, exact: null };
      errors.push(`"${at}": a line spacing multiple must be between 0.5 and 4 (1 = single, 2 = double), or a length such as 14pt`);
      return null;
    }
    const n = pt(v, at, { min: 4, max: 144 });
    return n == null ? null : { multiple: null, exact: n };
  };
  const line = lineOf(sp.line, 'spacing.line');
  if (line) {
    spec.spacing.line = line.multiple;
    spec.spacing.lineExactPt = line.exact;
  }
  const tline = lineOf(sp['table-line'], 'spacing.table-line');
  if (tline) spec.spacing.tableLine = tline.multiple ?? round2(tline.exact! / spec.sizes.table / 1.2);
  const lim = { min: 0, max: 144 };
  spec.spacing.beforePt = pt(sp.before, 'spacing.before', lim) ?? spec.spacing.beforePt;
  spec.spacing.afterPt = pt(sp.after, 'spacing.after', lim) ?? spec.spacing.afterPt;
  spec.spacing.indentPt = pt(sp.indent, 'spacing.indent', lim) ?? spec.spacing.indentPt;
  spec.spacing.tablePaddingPt = pt(sp['table-padding'], 'spacing.table-padding', { min: 0, max: 36 }) ?? spec.spacing.tablePaddingPt;

  spec.justify = bool(raw.justify, 'justify') ?? spec.justify;

  // --- headings -------------------------------------------------------------
  const hd = section('headings');
  spec.headings.numbered = bool(hd.numbered, 'headings.numbered') ?? spec.headings.numbered;
  const styles = list(hd.style, 'headings.style', (v, at) => {
    const s = text(v, at);
    if (s == null) return null;
    const t = s.trim().toLowerCase();
    if (/^(normal|plain|bold|italic|bold italic|italic bold)$/.test(t)) return t;
    errors.push(`"${at}": ${JSON.stringify(s)} must be normal, bold, italic or "bold italic"`);
    return null;
  });
  const spaceList = (k: string) => list(hd[k], `headings.${k}`, (v, at) => pt(v, at, lim));
  const before = spaceList('space-before');
  const after = spaceList('space-after');
  // A deck keeps its own heading defaults (bold, no space above a slide title) unless the spec gives some.
  if (!slidesKind || styles.length || before.length || after.length) spec.headings.levels = headingLevels(styles.length || !slidesKind ? styles : ['bold'], before.length || !slidesKind ? before : [0], after.length || !slidesKind ? after : [16]);

  // --- captions -------------------------------------------------------------
  const cap = section('captions');
  const where = (k: 'table' | 'figure') => {
    const s = text(cap[k], `captions.${k}`);
    if (s == null) return;
    if (s === 'above' || s === 'below') spec.captions[k] = s;
    else errors.push(`"captions.${k}" must be above or below`);
  };
  where('table');
  where('figure');
  const label = text(cap.label, 'captions.label');
  if (label != null) {
    if (label === 'plain' || label === 'bold' || label === 'italic') spec.captions.label = label;
    else errors.push('"captions.label" must be plain, bold or italic');
  }
  const sep = text(cap.separator, 'captions.separator');
  if (sep != null) spec.captions.separator = sep;

  // --- tables ---------------------------------------------------------------
  const tb = section('tables');
  const TABLE_BORDERS: readonly TableBorders[] = ['booktabs', 'grid', 'horizontal', 'borderless'];
  const tbBorders = text(tb.borders, 'tables.borders');
  if (tbBorders != null) {
    const v = tbBorders.toLowerCase() as TableBorders;
    if (TABLE_BORDERS.includes(v)) spec.tables.borders = v;
    else errors.push('"tables.borders" must be booktabs, grid, horizontal or borderless');
  }

  // --- colours --------------------------------------------------------------
  const col = section('colors');
  spec.colors.heading = color(col.heading, 'colors.heading') ?? spec.colors.heading;
  spec.colors.link = color(col.link, 'colors.link') ?? spec.colors.link;

  // --- header / footer ------------------------------------------------------
  const hf = (key: 'header' | 'footer'): TemplateHeaderFooter => {
    const base = spec[key];
    const v = raw[key];
    if (v == null) return base;
    if (v === false || v === 'none') return { left: '', center: '', right: '' };
    if (typeof v === 'string') return { left: '', center: v, right: '' };
    const o = section(key);
    const out = { left: '', center: '', right: '' };
    for (const k of ['left', 'center', 'right'] as const) {
      const s = text(o[k], `${key}.${k}`);
      if (s != null) {
        out[k] = s;
        for (const m of s.matchAll(/\{(\w+)\}/g))
          if (!(TEMPLATE_PLACEHOLDERS as readonly string[]).includes(m[1])) warnings.push(`"${key}.${k}": unknown placeholder {${m[1]}} (kept as text; use ${TEMPLATE_PLACEHOLDERS.map((p) => `{${p}}`).join(', ')})`);
      }
    }
    return out;
  };
  spec.header = hf('header');
  spec.footer = hf('footer');

  // --- cover ----------------------------------------------------------------
  const rawCover = raw.cover;
  if (rawCover === true || rawCover === 'yes' || rawCover === 'true' || (rawCover === null && 'cover' in raw)) spec.cover = defaultCover(spec);
  else if (rawCover != null && rawCover !== false && rawCover !== 'no' && rawCover !== 'false') {
    const cv = section('cover');
    const c = defaultCover(spec);
    const img = text(cv.image, 'cover.image');
    if (img != null) {
      if (isCoverImage(img)) c.image = img;
      else errors.push('"cover.image" must be full-bleed (the picture fills the page behind the text), page-width (it spans the page from edge to edge) or full-width (it spans the text width)');
    }
    if (cv.background != null && cv.background !== 'none') c.background = color(cv.background, 'cover.background');
    if (cv.color != null) c.color = color(cv.color, 'cover.color');
    const al = text(cv.align, 'cover.align');
    if (al != null) {
      if (al === 'left' || al === 'center' || al === 'right') c.align = al;
      else errors.push('"cover.align" must be left, center or right');
    }
    const pageH = (spec.page.heightMm / 25.4) * 72;
    c.topPt = pt(cv.top, 'cover.top', { bare: null, min: 0, max: pageH }) ?? c.topPt;
    c.sizes.note = pt(cv.note, 'cover.note', { min: 4, max: 144 }) ?? c.sizes.note;
    spec.cover = c;
  }

  // --- slides ---------------------------------------------------------------
  if (raw.slides != null && !slidesKind) warnings.push('"slides" applies only with kind: slides (ignored)');
  if (slidesKind && spec.slides) {
    const sl = section('slides');
    const out: TemplateSlides = spec.slides;
    const aspect = text(sl.aspect, 'slides.aspect');
    if (aspect != null) {
      if (aspect in SLIDE_SIZES) out.aspect = aspect as SlideAspect;
      else errors.push(`"slides.aspect" must be ${Object.keys(SLIDE_SIZES).join(', ')}`);
    }
    [out.widthPx, out.heightPx] = SLIDE_SIZES[out.aspect];
    spec.page.widthMm = round2(out.widthPx * PT_TO_MM);
    spec.page.heightMm = round2(out.heightPx * PT_TO_MM);
    out.slideNumber = bool(sl['slide-number'], 'slides.slide-number') ?? out.slideNumber;
    out.footer = text(sl.footer, 'slides.footer') ?? out.footer;
    const logo = text(sl.logo, 'slides.logo');
    if (logo != null) out.logo = logo.trim() || null;
    const tr = text(sl.transition, 'slides.transition');
    if (tr != null) {
      if ((SLIDE_TRANSITIONS as readonly string[]).includes(tr)) out.transition = tr as TemplateSlides['transition'];
      else errors.push(`"slides.transition" must be ${SLIDE_TRANSITIONS.join(', ')}`);
    }
    out.incremental = bool(sl.incremental, 'slides.incremental') ?? out.incremental;
    if (sl.background != null && sl.background !== 'none') out.background = color(sl.background, 'slides.background');
    if (sl.color != null) out.color = color(sl.color, 'slides.color');
    const sa = text(sl['section-align'], 'slides.section-align');
    if (sa != null) {
      if ((SECTION_ALIGNS as readonly string[]).includes(sa)) out.sectionAlign = sa as SectionAlign;
      else errors.push(`"slides.section-align" must be ${SECTION_ALIGNS.join(', ')}`);
    }
    const ts = sl['title-slide'];
    if (ts != null) {
      if (!isObj(ts)) errors.push('"slides.title-slide" must be a mapping');
      else {
        checkKeys(ts, 'slides.title-slide');
        if (ts.background != null && ts.background !== 'none') out.titleSlide.background = color(ts.background, 'slides.title-slide.background');
        if (ts.color != null) out.titleSlide.color = color(ts.color, 'slides.title-slide.color');
        const img = text(ts.image, 'slides.title-slide.image');
        if (img != null) out.titleSlide.image = img.trim() || null;
      }
    }
  }

  return { spec, errors, warnings };
}

/**
 * Attributes a document may set on its cover block to override the template's cover for that document:
 * `::: {.cover background="#7A1F1F" image="full-width" color="#FFFFFF" align="center" top="8cm"}`.
 * The sizes are `title-size`, `subtitle-size` and `note-size` (points), since a `title` attribute is a
 * tooltip in HTML. They are the same keys `cover:` has in the spec (`title-size` → `title`).
 */
export const COVER_ATTRS = ['image', 'background', 'color', 'align', 'top', 'title-size', 'subtitle-size', 'note-size'] as const;

export const COVER_IMAGES = ['full-bleed', 'page-width', 'full-width'] as const;
const isCoverImage = (v: string): v is (typeof COVER_IMAGES)[number] => (COVER_IMAGES as readonly string[]).includes(v);

/** The spec's `cover:` key for a cover block attribute. */
export const coverSpecKey = (attr: string): string => attr.replace(/-size$/, '');

/**
 * The cover a document draws: the template's `base`, overridden by its cover block's attributes. Bad values
 * are left out (the template's stands) and reported. `pageHeightPt` bounds `top`.
 */
export function coverWithAttrs(base: TemplateCover, attrs: Record<string, string>, pageHeightPt = 842): { cover: TemplateCover; errors: string[]; overridden: boolean } {
  const c: TemplateCover = { ...base, sizes: { ...base.sizes } };
  const errors: string[] = [];
  let overridden = false;
  const hexColor = (v: string) => {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(v.trim());
    return m ? `#${(m[1].length === 3 ? m[1].replace(/./g, (x) => x + x) : m[1]).toUpperCase()}` : null;
  };
  for (const [k, raw] of Object.entries(attrs)) {
    const v = raw.trim();
    if (!(COVER_ATTRS as readonly string[]).includes(k)) continue;
    overridden = true;
    if (k === 'image') {
      if (isCoverImage(v)) c.image = v;
      else errors.push(`cover image="${v}": use full-bleed, page-width or full-width`);
    } else if (k === 'background' || k === 'color') {
      if (v === 'none' || v === '') c[k] = null;
      else {
        const h = hexColor(v);
        if (h) c[k] = h;
        else errors.push(`cover ${k}="${v}": use a colour such as #1F3A5F`);
      }
    } else if (k === 'align') {
      if (v === 'left' || v === 'center' || v === 'right') c.align = v;
      else errors.push(`cover align="${v}": use left, center or right`);
    } else if (k === 'top') {
      const n = lengthPt(v, null);
      if (n != null && n >= 0 && n <= pageHeightPt) c.topPt = round2(n);
      else errors.push(`cover top="${v}": use a length with a unit, such as 8cm`);
    } else {
      const n = lengthPt(v, 'pt');
      const key = coverSpecKey(k) as 'title' | 'subtitle' | 'note';
      if (n != null && n >= 4 && n <= 144) c.sizes[key] = round2(n);
      else errors.push(`cover ${k}="${v}": use a size in points, such as 34`);
    }
  }
  return { cover: c, errors, overridden };
}

/** The format names a template contributes, as Quarto names extension formats. */
export function templateFormats(name: string): { docx: string; typst: string; html: string; revealjs: string } {
  return { docx: `${name}-docx`, typst: `${name}-typst`, html: `${name}-html`, revealjs: `${name}-revealjs` };
}

/** Slide formats: a document whose first format is one of these is a deck (Reveal.js, PowerPoint, Beamer). */
export const SLIDE_FORMATS = ['revealjs', 'pptx', 'beamer'] as const;

/** Is a format name (plain or a template's, `talk-revealjs`) a slide format? */
export function isSlideFormat(key: string): boolean {
  const base = splitExtensionFormat(key)?.base ?? key;
  return (SLIDE_FORMATS as readonly string[]).includes(base.toLowerCase());
}

/** `jqas-docx` -> { template: 'jqas', base: 'docx' }; null for a plain format name. */
export function splitExtensionFormat(key: string): { template: string; base: string } | null {
  const m = /^(.+)-(docx|typst|html|pdf|revealjs|pptx|odt|epub)$/.exec(key);
  return m ? { template: m[1], base: m[2] } : null;
}

// ---------------------------------------------------------------------------
// Settings in a document's front matter that its styles hold too

/** Front-matter options that are page and font settings a template holds, and how they map into a spec. */
const PAPER: Record<string, string> = { a4: 'a4', a5: 'a5', a3: 'a3', letter: 'letter', 'us-letter': 'letter', legal: 'legal', 'us-legal': 'legal' };

/**
 * The document's own page and font settings (top level, or under its template's formats) as a spec patch,
 * and the keys they came from (taken out of the starter).
 */
export function settingsFromMeta(meta: Obj, template: string | null): { patch: Obj; keys: string[] } {
  const scopes: Obj[] = [meta];
  const f = meta.format;
  if (isObj(f)) for (const [k, v] of Object.entries(f)) if (isObj(v) && (!template || splitExtensionFormat(k)?.template === template)) scopes.push(v);
  const pick = (k: string): unknown => {
    for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i][k] != null) return scopes[i][k];
    return undefined;
  };
  const patch: Obj = {};
  const keys: string[] = [];
  const set = (p: string[], v: unknown, key: string) => {
    let o = patch;
    for (const s of p.slice(0, -1)) o = (o[s] ??= {}) as Obj;
    o[p[p.length - 1]] = v;
    keys.push(key);
  };
  const paper = pick('papersize');
  if (typeof paper === 'string' && PAPER[paper.toLowerCase()]) set(['page', 'paper'], PAPER[paper.toLowerCase()], 'papersize');
  const margin = pick('margin');
  if (typeof margin === 'string' && lengthPt(margin, null) != null) set(['page', 'margins'], margin, 'margin');
  else if (isObj(margin)) {
    const m: Obj = {};
    for (const k of ['top', 'right', 'bottom', 'left', 'x', 'y']) if (typeof margin[k] === 'string' && lengthPt(margin[k], null) != null) m[k] = margin[k];
    if (Object.keys(m).length) set(['page', 'margins'], m, 'margin');
  }
  const body = pick('mainfont');
  if (typeof body === 'string' && body.trim()) set(['fonts', 'body'], body.trim(), 'mainfont');
  const mono = pick('monofont');
  if (typeof mono === 'string' && mono.trim()) set(['fonts', 'mono'], mono.trim(), 'monofont');
  const size = pick('fontsize');
  const pt = typeof size === 'number' ? size : typeof size === 'string' ? lengthPt(size, 'pt') : null;
  if (pt != null && pt >= 4 && pt <= 96) set(['sizes', 'body'], Math.round(pt * 100) / 100, 'fontsize');
  const stretch = pick('linestretch');
  const n = typeof stretch === 'number' ? stretch : typeof stretch === 'string' ? Number(stretch) : NaN;
  if (Number.isFinite(n) && n >= 0.5 && n <= 4) set(['spacing', 'line'], n, 'linestretch');
  const numbered = pick('number-sections');
  if (typeof numbered === 'boolean') set(['headings', 'numbered'], numbered, 'number-sections');
  return { patch, keys };
}

/** `patch` over `into`, mapping by mapping. */
export function deepMerge(into: Obj, patch: Obj): Obj {
  const out: Obj = { ...into };
  for (const [k, v] of Object.entries(patch)) out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k] as Obj, v) : v;
  return out;
}
