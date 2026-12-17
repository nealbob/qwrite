// Builds packages/desktop/stage/: the app folder electron-builder packs (its "two package.json"
// layout). It mirrors the repository's layout (packages/server/dist, packages/web/dist, templates/)
// so the server's own relative paths (DEFAULT_WEB_DIST, BUNDLED_DIR, buildStamp) work unchanged.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(desktop, '..', '..');
const stage = path.join(desktop, 'stage');

const aiModeArg = process.argv.includes('--api') ? 'api' : process.argv.includes('--cli') ? 'cli' : undefined;
const buildEnv = aiModeArg ? { ...process.env, QWRITE_AI_MODE: aiModeArg } : process.env;
if (!process.argv.includes('--no-build')) execSync('npm run build', { cwd: repo, stdio: 'inherit', env: buildEnv });

// Keep stage/node_modules between runs (slow to install); replace everything else.
fs.mkdirSync(stage, { recursive: true });
for (const n of fs.readdirSync(stage)) if (n !== 'node_modules' && n !== 'package-lock.json') fs.rmSync(path.join(stage, n), { recursive: true, force: true });

const notTest = (src) => !/\.test\.(js|d\.ts|js\.map)$/.test(src);
const copy = (from, to, filter = () => true) => fs.cpSync(path.join(repo, from), path.join(stage, to ?? from), { recursive: true, filter });
copy('packages/server/dist', undefined, notTest);
copy('packages/server/package.json');
copy('packages/web/dist');
copy('packages/core/dist', undefined, notTest);
copy('packages/core/package.json');
copy('templates');
copy('docs/guide', 'docs/guide', (src) => !/[\\/](?:\.qwrite|\.git|pivotal_lab_animation2\.gif)(?:[\\/]|$)/.test(src));
for (const f of fs.readdirSync(path.join(desktop, 'src'))) fs.cpSync(path.join(desktop, 'src', f), path.join(stage, f));

const server = JSON.parse(fs.readFileSync(path.join(repo, 'packages/server/package.json'), 'utf8'));
const desk = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'));
const deps = { ...server.dependencies, '@qwrite/core': 'file:packages/core' };
fs.writeFileSync(
  path.join(stage, 'package.json'),
  JSON.stringify({ name: 'qwrite', productName: 'QWrite', version: desk.version, description: 'QWrite', license: 'MIT', type: 'module', main: 'main.mjs', dependencies: deps }, null, 2),
);
// --install-links: copy @qwrite/core instead of a symlink, so the packed app holds it. npm does not copy it
// again while its version number stays the same, so the kept node_modules would hold an old build of core
// (the server then fails to start on a missing export): drop it first.
fs.rmSync(path.join(stage, 'node_modules', '@qwrite'), { recursive: true, force: true });
execSync('npm install --omit=dev --install-links --no-audit --no-fund', { cwd: stage, stdio: 'inherit' });
console.log(`staged ${stage}`);
