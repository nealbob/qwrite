import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createQwriteApp, type QwriteApp } from '../src/app.js';
import { AiKeyStore, maskApiKey } from '../src/aiKeys.js';
import { sanitizeSchemaForGemini } from '../src/aiApiRunner.js';
import { makeRepo, rmDir, tmpDir } from './helpers.js';

const dirs: string[] = [];
const apps: QwriteApp[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (dirs.length) await rmDir(dirs.pop()!);
});

async function startMockServer(handler: (req: http.IncomingMessage, body: any) => { status?: number; json: unknown }): Promise<string> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: any = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      const out = handler(req, body);
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.json));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

async function waitForRunDone(base: string, timeoutMs = 10_000): Promise<any> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const cfg = await (await fetch(`${base}/api/ai/config`)).json();
    if (!cfg.activeRun && cfg.lastRun) return cfg.lastRun;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('Timed out waiting for AI run to finish');
}

describe('AiKeyStore & schema helpers', () => {
  it('stores, masks, resolves env fallback, and clears API keys', async () => {
    const dir = await tmpDir();
    dirs.push(dir);
    const store = new AiKeyStore(dir, { OPENAI_API_KEY: 'sk-env-1234567890' });

    expect(store.resolve('anthropic-api')).toMatchObject({ key: null, source: 'none' });
    expect(store.resolve('openai-api')).toMatchObject({ key: 'sk-env-1234567890', source: 'env', hint: 'From OPENAI_API_KEY' });

    await store.setKey('anthropic-api', 'sk-ant-api03-abcdefghijkl');
    const saved = store.resolve('anthropic-api');
    expect(saved.key).toBe('sk-ant-api03-abcdefghijkl');
    expect(saved.source).toBe('stored');
    expect(saved.hint).toBe(maskApiKey('sk-ant-api03-abcdefghijkl'));
    expect(saved.hint).not.toContain('api03');

    await store.setKey('anthropic-api', null);
    expect(store.resolve('anthropic-api').key).toBeNull();
  });

  it('sanitizes JSON Schema for Gemini functionDeclarations', () => {
    const out = sanitizeSchemaForGemini({
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      additionalProperties: false,
      properties: {
        find: { type: 'string', description: 'Exact text' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['find'],
    });
    expect(out).toEqual({
      type: 'OBJECT',
      properties: {
        find: { type: 'STRING', description: 'Exact text' },
        tags: { type: 'ARRAY', items: { type: 'STRING' } },
      },
      required: ['find'],
    });
  });
});

describe('Direct API runners with in-memory MCP', () => {
  it('runs Anthropic Messages API tool loop end-to-end, enforces mode isolation, and tracks usage', async () => {
    const doc = `---
title: Water Report
---

## Overview

The river flow fell sharpely in 2024.
`;
    const r = await makeRepo({ doc });
    dirs.push(r.dir);
    const home = path.join(r.dir, 'home');

    let turn = 0;
    const seenHeaders: Array<http.IncomingHttpHeaders> = [];
    const seenBodies: any[] = [];
    const mockAnthropicUrl = await startMockServer((req, body) => {
      seenHeaders.push(req.headers);
      seenBodies.push(body);
      // Connection ping (no tools)
      if (!body.tools) {
        return {
          json: {
            id: 'msg_ping',
            type: 'message',
            role: 'assistant',
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'OK' }],
            usage: { input_tokens: 10, output_tokens: 2 },
          },
        };
      }
      turn++;
      if (turn === 1) {
        return {
          json: {
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            stop_reason: 'tool_use',
            content: [
              {
                type: 'tool_use',
                id: 'tu_1',
                name: 'propose_edit',
                input: {
                  find: 'The river flow fell sharpely in 2024.',
                  replace: 'The river flow fell sharply in 2024.',
                  rationale: 'Fix spelling of "sharply".',
                  author: 'Copyeditor',
                },
              },
            ],
            usage: { input_tokens: 400, output_tokens: 60, cache_read_input_tokens: 150 },
          },
        };
      }
      return {
        json: {
          id: 'msg_2',
          type: 'message',
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Fixed the typo "sharpely" -> "sharply".' }],
          usage: { input_tokens: 450, output_tokens: 25, cache_read_input_tokens: 300 },
        },
      };
    });

    const qw = await createQwriteApp(r.docPath, { watch: false, webDist: path.join(r.dir, 'no-dist'), home, aiMode: 'api' });
    apps.push(qw);
    const base = `http://127.0.0.1:${await qw.listen(0)}`;
    const api = async (url: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
      (
        await fetch(base + url, {
          method,
          headers: body === undefined ? undefined : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      ).json() as Promise<any>;

    const cfg0 = await api('/api/ai/config');
    expect(cfg0.mode).toBe('api');
    expect(cfg0.runners.map((x: any) => x.id)).toEqual(['anthropic-api', 'openai-api', 'gemini-api', 'openrouter', 'ollama']);
    expect(cfg0.runners.every((x: any) => x.kind === 'api')).toBe(true);

    // Rejects CLI runner in API mode
    const badRes = await fetch(`${base}/api/ai/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ runner: 'claude-code', quickPromptId: 'copyedit' }),
    });
    expect(badRes.status).toBe(400);

    // Save API key (masked in config response, never leaked raw) & configure mock baseUrl
    const secret = 'sk-ant-test-secret-9999';
    const afterKey = await api('/api/ai/key', { runner: 'anthropic-api', apiKey: secret });
    const anthropicInfo = afterKey.runners.find((x: any) => x.id === 'anthropic-api');
    expect(anthropicInfo.hasApiKey).toBe(true);
    expect(anthropicInfo.apiKeySource).toBe('stored');
    expect(JSON.stringify(afterKey)).not.toContain(secret);

    await api(
      '/api/ai/config',
      {
        defaultRunner: 'anthropic-api',
        apiProviders: { 'anthropic-api': { baseUrl: mockAnthropicUrl } },
      },
      'PATCH',
    );

    // Connection check succeeds against mock endpoint
    const checkRes = await api('/api/ai/check', { runner: 'anthropic-api' });
    expect(checkRes.check.ok).toBe(true);
    expect(seenHeaders[0]['x-api-key']).toBe(secret);

    // Run Copyedit quick action via direct Anthropic API + in-memory MCP
    const started = await api('/api/ai/run', { quickPromptId: 'copyedit', scope: 'document' });
    expect(started.state).toBe('running');
    const finished = await waitForRunDone(base);
    expect(finished.state).toBe('done');
    expect(finished.summary).toContain('sharply');
    expect(finished.usage).toEqual({
      inputTokens: 850,
      outputTokens: 85,
      cacheReadTokens: 450,
      toolCalls: 1,
    });

    // Verify tool call actually mutated the QWrite document as a tracked change
    const docPayload = await api('/api/doc');
    expect(docPayload.text).toContain('The river flow fell sharply in 2024.');
    expect(seenBodies[1].tools.some((t: any) => t.name === 'propose_edit')).toBe(true);
    expect(seenBodies[1].system[0].cache_control).toEqual({ type: 'ephemeral' });
  });

  it('runs OpenAI-compatible (Ollama without key) and Gemini API tool loops end-to-end', async () => {
    const doc = `---
title: Notes
---

Hello wrold.
`;
    const r = await makeRepo({ doc });
    dirs.push(r.dir);
    const home = path.join(r.dir, 'home');

    // Mock Ollama (OpenAI-compatible, no API key)
    let ollamaTurn = 0;
    const mockOllamaUrl = await startMockServer((req, body) => {
      if (req.method === 'GET' && req.url?.endsWith('/models')) {
        return { json: { object: 'list', data: [{ id: 'qwen2.5:14b' }] } };
      }
      ollamaTurn++;
      if (ollamaTurn === 1) {
        return {
          json: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: {
                        name: 'propose_edit',
                        arguments: JSON.stringify({
                          find: 'Hello wrold.',
                          replace: 'Hello world.',
                          rationale: 'Fix typo.',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 30 },
          },
        };
      }
      expect(body.messages.some((m: any) => m.role === 'tool')).toBe(true);
      return {
        json: {
          choices: [{ message: { role: 'assistant', content: 'Updated to Hello world.' } }],
          usage: { prompt_tokens: 160, completion_tokens: 12 },
        },
      };
    });

    // Mock Gemini API
    let geminiTurn = 0;
    const mockGeminiUrl = await startMockServer((req, body) => {
      expect(req.url).toContain('key=gem-secret-123');
      geminiTurn++;
      if (geminiTurn === 1) {
        expect(body.tools[0].functionDeclarations.some((f: any) => f.name === 'propose_edit')).toBe(true);
        return {
          json: {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: {
                        name: 'propose_edit',
                        args: {
                          find: 'Hello world.',
                          replace: 'Hello, world!',
                          rationale: 'Add punctuation.',
                        },
                      },
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 20 },
          },
        };
      }
      return {
        json: {
          candidates: [{ content: { role: 'model', parts: [{ text: 'Added comma and exclamation mark.' }] } }],
          usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 15 },
        },
      };
    });

    const qw = await createQwriteApp(r.docPath, { watch: false, webDist: path.join(r.dir, 'no-dist'), home, aiMode: 'api' });
    apps.push(qw);
    const base = `http://127.0.0.1:${await qw.listen(0)}`;
    const api = async (url: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
      (
        await fetch(base + url, {
          method,
          headers: body === undefined ? undefined : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      ).json() as Promise<any>;

    // Unreachable Ollama endpoint should not report available: true
    const closedPortRes = await api(
      '/api/ai/config',
      { apiProviders: { ollama: { baseUrl: 'http://127.0.0.1:1/v1' } } },
      'PATCH',
    );
    expect(closedPortRes.runners.find((x: any) => x.id === 'ollama')?.available).toBe(false);

    await api('/api/ai/key', { runner: 'gemini-api', apiKey: 'gem-secret-123' });
    const patched = await api(
      '/api/ai/config',
      {
        defaultRunner: 'ollama',
        apiProviders: {
          ollama: { baseUrl: mockOllamaUrl },
          'gemini-api': { baseUrl: mockGeminiUrl },
        },
      },
      'PATCH',
    );
    expect(patched.runners.find((x: any) => x.id === 'ollama')?.available).toBe(true);

    // 1. Ollama run (no API key required)
    await api('/api/ai/run', { task: 'assistant', runner: 'ollama', prompt: 'Fix the typo.' });
    const ollamaDone = await waitForRunDone(base);
    expect(ollamaDone.state).toBe('done');
    expect(ollamaDone.usage.toolCalls).toBe(1);
    expect((await api('/api/doc')).text).toContain('Hello world.');

    // 2. Gemini API run
    await api('/api/ai/run', { task: 'assistant', runner: 'gemini-api', prompt: 'Punctuate greeting.' });
    const geminiDone = await waitForRunDone(base);
    expect(geminiDone.state).toBe('done');
    expect(geminiDone.usage.toolCalls).toBe(1);
    expect((await api('/api/doc')).text).toContain('Hello, world!');
  });
});
