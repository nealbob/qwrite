import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { makeRepo, rmDir, tmpDir } from './helpers.js';

const apps: QwriteApp[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function start() {
  const home = await tmpDir('qwrite-home-');
  dirs.push(home);
  const r = await makeRepo();
  dirs.push(r.dir);
  const qw = await createQwriteApp(r.docPath, { watch: true, webDist: path.join(r.dir, 'no-dist'), home });
  apps.push(qw);
  const port = await qw.listen(0);
  const events: any[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  ws.on('message', (m) => events.push(JSON.parse(String(m))));
  await new Promise((res) => ws.on('open', res));
  return { ...r, port, events, ws };
}
const until = async (f: () => boolean, ms = 8000) => {
  const t = Date.now();
  while (!f() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 50));
};

describe('document change events reach websocket clients', () => {
  it('direct write on disk', async () => {
    const { docPath, events, ws } = await start();
    const text = await fs.readFile(docPath, 'utf8');
    await fs.writeFile(docPath, text + '\nAdded by an agent.\n');
    await until(() => events.some((e) => e.type === 'doc-changed'));
    expect(events.some((e) => e.type === 'doc-changed' && e.source === 'external')).toBe(true);
    ws.close();
  });
  it('atomic replace (write temp + rename)', async () => {
    const { docPath, events, ws } = await start();
    const text = await fs.readFile(docPath, 'utf8');
    await fs.writeFile(docPath + '.tmp', text + '\nRenamed in.\n');
    await fs.rename(docPath + '.tmp', docPath);
    await until(() => events.some((e) => e.type === 'doc-changed'));
    expect(events.some((e) => e.type === 'doc-changed' && e.source === 'external')).toBe(true);
    ws.close();
  });
  it('MCP propose_edit', async () => {
    const { port, events, ws, docPath } = await start();
    const base = `http://127.0.0.1:${port}`;
    const text = await fs.readFile(docPath, 'utf8');
    const first = text.split('\n').find((l) => /^[A-Za-z]/.test(l))!;
    const res = await fetch(base + '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_edit', arguments: { find: first.slice(0, 12), replace: 'ZZZ replaced', rationale: 'test', occurrence: 1 } } }),
    });
    await res.text();
    await until(() => events.some((e) => e.type === 'doc-changed'), 3000);
    expect(events.some((e) => e.type === 'doc-changed')).toBe(true);
    ws.close();
  });
});
