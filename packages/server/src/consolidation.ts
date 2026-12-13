/**
 * Volume-triggered writing-memory consolidation tracking (docs/AI_PLAN.md, Phase 4).
 *
 * Keeps a lightweight machine-local watermark per document inside the git directory so
 * consolidating never dirties the user's git working tree.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { stripCommentsWithMap, type ConsolidationStatus, type Version } from '@qwrite/core';
import { detectHandRewrites, readReviewLog } from './history.js';

export const DEFAULT_THRESHOLD_REVIEWS = 15;
export const DEFAULT_THRESHOLD_SIGNALS = 5;

export interface ConsolidationWatermark {
  lastConsolidatedAt: string | null;
  lastCopyeditSha?: string | null;
}

interface WatermarkFile {
  documents: Record<string, ConsolidationWatermark>;
}

function watermarkFile(gitDir: string): string {
  return path.join(gitDir, 'qwrite-ai-state.json');
}

async function readFile(gitDir: string): Promise<WatermarkFile> {
  try {
    const raw = JSON.parse(await fs.readFile(watermarkFile(gitDir), 'utf8')) as Partial<WatermarkFile>;
    if (raw && typeof raw === 'object' && raw.documents && typeof raw.documents === 'object') {
      return { documents: raw.documents };
    }
  } catch {
    /* none yet */
  }
  return { documents: {} };
}

async function writeFile(gitDir: string, data: WatermarkFile): Promise<void> {
  const file = watermarkFile(gitDir);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
}

export async function getDocumentWatermark(gitDir: string, docName: string): Promise<ConsolidationWatermark> {
  const f = await readFile(gitDir);
  return f.documents[docName] ?? { lastConsolidatedAt: null, lastCopyeditSha: null };
}

export async function markConsolidated(gitDir: string, docName: string, at = new Date().toISOString()): Promise<void> {
  const f = await readFile(gitDir);
  const cur = f.documents[docName] ?? { lastConsolidatedAt: null };
  f.documents[docName] = { ...cur, lastConsolidatedAt: at };
  await writeFile(gitDir, f);
}

export async function markCopyedited(gitDir: string, docName: string, sha: string | null): Promise<void> {
  if (!sha) return;
  const f = await readFile(gitDir);
  const cur = f.documents[docName] ?? { lastConsolidatedAt: null };
  f.documents[docName] = { ...cur, lastCopyeditSha: sha };
  await writeFile(gitDir, f);
}

export interface ComputeConsolidationInput {
  gitDir: string;
  logPath: string;
  docName: string;
  versions?: Version[];
  thresholdReviews?: number;
  thresholdSignals?: number;
}

export async function computeConsolidationStatus(input: ComputeConsolidationInput): Promise<ConsolidationStatus> {
  const thresholdReviews = input.thresholdReviews ?? DEFAULT_THRESHOLD_REVIEWS;
  const thresholdSignals = input.thresholdSignals ?? DEFAULT_THRESHOLD_SIGNALS;
  const [wm, entries] = await Promise.all([
    getDocumentWatermark(input.gitDir, input.docName),
    readReviewLog(input.logPath, input.docName),
  ]);
  const since = wm.lastConsolidatedAt;

  let newReviews = 0;
  let newRejections = 0;
  for (const e of entries) {
    if (since && e.timestamp <= since) continue;
    newReviews++;
    if (e.action === 'reject' && !e.bulk && e.authorKind === 'ai') newRejections++;
  }

  let newRewrites = 0;
  if (input.versions && input.versions.length >= 2) {
    const stripped = input.versions.map((v) => ({ ...v, text: stripCommentsWithMap(v.text).text }));
    const rewrites = detectHandRewrites(stripped);
    for (const rw of rewrites) {
      if (since && rw.date && rw.date <= since) continue;
      newRewrites++;
    }
  }

  const due = newReviews >= thresholdReviews || newRejections + newRewrites >= thresholdSignals;
  return {
    due,
    newReviews,
    newRejections,
    newRewrites,
    lastConsolidatedAt: since,
    thresholdReviews,
    thresholdSignals,
  };
}
