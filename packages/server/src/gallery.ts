/**
 * The start screen's gallery of recent documents (docs/TEMPLATES_PLAN.md, phase 1b): each recent document as a
 * card, read from its front matter (title, subtitle, authors, the qwrite template its formats use), with a picture
 * of its first page (thumbs.ts), or of its template's until that is drawn.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { countWords, isSlideFormat, splitExtensionFormat } from '@qwrite/core';
import type { RecentCard, RecentDoc } from '@qwrite/core/types';
import { yamlParts } from './doc.js';
import { hasOwnFolder } from './docfolder.js';
import type { ThumbService } from './thumbs.js';
import { findExtensionDir, formatKeys, parentTemplate, readSpec, sourceTemplateDir, templateThumbnail } from './template.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

function text(v: unknown): string | null {
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number') return String(v);
  return null;
}

/** Authors' names from `author:` (a name, a list of names, or Quarto's {name: …} objects). */
export function authorNames(v: unknown): string | null {
  const list = Array.isArray(v) ? v : v == null ? [] : [v];
  const names = list.map((a) => (typeof a === 'string' ? a : isObj(a) ? (text(a.name) ?? (isObj(a.name) ? text(a.name.literal) : null)) : null)).filter(Boolean);
  return names.length ? names.join(', ') : null;
}

/** The qwrite template a document's formats use, if any. */
function templateOf(meta: Obj): string | null {
  for (const k of formatKeys(meta)) {
    const x = splitExtensionFormat(k);
    if (x) return x.template;
  }
  return null;
}

/** Where a document is: its own folder, else its file; inside the home folder, from there. */
export function placeOf(docPath: string, home = os.homedir()): string {
  const p = hasOwnFolder(docPath) ? path.dirname(docPath) : docPath;
  const rel = path.relative(home, p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p;
}

export async function recentCard(r: RecentDoc, thumbs: ThumbService, draw = false): Promise<RecentCard | null> {
  let raw: string;
  let modified = r.openedAt;
  try {
    const [t, st] = await Promise.all([fs.readFile(r.path, 'utf8'), fs.stat(r.path)]);
    raw = t;
    modified = st.mtime.toISOString();
  } catch {
    return null;
  }
  const parts = yamlParts(raw.replace(/\r\n/g, '\n'));
  let meta: Obj = {};
  try {
    const m = parts ? YAML.parse(parts.inner) : null;
    if (isObj(m)) meta = m;
  } catch {
    /* not valid YAML: no metadata */
  }
  const used = templateOf(meta);
  const parent = used ? parentTemplate(path.dirname(r.path), used) : null;
  const template = parent?.name ?? used;
  let templateTitle: string | null = parent?.title ?? null;
  let templateKind: 'document' | 'slides' | null = null;
  if (template) {
    const dir = path.dirname(r.path);
    const found = findExtensionDir(dir, template);
    const src = found?.hasSpec ? found.dir : sourceTemplateDir(template);
    const spec = src ? await readSpec(src).then((s) => s.parsed.spec, () => null) : null;
    templateTitle ??= spec?.title ?? null;
    templateKind = spec?.kind ?? null;
  }
  // A deck: its template says so, else its first format is a slide format (mirrors isDeck in the web app).
  const first = formatKeys(meta)[0];
  const kind = templateKind === 'slides' || (!!first && isSlideFormat(first)) ? 'slides' : 'document';
  const own = thumbs.document(r.path, meta, draw);
  return {
    ...r,
    title: text(meta.title),
    subtitle: text(meta.subtitle),
    author: authorNames(meta.author),
    template,
    templateTitle,
    kind,
    thumb: own.file ? path.basename(own.file) : template && templateThumbnail(path.dirname(r.path), template) ? 'template' : null,
    thumbPending: own.pending,
    place: placeOf(r.path),
    modified,
    words: countWords(parts ? parts.rest : raw),
  };
}

export async function recentCards(list: RecentDoc[], thumbs: ThumbService, draw = false): Promise<RecentCard[]> {
  const out = await Promise.all(list.map((r) => recentCard(r, thumbs, draw).catch(() => null)));
  return out.filter((c): c is RecentCard => !!c);
}

/** The picture for a recent document's card, when the path is one of the recent documents. */
export function recentThumb(list: RecentDoc[], thumbs: ThumbService, docPath: string, template: string): string | null {
  const hit = list.find((r) => path.resolve(r.path).toLowerCase() === path.resolve(docPath).toLowerCase());
  return hit ? (thumbs.ofDocument(hit.path) ?? templateThumbnail(path.dirname(hit.path), template)) : null;
}
