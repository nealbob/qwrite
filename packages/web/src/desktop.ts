/**
 * The desktop app's bridge (packages/desktop/src/preload.cjs), present only when the page runs in the
 * QWrite desktop window. Everything here falls back to browser behaviour when it is absent.
 */
export interface PickOptions {
  kind: 'open' | 'save' | 'folder';
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface DesktopBridge {
  version: number;
  platform: string;
  /** A native file/folder dialog; resolves with the chosen path, or null when cancelled. */
  pick(opts: PickOptions): Promise<string | null>;
  /** Opens a file with its default app (an exported .docx in Word). */
  openPath(path: string): Promise<void>;
  /** Quits the whole app (window, tray and server). */
  quit(): void;
  /** Registers the save to run before the window hides or the app quits. */
  onFlushRequest(fn: () => Promise<void>): void;
}

export const desktop: DesktopBridge | null = (window as unknown as { qwriteDesktop?: DesktopBridge }).qwriteDesktop ?? null;
