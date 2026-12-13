/**
 * Settings (the gear, or File > Settings…): two-column sidebar dialog with Editor preferences,
 * AI & tool Connections, Repository settings, Code execution, and Writing memory.
 */
import { BookOpen, Bot, Code2, FileText, GitBranch, Plug, X } from 'lucide-react';
import { useEffect, useState, type ComponentType } from 'react';
import { api, type ProfileInfo } from '../api';
import { COPY } from '../copy';
import { useAppState, useController } from './context';
import { Modal } from './Dialogs';
import { closeSettings, openSettings, useSettingsUi, type SettingsTab } from './settingsUi';
import { CodeSettingsForm } from './CodeSettings';
import { RepoSettingsForm } from '../git/GitUI';
import { MemorySettings } from '../memory/MemoryUI';
import { AiToolsSettings } from './AiToolsSettings';
import { AiAgentsSettings } from './AiAgentsSettings';
import { SOURCE_FONT_SIZES, setSourcePrefs, useSourcePrefs } from '../source/prefs';
import { SCHEMES } from '../source/themes';
import { ZOOMS, setPagePrefs, usePagePrefs, type Zoom } from '../page/prefs';

const TABS: Array<{ id: SettingsTab; label: string; Icon: ComponentType<{ 'aria-hidden'?: boolean }> }> = [
  { id: 'editor', label: COPY.settings.tabs.editor, Icon: FileText },
  { id: 'agents', label: 'AI Agents', Icon: Bot },
  { id: 'ai', label: COPY.settings.tabs.ai, Icon: Plug },
  { id: 'repository', label: COPY.settings.tabs.repository, Icon: GitBranch },
  { id: 'code', label: COPY.settings.tabs.code, Icon: Code2 },
  { id: 'memory', label: COPY.settings.tabs.memory, Icon: BookOpen },
];

