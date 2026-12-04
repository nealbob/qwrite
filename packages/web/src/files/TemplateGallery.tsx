/**
 * File > New from template: the templates that have a starter document (`template.qmd`), as cards. A card
 * is a small page drawn from the template's spec (paper shape, cover background and title colour, heading
 * colour and fonts), so it is always current and nothing is stored. Choosing one asks for a file name
 * (the file dialog in 'new' mode with `template`), then the server writes the starter, copies its assets
 * and installs the template. See docs/TEMPLATES_PLAN.md, phases 1 and 1b.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { X } from 'lucide-react';
import type { TemplateInfo } from '@qwrite/core/types';
import { api } from '../api';
import { Store, useStore } from '../state/store';
import { openFileDialog } from './store';

const gallery = new Store<{ open: boolean }>({ open: false });
export const openTemplateGallery = () => gallery.set({ open: true });
const closeTemplateGallery = () => gallery.set({ open: false });

/** The templates, bundled ones after the project's (as the server lists them). */
export function useTemplates(): { templates: TemplateInfo[] | null; error: string | null } {
  const [templates, setTemplates] = useState<TemplateInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api
      .templateList()
      .then((r) => live && setTemplates(r.templates))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, []);
  return { templates, error };
}

/**
 * The small page on a card: the template's first page as rendered (thumbnail.png) when it has one, else a
 * page drawn from the spec.
 */
export function CardPage({ t }: { t: TemplateInfo }) {
  const card = t.card;
  const w = card?.widthMm ?? 210;
  const h = card?.heightMm ?? 297;
  const cover = card?.cover ?? null;
  const style: CSSProperties = { aspectRatio: `${w} / ${h}` };
  if (t.thumb)
    return (
      <div className="qw-tg-page is-thumb" style={style}>
        <img src={`/api/template/thumbnail?name=${encodeURIComponent(t.name)}`} alt="" draggable={false} />
      </div>
    );
  const head = card?.headingColor ?? '#222';
  if (cover) {
    const bg = cover.background ?? (cover.image === 'full-bleed' ? '#5b6b7a' : '#fff');
    const fg = cover.color ?? head;
    const topPct = Math.min(70, (cover.topPt / ((h / 25.4) * 72)) * 100);
    return (
      <div className="qw-tg-page is-cover" style={{ ...style, background: bg, color: fg, textAlign: cover.align }}>
        {cover.image === 'full-bleed' && <div className="qw-tg-bleed" />}
        <div className="qw-tg-cover-text" style={{ top: `${topPct}%`, fontFamily: card?.headingFont }}>
          {cover.image === 'full-width' && <div className="qw-tg-picture" />}
          <div className="qw-tg-cover-title">{t.title}</div>
          <div className="qw-tg-line" style={{ width: '45%', background: 'currentColor', opacity: 0.6 }} />
        </div>
      </div>
    );
  }
  return (
    <div className="qw-tg-page" style={style}>
      <div className="qw-tg-title" style={{ color: head, fontFamily: card?.headingFont }}>
        {t.title}
      </div>
      {[90, 96, 84, 92, 70].map((x, i) => (
        <div key={i} className="qw-tg-line" style={{ width: `${x}%` }} />
      ))}
      <div className="qw-tg-heading" style={{ background: head }} />
      {[94, 88, 96, 60].map((x, i) => (
        <div key={`b${i}`} className="qw-tg-line" style={{ width: `${x}%` }} />
      ))}
    </div>
  );
}

/** The template cards; choosing one asks where to save the new document. */
export function TemplateCards({ onChosen }: { onChosen?: () => void }) {
  const { templates: all, error } = useTemplates();
  const templates = all?.filter((t) => t.starter);
  if (error) return <p className="qw-missing-note">{error}</p>;
  if (!templates) return <p className="qw-muted qw-small">Loading templates…</p>;
  if (!templates.length) return <p className="qw-muted qw-small">No templates with a starter document.</p>;
  return (
    <ul className="qw-tg-grid" aria-label="Templates">
      {templates.map((t) => (
        <li key={`${t.source}:${t.name}`}>
          <button
            className="qw-tg-card"
            title={t.description}
            onClick={() => {
              onChosen?.();
              openFileDialog('new', { template: t.name, templateTitle: t.title, defaultName: `${t.name}.qmd` });
            }}
          >
            <CardPage t={t} />
            <span className="qw-tg-name">{t.title}</span>
            {t.source === 'project' && <span className="qw-tg-src">this folder</span>}
            {t.source === 'library' && <span className="qw-tg-src">My templates</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The gallery as a dialog (File > New from template…). */
export function TemplateGalleryDialog() {
  const open = useStore(gallery, (s) => s.open);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && closeTemplateGallery();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);
  if (!open) return null;
  return (
    <div className="qw-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && closeTemplateGallery()}>
      <div className="qw-modal is-wide qw-tg-dialog" role="dialog" aria-label="New from template">
        <div className="qw-modal-head">
          <h3>New from template</h3>
          <button className="qw-icon-btn" onClick={closeTemplateGallery} aria-label="Close">
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="qw-modal-body">
          <TemplateCards onChosen={closeTemplateGallery} />
        </div>
      </div>
    </div>
  );
}
