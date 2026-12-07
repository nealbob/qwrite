/**
 * File > Document statistics…: the report (stats/report.ts) in a sandboxed frame, and "Save as HTML…":
 * the same self-contained page, saved next to the document under a dated name (changeable in the dialog).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { StatsResponse } from '@qwrite/core/types';
import { api } from '../api';
import { useAppState, useController } from '../ui/context';
import { Modal } from '../ui/Dialogs';
import { pageLayout } from '../page/plugin';
import { getPagePrefs } from '../page/prefs';
import { deckSlideLevel, isDeck, pageTarget } from '../page/style';
import { deckSlides } from '../page/deck';
import { closeStats, useStatsOpen } from './store';
import { AuthorPicker } from '../review/ui';
import { renderReport, type ReportExtras } from './report';
import { fileUi, openFileDialog } from '../files/store';

const TARGET_LABEL = { pdf: 'PDF', docx: 'Word' } as const;

export function StatsDialog() {
  const open = useStatsOpen();
  return open ? <StatsReport /> : null;
}

/** `paper-statistics-2026-11-26.html` (local date). */
function fileName(s: StatsResponse): string {
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${s.name.replace(/\.(qmd|md)$/i, '')}-statistics-${day}.html`;
}

function StatsReport() {
  const c = useController();
  const path = useAppState((s) => s.payload?.path ?? '');
  const meta = useAppState((s) => s.payload?.meta);
  const mode = useAppState((s) => s.mode);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      await c.flush().catch(() => {});
      setStats(await api.stats());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [c]);
  useEffect(() => void load(), [load]);

  const extras = useMemo<ReportExtras>(() => {
    const m = meta as Record<string, unknown> | undefined;
    const target = pageTarget(m);
    if (isDeck(m) && c.editor && mode === 'visual') {
      // A deck: per-slide words and notes from the editor (the title slide is slide 1 when there is a title).
      const level = deckSlideLevel(m);
      const first = m?.title ? 2 : 1;
      const over = pageLayout.get().over ?? [];
      const slides = deckSlides(c.editor.state.doc, level).map((sl, i) => ({
        num: i + first,
        title: sl.title,
        words: sl.words,
        notesWords: sl.notesWords,
        hasNotes: sl.hasNotes,
        over: over.includes(i + first),
        section: sl.heading !== null && sl.level < level,
      }));
      return { slides };
    }
    // Pages come from the page view's layout: only while it is laid out in pages (visual mode, page breaks on).
    if (!getPagePrefs(path).pageBreaks || mode !== 'visual') return {};
    return { pages: pageLayout.get().pages, pagesOf: TARGET_LABEL[target] };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, meta, mode, stats]);
  const html = useMemo(() => (stats ? renderReport(stats, extras) : ''), [stats, extras]);

  const save = () => {
    if (!stats) return;
    const dir = path.replace(/[\\/][^\\/]*$/, '');
    openFileDialog('save', {
      title: 'Save statistics report',
      startDir: dir || undefined,
      defaultName: fileName(stats),
      filter: 'html',
      onSave: async (target, overwrite) => {
        const r = await api.saveStats(target, html, overwrite);
        c.toast(`Saved ${r.path}`);
      },
    });
  };

  return (
    <Modal title="Document statistics" onClose={() => !fileUi.get().dialog && closeStats()} className="qw-stats-modal">
      <div className="qw-stats-bar">
        <button className="qw-btn qw-btn-primary" disabled={!stats} onClick={save}>
          Save as HTML…
        </button>
        <span className="qw-stats-spacer" />
        <button className="qw-btn" onClick={() => void load()} disabled={!stats && !error} title="Compute again from the current text and history">
          Refresh
        </button>
      </div>
      {stats?.origin.sha && !stats.origin.author && stats.authors.some((a) => a.unknown && a.finalWords) && (
        <div className="qw-stats-origin">
          <span>
            <strong>{stats.origin.words.toLocaleString()} words</strong> were already in the file when QWrite started tracking it, so their author is not recorded. Who wrote them?
          </span>
          <AuthorPicker
            onPick={(name, human) =>
              void c.review.answerOrigin(name, human ? 'human' : 'ai', stats.origin).then(() => load())
            }
          />
        </div>
      )}
      {error && <div className="qw-banner qw-banner-error">Could not compute the statistics: {error}</div>}
      {!stats && !error && <div className="qw-stats-loading">Reading the history…</div>}
      {stats && <iframe className="qw-stats-frame" title="Document statistics report" sandbox="allow-same-origin" srcDoc={html} />}
    </Modal>
  );
}
