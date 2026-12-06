/**
 * Pictures for the start screen and the template lists: a document's own first page, and templates that come
 * without a `thumbnail.png`. Each takes Quarto some seconds, so they are drawn in the background, two at a time,
 * and kept in `~/.qwrite/thumbs/` until the document or template changes. Documents are drawn from a scratch copy:
 * nothing is written in their folders, and their code never runs.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { splitExtensionFormat, stripComments } from '@qwrite/core';
import type { TemplateInfo } from '@qwrite/core/types';
import { patchYamlText, yamlParts } from './doc.js';
import { gatherDocument } from './docfolder.js';
import { BUNDLED_DIR, DEFAULT_TEMPLATE, drawFirstPage, findExtensionDir, formatKeys, GENERATOR_VERSION, installStyles, makeTemplateThumbnail, SPEC_FILE, STARTER_FILE, STYLES_NAME, THUMB_FILE, withStyleFormats } from './template.js';

type Obj = Record<string, unknown>;

/** The text without code that runs (a fenced block is kept when it is only shown) and without its engine's settings. */
export function withoutCode(text: string): string {
  const out: string[] = [];
  let fence: { mark: string; drop: boolean } | null = null;
  for (const line of text.split('\n')) {
    const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence && m) {
      fence = { mark: m[1], drop: /^\s*\{[a-z]/i.test(m[2]) };
      if (!fence.drop) out.push(line);
      continue;
    }
    const drop = fence?.drop;
    if (fence && m && m[1].startsWith(fence.mark) && !m[2].trim()) fence = null;
    if (!drop) out.push(line);
  }
  const t = out.join('\n').replace(/`(\{?)(r|python|julia)(\}?) [^`\n]+`/g, (s, a, _l, b) => ((a === '{') === (b === '}') ? '…' : s));
  const p = yamlParts(t);
  return p ? p.open + patchYamlText(p.inner, {}, ['engine', 'jupyter', 'knitr', 'execute']) + p.close + p.rest : t;
}

/** Page 1 of a document as its PDF export would have it, saved as `<into>/thumbnail.png`. */
export async function makeDocumentThumbnail(docPath: string, into: string): Promise<string> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-thumb-'));
  try {
    await fs.writeFile(path.join(work, '_quarto.yml'), 'project:\n  type: default\n', 'utf8');
    let text = withoutCode(stripComments((await fs.readFile(docPath, 'utf8')).replace(/\r\n/g, '\n')));
    const p = yamlParts(text);
    const meta = ((p && YAML.parse(p.inner)) ?? {}) as Obj;
    text = (await gatherDocument(docPath, text, meta, work, 'page.qmd')).text;
    if (!fsSync.existsSync(path.join(work, '_extensions', STYLES_NAME, SPEC_FILE))) await installStyles(work, path.join(BUNDLED_DIR, DEFAULT_TEMPLATE));
    text = withStyleFormats(text);
    // As in an export: Typst refuses references to sections without numbers.
    const q = yamlParts(text);
    if (q && /@sec-/.test(text) && !('number-sections' in meta)) text = q.open + patchYamlText(q.inner, { 'number-sections': true }, []) + q.close + q.rest;
    await fs.writeFile(path.join(work, 'page.qmd'), text, 'utf8');
    return await drawFirstPage(work, 'page', into);
  } finally {
    await fs.rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

const hash = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const stamp = (f: string) => {
  const s = fsSync.statSync(f, { throwIfNoEntry: false });
  return s ? `${s.mtimeMs}:${s.size}` : '';
};

export interface Thumb {
  /** Changes with the picture; null: none yet. */
  file: string | null;
  /** A newer one is being drawn. */
  pending: boolean;
}

export class ThumbService {
  private queue: Array<{ id: string; file: string; make: (into: string) => Promise<string> }> = [];
  private now = new Set<string>();
  private failed = new Set<string>();
  private closed = false;

  constructor(readonly dir: string) {}

  /** The picture kept for `id`, whatever its version. */
  private kept(id: string): string | null {
    try {
      const f = fsSync.readdirSync(this.dir).find((n) => n.startsWith(`${id}-`) && n.endsWith('.png'));
      return f ? path.join(this.dir, f) : null;
    } catch {
      return null;
    }
  }

  private get(id: string, version: string, draw: boolean, make: (into: string) => Promise<string>): Thumb {
    const file = path.join(this.dir, `${id}-${hash(`${GENERATOR_VERSION} ${version}`)}.png`);
    if (fsSync.existsSync(file)) return { file, pending: false };
    const pending = draw && !this.closed && !this.failed.has(file);
    if (pending && !this.now.has(file) && !this.queue.some((q) => q.file === file)) {
      this.queue = this.queue.filter((q) => q.id !== id);
      this.queue.push({ id, file, make });
      this.next();
    }
    return { file: this.kept(id), pending };
  }

  private next(): void {
    if (this.now.size >= 2) return;
    const q = this.queue.shift();
    if (!q) return;
    this.now.add(q.file);
    void (async () => {
      const into = await fs.mkdtemp(path.join(os.tmpdir(), 'qwrite-thumb-out-'));
      try {
        const made = await q.make(into);
        await fs.mkdir(this.dir, { recursive: true });
        const old = this.kept(q.id);
        await fs.copyFile(made, q.file);
        if (old && old !== q.file) await fs.rm(old, { force: true });
      } finally {
        await fs.rm(into, { recursive: true, force: true }).catch(() => {});
      }
    })()
      .catch((e) => {
        // Not tried again until it changes (or QWrite restarts).
        this.failed.add(q.file);
        console.error('[qwrite] thumbnail:', (e as Error).message);
      })
      .finally(() => {
        this.now.delete(q.file);
        this.next();
      });
    this.next();
  }

  /** A document's first page. `draw`: make it when there is none or the document has changed. */
  document(docPath: string, meta: Obj, draw: boolean): Thumb {
    const used = formatKeys(meta).map((k) => splitExtensionFormat(k)?.template).find(Boolean);
    const styles = used ? findExtensionDir(path.dirname(docPath), used)?.dir : null;
    const version = `${stamp(docPath)} ${styles ? stamp(path.join(styles, SPEC_FILE)) : ''}`;
    return this.get(`doc${hash(path.resolve(docPath).toLowerCase())}`, version, draw, (into) => makeDocumentThumbnail(docPath, into));
  }

  /** A template's first page, when it has no picture of its own. */
  template(t: Pick<TemplateInfo, 'name' | 'dir'>, draw: boolean): Thumb {
    const version = `${stamp(path.join(t.dir, SPEC_FILE))} ${stamp(path.join(t.dir, STARTER_FILE))}`;
    return this.get(`tpl${hash(path.resolve(t.dir).toLowerCase())}`, version, draw, (into) => makeTemplateThumbnail(t.name, into, { from: t.dir }));
  }

  /** The picture as a template's card shows it: its own `thumbnail.png`, else the one drawn here. */
  ofTemplateDir(dir: string): string | null {
    const own = path.join(dir, THUMB_FILE);
    return fsSync.existsSync(path.join(dir, SPEC_FILE)) && fsSync.existsSync(own) ? own : this.kept(`tpl${hash(path.resolve(dir).toLowerCase())}`);
  }

  ofDocument(docPath: string): string | null {
    return this.kept(`doc${hash(path.resolve(docPath).toLowerCase())}`);
  }

  close(): void {
    this.closed = true;
    this.queue = [];
  }
}
