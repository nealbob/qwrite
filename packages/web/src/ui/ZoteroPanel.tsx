/**
 * Zotero: the compact status in the left pane (ZoteroPanel) and the full connection / options UI (ZoteroSettings, in Settings > Zotero). Connect a Zotero library to find references in. The document keeps citing
 * from its .bib file; items picked from Zotero are copied into it. Optionally, references added
 * from Crossref / a DOI are saved to Zotero as well.
 */
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAppState, useController } from './context';
import { openSettings } from './settingsUi';
import { Settings } from 'lucide-react';

const KEYS_URL = 'https://www.zotero.org/settings/keys/new';

function ago(iso?: string): string {
  if (!iso) return 'not yet';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(iso).toLocaleString();
}

export function ZoteroSettings() {
  const c = useController();
  const z = useAppState((s) => s.zotero);
  const bibFiles = useAppState((s) => s.bibFiles);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [collections, setCollections] = useState<Array<{ key: string; name: string }> | null>(null);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setErr('');
    setMsg('');
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  };

  // Load Zotero status if opened from StartScreen (before any document loads it).
  useEffect(() => {
    if (z) return;
    let live = true;
    void api.zotero().then(
      (s) => {
        if (live) c.setZotero(s);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [c, z]);

  // Collections for "save new references into", once saving is possible.
  useEffect(() => {
    if (!z?.connected || !z.canWrite || collections) return;
    api
      .zoteroCollections()
      .then((r) => setCollections(r.collections))
      .catch(() => setCollections([]));
  }, [z?.connected, z?.canWrite, collections]);

  if (!z) return <p className="qw-muted qw-small">Checking Zotero…</p>;
  const target = bibFiles.find((f) => /\.(bib|bibtex|biblatex)$/i.test(f));
  const targetName = target ? target.split(/[\\/]/).pop() : 'refs.bib (created when needed)';

  return (
    <section className="qw-zotero qw-zotero-settings">
      {!z.connected ? (
        <>
          <p className="qw-small qw-muted">
            Search your Zotero library when citing. A reference you pick is copied into this document's bibliography ({targetName}), so the document still renders anywhere.
          </p>
          <label className="qw-small">
            Zotero API key{' '}
            <a href={KEYS_URL} target="_blank" rel="noopener noreferrer">
              create one
            </a>
            <input
              className="qw-input qw-mono"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="paste the key here"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && key.trim()) void run('connect', async () => c.setZotero(await api.zoteroConnect({ apiKey: key.trim() })));
              }}
            />
          </label>
          <p className="qw-small qw-muted">
            On zotero.org tick <em>Allow library access</em> (and <em>Allow write access</em> if QWrite may save new references to Zotero); for groups, <em>Read Only</em> is enough. The key is kept on this computer only, never in the document or its repository.
          </p>
          <div className="qw-row">
            <button className="qw-btn qw-btn-primary" disabled={!key.trim() || !!busy} onClick={() => void run('connect', async () => c.setZotero(await api.zoteroConnect({ apiKey: key.trim() })))}>
              {busy === 'connect' ? 'Connecting…' : 'Connect'}
            </button>
            <button
              className="qw-btn"
              disabled={!!busy}
              title="Zotero 7 on this computer, with Settings > Advanced > 'Allow other applications on this computer to communicate with Zotero' ticked"
              onClick={() => void run('local', async () => c.setZotero(await api.zoteroConnect({ local: true })))}
            >
              {busy === 'local' ? 'Connecting…' : 'Use the Zotero app instead'}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="qw-small">
            {z.source === 'local' ? 'Connected to the Zotero app on this computer.' : `Connected to zotero.org${z.account ? ` as ${z.account}` : ''}.`}{' '}
            <span className="qw-muted">New references are copied into {targetName}.</span>
          </p>
          <ul className="qw-zotero-libs qw-small">
            {z.libraries.map((l) => (
              <li key={l.id}>
                {l.name} <span className="qw-muted">· {l.items} item{l.items === 1 ? '' : 's'}</span>
              </li>
            ))}
          </ul>
          <p className="qw-small qw-muted">
            {z.syncing ? 'Syncing…' : `Synced ${ago(z.lastSync)}.`}
            {z.error && <span className="qw-error-text"> Last sync failed: {z.error}</span>}
          </p>
          <div className="qw-row">
            <button className="qw-btn qw-btn-sm" disabled={!!busy} onClick={() => void run('sync', async () => c.setZotero(await api.zoteroSync()))}>
              {busy === 'sync' ? 'Syncing…' : 'Sync now'}
            </button>
            <button
              className="qw-btn qw-btn-sm"
              disabled={!!busy}
              title="Replace the entries this document imported from Zotero with Zotero's current details (keys stay)"
              onClick={() =>
                void run('refresh', async () => {
                  const r = await api.zoteroRefresh();
                  await c.loadBib();
                  c.refreshCitations(true);
                  setMsg(
                    (r.updated.length ? `Updated ${r.updated.length} entr${r.updated.length === 1 ? 'y' : 'ies'}: ${r.updated.map((k) => '@' + k).join(', ')}.` : 'All imported entries are up to date.') +
                      (r.failed.length ? ` ${r.failed.length} could not be updated (${r.failed[0].error}).` : ''),
                  );
                })
              }
            >
              {busy === 'refresh' ? 'Updating…' : 'Update entries from Zotero'}
            </button>
          </div>

          <label className="qw-check qw-small" title={z.canWrite ? undefined : 'Needs a zotero.org API key with "Allow write access"'}>
            <input
              type="checkbox"
              checked={!!z.saveNew}
              disabled={!z.canWrite || !!busy}
              onChange={(e) => void run('options', async () => c.setZotero(await api.zoteroOptions({ saveNew: e.target.checked })))}
            />
            <span>
              Also save references added from Crossref or a DOI to Zotero
              {!z.canWrite && <span className="qw-muted"> (needs a key with write access)</span>}
            </span>
          </label>
          {z.saveNew && (
            <label className="qw-small qw-zotero-collection">
              Into collection
              <select
                className="qw-input"
                value={z.saveCollection?.key ?? ''}
                disabled={!!busy}
                onChange={(e) => {
                  const col = collections?.find((x) => x.key === e.target.value) ?? null;
                  void run('options', async () => c.setZotero(await api.zoteroOptions({ saveCollection: col })));
                }}
              >
                <option value="">(library root)</option>
                {z.saveCollection && !collections?.some((x) => x.key === z.saveCollection!.key) && <option value={z.saveCollection.key}>{z.saveCollection.name}</option>}
                {(collections ?? []).map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.name}
                  </option>
                ))}
              </select>
              <span className="qw-muted">They are tagged “added-by-qwrite”, so you can find and check them.</span>
            </label>
          )}

          <div className="qw-row">
            <button className="qw-btn qw-btn-sm" disabled={!!busy} onClick={() => void run('disconnect', async () => c.setZotero(await api.zoteroDisconnect()))}>
              Disconnect
            </button>
          </div>
        </>
      )}
      {msg && <p className="qw-small">{msg}</p>}
      {err && <p className="qw-error-text">{err}</p>}
    </section>
  );
}

