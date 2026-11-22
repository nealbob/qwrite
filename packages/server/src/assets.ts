import fs from 'node:fs/promises';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';

/** Local image paths a document references (markdown `![](p)` and HTML `<img src>`), as written. */
export function referencedImages(text: string): string[] {
  const out = new Set<string>();
  const add = (raw: string) => {
    let p = raw.trim().replace(/^<|>$/g, '');
    if (!p || /^([a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(p)) return;
    p = p.split(/[?#]/)[0];
    try {
      p = decodeURIComponent(p);
    } catch {
      /* keep as written */
    }
    if (p) out.add(p);
  };
  for (const m of text.matchAll(/!\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)/g)) add(m[1]);
  for (const m of text.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) add(m[1]);
  return [...out];
}

/**
 * Watches just the image files the open document references (never the folder tree, so it stays cheap on
 * large repositories) and reports a debounced change with the path as written in the document.
 */
export class AssetWatcher {
  private watcher?: FSWatcher;
  private abs = new Map<string, string>(); // absolute file -> path as written
  private timers = new Map<string, NodeJS.Timeout>();
  private refreshing: Promise<void> = Promise.resolve();

  constructor(
    private docDir: string,
    private readText: () => Promise<string>,
    private onChange: (path: string, mtime: number) => void,
    private debounceMs = 300,
  ) {}

  start(): void {
    if (this.watcher) return;
    this.watcher = chokidar.watch([], { ignoreInitial: true });
    const handler = (file: string) => {
      const key = path.resolve(file);
      clearTimeout(this.timers.get(key));
      this.timers.set(
        key,
        setTimeout(() => {
          this.timers.delete(key);
          const rel = this.abs.get(key);
          if (!rel) return;
          fs.stat(key).then(
            (st) => this.onChange(rel, st.mtimeMs),
            () => this.onChange(rel, Date.now()),
          );
        }, this.debounceMs),
      );
    };
    this.watcher.on('change', handler).on('add', handler).on('unlink', handler);
    void this.refresh();
  }

  /** Re-read the referenced set (call when the document changes). */
  refresh(): Promise<void> {
    if (!this.watcher) return Promise.resolve();
    this.refreshing = this.refreshing.then(async () => {
      let text: string;
      try {
        text = await this.readText();
      } catch {
        return;
      }
      const root = path.resolve(this.docDir);
      const want = new Map<string, string>();
      for (const rel of referencedImages(text)) {
        const a = path.resolve(root, rel);
        if (a.startsWith(root + path.sep)) want.set(a, rel);
      }
      const w = this.watcher;
      if (!w) return;
      for (const f of this.abs.keys()) if (!want.has(f)) w.unwatch(f);
      for (const f of want.keys()) if (!this.abs.has(f)) w.add(f);
      this.abs = want;
    });
    return this.refreshing;
  }

  async close(): Promise<void> {
    const w = this.watcher;
    this.watcher = undefined;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await this.refreshing.catch(() => {});
    await w?.close();
  }
}
