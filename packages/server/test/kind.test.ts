import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { recentCard } from '../src/gallery.js';
import { listTemplates } from '../src/template.js';
import { ThumbService } from '../src/thumbs.js';
import { rmDir, tmpDir } from './helpers.js';

const dirs: string[] = [];
const dir = async () => (dirs.push(await tmpDir('qw-kind-')), dirs[dirs.length - 1]);
afterAll(async () => {
  for (const d of dirs) await rmDir(d);
});

describe('document and slide deck kinds', () => {
  it('lists bundled templates with their kind', async () => {
    const list = await listTemplates(await dir());
    expect(list[0]?.name).toBe('article');
    expect(list[1]?.name).toBe('slides');
    for (const s of ['slides', 'talk', 'talk-dark', 'talk-field', 'talk-executive', 'talk-academic', 'talk-studio']) expect(list.find((t) => t.name === s)?.kind, s).toBe('slides');
    expect(list.find((t) => t.name === 'report')?.kind).toBe('document');
    expect(list.find((t) => t.name === 'official-report')?.kind).toBe('document');
  });

  it('marks a recent document a deck by its first format or its template', async () => {
    const [home, d] = [await dir(), await dir()];
    const thumbs = new ThumbService(path.join(home, 'thumbs'));
    const card = async (name: string, front: string) => {
      const p = path.join(d, name);
      await fs.writeFile(p, `---\n${front}\n---\n\nText.\n`);
      return (await recentCard({ path: p, name, openedAt: new Date().toISOString() } as never, thumbs))?.kind;
    };
    expect(await card('a.qmd', 'title: A\nformat: revealjs')).toBe('slides');
    expect(await card('b.qmd', 'title: B\nformat:\n  pptx: default')).toBe('slides');
    expect(await card('c.qmd', 'title: C\nformat:\n  talk-revealjs: default')).toBe('slides');
    expect(await card('d.qmd', 'title: D\nformat:\n  docx: default\n  revealjs: default')).toBe('document');
    expect(await card('e.qmd', 'title: E')).toBe('document');
    // A project's own deck format (the Slides filter used to miss these), and string / list forms of `format`.
    expect(await card('f.qmd', 'title: F\nformat:\n  qwrite-revealjs: default')).toBe('slides');
    expect(await card('g.qmd', 'title: G\nformat: [pptx, docx]')).toBe('slides');
    expect(await card('h.qmd', 'title: H\nformat:\n  - revealjs')).toBe('slides');
  });
});
