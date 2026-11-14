import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeChanges } from '@qwrite/core';
import type { Change } from '@qwrite/core/types';
import { buildOffsetMap } from './offsets';
import { cleanMarkdown, planAuthorship, planChanges, type DecoSpec } from './plan';
import { loadDoc } from './testdoc';

const base = readFileSync(join(__dirname, '../../../../fixtures/report-review.qmd'), 'utf8');

/** Edit the fixture as the AI, compute the real changes, load the current text. */
function edit(fn: (t: string) => string) {
  const cur = fn(base);
  if (cur === base) throw new Error('edit did nothing');
  const set = computeChanges([
    { text: base, author: 'Neal', authorKind: 'human' },
    { text: cur, author: 'Claude', authorKind: 'ai', message: 'Tighten wording' },
  ]);
  const { blocks, doc } = loadDoc(cur);
  const map = buildOffsetMap(doc, blocks);
  const plan = planChanges(map, set.changes, cur);
  return { cur, doc, map, plan, changes: set.changes, authorship: set.authorship };
}

const only = (changes: Change[]) => {
  expect(changes).toHaveLength(1);
  return changes[0];
};

const specsOf = (specs: DecoSpec[], id: string) => specs.filter((s) => s.change === id);

describe('planChanges', () => {
  it('inline insertion -> inline decoration over the inserted words', () => {
    const r = edit((t) => t.replace('depends on {==seasonal', 'depends heavily on {==seasonal'));
    const c = only(r.changes);
    const s = specsOf(r.plan.specs, c.id);
    expect(s).toHaveLength(1);
    expect(s[0].t).toBe('inline');
    if (s[0].t !== 'inline') return;
    expect(r.doc.textBetween(s[0].from, s[0].to).trim()).toBe('heavily');
    expect(s[0].kind).toBe('ai');
  });

  it('inline deletion -> widget at the mapped position showing the deleted text', () => {
    const r = edit((t) => t.replace('sow well before', 'sow before'));
    const c = only(r.changes);
    const s = specsOf(r.plan.specs, c.id);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ t: 'widget', block: false });
    if (s[0].t !== 'widget') return;
    expect(s[0].text.trim()).toBe('well');
    // The widget sits next to "before" in "sow before".
    const around = r.doc.textBetween(s[0].pos - 4, s[0].pos + 7);
    expect(around.replace(/\s+/g, ' ')).toMatch(/sow ?before/);
  });

  it('replacement -> deletion widget plus inline insertion', () => {
    const r = edit((t) => t.replace('a sequence of signals.\n{>>', 'a series of signals.\n{>>'));
    const c = only(r.changes);
    expect(c.kind).toBe('replace');
    const s = specsOf(r.plan.specs, c.id);
    expect(s.map((x) => x.t).sort()).toEqual(['inline', 'widget']);
    const ins = s.find((x) => x.t === 'inline')!;
    if (ins.t === 'inline') expect(r.doc.textBetween(ins.from, ins.to)).toBe('series');
  });

  it('whole new paragraph -> node decoration on the new block', () => {
    const r = edit((t) => t.replace('## Contribution', 'A brand new paragraph about trading.\n\n## Contribution'));
    const c = only(r.changes);
    const s = specsOf(r.plan.specs, c.id);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ t: 'node', cls: 'block-ins' });
    if (s[0].t !== 'node') return;
    const n = r.doc.nodeAt(s[0].from)!;
    expect(n.type.name).toBe('paragraph');
    expect(n.textContent).toBe('A brand new paragraph about trading.');
  });

  it('whole deleted paragraph -> block widget between nodes', () => {
    const r = edit((t) => t.replace('Summary statistics are in @tbl-farms.\n\n', ''));
    const c = only(r.changes);
    const s = specsOf(r.plan.specs, c.id);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ t: 'widget', block: true });
    if (s[0].t !== 'widget') return;
    expect(s[0].text).toBe('Summary statistics are in @tbl-farms.');
    // Placed at a top-level boundary.
    expect(r.doc.resolve(s[0].pos).depth).toBe(0);
  });

  it('edit inside a table -> marked inside the edited cell', () => {
    const r = edit((t) => t.replace('|  184.2 |', '|  185.0 |'));
    expect(r.changes.length).toBeGreaterThan(0);
    const s = r.plan.specs;
    expect(s.length).toBeGreaterThan(0);
    for (const x of s) {
      const pos = x.t === 'inline' || x.t === 'node' ? x.from : x.pos;
      const $p = r.doc.resolve(pos);
      const names = Array.from({ length: $p.depth + 1 }, (_v, d) => $p.node(d).type.name);
      expect(names).toContain('tableCell');
      expect($p.node(names.indexOf('tableCell')).textContent).toBe('185.0');
    }
  });

  it('edit inside inline math or a citation -> that atom is marked modified', () => {
    const r = edit((t) => t.replace('Let $A_{it}$ be', 'Let $S_{it}$ be').replace('July and October [@ndwa2024]', 'July and October [@ndwa2024; @brennan2022]'));
    expect(r.changes).toHaveLength(2);
    const names = r.plan.specs.map((x) => {
      expect(x).toMatchObject({ t: 'node', cls: 'modified' });
      return x.t === 'node' ? r.doc.nodeAt(x.from)!.type.name : '';
    });
    expect(names.sort()).toEqual(['cite', 'mathInline']);
  });

  it('front matter changes are reported as hidden, not placed', () => {
    const r = edit((t) => t.replace('Draft for internal review.', 'Draft for external review.'));
    const c = only(r.changes);
    expect(specsOf(r.plan.specs, c.id)).toHaveLength(0);
    expect(r.plan.hidden.get(c.id)).toMatch(/front matter/);
  });

  it('formatting-only change -> marker', () => {
    const r = edit((t) => t.replace('Growers must decide how much area', 'Growers must decide how *much* area'));
    expect(r.changes.length).toBeGreaterThan(0);
    const kinds = r.changes.flatMap((c) => specsOf(r.plan.specs, c.id).map((x) => x.t));
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds.every((k) => k === 'marker' || k === 'widget')).toBe(true);
  });

  it('anchors give a document-order position per placed change', () => {
    const r = edit((t) => t.replace('sow well before', 'sow before').replace('Timing matters.', 'Timing really matters.'));
    const pos = r.changes.map((c) => r.plan.anchors.get(c.id)!);
    expect(pos.every((p) => typeof p === 'number')).toBe(true);
    expect(pos[0]).toBeLessThan(pos[1]);
  });
});

describe('planAuthorship', () => {
  it('tints AI-written words with the AI kind', () => {
    const r = edit((t) => t.replace('Timing matters.', 'Timing matters a great deal.'));
    const specs = planAuthorship(r.map, r.authorship);
    const ai = specs.filter((s) => s.kind === 'ai');
    expect(ai).toHaveLength(1);
    expect(r.doc.textBetween(ai[0].from, ai[0].to).trim()).toBe('a great deal');
    expect(specs.some((s) => s.kind === 'human')).toBe(true);
  });
});

describe('cleanMarkdown', () => {
  it('strips emphasis, headings, comments and attributes', () => {
    expect(cleanMarkdown('the *timing* of **it**')).toBe('the timing of it');
    expect(cleanMarkdown('## Contribution {#sec-contribution}\n\nOur text.\n\n', true)).toBe('Contribution\nOur text.');
    expect(cleanMarkdown('{==x==}{>>@neal #c1: hi<<} y')).toBe('x y');
    expect(cleanMarkdown('see [the site](http://x.org)')).toBe('see the site');
  });
});
