"""Draws the app icon: a rounded tile of four squares, two blue on top (documents) and two
orange below (slides), with a white Palatino Linotype Q.
Writes assets/qwrite.svg (the Q as an outline, so no font is needed),
assets/qwrite.png, assets/qwrite.ico and packages/web/public/favicon.png.
Needs Palatino Linotype Bold (C:\\Windows\\Fonts\\palab.ttf), Pillow and fontTools.
Usage: python scripts/make-icon.py"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

ROOT = Path(__file__).resolve().parent.parent
FONT = r'C:\Windows\Fonts\palab.ttf'
# Quadrants: top-left, top-right, bottom-left, bottom-right. Blue for documents, orange for slides.
SHADES = ['#132f63', '#224c95', '#d35230', '#ee7a4a']
TILE = (8, 8, 248, 248); RADIUS = 64
SIZE = 176                    # Q font size, in a 256 box
BASELINE = 122 + 0.35 * SIZE  # matches the concept SVG

# ---- SVG, with the Q as a path
font = TTFont(FONT)
gs = font.getGlyphSet()
name = font.getBestCmap()[ord('Q')]
k = SIZE / font['head'].unitsPerEm
x0 = 128 - gs[name].width * k / 2
pen = SVGPathPen(gs)
gs[name].draw(TransformPen(pen, (k, 0, 0, -k, x0, BASELINE)))
q_path = pen.getCommands()
tl, tr, bl, br = SHADES
x, y, x1, y1 = TILE
svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <defs><clipPath id="r"><rect x="{x}" y="{y}" width="{x1-x}" height="{y1-y}" rx="{RADIUS}"/></clipPath></defs>
  <g clip-path="url(#r)">
    <rect x="0" y="0" width="128" height="128" fill="{tl}"/>
    <rect x="128" y="0" width="128" height="128" fill="{tr}"/>
    <rect x="0" y="128" width="128" height="128" fill="{bl}"/>
    <rect x="128" y="128" width="128" height="128" fill="{br}"/>
  </g>
  <path fill="#ffffff" d="{q_path}"/>
</svg>
'''
(ROOT / 'assets' / 'qwrite.svg').write_text(svg)

# ---- PNG / ICO, drawn at 4x and scaled down
S = 4; N = 256 * S; H = N // 2
tiles = Image.new('RGBA', (N, N))
d = ImageDraw.Draw(tiles)
for (cx, cy), c in zip([(0, 0), (H, 0), (0, H), (H, H)], SHADES):
    d.rectangle([cx, cy, cx + H, cy + H], fill=c)
mask = Image.new('L', (N, N), 0)
ImageDraw.Draw(mask).rounded_rectangle([v * S for v in TILE], radius=RADIUS * S, fill=255)
im = Image.new('RGBA', (N, N), (0, 0, 0, 0))
im.paste(tiles, mask=mask)
ImageDraw.Draw(im).text((128 * S, BASELINE * S), 'Q', font=ImageFont.truetype(FONT, SIZE * S),
                        fill='white', anchor='ms')
out = im.resize((256, 256), Image.LANCZOS)
out.save(ROOT / 'assets' / 'qwrite.png')
out.save(ROOT / 'packages' / 'web' / 'public' / 'favicon.png')
out.save(ROOT / 'assets' / 'qwrite.ico', sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (256, 256)])
