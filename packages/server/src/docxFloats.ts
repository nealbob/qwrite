/**
 * Word exports: take figures and tables out of Quarto's wrapper tables.
 *
 * Quarto 1.8 writes every cross-referenced float (`#fig-...`, `#tbl-...`) to Word as a borderless,
 * one-cell, full-width table holding the bookmark, the image or the real table, and the caption. In Word
 * that nests every data table inside another table, and the cell's side padding pushes full-width
 * images past the right margin (they get clipped). This puts the cell's content back in the body.
 *
 * Only single-row, single-cell, single-column tables whose cell starts with a `fig-` or `tbl-` bookmark
 * are unwrapped: multi-panel layouts (several cells) and callouts are left alone. Paragraphs holding an
 * image get "keep with next" so a figure stays on the page of its caption, as the wrapper did.
 */
import { readZip, writeZip } from './tableNote.js';
import { alignParagraphsXml } from './rightAlign.js';

const WRAPPER =
  /^<w:tbl>\s*<w:tblPr>[\s\S]*?<\/w:tblPr>\s*<w:tblGrid>\s*<w:gridCol\b[^>]*\/>\s*<\/w:tblGrid>\s*<w:tr>\s*<w:tc>\s*(?:<w:tcPr\s*\/>|<w:tcPr>[\s\S]*?<\/w:tcPr>)\s*(<w:bookmarkStart\b[^>]*\bw:name="(?:fig|tbl)-[\s\S]*)<\/w:tc>\s*<\/w:tr>\s*<\/w:tbl>$/;

/** [start, end) of each top-level `<w:tbl>` element. */
function topLevelTables(xml: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let depth = 0;
  let start = -1;
  for (const m of xml.matchAll(/<w:tbl>|<\/w:tbl>/g)) {
    if (m[0] === '<w:tbl>') {
      if (depth === 0) start = m.index;
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0) out.push([start, m.index + m[0].length]);
    }
  }
  return out;
}

/** The content of a wrapper's only cell, with inner tables balanced and no other cells; else null. */
function wrapperContent(tbl: string): string | null {
  const m = WRAPPER.exec(tbl);
  if (!m) return null;
  const content = m[1];
  let rest = content;
  for (const [s, e] of topLevelTables(content).reverse()) rest = rest.slice(0, s) + rest.slice(e);
  if (/<w:tbl>|<\/w:tbl>|<w:tc\b|<\/w:tc>|<w:tr\b|<\/w:tr>/.test(rest)) return null;
  return content;
}

/** Give paragraphs that hold an image "keep with next" (outside nested tables they are all top level here). */
function keepImagesWithCaption(content: string): string {
  return content.replace(/<w:p>([\s\S]*?)<\/w:p>|<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g, (p) => {
    if (!p.includes('<w:drawing>') || p.includes('<w:keepNext')) return p;
    if (/<w:pPr>/.test(p)) return p.replace(/<w:pPr>(\s*<w:pStyle\b[^>]*\/>)?/, (s) => `${s}<w:keepNext />`);
    return p.replace(/^<w:p(\b[^>]*)?>/, (s) => `${s}<w:pPr><w:keepNext /></w:pPr>`);
  });
}

/**
 * Quarto appends `<w:jc w:val="center" />` to every paragraph inside a table float, after Pandoc's own
 * column alignment. Columns with no alignment then come out centred in Word (left in every other output
 * and in qwrite), and aligned columns get two conflicting `jc`s. Drop that trailing centre from each cell
 * paragraph so Pandoc's alignment (none = left) stands. A column centred on purpose keeps Pandoc's own.
 */
function dropQuartoCellCentring(content: string): string {
  return content.replace(/<w:tc>[\s\S]*?<\/w:tc>/g, (tc) =>
    tc.replace(/<w:pPr>([\s\S]*?)<\/w:pPr>/g, (ppr, inner: string) => {
      const m = /<w:jc w:val="center"\s*\/>(?![\s\S]*<w:jc\b)/.exec(inner);
      return m ? `<w:pPr>${inner.slice(0, m.index)}${inner.slice(m.index + m[0].length)}</w:pPr>` : ppr;
    }),
  );
}

/** document.xml with float wrapper tables removed; null when there were none. */
export function unwrapFloatTablesXml(xml: string): string | null {
  let out = xml;
  let changed = false;
  for (const [s, e] of topLevelTables(xml).reverse()) {
    const content = wrapperContent(xml.slice(s, e));
    if (content === null) continue;
    const isFigure = /\bw:name="fig-/.test(content.slice(0, 300));
    out = out.slice(0, s) + (isFigure ? keepImagesWithCaption(content) : dropQuartoCellCentring(content)) + out.slice(e);
    changed = true;
  }
  return changed ? out : null;
}

const BREAK_PARA = /<w:p>\s*<w:r>\s*<w:br w:type="page"\s*\/>\s*<\/w:r>\s*<\/w:p>\s*(?=<w:p\b(?!Pr))/g;

/**
 * Quarto writes `{{< pagebreak >}}` as a paragraph of its own holding only a page break. That empty
 * paragraph takes a line, so on a full page it moves to the next one and the break then leaves a blank
 * page. Drop it and give the following paragraph "page break before" instead, which never does. A break
 * followed by a table or another break, or at the end, is left as Quarto wrote it. Null when unchanged.
 */
export function pageBreaksBeforeXml(xml: string): string | null {
  let changed = false;
  let out = '';
  let last = 0;
  for (const m of xml.matchAll(BREAK_PARA)) {
    const at = m.index + m[0].length;
    const open = /^<w:p\b[^>]*>/.exec(xml.slice(at))!;
    const after = at + open[0].length;
    const rest = xml.slice(after);
    // the next paragraph is itself a lone break: keep this one (two breaks in a row mean a blank page)
    if (/^\s*<w:r>\s*<w:br w:type="page"/.test(rest)) continue;
    let insert: string;
    let pos: number;
    const ppr = /^\s*<w:pPr>((?:\s*<w:(?:pStyle|keepNext|keepLines)\b[^>]*\/>)*)/.exec(rest);
    if (ppr) {
      pos = after + ppr[0].length;
      insert = /<w:pageBreakBefore\b/.test(rest.slice(0, rest.indexOf('</w:pPr>'))) ? '' : '<w:pageBreakBefore />';
    } else {
      pos = after;
      insert = '<w:pPr><w:pageBreakBefore /></w:pPr>';
    }
    out += xml.slice(last, m.index) + xml.slice(at, pos) + insert;
    last = pos;
    changed = true;
  }
  return changed ? out + xml.slice(last) : null;
}

/** Rewrite word/document.xml in a .docx (float wrappers, page breaks, paragraph alignment); null when nothing changed. */
export function unwrapDocxFloatTables(docx: Buffer): Buffer | null {
  const entries = readZip(docx);
  const doc = entries.find((e) => e.name === 'word/document.xml');
  if (!doc) return null;
  const xml = doc.data().toString('utf8');
  const unwrapped = unwrapFloatTablesXml(xml);
  const broken = pageBreaksBeforeXml(unwrapped ?? xml);
  const aligned = alignParagraphsXml(broken ?? unwrapped ?? xml);
  const next = aligned ?? broken ?? unwrapped;
  if (next === null) return null;
  doc.replace(Buffer.from(next, 'utf8'));
  return writeZip(entries);
}
