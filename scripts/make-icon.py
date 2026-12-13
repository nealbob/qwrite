"""Draws the app icon: a rounded tile in four shades of blue (documents) with a white
Palatino Linotype Q, on top of an orange tile (slides) that pops out to the bottom left.
Writes assets/qwrite.svg (the Q as an outline, so no font is needed),
assets/qwrite.png, assets/qwrite.ico, and qwrite.ico and favicon.png in packages/web/public/.
Needs Palatino Linotype Bold (C:\\Windows\\Fonts\\palab.ttf), Pillow and fontTools.
Usage: python scripts/make-icon.py"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

ROOT = Path(__file__).resolve().parent.parent
FONT = r'C:\Windows\Fonts\palab.ttf'
# Quadrants: top-left, top-right, bottom-left, bottom-right.
SHADES = ['#132f63', '#284e8b', '#3f6fb6', '#5791e2']   # front tile
BEHIND = ['#a83c1f', '#c04728', '#d35230', '#ee7a4a']   # back tile
TILE = (36, 8, 248, 220); BACK = (8, 36, 220, 248); RADIUS = 28
GAP = 6                       # transparent gap between the front and back tiles
SIZE = 156                    # Q font size, in a 256 box
CX = (TILE[0] + TILE[2]) / 2
BASELINE = (TILE[1] + TILE[3]) / 2 - 6 + 0.35 * SIZE

# ---- SVG, with the Q as a path
font = TTFont(FONT)
gs = font.getGlyphSet()
name = font.getBestCmap()[ord('Q')]
k = SIZE / font['head'].unitsPerEm
x0 = CX - gs[name].width * k / 2
pen = SVGPathPen(gs)
gs[name].draw(TransformPen(pen, (k, 0, 0, -k, x0, BASELINE)))
q_path = pen.getCommands()
def svg_tile(key, box, shades):
    x, y, x1, y1 = box
    w, h = (x1 - x) / 2, (y1 - y) / 2
    rects = ''.join(
        f'\n    <rect x="{x + w * (n % 2):g}" y="{y + h * (n // 2):g}" width="{w:g}" height="{h:g}" fill="{c}"/>'
        for n, c in enumerate(shades))
    return f'''  <clipPath id="{key}"><rect x="{x}" y="{y}" width="{x1-x}" height="{y1-y}" rx="{RADIUS}"/></clipPath>
  <g clip-path="url(#{key})">{rects}
  </g>
'''

def svg_gap():
    x, y, x1, y1 = TILE
    return f'''  <mask id="gap" maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256">
    <rect width="256" height="256" fill="white"/>
    <rect x="{x-GAP}" y="{y-GAP}" width="{x1-x+2*GAP}" height="{y1-y+2*GAP}" rx="{RADIUS+GAP}" fill="black"/>
  </mask>
'''

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
{svg_gap()}  <g mask="url(#gap)">
{svg_tile('b', BACK, BEHIND)}  </g>
{svg_tile('f', TILE, SHADES)}  <path fill="#ffffff" d="{q_path}"/>
</svg>
'''
(ROOT / 'assets' / 'qwrite.svg').write_text(svg)

# ---- PNG / ICO, drawn at 4x and scaled down
S = 4; N = 256 * S
im = Image.new('RGBA', (N, N), (0, 0, 0, 0))
for box, shades in [(BACK, BEHIND), (TILE, SHADES)]:
    x, y, x1, y1 = [v * S for v in box]
    mx, my = (x + x1) // 2, (y + y1) // 2
    tiles = Image.new('RGBA', (N, N))
    d = ImageDraw.Draw(tiles)
    for n, c in enumerate(shades):
        left, top = (x, mx)[n % 2], (y, my)[n // 2]
        d.rectangle([left, top, left + (x1 - x) // 2, top + (y1 - y) // 2], fill=c)
    mask = Image.new('L', (N, N), 0)
    ImageDraw.Draw(mask).rounded_rectangle([x, y, x1, y1], radius=RADIUS * S, fill=255)
    if box == TILE:   # first clear a gap around it in the back tile
        ImageDraw.Draw(im).rounded_rectangle([x - GAP * S, y - GAP * S, x1 + GAP * S, y1 + GAP * S],
                                             radius=(RADIUS + GAP) * S, fill=(0, 0, 0, 0))
    im.paste(tiles, mask=mask)
ImageDraw.Draw(im).text((CX * S, BASELINE * S), 'Q', font=ImageFont.truetype(FONT, SIZE * S),
                        fill='white', anchor='ms')
out = im.resize((256, 256), Image.LANCZOS)
out.save(ROOT / 'assets' / 'qwrite.png')
out.save(ROOT / 'packages' / 'web' / 'public' / 'favicon.png')
# Every size Windows asks for from 100% to 300% scaling, each scaled from the 4x drawing.
ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
frames = [im.resize((n, n), Image.LANCZOS) for n in ICO_SIZES]
for path in (ROOT / 'assets' / 'qwrite.ico', ROOT / 'packages' / 'web' / 'public' / 'qwrite.ico'):
    frames[-1].save(path, sizes=[(n, n) for n in ICO_SIZES], append_images=frames[:-1])
