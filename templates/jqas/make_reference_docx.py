"""Build jqas-reference.docx: a Word reference document for submissions to the
Journal of Quantitative Analysis in Sports (JQAS, De Gruyter Brill).

Use it from a Quarto document:

    format:
      docx:
        reference-doc: jqas-reference.docx

JQAS typesets accepted papers itself and sets no page layout for submissions
(Instructions for Authors, last update 2025-03-03). This reference document is
a plain manuscript layout that follows the rules the guidelines do give:

- numbered headings in sentence case, at most four levels, no end period
  (numbering comes from Quarto's `number-sections`; the styles are plain)
- tables without colour, shading, vertical lines or other cell borders: only a
  rule above and below the header row
- figures without frames; captions as text, not inside the image
- table captions above tables, figure captions below figures
- small type for table notes ("Table Note" style, used by qwrite's
  `::: {.table-note}` divs)

Layout choices (not required by JQAS, easy to change below): A4 paper, 2.54 cm
margins, Times New Roman 12 pt, 1.5 line spacing, 11 pt table text
(TABLE_HALF_PT) at 1.5 spacing (TABLE_LINE) with 3 pt above and below
(TABLE_PAD_Y), centred page numbers in the footer. The guidelines ask for a
double-anonymised manuscript with the title page as a separate file, so there
is no running head with author names.

Starts from Pandoc's own default reference.docx (via `quarto pandoc`) so every
style Pandoc expects is present, then replaces the styles listed here.

    python make_reference_docx.py [output.docx]
"""

from __future__ import annotations

import io
import re
import subprocess
import sys
import zipfile

FONT = "Times New Roman"
BODY_HALF_PT = 24  # 12 pt
LINE = 360  # 1.5 lines (240 = single, 480 = double)
TABLE_HALF_PT = 22  # table cell text: 11 pt (20 = 10 pt)
TABLE_LINE = LINE  # table cell line spacing (same as the body: 1.5 lines)
TABLE_PAD_Y = 60  # space above and below cell text, in twips (60 = 3 pt)

# A4 portrait in twips (1/1440 inch), 2.54 cm (1 inch) margins.
PAGE = {"w": 11906, "h": 16838}
MARGIN = {"top": 1440, "right": 1440, "bottom": 1440, "left": 1440, "header": 709, "footer": 709, "gutter": 0}

FOOTER_REL_ID = "rIdQwFooterDefault"


def fonts() -> str:
    return f'<w:rFonts w:ascii="{FONT}" w:hAnsi="{FONT}" w:eastAsia="{FONT}" w:cs="{FONT}" />'


def size(half_pt: int) -> str:
    return f'<w:sz w:val="{half_pt}" /><w:szCs w:val="{half_pt}" />'


def para_style(sid: str, name: str, based: str | None, ppr: str = "", rpr: str = "", *, custom: bool = False, default: bool = False, nxt: str | None = None, extra: str = "") -> str:
    flags = (' w:default="1"' if default else "") + (' w:customStyle="1"' if custom else "")
    attrs = f'w:type="paragraph"{flags} w:styleId="{sid}"'
    parts = [f'<w:style {attrs}>', f'<w:name w:val="{name}" />']
    if based:
        parts.append(f'<w:basedOn w:val="{based}" />')
    if nxt:
        parts.append(f'<w:next w:val="{nxt}" />')
    parts.append(extra or "<w:qFormat />")
    if ppr:
        parts.append(f"<w:pPr>{ppr}</w:pPr>")
    if rpr:
        parts.append(f"<w:rPr>{rpr}</w:rPr>")
    parts.append("</w:style>")
    return "".join(parts)


def heading(level: int, before: int, after: int, rpr: str) -> str:
    ppr = f'<w:keepNext /><w:keepLines /><w:spacing w:before="{before}" w:after="{after}" w:line="240" w:lineRule="auto" /><w:outlineLvl w:val="{level - 1}" />'
    return para_style(f"Heading{level}", f"heading {level}", "Normal", ppr, fonts() + rpr, nxt="BodyText", extra='<w:uiPriority w:val="9" /><w:qFormat />')


