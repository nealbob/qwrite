/**
 * Table UI: the caption node view ("Table N: …" with the label chip), the
 * Table menu (top bar) and right-click menu, and the Insert → Table dialog.
 */
import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { NodeViewContent, NodeViewWrapper, useEditorState, type NodeViewProps } from '@tiptap/react';
import { CellSelection } from '@tiptap/pm/tables';
import { useAppState, useController } from '../ui/context';
import { useStore } from '../state/store';
import { inserts } from '../source/commands';
import { tableStore } from './store';
import './table.css';
import { qwTableLabel, setTailId } from './pandoc';
import {
  addNote,
  autoWidths,
  cmds,
  currentColumnAlign,
  deleteTable,
  editCaption,
  equalWidths,
  findQwTable,
  inTable,
  insertTable,
  moveColumn,
  moveRow,
  normalizeLabel,
  setColumnAlign,
  toggleHeaderColumn,
  toggleHeaderRow,
  type Cmd,
} from './commands';

// ---------------------------------------------------------------------------
// Caption

export function TableCaptionView(props: NodeViewProps) {
  useAppState((s) => s.derived); // re-render when numbering changes
  const pos = typeof props.getPos === 'function' ? props.getPos() : undefined;
  let tablePos = -1;
  let label: string | null = null;
  if (pos !== undefined) {
    try {
      const $p = props.editor.state.doc.resolve(pos);
      if ($p.parent.type.name === 'qwTable') {
        tablePos = $p.before();
        label = qwTableLabel($p.parent);
      }
    } catch {
      /* stale */
    }
  }
  const num = useAppState((s) => (label ? s.derived.xrefs[label]?.number : undefined));
  const popFor = useStore(tableStore, (s) => s.labelPop);
  const open = popFor !== null && popFor === tablePos;
  const empty = props.node.childCount === 0;
  return (
    <NodeViewWrapper className={`qw-tcap${empty ? ' is-empty' : ''}`}>
      {label && (
        <span className="qw-table-num" contentEditable={false}>
          Table {num ?? '?'}:
        </span>
      )}
      <NodeViewContent<"span"> as="span" className="qw-tcap-text" />
      <span className="qw-tcap-tools" contentEditable={false}>
        <button
          className="qw-tcap-label"
          title="Cross-reference label"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => tableStore.set({ labelPop: open ? null : tablePos })}
        >
          {label ? `#${label}` : '+ label'}
        </button>
        {open && <LabelPopover editor={props.editor} tablePos={tablePos} label={label ?? ''} />}
      </span>
    </NodeViewWrapper>
  );
}

function LabelPopover({ editor, tablePos, label }: { editor: Editor; tablePos: number; label: string }) {
  const [v, setV] = useState(label);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const apply = () => {
    const node = editor.state.doc.nodeAt(tablePos);
    if (node?.type.name === 'qwTable') {
      const l = normalizeLabel(v);
      const tr = editor.state.tr;
      const pattr = node.attrs.pattr;
      if (pattr?.[0]) tr.setNodeAttribute(tablePos, 'pattr', [l, pattr[1], pattr[2]]);
      else tr.setNodeAttribute(tablePos, 'capTail', setTailId(node.attrs.capTail ?? [], l));
      editor.view.dispatch(tr);
    }
    tableStore.set({ labelPop: null });
    editor.view.focus();
  };
  return (
    <span className="qw-tcap-pop" onMouseDown={(e) => e.stopPropagation()}>
      <span className="qw-muted">#</span>
      <input
        ref={ref}
        className="qw-input"
        aria-label="Table label"
        placeholder="tbl-label"
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            apply();
          } else if (e.key === 'Escape') tableStore.set({ labelPop: null });
        }}
      />
      <button className="qw-btn qw-btn-primary" onClick={apply}>
        Set
      </button>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Menus

interface Item {
  label: string;
  run: Cmd;
  active?: boolean;
}
type Entry = Item | 'sep';

