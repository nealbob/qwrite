import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Change, Version } from '@qwrite/core';
import {
  appendReviewLog,
  detectHandRewrites,
  findRejectedOverlaps,
  readReviewLog,
  verifyReviewLog,
  type ReviewLogEntry,
} from '../src/history.js';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { makeRepo, rmDir, tmpDir } from './helpers.js';

const dirs: string[] = [];
const apps: QwriteApp[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

function sampleChange(partial: Partial<Change> = {}): Change {
  return {
    id: 'chg1',
    kind: 'replace',
    author: 'Claude',
    authorKind: 'ai',
    baseStart: 0,
    baseEnd: 8,
    curStart: 0,
    curEnd: 4,
    deleted: 'utilised',
    inserted: 'used',
    ...partial,
  };
}

describe('review-log hash chain', () => {
  it('chains SHA-256 hashes across appends and detects tampering', async () => {
    const dir = await tmpDir();
    dirs.push(dir);
    const logPath = path.join(dir, '.qwrite', 'review-log.jsonl');

    // Simulate a legacy unhashed line before hash-chaining was introduced.
    await fs.mkdir(path.dirname(logPath), { recursive: true });
    await fs.writeFile(
      logPath,
      JSON.stringify({
        timestamp: '2026-11-01T10:00:00.000Z',
        action: 'accept',
        document: 'paper.qmd',
        reviewer: 'Neal',
        change: sampleChange(),
        author: 'Claude',
        authorKind: 'ai',
        rationale: 'legacy',
      }) + '\n',
      'utf8',
    );

    const first = await appendReviewLog(logPath, [
      {
        timestamp: '2026-12-10T10:00:00.000Z',
        action: 'reject',
        document: 'paper.qmd',
        reviewer: 'Neal',
        change: sampleChange(),
        author: 'Claude',
        authorKind: 'ai',
        rationale: 'Plain English',
        reason: 'keep-original',
        note: 'domain term',
      },
    ]);
    expect(first[0].prevHash).toBeNull();
    expect(first[0].hash).toMatch(/^[0-9a-f]{64}$/);

    const second = await appendReviewLog(logPath, [
      {
        timestamp: '2026-12-10T10:05:00.000Z',
        action: 'accept',
        document: 'paper.qmd',
        reviewer: 'Neal',
        change: sampleChange({ id: 'chg2', deleted: 'foo', inserted: 'bar' }),
        author: 'Claude',
        authorKind: 'ai',
        rationale: 'Fix typo',
      },
    ]);
    expect(second[0].prevHash).toBe(first[0].hash);

    const ok = await verifyReviewLog(logPath);
    expect(ok).toEqual({ total: 3, hashed: 2, legacy: 1, valid: true, brokenAt: [] });

    // Tamper with line 2 (change action from reject to accept) without updating hashes.
    const raw = (await fs.readFile(logPath, 'utf8')).trim().split('\n');
    raw[1] = raw[1].replace('"action":"reject"', '"action":"accept"');
    await fs.writeFile(logPath, raw.join('\n') + '\n', 'utf8');

    const bad = await verifyReviewLog(logPath);
    expect(bad.valid).toBe(false);
    expect(bad.brokenAt).toEqual([2]);
  });
});

describe('detectHandRewrites', () => {
  it('finds AI edits later rewritten by the human while ignoring explicit Reject commits', () => {
    const versions: Version[] = [
      { text: 'Water prices rose in 2024.', author: 'Neal', authorKind: 'human', self: true, date: '2026-12-01T00:00:00Z' },
      {
        text: 'Water prices significantly increased in 2024.',
        author: 'Claude',
        authorKind: 'ai',
        self: false,
        message: 'Emphasize magnitude',
        date: '2026-12-01T01:00:00Z',
      },
      {
        text: 'Water prices rose sharply in 2024.',
        author: 'Neal',
        authorKind: 'human',
        self: true,
        message: 'Edit paragraph',
        date: '2026-12-01T02:00:00Z',
      },
      // Second AI edit that the user rejects via the review UI: must NOT count as a hand rewrite.
      {
        text: 'Water prices rose sharply in 2024 across all basins.',
        author: 'Claude',
        authorKind: 'ai',
        self: false,
        message: 'Add scope',
        date: '2026-12-01T03:00:00Z',
      },
      {
        text: 'Water prices rose sharply in 2024.',
        author: 'Neal',
        authorKind: 'human',
        self: true,
        message: 'Reject: insert "across all basins" (Claude)',
        date: '2026-12-01T04:00:00Z',
      },
    ];
    const rewrites = detectHandRewrites(versions);
    expect(rewrites).toHaveLength(1);
    expect(rewrites[0]).toMatchObject({
      aiAuthor: 'Claude',
      aiText: 'significantly increased',
      humanText: 'rose sharply',
      aiRationale: 'Emphasize magnitude',
    });
  });
});

describe('findRejectedOverlaps', () => {
  it('warns on overlapping non-bulk rejections and ignores bulk rejections', () => {
    const text = 'The authority utilised seasonal allocations in southern districts.';
    const entries: ReviewLogEntry[] = [
      {
        timestamp: '2026-12-10T10:00:00.000Z',
        action: 'reject',
        reviewer: 'Neal',
        author: 'Claude',
        authorKind: 'ai',
        rationale: 'Simpler word',
        reason: 'keep-original',
        change: sampleChange({ deleted: 'seasonal allocations', inserted: 'opening allocations' }),
      },
      {
        timestamp: '2026-12-10T11:00:00.000Z',
        action: 'reject',
        reviewer: 'Neal',
        author: 'Claude',
        authorKind: 'ai',
        rationale: 'Bulk change',
        bulk: true,
        change: sampleChange({ deleted: 'southern districts', inserted: 'southern basins' }),
      },
    ];

    const start = text.indexOf('seasonal allocations');
    const hits = findRejectedOverlaps(entries, text, start, start + 'seasonal allocations'.length, 'opening allocations');
    expect(hits).toHaveLength(1);
    expect(hits[0].similarProposal).toBe(true);

    const bulkStart = text.indexOf('southern districts');
    expect(findRejectedOverlaps(entries, text, bulkStart, bulkStart + 'southern districts'.length, 'southern basins')).toHaveLength(0);
  });
});

describe('short-term document history over MCP and HTTP', () => {
  it('exposes history digest in get_document, get_history, and warns in propose_edit', async () => {
    const doc = `---
title: Water Policy
---

## Introduction

The authority utilised seasonal allocations across the basin.

## Methods

We analysed quarterly data from 2010 to 2024.
`;
    const r = await makeRepo({ doc });
    dirs.push(r.dir);
    const qw = await createQwriteApp(r.docPath, { watch: false, webDist: path.join(r.dir, 'no-dist'), home: path.join(r.dir, 'home') });
    apps.push(qw);
    const base = `http://127.0.0.1:${await qw.listen(0)}`;

    const tool = async (name: string, args: unknown) => {
      const res = await fetch(`${base}/mcp?author=Claude`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      const j = (await res.json()) as any;
      return j.result.content.map((c: any) => c.text).join('\n');
    };
    const api = async (url: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
      (
        await fetch(base + url, {
          method,
          headers: body === undefined ? undefined : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      ).json() as Promise<any>;

    // 1. AI proposes an edit; human rejects it with a reason and note.
    await tool('propose_edit', {
      find: 'utilised seasonal allocations',
      replace: 'used opening allocations',
      rationale: 'Simplify wording',
    });
    const changes = await api('/api/changes');
    expect(changes.changes).toHaveLength(1);
    const id = changes.changes[0].id;
    await api(`/api/changes/${encodeURIComponent(id)}/reject`, {
      change: changes.changes[0],
      baseline: changes.baseline,
      reason: 'keep-original',
      note: 'Statutory term',
    });

    // 2. Verify review log on disk is hash-chained and stores reason + note.
    const logPath = path.join(r.dir, '.qwrite', 'review-log.jsonl');
    const logEntries = await readReviewLog(logPath);
    expect(logEntries).toHaveLength(1);
    expect(logEntries[0]).toMatchObject({ action: 'reject', reason: 'keep-original', note: 'Statutory term' });
    expect((await verifyReviewLog(logPath)).valid).toBe(true);

    // 3. get_document includes the history digest for Introduction, but not for Methods.
    const introDoc = await tool('get_document', { section: 'Introduction' });
    expect(introDoc).toContain('Document history');
    expect(introDoc).toContain('keep-original');
    expect(introDoc).toContain('Statutory term');

    const methodsDoc = await tool('get_document', { section: 'Methods' });
    expect(methodsDoc).not.toContain('Statutory term');

    // 4. get_history returns structured history and valid logIntegrity.
    const hist = JSON.parse(await tool('get_history', {}));
    expect(hist.rejected).toHaveLength(1);
    expect(hist.rejected[0]).toMatchObject({ reason: 'keep-original', note: 'Statutory term', author: 'Claude' });
    expect(hist.logIntegrity).toMatchObject({ total: 1, hashed: 1, valid: true });

    // 5. Re-proposing an overlapping edit triggers a rejected-span warning in propose_edit.
    const retry = await tool('propose_edit', {
      find: 'utilised seasonal allocations',
      replace: 'used opening allocations',
      rationale: 'Try again',
    });
    expect(retry).toContain('Warning: this edit overlaps text where the author previously rejected an AI edit');
    expect(retry).toContain('keep-original');
    expect(retry).toContain('similar to the rejected change');

    // 6. Bulk reject-all is logged with bulk: true and hidden from default get_history.
    await api('/api/changes/reject-all', {});
    const histDefault = JSON.parse(await tool('get_history', {}));
    expect(histDefault.rejected).toHaveLength(1);
    const histWithBulk = JSON.parse(await tool('get_history', { include_bulk: true }));
    expect(histWithBulk.rejected).toHaveLength(2);
    expect(histWithBulk.rejected[0].bulk).toBe(true);
    expect(histWithBulk.logIntegrity).toMatchObject({ total: 2, hashed: 2, valid: true });
  });
});
