/**
 * Writes `packages/server/dist/build-config.json` with the selected AI runner build mode.
 *
 * Controlled by `QWRITE_AI_MODE=cli|api` (defaults to `cli`).
 * Bundled into desktop builds via `packages/desktop/scripts/stage.mjs`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const raw = (process.env.QWRITE_AI_MODE ?? 'cli').trim().toLowerCase();
if (raw !== 'cli' && raw !== 'api') {
  console.error(`Invalid QWRITE_AI_MODE="${raw}". Expected "cli" or "api".`);
  process.exit(1);
}

const distDir = path.join(root, 'packages', 'server', 'dist');
fs.mkdirSync(distDir, { recursive: true });
const outFile = path.join(distDir, 'build-config.json');
fs.writeFileSync(outFile, JSON.stringify({ aiMode: raw }, null, 2) + '\n', 'utf8');
console.log(`[qwrite] build AI mode: ${raw} -> ${path.relative(root, outFile)}`);
