import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { openInApp, probe, quitApp } from '../src/launch.js';
import { makeRepo, rmDir, tmpDir } from './helpers.js';

const apps: QwriteApp[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function start() {
  const home = await tmpDir('qwrite-home-');
  const r = await makeRepo();
  dirs.push(home, r.dir);
  const qw = await createQwriteApp(null, { watch: false, webDist: path.join(r.dir, 'no-dist'), home });
  apps.push(qw);
  return { qw, port: await qw.listen(0), docPath: r.docPath };
}

describe('single instance', () => {
  it('probe finds a running app and its document; nothing on a free port', async () => {
    const { qw, port, docPath } = await start();
    expect(await probe(port)).toMatchObject({ app: 'qwrite', pid: process.pid, document: null, viewers: 0 });
    await openInApp(port, docPath);
    expect((await probe(port))?.document).toBe(docPath);
    await qw.close();
    apps.pop();
    expect(await probe(port, 500)).toBeNull();
  });

  it('quit calls onQuit, and is refused when the app cannot be stopped', async () => {
    const { qw, port } = await start();
    await expect(quitApp(port)).rejects.toThrow(/cannot be stopped/);
    let quit = 0;
    qw.onQuit = () => quit++;
    await quitApp(port);
    await new Promise((r) => setTimeout(r, 120));
    expect(quit).toBe(1);
  });
});
