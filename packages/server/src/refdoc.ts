/**
 * Read the page setup and paragraph styles of a Word reference document (`reference-doc:`), so the
 * Word preview can show the margins, paper and type that Pandoc will copy into the export.
 *
 * Pandoc takes the reference document's styles, its final section properties (paper size, margins)
 * and its headers/footers; the body text is ignored. This reads the same parts: `word/styles.xml`
 * (resolved through `basedOn` and the document defaults), `word/theme/theme1.xml` for theme fonts
 * and the last `<w:sectPr>` of `word/document.xml`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { RefDocParagraphStyle, ReferenceDocResponse, ReferenceDocStyle } from '@qwrite/core';
import { readZip } from './tableNote.js';

type Meta = Record<string, unknown>;
const isObj = (v: unknown): v is Meta => !!v && typeof v === 'object' && !Array.isArray(v);

/** `reference-doc:` under `format.docx` (any `format:` shape), else at the top level. */
export function referenceDocPath(meta: Meta | null | undefined): string | null {
  const m = isObj(meta) ? meta : {};
  const f = m.format;
  let fmt: unknown;
  if (isObj(f)) fmt = f.docx;
  else if (Array.isArray(f)) fmt = f.find((e) => isObj(e) && 'docx' in e)?.docx;
  const v = (isObj(fmt) ? fmt['reference-doc'] : undefined) ?? m['reference-doc'];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

const TWIP_MM = 25.4 / 1440;
const mm = (twips: number) => Math.round(twips * TWIP_MM * 100) / 100;

/**
 * Used for what the reference document leaves unset. Pandoc's own reference.docx sets no page size or
 * margins (Word then applies its own defaults); US letter with 1 inch margins matches the preview's
 * existing Word default.
 */
const DEFAULT_PAGE = { w: 12240, h: 15840, top: 1440, right: 1440, bottom: 1440, left: 1440 };

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\bw:${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : null;
}

function num(v: string | null): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** First `<w:NAME .../>` or `<w:NAME ...>` start tag (not a longer name such as w:bCs for w:b). */
function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<w:${name}(?=[\\s/>])[^>]*>`).exec(xml);
  return m ? m[0] : null;
}

function inner(xml: string, name: string): string {
  const self = new RegExp(`<w:${name}\\s*/>`).exec(xml);
  const m = new RegExp(`<w:${name}(?:\\s[^>]*)?>([\\s\\S]*?)</w:${name}>`).exec(xml);
  if (!m || (self && self.index < m.index)) return '';
  return m[1];
}

interface Props {
  font?: string | null;
  fontTheme?: string | null;
  sz?: number;
  b?: boolean;
  i?: boolean;
  color?: string | null;
  before?: number;
  after?: number;
  line?: number;
  lineRule?: string;
  jc?: string;
  firstLine?: number;
}

function onOff(t: string | null): boolean | undefined {
  if (!t) return undefined;
  const v = attr(t, 'val');
  return !(v === 'false' || v === '0' || v === 'off' || v === 'none');
}

/** Properties set by one pPr + rPr pair (unset ones stay undefined so they inherit). */
function propsOf(pPrIn: string, rPr: string): Props {
  const p: Props = {};
  // The paragraph mark's own run properties (inside pPr) are not the paragraph's text formatting.
  const pPr = pPrIn.replace(/<w:rPr\b[\s\S]*?<\/w:rPr>/g, '');
  const fonts = tag(rPr, 'rFonts');
  if (fonts) {
    const direct = attr(fonts, 'ascii') ?? attr(fonts, 'hAnsi');
    const theme = attr(fonts, 'asciiTheme') ?? attr(fonts, 'hAnsiTheme');
    if (direct) Object.assign(p, { font: direct, fontTheme: null });
    else if (theme) Object.assign(p, { font: null, fontTheme: theme });
  }
  const sz = num(attr(tag(rPr, 'sz') ?? '', 'val'));
  if (sz != null) p.sz = sz;
  const b = onOff(tag(rPr, 'b'));
  if (b !== undefined) p.b = b;
  const i = onOff(tag(rPr, 'i'));
  if (i !== undefined) p.i = i;
  const color = attr(tag(rPr, 'color') ?? '', 'val');
  if (color) p.color = /^[0-9a-f]{6}$/i.test(color) ? `#${color.toUpperCase()}` : null;
  const sp = tag(pPr, 'spacing');
  if (sp) {
    const before = num(attr(sp, 'before'));
    const after = num(attr(sp, 'after'));
    const line = num(attr(sp, 'line'));
    if (before != null) p.before = before;
    if (after != null) p.after = after;
    if (line != null) {
      p.line = line;
      p.lineRule = attr(sp, 'lineRule') ?? 'auto';
    }
  }
  const jc = attr(tag(pPr, 'jc') ?? '', 'val');
  if (jc) p.jc = jc;
  const ind = tag(pPr, 'ind');
  if (ind) {
    const first = num(attr(ind, 'firstLine'));
    const hanging = num(attr(ind, 'hanging'));
    if (first != null) p.firstLine = first;
    else if (hanging != null) p.firstLine = -hanging;
  }
  return p;
}

