/**
 * The user's profile, machine-level (`~/.qwrite/profile.json`): the name their edits, comments and
 * commits carry. Unset, qwrite uses git's `user.name`. The email always comes from git, so commits
 * made under the old name are still recognised as the user's own.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HttpError } from './util.js';
import { cleanAuthorName } from './settings.js';

export interface Profile {
  /** The name the user chose, or null to use git's. */
  displayName: string | null;
}

export function qwriteHome(): string {
  return path.join(process.env.QWRITE_HOME || os.homedir(), '.qwrite');
}

export function profileFile(dir = qwriteHome()): string {
  return path.join(dir, 'profile.json');
}

export async function readProfile(dir = qwriteHome()): Promise<Profile> {
  try {
    const j = JSON.parse(await fs.readFile(profileFile(dir), 'utf8'));
    return { displayName: cleanAuthorName(j?.displayName) };
  } catch {
    return { displayName: null };
  }
}

/** Set (or clear, with null / '') the display name. */
export async function writeProfile(patch: { displayName?: unknown }, dir = qwriteHome()): Promise<Profile> {
  const cur = await readProfile(dir);
  if ('displayName' in patch) {
    const v = patch.displayName;
    if (v !== null && typeof v !== 'string') throw new HttpError(400, '`displayName` must be a string or null');
    cur.displayName = cleanAuthorName(v);
  }
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(profileFile(dir), JSON.stringify(cur, null, 2) + '\n', 'utf8');
  return cur;
}
