import fs from 'node:fs/promises';
import path from 'node:path';
import type { QwriteSettings } from '@qwrite/core';
import { HttpError, Mutex } from './util.js';

export const DEFAULT_SETTINGS: QwriteSettings = { trackHuman: false, outsideEditAuthor: 'ask', authorColors: {} };

/** Longest author name accepted from a client. */
export const MAX_AUTHOR_NAME = 60;

/** A clean author name, or null when it is empty / not a string. */
export function cleanAuthorName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, MAX_AUTHOR_NAME) : null;
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
}

async function readJson(file: string): Promise<Record<string, any>> {
  try {
    const v = JSON.parse(await fs.readFile(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/**
 * Per-document settings, persisted in `.qwrite/settings.json` beside the
 * document as `{ "documents": { "<file name>": { ...QwriteSettings } } }`, so
 * several documents in one folder keep their own values. Unknown keys in the
 * file are preserved. One instance per open document.
 */
export class SettingsService {
  private lock = new Mutex();

  constructor(
    readonly dir: string,
    readonly name: string,
  ) {}

  get file(): string {
    return path.join(this.dir, '.qwrite', 'settings.json');
  }

  async get(): Promise<QwriteSettings> {
    const all = await readJson(this.file);
    const mine = all.documents?.[this.name];
    const out: QwriteSettings = { ...DEFAULT_SETTINGS, authorColors: {} };
    if (mine && typeof mine.trackHuman === 'boolean') out.trackHuman = mine.trackHuman;
    const oa = cleanAuthorName(mine?.outsideEditAuthor);
    if (oa) out.outsideEditAuthor = oa;
    if (mine?.authorColors && typeof mine.authorColors === 'object')
      for (const [k, v] of Object.entries(mine.authorColors)) if (Number.isInteger(v) && (v as number) >= 0) out.authorColors[k] = v as number;
    return out;
  }

  private async store(next: QwriteSettings): Promise<void> {
    const all = await readJson(this.file);
    const docs = all.documents && typeof all.documents === 'object' ? all.documents : {};
    all.documents = { ...docs, [this.name]: { ...(docs[this.name] ?? {}), ...next } };
    await writeJson(this.file, all);
  }

  /** Validate and store a partial update; returns the new settings. */
  patch(p: Partial<QwriteSettings>): Promise<QwriteSettings> {
    return this.lock.run(async () => {
      if (!p || typeof p !== 'object') throw new HttpError(400, 'settings must be an object');
      const next = await this.get();
      for (const [k, v] of Object.entries(p)) {
        if (k === 'trackHuman') {
          if (typeof v !== 'boolean') throw new HttpError(400, '`trackHuman` must be true or false');
          next.trackHuman = v;
        } else if (k === 'outsideEditAuthor') {
          const s = cleanAuthorName(v);
          if (!s) throw new HttpError(400, '`outsideEditAuthor` must be "ask", "me" or an author name');
          next.outsideEditAuthor = s.toLowerCase() === 'ask' ? 'ask' : s.toLowerCase() === 'me' ? 'me' : s;
        } else if (k === 'authorColors') {
          throw new HttpError(400, '`authorColors` is assigned by qwrite and cannot be set');
        } else throw new HttpError(400, `unknown setting: ${k}`);
      }
      await this.store(next);
      return next;
    });
  }

  /**
   * Give every name in `names` (in order) a colour slot, keeping existing ones: new names get the next
   * slot. Persisted, so colours never shuffle. Returns the full map and whether it changed.
   */
  ensureColors(names: string[]): Promise<{ colors: Record<string, number>; changed: boolean }> {
    return this.lock.run(async () => {
      const cur = await this.get();
      const colors = { ...cur.authorColors };
      let next = Object.values(colors).reduce((m, v) => Math.max(m, v + 1), 0);
      let changed = false;
      for (const n of names) {
        if (n in colors) continue;
        colors[n] = next++;
        changed = true;
      }
      if (changed) await this.store({ ...cur, authorColors: colors });
      return { colors, changed };
    });
  }
}

/**
 * Author overrides per commit, `.qwrite/attribution.json` beside the document:
 * `{ "<commit sha>": { "author": "...", "authorKind": "human" | "ai" } }`. Git
 * history is never rewritten; the overrides are applied when the version chain
 * is built. Shared by the documents of one folder (shas are unique).
 */
export class AttributionStore {
  private lock = new Mutex();

  constructor(readonly dir: string) {}

  get file(): string {
    return path.join(this.dir, '.qwrite', 'attribution.json');
  }

  async get(): Promise<Record<string, { author: string; authorKind: 'human' | 'ai' }>> {
    const raw = await readJson(this.file);
    const out: Record<string, { author: string; authorKind: 'human' | 'ai' }> = {};
    for (const [sha, v] of Object.entries(raw)) {
      const author = cleanAuthorName(v?.author);
      if (/^[0-9a-f]{40}$/.test(sha) && author && (v.authorKind === 'human' || v.authorKind === 'ai')) out[sha] = { author, authorKind: v.authorKind };
    }
    return out;
  }

  set(shas: string[], o: { author: string; authorKind: 'human' | 'ai' }): Promise<void> {
    return this.lock.run(async () => {
      const raw = await readJson(this.file);
      for (const s of shas) raw[s] = { author: o.author, authorKind: o.authorKind };
      await writeJson(this.file, raw);
    });
  }
}
