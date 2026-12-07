/** What the toolbar needs to know about the source editor (heading level at the cursor, undo/redo depth). */
import { Store, useStore } from '../state/store';

export interface SourceFmt {
  level: number;
  /** Paragraph-style id at the cursor ('0', '2', '2u', 'note'; see editor/paraStyle.ts). */
  style: string;
  /** Paragraph alignment at the cursor (an aligned `:::` div around it, else left). */
  align: 'left' | 'center' | 'right';
  canUndo: boolean;
  canRedo: boolean;
}

export const NO_SOURCE_FMT: SourceFmt = { level: 0, style: '0', align: 'left', canUndo: false, canRedo: false };

export const sourceFmt = new Store<SourceFmt>(NO_SOURCE_FMT);

export const useSourceFmt = <S,>(select: (f: SourceFmt) => S): S => useStore(sourceFmt, select);

/** The source text changed or the cursor moved (for the Outline tab in Source mode). */
export const sourceTick = new Store<{ n: number; cursor: number }>({ n: 0, cursor: 0 });
