/** UI state for the File menu's dialogs, and the actions behind the menu items. */
import { api } from '../api';
import type { DocController } from '../editor/controller';
import { Store, useStore } from '../state/store';

export type FileDialogMode = 'open' | 'new' | 'saveas';

export const fileUi = new Store<{ dialog: FileDialogMode | null }>({ dialog: null });
export const useFileUi = <S,>(select: (s: { dialog: FileDialogMode | null }) => S): S => useStore(fileUi, select);

export const openFileDialog = (dialog: FileDialogMode) => fileUi.set({ dialog });
export const closeFileDialog = () => fileUi.set({ dialog: null });

/** Save pending edits, then ask the server to switch documents; the `doc-switched` event reloads the UI. */
export async function openPath(c: DocController, path: string): Promise<void> {
  await c.flush().catch(() => {});
  await api.fsOpen(path);
}

export async function closeDocument(c: DocController): Promise<void> {
  await c.flush().catch(() => {});
  await api.fsClose();
}

export async function revealDocument(c: DocController): Promise<void> {
  try {
    await api.fsReveal();
  } catch (e) {
    c.toast(e instanceof Error ? e.message : String(e));
  }
}
