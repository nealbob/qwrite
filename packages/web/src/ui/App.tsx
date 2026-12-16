import { useEffect, useMemo, useRef } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import type { DocController } from '../editor/controller';
import { editorExtensions } from '../editor/extensions';
import { ControllerContext, useAppState, useController } from './context';
import { Toolbar } from './Toolbar';
import { PageSheet } from './Page';
import { LeftPanel, RightPanel, type SidePanelTab } from './SidePanel';
import { Popovers } from './Popovers';
import { Dialogs } from './Dialogs';
import { SuggestMenu, Toast } from './Overlays';
import { SourceEditor } from './SourceEditor';
import { NotesPane } from './NotesPane';
import { isDeck } from '../page/style';
import { isModeSwitchKey } from './modeKey';
import { installZoom } from './zoom';
import { FindBar } from '../find/FindBar';
import { installFindKeys } from '../find/keys';
import { FileDialog } from '../files/FileDialog';
import { StartScreen } from '../files/StartScreen';
import { TemplateGalleryDialog } from '../files/TemplateGallery';
import { ApplyTemplateDialog } from '../files/ApplyTemplate';
import { PictureConflicts } from '../files/PictureConflicts';
import { SaveAsTemplateDialog } from '../files/SaveAsTemplate';
import { ProofPane } from '../proof/ProofPane';
import { ReviewOverlays, StatusBar, reviewTabs } from '../review/ui';
import { TableOverlays } from '../table/TableUI';
import { GitDialogs } from '../git/GitUI';
import { SettingsDialog } from './SettingsDialog';
import { ThemeTweaker } from './ThemeTweaker';
import { CodeTrustBanner } from './CodeSettings';
import { StatsDialog } from '../stats/StatsDialog';
import { initGit } from '../git/store';
import { initMemory } from '../memory/store';
import { initAi } from '../ai/store';
import { aiTab } from '../ai/AiTab';
import { desktop } from '../desktop';
import { useStore } from '../state/store';

/**
 * Shown in Visual mode when one or more non-code blocks could not be isolated by Pandoc
 * (e.g. an unclosed `:::` fence or unsupported Markdown), giving the user a clear explanation
 * and a one-click jump to that location in Source mode.
 */
function ParseFallbackBanner() {
  const c = useController();
  const mode = useAppState((s) => s.mode);
  const blocks = useAppState((s) => s.payload?.blocks);
  if (mode !== 'visual' || !blocks?.length) return null;
  const locked = blocks.filter((b) => b.ast === null && b.kind !== 'code');
  if (!locked.length) return null;
  const first = locked[0];
  const n = locked.length;
  return (
    <div className="qw-banner qw-banner-warn" role="status">
      <span>
        {n === 1 ? 'A section of this document' : `${n} sections of this document`} couldn't be rendered in Visual mode
        (often due to an unclosed <code>:::</code> fence or complex Markdown) and {n === 1 ? 'is' : 'are'} shown as
        read-only source below.
      </span>
      <button type="button" className="qw-banner-btn" onClick={() => void c.setMode('source', first.start)}>
        Fix in Source mode
      </button>
    </div>
  );
}

function Desk({ editor }: { editor: ReturnType<typeof useEditor> }) {
  const mode = useAppState((s) => s.mode);
  const loadError = useAppState((s) => s.loadError);
  const loaded = useAppState((s) => !!s.payload);
  const noDocument = useAppState((s) => s.noDocument);
  // Once opened, the source editor stays mounted (hidden) so switching back is quick.
  const sourceOpened = useRef(false);
  if (mode === 'source') sourceOpened.current = true;
  const deck = useAppState((s) => isDeck(s.payload?.meta as Record<string, unknown> | undefined));
  return (
    <div className="qw-desk-col">
    <main className="qw-desk">
      {loadError && (
        <div className="qw-banner qw-banner-error">
          Could not load the document: {loadError}. Is the QWrite server running?
        </div>
      )}
      {!loaded && !loadError && !noDocument && <div className="qw-banner">Loading…</div>}
      {loaded && <CodeTrustBanner />}
      {loaded && <ParseFallbackBanner />}
      {noDocument && <StartScreen />}
      <PageSheet editor={editor} visible={mode === 'visual' && loaded} />
      {sourceOpened.current && (
        <div className="qw-page qw-page-source" style={mode === 'source' ? undefined : { display: 'none' }}>
          <SourceEditor active={mode === 'source'} />
        </div>
      )}
    </main>
    {/* After the editors, so their find targets are registered before the bar's effect runs. */}
    <FindBar />
    {deck && loaded && mode === 'visual' && <NotesPane />}
    </div>
  );
}

export function App({ controller, extraTabs }: { controller: DocController; extraTabs?: SidePanelTab[] }) {
  const extensions = useMemo(() => editorExtensions(controller), [controller]);
  const editor = useEditor({
    extensions,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    // Spelling: QWrite's own checker (spell/pm.ts), not Chromium's.
    editorProps: { attributes: { class: 'qw-doc', spellcheck: 'false' } },
  });

  useEffect(() => {
    if (editor) controller.attachEditor(editor);
  }, [editor, controller]);

  // Window / tab title: the document's file name.
  const docName = useStore(controller.store, (s) => s.payload?.name);
  useEffect(() => {
    document.title = docName ? `${docName} — QWrite` : 'QWrite';
  }, [docName]);

  useEffect(() => initGit(controller), [controller]);
  useEffect(() => initMemory(controller), [controller]);
  useEffect(() => initAi(controller), [controller]);
  useEffect(() => installZoom(controller), [controller]);
  useEffect(() => installFindKeys(controller), [controller]);

  useEffect(() => {
    // Visual <-> Source from anywhere (capture phase, so ProseMirror, CodeMirror and Vim never see the key).
    const onModeKey = (e: KeyboardEvent) => {
      if (!isModeSwitchKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat || !controller.store.get().payload) return;
      void controller.setMode(controller.store.get().mode === 'visual' ? 'source' : 'visual');
    };
    window.addEventListener('keydown', onModeKey, true);
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void controller.flush().catch(() => {});
      }
    };
    // Desktop app: it asks for a save before hiding the window or quitting, and waits for it; a
    // prevented unload there would only block quitting (Electron shows no prompt).
    desktop?.onFlushRequest(() => controller.flush().catch(() => {}));
    const onUnload = (e: BeforeUnloadEvent) => {
      if (desktop) return;
      const s = controller.store.get().saveState;
      if (s === 'unsaved' || s === 'saving' || s === 'error') {
        void controller.flush().catch(() => {});
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('keydown', onModeKey, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [controller]);

  return (
    <ControllerContext.Provider value={controller}>
      <div className="qw-app">
        <Toolbar editor={editor} />
        <div className="qw-main">
          <LeftPanel />
          <Desk editor={editor} />
          <ProofPane />
          <RightPanel tabs={[...reviewTabs, aiTab, ...(extraTabs ?? [])]} />
        </div>
        <StatusBar editor={editor} />
        <Popovers />
        <SuggestMenu />
        <Dialogs />
        <GitDialogs />
        <SettingsDialog />
        <StatsDialog />
        <FileDialog />
        <TemplateGalleryDialog />
        <SaveAsTemplateDialog />
        <ApplyTemplateDialog />
        <PictureConflicts />
        <Toast />
        <ReviewOverlays editor={editor} />
        <TableOverlays editor={editor} />
        {import.meta.env.DEV && <ThemeTweaker />}
      </div>
    </ControllerContext.Provider>
  );
}
