/** What the toolbar needs to know about the source editor (heading level at the cursor, undo/redo depth). */
import { Store, useStore } from '../state/store';

export interface SourceFmt {
  level: number;
  canUndo: boolean;
  canRedo: boolean;
}

export const NO_SOURCE_FMT: SourceFmt = { level: 0, canUndo: false, canRedo: false };

export const sourceFmt = new Store<SourceFmt>(NO_SOURCE_FMT);

export const useSourceFmt = <S,>(select: (f: SourceFmt) => S): S => useStore(sourceFmt, select);
