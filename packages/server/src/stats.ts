/**
 * Document statistics (GET /api/stats): the text measures of the current document and the
 * contribution of each author over its whole recorded history (core's documentStats and
 * historyStats), plus review outcomes from `.qwrite/review-log.jsonl` and comment activity.
 */
import fs from 'node:fs/promises';
import {
  documentStats,
  historyStats,
  parseComments,
  stripCommentsWithMap,
  type AuthorInfo,
  type OriginResponse,
  PRE_HISTORY_AUTHOR,
  isTemplateAuthor,
  type HistoryStats,
  type StatsAuthor,
  type StatsResponse,
} from '@qwrite/core';
import { handleOf, type DocService } from './doc.js';
import type { ReviewService } from './review.js';
import { OUTSIDE_IDENTITY } from './git.js';
import { verifyReviewLog } from './history.js';

const PROSE_KINDS = new Set(['heading', 'paragraph', 'list', 'blockquote', 'div', 'table', 'footnote-def', 'other']);

export class StatsService {
  private cache: { key: string; value: Omit<StatsResponse, 'generatedAt'> } | null = null;

  constructor(
    private doc: DocService,
    private review: ReviewService,
  ) {}

  /** The text that was in the file when QWrite started this document's history, and who it is credited to. */
  async origin(): Promise<OriginResponse> {
    const start = await this.doc.git.startVersion();
    if (!start) return { sha: null, words: 0, author: null, authorKind: null };
    const o = (await this.review.attribution.get())[start.sha];
    const words = historyStats([{ text: stripCommentsWithMap(start.text).text, author: '', authorKind: 'human' }]).preHistoryWords;
    return { sha: start.sha, words, author: o?.author ?? null, authorKind: o?.authorKind ?? null };
  }

  async stats(): Promise<StatsResponse> {
    const payload = await this.doc.load();
    const git = this.doc.git;
    const overrides = await this.review.attribution.get();
    const key = JSON.stringify([payload.version, await git.tipSha(), overrides, await this.logStamp()]);
    if (this.cache?.key === key) return { ...this.cache.value, generatedAt: new Date().toISOString() };

    const text = payload.text;
    const doc = documentStats(payload.blocks, payload.meta);
    const computed = await this.review.compute();
    const info = new Map<string, AuthorInfo>(computed.authors.map((a) => [a.name, a]));

    let hist: HistoryStats | null = null;
    let historyError: string | undefined;
    try {
      const versions = await git.fullHistory(text, overrides);
      hist = historyStats(versions.map((v) => ({ ...v, text: stripCommentsWithMap(v.text).text })));
    } catch (e) {
      historyError = e instanceof Error ? e.message : String(e);
    }

    // ---- authors: history order, then anyone else known (comments only) ----
    const names = hist ? hist.authors.map((a) => a.name) : [];
    const review = await this.reviewCounts();
    const comments = await this.commentCounts(text, computed.authors);
    for (const a of computed.authors) if (!names.includes(a.name) && ((comments.get(a.name) ?? 0) > 0 || review.has(a.name))) names.push(a.name);
    const authors: StatsAuthor[] = names.map((name) => {
      const h = hist?.authors.find((a) => a.name === name);
      const ai = info.get(name);
      const self = name === PRE_HISTORY_AUTHOR ? false : (h?.self ?? ai?.self ?? name === git.human.name);
      const r = review.get(name);
      return {
        finalWords: 0,
        draftedWords: 0,
        draftingWords: 0,
        editingWords: 0,
        insertedWords: 0,
        deletedWords: 0,
        selfDeletedWords: 0,
        kept: null,
        edits: 0,
        medianEditWords: 0,
        sentencesTouched: 0,
        sentencesSolo: 0,
        sentencesEdited: 0,
        sentencesRewritten: 0,
        firstEdit: null,
        lastEdit: null,
        activeDays: 0,
        ...(h ?? {}),
        name,
        kind: h?.kind ?? ai?.kind ?? 'ai',
        self,
        color: name === PRE_HISTORY_AUTHOR ? 'prehistory' : self ? 'human' : name === OUTSIDE_IDENTITY.name ? 'outside' : isTemplateAuthor(name) ? 'template' : (ai?.color ?? 'c0'),
        ...(name === PRE_HISTORY_AUTHOR ? { unknown: true } : {}),
        accepted: r?.accepted ?? 0,
        rejected: r?.rejected ?? 0,
        comments: comments.get(name) ?? 0,
      };
    });

    // ---- where each author's words are: sections and the authorship map ----
    const nA = authors.length;
    const sectionWords = doc.sections.map(() => new Array<number>(nA).fill(0));
    const blocks = payload.blocks.filter((b) => PROSE_KINDS.has(b.kind) || b.kind === 'yaml');
    const map: StatsResponse['map'] = [];
    if (hist) {
      const toReal = stripCommentsWithMap(text).toOriginal;
      const rows = blocks.map((b) => ({ b, runs: [] as Array<[number, number]> }));
      let bi = 0;
      let si = 0;
      for (let k = 0; k < hist.wordPos.length; k++) {
        const at = toReal(hist.wordPos[k], 'start');
        const a = hist.wordAuthor[k];
        while (si < doc.sections.length && doc.sections[si].end <= at) si++;
        if (si < doc.sections.length && doc.sections[si].start <= at) sectionWords[si][a]++;
        while (bi < rows.length && rows[bi].b.end <= at) bi++;
        if (bi < rows.length && rows[bi].b.start <= at) {
          const runs = rows[bi].runs;
          const last = runs[runs.length - 1];
          if (last && last[0] === a) last[1]++;
          else runs.push([a, 1]);
        }
      }
      for (const { b, runs } of rows) {
        if (!runs.length) continue;
        const section = doc.sections.findIndex((s) => s.start <= b.start && b.start < s.end);
        const head = b.ast?.[0]?.t === 'Header' ? b.source.replace(/\{[^}]*\}\s*$/, '').replace(/^#+\s*/, '').trim() : undefined;
        map.push({ kind: b.kind, ...(head ? { label: head.slice(0, 80) } : b.kind === 'yaml' ? { label: 'Front matter' } : {}), section, runs });
      }
    }

    const threads = parseComments(text);
    const [reviewLog, inputTel] = await Promise.all([
      verifyReviewLog(this.review.logPath).catch(() => ({ total: 0, hashed: 0, legacy: 0, valid: true, brokenAt: [] })),
      git.inputTelemetry().catch(() => ({ charsTyped: 0, charsPasted: 0, pasteCount: 0 })),
    ]);
    const outsideEdits = authors.find((a) => a.name === OUTSIDE_IDENTITY.name)?.edits ?? 0;
    const overrideCommits = Object.keys(overrides).length;
    const value: Omit<StatsResponse, 'generatedAt'> = {
      name: payload.name,
      path: payload.path,
      title: typeof payload.meta.title === 'string' ? payload.meta.title : payload.name,
      user: git.human.name,
      historyMode: git.mode,
      branch: await git.currentBranch().catch(() => null),
      doc,
      history: hist
        ? {
            versions: hist.versions,
            preHistoryWords: hist.preHistoryWords,
            firstDate: hist.firstDate,
            lastDate: hist.lastDate,
            deletions: padMatrix(hist.deletions, nA),
            timeline: hist.timeline.map((p) => ({ date: p.date, words: pad(p.words, nA) })),
            activity: hist.activity.map((d) => ({ day: d.day, words: pad(d.words, nA) })),
            sentences: hist.sentences,
            coarsened: hist.coarsened,
          }
        : null,
      ...(historyError ? { historyError } : {}),
      authors,
      sectionWords,
      map,
      openComments: threads.length,
      resolvedComments: (await this.doc.resolvedComments()).length,
      origin: await this.origin().then((o) => ({ sha: o.sha, words: o.words, author: o.author })),
      integrity: {
        reviewLog,
        ...inputTel,
        overrideCommits,
        outsideEdits,
      },
    };
    this.cache = { key, value };
    return { ...value, generatedAt: new Date().toISOString() };
  }

