import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildRunnerInvocation, buildTaskPrompt } from '../src/aiRunner.js';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { run } from '../src/util.js';
import { makeRepo, rmDir, tmpDir } from './helpers.js';

const dirs: string[] = [];
const apps: QwriteApp[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (dirs.length) await rmDir(dirs.pop()!);
});

describe('CLI runner invocation & prompts', () => {
  it('builds safe stdin invocations for claude-code, gemini-cli, codex, and custom (including effort & extraArgs)', () => {
    const claude = buildRunnerInvocation(
      { runner: 'claude-code', model: 'claude-sonnet-4-6', effort: 'high', extraArgs: '--fallback-model sonnet' },
      '/usr/bin/claude',
      'hello',
      'linux',
    );
    expect(claude).toEqual({
      command: '/usr/bin/claude',
      args: ['-p', '--allowedTools', 'mcp__qwrite__*', '--model', 'claude-sonnet-4-6', '--effort', 'high', '--fallback-model', 'sonnet'],
      stdin: 'hello',
      shell: false,
    });

    const claudeDefault = buildRunnerInvocation({ runner: 'claude-code', tier: 'default' }, '/usr/bin/claude', 'hello', 'linux');
    expect(claudeDefault.args).toEqual(['-p', '--allowedTools', 'mcp__qwrite__*']);

    const gemini = buildRunnerInvocation({ runner: 'gemini-cli', model: 'gemini-2.5-flash' }, 'C:\\bin\\gemini.cmd', 'fix typos', 'win32');
    expect(gemini).toEqual({
      command: 'C:\\bin\\gemini.cmd',
      args: ['-p', '', '-m', 'gemini-2.5-flash'],
      stdin: 'fix typos',
      shell: true,
    });

    const codex = buildRunnerInvocation({ runner: 'codex', model: 'gpt-5-mini', effort: 'max' }, '/usr/bin/codex', 'check', 'linux');
    expect(codex).toEqual({
      command: '/usr/bin/codex',
      args: ['exec', '-', '-m', 'gpt-5-mini', '-c', 'model_reasoning_effort="high"'],
      stdin: 'check',
      shell: false,
    });

    const custom = buildRunnerInvocation(
      { runner: 'custom', model: 'fast', effort: 'low', customCommand: 'my-cli --m {model} --e {effort}' },
      null,
      'stdin prompt',
      'linux',
    );
    expect(custom).toEqual({
      command: 'my-cli',
      args: ['--m', 'fast', '--e', 'low'],
      stdin: 'stdin prompt',
      shell: false,
    });

    const copyPrompt = buildTaskPrompt('copyedit', { docName: 'paper.qmd', scope: 'selection' });
    expect(copyPrompt).toContain('author: "Copyeditor"');
    expect(copyPrompt).toContain('get_selection');
  });
});

