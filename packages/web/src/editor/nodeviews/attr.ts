import type { PandocAttr } from '@qwrite/core/types';

/** Set (or with null remove) a key of a Pandoc attribute, keeping its place. */
export function setKv(attr: PandocAttr, key: string, value: string | null): PandocAttr {
  const kv = attr[2].filter(([k]) => k !== key);
  const idx = attr[2].findIndex(([k]) => k === key);
  if (value !== null) {
    if (idx >= 0) kv.splice(idx, 0, [key, value]);
    else kv.push([key, value]);
  }
  return [attr[0], attr[1], kv];
}
