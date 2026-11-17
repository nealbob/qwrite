/** Links in the document never navigate the app's own tab: they open in a new one. */
import { fileUrl } from '../editor/schema';

/** The URL to open in a new tab for an href, or null for in-page anchors / empty links. */
export function externalUrl(href: string): string | null {
  const h = href.trim();
  if (!h || h.startsWith('#')) return null;
  return /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(h) ? h : fileUrl(h);
}

export function openLink(href: string): void {
  const url = externalUrl(href);
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * Document-wide click handler (capture phase). In the editor a plain click only places the
 * cursor; Ctrl/Cmd+click opens the link. Anywhere else (reference list, popovers, side panel)
 * a click opens it. Anchors that already have a target (our "Open" button) are left alone.
 */
export function installLinkClicks(): () => void {
  const onClick = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a) return;
    const href = a.getAttribute('href') ?? '';
    if (a.target === '_blank' || href.trim().startsWith('#')) return;
    e.preventDefault();
    const inEditor = !!a.closest('.ProseMirror');
    if (!inEditor || e.ctrlKey || e.metaKey) openLink(href);
  };
  document.addEventListener('click', onClick, true);
  return () => document.removeEventListener('click', onClick, true);
}