describe('Phases 2–5 end-to-end (telemetry, runner, consolidation, publish-clean, transparency)', () => {
  it('enables opt-in telemetry & report_gap, runs custom CLI, tracks consolidation, publishes clean repo, and reports transparency', async () => {
    const doc = `---
title: Basin Study
bibliography: refs.bib
qwrite:
  about: Policy brief for state water ministers on 2024 basin allocations.
  links:
    - notes.txt
---

## Introduction

First sentence here. {==Draft note==}{>>@tester to @ai (2026-12-10T10:00) #c1: tighten this<<}

Second sentence here. Third sentence here. Fourth sentence here. Fifth sentence here.
`;
    const r = await makeRepo({ doc });
    dirs.push(r.dir);
    await fs.writeFile(path.join(r.dir, 'refs.bib'), '@article{smith2020,\n  author={Smith},\n  title={Water},\n  year={2020}\n}\n', 'utf8');
    await fs.writeFile(path.join(r.dir, 'notes.txt'), 'Key figure: inflow fell 18% in Q3.\n', 'utf8');
    await fs.writeFile(path.join(r.dir, 'unlinked.txt'), 'Should not be readable.\n', 'utf8');
    await fs.mkdir(path.join(r.dir, '.qwrite', 'memory'), { recursive: true });
    await fs.writeFile(path.join(r.dir, '.qwrite', 'memory', 'secret.md'), '---\nkind: terminology\n---\nInternal note.\n', 'utf8');

    const home = path.join(r.dir, 'home');
    const qw = await createQwriteApp(r.docPath, { watch: false, webDist: path.join(r.dir, 'no-dist'), home });
    apps.push(qw);
    const base = `http://127.0.0.1:${await qw.listen(0)}`;

    const mcpReq = async (method: string, params?: unknown) => {
      const res = await fetch(`${base}/mcp?author=Claude`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params !== undefined ? { params } : {}) }),
      });
      return res.json() as Promise<any>;
    };
    const tool = async (name: string, args: unknown) => {
      const j = await mcpReq('tools/call', { name, arguments: args });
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

    // --- Phase 2: telemetry is off by default; report_gap absent ---
    const cfg0 = await api('/api/ai/config');
    expect(cfg0.config.telemetryEnabled).toBe(false);
    expect(cfg0.config.autoCopyedit).toBe(false);
    expect(cfg0.config.profiles.comments).toBeDefined();
    expect(cfg0.runners.find((x: any) => x.id === 'claude-code')?.models).toContain('sonnet');
    const toolsOff = (await mcpReq('tools/list')).result.tools.map((t: any) => t.name);
    expect(toolsOff).not.toContain('report_gap');
    expect(toolsOff).toContain('read_linked_file');

    // Document background & allowlisted read_linked_file
    const docOut = await tool('get_document', {});
    expect(docOut).toContain('Document purpose: Policy brief for state water ministers');
    expect(docOut).toContain('notes.txt');
    const linked = await tool('read_linked_file', { path: 'notes.txt' });
    expect(linked).toContain('inflow fell 18% in Q3');
    const blocked = await mcpReq('tools/call', { name: 'read_linked_file', arguments: { path: 'unlinked.txt' } });
    expect(blocked.result.isError).toBe(true);

    // Quick Actions include built-in Rewrite, First draft, and renamed Address comments + Small/Medium/Large tiers
    const qpIds = cfg0.config.quickPrompts.map((q: any) => q.id);
    expect(qpIds).toEqual(['copyedit', 'rewrite', 'first-draft', 'comments', 'update-memory']);
    const commentsAction = cfg0.config.quickPrompts.find((q: any) => q.id === 'comments');
    expect(commentsAction.label).toBe('Address comments');
    expect(commentsAction.tier).toBe('medium');
    expect(cfg0.config.quickPrompts.find((q: any) => q.id === 'copyedit')?.tier).toBe('small');
    expect(cfg0.config.quickPrompts.find((q: any) => q.id === 'first-draft')?.tier).toBe('large');
    expect(cfg0.config.runnerTiers['claude-code']).toMatchObject({
      small: { model: 'haiku' },
      medium: { model: 'sonnet' },
      large: { model: 'opus' },
    });
    expect(cfg0.runners.find((x: any) => x.id === 'claude-code')?.modelOptions).toContainEqual({ id: 'sonnet', label: 'Sonnet' });

    // Updating a runner's tier binding (version + effort) updates resolved profiles and migrates legacy comment label
    const patchedTiers = await api(
      '/api/ai/config',
      {
        defaultRunner: 'claude-code',
        runnerTiers: {
          ...cfg0.config.runnerTiers,
          'claude-code': {
            small: { model: 'claude-haiku-4-5', effort: 'low' },
            medium: { model: 'claude-sonnet-4-6', effort: 'medium' },
            large: { model: 'claude-opus-4-6', effort: 'high' },
          },
        },
        quickPrompts: cfg0.config.quickPrompts.map((q: any) =>
          q.id === 'comments' ? { ...q, label: 'Respond to @ai comments' } : q,
        ),
      },
      'PATCH',
    );
    expect(patchedTiers.config.profiles.assistant).toMatchObject({ model: 'claude-sonnet-4-6', effort: 'medium' });
    expect(patchedTiers.config.profiles.copyedit).toMatchObject({ model: 'claude-haiku-4-5', effort: 'low' });
    expect(patchedTiers.config.quickPrompts.find((q: any) => q.id === 'comments')?.label).toBe('Address comments');

    // Copy prompt endpoint works for built-in Quick Prompts (e.g. Rewrite) and free prompts
    const rewritePrompt = await api('/api/ai/prompt', { quickPromptId: 'rewrite', scope: 'section', section: 'Introduction' });
    expect(rewritePrompt.prompt).toContain('Policy brief for state water ministers');
    expect(rewritePrompt.prompt).toContain('"Introduction"');
    const builtPrompt = await api('/api/ai/prompt', { task: 'assistant', scope: 'section', section: 'Introduction', prompt: 'Tighten this section.' });
    expect(builtPrompt.prompt).toContain('Policy brief for state water ministers');
    expect(builtPrompt.prompt).toContain('"Introduction"');
    expect(builtPrompt.prompt).toContain('Tighten this section.');

    // Turn telemetry on and verify report_gap + usage.jsonl write under ~/.qwrite (never the doc repo).
    await api('/api/ai/config', { telemetryEnabled: true }, 'PATCH');
    const toolsOn = (await mcpReq('tools/list')).result.tools.map((t: any) => t.name);
    expect(toolsOn).toContain('report_gap');

    const gapOut = await tool('report_gap', {
      task: 'Check table captions',
      missing: 'List of table labels',
      what_i_did_instead: 'Parsed markdown manually',
      would_have_helped: 'Table labels in get_document metadata',
    });
    expect(gapOut).toContain('Gap recorded');
    const fbFile = path.join(home, '.qwrite', 'agent-feedback.jsonl');
    const usageFile = path.join(home, '.qwrite', 'usage.jsonl');
    expect(await fs.readFile(fbFile, 'utf8')).toContain('Check table captions');
    expect(await fs.readFile(usageFile, 'utf8')).toContain('"tool":"report_gap"');

    // --- Phase 4: trigger consolidation threshold with 5 AI rejections ---
    const targets = ['First sentence', 'Second sentence', 'Third sentence', 'Fourth sentence', 'Fifth sentence'];
    for (const phrase of targets) {
      await tool('propose_edit', { find: phrase, replace: phrase.toUpperCase(), rationale: `Shout ${phrase}` });
      const ch = await api('/api/changes');
      const target = ch.changes[0];
      await api(`/api/changes/${encodeURIComponent(target.id)}/reject`, {
        change: target,
        baseline: ch.baseline,
        reason: 'style',
      });
    }
    const consBefore = await api('/api/ai/consolidation');
    expect(consBefore.due).toBe(true);
    expect(consBefore.newRejections).toBe(5);
    expect(await tool('get_document', {})).toContain('Writing-memory consolidation due');

    // --- Phase 3: configure custom CLI runner (cross-platform node echo) and run consolidation + copyedit ---
    const scriptPath = path.join(r.dir, 'mock-cli.mjs');
    await fs.writeFile(scriptPath, 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>{console.log("Mock CLI ran:", d.split("\\n")[0]);});\n', 'utf8');
    const customCmd = `"${process.execPath}" "${scriptPath}"`;
    await api(
      '/api/ai/config',
      {
        profiles: {
          assistant: { runner: 'custom', customCommand: customCmd },
          copyedit: { runner: 'custom', customCommand: customCmd },
          consolidation: { runner: 'custom', customCommand: customCmd },
        },
      },
      'PATCH',
    );

    const waitRunDone = async (id: string) => {
      for (let i = 0; i < 60; i++) {
        const st = await api('/api/ai/config');
        if (!st.activeRun && st.lastRun?.id === id) return st.lastRun;
        await new Promise((res) => setTimeout(res, 100));
      }
      throw new Error('AI run did not finish in time');
    };

    const startedCons = await api('/api/ai/run', { task: 'consolidation' });
    const consRun = await waitRunDone(startedCons.id);
    expect(consRun.state).toBe('done');
    expect(consRun.output).toContain('Mock CLI ran:');

    // Consolidation watermark updated -> no longer due!
    const consAfter = await api('/api/ai/consolidation');
    expect(consAfter.due).toBe(false);
    expect(consAfter.newReviews).toBe(0);

    // Copyedit pass updates lastCopyeditSha, and a subsequent changedOnly pass reports nothing changed.
    const startedCe1 = await api('/api/ai/run', { task: 'copyedit', scope: 'document' });
    const ce1 = await waitRunDone(startedCe1.id);
    expect(ce1.state).toBe('done');
    const ce2 = await api('/api/ai/run', { task: 'copyedit', scope: 'document', changedOnly: true });
    expect(ce2.state).toBe('done');
    expect(ce2.summary).toContain('No changed paragraphs');

    // Connection check pings the configured runner and caches the verified check
    const checkRes = await api('/api/ai/check', { runner: 'custom' });
    expect(checkRes.check.ok).toBe(true);
    expect(checkRes.check.runner).toBe('custom');
    const cfgAfterCheck = await api('/api/ai/config');
    expect(cfgAfterCheck.connectionChecks?.custom?.ok).toBe(true);

    // Custom Quick Prompts can be created, executed via quickPromptId, and built-ins reset when omitted
    const customQp = {
      id: 'exec-summary',
      label: 'Executive summary',
      description: 'Draft a 3-bullet executive summary.',
      icon: 'sparkles',
      task: 'custom',
      usesScope: true,
      prompt: 'Write a 3-bullet executive summary for {{doc}} ({{purpose}}). Scope: {{scope}}.',
      models: { 'claude-code': 'sonnet', custom: '' },
      shortcut: 'Alt+Shift+E',
    };
    const cfgWithCustom = await api(
      '/api/ai/config',
      { quickPrompts: [...cfgAfterCheck.config.quickPrompts, customQp] },
      'PATCH',
    );
    expect(cfgWithCustom.config.quickPrompts.some((q: any) => q.id === 'exec-summary')).toBe(true);
    const customPromptRes = await api('/api/ai/prompt', { quickPromptId: 'exec-summary', scope: 'document' });
    expect(customPromptRes.prompt).toContain('Write a 3-bullet executive summary');
    expect(customPromptRes.prompt).toContain('Policy brief for state water ministers');
    const startedCustom = await api('/api/ai/run', { quickPromptId: 'exec-summary', scope: 'document' });
    const customRun = await waitRunDone(startedCustom.id);
    expect(customRun.state).toBe('done');
    expect(customRun.label).toBe('Executive summary run');

    // Omitting a built-in from quickPrompts resets it back to its factory default
    const withoutRewrite = cfgWithCustom.config.quickPrompts.filter((q: any) => q.id !== 'rewrite');
    const cfgReset = await api('/api/ai/config', { quickPrompts: withoutRewrite }, 'PATCH');
    expect(cfgReset.config.quickPrompts.some((q: any) => q.id === 'rewrite')).toBe(true);

    // --- Phase 5: input telemetry & transparency in GET /api/stats ---
    const loaded = await api('/api/doc');
    await api(
      '/api/doc/text',
      {
        baseVersion: loaded.version,
        text: loaded.text + '\nAdded a human sentence.\n',
        telemetry: { charsTyped: 140, charsPasted: 20, pasteCount: 1 },
      },
      'PUT',
    );
    const stats = await api('/api/stats');
    expect(stats.integrity).toBeDefined();
    expect(stats.integrity.charsTyped).toBe(140);
    expect(stats.integrity.charsPasted).toBe(20);
    expect(stats.integrity.pasteCount).toBe(1);
    expect(stats.integrity.reviewLog).toMatchObject({ total: 5, hashed: 5, valid: true });

    // --- Phase 5: Publish clean copy (Option A) to a separate bare repo ---
    const pubBare = await tmpDir();
    dirs.push(pubBare);
    const initBare = await run('git', ['init', '--bare', pubBare]);
    expect(initBare.code).toBe(0);

    const pub1 = await api('/api/git/publish-clean', { target: pubBare, branch: 'publish', message: 'Release v1' });
    expect(pub1, JSON.stringify(pub1)).toMatchObject({ ok: true });
    expect(pub1.files).toContain('paper.qmd');
    expect(pub1.files).toContain('refs.bib');
    expect(pub1.files.some((f: string) => f.includes('.qwrite'))).toBe(false);

    // Inspect the pushed commit in the public bare repo: no .qwrite/, no CriticMarkup comments.
    const lsTree = await run('git', ['--git-dir', pubBare, 'ls-tree', '-r', '--name-only', 'refs/heads/publish']);
    const treeFiles = lsTree.stdout.toString('utf8').trim().split('\n').sort();
    expect(treeFiles).toEqual(['paper.qmd', 'refs.bib']);

    const pubDoc = (await run('git', ['--git-dir', pubBare, 'show', 'refs/heads/publish:paper.qmd'])).stdout.toString('utf8');
    expect(pubDoc).toContain('Draft note');
    expect(pubDoc).not.toContain('{==');
    expect(pubDoc).not.toContain('{>>');

    // Second clean publish builds on top of the first release commit cleanly.
    const pub2 = await api('/api/git/publish-clean', { target: pubBare, branch: 'publish', message: 'Release v2' });
    expect(pub2.ok).toBe(true);
    const logCount = (await run('git', ['--git-dir', pubBare, 'rev-list', '--count', 'refs/heads/publish'])).stdout.toString('utf8').trim();
    expect(logCount).toBe('2');

    // POST /api/fs/new records the optional details, purpose and context in the front matter
    const newDir = await tmpDir();
    dirs.push(newDir);
    const created = await api('/api/fs/new', {
      path: path.join(newDir, 'briefing.qmd'),
      purpose: 'Cabinet briefing on regional drought impacts for senior economists.',
      subtitle: 'Regional outlook',
      authors: ['Ada Example'],
      date: '2026-12-14',
      context: [{ path: 'data/rainfall.csv', description: 'Rainfall data' }, { path: ' ' }],
    });
    expect(created.path).toMatch(/briefing\.qmd$/);
    const createdText = await fs.readFile(created.path, 'utf8');
    expect(createdText).toContain('Cabinet briefing on regional drought impacts for senior economists.');
    expect(createdText).toContain('data/rainfall.csv');
    expect(createdText).toContain('Rainfall data');
    expect(createdText).toContain('Regional outlook');
    expect(createdText).toContain('Ada Example');
    expect(createdText).toContain('2026-12-14');
  }, 60_000);
});
