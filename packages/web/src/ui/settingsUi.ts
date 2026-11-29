/** Whether the Settings dialog (File > Settings…) is open, and on which tab. */
import { Store, useStore } from '../state/store';

export type SettingsTab = 'editor' | 'repository' | 'code' | 'zotero' | 'memory';

export const settingsUi = new Store<{ open: SettingsTab | null }>({ open: null });
export const useSettingsUi = <S,>(select: (s: { open: SettingsTab | null }) => S): S => useStore(settingsUi, select);
export const openSettings = (tab: SettingsTab = 'editor') => settingsUi.set({ open: tab });
export const closeSettings = () => settingsUi.set({ open: null });
