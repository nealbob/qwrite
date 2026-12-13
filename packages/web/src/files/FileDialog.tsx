import { ArrowUp, FileText, Folder, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { FsEntry, FsListResponse } from '@qwrite/core/types';
import { api } from '../api';
import { useAppState, useController } from '../ui/context';
import { fileUrl } from '../editor/schema';
import { closeFileDialog, fileUi, openFileDialog, openPath, relativeTo, useFileUi, type FileDialogMode } from './store';
import { desktop } from '../desktop';

const TITLES: Record<FileDialogMode, string> = { open: 'Open document', new: 'Create new document folder', saveas: 'Save a copy (creates document folder)', folder: 'Select a folder', image: 'Choose an image', save: 'Save' };

const sepOf = (p: string) => (p.includes('\\') || /^[A-Za-z]:/.test(p) ? '\\' : '/');
const dirname = (p: string) => p.replace(/[\\/][^\\/]*$/, '') || p;
const join = (dir: string, name: string) => (dir.endsWith('/') || dir.endsWith('\\') ? dir + name : dir + sepOf(dir) + name);

/**
 * The folder a dialog starts in: the document's, but for a new document, a copy or Open the one its folder is in
 * (a document has a folder of its own; inside it, only a file would be added, and Open chooses a document's folder).
 */
function startFolder(mode: FileDialogMode, doc: { path: string; meta?: Record<string, unknown> } | null): string {
  if (!doc?.path) return '';
  const dir = dirname(doc.path);
  const own = /"qwrite-[a-z]+"/.test(JSON.stringify(doc.meta?.format ?? ''));
  return own && (mode === 'new' || mode === 'saveas' || mode === 'open') ? dirname(dir) : dir;
}

/** The in-app file chooser (a browser page has no native file paths); in the desktop app, the native dialogs. */
export function FileDialog() {
  const mode = useFileUi((s) => s.dialog);
  const startDir = useFileUi((s) => s.startDir);
  if (!mode) return null;
  if (desktop) {
    if (mode === 'new') return <DesktopNewWithPurpose key={`new:${startDir ?? ''}`} />;
    return <NativeChooser key={`${mode}:${startDir ?? ''}`} mode={mode} />;
  }
  return <Chooser key={`${mode}:${startDir ?? ''}`} mode={mode} />;
}

/**
 * Desktop new-document flow: first ask for the document's mandatory Purpose (and optional linked
 * material), then open the native folder save picker to create the document folder.
 */
function DesktopNewWithPurpose() {
  const templateTitle = useFileUi((s) => s.templateTitle);
  const template = useFileUi((s) => s.template);
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('');
  const [linksText, setLinksText] = useState('');
  const [picking, setPicking] = useState(false);

  if (picking) {
    const links = linksText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    return <NativeChooser mode="new" newOpts={{ title: template ? undefined : title.trim() || undefined, purpose: purpose.trim(), links }} />;
  }

  const heading = templateTitle ? `New document from “${templateTitle}”` : 'New document';
  return (
    <div className="qw-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && closeFileDialog()}>
      <div className="qw-modal" role="dialog" aria-label={heading}>
        <div className="qw-modal-head">
          <h3>{heading}</h3>
          <button className="qw-icon-btn" onClick={closeFileDialog} aria-label="Close">
            <X size={18} aria-hidden />
          </button>
        </div>
        <form
          className="qw-modal-body qw-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (purpose.trim()) setPicking(true);
          }}
        >
          {!template && (
            <label>
              Title <span className="qw-muted">(optional)</span>
              <input className="qw-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Document title" />
            </label>
          )}
          <label>
            <span>
              Purpose <span className="qw-missing-note">*</span>
            </span>
            <textarea
              className="qw-input"
              rows={4}
              autoFocus
              required
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="Why is this document being crafted, who is the audience, and what context applies? (e.g. Journal article for JQAS drawing on analysis in ../scripts/model.R, or ABARES report on basin allocations)"
            />
            <span className="qw-muted qw-small">Saved in the document&apos;s metadata so AI assistants always understand its goal and audience.</span>
          </label>
          <label>
            Linked files or URLs <span className="qw-muted">(optional, one per line)</span>
            <textarea
              className="qw-input qw-mono"
              rows={2}
              value={linksText}
              onChange={(e) => setLinksText(e.target.value)}
              placeholder={'../scripts/analysis.R\ndata/summary.csv'}
            />
          </label>
          <div className="qw-row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button type="button" className="qw-btn" onClick={closeFileDialog}>
              Cancel
            </button>
            <button type="submit" className="qw-btn qw-btn-primary" disabled={!purpose.trim()}>
              Choose folder &amp; create…
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

const DOCS = [{ name: 'Quarto and Markdown', extensions: ['qmd', 'md'] }];
const IMAGES = [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'svg', 'webp', 'pdf'] }];

