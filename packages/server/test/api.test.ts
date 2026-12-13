import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createQwriteApp, safeResolve, type QwriteApp } from '../src/app.js';
import { buildTrackedMarkdown, parseRenderLog } from '../src/export.js';
import { extractSection } from '../src/mcp.js';
import { git, makeRepo, rmDir, SAMPLE, lastVersion, versionCount, tipRef } from './helpers.js';

const apps: QwriteApp[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function start(doc = SAMPLE) {
  const r = await makeRepo({ doc });
  dirs.push(r.dir);
  const qw = await createQwriteApp(r.docPath, { watch: false, webDist: path.join(r.dir, 'no-dist'), home: path.join(r.dir, 'home') });
  apps.push(qw);
  const port = await qw.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, json };
  };
  const mcpRaw = async (method: string, params: unknown = {}, headers: Record<string, string> = {}, url = '/mcp') => {
    const res = await fetch(base + url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return { json: (await res.json()) as any, session: res.headers.get('mcp-session-id') };
  };
  const mcp = async (method: string, params: unknown = {}, headers: Record<string, string> = {}, url = '/mcp') => (await mcpRaw(method, params, headers, url)).json;
  return { ...r, qw, base, port, call, mcp, mcpRaw };
}

describe('HTTP API', () => {
  it('serves the document and consistent JSON errors', async () => {
    const { call } = await start();
    const doc = await call('GET', '/api/doc');
    expect(doc.status).toBe(200);
    expect(doc.json.name).toBe('paper.qmd');
    expect((await call('PUT', '/api/doc/text', { baseVersion: 'nope', text: 'x' })).status).toBe(409);
    const bad = await call('POST', '/api/comments', { body: 'x' });
    expect(bad.status).toBe(400);
    expect(typeof bad.json.error).toBe('string');
    expect((await call('GET', '/api/nothing')).status).toBe(404);
    expect((await call('POST', '/api/changes/zzz/accept')).status).toBe(404);
  });

  it('saves blocks and text, patches front matter, handles comments', async () => {
    const { call, docPath } = await start();
    let doc = (await call('GET', '/api/doc')).json;
    let r = await call('PUT', '/api/doc/blocks', { baseVersion: doc.version, items: doc.blocks.map((b: any) => ({ keep: b.id })) });
    expect(r.status).toBe(200);
    expect(r.json.merged).toBe(false);
    expect(await fs.readFile(docPath, 'utf8')).toBe(SAMPLE);

    r = await call('PATCH', '/api/doc/frontmatter', { baseVersion: r.json.doc.version, set: { lang: 'en' } });
    expect(r.json.doc.meta.lang).toBe('en');

    r = await call('POST', '/api/comments', { anchorText: 'Last paragraph', body: 'hmm', to: 'ai' });
    expect(r.status).toBe(200);
    const id = Object.keys(r.json.doc.threads)[0];
    r = await call('POST', `/api/comments/${id}/reply`, { body: 'ok' });
    expect(r.json.doc.threads[id].entries).toHaveLength(2);
    r = await call('POST', `/api/comments/${id}/resolve`);
    expect(Object.keys(r.json.doc.threads)).toHaveLength(0);

    const p = await call('POST', '/api/pandoc/parse', { markdown: 'Hello *world*' });
    expect(p.json.blocks[0].t).toBe('Para');
    const w = await call('POST', '/api/pandoc/write', { blocks: p.json.blocks });
    expect(w.json.markdown).toBe('Hello *world*\n');
  });

  it('exposes external edits as AI changes and supports accept/reject over HTTP', async () => {
    const { call, docPath, qw } = await start();
    await fs.writeFile(docPath, SAMPLE.replace('Last paragraph here.', 'Final paragraph here.'));
    await qw.ctx.doc.checkExternal();
    const ch = (await call('GET', '/api/changes')).json;
    expect(ch.changes.length).toBeGreaterThan(0);
    expect(ch.changes[0].authorKind).toBe('ai');
    const rej = await call('POST', `/api/changes/${ch.changes[0].id}/reject`);
    expect(rej.status).toBe(200);
    expect(rej.json.doc.text).not.toBe(SAMPLE.replace('Last paragraph here.', 'Final paragraph here.'));
    const all = await call('POST', '/api/changes/reject-all');
    expect(all.json.changes.changes).toHaveLength(0);
    expect(await fs.readFile(docPath, 'utf8')).toBe(SAMPLE);
    expect((await call('POST', '/api/changes/accept-all')).status).toBe(200);
  });

  it('bibliography endpoints', async () => {
    const { call } = await start();
    const list = await call('GET', '/api/bib');
    expect(list.json.entries.map((e: any) => e.id)).toContain('smith2020');
    let r = await call('POST', '/api/bib', { bibtex: '@misc{x1, title={X}, year={2001}}' });
    expect(r.json.entries.map((e: any) => e.id)).toContain('x1');
    r = await call('PUT', '/api/bib/x1', { bibtex: '@misc{x1, title={Y}, year={2002}}' });
    expect(r.status).toBe(200);
    r = await call('DELETE', '/api/bib/x1');
    expect(r.json.entries.map((e: any) => e.id)).not.toContain('x1');
    expect((await call('DELETE', '/api/bib/x1')).status).toBe(404);
    const c = await call('POST', '/api/citations/render', { cites: ['[@smith2020]'] });
    expect(c.json.rendered[0]).toMatch(/Smith/);
  });

  it('blocks path traversal and dot-files in /files and /exports', async () => {
    const { base, dir, port } = await start();
    await fs.mkdir(path.join(dir, 'figures'));
    await fs.writeFile(path.join(dir, 'figures', 'a.txt'), 'hello');
    await fs.writeFile(path.join(path.dirname(dir), 'qwrite-secret.txt'), 'secret');
    const ok = await fetch(`${base}/files/figures/a.txt`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('hello');
    // raw requests so the client does not normalise the path
    const raw = (p: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path: p }, (res) => {
            let body = '';
            res.on('data', (d) => (body += d));
            res.on('end', () => resolve({ status: res.statusCode!, body }));
          })
          .on('error', reject);
      });
    for (const p of ['/files/../qwrite-secret.txt', '/files/%2e%2e/qwrite-secret.txt', '/files/figures/..%2f..%2fqwrite-secret.txt', '/files/..%5cqwrite-secret.txt', '/files/.git/config', '/exports/..%2fqwrite-secret.txt', '/exports/paper.qmd']) {
      const r = await raw(p);
      expect(r.status, p).toBeGreaterThanOrEqual(400);
      expect(r.body, p).not.toContain('secret');
    }
    await fs.rm(path.join(path.dirname(dir), 'qwrite-secret.txt'), { force: true });
    expect(safeResolve(dir, '../x')).toBeNull();
    expect(safeResolve(dir, 'a/../../x')).toBeNull();
    expect(safeResolve(dir, '.git/HEAD')).toBeNull();
    expect(safeResolve(dir, 'figures/a.png')).toBe(path.join(dir, 'figures', 'a.png'));
  });

  it('rejects foreign Host, foreign Origin, and cross-port localhost Origin headers', async () => {
    const { port } = await start();
    const r = await new Promise<number>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/api/doc', headers: { Host: 'evil.example.com' } }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      }).on('error', reject);
    });
    expect(r).toBe(403);
    const o = await fetch(`http://127.0.0.1:${port}/api/doc`, { headers: { Origin: 'https://evil.example.com' } });
    expect(o.status).toBe(403);
    const otherPort = port === 9999 ? 9998 : 9999;
    const cross = await fetch(`http://127.0.0.1:${port}/api/doc`, { headers: { Origin: `http://127.0.0.1:${otherPort}` } });
    expect(cross.status).toBe(403);
    const same = await fetch(`http://127.0.0.1:${port}/api/doc`, { headers: { Origin: `http://127.0.0.1:${port}` } });
    expect(same.status).toBe(200);
  });

  it('restricts /files-outside to images referenced by the open document and blocks template path traversal', async () => {
    const docWithPic = `${SAMPLE}\n![Ref](../qwrite-ref.png)\n`;
    const { base, dir, call } = await start(docWithPic);
    const refFile = path.join(path.dirname(dir), 'qwrite-ref.png');
    const secretPdf = path.join(path.dirname(dir), 'qwrite-secret.pdf');
    await fs.writeFile(refFile, 'PNG');
    await fs.writeFile(secretPdf, 'SECRET');
    try {
      const ok = await fetch(`${base}/files-outside?path=${encodeURIComponent('../qwrite-ref.png')}`);
      expect(ok.status).toBe(200);
      const blocked = await fetch(`${base}/files-outside?path=${encodeURIComponent('../qwrite-secret.pdf')}`);
      expect(blocked.status).toBe(403);
      const trav = await call('GET', '/api/template/spec?name=..%2F..%2Fetc');
      expect(trav.status).toBe(400);
    } finally {
      await fs.rm(refFile, { force: true });
      await fs.rm(secretPdf, { force: true });
    }
  });

  it('serves a placeholder page when the UI is not built', async () => {
    const { base } = await start();
    const res = await fetch(base + '/');
    expect(await res.text()).toContain('not built');
  });
});

