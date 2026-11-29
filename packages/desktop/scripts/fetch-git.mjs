// Downloads dugite-native's git for each Windows architecture into vendor/git-<arch>, which
// electron-builder bundles as resources/git (extraResources "vendor/git-${arch}").
// Usage: node scripts/fetch-git.mjs [x64] [arm64]   (default: both)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dugite = path.join(desktop, 'node_modules', 'dugite');
const arches = process.argv.slice(2).length ? process.argv.slice(2) : ['x64', 'arm64'];

for (const arch of arches) {
  const dest = path.join(desktop, 'vendor', `git-${arch}`);
  if (fs.existsSync(path.join(dest, 'cmd', 'git.exe'))) {
    console.log(`git-${arch}: already there`);
    continue;
  }
  fs.rmSync(path.join(dugite, 'git'), { recursive: true, force: true });
  execFileSync(process.execPath, [path.join(dugite, 'script', 'download-git.js')], { cwd: dugite, stdio: 'inherit', env: { ...process.env, npm_config_arch: arch } });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(path.join(dugite, 'git'), dest);
  console.log(`git-${arch}: ${dest}`);
}
