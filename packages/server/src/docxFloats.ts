/**
 * Word exports: take figures and tables out of Quarto's wrapper tables.
 *
 * Quarto 1.8 writes every cross-referenced float (`#fig-...`, `#tbl-...`) to Word as a borderless,
 * one-cell, full-width table holding the bookmark, the image or the real table, and the caption. In Word
 * that nests every data table inside another table, and the cell's side padding pushes full-width
 * images past the right margin (they get clipped). This puts the cell's content back in the body.
 *
 * Only single-row, single-cell, single-column tables whose cell starts with a `fig-` or `tbl-` bookmark
 * are unwrapped: multi-panel layouts (several cells) and callouts are left in place (layouts get explicit
 * no-border `tblBorders`, see `protectLayoutTablesXml`, so the `Table` style's bottom rule skips them). Paragraphs holding an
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

/**
 * OOXML requires a `<w:p>` after a nested table inside a `<w:tc>`, so Quarto's float wrapper ends with a
 * dummy empty `<w:p />`. Once unwrapped into the body, that paragraph turns into a blank line between the
 * table and its note (or the next paragraph). Drop it unless the unwrapped table sits right before `<w:sectPr>`
 * or `</w:body>` (where OOXML still needs a paragraph).
 */
function dropTrailingBlankPara(content: string, after: string): string {
  if (/^\s*(?:<w:sectPr\b|<\/w:body>)/.test(after)) return content;
  // Preserve any <w:bookmarkEnd .../> that Quarto placed inside the trailing empty paragraph.
  return content.replace(
    /\s*(?:<w:p\s*\/>|<w:p(?:\s[^>]*)?>\s*(?:<w:pPr>[\s\S]*?<\/w:pPr>\s*)?((?:<w:bookmarkEnd\b[^>]*\/>\s*)*)<\/w:p>)\s*$/,
    (_m, bm: string | undefined) => (bm ? bm.trim() : ''),
  );
}

/**
 * Style the leading label ("Table 1", "Figure 1") of caption paragraphs in Word (`bold` or `italic`),
 * matching the visual preview and Typst PDF output. Also cleans up Quarto 1.8's duplicate `<w:pPr>` on
 * unwrapped float captions. Null when nothing changed.
 */
export function styleDocxCaptionsXml(xml: string, labelStyle: 'bold' | 'italic' | 'plain' = 'bold'): string | null {
  let changed = false;
  const out = xml.replace(/<w:p(?=[\s>])[^>]*>[\s\S]*?<\/w:p>/g, (p) => {
    const isCaption = /<w:pStyle\s+w:val="(?:TableCaption|ImageCaption|Caption)"/.test(p);
    if (!isCaption) return p;
    let next = p;
    // Quarto 1.8 emits `<w:pPr><w:jc w:val="center" /></w:pPr><w:pPr>...</w:pPr>` on float captions;
    // drop the duplicate first `<w:pPr>` so Word reads the real caption properties cleanly.
    const dup = next.replace(/<w:pPr>\s*<w:jc\b[^>]*\/>\s*<\/w:pPr>\s*(?=<w:pPr>)/, '');
    if (dup !== next) {
      next = dup;
      changed = true;
    }
    if (labelStyle === 'plain') return next;
    const tag = labelStyle === 'bold' ? '<w:b /><w:bCs />' : '<w:i /><w:iCs />';
    const hasTag = labelStyle === 'bold' ? /<w:b(?:\s|\/|>)/ : /<w:i(?:\s|\/|>)/;
    // Match the first run whose text starts with "Table 1" / "Figure 1" / "Listing 1".
    const runRe = /<w:r>(?:\s*<w:rPr>([\s\S]*?)<\/w:rPr>)?\s*<w:t([^>]*)>([\s\S]*?)<\/w:t>\s*<\/w:r>/;
    const rm = runRe.exec(next);
    if (!rm) return next;
    const [full, rpr = '', tAttrs, text] = rm;
    if (hasTag.test(rpr)) return next;
    const lm = /^((?:Table|Figure|Listing)[\s\u00A0]+[A-Za-z0-9.]+)([\s\S]*)$/.exec(text);
    if (!lm) return next;
    const [, prefix, rest] = lm;
    const styledRun = `<w:r><w:rPr>${rpr}${tag}</w:rPr><w:t xml:space="preserve">${prefix}</w:t></w:r>`;
    const restRun = rest ? `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t${tAttrs || ' xml:space="preserve"'}>${rest}</w:t></w:r>` : '';
    changed = true;
    return next.slice(0, rm.index) + styledRun + restRun + next.slice(rm.index + full.length);
  });
  return changed ? out : null;
}

