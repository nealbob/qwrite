import { ArrowUp, FileText, Folder, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { FsListResponse } from '@qwrite/core/types';
import { api } from '../api';

/** A browser page's stand-in for a native "choose a file or folder" dialog, drawn over whatever asked for it. */
export function PathPicker({ startDir, onPick, onClose }: { startDir?: string; onPick: (path: string) => void; onClose: () => void }) {
  const [list, setList] = useState<FsListResponse | null>(null);
  const [error, setError] = useState('');
  const go = (dir: string) =>
    api.fsList(dir, 'all').then(
      (r) => {
        setList(r);
        setError('');
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  useEffect(() => {
    // With no folder to start in, the first of the places (not the bare drive list).
    void api.fsList(startDir ?? '', 'all').then((r) => (r.dir === '' && r.places.length ? go(r.places[0].path) : setList(r)), () => go(''));
  }, [startDir]);
  useEffect(() => {
    // Escape closes this dialog only, not the one under it.
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);

  return createPortal(
    <div className="qw-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="qw-modal is-wide qw-filedlg" role="dialog" aria-label="Choose a file or folder">
        <div className="qw-modal-head">
          <h3>Choose a file or folder</h3>
          <button type="button" className="qw-icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="qw-modal-body">
          <div className="qw-fd-bar">
            <button type="button" className="qw-btn qw-btn-sm qw-btn-icon" aria-label="Up one folder" title="Up one folder" disabled={!list || list.parent === null} onClick={() => list && list.parent !== null && void go(list.parent)}>
              <ArrowUp aria-hidden />
            </button>
            <span className="qw-mono qw-small">{list?.dir}</span>
          </div>
          <div className="qw-fd-body">
            <ul className="qw-fd-places">
              {list?.places.map((p) => (
                <li key={p.path}>
                  <button type="button" onClick={() => void go(p.path)}>{p.name}</button>
                </li>
              ))}
              <li>
                <button type="button" onClick={() => void go('')}>{navigator.platform.startsWith('Win') ? 'Drives' : 'Computer'}</button>
              </li>
            </ul>
            <ul className="qw-fd-list" aria-label="Folder contents">
              {list?.entries.map((e) => (
                <li key={e.path} className={e.kind === 'dir' ? 'is-dir' : 'is-file'} onClick={() => (e.kind === 'dir' ? void go(e.path) : onPick(e.path))}>
                  <span className="qw-fd-icon">{e.kind === 'dir' ? <Folder size={15} aria-hidden /> : <FileText size={15} aria-hidden />}</span>
                  {e.name}
                </li>
              ))}
            </ul>
          </div>
          {error && <p className="qw-missing-note">{error}</p>}
          <div className="qw-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="qw-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="qw-btn qw-btn-primary" disabled={!list?.dir} onClick={() => list && onPick(list.dir)}>
              Choose this folder
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
