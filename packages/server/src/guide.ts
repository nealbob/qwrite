/**
 * Bundled Getting Started guide: copies a fresh editable demo folder into the user's
 * QWrite data directory (so the bundled guide stays pristine) and seeds a sample AI
 * tracked change so first-time users can immediately try Accept/Reject and Review views.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DocService } from './doc.js';
import { HttpError, run } from './util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** Bundled guide folder shipped with QWrite (repository's docs/guide/). */
export const BUNDLED_GUIDE_DIR = path.resolve(here, '..', '..', '..', 'docs', 'guide');
export const GUIDE_FILENAME = 'qwrite-guide.qmd';

const GUIDE_ENTRIES = ['qwrite-guide.qmd', 'references.bib', 'assets', '_extensions'] as const;
const SKIP_ASSETS = new Set(['pivotal_lab_animation2.gif']);

/**
 * Create a fresh editable copy of the bundled Getting Started guide in `destDir`
 * with its own clean git repository. Returns the absolute path to `qwrite-guide.qmd`.
 */
export async function prepareGuideCopy(destDir: string, sourceDir = BUNDLED_GUIDE_DIR): Promise<string> {
  const srcFile = path.join(sourceDir, GUIDE_FILENAME);
  if (!fsSync.existsSync(srcFile)) {
    throw new HttpError(404, 'Getting Started guide was not found in this QWrite installation.');
  }

  await fs.rm(destDir, { recursive: true, force: true });
  await fs.mkdir(destDir, { recursive: true });

  for (const name of GUIDE_ENTRIES) {
    const from = path.join(sourceDir, name);
    if (!fsSync.existsSync(from)) continue;
    const to = path.join(destDir, name);
    await fs.cp(from, to, {
      recursive: true,
      filter: (src) => {
        const base = path.basename(src);
        if (base === '.qwrite' || base === '.git') return false;
        if (name === 'assets' && SKIP_ASSETS.has(base)) return false;
        return true;
      },
    });
  }

  // Initialise a clean git repository so tracked changes, Commit, and Sync work out of the box
  // even on machines where git user.name / user.email have never been configured.
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'QWrite',
    GIT_AUTHOR_EMAIL: 'qwrite@local',
    GIT_COMMITTER_NAME: 'QWrite',
    GIT_COMMITTER_EMAIL: 'qwrite@local',
  };
  await run('git', ['init', '-q'], { cwd: destDir, env });
  await run('git', ['add', '.'], { cwd: destDir, env });
  await run('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Getting Started with QWrite'], { cwd: destDir, env });

  return path.join(destDir, GUIDE_FILENAME);
}

/**
 * Seed one small sample AI tracked change in Section 5 (Collaboration) on a freshly opened guide
 * copy so the user immediately sees how Track Changes and Accept/Reject work in the right pane.
 */
export async function seedGuideDemo(doc: DocService): Promise<void> {
  const text = await doc.currentText();
  const target = "QWrite is designed so multiple people—and multiple AI assistants—can edit the same `.qmd` file without stepping on each other's toes.";
  const replacement = "QWrite is designed so multiple people—and multiple AI assistants—can co-edit the same `.qmd` file without getting in each other's way.";
  if (!text.includes(target)) return;
  await doc.writeAs(text.replace(target, replacement), {
    actor: doc.aiActor('Claude'),
    message: 'Tighten wording in Collaboration section (sample tracked change)',
    source: 'mcp',
  });
}
