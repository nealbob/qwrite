/**
 * Direct HTTP API runner for in-app AI Quick Actions & free-text prompts (BYOK / local models).
 *
 * Connects an in-memory MCP Client directly to `createMcpServer(ctx)` via `InMemoryTransport`,
 * reads the exact tool schemas from `listTools()`, and runs a multi-turn tool-use loop against:
 *  - Anthropic Messages API (`anthropic-api`)
 *  - OpenAI-compatible Chat Completions API (`openai-api`, `openrouter`, `ollama`)
 *  - Google Gemini `generateContent` API (`gemini-api`)
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { AiApiRunnerId, AiEffortLevel, AiModelOption, AiRunUsage } from '@qwrite/core';
import { DEFAULT_API_BASE_URLS } from './aiConfig.js';
import { createMcpServer, QWRITE_MCP_INSTRUCTIONS, type AppContext } from './mcp.js';
import { HttpError } from './util.js';

const MAX_TOOL_TURNS = 25;
const MAX_TOOL_RESULT_CHARS = 60_000;

export interface ApiRunOptions {
  runner: AiApiRunnerId;
  model: string;
  apiKey: string | null;
  baseUrl?: string;
  effort?: AiEffortLevel;
  prompt: string;
  author?: string;
  ctx: AppContext;
  signal: AbortSignal;
  onProgress?: (line: string) => void;
  fetchImpl?: typeof fetch;
}

export interface ApiRunResult {
  text: string;
  usage: AiRunUsage;
}

export interface ApiPingOptions {
  runner: AiApiRunnerId;
  model: string;
  apiKey: string | null;
  baseUrl?: string;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
}

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const DEFAULT_AUTHORS: Record<AiApiRunnerId, string> = {
  'anthropic-api': 'Claude',
  'openai-api': 'OpenAI',
  'gemini-api': 'Gemini',
  openrouter: 'AI',
  ollama: 'Local AI',
};

function effectiveBaseUrl(runner: AiApiRunnerId, baseUrl?: string): string {
  return (baseUrl?.trim() || DEFAULT_API_BASE_URLS[runner]).replace(/\/+$/, '');
}

function effortToThinkingBudget(effort: AiEffortLevel): number {
  switch (effort) {
    case 'low':
      return 2048;
    case 'medium':
      return 6000;
    case 'high':
      return 12000;
    case 'xhigh':
    case 'max':
      return 24000;
  }
}

function effortToOpenAiReasoning(effort: AiEffortLevel): 'low' | 'medium' | 'high' {
  if (effort === 'low') return 'low';
  if (effort === 'medium') return 'medium';
  return 'high';
}

function formatApiError(runner: AiApiRunnerId, status: number, bodyText: string): string {
  let detail = '';
  try {
    const j = JSON.parse(bodyText) as any;
    detail = j?.error?.message || j?.message || j?.error || '';
    if (typeof detail !== 'string') detail = JSON.stringify(detail);
  } catch {
    detail = bodyText.trim();
  }
  detail = detail.replace(/\s+/g, ' ').slice(0, 260);
  if (status === 401 || status === 403) {
    return `Authentication failed (${status}) for ${runner}. Check your API key in Settings > AI Agents.${detail ? ` ${detail}` : ''}`;
  }
  if (status === 429) {
    return `Rate limit exceeded (429) for ${runner}.${detail ? ` ${detail}` : ''}`;
  }
  return `API error (${status}) from ${runner}${detail ? `: ${detail}` : ''}`;
}

async function fetchJson(
  fetchImpl: typeof fetch,
  runner: AiApiRunnerId,
  url: string,
  init: RequestInit,
): Promise<any> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (runner === 'ollama') {
      throw new HttpError(502, `Could not reach Ollama at ${url}: ${msg}. Make sure Ollama is running.`);
    }
    throw new HttpError(502, `Network error calling ${runner}: ${msg}`);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new HttpError(res.status >= 400 && res.status < 600 ? res.status : 502, formatApiError(runner, res.status, text));
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(502, `Unexpected non-JSON response from ${runner}.`);
  }
}

/** Extract plain text from an MCP `callTool` result. */
function formatMcpToolResult(res: any): { text: string; isError: boolean } {
  const parts = Array.isArray(res?.content) ? res.content : [];
  const joined = parts
    .map((c: any) => (typeof c?.text === 'string' ? c.text : JSON.stringify(c)))
    .join('\n');
  const trimmed =
    joined.length > MAX_TOOL_RESULT_CHARS
      ? `${joined.slice(0, MAX_TOOL_RESULT_CHARS)}\n...[truncated ${joined.length - MAX_TOOL_RESULT_CHARS} chars]`
      : joined;
  return { text: trimmed || '(empty result)', isError: !!res?.isError };
}

