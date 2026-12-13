/**
 * Short-term document history & review-log integrity (docs/AI_PLAN.md, Phase 1):
 * - SHA-256 hash chaining for `.qwrite/review-log.jsonl` (append + verify).
 * - Curated document history built from the review log, resolved comment threads,
 *   and AI edits later rewritten by hand in git history, filtered to surviving text.
 * - Compact history digest for `get_document` and rejected-span warnings for `propose_edit`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  REJECT_REASONS,
  diffTokens,
  isSelf,
  stripCommentsWithMap,
  tokenize,
  type AuthorKind,
  type Change,
  type RejectReason,
  type Version,
} from '@qwrite/core';
import type { ResolvedComment } from './doc.js';

export interface ReviewLogEntry {
  timestamp: string;
  action: 'accept' | 'reject';
  document?: string;
  reviewer: string;
  change: Change;
  author: string;
  authorKind: AuthorKind;
  rationale: string | null;
  reason?: RejectReason;
  note?: string;
  bulk?: boolean;
  contextBefore?: string;
  contextAfter?: string;
  prevHash?: string | null;
  hash?: string;
}

export interface ReviewLogIntegrity {
  total: number;
  hashed: number;
  legacy: number;
  valid: boolean;
  brokenAt: number[];
}

export interface HandRewrite {
  aiAuthor: string;
  aiText: string;
  humanText: string;
  aiRationale: string | null;
  date: string | null;
}

export interface HistoryReviewItem {
  timestamp: string;
  action: 'accept' | 'reject';
  author: string;
  authorKind: AuthorKind;
  reviewer: string;
  kind: Change['kind'];
  deleted: string;
  inserted: string;
  rationale: string | null;
  reason?: RejectReason;
  note?: string;
  bulk?: boolean;
}

export interface DocumentHistoryResult {
  section?: string;
  rejected: HistoryReviewItem[];
  accepted: HistoryReviewItem[];
  rewritten: HandRewrite[];
  resolvedComments: Array<{
    id: string;
    anchor: string;
    entries: ResolvedComment['entries'];
    resolvedBy: string;
    resolvedAt: string;
  }>;
  logIntegrity: ReviewLogIntegrity;
}

export interface RejectedOverlap {
  entry: ReviewLogEntry;
  similarProposal: boolean;
}

const CONTEXT_CHARS = 60;
const MAX_NOTE_CHARS = 300;
const REJECT_COMMIT_RE = /^Reject(?::|\s+\d+|\s+all\b)/;

/** Normalize a reject reason chip; returns undefined if absent or invalid. */
export function cleanRejectReason(v: unknown): RejectReason | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  return (REJECT_REASONS as readonly string[]).includes(s) ? (s as RejectReason) : undefined;
}

/** Normalize an optional free-text reject note. */
export function cleanRejectNote(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, MAX_NOTE_CHARS) : undefined;
}

/** Short context snippets around a change in `curText`, so rejected pure insertions can still be located later. */
export function changeContext(curText: string, ch: Pick<Change, 'curStart' | 'curEnd'>): { contextBefore?: string; contextAfter?: string } {
  const start = Math.max(0, Math.min(curText.length, ch.curStart));
  const end = Math.max(start, Math.min(curText.length, ch.curEnd));
  const before = curText.slice(Math.max(0, start - CONTEXT_CHARS), start).replace(/\s+/g, ' ').trim();
  const after = curText.slice(end, Math.min(curText.length, end + CONTEXT_CHARS)).replace(/\s+/g, ' ').trim();
  return {
    ...(before ? { contextBefore: before } : {}),
    ...(after ? { contextAfter: after } : {}),
  };
}

// ---------------------------------------------------------------------------- hash-chained review log

/** Compute the SHA-256 hash of a review-log payload (every field except `hash`). */
export function hashReviewEntry(payload: Omit<ReviewLogEntry, 'hash'>): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function readRawLines(logPath: string): Promise<string[]> {
  try {
    const raw = await fs.readFile(logPath, 'utf8');
    return raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    throw e;
  }
}

