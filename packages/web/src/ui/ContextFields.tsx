import { File, Folder, X } from 'lucide-react';
import { useState } from 'react';
import { desktop } from '../desktop';
import { PathPicker } from '../files/PathPicker';
import { relativeTo } from '../files/store';
import type { ContextItem } from '@qwrite/core';

export const PURPOSE_HINT = 'Why is this document being crafted, who is the audience, and what context applies?';

/**
 * The context list: one row per file, folder or URL, with what it is. `baseDir` is the document's folder (a
 * chosen path is written relative to it); `onCommit` follows a change made by a button rather than by typing.
 */
export function ContextFields({ items, onChange, baseDir, onCommit }: { items: ContextItem[]; onChange: (items: ContextItem[]) => void; baseDir?: string; onCommit?: () => void }) {
  // In a browser there is no native dialog: the row the in-app picker is choosing for.
  const [picking, setPicking] = useState<number | null>(null);
  // Always a row to type into.
  const rows: ContextItem[] = items.length ? items : [{ path: '' }];
  const edit = (i: number, patch: Partial<ContextItem>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const picked = (i: number, target: string) => {
    edit(i, { path: baseDir ? relativeTo(baseDir, target) : target });
    onCommit?.();
  };
  const browse = async (i: number, folder: boolean) => {
    const d = desktop!;
    const target = await d.pick({ kind: folder ? (d.version >= 4 ? 'openFolder' : 'folder') : 'open', title: folder ? 'Choose a context folder' : 'Choose a context file', defaultPath: baseDir });
    if (target) picked(i, target);
  };
  return (
    <fieldset className="qw-context">
      <legend>
        Context <span className="qw-muted">(code, data, notes, URLs)</span>
      </legend>
      {rows.map((r, i) => (
        <div key={i} className="qw-context-row">
          <input className="qw-input" value={r.description ?? ''} onChange={(e) => edit(i, { description: e.target.value })} placeholder="What it is, e.g. Data analysis code" aria-label={`Context ${i + 1} description`} />
          <div className="qw-context-path">
            <input className="qw-input qw-mono" value={r.path} onChange={(e) => edit(i, { path: e.target.value })} placeholder="Path or URL" aria-label={`Context ${i + 1} path or URL`} />
            {desktop ? (
              <>
                <button type="button" className="qw-btn qw-btn-sm qw-btn-icon" title="Choose a file" aria-label={`Choose a file for context ${i + 1}`} onClick={() => void browse(i, false)}>
                  <File aria-hidden />
                </button>
                <button type="button" className="qw-btn qw-btn-sm qw-btn-icon" title="Choose a folder" aria-label={`Choose a folder for context ${i + 1}`} onClick={() => void browse(i, true)}>
                  <Folder aria-hidden />
                </button>
              </>
            ) : (
              <button type="button" className="qw-btn qw-btn-sm qw-btn-icon" title="Choose a file or folder" aria-label={`Browse for context ${i + 1}`} onClick={() => setPicking(i)}>
                <Folder aria-hidden />
              </button>
            )}
          </div>
          <button
            type="button"
            className="qw-fm-remove"
            title="Remove"
            aria-label={`Remove context ${i + 1}`}
            disabled={!items.length}
            onClick={() => {
              onChange(rows.filter((_, j) => j !== i));
              onCommit?.();
            }}
          >
            <X size={12} aria-hidden />
          </button>
        </div>
      ))}
      <button type="button" className="qw-link-btn qw-small" onClick={() => onChange([...rows, { path: '' }])}>
        + Add context
      </button>
      <p className="qw-muted qw-small">Resources listed here will be made accessible to AI agents</p>
      {picking !== null && (
        <PathPicker
          startDir={baseDir}
          onClose={() => setPicking(null)}
          onPick={(target) => {
            picked(picking, target);
            setPicking(null);
          }}
        />
      )}
    </fieldset>
  );
}