function merge(a: Props, b: Props): Props {
  const out: Props = { ...a };
  for (const [k, v] of Object.entries(b)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

interface RawStyle {
  basedOn: string | null;
  props: Props;
}

function parseStyles(xml: string): { styles: Map<string, RawStyle>; defaults: Props; normalId: string | null } {
  const styles = new Map<string, RawStyle>();
  let normalId: string | null = null;
  for (const m of xml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const head = m[1];
    if (attr(head, 'type') !== 'paragraph') continue;
    const id = attr(head, 'styleId');
    if (!id) continue;
    if (attr(head, 'default') === '1') normalId = id;
    const body = m[2];
    const pPr = inner(body, 'pPr');
    const rPr = inner(body.replace(/<w:pPr\b[\s\S]*?<\/w:pPr>/, ''), 'rPr');
    styles.set(id, { basedOn: attr(tag(body, 'basedOn') ?? '', 'val'), props: propsOf(pPr, rPr) });
  }
  const dd = inner(xml, 'docDefaults');
  const defaults = propsOf(inner(inner(dd, 'pPrDefault'), 'pPr'), inner(inner(dd, 'rPrDefault'), 'rPr'));
  return { styles, defaults, normalId };
}

function themeFonts(xml: string | null): { major: string | null; minor: string | null } {
  if (!xml) return { major: null, minor: null };
  const font = (kind: string) => {
    const block = new RegExp(`<a:${kind}Font>([\\s\\S]*?)</a:${kind}Font>`).exec(xml)?.[1] ?? '';
    return /<a:latin\b[^>]*\btypeface="([^"]*)"/.exec(block)?.[1] || null;
  };
  return { major: font('major'), minor: font('minor') };
}

function resolve(
  id: string,
  parsed: ReturnType<typeof parseStyles>,
  theme: { major: string | null; minor: string | null },
): RefDocParagraphStyle {
  const chain: Props[] = [];
  const seen = new Set<string>();
  let cur: string | null = parsed.styles.has(id) ? id : parsed.normalId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const s = parsed.styles.get(cur);
    if (!s) break;
    chain.unshift(s.props);
    cur = s.basedOn;
  }
  const p = chain.reduce(merge, parsed.defaults);
  let font = p.font ?? null;
  if (!font && p.fontTheme) font = /^major/.test(p.fontTheme) ? theme.major : theme.minor;
  const sizePt = (p.sz ?? 20) / 2;
  const rule = p.lineRule ?? 'auto';
  const auto = rule === 'auto';
  const jc = p.jc ?? 'left';
  return {
    font,
    sizePt,
    bold: !!p.b,
    italic: !!p.i,
    color: p.color ?? null,
    spaceBeforePt: (p.before ?? 0) / 20,
    spaceAfterPt: (p.after ?? 0) / 20,
    lineMultiple: auto ? (p.line ?? 240) / 240 : null,
    lineExactPt: auto ? null : (p.line ?? 240) / 20,
    align: jc === 'both' || jc === 'distribute' ? 'justify' : jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : 'left',
    firstLineIndentPt: (p.firstLine ?? 0) / 20,
  };
}

