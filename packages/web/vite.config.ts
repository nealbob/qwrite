import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const coreTypes = fileURLToPath(new URL('../core/src/types.ts', import.meta.url));
const target = 'http://127.0.0.1:4777';

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: [{ find: /^@qwrite\/core\/types$/, replacement: coreTypes }],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': target,
      '/files': target,
      '/exports': target,
      '/mcp': target,
      '/ws': { target, ws: true },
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
