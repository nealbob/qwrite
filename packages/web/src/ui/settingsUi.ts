/** Whether the Settings dialog (File > Settings…) is open, on which tab, and optionally which section. */
import { Store, useStore } from '../state/store';

export type SettingsTab = 'editor' | 'agents' | 'ai' | 'repository' | 'code' | 'zotero' | 'memory';

export const settingsUi = new Store<{ open: SettingsTab | null; section?: string | null }>({ open: null, section: null });
export const useSettingsUi = <S,>(select: (s: { open: SettingsTab | null; section?: string | null }) => S): S => useStore(settingsUi, select);
export const openSettings = (tab: SettingsTab = 'editor', section: string | null = null) =>
  settingsUi.set(tab === 'zotero' ? { open: 'ai', section: 'zotero' } : { open: tab, section });
export const closeSettings = () => settingsUi.set({ open: null, section: null });