/** Hash of the last entry in `logPath`, or null if empty / unhashed. */
export async function lastReviewLogHash(logPath: string): Promise<string | null> {
  const lines = await readRawLines(logPath);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]) as Partial<ReviewLogEntry>;
      return typeof parsed?.hash === 'string' && parsed.hash ? parsed.hash : null;
    } catch {
      /* skip malformed trailing line */
    }
  }
  return null;
}

/** Append one or more entries to `.qwrite/review-log.jsonl`, chaining each entry's SHA-256 hash. */
export async function appendReviewLog(
  logPath: string,
  entries: Array<Omit<ReviewLogEntry, 'prevHash' | 'hash'>>,
): Promise<ReviewLogEntry[]> {
  if (entries.length === 0) return [];
  await fs.mkdir(path.dirname(logPath), { recursive: true });
  let prevHash = await lastReviewLogHash(logPath);
  const out: ReviewLogEntry[] = [];
  const lines: string[] = [];
  for (const e of entries) {
    const payload: Omit<ReviewLogEntry, 'hash'> = { ...e, prevHash };
    const hash = hashReviewEntry(payload);
    const full: ReviewLogEntry = { ...payload, hash };
    out.push(full);
    lines.push(JSON.stringify(full));
    prevHash = hash;
  }
  await fs.appendFile(logPath, lines.join('\n') + '\n', 'utf8');
  return out;
}

/** Read parsed entries from `.qwrite/review-log.jsonl`, optionally filtered to one document name. */
export async function readReviewLog(logPath: string, docName?: string): Promise<ReviewLogEntry[]> {
  const lines = await readRawLines(logPath);
  const out: ReviewLogEntry[] = [];
  for (const line of lines) {
    try {
      const e = JSON.parse(line) as ReviewLogEntry;
      if (!e || typeof e !== 'object' || (e.action !== 'accept' && e.action !== 'reject') || !e.change) continue;
      if (docName && e.document && e.document !== docName) continue;
      out.push(e);
    } catch {
      /* ignore malformed lines */
    }
  }
  return out;
}

/** Verify the SHA-256 hash chain across all lines of `.qwrite/review-log.jsonl`. */
export async function verifyReviewLog(logPath: string): Promise<ReviewLogIntegrity> {
  const lines = await readRawLines(logPath);
  let hashed = 0;
  let legacy = 0;
  let expectedPrev: string | null = null;
  let seenHashed = false;
  const brokenAt: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    let parsed: Record<string, unknown>;
    try {
      const v = JSON.parse(lines[i]);
      if (!v || typeof v !== 'object' || Array.isArray(v)) {
        brokenAt.push(lineNum);
        continue;
      }
      parsed = v as Record<string, unknown>;
    } catch {
      brokenAt.push(lineNum);
      continue;
    }

    if (typeof parsed.hash !== 'string' || !parsed.hash) {
      if (seenHashed) {
        brokenAt.push(lineNum);
      } else {
        legacy++;
      }
      continue;
    }

    seenHashed = true;
    hashed++;
    const { hash, ...rest } = parsed;
    const prevHash = rest.prevHash === undefined ? null : rest.prevHash;
    const recomputed = hashReviewEntry(rest as Omit<ReviewLogEntry, 'hash'>);
    if (prevHash !== expectedPrev || recomputed !== hash) {
      brokenAt.push(lineNum);
    }
    expectedPrev = hash;
  }

  return { total: lines.length, hashed, legacy, valid: brokenAt.length === 0, brokenAt };
}

// ---------------------------------------------------------------------------- text matching helpers

