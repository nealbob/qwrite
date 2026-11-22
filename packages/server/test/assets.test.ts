import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { referencedImages } from '../src/assets.js';
import { makeRepo, rmDir, tmpDir } from './helpers.js';

const apps: QwriteApp[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});
const until = async (f: () => boolean, ms = 8000) => {
  const t = Date.now();
  while (!f() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 50));
};

describe('referencedImages', () => {
  it('finds local images only', () => {
    const t = '![a](figures/a%20b.png){#fig-a}\n\n![b](https://x.org/b.png)\n\n<img src="c.png" />\n\n![d](</abs.png>)\n\n![e](e.png "title")';
    expect(referencedImages(t).sort()).toEqual(['c.png', 'e.png', 'figures/a b.png']);
  });
});

describe('asset-changed', () => {
  it('fires (debounced) when a referenced image is overwritten; /files revalidates', async () => {
    const home = await tmpDir('qwrite-home-');
    dirs.push(home);
    const r = await makeRepo({ doc: '---\ntitle: "t"\n---\n\n![Plot](figures/plot.png){#fig-p}\n\nText.\n', bib: null });
    dirs.push(r.dir);
    await fs.mkdir(path.join(r.dir, 'figures'));
    await fs.writeFile(path.join(r.dir, 'figures', 'plot.png'), 'one');
    const qw = await createQwriteApp(r.docPath, { watch: true, webDist: path.join(r.dir, 'no-dist'), home });
    apps.push(qw);
    const port = await qw.listen(0);
    const events: any[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.on('message', (m) => events.push(JSON.parse(String(m))));
    await new Promise((res) => ws.on('open', res));
    await new Promise((res) => setTimeout(res, 500)); // let the watcher register the file
    await fs.writeFile(path.join(r.dir, 'figures', 'plot.png'), 'two');
    await fs.writeFile(path.join(r.dir, 'figures', 'plot.png'), 'three');
    await until(() => events.some((e) => e.type === 'asset-changed'));
    await new Promise((res) => setTimeout(res, 600));
    const hits = events.filter((e) => e.type === 'asset-changed');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ path: 'figures/plot.png' });
    expect(typeof hits[0].mtime).toBe('number');
    const res = await fetch(`http://127.0.0.1:${port}/files/figures/plot.png`);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(await res.text()).toBe('three');
    ws.close();
  });
});
