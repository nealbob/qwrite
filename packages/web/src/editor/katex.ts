import katex from 'katex';

const cache = new Map<string, string>();

/** KaTeX HTML for a TeX string (errors rendered inline, never thrown). */
export function renderTex(tex: string, display: boolean): string {
  const key = (display ? 'D' : 'I') + tex;
  let html = cache.get(key);
  if (html === undefined) {
    html = tex.trim()
      ? katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: 'ignore', trust: false })
      : `<span class="qw-math-empty">${display ? 'display math' : 'math'}</span>`;
    if (cache.size > 2000) cache.clear();
    cache.set(key, html);
  }
  return html;
}
