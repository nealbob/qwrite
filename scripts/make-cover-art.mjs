// Generates the bundled templates' cover pictures (no photos, nothing to license): layered hills under a
// graded sky, painted pixel by pixel and written as PNG with Node's zlib only.
//
//   node scripts/make-cover-art.mjs
//
// Writes templates/report/assets/cover.png (portrait, full-bleed behind white text) and
// templates/brief/assets/banner.png (landscape, full-width above the title).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const table = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc(b) {
  let c = 0xffffffff;
  for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x / w, y / h, x, y);
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  // pHYs: 150 dpi, so Word and Pandoc size the picture sensibly.
  const phys = Buffer.alloc(9);
  phys.writeUInt32BE(5906, 0);
  phys.writeUInt32BE(5906, 4);
  phys[8] = 1;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('pHYs', phys), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * Math.min(1, Math.max(0, t)));
const clamp = (c) => c.map((v) => Math.max(0, Math.min(255, Math.round(v))));

/**
 * A landscape: sky graded from `sky[0]` (top) to `sky[1]` (horizon), a soft glow, and hill layers from far
 * to near. Each layer: base height (0 top .. 1 bottom), colour, and its ridge's waves. Near layers get
 * faint field rows.
 */
function landscape({ sky, glow, layers, rows = 2 }) {
  return (u, v, x, y) => {
    let c = mix(hexRgb(sky[0]), hexRgb(sky[1]), Math.pow(v / 0.62, 1.3));
    if (glow) {
      const d = Math.hypot((u - glow.x) * 1.2, v - glow.y);
      c = mix(c, hexRgb(glow.color), Math.max(0, 1 - d / glow.r) ** 2 * glow.a);
    }
    layers.forEach((l, i) => {
      const ridge = l.base + l.waves.reduce((s, [amp, freq, phase]) => s + amp * Math.sin(u * freq * Math.PI * 2 + phase), 0);
      const edge = (v - ridge) * 1400; // ~1px anti-aliasing at these sizes
      if (edge <= -1) return;
      let lc = hexRgb(l.color);
      // Lighter towards the ridge (haze), darker lower down.
      lc = mix(lc, hexRgb(l.haze ?? l.color), Math.max(0, 1 - (v - ridge) * 9) * 0.5);
      if (i >= layers.length - rows) {
        const stripe = Math.sin((u * 2.2 + (v - ridge) * 9) * Math.PI * 2 * 7 + i);
        lc = mix(lc, mix(lc, [255, 255, 255], 0.18), (stripe + 1) / 2 * Math.min(1, (v - ridge) * 12));
      }
      c = mix(c, lc, Math.min(1, (edge + 1) / 2));
    });
    return clamp(c);
  };
}

const report = landscape({
  sky: ['#0E2236', '#5C7F96'],
  glow: { x: 0.72, y: 0.5, r: 0.45, a: 0.55, color: '#E9C98F' },
  layers: [
    { base: 0.56, color: '#5E7A86', haze: '#8BA3AB', waves: [[0.02, 1.3, 0.4], [0.01, 3.1, 1.2]] },
    { base: 0.62, color: '#4C6B5E', haze: '#7E9A86', waves: [[0.03, 0.9, 2.1], [0.012, 2.7, 0.3]] },
    { base: 0.7, color: '#3E5F45', haze: '#6E8C5C', waves: [[0.035, 0.7, 4.0], [0.015, 2.2, 1.7]] },
    { base: 0.79, color: '#5C6B2E', haze: '#9BA556', waves: [[0.04, 0.6, 0.9], [0.012, 1.9, 2.6]] },
    { base: 0.89, color: '#43501F', haze: '#7E8A3A', waves: [[0.03, 0.5, 2.9], [0.01, 1.6, 0.2]] },
  ],
});

const banner = landscape({
  sky: ['#9CC3D5', '#E6EEE6'],
  glow: { x: 0.25, y: 0.42, r: 0.5, a: 0.35, color: '#FFF4D6' },
  layers: [
    { base: 0.5, color: '#8FAFAE', haze: '#C2D6D2', waves: [[0.04, 1.1, 0.8], [0.015, 3.3, 2.0]] },
    { base: 0.6, color: '#6E9A7E', haze: '#A8C6A6', waves: [[0.05, 0.8, 1.9], [0.02, 2.4, 0.5]] },
    { base: 0.72, color: '#C9A75A', haze: '#E3CD8C', waves: [[0.05, 0.65, 3.3], [0.015, 2.0, 1.1]] },
    { base: 0.86, color: '#7C8F3C', haze: '#AEBB66', waves: [[0.04, 0.55, 0.3], [0.012, 1.7, 2.2]] },
  ],
});

const out = [
  ['templates/report/assets/cover.png', 1240, 1754, report],
  ['templates/brief/assets/banner.png', 1600, 700, banner],
];
for (const [file, w, h, paint] of out) {
  const abs = path.join(root, file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, png(w, h, paint));
  console.log(`${file}: ${w}x${h}, ${Math.round(fs.statSync(abs).size / 1024)} KB`);
}
