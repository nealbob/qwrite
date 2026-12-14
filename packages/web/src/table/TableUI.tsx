/**
 * Table UI: the caption node view ("Table N: …" with the label chip), the
 * Table menu (top bar) and right-click menu, and the Insert → Table dialog.
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import type { Editor } from '@tiptap/core';
import { NodeViewContent, NodeViewWrapper, useEditorState, type NodeViewProps } from '@tiptap/react';
import { CellSelection } from '@tiptap/pm/tables';
import { useAppState, useController } from '../ui/context';
import { useStore } from '../state/store';
import { inserts } from '../source/commands';
import { tableStore } from './store';
import './table.css';
import { qwTableLabel } from './pandoc';
import { LabelChip } from '../ui/LabelChip';
import { MenuPanel } from '../ui/MenuPanel';
import type { DocController } from '../editor/controller';
import {
  addNote,
  autoWidths,
  cmds,
  currentColumnAlign,
  currentTableAlign,
  currentTableBorder,
  deleteTable,
  editCaption,
  equalWidths,
  findQwTable,
  inTable,
  insertTable,
  isTableStriped,
  moveColumn,
  moveRow,
  normalizeLabel,
  setColumnAlign,
  setTableAlign,
  setTableBorder,
  toggleHeaderColumn,
  toggleHeaderRow,
  toggleTableStriped,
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
  const empty = props.node.childCount === 0;
  return (
    <NodeViewWrapper className={`qw-tcap${empty ? ' is-empty' : ''}`}>
      {label && (
        <span className="qw-table-num" contentEditable={false}>
          Table {num ?? '?'}:
        </span>
      )}
      <NodeViewContent<"span"> as="span" className="qw-tcap-text" />
      {tablePos >= 0 && <LabelChip label={label ?? ''} props={props} tablePos={tablePos} />}
    </NodeViewWrapper>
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

function items(editor: Editor, c: DocController): Entry[] {
  const align = currentColumnAlign(editor.state);
  const border = currentTableBorder(editor.state);
  const striped = isTableStriped(editor.state);
  const tblAlign = currentTableAlign(editor.state);
  const sel = editor.state.selection;
  const openLabel: Cmd = (state, dispatch) => {
    const t = findQwTable(state);
    if (!t) return false;
    if (dispatch) {
      const dom = editor.view.nodeDOM(t.pos) as HTMLElement | null;
      const r = (dom?.querySelector('.qw-label-chip') ?? dom ?? editor.view.dom).getBoundingClientRect();
      setTimeout(() => c.openPopover({ kind: 'label', pos: t.pos, rect: { left: r.left, top: r.top, bottom: r.bottom, right: r.right } }), 0);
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
    { label: 'Align table left', run: setTableAlign('left'), active: tblAlign === 'left' },
    { label: 'Align table centre', run: setTableAlign('center'), active: tblAlign === 'center' },
    { label: 'Align table right', run: setTableAlign('right'), active: tblAlign === 'right' },
    'sep',
    { label: 'Borders: Default', run: setTableBorder('default'), active: border === 'default' },
    { label: 'Borders: Grid', run: setTableBorder('bordered'), active: border === 'bordered' },
    { label: 'Borders: Horizontal lines', run: setTableBorder('horizontal'), active: border === 'horizontal' },
    { label: 'Borders: None', run: setTableBorder('borderless'), active: border === 'borderless' },
    { label: 'Striped rows', run: toggleTableStriped, active: striped },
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
  const c = useController();
  const list = items(editor, c);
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
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', h);
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('mousedown', h);
      window.removeEventListener('keydown', k);
    };
  }, [open]);
  const on = !!editor && enabled && mode === 'visual';
  return (
    <div className="qw-menu" ref={ref}>
      <button ref={btn} className="qw-tb-btn" title="Table (cursor in a table)" disabled={!on} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}>
        Table
        <ChevronDown className="qw-caret" aria-hidden />
      </button>
      {open && on && editor && (
        <MenuPanel anchor={btn} className="qw-table-menu">
          <MenuItems editor={editor} close={() => setOpen(false)} />
        </MenuPanel>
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
  const [hover, setHover] = useState<[number, number] | null>(null);
  const [locked, setLocked] = useState(false);
  const [rows, setRows] = useState(4);
  const [cols, setCols] = useState(3);
  const [header, setHeader] = useState(true);
  const [caption, setCaption] = useState('');
  const [label, setLabel] = useState('');
  const shownR = !locked && hover ? hover[0] + 1 : rows;
  const shownC = !locked && hover ? hover[1] + 1 : cols;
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
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      insert();
    }
  };
  return (
    <div className="qw-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="qw-modal" role="dialog" aria-label="Insert table">
        <div className="qw-modal-head">
          <h3>Insert table</h3>
          <button className="qw-icon-btn" onClick={close} aria-label="Close">
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="qw-modal-body">
          <div className={`qw-tgrid${locked ? ' is-locked' : ''}`} onMouseLeave={() => setHover(null)}>
            {Array.from({ length: GRID_R }, (_r, r) => (
              <div key={r} className="qw-tgrid-row">
                {Array.from({ length: GRID_C }, (_c, cc) => {
                  const picked = r < rows && cc < cols;
                  const preview = !locked && hover !== null && r <= hover[0] && cc <= hover[1];
                  return (
                    <button
                      key={cc}
                      type="button"
                      className={`qw-tgrid-cell${picked ? ' is-picked' : ''}${preview ? ' is-hover' : ''}`}
                      aria-label={`${r + 1} by ${cc + 1}`}
                      title="Click to set size, double-click to insert"
                      onMouseEnter={() => {
                        if (!locked) setHover([r, cc]);
                      }}
                      onClick={() => {
                        setRows(r + 1);
                        setCols(cc + 1);
                        setLocked(true);
                        setHover(null);
                      }}
                      onDoubleClick={() => {
                        setRows(r + 1);
                        setCols(cc + 1);
                        insert(r + 1, cc + 1);
                      }}
                    />
                  );
                })}
              </div>
            ))}
          </div>
          <div className="qw-small qw-muted">
            {shownR} × {shownC} (rows × columns{header ? ', including the header row' : ''})
          </div>
          <div className="qw-row">
            <label>
              Rows <input className="qw-input qw-input-num" type="number" min={1} max={200} value={rows} onChange={(e) => setRows(Math.max(1, Number(e.target.value) || 1))} onKeyDown={onEnter} />
            </label>
            <label>
              Columns <input className="qw-input qw-input-num" type="number" min={1} max={40} value={cols} onChange={(e) => setCols(Math.max(1, Number(e.target.value) || 1))} onKeyDown={onEnter} />
            </label>
            <label>
              <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> Header row
            </label>
          </div>
          <div className="qw-row">
            <input className="qw-input" placeholder="Caption (optional)" value={caption} onChange={(e) => setCaption(e.target.value)} onKeyDown={onEnter} />
          </div>
          <div className="qw-row">
            <input className="qw-input" placeholder="Label, e.g. tbl-prices (optional)" value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={onEnter} />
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
