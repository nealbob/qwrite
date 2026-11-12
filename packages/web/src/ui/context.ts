import { createContext, useContext } from 'react';
import type { DocController } from '../editor/controller';
import type { AppState } from '../state/app';
import { useStore } from '../state/store';

export const ControllerContext = createContext<DocController | null>(null);

export function useController(): DocController {
  const c = useContext(ControllerContext);
  if (!c) throw new Error('ControllerContext missing');
  return c;
}

export function useAppState<S>(select: (s: AppState) => S): S {
  return useStore(useController().store, select);
}