function items(editor: Editor): Entry[] {
  const align = currentColumnAlign(editor.state);
  const sel = editor.state.selection;
  const openLabel: Cmd = (state, dispatch) => {
    const t = findQwTable(state);
    if (!t) return false;
    if (dispatch) {
      editCaption(state, dispatch);
      const t2 = findQwTable(editor.state);
      setTimeout(() => tableStore.set({ labelPop: t2?.pos ?? t.pos }), 0);
    }
    return true;
  };
  return [
    { label: 'Insert row above', run: cmds.addRowBefore },
    { label: 'Insert row below', run: cmds.addRowAfter },
    { label: 'Insert column left', run: cmds.addColumnBefore },
    { label: 'Insert column right', run: cmds.addColumnAfter },
    'sep',
    { label: 'Delete row', run: cmds.deleteRow },
    { label: 'Delete column', run: cmds.deleteColumn },
    { label: 'Delete table', run: deleteTable },
    'sep',
    { label: sel instanceof CellSelection ? 'Merge cells' : 'Merge cells (select cells first)', run: cmds.mergeCells },
    { label: 'Split cell', run: cmds.splitCell },
    'sep',
    { label: 'Header row', run: toggleHeaderRow },
    { label: 'Header column (bold first column)', run: toggleHeaderColumn },
    'sep',
    { label: 'Align column left', run: setColumnAlign('AlignLeft'), active: align === 'AlignLeft' },
    { label: 'Align column centre', run: setColumnAlign('AlignCenter'), active: align === 'AlignCenter' },
    { label: 'Align column right', run: setColumnAlign('AlignRight'), active: align === 'AlignRight' },
    { label: 'Default alignment', run: setColumnAlign('AlignDefault'), active: align === 'AlignDefault' },
    'sep',
    { label: 'Move row up', run: moveRow(-1) },
    { label: 'Move row down', run: moveRow(1) },
    { label: 'Move column left', run: moveColumn(-1) },
    { label: 'Move column right', run: moveColumn(1) },
    'sep',
    { label: 'Equal column widths', run: equalWidths },
    { label: 'Auto widths', run: autoWidths },
    'sep',
    { label: 'Edit caption', run: editCaption },
    { label: 'Label…', run: openLabel },
    { label: 'Add note below', run: addNote('Note: ') },
    { label: 'Add source below', run: addNote('Source: ') },
  ];
}

function MenuItems({ editor, close }: { editor: Editor; close: () => void }) {
  const list = items(editor);
  return (
    <>
      {list.map((it, i) =>
        it === 'sep' ? (
          <div key={i} className="qw-menu-sep" />
        ) : (
          <button
            key={it.label}
            role="menuitem"
            disabled={!it.run(editor.state)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              close();
              it.run(editor.state, editor.view.dispatch);
              editor.view.focus();
            }}
          >
            <span className="qw-menu-check">{it.active ? '●' : ''}</span>
            {it.label}
          </button>
        ),
      )}
    </>
  );
}

