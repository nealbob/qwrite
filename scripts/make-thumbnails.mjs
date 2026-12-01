// Makes the bundled templates' gallery pictures (templates/<name>/thumbnail.png): each starter document
// rendered with Typst, first page. Needs Quarto and a built server (npm run build).
//
//   node scripts/make-thumbnails.mjs            every bundled template with a starter
//   node scripts/make-thumbnails.mjs report cv  only these
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { BUNDLED_DIR, makeTemplateThumbnail, STARTER_FILE } = await import(pathToFileURL(path.join(root, 'packages/server/dist/template.js')).href);

const asked = process.argv.slice(2);
const names = asked.length ? asked : fs.readdirSync(BUNDLED_DIR).filter((n) => fs.existsSync(path.join(BUNDLED_DIR, n, STARTER_FILE)));
// My templates are not looked at: a bundled template's picture comes from the bundled starter only.
const libDir = path.join(root, 'scripts', '.no-library');
let failed = 0;
for (const name of names) {
  const t0 = Date.now();
  try {
    const out = await makeTemplateThumbnail(name, path.join(BUNDLED_DIR, name), { libDir });
    console.log(`${name}: ${path.relative(root, out)} (${Math.round(fs.statSync(out).size / 1024)} KB, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (e) {
    failed++;
    console.error(`${name}: ${e.message}`);
  }
}
process.exit(failed ? 1 : 0);
