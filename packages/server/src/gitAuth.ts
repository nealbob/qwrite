/**
 * Machine-level git remote credentials (stored in `~/.qwrite/git-remote.json`, never in any
 * document or repository) plus detection of existing `gh` CLI / git credential-helper auth.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { GitRemoteStatus } from '@qwrite/core';
import { HttpError, run } from './util.js';

interface GitRemoteConfig {
  host: string;
  username: string;
  token: string;
  account?: string;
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
    const cfg = await this.readConfig();
    if (cfg) {
      return {
        connected: true,
        source: 'token',
        host: cfg.host,
        account: cfg.account ?? cfg.username ?? null,
        helper: null,
      };
    }
    try {
      const gh = await run('gh', ['auth', 'status'], { timeoutMs: 2500 });
      if (gh.code === 0) {
        const out = `${gh.stdout.toString('utf8')}\n${gh.stderr}`;
        const m = /account\s+(\S+)/i.exec(out);
        return {
          connected: true,
          source: 'gh',
          host: 'github.com',
          account: m ? m[1] : null,
          helper: 'gh',
        };
      }
    } catch {
      /* gh not installed */
    }
    try {
      const helper = await run('git', ['config', '--global', 'credential.helper'], { timeoutMs: 2000 });
      const val = helper.code === 0 ? helper.stdout.toString('utf8').trim() : '';
      if (val) {
        return {
          connected: true,
          source: 'helper',
          host: 'github.com',
          account: null,
          helper: val,
        };
      }
    } catch {
      /* ignore */
    }
    return { connected: false, source: null, host: 'github.com', account: null, helper: null };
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
