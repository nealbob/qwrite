/** File > Move to its own folder (docs/DOCUMENT_FORMAT_PLAN.md, "Existing documents"). */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { stripComments } from '@qwrite/core';
import type { DocService } from './doc.js';
import { ensureRepository, gatherDocument, hasOwnFolder } from './docfolder.js';
import { GitService } from './git.js';
import { AttributionStore } from './settings.js';
import { formatKeys, quartoProjectDir, STYLES_NAME } from './template.js';
import { HttpError } from './util.js';

export interface Moved {
  path: string;
  warnings: string[];
  /** The old file, to delete once the document is open in its new place (null: it did not move). */
  old: string | null;
}

/** Copy the open document, with its styles, pictures and history, to a folder of its own. */
export async function moveToOwnFolder(doc: DocService): Promise<Moved> {
  if (quartoProjectDir(doc.dir)) throw new HttpError(400, 'This document is part of a Quarto project, so it stays in the project folder');
  await doc.checkExternal();
  const text = await doc.currentText();
  const meta = await doc.getMeta();
  if (hasOwnFolder(doc.docPath)) {
    if (formatKeys(meta).some((k) => k.startsWith(`${STYLES_NAME}-`))) throw new HttpError(400, 'This document is already in its own folder');
    // The folder is its own already: only the styles and the outside pictures come in.
    const g = await gatherDocument(doc.docPath, text, meta, doc.dir, doc.name);
    if (g.text !== text) await doc.applyHuman((t) => g.rewrite(t), 'Take the styles and pictures into the document folder');
    return { path: doc.docPath, warnings: g.warnings, old: null };
  }
  const direct = doc.git.mode === 'direct';
  if (direct) {
    const base = await doc.git.readBaseline();
    if (base && base.text !== stripComments(text)) throw new HttpError(409, 'Accept or reject the tracked changes first: in this document’s history mode they cannot be moved');
  }

  const stem = doc.name.replace(/\.[^.]+$/, '');
  let folder = path.join(doc.dir, stem);
  for (let i = 2; fsSync.existsSync(folder); i++) folder = path.join(doc.dir, `${stem} ${i}`);
  await fs.mkdir(folder);
  try {
    const file = path.join(folder, doc.name);
    const g = await gatherDocument(doc.docPath, text, meta, folder, doc.name);
    const crlf = (await fs.readFile(doc.docPath, 'utf8')).includes('\r\n');
    await fs.writeFile(file, crlf ? g.text.replace(/\n/g, '\r\n') : g.text, { encoding: 'utf8', flag: 'wx' });
    await ensureRepository(folder);
    await carryReview(doc, folder);
    if (!direct) {
      const git = new GitService(file);
      const map = await git.takeHistory(doc.git, g.rewrite);
      await new AttributionStore(folder).remap(map);
      const local = path.join(doc.git.gitDir, 'qwrite', `${doc.git.slug}.local.json`);
      if (fsSync.existsSync(local)) {
        await fs.mkdir(path.join(git.gitDir, 'qwrite'), { recursive: true });
        await fs.copyFile(local, path.join(git.gitDir, 'qwrite', `${git.slug}.local.json`));
      }
    }
    return { path: file, warnings: g.warnings, old: doc.docPath };
  } catch (e) {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

/** The document's review notes: who wrote what, what was accepted, resolved comments. */
async function carryReview(doc: DocService, folder: string): Promise<void> {
  const to = path.join(folder, '.qwrite');
  await fs.mkdir(to, { recursive: true });
  for (const f of ['attribution.json', 'review-log.jsonl', 'resolved-comments.jsonl']) {
    const t = await fs.readFile(path.join(doc.dir, '.qwrite', f), 'utf8').catch(() => null);
    if (t === null) continue;
    const mine = (l: string) => {
      try {
        const d = (JSON.parse(l) as { document?: string }).document;
        return !d || d === doc.name;
      } catch {
        return false;
      }
    };
    await fs.writeFile(path.join(to, f), f.endsWith('.jsonl') ? t.split('\n').filter((l) => !l.trim() || mine(l)).join('\n') : t, 'utf8');
  }
}
