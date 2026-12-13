/**
 * Machine-level API key storage for direct AI API providers (`~/.qwrite/ai-keys.json`).
 *
 * Keys are stored separately from `ai-config.json` (and never inside a document repository)
 * with owner-only file permissions (0600 on POSIX). Raw keys are never returned over HTTP;
 * callers receive only `hasApiKey`, `apiKeySource`, and a masked `apiKeyHint`.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AiApiRunnerId } from '@qwrite/core';
import { HttpError, Mutex } from './util.js';

export const AI_API_RUNNER_IDS: readonly AiApiRunnerId[] = [
  'anthropic-api',
  'openai-api',
  'gemini-api',
  'openrouter',
  'ollama',
];

const ENV_VARS: Record<AiApiRunnerId, readonly string[]> = {
  'anthropic-api': ['ANTHROPIC_API_KEY'],
  'openai-api': ['OPENAI_API_KEY'],
  'gemini-api': ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  ollama: ['OLLAMA_API_KEY'],
};

export function primaryEnvVarFor(runner: AiApiRunnerId): string {
  return ENV_VARS[runner][0];
}

export function isApiRunnerId(id: string): id is AiApiRunnerId {
  return (AI_API_RUNNER_IDS as readonly string[]).includes(id);
}

export function maskApiKey(key: string): string {
  const k = key.trim();
  if (!k) return '';
  if (k.length <= 8) return '••••' + k.slice(-2);
  const head = k.slice(0, Math.min(7, k.length - 4));
  const tail = k.slice(-4);
  return `${head}…${tail}`;
}

export interface ResolvedApiKey {
  key: string | null;
  source: 'stored' | 'env' | 'none';
  hint?: string;
  envVar?: string;
}

export class AiKeyStore {
  private readonly lock = new Mutex();
  private cache: Partial<Record<AiApiRunnerId, string>> | null = null;

  constructor(
    readonly qwriteDir: string,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  get file(): string {
    return path.join(this.qwriteDir, 'ai-keys.json');
  }

  private readSync(): Partial<Record<AiApiRunnerId, string>> {
    if (!fsSync.existsSync(this.file)) return {};
    try {
      const parsed = JSON.parse(fsSync.readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out: Partial<Record<AiApiRunnerId, string>> = {};
      for (const id of AI_API_RUNNER_IDS) {
        const v = parsed[id];
        if (typeof v === 'string' && v.trim()) out[id] = v.trim();
      }
      return out;
    } catch {
      return {};
    }
  }

  private stored(): Partial<Record<AiApiRunnerId, string>> {
    if (!this.cache) this.cache = this.readSync();
    return this.cache;
  }

  resolve(runner: AiApiRunnerId): ResolvedApiKey {
    const saved = this.stored()[runner];
    if (saved) {
      return { key: saved, source: 'stored', hint: maskApiKey(saved) };
    }
    for (const envName of ENV_VARS[runner]) {
      const val = this.env[envName]?.trim();
      if (val) {
        return { key: val, source: 'env', hint: `From ${envName}`, envVar: envName };
      }
    }
    return { key: null, source: 'none', envVar: ENV_VARS[runner][0] };
  }

  setKey(runner: AiApiRunnerId, rawKey: string | null | undefined): Promise<ResolvedApiKey> {
    if (!isApiRunnerId(runner)) {
      throw new HttpError(400, `Unsupported API provider: ${String(runner)}`);
    }
    return this.lock.run(async () => {
      const cur = { ...this.stored() };
      const cleaned = typeof rawKey === 'string' ? rawKey.replace(/[\r\n\u0000-\u001f\u007f]+/g, '').trim() : '';
      if (cleaned) {
        if (cleaned.length > 512) throw new HttpError(400, 'API key is unexpectedly long.');
        cur[runner] = cleaned;
      } else {
        delete cur[runner];
      }
      await fs.mkdir(this.qwriteDir, { recursive: true });
      const tmp = `${this.file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(cur, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, this.file);
      try {
        await fs.chmod(this.file, 0o600);
      } catch {
        /* chmod may be a no-op on Windows */
      }
      this.cache = cur;
      return this.resolve(runner);
    });
  }
}