/** A name for a new document (or copy) in `dir` that no folder or document there has yet: "Untitled", "Untitled 2", … */
async function freeName(dir: string, base: string): Promise<string> {
  if (!dir) return base;
  const taken = new Set(await api.fsList(dir).then((r) => r.entries.map((e) => e.name.replace(/\.(qmd|md)$/i, '').toLowerCase()), () => [] as string[]));
  let name = base;
  for (let i = 2; taken.has(name.toLowerCase()) && i < 1000; i++) name = `${base} ${i}`;
  return name;
}

/**
 * Runs the native dialog for `mode`, then does what the in-app chooser's submit does. A new document or a copy
 * is a folder: the save dialog asks for its place and name in one step (the name becomes the folder's and the
 * .qmd's). Open chooses the document's folder; the server opens the document in it.
 */
function NativeChooser({ mode, newOpts }: { mode: FileDialogMode; newOpts?: { title?: string; purpose?: string; links?: string[] } }) {
  const c = useController();
  const current = useAppState((s) => s.payload);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const ui = fileUi.get();
      const d = desktop!;
      const docDir = current?.path ? dirname(current.path) : '';
      const startIn = ui.startDir ?? startFolder(mode, current);
      const at = (name: string) => (startIn && name ? join(startIn, name) : startIn || name || undefined);
      const title = mode === 'new' && ui.templateTitle ? `Create document folder from "${ui.templateTitle}"` : (mode === 'save' && ui.title) || TITLES[mode];
      try {
        if (mode === 'new' || mode === 'saveas') {
          const base = mode === 'new' ? (ui.defaultName ?? 'Untitled').replace(/\.(qmd|md)$/i, '') : `${(current?.name ?? 'document').replace(/\.[^.]+$/, '')} copy`;
          let suggested = await freeName(startIn, base);
          // A name that is taken (a folder with files in it): say so, and ask again.
          for (;;) {
            const target = alive ? await d.pick({ kind: 'save', title, defaultPath: at(suggested), buttonLabel: 'Create folder', nameFieldLabel: 'Folder name:' }) : null;
            if (!alive || !target) break;
            await c.flush().catch(() => {});
            try {
              if (mode === 'new') await api.fsNew(target, newOpts?.title, ui.template, undefined, newOpts?.purpose, newOpts?.links);
              else for (const w of (await api.fsSaveAs(target)).warnings ?? []) c.toast(w);
              break;
            } catch (e) {
              const m = msg(e);
              c.toast(m);
              if (!/already exists/i.test(m)) break;
              suggested = target.replace(/^.*[\\/]/, '').replace(/\.(qmd|md)$/i, '');
            }
          }
          if (alive) closeFileDialog();
          return;
        }
        if (mode === 'open') {
          // Older desktop apps (bridge version < 4) have no folder-only dialog: they choose the .qmd itself.
          const byFolder = d.version >= 4;
          let target = await d.pick(byFolder ? { kind: 'openFolder', title, defaultPath: at(''), buttonLabel: 'Open' } : { kind: 'open', title, defaultPath: at(''), filters: DOCS });
          if (!alive) return;
          closeFileDialog();
          if (!target) return;
          try {
            await openPath(c, target);
          } catch (e) {
            // A folder with several documents in it: choose one of them.
            if (!byFolder || !/several documents/i.test(msg(e))) throw e;
            target = await d.pick({ kind: 'open', title: `${title}: choose one of the documents in "${target.replace(/^.*[\\/]/, '')}"`, defaultPath: target, filters: DOCS });
            if (target) await openPath(c, target);
          }
          return;
        }
        const suggested = mode === 'save' ? (ui.defaultName ?? '') : '';
        const kind = mode === 'folder' ? 'folder' : mode === 'save' ? 'save' : 'open';
        const filters = mode === 'image' ? IMAGES : mode === 'save' && ui.filter === 'html' ? [{ name: 'HTML', extensions: ['html'] }] : undefined;
        const target = await d.pick({ kind, title: mode === 'folder' ? 'Select a folder' : title, defaultPath: at(suggested), filters });
        if (!alive) return;
        closeFileDialog();
        if (!target) return;
        // The native save dialog has already asked before replacing a file.
        if (mode === 'folder') ui.onFolder?.(target);
        else if (mode === 'image') ui.onFile?.(docDir ? relativeTo(docDir, target) : target.replace(/\\/g, '/'));
        else if (mode === 'save') await ui.onSave?.(target, true);
      } catch (e) {
        closeFileDialog();
        c.toast(msg(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  return null;
}

function Chooser({ mode }: { mode: FileDialogMode }) {
  const c = useController();
  const current = useAppState((s) => s.payload);
  const startDir = useFileUi((s) => s.startDir);
  const note = useFileUi((s) => s.note);
  const [list, setList] = useState<FsListResponse | null>(null);
  const [dirInput, setDirInput] = useState('');
  const template = useFileUi((s) => s.template);
  const templateTitle = useFileUi((s) => s.templateTitle);
  const [name, setName] = useState(
    mode === 'new' ? (fileUi.get().defaultName ?? 'Untitled') : mode === 'saveas' ? (current?.name ?? 'document').replace(/\.[^.]+$/, '') + ' copy' : mode === 'save' ? (fileUi.get().defaultName ?? '') : '',
  );
  const listFilter = mode === 'image' ? 'images' : mode === 'save' ? fileUi.get().filter : undefined;
  const heading = mode === 'new' && templateTitle ? `Create document folder from "${templateTitle}"` : (mode === 'save' && fileUi.get().title) || TITLES[mode];
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('');
  const [linksText, setLinksText] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);

  const go = useCallback(async (dir: string) => {
    try {
      const r = await api.fsList(dir, listFilter);
      setList(r);
      setDirInput(r.dir);
      setSelected(null);
      setError(null);
    } catch (e) {
      setError(msg(e));
    }
  }, [mode]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const start = startDir ?? startFolder(mode, current);
        const first = await api.fsList(start, listFilter);
        if (!alive) return;
        if (first.dir === '' && first.places.length) await go(first.places[0].path);
        else {
          setList(first);
          setDirInput(first.dir);
        }
      } catch (e) {
        if (alive) setError(msg(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [current?.path, startDir, go, mode]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && closeFileDialog();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const dir = list?.dir ?? '';
  const docDir = current?.path ? dirname(current.path) : '';
  // Open: the document chosen, else this folder when a document is in it (the server opens the folder's document).
  const docHere = mode === 'open' && !!dir && !!list?.entries.some((e) => e.kind === 'file');
  const target = mode === 'folder' ? dir || null : mode === 'open' ? (selected ?? (docHere ? dir : null)) : mode === 'image' ? selected : dir && name.trim() ? join(dir, name.trim()) : null;

  const submit = async (overwrite = false) => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === 'folder') {
        const cb = fileUi.get().onFolder;
        closeFileDialog();
        cb?.(target);
        return;
      }
      if (mode === 'image') {
        const cb = fileUi.get().onFile;
        closeFileDialog();
        cb?.(docDir ? relativeTo(docDir, target) : target.replace(/\\/g, '/'));
        return;
      }
      if (mode === 'save') {
        await fileUi.get().onSave?.(target, overwrite);
        closeFileDialog();
        return;
      }
      if (mode === 'open') await openPath(c, target);
      else if (mode === 'new') {
        if (!purpose.trim()) {
          setError('Please enter a Purpose for this document.');
          return;
        }
        await c.flush().catch(() => {});
        const links = linksText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        await api.fsNew(target, template ? undefined : title, template, undefined, purpose.trim(), links);
      } else {
        await c.flush().catch(() => {});
        for (const w of (await api.fsSaveAs(target)).warnings ?? []) c.toast(w);
      }
      closeFileDialog();
    } catch (e) {
      const m = msg(e);
      if (mode === 'save' && /already exists/i.test(m)) setConfirmReplace(true);
      else setError(m);
    } finally {
      setBusy(false);
    }
  };

  const pick = (e: FsEntry) => {
    if (e.kind === 'dir') void go(e.path);
    else if (mode !== 'folder') {
      setSelected(e.path);
      if (mode === 'image') return;
      setName(e.name);
      setConfirmReplace(false);
    }
  };

  return (
    <div className="qw-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && closeFileDialog()}>
      <div className="qw-modal is-wide qw-filedlg" role="dialog" aria-label={heading}>
        <div className="qw-modal-head">
          <h3>{heading}</h3>
          <button className="qw-icon-btn" onClick={closeFileDialog} aria-label="Close">
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="qw-modal-body">
          <div className="qw-fd-bar">
            <button className="qw-btn qw-btn-sm qw-btn-icon" aria-label="Up one folder" title="Up one folder" disabled={!list || list.parent === null} onClick={() => list && list.parent !== null && void go(list.parent)}>
              <ArrowUp aria-hidden />
            </button>
            <input
              className="qw-input"
              value={dirInput}
              placeholder="Folder path"
              onChange={(e) => setDirInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void go(dirInput)}
              aria-label="Folder"
            />
          </div>
          <div className="qw-fd-body">
            <ul className="qw-fd-places">
              {list?.places.map((p) => (
                <li key={p.path}>
                  <button onClick={() => void go(p.path)}>{p.name}</button>
                </li>
              ))}
              <li>
                <button onClick={() => void go('')}>{navigator.platform.startsWith('Win') ? 'Drives' : 'Computer'}</button>
              </li>
            </ul>
            <ul className="qw-fd-list" aria-label="Folder contents">
              {list?.entries.map((e) => (
                <li
                  key={e.path}
                  className={`${e.kind === 'dir' ? 'is-dir' : 'is-file'}${selected === e.path ? ' is-selected' : ''}`}
                  onClick={() => pick(e)}
                  onDoubleClick={() => e.kind === 'file' && (mode === 'open' || mode === 'image') && void submit()}
                >
                  <span className="qw-fd-icon">{e.kind === 'dir' ? <Folder size={15} aria-hidden /> : <FileText size={15} aria-hidden />}</span>
                  {e.name}
                </li>
              ))}
              {list && !list.entries.length && <li className="qw-muted qw-fd-empty">{mode === 'image' ? 'No folders or images (png, jpg, gif, svg, webp, pdf) here.' : listFilter === 'html' ? 'No folders or .html files here.' : 'No folders or .qmd / .md files here.'}</li>}
            </ul>
          </div>
          {note && <p className="qw-small qw-fd-note">{note}</p>}
          {mode === 'open' && !note && <p className="qw-muted qw-small qw-fd-note">Go into the document&apos;s folder and choose Open, or choose one of the documents listed.</p>}
          {mode === 'image' && selected && docDir && !/\.pdf$/i.test(selected) && (
            <div style={{ marginTop: 8 }}>
              <img alt="" src={fileUrl(relativeTo(docDir, selected))} style={{ maxHeight: 90, maxWidth: '100%', border: '1px solid var(--qw-line)' }} />
            </div>
          )}
          {mode !== 'open' && mode !== 'folder' && mode !== 'image' && (
            <div className="qw-form" style={{ marginTop: 10 }}>
              <label>
                {mode === 'save' ? 'File name' : mode === 'new' || mode === 'saveas' ? 'Folder name' : 'Name'}
                <input className="qw-input" value={name} onChange={(e) => (setName(e.target.value), setConfirmReplace(false))} onKeyDown={(e) => e.key === 'Enter' && void submit()} />
              </label>
              {(mode === 'new' || mode === 'saveas') && (
                <p className="qw-muted qw-small" style={{ margin: 0 }}>
                  The document gets a folder of this name, with its pictures and styles.
                </p>
              )}
              {mode === 'new' && !template && (
                <label>
                  Title <span className="qw-muted">(optional)</span>
                  <input className="qw-input" value={title} onChange={(e) => setTitle(e.target.value)} />
                </label>
              )}
              {mode === 'new' && (
                <>
                  <label>
                    <span>
                      Purpose <span className="qw-missing-note">*</span>
                    </span>
                    <textarea
                      className="qw-input"
                      rows={3}
                      required
                      value={purpose}
                      onChange={(e) => setPurpose(e.target.value)}
                      placeholder="Why is this document being crafted, who is the audience, and what context applies? (e.g. Journal article for JQAS drawing on ../scripts/model.R)"
                    />
                  </label>
                  <label>
                    Linked files or URLs <span className="qw-muted">(optional, one per line)</span>
                    <textarea
                      className="qw-input qw-mono"
                      rows={2}
                      value={linksText}
                      onChange={(e) => setLinksText(e.target.value)}
                      placeholder={'../scripts/analysis.R\ndata/summary.csv'}
                    />
                  </label>
                </>
              )}
            </div>
          )}
          {mode !== 'image' && mode !== 'save' && <p className="qw-muted qw-small qw-fd-note">QWrite keeps a history of every edit in git (without committing to your branch until you choose Commit changes), and runs <code>git init</code> in the document&apos;s folder if it is not a repository yet.</p>}
          {error && <p className="qw-missing-note">{error}</p>}
          {confirmReplace && <p className="qw-missing-note">A file with that name already exists. Replace it?</p>}
          <div className="qw-row" style={{ justifyContent: 'flex-end' }}>
            {mode === 'open' && dir && (
              <button className="qw-btn" style={{ marginRight: 'auto' }} onClick={() => openFileDialog('new', { startDir: dir })}>
                New document here…
              </button>
            )}
            <button className="qw-btn" onClick={closeFileDialog}>
              Cancel
            </button>
            {confirmReplace ? (
              <button className="qw-btn qw-btn-primary" disabled={busy} onClick={() => void submit(true)}>
                Replace
              </button>
            ) : (
              <button className="qw-btn qw-btn-primary" disabled={!target || busy || (mode === 'new' && !purpose.trim())} onClick={() => void submit()}>
                {mode === 'open' ? 'Open' : mode === 'image' ? 'Choose' : mode === 'new' || mode === 'saveas' ? 'Create folder' : mode === 'folder' ? 'Choose this folder' : 'Save'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function msg(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^[A-Z]+ \/\S+: /, '');
}
