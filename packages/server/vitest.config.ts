import { defineConfig } from 'vitest/config';
import os from 'node:os';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: { '@qwrite/core': path.resolve(__dirname, '../core/src/index.ts') },
  },
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    pool: 'forks',
    // Never read the developer's own ~/.qwrite (profile name, templates, recent documents).
    env: { QWRITE_HOME: path.join(os.tmpdir(), 'qwrite-test-home'), QWRITE_OS_NAME: '' },
  },
});
