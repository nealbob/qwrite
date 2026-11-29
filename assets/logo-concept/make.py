# Generates the four-shade Q logo concepts as SVG, plus a preview page.
VARIANTS = {
    # name: (top-left, top-right, bottom-left, bottom-right)
    "a-light-to-dark": ("#4a7dd1", "#3566b8", "#2654a0", "#1b3f7d"),
    "b-diagonal":      ("#3566b8", "#1f4789", "#4a7dd1", "#2654a0"),
    "e-dark-top-left": ("#132f63", "#224c95", "#3163b4", "#5791e2"),
    "f-times": ("#132f63", "#224c95", "#3163b4", "#5791e2"),
    "c-subtle":        ("#3260ad", "#2a59a6", "#2654a0", "#204a8f"),
}

def svg(tl, tr, bl, br, font="'Palatino Linotype', Palatino, 'Book Antiqua', serif", weight="bold"):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <defs><clipPath id="r"><rect x="8" y="8" width="240" height="240" rx="44"/></clipPath></defs>
  <g clip-path="url(#r)">
    <rect x="0" y="0" width="128" height="128" fill="{tl}"/>
    <rect x="128" y="0" width="128" height="128" fill="{tr}"/>
    <rect x="0" y="128" width="128" height="128" fill="{bl}"/>
    <rect x="128" y="128" width="128" height="128" fill="{br}"/>
  </g>
  <text x="128" y="122" dy="0.35em" text-anchor="middle" font-family="{font}" font-weight="{weight}" font-size="176" fill="#ffffff">Q</text>
</svg>
'''

cards = []
for name, c in VARIANTS.items():
    s = svg(*c)
    open(f"qwrite-{name}.svg", "w").write(s)
    cards.append((name, s))
s = svg(*VARIANTS["f-times"], font="'Times New Roman', Times, serif")
open("qwrite-f-times.svg", "w").write(s)
cards.append(("f-times", s))
s = svg(*VARIANTS["a-light-to-dark"], font="'Segoe UI', Arial, sans-serif", weight="600")
open("qwrite-d-sans.svg", "w").write(s)
cards.append(("d-sans", s))

html = ['<!DOCTYPE html><html><body style="font-family:Segoe UI,sans-serif;background:#f4f4f4;margin:24px">']
html.append('<div style="display:flex;gap:32px;flex-wrap:wrap">')
for name, s in cards:
    html.append(f'<div style="text-align:center">{s}<div style="margin-top:6px">{name}</div>'
                f'<div style="margin-top:10px;display:flex;gap:12px;justify-content:center;align-items:end">'
                + s.replace('width="256" height="256"', 'width="64" height="64"')
                + s.replace('width="256" height="256"', 'width="32" height="32"')
                + s.replace('width="256" height="256"', 'width="16" height="16"')
                + '</div></div>')
html.append('</div><div style="margin-top:28px;background:#1e1e1e;padding:20px;display:flex;gap:32px">')
for name, s in cards:
    html.append(s.replace('width="256" height="256"', 'width="96" height="96"'))
html.append('</div></body></html>')
open("preview.html", "w").write("".join(html))
