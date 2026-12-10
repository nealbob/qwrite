/** Whether the Settings dialog (File > Settings…) is open, and on which tab. */
import { Store, useStore } from '../state/store';

export type SettingsTab = 'editor' | 'ai' | 'repository' | 'code' | 'zotero' | 'memory';

export const settingsUi = new Store<{ open: SettingsTab | null; section?: string | null }>({ open: null, section: null });
export const useSettingsUi = <S,>(select: (s: { open: SettingsTab | null; section?: string | null }) => S): S => useStore(settingsUi, select);
export const openSettings = (tab: SettingsTab = 'editor') =>
  settingsUi.set(tab === 'zotero' ? { open: 'ai', section: 'zotero' } : { open: tab, section: null });
export const closeSettings = () => settingsUi.set({ open: null, section: null });