const GRID_BORDERS =
  '<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="999999" /><w:left w:val="single" w:sz="4" w:space="0" w:color="999999" /><w:bottom w:val="single" w:sz="4" w:space="0" w:color="999999" /><w:right w:val="single" w:sz="4" w:space="0" w:color="999999" /><w:insideH w:val="single" w:sz="4" w:space="0" w:color="999999" /><w:insideV w:val="single" w:sz="4" w:space="0" w:color="999999" /></w:tblBorders>';

const HORIZ_BORDERS =
  '<w:tblBorders><w:top w:val="single" w:sz="8" w:space="0" w:color="000000" /><w:left w:val="nil" /><w:bottom w:val="single" w:sz="8" w:space="0" w:color="000000" /><w:right w:val="nil" /><w:insideH w:val="single" w:sz="4" w:space="0" w:color="BBBBBB" /><w:insideV w:val="nil" /></w:tblBorders>';

const TBL_MARK = /<w:bookmarkStart w:id="(\d+)" w:name="_qwtbl_([a-z_]+)"\s*\/>\s*<w:bookmarkEnd w:id="\1"\s*\/>/;

/**
 * Apply per-table border, stripe and page-alignment markers (`_qwtbl_*` bookmarks placed by
 * TABLE_HEADER_FILTER) to each matching `<w:tbl>` and remove the hidden bookmark. Null when unchanged.
 */
export function applyTableStyleMarkersXml(xml: string): string | null {
  if (!xml.includes('_qwtbl_')) return null;
  const spans = allTables(xml);
  // Process innermost-last in reverse position order; only touch tables whose own first cell holds the marker.
  let out = xml;
  let changed = false;
  for (const [s, e] of [...spans].reverse()) {
    const tbl = out.slice(s, e);
    const m = TBL_MARK.exec(tbl);
    if (!m) continue;
    // Skip outer wrapper tables if the marker belongs to a nested table inside it.
    if (tbl.slice(5, m.index).includes('<w:tbl>')) continue;
    const flags = new Set(m[2].split('_'));
    let next = tbl.slice(0, m.index) + tbl.slice(m.index + m[0].length);
    const pr = /^<w:tbl>\s*<w:tblPr>([\s\S]*?)<\/w:tblPr>/.exec(next);
    if (pr) {
      let inner = pr[1];
      const align = flags.has('left') ? 'left' : flags.has('right') ? 'right' : flags.has('center') ? 'center' : null;
      if (align) {
        inner = inner.replace(/<w:jc\b[^>]*\/>/g, '');
        const before = /<w:(?:tblCellSpacing|tblInd|tblBorders|shd|tblLayout|tblCellMar|tblLook)\b/.exec(inner);
        const jc = `<w:jc w:val="${align}" />`;
        inner = before ? inner.slice(0, before.index) + jc + inner.slice(before.index) : inner + jc;
      }
      const borders = flags.has('borderless') ? NIL_BORDERS : flags.has('bordered') ? GRID_BORDERS : flags.has('horizontal') ? HORIZ_BORDERS : null;
      if (borders) {
        inner = inner.replace(/<w:tblBorders>[\s\S]*?<\/w:tblBorders>/g, '');
        const before = /<w:(?:shd|tblLayout|tblCellMar|tblLook)\b/.exec(inner);
        inner = before ? inner.slice(0, before.index) + borders + inner.slice(before.index) : inner + borders;
        if (flags.has('borderless')) {
          // Turn off firstRow conditional formatting so the Table style's header rules do not appear.
          inner = inner.replace(/w:firstRow="1"/g, 'w:firstRow="0"');
        }
      }
      next = next.slice(0, pr.index) + `<w:tbl><w:tblPr>${inner}</w:tblPr>` + next.slice(pr.index + pr[0].length);
    }
    if (flags.has('striped')) {
      let rowIdx = 0;
      next = next.replace(/<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g, (tr) => {
        const idx = rowIdx++;
        if (idx === 0 || idx % 2 === 0) return tr;
        return tr.replace(/<w:tcPr\s*\/>|<w:tcPr>([\s\S]*?)<\/w:tcPr>/g, (tcpr, body?: string) => {
          if (body && /<w:shd\b/.test(body)) return tcpr;
          const shd = '<w:shd w:val="clear" w:color="auto" w:fill="F5F5F5" />';
          return body !== undefined ? `<w:tcPr>${body}${shd}</w:tcPr>` : `<w:tcPr>${shd}</w:tcPr>`;
        });
      });
    }
    out = out.slice(0, s) + next + out.slice(e);
    changed = true;
  }
  return changed ? out : null;
}

