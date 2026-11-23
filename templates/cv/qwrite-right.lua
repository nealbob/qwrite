-- qwrite: [text]{.right} puts text at the right margin (Word tab stop, Typst h(1fr), HTML float).
function Span(s)
  if not s.classes:includes('right') then return nil end
  local out
  if FORMAT:match('docx') then
    out = { pandoc.RawInline('openxml', '<w:r><w:tab/></w:r>') }
  elseif FORMAT:match('typst') then
    out = { pandoc.RawInline('typst', '#h(1fr);') }
  elseif FORMAT:match('latex') then
    out = { pandoc.RawInline('latex', '\\hfill{}') }
  elseif FORMAT:match('html') then
    local style = s.attributes['style']
    s.attributes['style'] = 'float: right;' .. (style and (' ' .. style) or '')
    return s
  else
    return nil
  end
  for _, x in ipairs(s.content) do out[#out + 1] = x end
  return out
end
