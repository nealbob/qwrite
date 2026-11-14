import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DocBlock, PandocBlock } from '@qwrite/core/types';
import { blockToPM, pmToBlocks } from '../pandoc/blocks';
import { buildBookkeeping, fromPM, toPM } from '../pandoc/doc';
import { normalize, pandoc, schema } from '../pandoc/testutil';
import { pmToTable, splitCaption, setTailKv, setTailId, tailColWidths, toPercents, columnSpecs, layoutTable } from './pandoc';

const dir = join(__dirname, '../../../../fixtures');
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.qmd')) : [];

function tablesIn(x: unknown, out: PandocBlock[] = []): PandocBlock[] {
  if (Array.isArray(x)) x.forEach((y) => tablesIn(y, out));
  else if (x && typeof x === 'object') {
    const o = x as PandocBlock;
    if (o.t === 'Table') out.push(o);
    Object.values(o).forEach((y) => tablesIn(y, out));
  }
  return out;
}

const conv = {
  blockToPM: (b: PandocBlock) => blockToPM(b, schema),
  inlinesToPM: () => [],
  pmToBlocks: (n: any, tight: boolean) => pmToBlocks(n, { tight }),
  pmToInlines: () => [],
};
void conv;

describe('fixture tables are editable and round-trip exactly', () => {
  for (const f of files) {
    const tables = tablesIn(pandoc(readFileSync(join(dir, f), 'utf8')));
    if (!tables.length) continue;
    it(`${f} (${tables.length} tables)`, () => {
      for (const t of tables) {
        const n = blockToPM(t, schema);
        n.check();
        expect(n.type.name).toBe('qwTable');
        expect(normalize(pmToBlocks(n))).toEqual([normalize(t)]);
        // Via JSON, as the editor stores it.
        const n2 = schema.nodeFromJSON(n.toJSON());
        expect(normalize(pmToBlocks(n2))).toEqual([normalize(t)]);
      }
    });
  }

  it('untouched tables are saved as keep (whole fixture)', () => {
    const text = readFileSync(join(dir, 'report-tables.qmd'), 'utf8');
    const blocks = pandoc(text);
    const docBlocks: DocBlock[] = blocks.map((b, i) => ({ id: `b${i}`, index: i, start: 0, end: 0, source: '', kind: 'other', ast: [b] }));
    const doc = toPM(docBlocks, schema);
    const bk = buildBookkeeping(doc, docBlocks);
    expect(fromPM(doc, bk)).toEqual(docBlocks.map((b) => ({ keep: b.id })));
  });
});

describe('caption tail', () => {
  const [t] = pandoc('| a | b |\n|---|--:|\n| 1 | 2 |\n\n: Cap *x* {#tbl-data tbl-colwidths="[40,60]"}\n');
  const cap = t.c[1][1][0].c;

  it('splits off the Quarto attribute', () => {
    const { text, tail } = splitCaption(cap);
    expect(text.map((x: any) => x.t)).toEqual(['Str', 'Space', 'Emph']);
    expect(tail[0].t).toBe('Space');
    expect(tailColWidths(tail)).toEqual([40, 60]);
  });

  it('edits keys and the id without touching other items', () => {
    const { tail } = splitCaption(cap);
    const t2 = setTailKv(tail, 'tbl-colwidths', '[30,70]');
    expect(tailColWidths(t2)).toEqual([30, 70]);
    const t3 = setTailId(t2, 'tbl-other');
    const [re] = pandoc(`| a |\n|---|\n| 1 |\n\n: Cap {#tbl-other tbl-colwidths="[30,70]"}\n`);
    expect(t3).toEqual(splitCaption(re.c[1][1][0].c).tail);
    expect(setTailKv(tail, 'tbl-colwidths', null)).toEqual([{ t: 'Space' }, { t: 'Str', c: '{#tbl-data}' }]);
  });

  it('percentages sum to 100', () => {
    expect(toPercents([1, 1, 1])).toEqual([34, 33, 33]);
    expect(toPercents([0.15, 0.6, 0.25])).toEqual([15, 60, 25]);
    expect(toPercents([0.2, 0.2, 0.2, 0.2, 0.2]).reduce((a, b) => a + b)).toBe(100);
  });
});

describe('widths and edits', () => {
  const md = '| a | b |\n|:--|--:|\n| 1 | 2 |\n\n: Cap {#tbl-x tbl-colwidths="[25,75]"}\n';
  const [t] = pandoc(md);
  const n = blockToPM(t, schema);

  it('shows tbl-colwidths as column widths', () => {
    const table = n.child(1);
    const px = table.child(0).child(0).attrs.colwidth[0] / table.child(0).child(1).attrs.colwidth[0];
    expect(px).toBeCloseTo(1 / 3, 2);
  });

  it('resizing writes tbl-colwidths; clearing writes auto widths', () => {
    const table = n.child(1);
    const setW = (w: (number | null)[]) => {
      const rows: any[] = [];
      table.forEach((r) => {
        const cells: any[] = [];
        r.forEach((c, _o, i) => cells.push(c.type.create({ ...c.attrs, colwidth: w[i] == null ? null : [w[i]] }, c.content)));
        rows.push(r.type.create(r.attrs, cells));
      });
      return n.type.create(n.attrs, [n.child(0), table.type.create(table.attrs, rows)]);
    };
    const wide = pmToTable(setW([100, 100]), { pmToBlocks: (x, tight) => pmToBlocks(x, { tight }), pmToInlines: () => [], blockToPM: () => null as any, inlinesToPM: () => [] });
    expect(JSON.stringify(wide.c[1][1])).toContain('tbl-colwidths=\\"[50,50]\\"}');
    const auto = pmToBlocks(setW([null, null]))[0];
    expect(JSON.stringify(auto.c[1][1])).not.toContain('colwidths');
    expect(auto.c[2].every((cs: any) => cs[1].t === 'ColWidthDefault')).toBe(true);
  });

  it('column specs follow the cells', () => {
    const table = n.child(1);
    expect(columnSpecs(table, layoutTable(table)).map((s) => s[0])).toEqual(['AlignLeft', 'AlignRight']);
  });
});

describe('widths of tables that need a grid table', () => {
  it('go into ColSpec widths, never tbl-colwidths (Quarto flattens such tables)', () => {
    const [t] = pandoc('+-----+-----+\n| a         |\n+=====+=====+\n| 1   | 2   |\n+-----+-----+\n\n: Cap {#tbl-g tbl-colwidths="[50,50]"}\n');
    const n = blockToPM(t, schema);
    expect(n.type.name).toBe('qwTable');
    const table = n.child(1);
    const rows: any[] = [];
    table.forEach((r) => {
      const cells: any[] = [];
      r.forEach((c) => cells.push(c.type.create({ ...c.attrs, colwidth: c.attrs.colspan === 2 ? [100, 300] : [100 + 0 * 1] }, c.content)));
      rows.push(r.type.create(r.attrs, cells));
    });
    // second row: columns 100 / 300 via the spanning header's widths
    const n2 = n.type.create(n.attrs, [n.child(0), table.type.create(table.attrs, rows)]);
    const out = pmToBlocks(n2)[0];
    expect(JSON.stringify(out.c[1])).not.toContain('colwidths');
    expect(out.c[2].map((cs: any) => cs[1].c)).toEqual([0.25, 0.75]);
  });
});
