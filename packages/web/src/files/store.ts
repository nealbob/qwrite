/** UI state for the File menu's dialogs, and the actions behind the menu items. */
import { api } from '../api';
import type { DocController } from '../editor/controller';
import { Store, useStore } from '../state/store';
import { desktop } from '../desktop';

export type FileDialogMode = 'open' | 'new' | 'saveas' | 'folder' | 'image' | 'save';

export interface FileUiState {
  dialog: FileDialogMode | null;
  /** Folder to start in (default: the current document's folder). */
  startDir?: string;
  /** 'folder' mode: called with the chosen folder. */
  onFolder?: (dir: string) => void;
  /** 'image' mode: called with the chosen file's absolute path. */
  onFile?: (path: string) => void;
  /** Shown above the list (e.g. after a clone: "pick or create a document"). */
  note?: string;
  /** 'save' mode: the dialog title, the suggested file name, the files listed, and the writer (throws "already exists" to ask before replacing). */
  title?: string;
  defaultName?: string;
  filter?: 'html';
  onSave?: (path: string, overwrite: boolean) => Promise<void>;
  /** 'new' mode: start from this template's starter document (File > New from template). */
  template?: string;
  templateTitle?: string;
}

export const fileUi = new Store<FileUiState>({ dialog: null });
export const useFileUi = <S,>(select: (s: FileUiState) => S): S => useStore(fileUi, select);

const CLEAR = { startDir: undefined, onFolder: undefined, onFile: undefined, note: undefined, title: undefined, defaultName: undefined, filter: undefined, onSave: undefined, template: undefined, templateTitle: undefined };
export const openFileDialog = (dialog: FileDialogMode, opts: Omit<FileUiState, 'dialog'> = {}) => fileUi.set({ dialog, ...CLEAR, ...opts });
export const closeFileDialog = () => fileUi.set({ dialog: null, ...CLEAR });

/** Path of `file` relative to the folder `base`, with forward slashes (absolute if on another drive). */
export function relativeTo(base: string, file: string): string {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const b = norm(base).split('/');
  const f = norm(file).split('/');
  const ci = /^[A-Za-z]:$/.test(b[0] ?? '') || navigator.platform.startsWith('Win');
  const eq = (x: string, y: string) => (ci ? x.toLowerCase() === y.toLowerCase() : x === y);
  let i = 0;
  while (i < b.length && i < f.length - 1 && eq(b[i], f[i])) i++;
  if (i === 0) return f.join('/');
  return [...b.slice(i).map(() => '..'), ...f.slice(i)].join('/');
}

/** Save pending edits, then ask the server to switch documents; the `doc-switched` event reloads the UI. */
export async function openPath(c: DocController, path: string): Promise<void> {
  await c.flush().catch(() => {});
  await api.fsOpen(path);
}

/** Open a fresh editable copy of the bundled Getting Started guide. */
export async function openGuide(c: DocController, fresh = true): Promise<void> {
  await c.flush().catch(() => {});
  await api.fsGuide(fresh);
}

/**
 * File > Move to its own folder: the open document, its pictures, references, styles and history. The server
 * then opens it there.
 */
export async function moveToOwnFolder(c: DocController): Promise<void> {
  await c.flush();
  const r = await api.fsOwnFolder();
  c.toast([`The document is now in its own folder: ${r.path}.`, ...r.warnings].join(' '));
}

export async function closeDocument(c: DocController): Promise<void> {
  await c.flush().catch(() => {});
  await api.fsClose();
}

/** Stops the local QWrite app (it may be running without a console: started from the shortcut or by an MCP client). */
export async function quitApp(c: DocController): Promise<void> {
  await c.flush().catch(() => {});
  // Desktop app: quit everything (window, tray, server) through the app, not just the server.
  if (desktop) return desktop.quit();
  try {
    await api.quit();
    c.toast('QWrite has stopped. You can close this tab.');
  } catch (e) {
    c.toast(e instanceof Error ? e.message : String(e));
  }
}

export async function revealDocument(c: DocController): Promise<void> {
  try {
    await api.fsReveal();
  } catch (e) {
    c.toast(e instanceof Error ? e.message : String(e));
  }
}