describe('MCP', () => {
  it('lists the tools and runs get_document / propose_edit / comments', async () => {
    const { mcp, dir } = await start();
    const list = await mcp('tools/list');
    const names = list.result.tools.map((t: any) => t.name).sort();
    expect(names).toEqual(
      [
        'add_comment', 'add_reference', 'check_render', 'create_document', 'get_document', 'get_history', 'get_memory', 'get_pending_changes', 'get_selection',
        'list_comments', 'list_references', 'propose_edit', 'propose_memory_update', 'read_linked_file', 'record_writing_samples', 'remove_reference', 'reply_comment', 'resolve_comment',
        'search_library', 'search_references', 'update_reference',
      ].sort(),
    );
    const call = (name: string, args: unknown) => mcp('tools/call', { name, arguments: args }, { 'X-Qwrite-Author': 'Claude' });

    const doc = await call('get_document', { section: 'Intro' });
    expect(doc.result.content[0].text).toContain('# Intro');
    expect(doc.result.content[0].text).not.toContain('title: "Test doc"');
    expect(doc.result.content[1].text).toContain('Pending tracked changes: 0');

    // ambiguous / missing find
    let r = await call('propose_edit', { find: 'paragraph', replace: 'para', rationale: 'x' });
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toContain('matches 3 times');
    r = await call('propose_edit', { find: 'Last paragrph here.', replace: 'x', rationale: 'x' });
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toContain('Near matches');

    r = await call('propose_edit', { find: 'Last paragraph here.', replace: 'Closing paragraph here.', rationale: 'Clearer ending' });
    expect(r.result.isError).toBeFalsy();
    expect(lastVersion(dir, '%an|%s')).toBe('Claude|Clearer ending\n');
    r = await call('propose_edit', { find: 'paragraph', replace: 'para', rationale: 'second', occurrence: 2 });
    expect(r.result.isError).toBeFalsy();

    const pending = JSON.parse((await call('get_pending_changes', {})).result.content[0].text);
    expect(pending.length).toBeGreaterThan(0);
    expect(pending[0].author).toBe('Claude');
    expect(pending.map((p: any) => p.rationale)).toContain('Clearer ending');

    r = await call('add_comment', { anchorText: 'Intro', body: 'Please check', to: 'neal' });
    expect(r.result.content[0].text).toContain('Comment added');
    const comments = JSON.parse((await call('list_comments', { to: 'neal' })).result.content[0].text);
    expect(comments).toHaveLength(1);
    expect(comments[0].entries[0].author).toBe('claude');
    expect(JSON.parse((await call('list_comments', { to: 'ai' })).result.content[0].text)).toHaveLength(0);
    await call('reply_comment', { id: comments[0].id, body: 'Done' });
    await call('resolve_comment', { id: comments[0].id });
    expect(JSON.parse((await call('list_comments', {})).result.content[0].text)).toHaveLength(0);

    const refs = JSON.parse((await call('list_references', {})).result.content[0].text);
    expect(refs.map((x: any) => x.key)).toContain('smith2020');
  });

  it('get_selection returns what the editor posted', async () => {
    const { mcp, call } = await start();
    await call('POST', '/api/selection', { text: 'hello', blockId: 'b1' });
    const r = await mcp('tools/call', { name: 'get_selection', arguments: {} });
    expect(JSON.parse(r.result.content[0].text).text).toBe('hello');
  });

  it('names the author after the MCP client (initialize clientInfo, per session), unless told otherwise', async () => {
    const { mcp, mcpRaw, dir, call } = await start();
    const init = (name: string, title?: string) =>
      mcpRaw('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name, version: '1.0', ...(title ? { title } : {}) } });
    const code = await init('claude-code');
    expect(code.json.result.serverInfo.name).toBe('qwrite');
    expect(code.json.result.instructions).toContain('propose_edit');
    expect(code.json.result.instructions).toContain('get_memory');
    expect(code.session).toMatch(/^[0-9a-f-]{36}$/);
    const cursor = await init('cursor-vscode');
    const other = await init('my-cool_agent');
    const edit = (session: string | null, find: string, replace: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}, url?: string) =>
      mcp('tools/call', { name: 'propose_edit', arguments: { find, replace, rationale: `edit ${replace}`, ...extra } }, { ...(session ? { 'mcp-session-id': session } : {}), ...headers }, url);
    const last = () => lastVersion(dir, '%an|%ae').trim();

    expect((await edit(code.session, 'Intro', 'Introduction')).result.isError).toBeFalsy();
    expect(last()).toBe('Claude Code|claude-code@qwrite.local');
    await edit(cursor.session, 'Second paragraph.', 'Second para.');
    expect(last()).toBe('Cursor|cursor@qwrite.local');
    await edit(other.session, 'Last paragraph here.', 'Last one.');
    expect(last()).toBe('My Cool Agent|my-cool-agent@qwrite.local');
    // explicit author argument > X-Qwrite-Author header / ?author= > session clientInfo > "AI"
    await edit(code.session, 'item one', 'item 1', { author: 'Gemini' });
    expect(last()).toBe('Gemini|gemini@qwrite.local');
    await edit(code.session, 'item two', 'item 2', {}, { 'X-Qwrite-Author': encodeURIComponent('Zoë Bot') });
    expect(last()).toBe('Zoë Bot|zo-bot@qwrite.local');
    await edit(null, 'A note.', 'A short note.', {}, {}, '/mcp?author=Copilot');
    expect(last()).toBe('Copilot|copilot@qwrite.local');
    await edit(null, 'x <- 1', 'x <- 2');
    expect(last()).toBe('AI|ai@qwrite.local');
    // a comment through MCP carries the client's handle; every one of them is a distinct author with its own colour
    await mcp('tools/call', { name: 'add_comment', arguments: { anchorText: 'emphasis', body: 'ok?' } }, { 'mcp-session-id': cursor.session! });
    const ch = (await call('GET', '/api/changes')).json;
    expect(ch.changes.map((c: any) => c.author)).toEqual(expect.arrayContaining(['Claude Code', 'Cursor', 'My Cool Agent', 'Gemini', 'Zoë Bot', 'Copilot', 'AI']));
    expect(ch.changes.every((c: any) => c.authorKind === 'ai')).toBe(true);
    expect(ch.authors[0]).toEqual({ name: 'Tester', kind: 'human', self: true, handle: 'tester', color: 'human', email: 'tester@example.com' });
    const colors = Object.fromEntries(ch.authors.slice(1).map((a: any) => [a.name, a.color]));
    // The text that was in the file when QWrite started: "Pre-existing", outside the palette.
    expect(colors).toEqual({ 'Pre-existing': 'prehistory', 'Claude Code': 'c0', Cursor: 'c1', 'My Cool Agent': 'c2', Gemini: 'c3', 'Zoë Bot': 'c4', Copilot: 'c5', AI: 'c6' });
    expect((await call('GET', '/api/doc')).json.text).toContain('{>>@cursor (');
  });

  it('the session survives a restart of the app (client names are remembered)', async () => {
    const { mcpRaw, qw, dir, docPath } = await start();
    const s = (await mcpRaw('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } })).session!;
    await qw.close();
    apps.pop();
    const qw2 = await createQwriteApp(docPath, { watch: false, webDist: path.join(dir, 'no-dist'), home: path.join(dir, 'home') });
    apps.push(qw2);
    const port = await qw2.listen(0);
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': s },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_edit', arguments: { find: 'Intro', replace: 'Start', rationale: 'r' } } }),
    });
    expect(((await res.json()) as any).result.isError).toBeFalsy();
    expect(lastVersion(dir, '%an').trim()).toBe('Claude');
  });
});