function summarizeCall(name: string, args: unknown): string {
  if (!args || typeof args !== 'object') return `→ ${name}()`;
  const entries = Object.entries(args as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null)
    .slice(0, 3)
    .map(([k, v]) => {
      if (typeof v === 'string') return `${k}=${JSON.stringify(v.length > 36 ? v.slice(0, 35) + '…' : v)}`;
      if (typeof v === 'number' || typeof v === 'boolean') return `${k}=${v}`;
      return `${k}=…`;
    });
  return `→ ${name}(${entries.join(', ')})`;
}

/** Strip JSON Schema keywords that Google Gemini `functionDeclarations` rejects (`$schema`, `additionalProperties`, etc.). */
export function sanitizeSchemaForGemini(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'OBJECT', properties: {} };
  }
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof src.type === 'string') {
    out.type = src.type.toUpperCase();
  } else if (Array.isArray(src.type)) {
    const first = src.type.find((t) => typeof t === 'string' && t !== 'null');
    if (typeof first === 'string') out.type = first.toUpperCase();
  }
  if (typeof src.description === 'string') out.description = src.description;
  if (Array.isArray(src.enum)) out.enum = src.enum.filter((v) => typeof v === 'string');
  if (Array.isArray(src.required)) out.required = src.required.filter((v) => typeof v === 'string');
  if (src.properties && typeof src.properties === 'object' && !Array.isArray(src.properties)) {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src.properties as Record<string, unknown>)) {
      props[k] = sanitizeSchemaForGemini(v);
    }
    out.properties = props;
  }
  if (src.items && typeof src.items === 'object') {
    out.items = sanitizeSchemaForGemini(src.items);
  }
  if (!out.type) out.type = out.properties ? 'OBJECT' : 'STRING';
  return out;
}

// ---------------------------------------------------------------------------
// Anthropic Messages API loop

async function runAnthropicLoop(
  opts: ApiRunOptions,
  tools: McpToolDef[],
  callTool: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>,
): Promise<ApiRunResult> {
  if (!opts.apiKey) {
    throw new HttpError(400, 'Anthropic API key is not configured. Add it in Settings > AI Agents.');
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = effectiveBaseUrl('anthropic-api', opts.baseUrl);
  const url = base.endsWith('/v1/messages') ? base : base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;

  const anthropicTools = tools.map((t, idx) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
    ...(idx === tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
  }));

  const messages: Array<{ role: 'user' | 'assistant'; content: any }> = [{ role: 'user', content: opts.prompt }];
  const usage: AiRunUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, toolCalls: 0 };
  let finalText = '';

  for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
    const budget = opts.effort ? effortToThinkingBudget(opts.effort) : undefined;
    const maxTokens = budget ? Math.max(8192, budget + 4096) : 8192;
    const body: Record<string, unknown> = {
      model: opts.model,
      max_tokens: maxTokens,
      system: [{ type: 'text', text: QWRITE_MCP_INSTRUCTIONS, cache_control: { type: 'ephemeral' } }],
      tools: anthropicTools,
      messages,
      ...(budget ? { thinking: { type: 'enabled', budget_tokens: budget } } : {}),
    };

    const data = await fetchJson(fetchImpl, 'anthropic-api', url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': opts.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: opts.signal,
    });

    usage.inputTokens += Number(data?.usage?.input_tokens ?? 0);
    usage.outputTokens += Number(data?.usage?.output_tokens ?? 0);
    usage.cacheReadTokens = (usage.cacheReadTokens ?? 0) + Number(data?.usage?.cache_read_input_tokens ?? 0);

    const blocks: any[] = Array.isArray(data?.content) ? data.content : [];
    const textParts = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text);
    if (textParts.length) finalText = textParts.join('\n').trim();

    const toolUses = blocks.filter((b) => b?.type === 'tool_use');
    if (data?.stop_reason !== 'tool_use' || toolUses.length === 0) {
      return { text: finalText || 'Completed.', usage };
    }

    messages.push({ role: 'assistant', content: blocks });
    const toolResults: any[] = [];
    for (const tu of toolUses) {
      usage.toolCalls++;
      const args = tu.input && typeof tu.input === 'object' ? tu.input : {};
      opts.onProgress?.(summarizeCall(tu.name, args));
      const res = await callTool(tu.name, args);
      toolResults.push({
        type: 'tool_result',
        tool_use_id: tu.id,
        content: res.text,
        ...(res.isError ? { is_error: true } : {}),
      });
    }
    messages.push({ role: 'user', content: toolResults });
  }

  return { text: finalText || `Stopped after ${MAX_TOOL_TURNS} tool turns.`, usage };
}

