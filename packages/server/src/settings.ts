import fs from 'node:fs/promises';
import path from 'node:path';
import type { CodeSettings, QwriteSettings } from '@qwrite/core';
import { HttpError, Mutex } from './util.js';

export const DEFAULT_SETTINGS: QwriteSettings = {
  trackHuman: false,
  outsideEditAuthor: 'ask',
  authorColors: {},
  historyMode: 'side',
  companionFiles: 'commit',
  syncReviewState: false,
  backgroundFetch: false,
  autoSync: false,
  authorKinds: {},
};

export const DEFAULT_CODE_SETTINGS: CodeSettings = { python: null, r: null, exportRunsCode: false, agentRunsCode: false };

/** True when `filePath`'s basename is an expected Python or Rscript executable. */
export function isAllowedInterpreterName(what: string, filePath: string): boolean {
  const base = path.basename(filePath);
  if (what === 'python') return /^python(?:\d+(?:\.\d+)*)?(?:\.exe)?$/i.test(base);
  if (what === 'r') return /^rscript(?:\.exe)?$/i.test(base);
  return false;
}

/** An interpreter path from a client: null/'' clears it; otherwise it must name an existing interpreter file or environment folder. */
export async function cleanInterpreterPath(v: unknown, what: string): Promise<string | null> {
  if (v === null || v === '') return null;
  if (typeof v !== 'string') throw new HttpError(400, `\`${what}\` must be a path or null`);
  // Pasted from Explorer ("Copy as path") the path comes quoted.
  const s = v.trim().replace(/^"(.*)"$/, '$1').trim();
  if (!s) return null;
  if (s.length > 1024 || /[\u0000-\u001f\u007f]/.test(s)) throw new HttpError(400, `\`${what}\` is not a valid path`);
  if (!path.isAbsolute(s)) throw new HttpError(400, `\`${what}\` must be a full path, e.g. C:\\Users\\me\\miniconda3\\envs\\paper\\python.exe`);
  let st;
  try {
    st = await fs.stat(s);
  } catch {
    throw new HttpError(400, `${what === 'python' ? 'Python' : 'R'} not found: ${s}`);
  }
  if (!st.isDirectory() && !isAllowedInterpreterName(what, s)) {
    throw new HttpError(
      400,
      `\`${what}\` must be a folder or ${what === 'python' ? 'a python executable (python / python3 / python.exe)' : 'Rscript (Rscript / Rscript.exe)'}`,
    );
  }
  return s;
}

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
  /**
   * Where author colour slots are kept on this machine (inside the git dir, set once the repository
   * is known). Colours are a display detail: keeping them out of the committed settings file means
   * a new author never makes the document "uncommitted" and two clones never conflict over them.
   * `authorColors` already in settings.json (older versions) are still read.
   */
  localFile?: string;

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
    const out: QwriteSettings = { ...DEFAULT_SETTINGS, authorColors: {}, authorKinds: {} };
    if (mine && typeof mine.trackHuman === 'boolean') out.trackHuman = mine.trackHuman;
    const oa = cleanAuthorName(mine?.outsideEditAuthor);
    if (oa) out.outsideEditAuthor = oa;
    if (mine?.authorColors && typeof mine.authorColors === 'object')
      for (const [k, v] of Object.entries(mine.authorColors)) if (Number.isInteger(v) && (v as number) >= 0) out.authorColors[k] = v as number;
    if (this.localFile) {
      const local = await readJson(this.localFile);
      if (local.authorColors && typeof local.authorColors === 'object')
        for (const [k, v] of Object.entries(local.authorColors)) if (Number.isInteger(v) && (v as number) >= 0) out.authorColors[k] = v as number;
    }
    if (mine?.historyMode === 'side' || mine?.historyMode === 'direct') out.historyMode = mine.historyMode;
    if (mine?.companionFiles === 'commit' || mine?.companionFiles === 'ignore') out.companionFiles = mine.companionFiles;
    if (typeof mine?.syncReviewState === 'boolean') out.syncReviewState = mine.syncReviewState;
    if (typeof mine?.backgroundFetch === 'boolean') out.backgroundFetch = mine.backgroundFetch;
    if (typeof mine?.autoSync === 'boolean') out.autoSync = mine.autoSync;
    if (mine?.authorKinds && typeof mine.authorKinds === 'object')
      for (const [k, v] of Object.entries(mine.authorKinds)) if (v === 'ai' || v === 'human') out.authorKinds[k] = v;
    return out;
  }

  /** Whether historyMode was ever stored for this document (absent: the default, side). */
  async hasStored(key: keyof QwriteSettings): Promise<boolean> {
    const all = await readJson(this.file);
    return !!all.documents?.[this.name] && key in all.documents[this.name];
  }

  private async store(next: QwriteSettings): Promise<void> {
    const all = await readJson(this.file);
    const docs = all.documents && typeof all.documents === 'object' ? all.documents : {};
    const entry: Record<string, unknown> = { ...(docs[this.name] ?? {}), ...next };
    if (this.localFile) {
      // colours live in the local file; leave whatever the shared file had
      if (docs[this.name]?.authorColors) entry.authorColors = docs[this.name].authorColors;
      else delete entry.authorColors;
    }
    all.documents = { ...docs, [this.name]: entry };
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
        } else if (k === 'historyMode') {
          if (v !== 'side' && v !== 'direct') throw new HttpError(400, '`historyMode` must be "side" or "direct"');
          next.historyMode = v;
        } else if (k === 'companionFiles') {
          if (v !== 'commit' && v !== 'ignore') throw new HttpError(400, '`companionFiles` must be "commit" or "ignore"');
          next.companionFiles = v;
        } else if (k === 'syncReviewState' || k === 'backgroundFetch' || k === 'autoSync') {
          if (typeof v !== 'boolean') throw new HttpError(400, `\`${k}\` must be true or false`);
          next[k] = v;
        } else if (k === 'authorKinds') {
          if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, '`authorKinds` must be an object of identity -> "ai" | "human" | null');
          const kinds = { ...next.authorKinds };
          for (const [id, kind] of Object.entries(v as Record<string, unknown>)) {
            const key = cleanAuthorName(id)?.toLowerCase();
            if (!key) throw new HttpError(400, 'empty identity in `authorKinds`');
            if (kind === null) delete kinds[key];
            else if (kind === 'ai' || kind === 'human') kinds[key] = kind;
            else throw new HttpError(400, `\`authorKinds.${id}\` must be "ai", "human" or null`);
          }
          next.authorKinds = kinds;
        } else if (k === 'authorColors') {
          throw new HttpError(400, '`authorColors` is assigned by qwrite and cannot be set');
        } else throw new HttpError(400, `unknown setting: ${k}`);
      }
      await this.store(next);
      return next;
    });
  }

  /** Code-execution settings: on this computer only (the local file), never in the committed settings.json. */
  async getCode(): Promise<CodeSettings> {
    const raw = this.localFile ? ((await readJson(this.localFile)).code ?? {}) : this.memoryCode;
    const out: CodeSettings = { ...DEFAULT_CODE_SETTINGS };
    for (const k of ['python', 'r'] as const) if (typeof raw[k] === 'string' && raw[k]) out[k] = raw[k];
    for (const k of ['exportRunsCode', 'agentRunsCode'] as const) if (typeof raw[k] === 'boolean') out[k] = raw[k];
    return out;
  }

  /** Validate and store a partial update of the code settings; returns them. */
  patchCode(p: Partial<CodeSettings>): Promise<CodeSettings> {
    return this.lock.run(async () => {
      if (!p || typeof p !== 'object') throw new HttpError(400, 'code settings must be an object');
      const next = await this.getCode();
      for (const [k, v] of Object.entries(p)) {
        if (k === 'python' || k === 'r') next[k] = await cleanInterpreterPath(v, k);
        else if (k === 'exportRunsCode' || k === 'agentRunsCode') {
          if (typeof v !== 'boolean') throw new HttpError(400, `\`${k}\` must be true or false`);
          next[k] = v;
        } else throw new HttpError(400, `unknown code setting: ${k}`);
      }
      if (this.localFile) await this.writeLocal({ code: next });
      else this.memoryCode = { ...next };
      return next;
    });
  }

  /** Code settings when there is no local file (no git dir yet): kept in memory only. */
  private memoryCode: Record<string, any> = {};

  /** Merge `patch` into the local file, keeping its other keys. */
  private async writeLocal(patch: Record<string, unknown>): Promise<void> {
    const cur = await readJson(this.localFile!);
    await writeJson(this.localFile!, { ...cur, document: this.name, ...patch });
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
      if (changed) {
        if (this.localFile) await this.writeLocal({ authorColors: colors });
        else await this.store({ ...cur, authorColors: colors });
      }
      return { colors, changed };
    });
  }
}

