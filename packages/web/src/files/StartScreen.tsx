import { useEffect, useState } from 'react';
import type { RecentDoc } from '@qwrite/core/types';
import { api } from '../api';
import { useController } from '../ui/context';
import { openFileDialog, openPath } from './store';
import { TemplateCards } from './TemplateGallery';

/** Shown when the server was started without a file (or the document was closed). */
export function StartScreen() {
  const c = useController();
  const [recent, setRecent] = useState<RecentDoc[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .fsRecent()
      .then((r) => setRecent(r.recent))
      .catch(() => {});
  }, []);
  return (
    <div className="qw-start">
      <h1>QWrite</h1>
      <p className="qw-muted">A Word-like editor for Quarto documents.</p>
      <div className="qw-row" style={{ justifyContent: 'center' }}>
        <button className="qw-btn qw-btn-primary" onClick={() => openFileDialog('new')}>
          New document…
        </button>
        <button className="qw-btn" onClick={() => openFileDialog('open')}>
          Open…
        </button>
      </div>
      {error && <p className="qw-missing-note">{error}</p>}
      <h2>Start from a template</h2>
      <TemplateCards />
      {recent.length > 0 && (
        <>
          <h2>Recent documents</h2>
          <ul className="qw-start-recent">
            {recent.map((r) => (
              <li key={r.path}>
                <button
                  onClick={() =>
                    openPath(c, r.path).catch((e) => setError(e instanceof Error ? e.message : String(e)))
                  }
                >
                  <span>{r.name}</span>
                  <span className="qw-muted qw-small">{r.path}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
