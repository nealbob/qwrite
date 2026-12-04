import { useEffect, useMemo, useState } from 'react';
import type { RecentCard } from '@qwrite/core/types';
import { api } from '../api';
import { useController } from '../ui/context';
import { openFileDialog, openPath } from './store';
import { TemplateCards } from './TemplateGallery';

/** "3 days ago", "today", or a date. */
function ago(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const days = Math.floor((Date.now() - t) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

const folderOf = (p: string) => p.replace(/[\\/][^\\/]*$/, '');

/** A recent document's card: its template's picture (or a plain page), title, authors, template, folder. */
function DocCard({ d, onOpen }: { d: RecentCard; onOpen: () => void }) {
  const title = d.title ?? d.name.replace(/\.(qmd|md)$/i, '');
  return (
    <li>
      <button className="qw-tg-card qw-dg-card" title={d.path} onClick={onOpen}>
        {d.thumb && d.template ? (
          <div className="qw-tg-page is-thumb" style={{ aspectRatio: '210 / 297' }}>
            <img src={`/api/fs/recent-thumb?path=${encodeURIComponent(d.path)}&template=${encodeURIComponent(d.template)}`} alt="" draggable={false} />
          </div>
        ) : (
          <div className="qw-tg-page" style={{ aspectRatio: '210 / 297' }}>
            <div className="qw-tg-title">{title}</div>
            {[90, 96, 84, 92, 70, 88, 94, 60].map((x, i) => (
              <div key={i} className="qw-tg-line" style={{ width: `${x}%` }} />
            ))}
          </div>
        )}
        <span className="qw-tg-name">{title}</span>
        {d.author && <span className="qw-tg-src">{d.author}</span>}
        <span className="qw-tg-src">
          {[d.templateTitle, d.words ? `${d.words.toLocaleString()} words` : null, ago(d.openedAt || d.modified)].filter(Boolean).join(' · ')}
        </span>
        <span className="qw-tg-path">
          {d.name} · {folderOf(d.path)}
        </span>
      </button>
    </li>
  );
}

/** Shown when the server was started without a file (or the document was closed): a gallery of recent documents and templates. */
export function StartScreen() {
  const c = useController();
  const [cards, setCards] = useState<RecentCard[] | null>(null);
  const [tab, setTab] = useState<'recent' | 'new' | null>(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .fsRecentCards()
      .then((r) => setCards(r.cards))
      .catch(() => setCards([]));
  }, []);
  // Recent documents first when there are any; otherwise the templates.
  const shown = tab ?? (cards === null ? null : cards.length ? 'recent' : 'new');
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!cards || !t) return cards ?? [];
    return cards.filter((d) => [d.title, d.subtitle, d.author, d.templateTitle, d.name, d.path].some((x) => x?.toLowerCase().includes(t)));
  }, [cards, q]);
  const open = (p: string) => openPath(c, p).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  return (
    <div className="qw-start">
      <h1 className="qw-start-brand">QWrite</h1>
      <p className="qw-muted qw-start-tagline">
        Full-featured AI-ready document editor built on{' '}
        <a href="https://quarto.org" target="_blank" rel="noopener noreferrer">
          Quarto
        </a>{' '}
        markdown
      </p>
      <div className="qw-row" style={{ justifyContent: 'center' }}>
        <button className="qw-btn qw-btn-primary" onClick={() => openFileDialog('new')}>
          New document…
        </button>
        <button className="qw-btn" onClick={() => openFileDialog('open')}>
          Open…
        </button>
      </div>
      {error && <p className="qw-missing-note">{error}</p>}
      {shown && (
        <>
          <div className="qw-start-tabs" role="tablist">
            <button role="tab" aria-selected={shown === 'recent'} className={shown === 'recent' ? 'is-active' : ''} onClick={() => setTab('recent')}>
              Recent documents
            </button>
            <button role="tab" aria-selected={shown === 'new'} className={shown === 'new' ? 'is-active' : ''} onClick={() => setTab('new')}>
              New from a template
            </button>
          </div>
          {shown === 'recent' ? (
            cards && cards.length ? (
              <>
                {cards.length > 8 && <input className="qw-input qw-start-search" placeholder="Search by title, author, template or file name" value={q} onChange={(e) => setQ(e.target.value)} />}
                <ul className="qw-tg-grid" aria-label="Recent documents">
                  {filtered.map((d) => (
                    <DocCard key={d.path} d={d} onOpen={() => void open(d.path)} />
                  ))}
                </ul>
                {!filtered.length && <p className="qw-muted qw-small">No recent document matches.</p>}
              </>
            ) : (
              <p className="qw-muted qw-small">No recent documents yet.</p>
            )
          ) : (
            <TemplateCards />
          )}
        </>
      )}
    </div>
  );
}
