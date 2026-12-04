/** Pictures pasted or dropped on the page: saved in the document's folder (server/src/pictures.ts) and inserted. */
import { Plugin } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { api } from '../api';
import type { DocController } from './controller';

/** The picture files being pasted or dropped. Text with a picture of itself beside it (Word, Excel) is text. */
export function pictureFiles(d: DataTransfer | null): File[] {
  if (!d || d.getData('text/plain').trim()) return [];
  return [...d.files].filter((f) => /^image\/(png|jpeg|gif|svg\+xml|webp)$/.test(f.type));
}

/** Is this a file on this computer (not a URL)? */
export const isLocalPicture = (src: string) => /^[a-z]:[\\/]/i.test(src) || !/^([a-z][a-z0-9+.-]+:|\/\/|#|data:)/i.test(src);

const base64 = (f: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error ?? new Error('The picture could not be read'));
    r.readAsDataURL(f);
  });

async function insert(c: DocController, view: EditorView, files: File[], at: number | null) {
  try {
    const srcs: string[] = [];
    for (const f of files) {
      const name = f.name || `image.${f.type.split('/')[1].replace('svg+xml', 'svg')}`;
      srcs.push((await api.pictureAdd({ name, data: await base64(f) })).src);
    }
    if (view.isDestroyed) return;
    const tr = view.state.tr;
    const { image } = view.state.schema.nodes;
    const nodes = srcs.map((src) => image.create({ src, title: '', alt: [], pattr: ['', [], []] }));
    if (at === null) for (const n of nodes) tr.replaceSelectionWith(n, false);
    else tr.insert(Math.min(at, tr.doc.content.size), nodes);
    view.dispatch(tr.scrollIntoView());
  } catch (e) {
    c.toast(e instanceof Error ? e.message : String(e));
  }
}

export function picturePlugin(c: DocController): Plugin {
  return new Plugin({
    props: {
      handlePaste(view, e) {
        const files = pictureFiles(e.clipboardData);
        if (!files.length) return false;
        void insert(c, view, files, null);
        return true;
      },
      handleDrop(view, e, _slice, moved) {
        const files = moved ? [] : pictureFiles(e.dataTransfer);
        if (!files.length) return false;
        e.preventDefault();
        void insert(c, view, files, view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos ?? null);
        return true;
      },
    },
  });
}
