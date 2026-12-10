/**
 * Dev-only live theme tweaker (Ctrl+Shift+T).
 * Only rendered in Vite dev mode (import.meta.env.DEV); tree-shaken out of production builds.
 * Lets you adjust CSS tokens in theme.css interactively and copy the resulting CSS back.
 */
import { Copy, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { syncTitleBarOverlay } from '../themeSync';

const COLOR_TOKENS: Array<{ name: string; label: string }> = [
  { name: '--qw-desk', label: 'Canvas (--qw-desk)' },
  { name: '--qw-pane', label: 'Top bar & sidebar (--qw-pane)' },
  { name: '--qw-tool-bg', label: 'Toolbar strip (--qw-tool-bg)' },
  { name: '--qw-chrome', label: 'Cards & modals (--qw-chrome)' },
  { name: '--qw-subtle', label: 'Subtle fill (--qw-subtle)' },
  { name: '--qw-hover', label: 'Hover fill (--qw-hover)' },
  { name: '--qw-line', label: 'Border (--qw-line)' },
  { name: '--qw-ink', label: 'Primary text (--qw-ink)' },
  { name: '--qw-muted', label: 'Muted text (--qw-muted)' },
  { name: '--qw-accent', label: 'Accent (--qw-accent)' },
];

const FONT_PRESETS: Array<{ label: string; value: string }> = [
  { label: 'Segoe UI Variable (default)', value: "'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif" },
  { label: 'Inter / System', value: "'Inter', 'Segoe UI Variable Text', system-ui, -apple-system, sans-serif" },
  { label: 'System UI', value: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" },
  { label: 'Helvetica / Arial', value: "'Helvetica Neue', Arial, sans-serif" },
];

function readToken(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function readNum(name: string, fallback: number): number {
  const n = parseFloat(readToken(name));
  return Number.isFinite(n) ? n : fallback;
}

export function ThemeTweaker() {
  const [open, setOpen] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const setToken = (name: string, value: string) => {
    document.documentElement.style.setProperty(name, value);
    setOverrides((prev) => ({ ...prev, [name]: value }));
    if (name === '--qw-pane' || name === '--qw-ink') syncTitleBarOverlay();
  };

  const resetAll = () => {
    for (const name of Object.keys(overrides)) {
      document.documentElement.style.removeProperty(name);
    }
    setOverrides({});
    syncTitleBarOverlay();
  };

  const copyCss = async () => {
    const entries = Object.entries(overrides);
    const body = entries.length
      ? `:root {\n${entries.map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}`
      : '/* No overrides yet — adjust any control above first. */';
    try {
      await navigator.clipboard.writeText(body);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore */
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Open dev theme tweaker (Ctrl+Shift+T)"
        style={{
          position: 'fixed',
          right: 12,
          bottom: 34,
          zIndex: 80,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          padding: '4px 10px',
          borderRadius: 9999,
          border: '1px solid var(--qw-line)',
          background: 'var(--qw-chrome)',
          color: 'var(--qw-ink-2)',
          fontSize: 11.5,
          fontWeight: 500,
          boxShadow: 'var(--qw-shadow-pop)',
          cursor: 'pointer',
          opacity: 0.85,
        }}
      >
        <SlidersHorizontal size={12} aria-hidden />
        Theme
      </button>
    );
  }

  const fsMd = readNum('--qw-fs-md', 13.5);
  const radius = readNum('--qw-r', 8);
  const controlH = readNum('--qw-control-h', 32);
  const iconStroke = readNum('--qw-icon-stroke', 1.7);
  const currentSans = overrides['--qw-sans'] ?? readToken('--qw-sans');

  return (
    <aside
      aria-label="Theme tweaker"
      style={{
        position: 'fixed',
        right: 14,
        bottom: 36,
        zIndex: 85,
        width: 310,
        maxHeight: '78vh',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--qw-chrome)',
        border: '1px solid var(--qw-line)',
        borderRadius: 'var(--qw-r-lg)',
        boxShadow: 'var(--qw-shadow-modal)',
        fontSize: 12,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 12px',
          borderBottom: '1px solid var(--qw-line-soft)',
          background: 'var(--qw-pane)',
        }}
      >
        <strong style={{ fontSize: 13 }}>Theme Tweaker (dev)</strong>
        <div style={{ display: 'flex', gap: 4 }}>
          <button type="button" className="qw-icon-btn" title="Reset overrides" onClick={resetAll}>
            <RotateCcw size={14} aria-hidden />
          </button>
          <button type="button" className="qw-icon-btn" title="Close (Ctrl+Shift+T)" onClick={() => setOpen(false)}>
            <X size={15} aria-hidden />
          </button>
        </div>
      </div>
      <div style={{ padding: 12, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="qw-muted">UI Font (--qw-sans)</span>
          <select
            className="qw-input"
            value={FONT_PRESETS.some((p) => p.value === currentSans) ? currentSans : FONT_PRESETS[0].value}
            onChange={(e) => setToken('--qw-sans', e.target.value)}
          >
            {FONT_PRESETS.map((p) => (
              <option key={p.label} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span className="qw-muted">Base font size</span>
            <span>{fsMd}px</span>
          </span>
          <input type="range" min={12} max={15} step={0.5} value={fsMd} onChange={(e) => setToken('--qw-fs-md', `${e.target.value}px`)} />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span className="qw-muted">Corner radius (--qw-r)</span>
            <span>{radius}px</span>
          </span>
          <input type="range" min={3} max={12} step={1} value={radius} onChange={(e) => setToken('--qw-r', `${e.target.value}px`)} />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span className="qw-muted">Control height</span>
            <span>{controlH}px</span>
          </span>
          <input type="range" min={26} max={38} step={1} value={controlH} onChange={(e) => setToken('--qw-control-h', `${e.target.value}px`)} />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span className="qw-muted">Icon stroke weight</span>
            <span>{iconStroke}</span>
          </span>
          <input type="range" min={1.2} max={2.3} step={0.1} value={iconStroke} onChange={(e) => setToken('--qw-icon-stroke', e.target.value)} />
        </label>

        <div style={{ borderTop: '1px solid var(--qw-line-soft)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {COLOR_TOKENS.map(({ name, label }) => {
            const val = overrides[name] ?? readToken(name);
            const hex = /^#[0-9a-f]{6}$/i.test(val) ? val : '#ffffff';
            return (
              <label key={name} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className="qw-muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {label}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                  <code style={{ fontSize: 11, color: 'var(--qw-muted)' }}>{hex}</code>
                  <input
                    type="color"
                    value={hex}
                    onChange={(e) => setToken(name, e.target.value)}
                    style={{ width: 24, height: 22, padding: 0, border: '1px solid var(--qw-line)', borderRadius: 4, background: 'none', cursor: 'pointer' }}
                  />
                </span>
              </label>
            );
          })}
        </div>
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '8px 12px',
          borderTop: '1px solid var(--qw-line-soft)',
          background: 'var(--qw-pane)',
        }}
      >
        <span className="qw-muted">{Object.keys(overrides).length} modified</span>
        <button type="button" className="qw-btn qw-btn-sm qw-btn-primary" onClick={() => void copyCss()}>
          <Copy size={12} aria-hidden />
          {copied ? 'Copied CSS' : 'Copy CSS'}
        </button>
      </div>
    </aside>
  );
}
