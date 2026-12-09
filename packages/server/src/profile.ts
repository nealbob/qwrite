/**
 * The user's profile, machine-level (`~/.qwrite/profile.json`): the name their edits, comments and
 * commits carry. Unset, qwrite uses the computer account's full name, else git's `user.name`. The email always comes from git, so commits
 * made under the old name are still recognised as the user's own.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HttpError } from './util.js';
import { cleanAuthorName } from './settings.js';

export interface Profile {
  /** The name the user chose, or null to use git's. */
  displayName: string | null;
}

let osName: Promise<string> | undefined;

/** The full name on this computer's user account ('' when it has none). `QWRITE_OS_NAME` overrides it (tests). */
export function osFullName(): Promise<string> {
  const given = process.env.QWRITE_OS_NAME;
  if (given !== undefined) return Promise.resolve(cleanAuthorName(given) ?? '');
  const user = os.userInfo().username;
  const [cmd, args]: [string, string[]] =
    process.platform === 'win32'
      ? ['powershell', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ([adsi]"WinNT://$env:USERDOMAIN/$env:USERNAME,user").FullName.Value']]
      : process.platform === 'darwin'
        ? ['id', ['-F']]
        : ['getent', ['passwd', user]];
  return (osName ??= new Promise((resolve) => {
    execFile(cmd, args, { timeout: 10_000, windowsHide: true }, (err, out) => {
      const text = err ? '' : String(out).trim();
      resolve(cleanAuthorName(process.platform === 'linux' ? (text.split(':')[4] ?? '').split(',')[0] : text) ?? '');
    });
  }));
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
