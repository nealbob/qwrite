/** UI state for the File menu's dialogs, and the actions behind the menu items. */
import { api } from '../api';
import type { DocController } from '../editor/controller';
import { Store, useStore } from '../state/store';

export type FileDialogMode = 'open' | 'new' | 'saveas' | 'folder';

export interface FileUiState {
  dialog: FileDialogMode | null;
  /** Folder to start in (default: the current document's folder). */
  startDir?: string;
  /** 'folder' mode: called with the chosen folder. */
  onFolder?: (dir: string) => void;
  /** Shown above the list (e.g. after a clone: "pick or create a document"). */
  note?: string;
}

export const fileUi = new Store<FileUiState>({ dialog: null });
export const useFileUi = <S,>(select: (s: FileUiState) => S): S => useStore(fileUi, select);

export const openFileDialog = (dialog: FileDialogMode, opts: Omit<FileUiState, 'dialog'> = {}) =>
  fileUi.set({ dialog, startDir: undefined, onFolder: undefined, note: undefined, ...opts });
export const closeFileDialog = () => fileUi.set({ dialog: null, startDir: undefined, onFolder: undefined, note: undefined });

/** Save pending edits, then ask the server to switch documents; the `doc-switched` event reloads the UI. */
export async function openPath(c: DocController, path: string): Promise<void> {
  await c.flush().catch(() => {});
  await api.fsOpen(path);
}

export async function closeDocument(c: DocController): Promise<void> {
  await c.flush().catch(() => {});
  await api.fsClose();
}

/** Stops the local qwrite app (it may be running without a console: started from the shortcut or by an MCP client). */
export async function quitApp(c: DocController): Promise<void> {
  await c.flush().catch(() => {});
  try {
    await api.quit();
    c.toast('qwrite has stopped. You can close this tab.');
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
