/**
 * Machine-level git remote credentials (stored in `~/.qwrite/git-remote.json`, never in any
 * document or repository), detection of existing `gh` CLI / Git Credential Manager / keychain auth,
 * and one-click browser OAuth sign-in via Git Credential Manager or GitHub CLI.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import type { GitRemoteStatus } from '@qwrite/core';
import { findOnPath } from './aiClients.js';
import { HttpError, run } from './util.js';

interface GitRemoteConfig {
  host: string;
  username: string;
  token: string;
  account?: string;
}

function isFileSync(p: string): boolean {
  try {
    return fsSync.statSync(p).isFile();
  } catch {
    return false;
  }
}

function normalizeHost(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return 'github.com';
  const h = raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
  if (!h || /[\s"'\\<>]/.test(h)) throw new HttpError(400, 'Invalid git host');
  return h;
}

async function findGcmExecutable(): Promise<string | null> {
  const onPath = findOnPath('git-credential-manager', process.platform);
  if (onPath) return onPath;

  const exeName = process.platform === 'win32' ? 'git-credential-manager.exe' : 'git-credential-manager';
  try {
    const ep = await run('git', ['--exec-path'], { timeoutMs: 2000 });
    if (ep.code === 0) {
      const execDir = ep.stdout.toString('utf8').trim();
      if (execDir) {
        const candidates = [
          path.join(execDir, exeName),
          path.resolve(execDir, '..', '..', 'bin', exeName),
        ];
        for (const c of candidates) if (isFileSync(c)) return c;
      }
    }
  } catch {
    /* ignore */
  }

  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const cand = path.join(pf, 'Git', 'mingw64', 'bin', 'git-credential-manager.exe');
    if (isFileSync(cand)) return cand;
  } else if (process.platform === 'darwin') {
    for (const cand of [
      '/usr/local/share/gcm-core/git-credential-manager',
      '/opt/homebrew/bin/git-credential-manager',
      '/usr/local/bin/git-credential-manager',
    ]) {
      if (isFileSync(cand)) return cand;
    }
  }
  return null;
}

export class GitAuthService {
  private readonly file: string;
  private readonly askpassFile: string;

  constructor(private readonly qwriteDir: string) {
    this.file = path.join(qwriteDir, 'git-remote.json');
    this.askpassFile = path.join(qwriteDir, process.platform === 'win32' ? 'git-askpass.cmd' : 'git-askpass.sh');
  }

