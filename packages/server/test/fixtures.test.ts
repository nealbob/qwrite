import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DocService } from '../src/doc.js';
import { makeRepo, rmDir } from './helpers.js';

const FIXTURES = path.resolve(import.meta.dirname, '../../../fixtures');
const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmDir(dirs.pop()!);
});

let files: string[] = [];
try {
  files = (await fs.readdir(FIXTURES)).filter((f) => f.endsWith('.qmd') && !f.startsWith('_'));
} catch {
  /* none yet */
}

describe('fixtures', () => {
  for (const f of files) {
    it(`${f}: loads, and an all-keep save is byte-identical`, async () => {
      const text = await fs.readFile(path.join(FIXTURES, f), 'utf8');
      const { dir, docPath } = await makeRepo({ doc: text, bib: null });
      dirs.push(dir);
      const svc = await DocService.open(docPath, { watch: false });
      try {
        const doc = await svc.load();
        expect(doc.blocks.map((b) => b.source).join('')).toBe(text.replace(/\r\n/g, '\n'));
        const locked = doc.blocks.filter((b) => b.ast === null).length;
        console.log(`${f}: ${doc.blocks.length} blocks, ${locked} locked`);
        const before = await fs.readFile(docPath);
        await svc.saveBlocks({ baseVersion: doc.version, items: doc.blocks.map((b) => ({ keep: b.id })) });
        expect(Buffer.compare(await fs.readFile(docPath), before)).toBe(0);
      } finally {
        await svc.close();
      }
    });
  }
  it('has at least a placeholder', () => expect(true).toBe(true));
});
