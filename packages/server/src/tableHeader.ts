/**
 * Bold table headers in Word and PDF (Typst) exports, matching qwrite's preview (and HTML, where header
 * cells are `<th>` and bold by default). Pandoc's Word writer gives header cells no bold of their own
 * (the reference document's "Table" style decides, and Quarto's has no first-row formatting), and
 * Quarto's Typst template sets no weight on `table.header`. A small Lua filter on the export copy wraps
 * the content of every header cell in Strong; cells that are already wholly bold are left alone.
 */

export const TABLE_HEADER_FILTER = String.raw`-- qwrite: bold table header cells in Word, Typst and LaTeX exports, and tag per-table
-- border/alignment classes for Word post-processing.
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

local function tbl_classes(tbl)
  local set = {}
  for _, c in ipairs(tbl.classes or {}) do set[c] = true end
  local cap = tbl.caption and tbl.caption.long
  if cap and #cap > 0 then
    local text = pandoc.utils.stringify(cap)
    local attr = text:match('%{([^}]+)%}%s*$')
    if attr then
      for cls in attr:gmatch('%.([%w_%-]+)') do set[cls] = true end
    end
  end
  return set
end

local qwtbl_id = 950000

local function mark_first_cell(tbl, flags)
  local first_row = tbl.head and tbl.head.rows and tbl.head.rows[1]
  if not first_row and tbl.bodies and tbl.bodies[1] and tbl.bodies[1].body then
    first_row = tbl.bodies[1].body[1]
  end
  if not first_row or not first_row.cells or not first_row.cells[1] then return end
  qwtbl_id = qwtbl_id + 1
  local id = tostring(qwtbl_id)
  local mark = pandoc.RawInline('openxml',
    '<w:bookmarkStart w:id="' .. id .. '" w:name="_qwtbl_' .. flags .. '"/><w:bookmarkEnd w:id="' .. id .. '"/>')
  local cell = first_row.cells[1]
  if #cell.contents > 0 and (cell.contents[1].t == 'Plain' or cell.contents[1].t == 'Para') then
    table.insert(cell.contents[1].content, 1, mark)
  else
    table.insert(cell.contents, 1, pandoc.Plain({ mark }))
  end
end

function Table(tbl)
  if not (FORMAT:match('docx') or FORMAT:match('typst') or FORMAT:match('latex')) then return nil end
  local changed = false
  local head = tbl.head
  local rows = head.rows
  if #rows > 0 then
    for _, row in ipairs(rows) do
      local cells = row.cells
      for _, cell in ipairs(cells) do cell.contents = strong(cell.contents) end
      row.cells = cells
    end
    head.rows = rows
    tbl.head = head
    changed = true
  end
  if FORMAT:match('docx') then
    local cls = tbl_classes(tbl)
    local flags = {}
    if cls['borderless'] then flags[#flags + 1] = 'borderless'
    elseif cls['bordered'] or cls['grid'] then flags[#flags + 1] = 'bordered'
    elseif cls['horizontal'] then flags[#flags + 1] = 'horizontal' end
    if cls['striped'] then flags[#flags + 1] = 'striped' end
    if cls['tbl-align-left'] then flags[#flags + 1] = 'left'
    elseif cls['tbl-align-center'] then flags[#flags + 1] = 'center'
    elseif cls['tbl-align-right'] then flags[#flags + 1] = 'right' end
    if #flags > 0 then
      mark_first_cell(tbl, table.concat(flags, '_'))
      changed = true
    end
  end
  return changed and tbl or nil
end
`;

/** Formats whose exports get the header filter. */
export function wantsTableHeaderFilter(formatKey: string): boolean {
  return !formatKey.startsWith('html') && !formatKey.endsWith('-html');
}