/** Borderless modern toggle switch used for boolean settings rows. */
function SettingSwitch({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`qw-switch-track${checked ? ' is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="qw-switch-knob" aria-hidden />
    </button>
  );
}

/** A single label + description + right-aligned control row inside a settings card. */
function SettingRow({ label, description, children }: { label: string; description?: string; children: React.ReactNode }) {
  return (
    <div className="qw-settings-row">
      <div className="qw-settings-row-info">
        <span className="qw-settings-row-label">{label}</span>
        {description && <span className="qw-settings-row-desc">{description}</span>}
      </div>
      <div className="qw-settings-row-control">{children}</div>
    </div>
  );
}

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
      setMsg(COPY.settings.profile.saved);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const fallback = info?.defaultName || COPY.settings.profile.fallbackName;
  const changed = (draft.trim() || null) !== (info?.displayName ?? null);
  return (
    <div className="qw-settings-section">
      <h4>{COPY.settings.profile.heading}</h4>
      <p className="qw-muted qw-small" style={{ margin: '0 0 10px' }}>
        {COPY.settings.profile.descriptionPrefix}
        {fallback}
        {COPY.settings.profile.descriptionSuffix}
      </p>
      <form
        className="qw-row"
        onSubmit={(e) => {
          e.preventDefault();
          void save(draft.trim() || null);
        }}
      >
        <input
          className="qw-input"
          value={draft}
          placeholder={info?.defaultName ?? ''}
          maxLength={60}
          onChange={(e) => setDraft(e.target.value)}
          aria-label={COPY.settings.profile.heading}
        />
        <button type="submit" className={`qw-btn${changed ? ' qw-btn-primary' : ' qw-btn-subtle'}`} disabled={busy || !info || !changed}>
          {COPY.settings.profile.save}
        </button>
        {info?.displayName && (
          <button type="button" className="qw-btn qw-btn-subtle" disabled={busy} onClick={() => void save(null)}>
            {COPY.settings.profile.useComputerName}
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
  const spell = useSourcePrefs((p) => p.spellcheck);
  const hideComments = useSourcePrefs((p) => p.hideComments);
  const fontSize = useSourcePrefs((p) => p.fontSize);
  const path = useAppState((s) => s.payload?.path ?? '');
  const page = usePagePrefs(path);
  const hasDoc = !!path;
  const setPage = (p: Parameters<typeof setPagePrefs>[1]) => setPagePrefs(path, p);
  return (
    <>
      <NameSettings />
      <div className="qw-settings-section">
        <h4>{COPY.settings.source.heading}</h4>
        <div className="qw-settings-card">
          <SettingRow label={COPY.settings.source.colourScheme} description={COPY.settings.source.colourSchemeDesc}>
            <select className="qw-input" aria-label={COPY.settings.source.colourScheme} value={scheme} onChange={(e) => setSourcePrefs({ scheme: e.target.value })}>
              {SCHEMES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </SettingRow>
          <SettingRow label={COPY.settings.source.fontSize} description={COPY.settings.source.fontSizeDesc}>
            <select className="qw-input" aria-label={COPY.settings.source.fontSize} value={fontSize} onChange={(e) => setSourcePrefs({ fontSize: Number(e.target.value) })}>
              {SOURCE_FONT_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n} px
                </option>
              ))}
            </select>
          </SettingRow>
          <SettingRow label={COPY.settings.source.lineNumbers} description={COPY.settings.source.lineNumbersDesc}>
            <SettingSwitch label={COPY.settings.source.lineNumbers} checked={numbers} onChange={(lineNumbers) => setSourcePrefs({ lineNumbers })} />
          </SettingRow>
          <SettingRow label={COPY.settings.source.softWrap} description={COPY.settings.source.softWrapDesc}>
            <SettingSwitch label={COPY.settings.source.softWrap} checked={wrap} onChange={(w) => setSourcePrefs({ wrap: w })} />
          </SettingRow>
          <SettingRow label={COPY.settings.source.vim} description={COPY.settings.source.vimDesc}>
            <SettingSwitch label={COPY.settings.source.vim} checked={vim} onChange={(v) => setSourcePrefs({ vim: v })} />
          </SettingRow>
          <SettingRow label={COPY.settings.source.spellcheck} description={COPY.settings.source.spellcheckDesc}>
            <SettingSwitch label={COPY.settings.source.spellcheck} checked={spell} onChange={(v) => setSourcePrefs({ spellcheck: v })} />
          </SettingRow>
          <SettingRow label={COPY.settings.source.hideComments} description={COPY.settings.source.hideCommentsDesc}>
            <SettingSwitch label={COPY.settings.source.hideComments} checked={hideComments} onChange={(v) => setSourcePrefs({ hideComments: v })} />
          </SettingRow>
        </div>
      </div>
      <div className="qw-settings-section">
        <h4>
          {COPY.settings.pageView.heading}
          {!hasDoc && <span className="qw-muted qw-small" style={{ fontWeight: 400 }}> — {COPY.settings.pageView.noDocNote}</span>}
        </h4>
        <div className="qw-settings-card">
          <SettingRow label={COPY.settings.pageView.zoom} description={COPY.settings.pageView.zoomDesc}>
            <select
              className="qw-input"
              aria-label={COPY.settings.pageView.zoom}
              disabled={!hasDoc}
              value={String(page.zoom)}
              onChange={(e) => setPage({ zoom: (e.target.value === 'fit' ? 'fit' : Number(e.target.value)) as Zoom })}
            >
              {ZOOMS.map((z) => (
                <option key={String(z)} value={String(z)}>
                  {z === 'fit' ? COPY.settings.pageView.fitWidth : `${Math.round(z * 100)}%`}
                </option>
              ))}
            </select>
          </SettingRow>
          <SettingRow label={COPY.settings.pageView.pageBreaks} description={COPY.settings.pageView.pageBreaksDesc}>
            <SettingSwitch label={COPY.settings.pageView.pageBreaks} disabled={!hasDoc} checked={page.pageBreaks} onChange={(pageBreaks) => setPage({ pageBreaks })} />
          </SettingRow>
          <SettingRow label={COPY.settings.pageView.titleBlock} description={COPY.settings.pageView.titleBlockDesc}>
            <SettingSwitch label={COPY.settings.pageView.titleBlock} disabled={!hasDoc} checked={page.titleBlock} onChange={(titleBlock) => setPage({ titleBlock })} />
          </SettingRow>
          <SettingRow label={COPY.settings.pageView.hyphenate} description={COPY.settings.pageView.hyphenateDesc}>
            <SettingSwitch label={COPY.settings.pageView.hyphenate} disabled={!hasDoc} checked={page.hyphenate} onChange={(hyphenate) => setPage({ hyphenate })} />
          </SettingRow>
          <SettingRow label={COPY.settings.pageView.htmlComments} description={COPY.settings.pageView.htmlCommentsDesc}>
            <SettingSwitch label={COPY.settings.pageView.htmlComments} disabled={!hasDoc} checked={page.htmlComments} onChange={(htmlComments) => setPage({ htmlComments })} />
          </SettingRow>
        </div>
      </div>
    </>
  );
}

export function SettingsDialog() {
  const tab = useSettingsUi((s) => s.open);
  const hasDoc = useAppState((s) => !!s.payload);
  if (!tab) return null;
  const activeTab = TABS.find((t) => t.id === tab) ?? TABS[0];
  return (
    <Modal title={COPY.settings.title} onClose={closeSettings} className="qw-settings-modal">
      <div className="qw-settings-shell">
        <aside className="qw-settings-sidebar">
          <div className="qw-settings-sidebar-title">{COPY.settings.title}</div>
          <nav className="qw-settings-nav" role="tablist" aria-orientation="vertical">
            {TABS.map(({ id, label, Icon }) => (
              <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'is-active' : ''} onClick={() => openSettings(id)}>
                <Icon aria-hidden />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        </aside>
        <div className="qw-settings-main">
          <div className="qw-settings-main-head">
            <h3>{activeTab.label}</h3>
            <button className="qw-icon-btn" onClick={closeSettings} aria-label={COPY.settings.closeLabel}>
              <X size={18} aria-hidden />
            </button>
          </div>
          <div className="qw-settings-content">
            {tab === 'editor' && <EditorSettings />}
            {tab === 'agents' && <AiAgentsSettings />}
            {tab === 'ai' && <AiToolsSettings />}
            {tab === 'repository' && (hasDoc ? <RepoSettingsForm /> : <p className="qw-muted">{COPY.settings.noDocRepository}</p>)}
            {tab === 'code' && (hasDoc ? <CodeSettingsForm /> : <p className="qw-muted">{COPY.settings.noDocCode}</p>)}
            {tab === 'memory' && <MemorySettings />}
          </div>
        </div>
      </div>
    </Modal>
  );
}