STYLES: dict[str, str] = {
    "Normal": para_style("Normal", "Normal", None, f'<w:spacing w:after="0" w:line="{LINE}" w:lineRule="auto" />', default=True),
    "BodyText": para_style("BodyText", "Body Text", "Normal", '<w:spacing w:before="0" w:after="120" />', extra='<w:link w:val="BodyTextChar" /><w:qFormat />'),
    "Compact": para_style("Compact", "Compact", "BodyText", '<w:spacing w:before="0" w:after="0" />', custom=True),
    "Title": para_style(
        "Title", "Title", "Normal",
        '<w:spacing w:before="0" w:after="360" w:line="240" w:lineRule="auto" /><w:jc w:val="center" />',
        fonts() + "<w:b />" + size(32), nxt="BodyText", extra='<w:uiPriority w:val="10" /><w:qFormat />',
    ),
    "Subtitle": para_style(
        "Subtitle", "Subtitle", "Title", '<w:spacing w:before="0" w:after="240" />', "<w:b w:val=\"0\" />" + size(26), nxt="BodyText",
    ),
    "Heading1": heading(1, 360, 120, "<w:b />" + size(28)),
    "Heading2": heading(2, 240, 120, "<w:b />" + size(24)),
    "Heading3": heading(3, 240, 60, "<w:b /><w:i />" + size(24)),
    "Heading4": heading(4, 240, 60, "<w:i />" + size(24)),
    "Heading5": heading(5, 200, 60, "<w:i />" + size(24)),
    "Heading6": heading(6, 200, 60, "<w:i />" + size(24)),
    "Caption": para_style("Caption", "Caption", "Normal", '<w:spacing w:before="0" w:after="120" w:line="240" w:lineRule="auto" />', size(22), extra="<w:qFormat />"),
    "TableCaption": para_style("TableCaption", "Table Caption", "Caption", '<w:keepNext /><w:spacing w:before="240" w:after="120" />', custom=True),
    "ImageCaption": para_style("ImageCaption", "Image Caption", "Caption", '<w:spacing w:before="120" w:after="240" />', custom=True),
    "TableNote": para_style("TableNote", "Table Note", "Normal", '<w:spacing w:before="60" w:after="120" w:line="240" w:lineRule="auto" />', size(20), custom=True),
    "FootnoteText": para_style("FootnoteText", "Footnote Text", "Normal", '<w:spacing w:after="60" w:line="240" w:lineRule="auto" />', size(20), extra='<w:uiPriority w:val="9" /><w:unhideWhenUsed /><w:qFormat />'),
    "Bibliography": para_style("Bibliography", "Bibliography", "Normal", '<w:spacing w:after="120" /><w:ind w:left="720" w:hanging="720" />'),
    "Abstract": para_style("Abstract", "Abstract", "Normal", '<w:spacing w:before="0" w:after="240" />', size(22), custom=True, nxt="BodyText"),
}

# Tables: no borders or shading anywhere; a rule above and below the header row only. Captioned figures
# are wrapped by Quarto in one-cell tables of this style without a header row, so they get no rules.
TABLE_STYLE = (
    '<w:style w:type="table" w:default="1" w:styleId="Table">'
    '<w:name w:val="Table" /><w:basedOn w:val="TableNormal" /><w:semiHidden /><w:unhideWhenUsed /><w:qFormat />'
    f'<w:pPr><w:spacing w:before="0" w:after="0" w:line="{TABLE_LINE}" w:lineRule="auto" /></w:pPr>'
    "<w:rPr>" + size(TABLE_HALF_PT) + "</w:rPr>"
    '<w:tblPr><w:tblInd w:w="0" w:type="dxa" />'
    '<w:tblBorders><w:top w:val="nil" /><w:left w:val="nil" /><w:bottom w:val="nil" /><w:right w:val="nil" /><w:insideH w:val="nil" /><w:insideV w:val="nil" /></w:tblBorders>'
    f'<w:tblCellMar><w:top w:w="{TABLE_PAD_Y}" w:type="dxa" /><w:left w:w="108" w:type="dxa" /><w:bottom w:w="{TABLE_PAD_Y}" w:type="dxa" /><w:right w:w="108" w:type="dxa" /></w:tblCellMar>'
    "</w:tblPr>"
    '<w:tblStylePr w:type="firstRow">'
    '<w:tblPr><w:jc w:val="left" /><w:tblInd w:w="0" w:type="dxa" /></w:tblPr>'
    '<w:trPr><w:tblHeader /><w:jc w:val="left" /></w:trPr>'
    '<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="8" w:space="0" w:color="000000" /><w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000" /></w:tcBorders><w:vAlign w:val="bottom" /></w:tcPr>'
    "</w:tblStylePr>"
    "</w:style>"
)

