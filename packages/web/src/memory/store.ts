/** Writing memory in the web app: the current memories and proposals (GET /api/memory), kept fresh from server events. */
import type { MemoryResponse } from '@qwrite/core/types';
import { api } from '../api';
import type { DocController } from '../editor/controller';
import { Store, useStore } from '../state/store';
import { openSettings, settingsUi } from '../ui/settingsUi';

export interface MemoryUiState {
  data: MemoryResponse | null;
  error: string | null;
}

export const memoryUi = new Store<MemoryUiState>({ data: null, error: null });
export const useMemoryUi = <S,>(select: (s: MemoryUiState) => S): S => useStore(memoryUi, select);

let seq = 0;
export async function refreshMemory(): Promise<MemoryResponse | null> {
  const my = ++seq;
  try {
    const data = await api.memory();
    if (my === seq) memoryUi.set({ data, error: null });
    return data;
  } catch (e) {
    if (my === seq) memoryUi.set({ error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

export const openMemory = () => openSettings('memory');

/** Keep memory fresh; tell the author when an agent proposes an update. Returns a disposer. */
export function initMemory(c: DocController): () => void {
  const seen = new Set<string>();
  let first = true;
  const update = async () => {
    const d = await refreshMemory();
    if (!d) return;
    const fresh = d.proposals.filter((p) => !seen.has(p.id));
    for (const p of d.proposals) seen.add(p.id);
    // Not on the first load (those were waiting already), nor while the author has the memory tab open.
    if (first) {
      first = false;
      if (!d.proposals.length) return;
      c.toast(`${d.proposals.length} writing memory update${d.proposals.length > 1 ? 's' : ''} waiting for review`, { label: 'Review', run: openMemory });
      return;
    }
    if (!fresh.length || settingsUi.get().open === 'memory') return;
    const who = [...new Set(fresh.map((p) => p.proposedBy).filter(Boolean))].join(', ') || 'An assistant';
    c.toast(`${who} proposed ${fresh.length === 1 ? 'a writing memory update' : `${fresh.length} writing memory updates`}`, { label: 'Review', run: openMemory });
  };
  void update();
  return c.onEvent((e) => {
    if (e.type === 'memory-changed' || e.type === 'doc-switched') void update();
  });
}
