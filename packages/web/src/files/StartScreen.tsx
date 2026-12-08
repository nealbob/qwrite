import { useEffect, useMemo, useState } from 'react';
import type { RecentCard } from '@qwrite/core/types';
import { api } from '../api';
import { useController } from '../ui/context';
import { openFileDialog, openPath } from './store';
import { KindToggle, matchesKind, TemplateCards, useKindFilter, whilePending } from './TemplateGallery';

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

/** A recent document: its first page (or its template's, or a plain page), title, authors, and where it is. */
function DocRow({ d, onOpen }: { d: RecentCard; onOpen: () => void }) {
  const title = d.title ?? d.name.replace(/\.(qmd|md)$/i, '');
  const facts = [d.author, d.templateTitle, d.words ? `${d.words.toLocaleString()} words` : null, ago(d.openedAt || d.modified)];
  return (
    <li>
      <button className="qw-dl-row" title={d.path} onClick={onOpen}>
        <div className={`qw-tg-page${d.thumb ? ' is-thumb' : ''}${d.kind === 'slides' ? ' is-slide' : ''}`}>
          {d.thumb ? (
            <img src={`/api/fs/recent-thumb?path=${encodeURIComponent(d.path)}&template=${encodeURIComponent(d.template ?? '')}&v=${encodeURIComponent(d.thumb)}`} alt="" draggable={false} />
          ) : (
            [60, 96, 84, 92, 70, 88, 94, 60].map((x, i) => <div key={i} className="qw-tg-line" style={{ width: `${x}%` }} />)
          )}
        </div>
        <span className="qw-dl-text">
          <span className="qw-dl-title">{title}</span>
          {d.subtitle && <span className="qw-dl-sub">{d.subtitle}</span>}
          <span className="qw-dl-facts">{facts.filter(Boolean).join(' · ')}</span>
          <span className="qw-dl-facts qw-dl-place">
            <bdi>{d.place}</bdi>
          </span>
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
  const [kind, setKind] = useKindFilter();
  const [error, setError] = useState<string | null>(null);
  useEffect(
    () =>
      whilePending(
        async () => {
          const r = await api.fsRecentCards();
          return { pending: r.cards.some((d) => d.thumbPending), show: () => setCards(r.cards) };
        },
        () => setCards((c) => c ?? []),
      ),
    [],
  );
  // Recent documents first when there are any; otherwise the templates.
  const shown = tab ?? (cards === null ? null : cards.length ? 'recent' : 'new');
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    const ofKind = (cards ?? []).filter((d) => matchesKind(kind, d.kind));
    if (!t) return ofKind;
    return ofKind.filter((d) => [d.title, d.subtitle, d.author, d.templateTitle, d.name, d.path].some((x) => x?.toLowerCase().includes(t)));
  }, [cards, q, kind]);
  const open = (p: string) => openPath(c, p).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  return (
    <div className="qw-start">
      <h1 className="qw-start-brand">QWrite</h1>
      <p className="qw-muted qw-start-tagline">
        Fully-featured document and presentation editor built on{' '}
        <a href="https://quarto.org" target="_blank" rel="noopener noreferrer">
          Quarto
        </a>{' '}
        markdown
      </p>
      <div className="qw-start-tiles">
        <button className="qw-start-tile" onClick={() => openFileDialog('new')}>
          <svg viewBox="0 0 70 99" width="70" height="99" aria-hidden="true">
            <rect x="0.5" y="0.5" width="69" height="98" rx="2" fill="#fff" stroke="#c9ced6" />
            <rect x="9" y="12" width="30" height="5" rx="1" fill="#132f63" />
            {[27, 35, 43, 51, 59, 67].map((y) => (
              <rect key={y} x="9" y={y} width="52" height="3" rx="1.5" fill="#224c95" />
            ))}
            <rect x="9" y="75" width="52" height="3" rx="1.5" fill="#224c95" />
            <rect x="9" y="83" width="32" height="3" rx="1.5" fill="#224c95" />
          </svg>
          <span>New document</span>
        </button>
        <button
          className="qw-start-tile"
          onClick={() => {
            setKind('slides');
            setTab('new');
          }}
        >
          <svg viewBox="0 0 176 99" width="123" height="69" aria-hidden="true">
            <rect x="0.5" y="0.5" width="175" height="98" rx="2" fill="#fff" stroke="#c9ced6" />
            <rect x="14" y="14" width="68" height="40" rx="2" fill="#ee7a4a" />
            <rect x="94" y="14" width="68" height="18" rx="2" fill="#d35230" />
            <rect x="94" y="36" width="68" height="18" rx="2" fill="#ee7a4a" />
            <rect x="14" y="62" width="40" height="22" rx="2" fill="#d35230" />
            <rect x="62" y="62" width="40" height="22" rx="2" fill="#ee7a4a" />
            <rect x="110" y="62" width="52" height="22" rx="2" fill="#d35230" />
          </svg>
          <span>New presentation</span>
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
          <KindToggle />
          {shown === 'recent' ? (
            cards && cards.length ? (
              <>
                {cards.length > 8 && <input className="qw-input qw-start-search" placeholder="Search by title, author, template or file name" value={q} onChange={(e) => setQ(e.target.value)} />}
                <ul className="qw-dl" aria-label="Recent documents">
                  {filtered.map((d) => (
                    <DocRow key={d.path} d={d} onOpen={() => void open(d.path)} />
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