/** The page and styles of a reference document (a .docx or .dotx as bytes). */
export function readReferenceDoc(buf: Buffer): ReferenceDocStyle {
  const entries = readZip(buf);
  const get = (name: string) => entries.find((e) => e.name === name)?.data().toString('utf8') ?? null;
  const stylesXml = get('word/styles.xml');
  if (!stylesXml) throw new Error('no word/styles.xml (is this a Word document?)');
  const parsed = parseStyles(stylesXml);
  const theme = themeFonts(get('word/theme/theme1.xml'));

  const docXml = get('word/document.xml') ?? '';
  const sects = [...docXml.matchAll(/<w:sectPr\b[^>]*\/>|<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>/g)];
  const sect = sects.length ? sects[sects.length - 1][0] : '';
  const pgSz = tag(sect, 'pgSz') ?? '';
  const pgMar = tag(sect, 'pgMar') ?? '';
  const w = num(attr(pgSz, 'w')) ?? DEFAULT_PAGE.w;
  const h = num(attr(pgSz, 'h')) ?? DEFAULT_PAGE.h;
  const mar = (k: 'top' | 'right' | 'bottom' | 'left') => Math.abs(num(attr(pgMar, k)) ?? DEFAULT_PAGE[k]);
  const gutter = num(attr(pgMar, 'gutter')) ?? 0;

  const pick = (...ids: string[]) => ids.find((i) => parsed.styles.has(i)) ?? ids[ids.length - 1];
  // Pandoc gives every table the "Table" table style; its own run size applies to cell text whose
  // paragraph styles set no size.
  const tableStyle = /<w:style\b[^>]*w:type="table"[^>]*w:styleId="Table"[^>]*>([\s\S]*?)<\/w:style>|<w:style\b[^>]*w:styleId="Table"[^>]*w:type="table"[^>]*>([\s\S]*?)<\/w:style>/.exec(stylesXml);
  const tableBody = (tableStyle?.[1] ?? tableStyle?.[2] ?? '').replace(/<w:tblStylePr\b[\s\S]*?<\/w:tblStylePr>/g, '');
  const tableSz = num(attr(tag(inner(tableBody, 'rPr'), 'sz') ?? '', 'val'));
  const cellMar = inner(inner(tableBody, 'tblPr'), 'tblCellMar');
  const pad = (side: string) => {
    const t = num(attr(tag(cellMar, side) ?? '', 'w'));
    return t == null ? null : t / 20;
  };
  const cell = resolve(pick('Compact', 'BodyText', 'Normal'), parsed, theme);
  return {
    paper: { widthMm: mm(w), heightMm: mm(h), landscape: attr(pgSz, 'orient') === 'landscape' || w > h },
    margins: { top: mm(mar('top')), right: mm(mar('right')), bottom: mm(mar('bottom')), left: mm(mar('left') + gutter) },
    body: resolve(pick('BodyText', 'Normal'), parsed, theme),
    headings: [1, 2, 3, 4, 5, 6].map((n) => resolve(`Heading${n}`, parsed, theme)),
    title: resolve(pick('Title', 'Heading1'), parsed, theme),
    caption: resolve(pick('Caption', 'TableCaption', 'ImageCaption'), parsed, theme),
    tableSizePt: tableSz != null ? tableSz / 2 : null,
    tableLineMultiple: cell.lineMultiple,
    tableLineExactPt: cell.lineExactPt,
    tablePadTopPt: pad('top'),
    tablePadBottomPt: pad('bottom'),
  };
}

const cache = new Map<string, { key: string; style: ReferenceDocStyle }>();

/** The document's reference document, read (and cached by size and modification time). */
export async function referenceDocFor(meta: Meta, docDir: string): Promise<ReferenceDocResponse> {
  const rel = referenceDocPath(meta);
  if (!rel) return { path: null, style: null };
  const file = path.resolve(docDir, rel);
  try {
    const st = await fs.stat(file);
    const key = `${st.size}:${st.mtimeMs}`;
    const hit = cache.get(file);
    if (hit && hit.key === key) return { path: rel, style: hit.style };
    const style = readReferenceDoc(await fs.readFile(file));
    cache.set(file, { key, style });
    return { path: rel, style };
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    return { path: rel, style: null, error: err.code === 'ENOENT' ? `reference-doc not found: ${rel}` : `could not read reference-doc ${rel}: ${err.message}` };
  }
}