/**
 * Author overrides per commit, `.qwrite/attribution.json` beside the document:
 * `{ "<commit sha>": { "author": "...", "authorKind": "human" | "ai", "self"?: false } }` (`self: false`: a human
 * author who is not the user, such as a template's starting text). Git
 * history is never rewritten; the overrides are applied when the version chain
 * is built. Shared by the documents of one folder (shas are unique).
 */
export class AttributionStore {
  private lock = new Mutex();

  constructor(readonly dir: string) {}

  get file(): string {
    return path.join(this.dir, '.qwrite', 'attribution.json');
  }

  async get(): Promise<Record<string, { author: string; authorKind: 'human' | 'ai'; self?: boolean }>> {
    const raw = await readJson(this.file);
    const out: Record<string, { author: string; authorKind: 'human' | 'ai'; self?: boolean }> = {};
    for (const [sha, v] of Object.entries(raw)) {
      const author = cleanAuthorName(v?.author);
      if (/^[0-9a-f]{40}$/.test(sha) && author && (v.authorKind === 'human' || v.authorKind === 'ai')) out[sha] = { author, authorKind: v.authorKind, ...(v.self === false ? { self: false } : {}) };
    }
    return out;
  }

  /** Copy overrides to new shas (old -> new), e.g. after commits were replayed onto side history. */
  remap(map: Record<string, string>): Promise<void> {
    return this.lock.run(async () => {
      const raw = await readJson(this.file);
      let changed = false;
      for (const [from, to] of Object.entries(map))
        if (raw[from] && !raw[to]) {
          raw[to] = raw[from];
          changed = true;
        }
      if (changed) await writeJson(this.file, raw);
    });
  }

  set(shas: string[], o: { author: string; authorKind: 'human' | 'ai'; self?: boolean }): Promise<void> {
    return this.lock.run(async () => {
      const raw = await readJson(this.file);
      for (const s of shas) raw[s] = { author: o.author, authorKind: o.authorKind, ...(o.self === false ? { self: false } : {}) };
      await writeJson(this.file, raw);
    });
  }
}