  private async readConfig(): Promise<GitRemoteConfig | null> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8')) as Partial<GitRemoteConfig>;
      if (typeof raw?.token === 'string' && raw.token) {
        return {
          host: typeof raw.host === 'string' && raw.host ? raw.host : 'github.com',
          username: typeof raw.username === 'string' && raw.username ? raw.username : 'x-access-token',
          token: raw.token,
          ...(typeof raw.account === 'string' && raw.account ? { account: raw.account } : {}),
        };
      }
    } catch {
      /* not configured */
    }
    return null;
  }

  private async ensureAskpass(): Promise<string> {
    await fs.mkdir(this.qwriteDir, { recursive: true });
    if (process.platform === 'win32') {
      const cmd = [
        '@echo off',
        'setlocal EnableDelayedExpansion',
        'set "P=%~1"',
        'echo(!P!| findstr /I /C:"%QWRITE_GIT_HOST%" >nul || exit /b 1',
        'echo(!P!| findstr /I /C:"Username" >nul && (echo(%QWRITE_GIT_USER%& exit /b 0)',
        'echo(!P!| findstr /I /C:"Password" >nul && (echo(%QWRITE_GIT_TOKEN%& exit /b 0)',
        'exit /b 1',
        '',
      ].join('\r\n');
      await fs.writeFile(this.askpassFile, cmd, 'utf8');
    } else {
      const sh = [
        '#!/bin/sh',
        'case "$1" in',
        '  *"$QWRITE_GIT_HOST"*) ;;',
        '  *) exit 1 ;;',
        'esac',
        'case "$1" in',
        '  *Username*) printf \'%s\\n\' "$QWRITE_GIT_USER" ;;',
        '  *Password*) printf \'%s\\n\' "$QWRITE_GIT_TOKEN" ;;',
        '  *) exit 1 ;;',
        'esac',
        '',
      ].join('\n');
      await fs.writeFile(this.askpassFile, sh, { encoding: 'utf8', mode: 0o700 });
    }
    return this.askpassFile;
  }

  async netEnv(): Promise<Record<string, string>> {
    const cfg = await this.readConfig();
    if (!cfg) return {};
    const askpass = await this.ensureAskpass();
    return {
      GIT_ASKPASS: askpass,
      QWRITE_GIT_HOST: cfg.host,
      QWRITE_GIT_USER: cfg.username || 'x-access-token',
      QWRITE_GIT_TOKEN: cfg.token,
    };
  }

  async status(): Promise<GitRemoteStatus> {
    const gcmExe = await findGcmExecutable();
    const ghExe = findOnPath('gh', process.platform);
    const browserLoginVia: 'gcm' | 'gh' | null = gcmExe ? 'gcm' : ghExe ? 'gh' : null;
    const canBrowserLogin = !!browserLoginVia;

    const cfg = await this.readConfig();
    if (cfg) {
      return {
        connected: true,
        source: 'token',
        host: cfg.host,
        account: cfg.account ?? cfg.username ?? null,
        helper: null,
        canBrowserLogin,
        browserLoginVia,
      };
    }

    if (ghExe) {
      try {
        const gh = await run(ghExe, ['auth', 'status'], { timeoutMs: 2500 });
        if (gh.code === 0) {
          const out = `${gh.stdout.toString('utf8')}\n${gh.stderr}`;
          const m = /account\s+(\S+)/i.exec(out);
          return {
            connected: true,
            source: 'gh',
            host: 'github.com',
            account: m ? m[1] : null,
            helper: 'gh',
            canBrowserLogin,
            browserLoginVia,
          };
        }
      } catch {
        /* gh failed */
      }
    }

    // Check Git Credential Manager accounts directly when GCM is installed.
    if (gcmExe) {
      try {
        const list = await run(gcmExe, ['github', 'list', '--no-ui'], {
          timeoutMs: 2500,
          env: { ...process.env, GCM_INTERACTIVE: 'never', GIT_TERMINAL_PROMPT: '0' },
        });
        if (list.code === 0) {
          const accounts = list.stdout
            .toString('utf8')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          if (accounts.length > 0) {
            return {
              connected: true,
              source: 'helper',
              host: 'github.com',
              account: accounts[0],
              helper: 'Git Credential Manager',
              canBrowserLogin,
              browserLoginVia,
            };
          }
        }
      } catch {
        /* fall through to generic git credential check */
      }
    }

    // Check system + global git credential.helper (not just --global, since Git for Windows sets it in --system),
    // and verify non-interactively whether a credential for github.com is actually stored.
    try {
      const helperRes = await run('git', ['config', 'credential.helper'], { timeoutMs: 2000 });
      const helperVal = helperRes.code === 0 ? helperRes.stdout.toString('utf8').trim() : '';
      if (helperVal) {
        const fill = await run('git', ['credential', 'fill'], {
          input: 'protocol=https\nhost=github.com\n\n',
          timeoutMs: 2500,
          env: { ...process.env, GCM_INTERACTIVE: 'never', GIT_TERMINAL_PROMPT: '0' },
        });
        const fillOut = fill.code === 0 ? fill.stdout.toString('utf8') : '';
        if (/^password=.+/m.test(fillOut)) {
          const userMatch = /^username=(.+)$/m.exec(fillOut);
          const rawUser = userMatch ? userMatch[1].trim() : null;
          const account = rawUser && rawUser !== 'PersonalAccessToken' && rawUser !== 'x-access-token' ? rawUser : null;
          const friendlyHelper = /^manager(-core)?$/i.test(helperVal) ? 'Git Credential Manager' : helperVal;
          return {
            connected: true,
            source: 'helper',
            host: 'github.com',
            account,
            helper: friendlyHelper,
            canBrowserLogin,
            browserLoginVia,
          };
        }
      }
    } catch {
      /* ignore */
    }

    return {
      connected: false,
      source: null,
      host: 'github.com',
      account: null,
      helper: null,
      canBrowserLogin,
      browserLoginVia,
    };
  }

  /** Trigger interactive browser OAuth sign-in via Git Credential Manager or GitHub CLI. */
  async loginWithBrowser(): Promise<GitRemoteStatus> {
    const gcmExe = await findGcmExecutable();
    if (gcmExe) {
      const res = await run(gcmExe, ['github', 'login', '--browser'], { timeoutMs: 180_000 });
      if (res.code !== 0) {
        const msg = res.stderr.trim() || res.stdout.toString('utf8').trim() || 'Browser sign-in was cancelled or failed.';
        throw new HttpError(400, msg);
      }
      return this.status();
    }

    const ghExe = findOnPath('gh', process.platform);
    if (ghExe) {
      const res = await run(ghExe, ['auth', 'login', '--web', '-h', 'github.com', '-p', 'https'], {
        input: '\n',
        timeoutMs: 180_000,
      });
      if (res.code !== 0) {
        const msg = res.stderr.trim() || res.stdout.toString('utf8').trim() || 'GitHub CLI browser sign-in failed.';
        throw new HttpError(400, msg);
      }
      await run(ghExe, ['auth', 'setup-git'], { timeoutMs: 10_000 }).catch(() => {});
      return this.status();
    }

    throw new HttpError(
      400,
      'Install Git for Windows (which includes Git Credential Manager) or GitHub CLI (`gh`) for browser sign-in, or connect with a personal access token below.',
    );
  }

  async connect(body: { token?: unknown; host?: unknown; username?: unknown }): Promise<GitRemoteStatus> {
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    if (!token) throw new HttpError(400, 'Enter a personal access token');
    if (/[\r\n\0]/.test(token)) throw new HttpError(400, 'Invalid token');
    const host = normalizeHost(body?.host);
    let username = typeof body?.username === 'string' && body.username.trim() ? body.username.trim() : '';
    let account: string | undefined;

    if (host === 'github.com') {
      try {
        const res = await fetch('https://api.github.com/user', {
          headers: {
            Authorization: `Bearer ${token}`,
            'User-Agent': 'qwrite',
            Accept: 'application/vnd.github+json',
          },
          signal: AbortSignal.timeout(10_000),
        });
        if (res.status === 401 || res.status === 403) {
          throw new HttpError(401, 'GitHub rejected that token. Check that it is valid and has repository access.');
        }
        if (res.ok) {
          const data = (await res.json()) as { login?: unknown };
          if (typeof data?.login === 'string' && data.login) {
            account = data.login;
            if (!username) username = data.login;
          }
        }
      } catch (e) {
        if (e instanceof HttpError) throw e;
        /* offline or unreachable: still allow saving token */
      }
    }

    const cfg: GitRemoteConfig = {
      host,
      username: username || 'x-access-token',
      token,
      ...(account ? { account } : {}),
    };
    await fs.mkdir(this.qwriteDir, { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(cfg, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    await this.ensureAskpass();
    return this.status();
  }

  async disconnect(): Promise<GitRemoteStatus> {
    await fs.rm(this.file, { force: true });
    return this.status();
  }
}
