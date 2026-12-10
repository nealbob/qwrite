import { spawn } from 'node:child_process';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface RunResult {
  code: number;
  stdout: Buffer;
  stderr: string;
  /** The program was killed because it ran past timeoutMs. */
  timedOut?: boolean;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string | Buffer;
  timeoutMs?: number;
}

const programOverrides = new Map<string, string>();

/** Override the resolved executable for `git` / `quarto` / `pandoc` (used by Quarto auto-discovery). */
export function setProgramOverride(cmd: 'git' | 'quarto' | 'pandoc', exe: string | null): void {
  if (exe) programOverrides.set(cmd, exe);
  else programOverrides.delete(cmd);
}

/**
 * The program to start for `cmd`: `QWRITE_GIT` / `QWRITE_QUARTO` / `QWRITE_PANDOC` when set (the
 * desktop app points git at its bundled copy), else any discovered override, else the name itself on PATH.
 */
export function programFor(cmd: string): string {
  const env = { git: 'QWRITE_GIT', quarto: 'QWRITE_QUARTO', pandoc: 'QWRITE_PANDOC' }[cmd];
  return (env && process.env[env]) || programOverrides.get(cmd) || cmd;
}

/** Spawn a program without a shell and collect its output. Never rejects on non-zero exit. */
export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(programFor(cmd), args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, opts.timeoutMs);
    }
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => err.push(d));
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8'), ...(timedOut ? { timedOut } : {}) });
    });
    child.stdin.on('error', () => {});
    if (opts.input !== undefined) child.stdin.write(opts.input);
    child.stdin.end();
  });
}

/** Tiny promise mutex: serialises async critical sections. */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => {});
    return next;
  }
}

/** Counting semaphore queue. */
export class Queue {
  private active = 0;
  private waiting: Array<() => void> = [];
  constructor(private limit: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

export function normalizeEol(s: string): string {
  return s.replace(/\r\n/g, '\n');
}

/** 'crlf' only when every newline is CRLF. */
export function detectEol(s: string): 'lf' | 'crlf' {
  const crlf = (s.match(/\r\n/g) ?? []).length;
  const lf = (s.match(/\n/g) ?? []).length;
  return crlf > 0 && crlf === lf ? 'crlf' : 'lf';
}

export function applyEol(s: string, eol: 'lf' | 'crlf'): string {
  return eol === 'crlf' ? s.replace(/\n/g, '\r\n') : s;
}

/**
 * A stand-in for an object that is looked up at use time. Property reads and
 * method calls are forwarded to `get()` (which may throw, e.g. "no document
 * is open"), so long-lived route/tool code keeps working when the active
 * document is swapped.
 */
export function lazy<T extends object>(get: () => T): T {
  return new Proxy({} as T, {
    get(_t, prop) {
      const target = get() as Record<PropertyKey, unknown>;
      const v = target[prop];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
    set(_t, prop, value) {
      (get() as Record<PropertyKey, unknown>)[prop] = value;
      return true;
    },
  });
}

export function slugify(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'doc';
}