/** "Table ▾" in the top bar: enabled while the cursor is in a table. */
export function TableMenu({ editor }: { editor: Editor | null }) {
  const enabled = useEditorState({ editor, selector: ({ editor: e }) => !!e && inTable(e.state) });
  const mode = useAppState((s) => s.mode);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', h);
    return () => window.removeEventListener('mousedown', h);
  }, [open]);
  const on = !!editor && enabled && mode === 'visual';
  return (
    <div className="qw-menu" ref={ref}>
      <button className="qw-tb-btn" title="Table (cursor in a table)" disabled={!on} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}>
        Table <span className="qw-caret">▾</span>
      </button>
      {open && on && editor && (
        <div className="qw-menu-list qw-table-menu">
          <MenuItems editor={editor} close={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

function ContextMenu({ editor }: { editor: Editor }) {
  const menu = useStore(tableStore, (s) => s.menu);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) tableStore.set({ menu: null });
    };
    const k = (e: KeyboardEvent) => e.key === 'Escape' && tableStore.set({ menu: null });
    window.addEventListener('mousedown', h);
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('mousedown', h);
      window.removeEventListener('keydown', k);
    };
  }, [menu]);
  useEffect(() => {
    if (!menu) return setPos(null);
    const el = ref.current;
    const h = el?.offsetHeight ?? 400;
    const w = el?.offsetWidth ?? 240;
    setPos({ left: Math.min(menu.x, window.innerWidth - w - 8), top: Math.max(8, Math.min(menu.y, window.innerHeight - h - 8)) });
  }, [menu]);
  if (!menu) return null;
  return (
    <div ref={ref} className="qw-menu-list qw-table-menu qw-context-menu" role="menu" style={{ position: 'fixed', left: pos?.left ?? menu.x, top: pos?.top ?? menu.y }}>
      <MenuItems editor={editor} close={() => tableStore.set({ menu: null })} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Insert dialog

const GRID_R = 10;
const GRID_C = 10;

function InsertDialog({ editor }: { editor: Editor | null }) {
  const c = useController();
  const [hover, setHover] = useState<[number, number]>([3, 3]);
  const [rows, setRows] = useState(4);
  const [cols, setCols] = useState(3);
  const [header, setHeader] = useState(true);
  const [caption, setCaption] = useState('');
  const [label, setLabel] = useState('');
  const close = () => tableStore.set({ dialog: false });
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const insert = (r = rows, cc = cols) => {
    close();
    if (c.store.get().mode === 'source') {
      c.sourceView?.run(inserts.table({ rows: r, cols: cc, caption, label }));
      return;
    }
    if (editor) insertTable(editor, { rows: r, cols: cc, header, caption, label });
  };
  return (
    <div className="qw-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="qw-modal" role="dialog" aria-label="Insert table">
        <div className="qw-modal-head">
          <h3>Insert table</h3>
          <button className="qw-icon-btn" onClick={close} aria-label="Close">
            ×
          </button>
        </div>
        <div className="qw-modal-body">
          <div className="qw-tgrid" onMouseLeave={() => setHover([rows - 1, cols - 1])}>
            {Array.from({ length: GRID_R }, (_r, r) => (
              <div key={r} className="qw-tgrid-row">
                {Array.from({ length: GRID_C }, (_c, cc) => (
                  <button
                    key={cc}
                    className={`qw-tgrid-cell${r <= hover[0] && cc <= hover[1] ? ' is-on' : ''}`}
                    aria-label={`${r + 1} by ${cc + 1}`}
                    onMouseEnter={() => setHover([r, cc])}
                    onClick={() => {
                      setRows(r + 1);
                      setCols(cc + 1);
                      insert(r + 1, cc + 1);
                    }}
                  />
                ))}
              </div>
            ))}
          </div>
          <div className="qw-small qw-muted">
            {hover[0] + 1} × {hover[1] + 1} (rows × columns, including the header row)
          </div>
          <div className="qw-row">
            <label>
              Rows <input className="qw-input qw-input-num" type="number" min={1} max={200} value={rows} onChange={(e) => setRows(Math.max(1, Number(e.target.value) || 1))} />
            </label>
            <label>
              Columns <input className="qw-input qw-input-num" type="number" min={1} max={40} value={cols} onChange={(e) => setCols(Math.max(1, Number(e.target.value) || 1))} />
            </label>
            <label>
              <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> Header row
            </label>
          </div>
          <div className="qw-row">
            <input className="qw-input" placeholder="Caption (optional)" value={caption} onChange={(e) => setCaption(e.target.value)} />
          </div>
          <div className="qw-row">
            <input className="qw-input" placeholder="Label, e.g. tbl-prices (optional)" value={label} onChange={(e) => setLabel(e.target.value)} />
            <button className="qw-btn qw-btn-primary" onClick={() => insert()}>
              Insert
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Overlays mounted once in the app: context menu and insert dialog. */
export function TableOverlays({ editor }: { editor: Editor | null }) {
  const dialog = useStore(tableStore, (s) => s.dialog);
  return (
    <>
      {editor && <ContextMenu editor={editor} />}
      {dialog && <InsertDialog editor={editor} />}
    </>
  );
}

export const openInsertTable = () => tableStore.set({ dialog: true });
