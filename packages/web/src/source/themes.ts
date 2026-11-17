/** Colour schemes for source mode. All packages are MIT licensed. */
import type { Extension } from '@codemirror/state';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { oneDark } from '@codemirror/theme-one-dark';
import { githubLight } from '@uiw/codemirror-theme-github';
import { solarizedLight, solarizedDark } from '@uiw/codemirror-theme-solarized';
import { dracula } from '@uiw/codemirror-theme-dracula';

export interface Scheme {
  id: string;
  label: string;
  dark: boolean;
  extension: Extension;
}

export const SCHEMES: Scheme[] = [
  { id: 'qwrite', label: 'qwrite light', dark: false, extension: syntaxHighlighting(defaultHighlightStyle, { fallback: true }) },
  { id: 'github', label: 'GitHub light', dark: false, extension: githubLight },
  { id: 'solarized', label: 'Solarized light', dark: false, extension: solarizedLight },
  { id: 'solarized-dark', label: 'Solarized dark', dark: true, extension: solarizedDark },
  { id: 'one-dark', label: 'One Dark', dark: true, extension: oneDark },
  { id: 'dracula', label: 'Dracula', dark: true, extension: dracula },
];

export const DEFAULT_SCHEME = 'qwrite';

export function schemeById(id: string): Scheme {
  return SCHEMES.find((s) => s.id === id) ?? SCHEMES[0];
}
