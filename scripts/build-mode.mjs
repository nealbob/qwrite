/**
 * Cross-platform helper to run `npm run build` with `QWRITE_AI_MODE=cli|api`.
 * Usage: node scripts/build-mode.mjs [cli|api]
 */
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = (process.argv[2] ?? 'cli').trim().toLowerCase();
if (mode !== 'cli' && mode !== 'api') {
  console.error(`Usage: node scripts/build-mode.mjs <cli|api> (got "${mode}")`);
  process.exit(1);
}

execSync('npm run build', {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, QWRITE_AI_MODE: mode },
});