describe('client display names', () => {
  it('maps known MCP clients and title-cases the rest', async () => {
    const { clientDisplayName, requestAuthor } = await import('../src/mcp.js');
    expect(clientDisplayName({ name: 'claude-ai' })).toBe('Claude');
    expect(clientDisplayName({ name: 'Claude Desktop' })).toBe('Claude');
    expect(clientDisplayName({ name: 'claude-code' })).toBe('Claude Code');
    expect(clientDisplayName({ name: 'cursor-vscode' })).toBe('Cursor');
    expect(clientDisplayName({ name: 'gemini-cli-mcp-client' })).toBe('Gemini CLI');
    expect(clientDisplayName({ name: 'acme_writer-mcp-client' })).toBe('Acme Writer');
    expect(clientDisplayName({ name: 'x', title: 'Fancy Agent' })).toBe('Fancy Agent');
    expect(clientDisplayName({ name: 'qwrite-stdio-forwarder' })).toBeUndefined();
    expect(clientDisplayName({ name: 'mcp-remote' })).toBeUndefined();
    expect(clientDisplayName(undefined)).toBeUndefined();
    expect(requestAuthor(encodeURIComponent('Zoë'), undefined)).toBe('Zoë');
    expect(requestAuthor(undefined, '  Codex ')).toBe('Codex');
    expect(requestAuthor('', '')).toBeUndefined();
  });
});