FOOTER_XML = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    '<w:p><w:pPr><w:jc w:val="center" /><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto" /></w:pPr>'
    f"<w:r><w:rPr>{fonts()}{size(22)}</w:rPr><w:fldChar w:fldCharType=\"begin\" /></w:r>"
    f'<w:r><w:rPr>{fonts()}{size(22)}</w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>'
    f"<w:r><w:rPr>{fonts()}{size(22)}</w:rPr><w:fldChar w:fldCharType=\"separate\" /></w:r>"
    f"<w:r><w:rPr>{fonts()}{size(22)}</w:rPr><w:t>1</w:t></w:r>"
    f"<w:r><w:rPr>{fonts()}{size(22)}</w:rPr><w:fldChar w:fldCharType=\"end\" /></w:r>"
    "</w:p></w:ftr>"
)


def replace_style(styles: str, sid: str, new: str) -> str:
    pat = re.compile(r'<w:style\b[^>]*w:styleId="%s"[^>]*>.*?</w:style>' % re.escape(sid), re.S)
    if pat.search(styles):
        return pat.sub(lambda _m: new, styles, count=1)
    return styles.replace("</w:styles>", new + "</w:styles>")


def patch_styles(styles: str) -> str:
    defaults = (
        "<w:docDefaults><w:rPrDefault><w:rPr>"
        + fonts()
        + size(BODY_HALF_PT)
        + '<w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA" /></w:rPr></w:rPrDefault>'
        '<w:pPrDefault><w:pPr><w:spacing w:after="0" /></w:pPr></w:pPrDefault></w:docDefaults>'
    )
    styles = re.sub(r"<w:docDefaults>.*?</w:docDefaults>", lambda _m: defaults, styles, count=1, flags=re.S)
    for sid, xml in STYLES.items():
        styles = replace_style(styles, sid, xml)
    styles = replace_style(styles, "Table", TABLE_STYLE)
    # Black links and heading character styles: no theme colours or theme fonts left over.
    styles = re.sub(r'<w:color\s+w:val="[0-9A-Fa-f]{6}"\s+w:themeColor="accent1"(?:\s+w:themeShade="BF")?\s*/>', '<w:color w:val="000000" />', styles)
    styles = re.sub(r"<w:rFonts\b[^>]*Theme=\"major[^>]*/>", fonts(), styles)
    return styles


def patch_document(doc: str) -> str:
    sect = (
        "<w:sectPr>"
        f'<w:footerReference w:type="default" r:id="{FOOTER_REL_ID}" />'
        '<w:footnotePr><w:numRestart w:val="eachSect" /></w:footnotePr>'
        f'<w:pgSz w:w="{PAGE["w"]}" w:h="{PAGE["h"]}" />'
        '<w:pgMar ' + " ".join(f'w:{k}="{v}"' for k, v in MARGIN.items()) + " />"
        '<w:cols w:space="708" />'
        "</w:sectPr>"
    )
    doc, n = re.subn(r"<w:sectPr\b.*?</w:sectPr>", lambda _m: sect, doc, flags=re.S)
    if n != 1:
        raise SystemExit(f"expected one sectPr in the default document.xml, found {n}")
    if 'xmlns:r="' not in doc[:2000]:
        doc = doc.replace("<w:document ", '<w:document xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ', 1)
    return doc


def patch_rels(rels: str) -> str:
    rel = f'<Relationship Id="{FOOTER_REL_ID}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml" />'
    return rels.replace("</Relationships>", rel + "</Relationships>")


def patch_content_types(ct: str) -> str:
    over = '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml" />'
    return ct.replace("</Types>", over + "</Types>")


def default_reference_docx() -> bytes:
    r = subprocess.run(["quarto", "pandoc", "--print-default-data-file", "reference.docx"], capture_output=True, check=True)
    return r.stdout


def build(out_path: str) -> None:
    src = zipfile.ZipFile(io.BytesIO(default_reference_docx()))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as dst:
        for info in src.infolist():
            data = src.read(info.filename)
            if info.filename == "word/styles.xml":
                data = patch_styles(data.decode("utf-8")).encode("utf-8")
            elif info.filename == "word/document.xml":
                data = patch_document(data.decode("utf-8")).encode("utf-8")
            elif info.filename == "word/_rels/document.xml.rels":
                data = patch_rels(data.decode("utf-8")).encode("utf-8")
            elif info.filename == "[Content_Types].xml":
                data = patch_content_types(data.decode("utf-8")).encode("utf-8")
            dst.writestr(info.filename, data)
        dst.writestr("word/footer1.xml", FOOTER_XML)
    with open(out_path, "wb") as f:
        f.write(buf.getvalue())
    print(f"wrote {out_path}")


if __name__ == "__main__":
    build(sys.argv[1] if len(sys.argv) > 1 else "jqas-reference.docx")