// ---------------------------------------------------------------------------
// OpenAI-compatible Chat Completions loop (`openai-api`, `openrouter`, `ollama`)

async function runOpenAiCompatibleLoop(
  opts: ApiRunOptions,
  tools: McpToolDef[],
  callTool: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>,
): Promise<ApiRunResult> {
  if (opts.runner !== 'ollama' && !opts.apiKey) {
    throw new HttpError(400, `${opts.runner} API key is not configured. Add it in Settings > AI Agents.`);
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = effectiveBaseUrl(opts.runner, opts.baseUrl);
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;

  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
  if (opts.runner === 'openrouter') {
    headers['HTTP-Referer'] = 'https://qwrite.org';
    headers['X-Title'] = 'QWrite';
  }

  const openaiTools = tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
    },
  }));

  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: QWRITE_MCP_INSTRUCTIONS },
    { role: 'user', content: opts.prompt },
  ];
  const usage: AiRunUsage = { inputTokens: 0, outputTokens: 0, toolCalls: 0 };
  let finalText = '';

  for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
    const body: Record<string, unknown> = {
      model: opts.model,
      messages,
      ...(openaiTools.length ? { tools: openaiTools } : {}),
      ...(opts.effort && opts.runner !== 'ollama' ? { reasoning_effort: effortToOpenAiReasoning(opts.effort) } : {}),
    };

    const data = await fetchJson(fetchImpl, opts.runner, url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: opts.signal,
    });

    usage.inputTokens += Number(data?.usage?.prompt_tokens ?? 0);
    usage.outputTokens += Number(data?.usage?.completion_tokens ?? 0);
    const cached = Number(data?.usage?.prompt_tokens_details?.cached_tokens ?? 0);
    if (cached > 0) usage.cacheReadTokens = (usage.cacheReadTokens ?? 0) + cached;

    const msg = data?.choices?.[0]?.message;
    if (typeof msg?.content === 'string' && msg.content.trim()) {
      finalText = msg.content.trim();
    }

    const toolCalls: any[] = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
    if (toolCalls.length === 0) {
      return { text: finalText || 'Completed.', usage };
    }

    messages.push({
      role: 'assistant',
      content: msg?.content ?? null,
      tool_calls: toolCalls,
    });

    for (const tc of toolCalls) {
      usage.toolCalls++;
      const name = tc?.function?.name ?? '';
      let args: Record<string, unknown> = {};
      try {
        const raw = tc?.function?.arguments;
        args = typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : raw && typeof raw === 'object' ? raw : {};
      } catch {
        args = {};
      }
      opts.onProgress?.(summarizeCall(name, args));
      const res = await callTool(name, args);
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: res.text,
      });
    }
  }

  return { text: finalText || `Stopped after ${MAX_TOOL_TURNS} tool turns.`, usage };
}

// ---------------------------------------------------------------------------
// Google Gemini generateContent loop (`gemini-api`)

