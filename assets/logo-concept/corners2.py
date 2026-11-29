# Bigger steps in corner roundness, plus an outline overlay of all of them.
import re
base = open('../qwrite.svg').read()
rect = '<rect x="8" y="8" width="240" height="240" rx="44"/>'
radii = [44, 64, 84, 104]
cols = ['#000', '#d33', '#2a2', '#e80']
cards = []
for r in radii:
    s = base.replace(rect, rect.replace('rx="44"', f'rx="{r}"'))
    open(f'qwrite-corners-r{r}.svg', 'w').write(s)
    big = s.replace('width="256" height="256"', 'width="300" height="300"')
    cards.append(f'<div style="text-align:center">{big}<div style="font-size:18px">corner radius {r}{" (current)" if r == 44 else ""}</div></div>')
overlay = '<svg viewBox="0 0 256 256" width="300" height="300">' + ''.join(
    f'<rect x="8" y="8" width="240" height="240" rx="{r}" fill="none" stroke="{c}" stroke-width="2"/>' for r, c in zip(radii, cols)) + '</svg>'
key = ' &nbsp; '.join(f'<span style="color:{c}">&#9632; {r}</span>' for r, c in zip(radii, cols))
open('preview-corners.html', 'w').write(
    '<!DOCTYPE html><html><body style="margin:20px;background:#f4f4f4;font-family:Segoe UI">'
    '<div style="display:grid;grid-template-columns:repeat(2,320px);gap:24px">' + ''.join(cards) + '</div>'
    f'<div style="margin-top:24px;text-align:center;width:320px">{overlay}<div style="font-size:18px">{key}</div></div></body></html>')
