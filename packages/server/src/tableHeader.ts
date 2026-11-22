/**
 * Bold table headers in Word and PDF (Typst) exports, matching qwrite's preview (and HTML, where header
 * cells are `<th>` and bold by default). Pandoc's Word writer gives header cells no bold of their own
 * (the reference document's "Table" style decides, and Quarto's has no first-row formatting), and
 * Quarto's Typst template sets no weight on `table.header`. A small Lua filter on the export copy wraps
 * the content of every header cell in Strong; cells that are already wholly bold are left alone.
 */

export const TABLE_HEADER_FILTER = String.raw`-- qwrite: bold table header cells in Word, Typst and LaTeX exports.
local function strong(blocks)
  local out = {}
  for _, b in ipairs(blocks) do
    if (b.t == 'Plain' or b.t == 'Para') and #b.content > 0 and not (#b.content == 1 and b.content[1].t == 'Strong') then
      b.content = { pandoc.Strong(b.content) }
    end
    out[#out + 1] = b
  end
  return out
end

function Table(tbl)
  if not (FORMAT:match('docx') or FORMAT:match('typst') or FORMAT:match('latex')) then return nil end
  local head = tbl.head
  local rows = head.rows
  if #rows == 0 then return nil end
  for _, row in ipairs(rows) do
    local cells = row.cells
    for _, cell in ipairs(cells) do cell.contents = strong(cell.contents) end
    row.cells = cells
  end
  head.rows = rows
  tbl.head = head
  return tbl
end
`;

/** Formats whose exports get the header filter. */
export function wantsTableHeaderFilter(formatKey: string): boolean {
  return !formatKey.startsWith('html') && !formatKey.endsWith('-html');
}