/**
 * Centre data tables (`w:tblStyle w:val="Table"`) horizontally on the page when they carry no explicit
 * `<w:jc>` of their own, matching the visual preview and Typst PDF output. Layout tables (no borders /
 * firstRow="0" holding drawings/nested tables) are skipped. Null when nothing changed.
 */
export function centerDataTablesXml(xml: string): string | null {
  const edits: Array<[number, string]> = [];
  for (const [s, e] of allTables(xml)) {
    const tbl = xml.slice(s, e);
    const pr = /^<w:tbl>\s*<w:tblPr>([\s\S]*?)<\/w:tblPr>/.exec(tbl);
    if (!pr || !/<w:tblStyle\s+w:val="Table"/.test(pr[1]) || /<w:jc\b/.test(pr[1])) continue;
    // Skip layout wrapper tables that protectLayoutTablesXml marked borderless.
    if (pr[1].includes(NIL_BORDERS)) continue;
    // OOXML schema order inside tblPr: tblStyle, tblpPr, tblOverlap, bidiVisual, tblStyleRowBandSize,
    // tblStyleColBandSize, tblW, jc, tblCellSpacing, tblInd, tblBorders, shd, tblLayout, tblCellMar, tblLook.
    const before = /<w:(?:tblCellSpacing|tblInd|tblBorders|shd|tblLayout|tblCellMar|tblLook)\b/.exec(pr[1]);
    const prStart = s + (pr[0].length - '</w:tblPr>'.length - pr[1].length);
    edits.push([prStart + (before ? before.index : pr[1].length), '<w:jc w:val="center" />']);
  }
  if (!edits.length) return null;
  let out = xml;
  for (const [pos, ins] of edits.sort((a, b) => b[0] - a[0])) out = out.slice(0, pos) + ins + out.slice(pos);
  return out;
}

/** document.xml with float wrapper tables removed; null when there were none. */
export function unwrapFloatTablesXml(xml: string): string | null {
  let out = xml;
  let changed = false;
  for (const [s, e] of topLevelTables(xml).reverse()) {
    const content = wrapperContent(xml.slice(s, e));
    if (content === null) continue;
    const isFigure = /\bw:name="fig-/.test(content.slice(0, 300));
    const inner = isFigure ? keepImagesWithCaption(content) : dropTrailingBlankPara(dropQuartoCellCentring(content), out.slice(e));
    out = out.slice(0, s) + inner + out.slice(e);
    changed = true;
  }
  const guarded = protectLayoutTablesXml(out);
  if (guarded !== null) {
    out = guarded;
    changed = true;
  }
  return changed ? out : null;
}