async function runGeminiLoop(
  opts: ApiRunOptions,
  tools: McpToolDef[],
  callTool: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>,
): Promise<ApiRunResult> {
  if (!opts.apiKey) {
    throw new HttpError(400, 'Gemini API key is not configured. Add it in Settings > AI Agents.');
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = effectiveBaseUrl('gemini-api', opts.baseUrl);
  const url = `${base}/v1beta/models/${encodeURIComponent(opts.model)}:generateContent?key=${encodeURIComponent(opts.apiKey)}`;

  const functionDeclarations = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: sanitizeSchemaForGemini(t.inputSchema),
  }));

  const contents: Array<{ role: 'user' | 'model'; parts: any[] }> = [{ role: 'user', parts: [{ text: opts.prompt }] }];
  const usage: AiRunUsage = { inputTokens: 0, outputTokens: 0, toolCalls: 0 };
  let finalText = '';

  for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
    const generationConfig: Record<string, unknown> = {};
    if (opts.effort) {
      generationConfig.thinkingConfig = { thinkingBudget: effortToThinkingBudget(opts.effort) };
    }

    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: QWRITE_MCP_INSTRUCTIONS }] },
      contents,
      ...(functionDeclarations.length ? { tools: [{ functionDeclarations }] } : {}),
      ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
    };

    const data = await fetchJson(fetchImpl, 'gemini-api', url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: opts.signal,
    });

    usage.inputTokens += Number(data?.usageMetadata?.promptTokenCount ?? 0);
    usage.outputTokens += Number(data?.usageMetadata?.candidatesTokenCount ?? 0);
    const cached = Number(data?.usageMetadata?.cachedContentTokenCount ?? 0);
    if (cached > 0) usage.cacheReadTokens = (usage.cacheReadTokens ?? 0) + cached;

    const parts: any[] = Array.isArray(data?.candidates?.[0]?.content?.parts) ? data.candidates[0].content.parts : [];
    const textParts = parts.filter((p) => typeof p?.text === 'string' && !p.thought).map((p) => p.text);
    if (textParts.length) finalText = textParts.join('\n').trim();

    const fnCalls = parts.filter((p) => p?.functionCall?.name);
    if (fnCalls.length === 0) {
      return { text: finalText || 'Completed.', usage };
    }

    contents.push({ role: 'model', parts });
    const responseParts: any[] = [];
    for (const part of fnCalls) {
      usage.toolCalls++;
      const name = String(part.functionCall.name);
      const args = part.functionCall.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {};
      opts.onProgress?.(summarizeCall(name, args));
      const res = await callTool(name, args);
      responseParts.push({
        functionResponse: {
          name,
          response: res.isError ? { error: res.text } : { result: res.text },
        },
      });
    }
    contents.push({ role: 'user', parts: responseParts });
  }

  return { text: finalText || `Stopped after ${MAX_TOOL_TURNS} tool turns.`, usage };
}

// ---------------------------------------------------------------------------
// Public entry points

/** Run a full tool-using AI task via direct HTTP API connected to QWrite's in-memory MCP server. */
export async function runApiAgent(opts: ApiRunOptions): Promise<ApiRunResult> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const author = opts.author?.trim() || DEFAULT_AUTHORS[opts.runner];
  const mcpServer = createMcpServer(opts.ctx, { author });
  const mcpClient = new Client({ name: `qwrite-${opts.runner}`, version: '0.1.0' });

  await mcpServer.connect(serverTransport);
  await mcpClient.connect(clientTransport);

  try {
    const listed = await mcpClient.listTools();
    const tools: McpToolDef[] = listed.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      inputSchema: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
    }));

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const res = await mcpClient.callTool({ name, arguments: args });
      return formatMcpToolResult(res);
    };

    if (opts.runner === 'anthropic-api') {
      return await runAnthropicLoop(opts, tools, callTool);
    }
    if (opts.runner === 'gemini-api') {
      return await runGeminiLoop(opts, tools, callTool);
    }
    return await runOpenAiCompatibleLoop(opts, tools, callTool);
  } finally {
    await mcpClient.close().catch(() => {});
    await mcpServer.close().catch(() => {});
  }
}

/** Lightweight 1-turn ping (no tools) to verify API key, endpoint reachability, and model access. */
export async function testApiConnection(opts: ApiPingOptions): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  if (opts.runner !== 'ollama' && !opts.apiKey) {
    throw new HttpError(400, 'No API key configured yet.');
  }

  if (opts.runner === 'anthropic-api') {
    const base = effectiveBaseUrl('anthropic-api', opts.baseUrl);
    const url = base.endsWith('/v1/messages') ? base : base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;
    await fetchJson(fetchImpl, 'anthropic-api', url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': opts.apiKey!,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: opts.model,
        max_tokens: 16,
        messages: [{ role: 'user', content: 'Reply with only the single word OK.' }],
      }),
      signal: opts.signal,
    });
    return;
  }

  if (opts.runner === 'gemini-api') {
    const base = effectiveBaseUrl('gemini-api', opts.baseUrl);
    const url = `${base}/v1beta/models/${encodeURIComponent(opts.model)}:generateContent?key=${encodeURIComponent(opts.apiKey!)}`;
    await fetchJson(fetchImpl, 'gemini-api', url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: 'Reply with only the single word OK.' }] }],
        generationConfig: { maxOutputTokens: 16 },
      }),
      signal: opts.signal,
    });
    return;
  }

  const base = effectiveBaseUrl(opts.runner, opts.baseUrl);
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
  if (opts.runner === 'openrouter') {
    headers['HTTP-Referer'] = 'https://qwrite.org';
    headers['X-Title'] = 'QWrite';
  }
  await fetchJson(fetchImpl, opts.runner, url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: opts.model,
      max_tokens: 16,
      messages: [{ role: 'user', content: 'Reply with only the single word OK.' }],
    }),
    signal: opts.signal,
  });
}

