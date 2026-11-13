/**
 * Source-mode language support: Markdown (GFM + Pandoc sub/superscript) with
 * YAML front matter and fenced code highlighted by the matching language.
 */
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { yamlFrontmatter } from '@codemirror/lang-yaml';
import { LanguageDescription, type LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { Subscript, Superscript } from '@lezer/markdown';

/** Quarto-ish names that @codemirror/language-data does not know. */
const ALIASES: Record<string, string> = {
  ojs: 'javascript',
  observable: 'javascript',
  jl: 'julia',
  py: 'python',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  rscript: 'r',
  rmd: 'markdown',
  qmd: 'markdown',
  yml: 'yaml',
  tex: 'latex',
};

/**
 * The language name in a fence's info string. Handles plain info strings
 * (`python`), Pandoc attributes (`{.python .numberLines}`) and Quarto
 * executable chunks (`{r}`, `{python}`, `{r, echo=FALSE}`, `{r my-label}`).
 */
export function infoLanguage(info: string): string | null {
  const m = /^\s*\{?\s*[.=]?([A-Za-z][\w+#-]*)/.exec(info);
  if (!m) return null;
  const name = m[1].toLowerCase();
  return ALIASES[name] ?? name;
}

export function codeLanguages(info: string): LanguageDescription | null {
  const name = infoLanguage(info);
  if (!name) return null;
  return LanguageDescription.matchLanguageName(languages, name, true);
}

export function sourceLanguage(): LanguageSupport {
  return yamlFrontmatter({
    content: markdown({
      base: markdownLanguage,
      codeLanguages,
      extensions: [Subscript, Superscript],
    }),
  });
}
