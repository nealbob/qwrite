/**
 * Settings (the gear, or File > Settings…): one dialog with the editor / view preferences (the page
 * ones shared with the View menu), the repository settings, code execution and the Zotero connection.
 */
import { useEffect, useState } from 'react';
import { api, type ProfileInfo } from '../api';
import { useAppState, useController } from './context';
import { Modal } from './Dialogs';
import { closeSettings, openSettings, useSettingsUi, type SettingsTab } from './settingsUi';
import { ZoteroSettings } from './ZoteroPanel';
import { CodeSettingsForm } from './CodeSettings';
import { RepoSettingsForm } from '../git/GitUI';
import { MemorySettings } from '../memory/MemoryUI';
import { SOURCE_FONT_SIZES, setSourcePrefs, useSourcePrefs } from '../source/prefs';
import { SCHEMES } from '../source/themes';
import { ZOOMS, setPagePrefs, usePagePrefs, type Zoom } from '../page/prefs';

const TABS: Array<[SettingsTab, string]> = [
  ['editor', 'Editor'],
  ['repository', 'Repository'],
  ['code', 'Code'],
  ['zotero', 'Zotero'],
  ['memory', 'Writing memory'],
];

/** Your name: on your edits, comments and commits. Machine-level; empty uses the computer account's name. */
function NameSettings() {
  const c = useController();
  const [info, setInfo] = useState<ProfileInfo | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    let live = true;
    void api.getProfile().then(
      (p) => {
        if (!live) return;
        setInfo(p);
        setDraft(p.displayName ?? '');
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  const save = async (name: string | null) => {
    setBusy(true);
    setMsg('');
    try {
      const p = await api.setProfile({ displayName: name });
      setInfo(p);
      setDraft(p.displayName ?? '');
      const payload = c.store.get().payload;
      if (payload && p.user) c.store.set({ payload: { ...payload, user: p.user, userAliases: p.userAliases } });
      setMsg('Saved');
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const fallback = info?.defaultName || 'your computer account name';
  const changed = (draft.trim() || null) !== (info?.displayName ?? null);
  return (
    <div className="qw-settings-section">
      <h4>Your name</h4>
      <p className="qw-muted qw-small">
        Shown on your edits and comments, and used as the author of your commits. Leave it empty to use this computer's account name ({fallback}). Edits you made under your other names stay yours.
      </p>
      <form
        className="qw-row"
        onSubmit={(e) => {
          e.preventDefault();
          void save(draft.trim() || null);
        }}
      >
        <input className="qw-input" value={draft} placeholder={info?.defaultName ?? ''} maxLength={60} onChange={(e) => setDraft(e.target.value)} aria-label="Your name" />
        <button type="submit" className="qw-btn" disabled={busy || !info || !changed}>
          Save
        </button>
        {info?.displayName && (
          <button type="button" className="qw-btn" disabled={busy} onClick={() => void save(null)}>
            Use computer's name
          </button>
        )}
        {msg && <span className="qw-muted qw-small">{msg}</span>}
      </form>
    </div>
  );
}

function EditorSettings() {
  const scheme = useSourcePrefs((p) => p.scheme);
  const numbers = useSourcePrefs((p) => p.lineNumbers);
  const wrap = useSourcePrefs((p) => p.wrap);
  const vim = useSourcePrefs((p) => p.vim);
  const fontSize = useSourcePrefs((p) => p.fontSize);
  const path = useAppState((s) => s.payload?.path ?? '');
  const page = usePagePrefs(path);
  const hasDoc = !!path;
  const setPage = (p: Parameters<typeof setPagePrefs>[1]) => setPagePrefs(path, p);
  return (
    <>
      <NameSettings />
      <div className="qw-settings-section">
        <h4>Source mode</h4>
        <label className="qw-block">
          Colour scheme
          <select className="qw-input" value={scheme} onChange={(e) => setSourcePrefs({ scheme: e.target.value })}>
            {SCHEMES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="qw-block" title="Ctrl+= and Ctrl+- in source mode change this too (Ctrl+0 resets it)">
          Font size
          <select className="qw-input" value={fontSize} onChange={(e) => setSourcePrefs({ fontSize: Number(e.target.value) })}>
            {SOURCE_FONT_SIZES.map((n) => (
              <option key={n} value={n}>
                {n} px
              </option>
            ))}
          </select>
        </label>
        <label className="qw-check">
          <input type="checkbox" checked={numbers} onChange={(e) => setSourcePrefs({ lineNumbers: e.target.checked })} />
          <span>Line numbers</span>
        </label>
        <label className="qw-check">
          <input type="checkbox" checked={wrap} onChange={(e) => setSourcePrefs({ wrap: e.target.checked })} />
          <span>Soft wrap</span>
        </label>
        <label className="qw-check">
          <input type="checkbox" checked={vim} onChange={(e) => setSourcePrefs({ vim: e.target.checked })} />
          <span>Vim keybindings</span>
        </label>
      </div>
      <div className="qw-settings-section">
        <h4>Page view{!hasDoc && <span className="qw-muted qw-small"> (open a document to change these; they are kept per document)</span>}</h4>
        <label className="qw-block">
          Zoom
          <select className="qw-input" disabled={!hasDoc} value={String(page.zoom)} onChange={(e) => setPage({ zoom: (e.target.value === 'fit' ? 'fit' : Number(e.target.value)) as Zoom })}>
            {ZOOMS.map((z) => (
              <option key={String(z)} value={String(z)}>
                {z === 'fit' ? 'Fit width' : `${Math.round(z * 100)}%`}
              </option>
            ))}
          </select>
        </label>
        <label className="qw-check">
          <input type="checkbox" disabled={!hasDoc} checked={page.pageBreaks} onChange={(e) => setPage({ pageBreaks: e.target.checked })} />
          <span>Show page breaks</span>
        </label>
        <label className="qw-check">
          <input type="checkbox" disabled={!hasDoc} checked={page.titleBlock} onChange={(e) => setPage({ titleBlock: e.target.checked })} />
          <span>Show authors and date (as printed)</span>
        </label>
        <label className="qw-check" title="Split long words across lines with a hyphen">
          <input type="checkbox" disabled={!hasDoc} checked={page.hyphenate} onChange={(e) => setPage({ hyphenate: e.target.checked })} />
          <span>Hyphenate words</span>
        </label>
        <label className="qw-check">
          <input type="checkbox" disabled={!hasDoc} checked={page.htmlComments} onChange={(e) => setPage({ htmlComments: e.target.checked })} />
          <span>Show HTML comments</span>
        </label>
      </div>
    </>
  );
}

export function SettingsDialog() {
  const tab = useSettingsUi((s) => s.open);
  const hasDoc = useAppState((s) => !!s.payload);
  if (!tab) return null;
  return (
    <Modal title="Settings" onClose={closeSettings} wide>
      <nav className="qw-tabs qw-settings-tabs" role="tablist">
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'is-active' : ''} onClick={() => openSettings(id)}>
            {label}
          </button>
        ))}
      </nav>
      {tab === 'editor' && <EditorSettings />}
      {tab === 'repository' && (hasDoc ? <RepoSettingsForm /> : <p className="qw-muted">Open a document to see its repository settings.</p>)}
      {tab === 'code' && (hasDoc ? <CodeSettingsForm /> : <p className="qw-muted">Open a document to see its code settings.</p>)}
      {tab === 'zotero' && <ZoteroSettings />}
      {tab === 'memory' && <MemorySettings />}
    </Modal>
  );
}