/** The day-to-day part, at the bottom of the left pane: connection status, sync, and a link to the settings. */
export function ZoteroPanel() {
  const c = useController();
  const z = useAppState((s) => s.zotero);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!z) return null;
  const sync = async () => {
    setBusy(true);
    setErr('');
    try {
      c.setZotero(await api.zoteroSync());
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="qw-zotero">
      <div className="qw-zotero-head">
        <h4>Zotero</h4>
        <button className="qw-icon-btn qw-icon-sm" title="Zotero settings…" aria-label="Zotero settings" onClick={() => openSettings('zotero')}>
          <Settings size={14} strokeWidth={1.9} aria-hidden />
        </button>
      </div>
      <p className="qw-small qw-zotero-status">
        {z.connected ? (
          <>
            {z.source === 'local' ? 'Connected to the Zotero app.' : `Connected to zotero.org${z.account ? ` as ${z.account}` : ''}.`}{' '}
            <span className="qw-muted">{z.syncing || busy ? 'Syncing…' : `Synced ${ago(z.lastSync)}.`}</span>
            {z.error && <span className="qw-error-text"> Last sync failed: {z.error}</span>}
          </>
        ) : (
          <span className="qw-muted">Not connected.</span>
        )}
      </p>
      {z.connected && (
        <div className="qw-row">
          <button className="qw-btn qw-btn-sm" disabled={busy || z.syncing} onClick={() => void sync()}>
            {busy ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      )}
      {err && <p className="qw-error-text">{err}</p>}
    </section>
  );
}
