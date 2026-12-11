-- qwrite: bold table header cells in Word, Typst and LaTeX exports.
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
