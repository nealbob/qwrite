"""Draws assets/qwrite.png and assets/qwrite.ico (the app icon).
Usage: python scripts/make-icon.py assets/qwrite.png assets/qwrite.ico"""
import sys
from PIL import Image, ImageDraw, ImageFont
S = 4; N = 256 * S
BLUE = (38, 84, 160, 255); LINE = (190, 203, 226, 255)
im = Image.new('RGBA', (N, N), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
d.rounded_rectangle([7*S, 7*S, 249*S, 249*S], radius=44*S, fill=BLUE)
d.rounded_rectangle([63*S, 43*S, 192*S, 212*S], radius=6*S, fill=(255, 255, 255, 255))
f = ImageFont.truetype(r'C:\Windows\Fonts\georgiab.ttf', 88*S)
# Centre the Q's cap height (not its tail) in the upper part of the page.
l, t, r, b = d.textbbox((0, 0), 'Q', font=f, anchor='ls')
cap = -ImageFont.truetype(r'C:\Windows\Fonts\georgiab.ttf', 88*S).getbbox('H', anchor='ls')[1]
cx, top = 127.5*S, 60*S
d.text((cx - (l + r)/2, top + cap), 'Q', font=f, fill=BLUE, anchor='ls')
for i, (x0, x1) in enumerate([(82, 173), (82, 173), (82, 173), (82, 140)]):
    y = (150 + i*13)*S
    d.rounded_rectangle([x0*S, y, x1*S, y + 5*S], radius=2*S, fill=LINE)
out = im.resize((256, 256), Image.LANCZOS)
out.save(sys.argv[1])
out.save(sys.argv[2], sizes=[(16,16),(32,32),(48,48),(64,64),(256,256)])
