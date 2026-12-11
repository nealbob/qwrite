import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';

const coreTypes = fileURLToPath(new URL('../core/src/types.ts', import.meta.url));
// Core is pure TypeScript (with .js import specifiers): bundle it from source.
const coreIndex = fileURLToPath(new URL('../core/src/index.ts', import.meta.url));
// The spelling dictionary's .aff/.dic (its package exports only a Node loader).
const dictDir = dirname(createRequire(import.meta.url).resolve('dictionary-en-au')).replace(/\\/g, '/');
const target = `http://127.0.0.1:${process.env.QWRITE_PORT || 4777}`;

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@qwrite\/core\/types$/, replacement: coreTypes },
      { find: /^@qwrite\/core$/, replacement: coreIndex },
      { find: /^qw-dict\/(.*)$/, replacement: `${dictDir}/$1` },
    ],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target, headers: { origin: target } },
      '/files': { target, headers: { origin: target } },
      '/files-outside': { target, headers: { origin: target } },
      '/exports': { target, headers: { origin: target } },
      '/mcp': { target, headers: { origin: target } },
      '/ws': { target, ws: true, headers: { origin: target } },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 30000,
  },
});
