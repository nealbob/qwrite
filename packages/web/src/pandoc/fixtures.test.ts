import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { blockToPM, pmToBlocks } from './blocks';
import { normalize, pandoc, schema } from './testutil';

/** Forced round trip of every block of the repo's fixture documents. */
const dir = join(__dirname, '../../../../fixtures');
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.qmd')) : [];

describe.skipIf(!files.length)('fixtures round-trip', () => {
  for (const f of files) {
    it(f, () => {
      const blocks = pandoc(readFileSync(join(dir, f), 'utf8'));
      for (const b of blocks) {
        const n = blockToPM(b, schema);
        n.check();
        expect(normalize(pmToBlocks(n))).toEqual([normalize(b)]);
      }
    });
  }
});
