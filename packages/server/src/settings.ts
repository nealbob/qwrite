import fs from 'node:fs/promises';
import path from 'node:path';
import type { QwriteSettings } from '@qwrite/core';
import { HttpError, Mutex } from './util.js';

export const DEFAULT_SETTINGS: QwriteSettings = { trackHuman: false };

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

  private async readAll(): Promise<Record<string, any>> {
    try {
      const v = JSON.parse(await fs.readFile(this.file, 'utf8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  }

  async get(): Promise<QwriteSettings> {
    const all = await this.readAll();
    const mine = all.documents?.[this.name];
    const out: QwriteSettings = { ...DEFAULT_SETTINGS };
    if (mine && typeof mine.trackHuman === 'boolean') out.trackHuman = mine.trackHuman;
    return out;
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
        } else throw new HttpError(400, `unknown setting: ${k}`);
      }
      const all = await this.readAll();
      const docs = all.documents && typeof all.documents === 'object' ? all.documents : {};
      all.documents = { ...docs, [this.name]: { ...(docs[this.name] ?? {}), ...next } };
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(all, null, 2) + '\n', 'utf8');
      await fs.rename(tmp, this.file);
      return next;
    });
  }
}
