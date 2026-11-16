import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AI_IDENTITY, GitService } from '../src/git.js';
import { git, makeRepo, rmDir, SAMPLE } from './helpers.js';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function setup(init = true) {
  const r = await makeRepo({ init });
  dirs.push(r.dir);
  const g = new GitService(r.docPath);
  await g.init();
  return { ...r, g };
}

describe('git service', () => {
  it('runs git init when the folder is not a repository and creates a baseline', async () => {
    const { dir, g } = await setup(false);
    expect((await fs.stat(path.join(dir, '.git'))).isDirectory()).toBe(true);
    expect(git(dir, 'log', '--format=%s')).toContain('Add paper.qmd');
    const base = await g.readBaseline();
    expect(base?.text).toBe(SAMPLE);
    expect(base?.head).toBe(await g.headSha());
    expect(git(dir, 'show-ref')).toContain('refs/qwrite/reviewed/paper.qmd');
    // The synthetic commit's tree holds only the document.
    expect(git(dir, 'ls-tree', '-r', '--name-only', base!.sha).trim()).toBe('paper.qmd');
    expect(git(dir, 'log', '-1', '--format=%B', base!.sha)).toContain(`Qwrite-Head: ${base!.head}`);
  });

  it('squashes consecutive human autosaves but never AI commits', async () => {
    const { dir, docPath, g } = await setup();
    const count = () => Number(git(dir, 'rev-list', '--count', 'HEAD').trim());
    const n0 = count();
    const human = g.human;
    await fs.writeFile(docPath, SAMPLE + 'one\n');
    await g.commitDoc({ author: human, message: 'Edit', autosave: true });
    expect(count()).toBe(n0 + 1); // HEAD was the baseline's head: must not be amended
    await fs.writeFile(docPath, SAMPLE + 'two\n');
    await g.commitDoc({ author: human, message: 'Edit', autosave: true });
    expect(count()).toBe(n0 + 1); // squashed
    await fs.writeFile(docPath, SAMPLE + 'two\nai1\n');
    await g.commitDoc({ author: AI_IDENTITY, message: 'first rationale' });
    await fs.writeFile(docPath, SAMPLE + 'two\nai1\nai2\n');
    await g.commitDoc({ author: AI_IDENTITY, message: 'second rationale' });
    expect(count()).toBe(n0 + 3);
    await fs.writeFile(docPath, SAMPLE + 'three\n');
    await g.commitDoc({ author: human, message: 'Edit', autosave: true });
    expect(count()).toBe(n0 + 4); // human after AI starts a new commit
    expect(git(dir, 'log', '-1', '--format=%B')).toContain('Qwrite-Autosave: true');
    expect(git(dir, 'log', '-3', '--format=%an')).toContain('Claude');
    // no change -> no commit
    expect(await g.commitDoc({ author: human, message: 'Edit', autosave: true })).toBeNull();
  });

  it('commits only the document, leaving other staged files alone', async () => {
    const { dir, docPath, g } = await setup();
    await fs.writeFile(path.join(dir, 'other.txt'), 'staged\n');
    git(dir, 'add', 'other.txt');
    await fs.writeFile(docPath, SAMPLE + 'x\n');
    await g.commitDoc({ author: AI_IDENTITY, message: 'doc only' });
    expect(git(dir, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe('paper.qmd');
    expect(git(dir, 'diff', '--cached', '--name-only').trim()).toBe('other.txt');
  });

  it('builds the version chain and falls back when history is rewritten', async () => {
    const { dir, docPath, g } = await setup();
    await fs.writeFile(docPath, SAMPLE + 'ai text\n');
    await g.commitDoc({ author: AI_IDENTITY, message: 'add ai text' });
    let chain = await g.versionChain(SAMPLE + 'ai text\n');
    expect(chain.fellBack).toBe(false);
    expect(chain.versions.map((v) => v.authorKind)).toEqual(['human', 'ai']);
    expect(chain.versions[1].message).toBe('add ai text');
    expect(chain.versions[1].author).toBe('Claude');

    // working tree dirty -> credited to the AI as an external edit
    chain = await g.versionChain(SAMPLE + 'ai text\nmore\n');
    expect(chain.versions.length).toBe(3);
    expect(chain.versions[2].authorKind).toBe('ai');

    // Rewrite history so Qwrite-Head is no longer an ancestor: the chain is rebuilt from the
    // commit that holds the baseline text (the rewritten root), not given up.
    git(dir, 'reset', '-q', '--hard', 'HEAD~1');
    git(dir, 'commit', '-q', '--amend', '--allow-empty', '-m', 'rewritten');
    const rewritten = git(dir, 'rev-parse', 'HEAD').trim();
    git(dir, '-c', 'user.name=Rebaser', '-c', 'user.email=rebaser@example.com', 'commit', '-q', '--allow-empty', '-m', 'unrelated');
    await fs.writeFile(docPath, SAMPLE + 'by a colleague\n');
    git(dir, '-c', 'user.name=Colleague', '-c', 'user.email=colleague@example.com', 'commit', '-q', '-am', 'colleague edit');
    chain = await g.versionChain(SAMPLE + 'by a colleague\n');
    expect(chain.fellBack).toBe(false);
    expect(chain.baseline.head).toBe(rewritten);
    expect(chain.versions.map((v) => [v.author, v.authorKind, v.self])).toEqual([
      ['Tester', 'human', true],
      ['Colleague', 'human', false],
    ]);

    // Nothing to recover from (the baseline text never existed in this history): the branch commit
    // holding the current text keeps its author rather than everything becoming the user's.
    await g.writeBaseline('Completely different.\n', 'f'.repeat(40));
    chain = await g.versionChain(SAMPLE + 'by a colleague\n');
    expect(chain.fellBack).toBe(true);
    expect(chain.versions.map((v) => [v.author, v.self])).toEqual([
      ['Tester', true],
      ['Colleague', false],
    ]);
  });
});
