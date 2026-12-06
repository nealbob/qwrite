import fsSync from 'node:fs';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const SAMPLE = `---
title: "Test doc"
author: Me   # keep this comment
bibliography: refs.bib
format:
  html:
    toc: true
---

# Intro

First paragraph with *emphasis* and a citation [@smith2020].
It wraps over two lines.

Second paragraph.[^1]

[^1]: A footnote.

- item one
- item two

\`\`\`{r}
x <- 1
\`\`\`

::: {.callout-note}
A note.
:::

Last paragraph here.
`;

export const BIB = `@article{smith2020,
  author = {Smith, Jane},
  title = {A Study of Things},
  journal = {Journal of Stuff},
  year = {2020}
}

% a comment that must survive
@book{doe2019,
  author = {Doe, John},
  title = {Braces {Everywhere}},
  publisher = {Pub},
  year = {2019}
}
`;

export async function tmpDir(prefix = 'qwrite-test-'): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function rmDir(dir: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    try {
      await fs.rm(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

/** A temp folder holding a git repo with a test identity and the sample document + bib. */
export async function makeRepo(opts: { doc?: string; bib?: string | null; init?: boolean } = {}) {
  const dir = await tmpDir();
  if (opts.init !== false) {
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 'Tester');
    git(dir, 'config', 'user.email', 'tester@example.com');
    git(dir, 'config', 'commit.gpgsign', 'false');
  }
  const docPath = path.join(dir, 'paper.qmd');
  await fs.writeFile(docPath, opts.doc ?? SAMPLE, 'utf8');
  if (opts.bib !== null) await fs.writeFile(path.join(dir, 'refs.bib'), opts.bib ?? BIB, 'utf8');
  return { dir, docPath };
}

/** Write the document's history mode into `.qwrite/settings.json` before it is opened. */
export async function setMode(dir: string, mode: 'side' | 'direct', file = 'paper.qmd'): Promise<void> {
  await fs.mkdir(path.join(dir, '.qwrite'), { recursive: true });
  await fs.writeFile(path.join(dir, '.qwrite', 'settings.json'), JSON.stringify({ documents: { [file]: { historyMode: mode } } }), 'utf8');
}

/** The ref holding qwrite's newest version: the side-history work ref of the current branch, else HEAD. */
export function tipRef(dir: string): string {
  const refs = git(dir, 'for-each-ref', '--format=%(refname)', 'refs/qwrite/work/').split('\n').map((s) => s.trim()).filter(Boolean);
  if (!refs.length) return 'HEAD';
  let branch = '';
  try {
    branch = git(dir, 'symbolic-ref', '--short', '-q', 'HEAD').trim();
  } catch {
    /* detached */
  }
  const key = branch ? branch.replace(/%/g, '%25').replace(/\//g, '%2F') : '_detached';
  return refs.find((r) => r.endsWith(`/${key}`)) ?? refs[0];
}

/** `git log -1 --format=<fmt>` of qwrite's newest version (side or direct). */
export function lastVersion(dir: string, fmt: string): string {
  return git(dir, 'log', '-1', `--format=${fmt}`, tipRef(dir));
}

/** Number of versions qwrite has recorded (commits reachable from the tip). */
export function versionCount(dir: string): number {
  return Number(git(dir, 'rev-list', '--count', tipRef(dir)).trim());
}

export const MODES = ['side', 'direct'] as const;

/** The baseline ref that goes with tipRef(dir). */
export function baselineRefOf(dir: string, file = 'paper.qmd'): string {
  const t = tipRef(dir);
  return t === 'HEAD' ? `refs/qwrite/reviewed/${file}` : t.replace('refs/qwrite/work/', 'refs/qwrite/base/');
}

/**
 * The bundled templates plus test fixtures of two that are no longer bundled (jqas, article: they live in
 * My templates now), in one folder, so tests can still start from them.
 */
export const BUNDLED_DIR: string = (() => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out = fsSync.mkdtempSync(path.join(os.tmpdir(), 'qw-bundled-'));
  fsSync.cpSync(path.resolve(here, '..', '..', '..', 'templates'), out, { recursive: true });
  fsSync.cpSync(path.join(here, 'fixtures', 'templates'), out, { recursive: true });
  return out;
})();
