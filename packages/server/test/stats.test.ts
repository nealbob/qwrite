/**
 * GET /api/stats: document measures and contribution over the whole history (real git).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { hashText } from '@qwrite/core';
import { DocService } from '../src/doc.js';
import { ReviewService } from '../src/review.js';
import { StatsService } from '../src/stats.js';
import { git, makeRepo, rmDir, setMode, MODES } from './helpers.js';

const DOC = `---
title: "Water markets"
abstract: "A short abstract."
---

# Introduction

The river runs dry in summer. Farmers sell water to towns.

# Results

Prices rise in drought years.
`;

const open: DocService[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

describe.each(MODES)('stats (%s history)', (mode) => {
  it('credits the whole history, by section, with review outcomes', async () => {
    const r = await makeRepo({ doc: DOC, bib: null });
    dirs.push(r.dir);
    await setMode(r.dir, mode);
    git(r.dir, 'add', 'paper.qmd');
    git(r.dir, 'commit', '-q', '-m', 'initial');
    const svc = await DocService.open(r.docPath, { watch: false });
    open.push(svc);
    const review = new ReviewService(svc);
    const stats = new StatsService(svc, review);
    const text = () => svc.currentText();
    await svc.writeAs((await text()).replace('dry', 'low'), { actor: svc.aiActor('Claude'), message: 'Polish', source: 'mcp' });
    await svc.writeAs((await text()).replace('drought years.', 'drought years. Trade then falls sharply.'), {
      actor: svc.aiActor('Claude'),
      message: 'Add',
      source: 'mcp',
    });
    // The reviewer accepts everything; the human then trims a word.
    await review.acceptAll();
    const t = await text();
    await svc.saveText({ baseVersion: hashText(t), text: t.replace(' sharply', '') });

    const s = await stats.stats();
    expect(s.doc.wordsIn.body).toBe(19);
    expect(s.doc.sections.map((x) => x.title)).toEqual(['Introduction', 'Results']);
    const me = s.authors.find((a) => a.self)!;
    const claude = s.authors.find((a) => a.name === 'Claude')!;
    expect(claude.kind).toBe('ai');
    expect(claude.finalWords).toBe(4); // low, Trade then falls
    expect(claude.accepted).toBeGreaterThan(0);
    expect(me.deletedWords).toBe(1);
    const ci = s.authors.indexOf(claude);
    expect(s.sectionWords[0][ci]).toBe(1);
    expect(s.sectionWords[1][ci]).toBe(3);
    expect(s.map.some((row) => row.label === 'Introduction')).toBe(true);
    expect(s.history!.versions).toBeGreaterThanOrEqual(4);
    // cached, still fresh
    const again = await stats.stats();
    expect(again.authors).toEqual(s.authors);
  });
});
