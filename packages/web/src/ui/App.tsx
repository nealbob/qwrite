import { useEffect, useMemo, useRef } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import type { DocController } from '../editor/controller';
import { editorExtensions } from '../editor/extensions';
import { ControllerContext, useAppState } from './context';
import { Toolbar } from './Toolbar';
import { PageSheet } from './Page';
import { LeftPanel, RightPanel, type SidePanelTab } from './SidePanel';
import { Popovers } from './Popovers';
import { Dialogs } from './Dialogs';
import { SuggestMenu, Toast } from './Overlays';
import { SourceEditor } from './SourceEditor';
import { isModeSwitchKey } from './modeKey';
import { FileDialog } from '../files/FileDialog';
import { StartScreen } from '../files/StartScreen';
import { ReviewOverlays, StatusBar, reviewTabs } from '../review/ui';
import { TableOverlays } from '../table/TableUI';
import { GitDialogs } from '../git/GitUI';
import { SettingsDialog } from './SettingsDialog';
import { StatsDialog } from '../stats/StatsDialog';
import { initGit } from '../git/store';
import { initMemory } from '../memory/store';

function Desk({ editor }: { editor: ReturnType<typeof useEditor> }) {
  const mode = useAppState((s) => s.mode);
  const loadError = useAppState((s) => s.loadError);
  const loaded = useAppState((s) => !!s.payload);
  const noDocument = useAppState((s) => s.noDocument);
  // Once opened, the source editor stays mounted (hidden) so switching back is quick.
  const sourceOpened = useRef(false);
  if (mode === 'source') sourceOpened.current = true;
  return (
    <main className="qw-desk">
      {loadError && (
        <div className="qw-banner qw-banner-error">
          Could not load the document: {loadError}. Is the QWrite server running?
        </div>
      )}
      {!loaded && !loadError && !noDocument && <div className="qw-banner">Loading…</div>}
      {noDocument && <StartScreen />}
      <PageSheet editor={editor} visible={mode === 'visual' && loaded} />
      {sourceOpened.current && (
        <div className="qw-page qw-page-source" style={mode === 'source' ? undefined : { display: 'none' }}>
          <SourceEditor active={mode === 'source'} />
        </div>
      )}
    </main>
  );
}

export function App({ controller, extraTabs }: { controller: DocController; extraTabs?: SidePanelTab[] }) {
  const extensions = useMemo(() => editorExtensions(controller), [controller]);
  const editor = useEditor({
    extensions,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: { attributes: { class: 'qw-doc', spellcheck: 'true' } },
  });

  useEffect(() => {
    if (editor) controller.attachEditor(editor);
  }, [editor, controller]);

  useEffect(() => initGit(controller), [controller]);
  useEffect(() => initMemory(controller), [controller]);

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
    const onUnload = (e: BeforeUnloadEvent) => {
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
          <RightPanel tabs={[...reviewTabs, ...(extraTabs ?? [])]} />
        </div>
        <StatusBar editor={editor} />
        <Popovers />
        <SuggestMenu />
        <Dialogs />
        <GitDialogs />
        <SettingsDialog />
        <StatsDialog />
        <FileDialog />
        <Toast />
        <ReviewOverlays editor={editor} />
        <TableOverlays editor={editor} />
      </div>
    </ControllerContext.Provider>
  );
}
