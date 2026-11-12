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
