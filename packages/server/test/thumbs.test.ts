import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { listTemplates, prepareFromTemplate } from '../src/template.js';
import { ThumbService, withoutCode } from '../src/thumbs.js';
import { rmDir, tmpDir } from './helpers.js';

const dirs: string[] = [];
const dir = async () => (dirs.push(await tmpDir('qw-thumbs-')), dirs[dirs.length - 1]);
afterAll(async () => {
  for (const d of dirs) await rmDir(d);
});

describe('thumbnails', () => {
  it('never run code: blocks that run are left out, shown ones stay', () => {
    const t = withoutCode('---\ntitle: T\njupyter: python3\n---\n\nA `r 1+1` and `{python} x`.\n\n```{python}\nprint(1)\n```\n\n```python\nshown\n```\n\nEnd.\n');
    expect(t).toBe('---\ntitle: T\n---\n\nA … and ….\n\n\n```python\nshown\n```\n\nEnd.\n');
  });

  it("draw a document's first page, once, outside its folder; an old one shows until the new one is ready", async () => {
    const [home, d] = [await dir(), await dir()];
    const doc = path.join(d, 'a.qmd');
    await fs.writeFile(doc, '---\ntitle: T\n---\n\nText. See @sec-x.\n\n# X {#sec-x}\n\n```{python}\nraise Exception()\n```\n');
    const s = new ThumbService(path.join(home, 'thumbs'));
    const ready = async () => {
      for (;;) {
        const t = s.document(doc, {}, true);
        if (!t.pending) return t.file;
        await new Promise((r) => setTimeout(r, 200));
      }
    };
    expect(s.document(doc, {}, false)).toEqual({ file: null, pending: false });
    const first = await ready();
    expect((await fs.readFile(first!)).subarray(1, 4).toString()).toBe('PNG');
    expect(fsSync.readdirSync(d)).toEqual(['a.qmd']);
    await fs.appendFile(doc, '\nMore.\n');
    expect(s.document(doc, {}, true)).toEqual({ file: first, pending: true });
    expect(await ready()).not.toBe(first);
    expect(fsSync.existsSync(first!)).toBe(false);
    s.close();
  }, 120_000);
});