describe('helpers', () => {
  it('extracts sections by heading text or id', () => {
    const md = '# A\n\nx\n\n## B {#sec-b}\n\ny\n\n```\n# not a heading\n```\n\n# C\n\nz\n';
    expect(extractSection(md, 'A')).toContain('## B');
    expect(extractSection(md, 'A')).not.toContain('# C');
    expect(extractSection(md, 'sec-b')).toBe('## B {#sec-b}\n\ny\n\n```\n# not a heading\n```\n');
    expect(extractSection(md, 'nope')).toBeNull();
  });

  it('builds tracked-change markup only inside prose (skipping code blocks and div fences)', () => {
    const cur = 'Hello brave world.\n\n```\ncode here\n```\n\n::: {.callout-note}\nInside div.\n```\ninner code\n```\n:::\n';
    const divFenceAt = cur.indexOf('callout-note');
    const divProseAt = cur.indexOf('Inside');
    const divCodeAt = cur.indexOf('inner code');
    const set = {
      baseText: 'Hello world.\n\n```\ncode\n```\n\n::: {.callout-tip}\nIn div.\n```\ncode\n```\n:::\n',
      curText: cur,
      changes: [
        { id: '1', kind: 'insert' as const, author: 'Claude', authorKind: 'ai' as const, baseStart: 6, baseEnd: 6, curStart: 6, curEnd: 12, deleted: '', inserted: 'brave ' },
        { id: '2', kind: 'insert' as const, author: 'Claude', authorKind: 'ai' as const, baseStart: 0, baseEnd: 0, curStart: 28, curEnd: 33, deleted: '', inserted: ' here' },
        { id: '3', kind: 'replace' as const, author: 'Claude', authorKind: 'ai' as const, baseStart: 0, baseEnd: 0, curStart: divFenceAt, curEnd: divFenceAt + 12, deleted: 'callout-tip', inserted: 'callout-note' },
        { id: '4', kind: 'replace' as const, author: 'Claude', authorKind: 'ai' as const, baseStart: 0, baseEnd: 0, curStart: divProseAt, curEnd: divProseAt + 6, deleted: 'In', inserted: 'Inside' },
        { id: '5', kind: 'insert' as const, author: 'Claude', authorKind: 'ai' as const, baseStart: 0, baseEnd: 0, curStart: divCodeAt, curEnd: divCodeAt + 6, deleted: '', inserted: 'inner ' },
      ],
    };
    const out = buildTrackedMarkdown(cur, set);
    expect(out).toContain('Hello [brave]{.insertion id="1" author="Claude"');
    expect(out).toContain('```\ncode here\n```');
    expect(out).toContain('::: {.callout-note}');
    expect(out).toContain('[In]{.deletion');
    expect(out).toContain('[Inside]{.insertion');
    expect(out).toContain('```\ninner code\n```');
  });

  it('classifies quarto log lines', () => {
    const r = parseRenderLog('WARNING (x): Unable to resolve crossref @fig-a\n[WARNING] Citeproc: citation foo not found\nERROR: boom\nok');
    expect(r.errors).toHaveLength(1);
    expect(r.warnings).toHaveLength(2);
  });
});