function normSpace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function wordSet(s: string): Set<string> {
  return new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

function normIncludes(haystackNorm: string, needle: string): boolean {
  const n = normSpace(needle);
  return n.length > 0 && haystackNorm.includes(n);
}

function entrySurvives(entry: ReviewLogEntry, scopeNorm: string): boolean {
  const del = normSpace(entry.change.deleted);
  const ins = normSpace(entry.change.inserted);
  if (entry.action === 'reject') {
    if (del) return scopeNorm.includes(del);
    // Pure insertion rejected: verify surrounding context still exists and the rejected insert is not there.
    const before = entry.contextBefore ? normSpace(entry.contextBefore) : '';
    const after = entry.contextAfter ? normSpace(entry.contextAfter) : '';
    if (!before && !after) return false;
    const ctxHere = (before && scopeNorm.includes(before)) || (after && scopeNorm.includes(after));
    if (!ctxHere) return false;
    if (ins.length >= 12 && scopeNorm.includes(ins)) return false;
    return true;
  }
  // Accepted change survives if the inserted text is still present (or for pure deletion, surrounding context).
  if (ins) return scopeNorm.includes(ins);
  const before = entry.contextBefore ? normSpace(entry.contextBefore) : '';
  const after = entry.contextAfter ? normSpace(entry.contextAfter) : '';
  return !!(before && scopeNorm.includes(before)) || !!(after && scopeNorm.includes(after));
}

function wordOverlapRatio(a: string, b: string): number {
  const wa = wordSet(a);
  const wb = wordSet(b);
  if (wa.size === 0 || wb.size === 0) return 0;
  let inter = 0;
  for (const w of wa) if (wb.has(w)) inter++;
  return inter / Math.min(wa.size, wb.size);
}

// ---------------------------------------------------------------------------- git hand-rewrite detection

interface EditHunk {
  deleted: string;
  inserted: string;
}

function diffHunks(prev: string, next: string): EditHunk[] {
  const ops = diffTokens(tokenize(prev), tokenize(next));
  const hunks: EditHunk[] = [];
  let del = '';
  let ins = '';
  const flush = () => {
    if (del.trim() || ins.trim()) hunks.push({ deleted: del, inserted: ins });
    del = '';
    ins = '';
  };
  for (const op of ops) {
    if (op.op === 'same') {
      const s = op.tokens.join('');
      // Keep tiny whitespace bridges between adjacent edits in the same hunk; split on real unchanged words.
      if (s.trim()) flush();
      else if (del || ins) {
        del += s;
        ins += s;
      }
    } else if (op.op === 'del') {
      del += op.tokens.join('');
    } else {
      ins += op.tokens.join('');
    }
  }
  flush();
  return hunks;
}

/**
 * Find AI edits that the human later rewrote by hand (as opposed to rejecting via the review UI).
 * `versions` must be oldest-first and comment-stripped. Returns newest first.
 */
export function detectHandRewrites(versions: Version[], opts: { maxVersions?: number } = {}): HandRewrite[] {
  const maxVersions = opts.maxVersions ?? 100;
  const slice = versions.length > maxVersions ? versions.slice(-maxVersions) : versions;
  if (slice.length < 2) return [];

  interface AiSpan {
    author: string;
    text: string;
    norm: string;
    rationale: string | null;
  }

  const aiSpans: AiSpan[] = [];
  const rewrites: HandRewrite[] = [];

  for (let i = 1; i < slice.length; i++) {
    const prev = slice[i - 1];
    const next = slice[i];
    if (prev.text === next.text) continue;

    const hunks = diffHunks(prev.text, next.text);
    if (!hunks.length) continue;

    if (!isSelf(next) && next.authorKind === 'ai') {
      const rationale = next.message?.trim() || null;
      for (const h of hunks) {
        const ins = normSpace(h.inserted);
        if (ins.length < 4) continue;
        aiSpans.push({ author: next.author, text: h.inserted.trim(), norm: ins, rationale });
        if (aiSpans.length > 80) aiSpans.shift();
      }
      continue;
    }

    if (isSelf(next)) {
      const isReviewReject = typeof next.message === 'string' && REJECT_COMMIT_RE.test(next.message.trim());
      for (const h of hunks) {
        const delNorm = normSpace(h.deleted);
        const insNorm = normSpace(h.inserted);
        if (!delNorm) continue;

        if (isReviewReject) {
          // Retire any AI span undone by an explicit review Reject (already recorded in review-log.jsonl).
          for (let j = aiSpans.length - 1; j >= 0; j--) {
            if (aiSpans[j].norm.includes(delNorm) || delNorm.includes(aiSpans[j].norm)) aiSpans.splice(j, 1);
          }
          continue;
        }

        if (!insNorm || delNorm === insNorm) continue;

        // If this human edit immediately refines a previous hand rewrite's humanText, fold into it.
        let folded = false;
        for (let r = rewrites.length - 1; r >= 0; r--) {
          const prevHumanNorm = normSpace(rewrites[r].humanText);
          if (prevHumanNorm && (prevHumanNorm === delNorm || (delNorm.length >= 6 && prevHumanNorm.includes(delNorm)))) {
            rewrites[r] = {
              ...rewrites[r],
              humanText: prevHumanNorm === delNorm ? h.inserted.trim() : rewrites[r].humanText.replace(h.deleted.trim(), h.inserted.trim()),
              date: next.date ?? rewrites[r].date,
            };
            folded = true;
            break;
          }
        }
        if (folded) continue;

        // Otherwise check if the human replaced text originally inserted by an AI.
        let hitIdx = -1;
        for (let j = aiSpans.length - 1; j >= 0; j--) {
          const sp = aiSpans[j];
          const directMatch = (delNorm.length >= 4 && sp.norm.includes(delNorm)) || (sp.norm.length >= 4 && delNorm.includes(sp.norm));
          const wordMatch = wordSet(delNorm).size >= 2 && wordOverlapRatio(delNorm, sp.norm) >= 0.6;
          if (directMatch || wordMatch) {
            hitIdx = j;
            break;
          }
        }

        if (hitIdx >= 0) {
          const sp = aiSpans[hitIdx];
          rewrites.push({
            aiAuthor: sp.author,
            aiText: h.deleted.trim(),
            humanText: h.inserted.trim(),
            aiRationale: sp.rationale,
            date: next.date ?? null,
          });
          aiSpans.splice(hitIdx, 1);
        }
      }
    }
  }

  // Deduplicate by (aiText, humanText) keeping newest, return newest first.
  const seen = new Set<string>();
  const out: HandRewrite[] = [];
  for (let i = rewrites.length - 1; i >= 0; i--) {
    const rw = rewrites[i];
    const key = `${normSpace(rw.aiText)}=>${normSpace(rw.humanText)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(rw);
  }
  return out;
}

// ---------------------------------------------------------------------------- rejected-span overlap check

/**
 * Find surviving non-bulk rejected AI edits that overlap the span `[matchStart, matchEnd)` in `currentText`.
 * Used by `propose_edit` to warn an agent before it re-introduces something the author already rejected.
 */
export function findRejectedOverlaps(
  entries: ReviewLogEntry[],
  currentText: string,
  matchStart: number,
  matchEnd: number,
  replace: string,
): RejectedOverlap[] {
  const target = currentText.slice(matchStart, matchEnd);
  const targetNorm = normSpace(target);
  const replaceNorm = normSpace(replace);
  const localWindowNorm = normSpace(currentText.slice(Math.max(0, matchStart - 160), Math.min(currentText.length, matchEnd + 160)));
  const beforeWindowNorm = normSpace(currentText.slice(Math.max(0, matchStart - 100), matchEnd));
  const afterWindowNorm = normSpace(currentText.slice(matchStart, Math.min(currentText.length, matchEnd + 100)));

  const hits: RejectedOverlap[] = [];
  const seen = new Set<string>();

  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.action !== 'reject' || e.bulk || e.authorKind !== 'ai') continue;

    const delNorm = normSpace(e.change.deleted);
    const insNorm = normSpace(e.change.inserted);
    const key = `${delNorm}=>${insNorm}`;
    if (seen.has(key)) continue;

    let overlaps = false;
    if (delNorm) {
      const textOverlap =
        (targetNorm.includes(delNorm) || (targetNorm.length >= 4 && delNorm.includes(targetNorm))) ||
        (wordSet(targetNorm).size >= 2 && wordSet(delNorm).size >= 2 && wordOverlapRatio(targetNorm, delNorm) >= 0.5);
      if (textOverlap && localWindowNorm.includes(delNorm)) {
        // For very short rejected spans (< 12 chars), require local context match if context was logged to avoid false positives.
        if (delNorm.length < 12 && (e.contextBefore || e.contextAfter)) {
          const bOk = e.contextBefore ? beforeWindowNorm.includes(normSpace(e.contextBefore).slice(-25)) : false;
          const aOk = e.contextAfter ? afterWindowNorm.includes(normSpace(e.contextAfter).slice(0, 25)) : false;
          overlaps = bOk || aOk;
        } else {
          overlaps = true;
        }
      }
    } else {
      // Pure insertion was rejected: check if its surrounding context straddles [matchStart, matchEnd).
      const bTail = e.contextBefore ? normSpace(e.contextBefore).slice(-25) : '';
      const aHead = e.contextAfter ? normSpace(e.contextAfter).slice(0, 25) : '';
      const bMatch = bTail.length >= 6 && beforeWindowNorm.includes(bTail);
      const aMatch = aHead.length >= 6 && afterWindowNorm.includes(aHead);
      if (bMatch && aMatch) overlaps = true;
      else if ((bMatch || aMatch) && insNorm.length >= 6 && replaceNorm.includes(insNorm)) overlaps = true;
    }

    if (!overlaps) continue;
    seen.add(key);

    const similarProposal =
      (insNorm.length > 0 && replaceNorm.length > 0 && (replaceNorm === insNorm || replaceNorm.includes(insNorm) || wordOverlapRatio(replaceNorm, insNorm) >= 0.6)) ||
      (insNorm.length === 0 && replaceNorm.length === 0);

    hits.push({ entry: e, similarProposal });
    if (hits.length >= 3) break;
  }

  return hits;
}

function shortQuote(s: string, max = 70): string {
  const n = normSpace(s);
  return n.length > max ? n.slice(0, max - 1) + '…' : n;
}

function formatDate(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : 'unknown date';
}

function formatReasonSuffix(e: Pick<ReviewLogEntry, 'reason' | 'note'>): string {
  const parts: string[] = [];
  if (e.reason) parts.push(e.reason);
  if (e.note) parts.push(JSON.stringify(e.note));
  return parts.length ? ` (reason: ${parts.join(' — ')})` : '';
}

export function formatRejectedOverlapWarning(overlaps: RejectedOverlap[]): string {
  if (!overlaps.length) return '';
  const lines = overlaps.map(({ entry, similarProposal }) => {
    const ch = entry.change;
    const desc =
      ch.kind === 'insert'
        ? `insert ${JSON.stringify(shortQuote(ch.inserted))}`
        : ch.kind === 'delete'
          ? `delete ${JSON.stringify(shortQuote(ch.deleted))}`
          : `${JSON.stringify(shortQuote(ch.deleted, 45))} -> ${JSON.stringify(shortQuote(ch.inserted, 45))}`;
    const note = similarProposal ? ' This looks similar to the rejected change.' : '';
    return `  - [${formatDate(entry.timestamp)}] rejected ${entry.author}'s edit (${desc})${formatReasonSuffix(entry)}.${note}`;
  });
  return `\nWarning: this edit overlaps text where the author previously rejected an AI edit:\n${lines.join('\n')}\nVerify you are not re-introducing a rejected change.`;
}