export interface ApiModelsOptions {
  runner: AiApiRunnerId;
  apiKey?: string | null;
  baseUrl?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

const GEMINI_SKIP_RE = /embedding|aqa|imagen|veo|tts|robotics|computer-use|audio|live|bisociat|learnlm/i;
const OPENAI_CHAT_RE = /^(?:gpt-|o[134](?:-|$)|chatgpt-)/i;
const OPENAI_SKIP_RE = /realtime|audio|transcribe|tts|image|dall-e|whisper|embedding|moderation|instruct|search/i;

/** Fetch live available chat/writing models from an API provider's `/models` endpoint. */
export async function fetchProviderModels(opts: ApiModelsOptions): Promise<AiModelOption[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  if (opts.runner !== 'ollama' && opts.runner !== 'openrouter' && !opts.apiKey) {
    throw new HttpError(400, 'Add an API key first to fetch live models.');
  }

  const base = effectiveBaseUrl(opts.runner, opts.baseUrl);

  if (opts.runner === 'gemini-api') {
    const url = `${base}/v1beta/models?key=${encodeURIComponent(opts.apiKey!)}&pageSize=100`;
    const data = await fetchJson(fetchImpl, 'gemini-api', url, { method: 'GET', signal: opts.signal });
    const raw: any[] = Array.isArray(data?.models) ? data.models : [];
    const models = raw
      .filter((m) => {
        const name = String(m?.name ?? '');
        const methods: string[] = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        return name.startsWith('models/gemini-') && methods.includes('generateContent') && !GEMINI_SKIP_RE.test(name);
      })
      .map((m) => {
        const id = String(m.name).replace(/^models\//, '');
        const label = typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : id;
        return { id, label };
      });
    // Sort newest Gemini versions first (e.g. gemini-3 / gemini-2.5 before gemini-2.0 / 1.5)
    models.sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }));
    return models;
  }

  if (opts.runner === 'anthropic-api') {
    const url = base.endsWith('/v1') ? `${base}/models?limit=100` : `${base}/v1/models?limit=100`;
    const data = await fetchJson(fetchImpl, 'anthropic-api', url, {
      method: 'GET',
      headers: {
        'x-api-key': opts.apiKey!,
        'anthropic-version': '2023-06-01',
      },
      signal: opts.signal,
    });
    const raw: any[] = Array.isArray(data?.data) ? data.data : [];
    return raw
      .filter((m) => typeof m?.id === 'string' && m.id.trim())
      .map((m) => ({
        id: m.id.trim(),
        label: typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim() : m.id.trim(),
      }));
  }

  // OpenAI, OpenRouter, Ollama (OpenAI-compatible `GET /models`)
  const url = base.endsWith('/models') ? base : `${base}/models`;
  const headers: Record<string, string> = {};
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
  const data = await fetchJson(fetchImpl, opts.runner, url, { method: 'GET', headers, signal: opts.signal });
  const raw: any[] = Array.isArray(data?.data) ? data.data : [];

  if (opts.runner === 'openai-api') {
    return raw
      .filter((m) => typeof m?.id === 'string' && OPENAI_CHAT_RE.test(m.id) && !OPENAI_SKIP_RE.test(m.id))
      .sort((a, b) => (Number(b.created ?? 0) - Number(a.created ?? 0)) || String(b.id).localeCompare(String(a.id)))
      .map((m) => ({ id: m.id, label: m.id }));
  }

  if (opts.runner === 'openrouter') {
    return raw
      .filter((m) => typeof m?.id === 'string' && m.id.trim())
      .map((m) => ({
        id: m.id.trim(),
        label: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : m.id.trim(),
      }));
  }

  // Ollama / local OpenAI-compatible server
  return raw
    .filter((m) => typeof m?.id === 'string' && m.id.trim())
    .map((m) => ({ id: m.id.trim(), label: m.id.trim() }));
}
