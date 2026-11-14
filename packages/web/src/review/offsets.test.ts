import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildOffsetMap } from './offsets';
import { loadDoc } from './testdoc';

const dir = join(__dirname, '../../../../fixtures');
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.qmd')) : [];
const review = readFileSync(join(dir, 'report-review.qmd'), 'utf8');

function setup(text: string) {
  const { blocks, doc } = loadDoc(text);
  return { blocks, doc, map: buildOffsetMap(doc, blocks) };
}

describe('offset map: fixtures', () => {
  for (const f of files) {
    it(`${f}: every mapped character is the same character in the page`, () => {
      const text = readFileSync(join(dir, f), 'utf8');
      const { doc, map } = setup(text);
      let mapped = 0;
      let words = 0;
      for (const bm of map.blocks) {
        if (bm.atomic || bm.from < 0) continue;
        for (let k = 0; k < bm.charPos.length; k++) {
          const ch = bm.block.source[k];
          const p = bm.charPos[k];
          if (/[\p{L}\p{N}]/u.test(ch)) words++;
          if (p < 0 || /\s/.test(ch)) continue;
          mapped++;
          expect(doc.textBetween(p, p + 1), `${f} @${bm.block.start + k}`).toBe(ch);
        }
      }
      expect(mapped).toBeGreaterThan(words * 0.5);
    });
  }
});

describe('offset map: report-review.qmd', () => {
  const { doc, map } = setup(review);
  const at = (needle: string, nth = 0) => {
    let i = -1;
    for (let k = 0; k <= nth; k++) i = review.indexOf(needle, i + 1);
    if (i < 0) throw new Error(`not found: ${needle}`);
    return i;
  };

  it('maps plain words to their text in the page', () => {
    const off = at('southern basin');
    const from = map.startPos(off)!;
    const to = map.endPos(off + 'southern basin'.length)!;
    expect(doc.textBetween(from, to)).toBe('southern basin');
  });

  it('maps through emphasis and heading markup', () => {
    const off = at('the *timing* of');
    const from = map.startPos(off)!;
    const to = map.endPos(off + 'the *timing* of'.length)!;
    expect(doc.textBetween(from, to)).toBe('the timing of');
    const h = at('# Introduction');
    expect(map.startPos(h)).toBe(map.startPos(h + 2));
    expect(doc.textBetween(map.startPos(h)!, map.endPos(h + '# Introduction'.length)!)).toBe('Introduction');
  });

  it('never aligns words of comment bodies with page text', () => {
    const off = at('The authority says');
    const bm = map.blockAt(off)!;
    for (let k = off; k < off + 18; k++) expect(bm.charPos[k - bm.block.start]).toBe(-1);
  });

  it('gives citations and inline math an atom region', () => {
    const cite = at('[@ndwa2024]');
    const r = map.atomAt(cite + 3)!;
    expect(r).toBeTruthy();
    expect(r.from).toBeLessThanOrEqual(cite);
    expect(r.to).toBeGreaterThanOrEqual(cite + '[@ndwa2024]'.length);
    expect(doc.nodeAt(r.atoms[0].pos)!.type.name).toBe('cite');

    const math = at('$A_{it}$');
    const m = map.atomAt(math + 2)!;
    expect(doc.nodeAt(m.atoms[0].pos)!.type.name).toBe('mathInline');
  });

  it('maps table cells to their text and treats display equations as atoms', () => {
    const tbl = map.blockAt(at('| Variable             | Mean'))!;
    expect(tbl.atomic).toBe(false);
    expect(tbl.nodes[0].node.type.name).toBe('qwTable');
    const v = at('184.2');
    expect(doc.textBetween(map.startPos(v)!, map.endPos(v + 5)!)).toBe('184.2');
    const eq = map.blockAt(at('\\ln A_{it}'))!;
    expect(eq.nodes.some((n) => n.node.type.name === 'equation')).toBe(true);
  });

  it('hidden blocks (front matter) have no page position', () => {
    const y = map.blockAt(at('title:'))!;
    expect(y.block.kind).toBe('yaml');
    expect(y.from).toBe(-1);
    expect(map.startPos(at('title:'))).toBeNull();
  });

  it('maps list items and callout content', () => {
    const li = at('Report results separately');
    expect(doc.textBetween(map.startPos(li)!, map.endPos(li + 7)!)).toBe('Report ');
    const co = at('structural break');
    expect(doc.textBetween(map.startPos(co)!, map.endPos(co + 16)!)).toBe('structural break');
  });

  it('range start/end snap to visible text around markup', () => {
    // A range that starts on markup ('*') starts at the next visible char.
    const off = at('*timing*');
    expect(doc.textBetween(map.startPos(off)!, map.endPos(off + 8)!)).toBe('timing');
  });
});
