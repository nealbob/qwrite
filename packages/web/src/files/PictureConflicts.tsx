/**
 * A picture kept updated from its original file, whose copy in the document's folder was edited by hand: the
 * original has changed, so which one to keep? Asked when the document opens and when it happens.
 */
import { useEffect, useState } from 'react';
import type { PictureConflict } from '@qwrite/core/types';
import { api } from '../api';
import { Modal } from '../ui/Dialogs';
import { useAppState, useController } from '../ui/context';

export function PictureConflicts() {
  const c = useController();
  const path = useAppState((s) => s.payload?.path ?? null);
  const [list, setList] = useState<PictureConflict[]>([]);
  useEffect(() => {
    if (!path) return setList([]);
    const ask = () => api.pictureConflicts().then((r) => setList(r.conflicts), () => {});
    void ask();
    return c.onEvent((e) => e.type === 'picture-conflict' && void ask());
  }, [c, path]);
  const p = list[0];
  if (!p) return null;
  const use = (which: 'original' | 'copy') =>
    api.pictureResolve(p.path, which).then(
      (r) => setList(r.conflicts),
      (e) => c.toast((e as Error).message),
    );
  return (
    <Modal title="The original picture has changed" onClose={() => setList(list.slice(1))}>
      <p>
        <strong>{p.path}</strong> is kept updated from {p.original}, but this document&apos;s copy was also edited.
      </p>
      <div className="qw-row" style={{ justifyContent: 'flex-end' }}>
        <button className="qw-btn" onClick={() => void use('copy')}>
          Keep this copy
        </button>
        <button className="qw-btn qw-btn-primary" onClick={() => void use('original')}>
          Replace it with the original
        </button>
      </div>
    </Modal>
  );
}
