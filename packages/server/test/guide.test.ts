import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUNDLED_GUIDE_DIR, GUIDE_FILENAME, prepareGuideCopy } from '../src/guide.js';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { rmDir, tmpDir } from './helpers.js';

const dirs: string[] = [];
const apps: QwriteApp[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

describe('Getting Started guide', () => {
  it('prepares a clean git-backed copy without .qwrite or unused large assets', async () => {
    const dest = await tmpDir('qwrite-guide-copy-');
    dirs.push(dest);
    const guidePath = await prepareGuideCopy(dest, BUNDLED_GUIDE_DIR);
    expect(guidePath).toBe(path.join(dest, GUIDE_FILENAME));
    expect(fsSync.existsSync(guidePath)).toBe(true);
    expect(fsSync.existsSync(path.join(dest, 'references.bib'))).toBe(true);
    expect(fsSync.existsSync(path.join(dest, 'assets', 'visual_source.gif'))).toBe(true);
    expect(fsSync.existsSync(path.join(dest, 'assets', 'pivotal_lab_animation2.gif'))).toBe(false);
    expect(fsSync.existsSync(path.join(dest, '_extensions', 'article', '_extension.yml'))).toBe(true);
    expect(fsSync.existsSync(path.join(dest, '.qwrite'))).toBe(false);
    expect(fsSync.existsSync(path.join(dest, '.git'))).toBe(true);
  });

  it('POST /api/fs/guide opens a fresh copy with a seeded sample tracked change and resets cleanly', async () => {
    const dataDir = await tmpDir('qwrite-guide-app-');
    dirs.push(dataDir);
    const app = await createQwriteApp(null, { home: dataDir, watch: false });
    apps.push(app);
    const port = await app.listen(0);
    const call = async (method: string, url: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${port}${url}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, json: (await r.json()) as any };
    };

    const res = await call('POST', '/api/fs/guide', { fresh: true });
    expect(res.status).toBe(200);
    expect(res.json.path).toBe(path.join(dataDir, '.qwrite', 'guide', GUIDE_FILENAME));

    // Images inside ~/.qwrite/guide/assets/ must be served (not blocked by .qwrite in the parent path),
    // while dotfiles inside the document folder remain blocked.
    const png = await fetch(`http://127.0.0.1:${port}/files/assets/qwrite.png`);
    expect(png.status).toBe(200);
    const gif = await fetch(`http://127.0.0.1:${port}/files/assets/visual_source.gif`);
    expect(gif.status).toBe(200);
    const hidden = await fetch(`http://127.0.0.1:${port}/files/.git/HEAD`);
    expect(hidden.status).toBe(403);

    const ch = await call('GET', '/api/changes');
    expect(ch.status).toBe(200);
    expect(ch.json.changes.length).toBeGreaterThanOrEqual(1);
    expect(ch.json.changes[0].author).toBe('Claude');

    // Edit the copy, then request a fresh copy again while it is open.
    await fs.appendFile(res.json.path, '\nUser scratch note.\n', 'utf8');
    const reset = await call('POST', '/api/fs/guide', { fresh: true });
    expect(reset.status).toBe(200);
    const text = await fs.readFile(res.json.path, 'utf8');
    expect(text).not.toContain('User scratch note.');
  }, 30_000);
});
