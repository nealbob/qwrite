/**
 * The start screen's gallery of recent documents (docs/TEMPLATES_PLAN.md, phase 1b): each recent document as a
 * card, read from its front matter (title, subtitle, authors, the qwrite template its formats use), with the
 * template's picture when it has one. A document's own first page is not rendered here (that would be a
 * Quarto render per card).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { countWords, splitExtensionFormat } from '@qwrite/core';
import type { RecentCard, RecentDoc } from '@qwrite/core/types';
import { yamlParts } from './doc.js';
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

export async function recentCard(r: RecentDoc): Promise<RecentCard | null> {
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
  if (template && !templateTitle) {
    const dir = path.dirname(r.path);
    const found = findExtensionDir(dir, template);
    const src = found?.hasSpec ? found.dir : sourceTemplateDir(template);
    if (src) templateTitle = await readSpec(src).then((s) => s.parsed.spec.title, () => null);
  }
  return {
    ...r,
    title: text(meta.title),
    subtitle: text(meta.subtitle),
    author: authorNames(meta.author),
    template,
    templateTitle,
    thumb: !!template && !!templateThumbnail(path.dirname(r.path), template),
    modified,
    words: countWords(parts ? parts.rest : raw),
  };
}

export async function recentCards(list: RecentDoc[]): Promise<RecentCard[]> {
  const out = await Promise.all(list.map((r) => recentCard(r).catch(() => null)));
  return out.filter((c): c is RecentCard => !!c);
}

/** The picture for a recent document's card: its template's, when the path is one of the recent documents. */
export function recentThumb(list: RecentDoc[], docPath: string, template: string): string | null {
  const hit = list.find((r) => path.resolve(r.path).toLowerCase() === path.resolve(docPath).toLowerCase());
  return hit ? templateThumbnail(path.dirname(hit.path), template) : null;
}
