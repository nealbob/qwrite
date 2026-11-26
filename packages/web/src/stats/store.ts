/** Whether the Document statistics dialog (File > Document statistics…) is open. */
import { Store, useStore } from '../state/store';

export const statsUi = new Store<{ open: boolean }>({ open: false });
export const useStatsOpen = (): boolean => useStore(statsUi, (s) => s.open);
export const openStats = () => statsUi.set({ open: true });
export const closeStats = () => statsUi.set({ open: false });
