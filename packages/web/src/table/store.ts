import { Store } from '../state/store';

export interface TableUiState {
  /** Insert-table dialog open. */
  dialog: boolean;
  /** Context menu position (viewport), if open. */
  menu: { x: number; y: number } | null;
  /** Position of the qwTable whose label popover is open. */
  labelPop: number | null;
}

export const tableStore = new Store<TableUiState>({ dialog: false, menu: null, labelPop: null });
