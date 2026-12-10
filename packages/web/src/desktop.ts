/**
 * The desktop app's bridge (packages/desktop/src/preload.cjs), present only when the page runs in the
 * QWrite desktop window. Everything here falls back to browser behaviour when it is absent.
 */
export interface PickOptions {
  /**
   * 'open': a file; 'save': a file name to write (also a new document's place and name, in one step); 'folder': a
   * folder, which may be made in the dialog; 'openFolder' (version 4; older apps show a file dialog): an existing
   * folder, as File > Open chooses a document's folder.
   */
  kind: 'open' | 'save' | 'folder' | 'openFolder';
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
  /** Version 4: the dialog's OK button ("Create"). */
  buttonLabel?: string;
  /** Version 4, macOS: the label of a save dialog's name field. */
  nameFieldLabel?: string;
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
  /** Version 2: every right-click the page did not cancel, with what only Electron knows (spelling). Returns the unsubscriber. */
  onContextMenu?(fn: (p: DesktopContextMenu) => void): () => void;
  /** Version 2: a clipboard command on the focused element. */
  edit?(cmd: 'cut' | 'copy' | 'paste' | 'pasteAndMatchStyle' | 'selectAll'): void;
  /** Version 2: replace the misspelled word at the last right-click (plain text fields). */
  replaceMisspelling?(word: string): void;
  /** Version 2: add a word to the spell checker's custom dictionary. */
  addToDictionary?(word: string): void;
  /** Version 3: show a page (a deck's Reveal.js slides) full screen in a window of its own. */
  present?(url: string): Promise<void>;
  /** Version 5: sync the Windows titleBarOverlay colours with the active CSS theme tokens. */
  setTitleBarOverlay?(opts: { color?: string; symbolColor?: string }): void;
}

/** Electron's context-menu parameters, as the desktop app passes them on. */
export interface DesktopContextMenu {
  x: number;
  y: number;
  misspelledWord: string;
  suggestions: string[];
  isEditable: boolean;
  selectionText: string;
  editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean };
}

export const desktop: DesktopBridge | null = (window as unknown as { qwriteDesktop?: DesktopBridge }).qwriteDesktop ?? null;