// ---------------------------------------------------------------------------- document history & digest

export interface BuildHistoryInput {
  logPath: string;
  docName: string;
  currentText: string;
  scopeText: string;
  section?: string;
  resolvedComments: ResolvedComment[];
  versions?: Version[];
  kind?: 'all' | 'rejected' | 'accepted' | 'rewritten' | 'comments';
  includeBulk?: boolean;
  survivingOnly?: boolean;
  limit?: number;
}

function toReviewItem(e: ReviewLogEntry): HistoryReviewItem {
  return {
    timestamp: e.timestamp,
    action: e.action,
    author: e.author,
    authorKind: e.authorKind,
    reviewer: e.reviewer,
    kind: e.change.kind,
    deleted: e.change.deleted,
    inserted: e.change.inserted,
    rationale: e.rationale,
    ...(e.reason ? { reason: e.reason } : {}),
    ...(e.note ? { note: e.note } : {}),
    ...(e.bulk ? { bulk: true } : {}),
  };
}

export async function buildDocumentHistory(input: BuildHistoryInput): Promise<DocumentHistoryResult> {
  const kind = input.kind ?? 'all';
  const includeBulk = input.includeBulk ?? false;
  const survivingOnly = input.survivingOnly ?? true;
  const limit = Math.max(1, Math.min(200, input.limit ?? 30));
  const scopeNorm = normSpace(stripCommentsWithMap(input.scopeText).text);

  const [entries, logIntegrity] = await Promise.all([
    readReviewLog(input.logPath, input.docName),
    verifyReviewLog(input.logPath),
  ]);

  const filterLog = (action: 'accept' | 'reject'): HistoryReviewItem[] => {
    const out: HistoryReviewItem[] = [];
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e.action !== action) continue;
      if (!includeBulk && e.bulk) continue;
      if (survivingOnly && !entrySurvives(e, scopeNorm)) continue;
      out.push(toReviewItem(e));
      if (out.length >= limit) break;
    }
    return out;
  };

  const rejected = kind === 'all' || kind === 'rejected' ? filterLog('reject') : [];
  const accepted = kind === 'all' || kind === 'accepted' ? filterLog('accept') : [];

  let rewritten: HandRewrite[] = [];
  if ((kind === 'all' || kind === 'rewritten') && input.versions && input.versions.length >= 2) {
    const stripped = input.versions.map((v) => ({ ...v, text: stripCommentsWithMap(v.text).text }));
    const all = detectHandRewrites(stripped);
    rewritten = (survivingOnly ? all.filter((r) => normIncludes(scopeNorm, r.humanText)) : all).slice(0, limit);
  }

  let resolvedComments: DocumentHistoryResult['resolvedComments'] = [];
  if (kind === 'all' || kind === 'comments') {
    const rev = [...input.resolvedComments].reverse();
    const filtered = survivingOnly ? rev.filter((r) => !r.anchor || normIncludes(scopeNorm, r.anchor)) : rev;
    resolvedComments = filtered.slice(0, limit).map((r) => ({
      id: r.id,
      anchor: r.anchor,
      entries: r.entries,
      resolvedBy: r.resolvedBy,
      resolvedAt: r.resolvedAt,
    }));
  }

  return {
    ...(input.section ? { section: input.section } : {}),
    rejected,
    accepted,
    rewritten,
    resolvedComments,
    logIntegrity,
  };
}