/** [start, end) of every `<w:tbl>` element, nested ones included, outermost first. */
function allTables(xml: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const stack: number[] = [];
  for (const m of xml.matchAll(/<w:tbl>|<\/w:tbl>/g)) {
    if (m[0] === '<w:tbl>') stack.push(m.index);
    else if (stack.length) out.push([stack.pop()!, m.index + m[0].length]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

const NIL_BORDERS =
  '<w:tblBorders><w:top w:val="nil" /><w:left w:val="nil" /><w:bottom w:val="nil" /><w:right w:val="nil" /><w:insideH w:val="nil" /><w:insideV w:val="nil" /></w:tblBorders>';

/**
 * The `Table` style draws a rule under the last row (booktabs). Quarto's layout wrappers that stay in the
 * document (multi-panel figures and tables) share that style but have no header row and hold images,
 * float bookmarks or nested tables: give them explicit no-border `tblBorders` so they gain no line.
 * Callouts already carry their own `tblBorders`. Null when nothing changed.
 */
export function protectLayoutTablesXml(xml: string): string | null {
  const edits: number[] = [];
  for (const [s, e] of allTables(xml)) {
    const tbl = xml.slice(s, e);
    const pr = /^<w:tbl>\s*<w:tblPr>([\s\S]*?)<\/w:tblPr>/.exec(tbl);
    if (!pr || !/<w:tblStyle\s+w:val="Table"/.test(pr[1]) || /<w:tblBorders\b/.test(pr[1])) continue;
    if (!/<w:tblLook\b[^>]*w:firstRow="0"/.test(pr[1])) continue;
    if (!/<w:drawing>|<w:tbl>|<w:bookmarkStart\b[^>]*\bw:name="(?:fig|tbl)-/.test(tbl.slice(pr[0].length))) continue;
    // schema order: tblBorders comes before tblLayout, tblCellMar and tblLook
    const before = /<w:(?:tblLayout|tblCellMar|tblLook)\b/.exec(pr[1]);
    edits.push(s + (pr[0].length - '</w:tblPr>'.length - pr[1].length) + (before ? before.index : pr[1].length));
  }
  if (!edits.length) return null;
  let out = xml;
  for (const pos of edits.sort((a, b) => b - a)) out = out.slice(0, pos) + NIL_BORDERS + out.slice(pos);
  return out;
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

export interface DocxPostOpts {
  captionLabel?: 'bold' | 'italic' | 'plain';
}

/** Rewrite word/document.xml in a .docx (float wrappers, captions, table centering, page breaks, paragraph alignment); null when nothing changed. */
export function unwrapDocxFloatTables(docx: Buffer, opts: DocxPostOpts = {}): Buffer | null {
  const entries = readZip(docx);
  const doc = entries.find((e) => e.name === 'word/document.xml');
  if (!doc) return null;
  const xml = doc.data().toString('utf8');
  let cur = xml;
  let changed = false;
  const step = (next: string | null) => {
    if (next !== null) {
      cur = next;
      changed = true;
    }
  };
  step(unwrapFloatTablesXml(cur));
  step(styleDocxCaptionsXml(cur, opts.captionLabel ?? 'bold'));
  step(applyTableStyleMarkersXml(cur));
  step(centerDataTablesXml(cur));
  step(pageBreaksBeforeXml(cur));
  step(alignParagraphsXml(cur));
  if (!changed) return null;
  doc.replace(Buffer.from(cur, 'utf8'));
  return writeZip(entries);
}

/**
 * Pandoc's default `Table` style has a rule under the header only. Add one above and one below the table
 * (outer top and bottom borders, sz 8) when the style has no `tblBorders`, as the preview draws. Only for
 * the default reference document: never call this on a user's own. Null when unchanged.
 */
export function addDefaultTableRulesXml(styles: string): string | null {
  const re = /(<w:style\b[^>]*w:styleId="Table"[^>]*>)([\s\S]*?)(<\/w:style>)/;
  const m = re.exec(styles);
  if (!m || /<w:tblBorders\b/.test(m[2])) return null;
  const rule = (side: string) => `<w:${side} w:val="single" w:sz="8" w:space="0" w:color="000000" />`;
  const borders = `<w:tblBorders>${rule('top')}${rule('bottom')}</w:tblBorders>`;
  // the style's own tblPr (not a tblStylePr's): before tblCellMar, else at its end
  const head = m[2].replace(/<w:tblStylePr\b[\s\S]*$/, '');
  const tail = m[2].slice(head.length);
  let body: string;
  if (/<w:tblCellMar\b/.test(head)) body = head.replace(/<w:tblCellMar\b/, (t) => borders + t);
  else if (/<\/w:tblPr>/.test(head)) body = head.replace(/<\/w:tblPr>/, borders + '</w:tblPr>');
  else return null;
  return styles.slice(0, m.index) + m[1] + body + tail + m[3] + styles.slice(m.index + m[0].length);
}

/** Rewrite word/styles.xml in a .docx with `addDefaultTableRulesXml`; null when unchanged. */
export function addDefaultTableRules(docx: Buffer): Buffer | null {
  const entries = readZip(docx);
  const st = entries.find((e) => e.name === 'word/styles.xml');
  if (!st) return null;
  const next = addDefaultTableRulesXml(st.data().toString('utf8'));
  if (next === null) return null;
  st.replace(Buffer.from(next, 'utf8'));
  return writeZip(entries);
}
