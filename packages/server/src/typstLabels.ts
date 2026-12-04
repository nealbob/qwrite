/**
 * Typst (PDF) export fixes, applied to the export copy through a small Lua filter.
 *
 * - Links to unnumbered headings: Quarto 1.8 writes an unnumbered heading (`# Appendix B {#sec-age
 *   .unnumbered}`) as `#block[#heading(numbering: none, ...)]` and drops its label, so a link such as
 *   `[Appendix B](#sec-age)` stops the PDF with "label `<sec-age>` does not exist". The filter puts the
 *   label back on an empty `#metadata` element right after the heading, enough for links to jump there.
 * - Table alignment: columns with no alignment of their own (`|---|` in a pipe table) become
 *   `align: auto` in Typst, which inherits the centring of the figure around the table, while Word,
 *   HTML and qwrite's preview show them left aligned. The filter makes them explicitly left aligned.
 *   Table text is also not justified (the body text of Quarto's Typst template is), matching Word.
 *
 * - Negative thin space in maths: Pandoc writes `\!` as `#h(-1em)`, a whole em instead of 3/18 em, so the symbols on
 *   either side overlap (`\Phi\!\left(...`). The filter drops `\!` from maths for Typst.
 *
 * Other formats are untouched.
 */

export const TYPST_LABEL_FILTER = String.raw`-- qwrite: Typst export fixes (unnumbered heading labels, table alignment).
function Header(h)
  if not FORMAT:match('typst') then return nil end
  if h.identifier == '' or not h.classes:includes('unnumbered') then return nil end
  if not h.identifier:match('^[%w_%-%.:]+$') then return nil end
  return { h, pandoc.RawBlock('typst', '#metadata(none) <' .. h.identifier .. '>') }
end

-- Pandoc turns \! into #h(-1em) in Typst (a full em); drop it rather than overlap the neighbouring symbols.
function Math(m)
  if not FORMAT:match('typst') then return nil end
  local t = m.text:gsub('\\!', function() return '' end)
  if t == m.text then return nil end
  m.text = t
  return m
end

local table_rule_added = false
function Table(tbl)
  if not FORMAT:match('typst') then return nil end
  if not table_rule_added and quarto and quarto.doc and quarto.doc.include_text then
    quarto.doc.include_text('in-header', '#show table: set par(justify: false)')
    table_rule_added = true
  end
  for i, spec in ipairs(tbl.colspecs) do
    if spec[1] == 'AlignDefault' then tbl.colspecs[i] = { 'AlignLeft', spec[2] } end
  end
  return tbl
end
`;

/** Does the markdown hold an ATX heading with both an id and the unnumbered class (`.unnumbered` or `-`)? */
export function usesUnnumberedIds(source: string): boolean {
  for (const m of source.matchAll(/^#{1,6}[ \t].*\{([^}\n]*)\}[ \t]*$/gm)) {
    const attrs = ` ${m[1]} `;
    if (/\s#[A-Za-z]/.test(attrs) && /\s(\.unnumbered|-)(?=\s)/.test(attrs)) return true;
  }
  return false;
}

/** Does the markdown (probably) hold a table: a pipe/grid table line or a `{#tbl-` id? */
export function usesTables(source: string): boolean {
  return /^[ \t]*\|.*\|[ \t]*$/m.test(source) || /^[ \t]*\+[-=+:]+\+[ \t]*$/m.test(source) || /\{#tbl-/.test(source);
}

/** Does the markdown use `\!` (negative thin space) in maths? */
export function usesMathNegSpace(source: string): boolean {
  return /\\!/.test(source);
}

/** Is this Quarto format key rendered by Typst? */
export function isTypstFormat(formatKey: string): boolean {
  return formatKey === 'typst' || formatKey.startsWith('typst') || formatKey.endsWith('-typst');
}