/** Compact, newest-first history summary appended to `get_document`. Returns '' when empty. */
export function formatHistoryDigest(h: DocumentHistoryResult): string {
  const lines: string[] = [];
  for (const r of h.rejected.slice(0, 6)) {
    const desc =
      r.kind === 'insert'
        ? `+ ${JSON.stringify(shortQuote(r.inserted, 55))}`
        : r.kind === 'delete'
          ? `- ${JSON.stringify(shortQuote(r.deleted, 55))}`
          : `${JSON.stringify(shortQuote(r.deleted, 40))} -> ${JSON.stringify(shortQuote(r.inserted, 40))}`;
    lines.push(`  [rejected ${formatDate(r.timestamp)}] ${r.author}: ${desc}${formatReasonSuffix(r)}${r.rationale ? ` — why: ${shortQuote(r.rationale, 60)}` : ''}`);
  }
  for (const rw of h.rewritten.slice(0, 3)) {
    lines.push(
      `  [rewritten ${formatDate(rw.date)}] ${rw.aiAuthor} wrote ${JSON.stringify(shortQuote(rw.aiText, 45))} -> author rewrote as ${JSON.stringify(shortQuote(rw.humanText, 45))}`,
    );
  }
  for (const c of h.resolvedComments.slice(0, 3)) {
    const last = c.entries[c.entries.length - 1];
    const first = c.entries[0];
    const summary = first && last && first !== last ? `${shortQuote(first.body, 40)} / ${shortQuote(last.body, 40)}` : shortQuote(first?.body ?? '', 60);
    lines.push(
      `  [resolved #${c.id} ${formatDate(c.resolvedAt)}]${c.anchor ? ` on ${JSON.stringify(shortQuote(c.anchor, 40))}` : ''}: ${summary}`,
    );
  }
  if (!lines.length) return '';
  return `\nDocument history (surviving text, newest first; do not re-propose rejected edits — use get_history for more):\n${lines.join('\n')}\n`;
}