  /** Size + mtime of the review log, so a new accept/reject invalidates the cache. */
  private async logStamp(): Promise<string> {
    try {
      const s = await fs.stat(this.review.logPath);
      return `${s.size}:${s.mtimeMs}`;
    } catch {
      return '';
    }
  }

  private async reviewCounts(): Promise<Map<string, { accepted: number; rejected: number }>> {
    const out = new Map<string, { accepted: number; rejected: number }>();
    let raw = '';
    try {
      raw = await fs.readFile(this.review.logPath, 'utf8');
    } catch {
      return out;
    }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as { action?: string; author?: string; document?: string };
        if (r.document && r.document !== this.doc.name) continue;
        if (!r.author || (r.action !== 'accept' && r.action !== 'reject')) continue;
        const e = out.get(r.author) ?? { accepted: 0, rejected: 0 };
        if (r.action === 'accept') e.accepted++;
        else e.rejected++;
        out.set(r.author, e);
      } catch {
        /* a damaged line */
      }
    }
    return out;
  }

  /** Comment entries per author name (handles mapped through the known authors), open and resolved. */
  private async commentCounts(text: string, authors: AuthorInfo[]): Promise<Map<string, number>> {
    const byHandle = new Map<string, string>();
    for (const a of authors) byHandle.set(a.handle, a.name);
    byHandle.set(handleOf(this.doc.git.human.name), this.doc.git.human.name);
    const out = new Map<string, number>();
    const add = (h: string) => {
      const name = byHandle.get(h) ?? h;
      out.set(name, (out.get(name) ?? 0) + 1);
    };
    for (const t of parseComments(text)) for (const e of t.entries) if (e.author && e.author !== 'unknown') add(e.author);
    for (const r of await this.doc.resolvedComments()) for (const e of r.entries ?? []) if (e.author && e.author !== 'unknown') add(e.author);
    return out;
  }
}

function pad(xs: number[], n: number): number[] {
  return xs.length >= n ? xs : [...xs, ...new Array<number>(n - xs.length).fill(0)];
}

function padMatrix(m: number[][], n: number): number[][] {
  const out = m.map((r) => pad(r, n));
  while (out.length < n) out.push(new Array<number>(n).fill(0));
  return out;
}
