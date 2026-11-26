/**
 * File > Document statistics…: the report (stats/report.ts) in a sandboxed frame, with ways to share
 * it: save as a self-contained HTML file, print (or save as PDF), and copy a short text summary or
 * the draft AI-use statement.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StatsResponse } from '@qwrite/core/types';
import { api } from '../api';
import { useAppState, useController } from '../ui/context';
import { Modal } from '../ui/Dialogs';
import { pageLayout } from '../page/plugin';
import { getPagePrefs } from '../page/prefs';
import { defaultTarget } from '../page/style';
import { closeStats, useStatsOpen } from './store';
import { AuthorPicker } from '../review/ui';
import { disclosureStatement, renderReport, textSummary, type ReportExtras } from './report';

const TARGET_LABEL = { pdf: 'PDF', docx: 'Word', html: 'HTML' } as const;

export function StatsDialog() {
  const open = useStatsOpen();
  return open ? <StatsReport /> : null;
}

function fileName(s: StatsResponse): string {
  return `${s.name.replace(/\.(qmd|md)$/i, '')}-statistics.html`;
}

function StatsReport() {
  const c = useController();
  const path = useAppState((s) => s.payload?.path ?? '');
  const meta = useAppState((s) => s.payload?.meta);
  const mode = useAppState((s) => s.mode);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);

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
    const prefs = getPagePrefs(path);
    const target = prefs.target === 'auto' ? defaultTarget(meta as Record<string, unknown> | undefined) : prefs.target;
    // Pages come from the page view's layout: only while it is laid out (visual mode), never for HTML.
    if (target === 'html' || mode !== 'visual') return {};
    return { pages: pageLayout.get().pages, pagesOf: TARGET_LABEL[target] };
  }, [path, meta, mode]);
  const html = useMemo(() => (stats ? renderReport(stats, extras) : ''), [stats, extras]);

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      c.toast(`${what} copied`);
    } catch {
      c.toast('Could not copy to the clipboard');
    }
  };
  const save = () => {
    if (!stats) return;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName(stats);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const print = () => frame.current?.contentWindow?.print();
  const statement = stats ? disclosureStatement(stats) : null;

  return (
    <Modal title="Document statistics" onClose={closeStats} className="qw-stats-modal">
      <div className="qw-stats-bar">
        <button className="qw-btn qw-btn-primary" disabled={!stats} onClick={save} title="A single HTML file with the charts inside: email it, attach it or put it next to the document">
          Save as HTML…
        </button>
        <button className="qw-btn" disabled={!stats} onClick={print} title="Print, or choose “Save as PDF” as the printer">
          Print / PDF
        </button>
        <button className="qw-btn" disabled={!stats} onClick={() => stats && void copy(textSummary(stats, extras), 'Summary')} title="A short plain-text summary for an email or chat">
          Copy summary
        </button>
        {statement && (
          <button className="qw-btn" onClick={() => void copy(statement, 'AI-use statement')} title="A draft statement of how AI was used, for journals that ask">
            Copy AI-use statement
          </button>
        )}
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
      {stats && <iframe ref={frame} className="qw-stats-frame" title="Document statistics report" sandbox="allow-modals allow-same-origin" srcDoc={html} />}
    </Modal>
  );
}
