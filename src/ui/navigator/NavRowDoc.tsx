/**
 * Navigator rows (S4): one flattened item list rendered in the prototype's
 * look. A row is chevron, icon, number, label, at most one muted datum, then
 * the ▸ chip (model rows that open an editing context) and the options button
 * (shown on hover; it is the only hover-only control, as in the prototype).
 * Section headings render as small-caps lines; options blocks and empty lines
 * render in place. Branch lines are absolutely placed marks that never take
 * clicks.
 *
 * The Tree style (S4b) adds three things to the same row: bold roots, a Purge
 * tick in front (Unused lens) and an eye cell at the end (Model lenses; the
 * eye hides the element itself, UI-97). Rows the canvas has selected take the
 * selection fill, so selection reads both ways (UI-96).
 */
import { useRef, useState, type DragEvent, type MouseEvent } from 'react';
import type { Id, SceneModel } from '@core/index';
import { getCommand, isEnabled } from '@ui/commands/registry';
import { useStore } from '@state/store';
import { NavIcon } from './navIcons';
import type { FlatItem, FlatRow, LineMark, NavDragKind, NavNode } from './navModel';
import {
  FolderOptionsBlock,
  ViewOptionsBlock,
  type OpenPicker,
  type PendingFolderPreset,
} from './ViewOptionsBlock';

/**
 * What a dragged row carries: a view or folder (into folders, onto sheets and
 * sheet groups), a 2D drawing (onto sheets) or a placed drawing (`id` is the
 * drawing, `sheetId` its sheet; onto another sheet). The open sheet's canvas
 * reads the same payload (4.2.5).
 */
export interface NavDragPayload {
  kind: NavDragKind;
  id: Id;
  sheetId?: Id;
}
export const DRAG_TYPE = 'application/x-ownplan-nav';

/**
 * A treeitem's aria-level (1-based). The DOM list is flat, so the level is the
 * only nesting assistive technology gets. A section heading's children restart
 * at depth 0 with the heading inset, so the inset adds one level under it.
 */
export const ariaLevelOf = (row: Pick<FlatRow, 'depth' | 'inset'>): number => row.depth + 1 + (row.inset > 0 ? 1 : 0);
/** A second, empty entry naming the kind: drag-over can read types but not data. */
const kindType = (kind: NavDragKind) => `${DRAG_TYPE}-${kind}`;

/** Every kind a row drags as: the drag-over test and the drop read the same list. */
const NAV_DRAG_KINDS: readonly NavDragKind[] = ['view', 'folder', 'item2d', 'drawing', 'schedule'];

/** The kind being dragged, from the data transfer's types (readable during drag-over). */
export const draggedKind = (dt: DataTransfer): NavDragKind | null => {
  for (const k of NAV_DRAG_KINDS) if (dt.types.includes(kindType(k))) return k;
  return null;
};

/** Whether a row takes a drop of this kind (the 4.2.5 pairings this build supports). */
export const rowAccepts = (n: NavNode, kind: NavDragKind | null): boolean => {
  if (!kind) return false;
  if (n.dropFolder !== undefined && (kind === 'view' || kind === 'folder')) return true;
  if (n.dropSheet && (kind === 'view' || kind === 'item2d' || kind === 'drawing' || kind === 'schedule')) return true;
  return !!n.dropGroup && kind === 'view';
};

/** Start dragging a row: the payload plus its kind marker. */
export const startNavDrag = (e: DragEvent, p: NavDragPayload): void => {
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(p));
  e.dataTransfer.setData(kindType(p.kind), '');
  e.dataTransfer.effectAllowed = 'copyMove';
};

/** Everything a row needs from the Navigator shell. */
export interface NavRowUi {
  host: SceneModel;
  /**
   * With several tiles marked, the focused tile's rows: the other marked
   * rows show as shown-in-a-tile, without the current bar. Null: every
   * marked row is current.
   */
  currentKeys?: ReadonlySet<string> | null;
  selKey: string | null;
  renameKey: string | null;
  /** Rows whose options block is open. */
  optionsOpen: ReadonlySet<string>;
  showTone: boolean;
  openCell: string | null;
  pending: PendingFolderPreset | null;
  openPicker: OpenPicker;
  onClick: (row: FlatRow, e: MouseEvent) => void;
  onDouble: (row: FlatRow) => void;
  onToggle: (row: FlatRow, alt: boolean) => void;
  onEnterChip: (row: FlatRow) => void;
  onOptions: (row: FlatRow) => void;
  onContext: (row: FlatRow, e: MouseEvent) => void;
  /** `how` says what ended the rename: a key (Enter, Escape, undo) or focus leaving the field. */
  onRenameDone: (row: FlatRow, name: string | null, how: RenameEnd) => void;
  onDrop: (target: NavNode, payload: NavDragPayload) => void;
  onFolderPreset: (folderId: Id, presetId: Id | null) => void;
  onResolvePending: (policy: 'apply' | 'keepManual' | null) => void;
  /** Model lenses: the eye column (hidden element ids and the toggle). */
  eye?: { hidden: Record<Id, true>; onEye: (row: FlatRow) => void };
  /** Row keys the canvas has selected (Model lenses). */
  picked?: ReadonlySet<string>;
  /** The row of the view the tiles are linked to, while their settings differ from it (S7). */
  driftKey?: string | null;
  /** Unused lens: a row's Purge tick and its toggle. */
  tick?: { on: (n: NavNode) => boolean; onTick: (row: FlatRow) => void };
}

const Marks = ({ marks }: { marks: LineMark[] }) => (
  <>
    {marks.map((m, i) => (
      <i key={i} className={`dn-ln ${m.cls}`} style={{ left: m.x, ...(m.w !== undefined ? { width: m.w } : {}) }} />
    ))}
  </>
);

/** The eye cell: on, off (every element hidden) or mixed; an empty cell keeps the column aligned. */
const EyeCell = ({ row, ui }: { row: FlatRow; ui: NavRowUi }) => {
  const els = row.node.els;
  if (!ui.eye) return null;
  if (!els?.length) return <span className="dn-cell" />;
  const hidden = els.filter((r) => ui.eye!.hidden[r.id]).length;
  const state = hidden === 0 ? 'on' : hidden === els.length ? 'off' : 'mixed';
  const title = state === 'on' ? 'Hide until another item opens' : state === 'off' ? 'Show' : 'Some hidden: hide all';
  return (
    <button
      type="button"
      className={`dn-cell tg ${state}`}
      title={title}
      aria-label={title}
      aria-pressed={state !== 'on'}
      onClick={(e) => {
        e.stopPropagation();
        ui.eye!.onEye(row);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <NavIcon name={state === 'off' ? 'eyeoff' : 'eye'} size={14} />
    </button>
  );
};

/** The app command a key press asks for: Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y redo, else null. */
export const historyKeyOf = (e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): 'edit.undo' | 'edit.redo' | null => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'edit.redo' : 'edit.undo';
  if (k === 'y' && !e.shiftKey) return 'edit.redo';
  return null;
};

/** What ended an inline rename: a key in the field, or focus moving elsewhere (a click). */
export type RenameEnd = 'key' | 'blur';

export const RenameInput = ({
  initial,
  onDone,
}: {
  initial: string;
  onDone: (name: string | null, how: RenameEnd) => void;
}) => {
  const [value, setValue] = useState(initial);
  // Enter / Escape end the rename, and the input then unmounts and blurs: report once only.
  const doneRef = useRef(false);
  const typedRef = useRef(false);
  const finish = (name: string | null, how: RenameEnd = 'key') => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone(name, how);
  };
  return (
    <input
      className="dn-rename"
      aria-label="Name"
      autoFocus
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      // A right-click in the field gets the browser's text menu (copy, paste),
      // not the row menu over the open rename.
      onContextMenu={(e) => e.stopPropagation()}
      onChange={(e) => {
        typedRef.current = true;
        setValue(e.target.value);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(value);
        else if (e.key === 'Escape') finish(null);
        else {
          // Undo / redo before any typing belongs to the app, not the field: a rename that
          // opened on its own (after Duplicate or New) must not swallow the first Ctrl+Z.
          // The rename is cancelled and the app command runs here, since the global
          // dispatcher skips keys typed in a field.
          // Once anything was typed (even if typed back to the start), the field keeps
          // its own undo; with nothing for the app to undo or redo, the rename stays open.
          const id = historyKeyOf(e);
          if (!id || typedRef.current) return;
          const cmd = getCommand(id);
          const s = useStore.getState();
          if (!cmd || !isEnabled(cmd, s)) return;
          e.preventDefault();
          finish(null);
          cmd.run(useStore.getState());
        }
      }}
      onBlur={() => finish(value, 'blur')}
    />
  );
};

/** The dragged row's payload, or null for anything else (files, text, a stale drag). */
export const readNavPayload = (dt: DataTransfer): NavDragPayload | null => {
  try {
    const raw = dt.getData(DRAG_TYPE);
    const p = raw ? (JSON.parse(raw) as NavDragPayload) : null;
    return p && NAV_DRAG_KINDS.includes(p.kind) && typeof p.id === 'string' ? p : null;
  } catch {
    return null;
  }
};

export const NavRowDoc = ({ row, ui }: { row: FlatRow; ui: NavRowUi }) => {
  const n = row.node;
  const [drop, setDrop] = useState(false);
  const fullTitle = n.title ?? (n.no ? `${n.no} ${n.label}` : n.label);
  const toggle = row.hasChildren ? (
    <span
      className="dn-tw"
      title={row.open ? 'Collapse' : 'Expand'}
      onClick={(e) => {
        e.stopPropagation();
        ui.onToggle(row, e.altKey);
      }}
    >
      <NavIcon name={row.open ? 'chevd' : 'chev'} size={n.heading ? 10 : 12} />
    </span>
  ) : (
    <span className="dn-tw leaf" />
  );

  if (n.heading) {
    return (
      <div
        className={`dn-sec${row.holdsOpen ? ' holds' : ''}`}
        role="treeitem"
        aria-level={ariaLevelOf(row)}
        aria-expanded={row.open}
        data-key={n.key}
        onClick={() => ui.onToggle(row, false)}
      >
        <NavIcon name={row.open ? 'chevd' : 'chev'} size={10} />
        {n.label}
        {row.holdsOpen && <span className="dn-adot" title="The open item is inside" />}
      </div>
    );
  }

  const dropTarget = n.dropFolder !== undefined || !!n.dropSheet || !!n.dropGroup;
  const picked = ui.selKey === n.key || !!ui.picked?.has(n.key);
  const ticked = n.tick !== undefined && !!ui.tick?.on(n);
  // The selected row takes the fill. The open row keeps its bar and bold, and gives up its
  // fill while another row is selected (a sheet group, a drawing), so one row reads as selected.
  const away = row.on && !!ui.selKey && ui.selKey !== n.key;
  const current = row.on && (!ui.currentKeys || ui.currentKeys.has(n.key));
  const cls = [
    'dn-row',
    n.root ? 'root' : '',
    row.on ? 'on' : '',
    row.on && !current ? 'shown' : '',
    away ? 'away' : '',
    picked && !row.on ? 'sel' : '',
    n.locked ? 'lk' : '',
    row.outside ? 'outf' : '',
    row.holdsOpen ? 'holds' : '',
    ui.showTone && n.exception ? 'xc' : '',
    drop ? 'drop' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={cls}
      role="treeitem"
      aria-level={ariaLevelOf(row)}
      aria-selected={ui.selKey === n.key}
      aria-current={current ? 'true' : undefined}
      aria-expanded={row.hasChildren ? row.open : undefined}
      data-key={n.key}
      title={row.outside ? `${fullTitle} (open; outside the filter)` : fullTitle}
      style={{ paddingLeft: row.pad }}
      draggable={!!n.draggable && ui.renameKey !== n.key}
      onDragStart={(e) => {
        if (!n.draggable) return;
        const t = n.target;
        if (t.t === 'drawing') startNavDrag(e, { kind: 'drawing', id: t.viewportId, sheetId: t.sheetId });
        else if ('id' in t && typeof t.id === 'string') startNavDrag(e, { kind: n.draggable, id: t.id });
      }}
      onDragOver={(e) => {
        if (!dropTarget || !rowAccepts(n, draggedKind(e.dataTransfer))) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = draggedKind(e.dataTransfer) === 'drawing' || n.dropFolder !== undefined ? 'move' : 'copy';
        if (!drop) setDrop(true);
      }}
      onDragLeave={() => setDrop(false)}
      onDrop={(e) => {
        setDrop(false);
        if (!dropTarget) return;
        const p = readNavPayload(e.dataTransfer);
        if (!p || !rowAccepts(n, p.kind)) return;
        e.preventDefault();
        ui.onDrop(n, p);
      }}
      onClick={(e) => ui.onClick(row, e)}
      onDoubleClick={() => ui.onDouble(row)}
      onContextMenu={(e) => ui.onContext(row, e)}
    >
      <Marks marks={row.marks} />
      {toggle}
      {n.tick !== undefined && ui.tick && (
        <span
          className={`dn-pk${ticked ? ' on' : ''}`}
          role="checkbox"
          aria-checked={ticked}
          aria-label={ticked ? 'In Purge' : 'Left out of Purge'}
          title={ticked ? 'In Purge' : 'Left out of Purge'}
          onClick={(e) => {
            e.stopPropagation();
            ui.tick!.onTick(row);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {ticked && <NavIcon name="check" size={11} />}
        </span>
      )}
      {n.icon && <NavIcon name={n.icon} />}
      {n.no && <span className="dn-no">{n.no}</span>}
      {ui.renameKey === n.key ? (
        <RenameInput initial={n.name ?? n.label} onDone={(name, how) => ui.onRenameDone(row, name, how)} />
      ) : (
        <span className="dn-name">{n.label}</span>
      )}
      {row.holdsOpen && <span className="dn-adot" title="The open item is inside" />}
      {ui.driftKey === n.key && <span className="dn-wdot" title="Settings changed, not saved to the view" />}
      {n.datum && <span className="dn-datum">{n.datum}</span>}
      {n.enter && (
        <button
          type="button"
          className="dn-enter"
          title={`Enter ${n.label}`}
          aria-label={`Enter ${n.label}`}
          onClick={(e) => {
            e.stopPropagation();
            ui.onEnterChip(row);
          }}
        >
          <NavIcon name="enter" size={11} />
        </button>
      )}
      {n.options && (
        <OptionsButton
          open={ui.optionsOpen.has(n.key)}
          set={!!n.optionsSet}
          kind={n.options}
          onClick={() => ui.onOptions(row)}
        />
      )}
      <EyeCell row={row} ui={ui} />
    </div>
  );
};

const OptionsButton = ({
  open,
  set,
  kind,
  onClick,
}: {
  open: boolean;
  set: boolean;
  kind: 'view' | 'folder' | 'preset';
  onClick: () => void;
}) => {
  // A view preset's button opens the preset dialog: no inline block, so no expanded state.
  const dialog = kind === 'preset';
  const what = kind === 'view' ? 'view settings' : kind === 'folder' ? 'folder options' : 'edit view preset';
  return (
    <button
      type="button"
      className={`dn-optb${open ? ' on' : set ? ' set' : ''}`}
      title={open ? `Hide ${what}` : what.charAt(0).toUpperCase() + what.slice(1)}
      aria-label={what}
      {...(dialog ? { 'aria-haspopup': 'dialog' as const } : { 'aria-expanded': open })}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <NavIcon name="sliders" size={13} />
    </button>
  );
};

/** The flattened rows of one lens. */
export const NavItems = ({
  items,
  ui,
}: {
  items: FlatItem[];
  ui: NavRowUi;
}) => (
  <>
    {items.map((it) => {
      if (it.type === 'row') return <NavRowDoc key={it.node.key} row={it} ui={ui} />;
      if (it.type === 'empty')
        return (
          <div key={it.key} className="dn-empty" style={{ paddingLeft: it.pad }}>
            {it.text}
          </div>
        );
      const t = it.node.target;
      if (t.t === 'view')
        return (
          <ViewOptionsBlock
            key={`opts:${it.node.key}`}
            host={ui.host}
            viewId={t.id}
            pad={it.pad}
            marks={it.marks}
            openCell={ui.openCell}
            openPicker={ui.openPicker}
          />
        );
      if (t.t === 'folder')
        return (
          <FolderOptionsBlock
            key={`opts:${it.node.key}`}
            host={ui.host}
            folderId={t.id}
            pad={it.pad}
            marks={it.marks}
            openCell={ui.openCell}
            openPicker={ui.openPicker}
            pending={ui.pending}
            onPreset={(pid) => ui.onFolderPreset(t.id, pid)}
            onResolvePending={ui.onResolvePending}
          />
        );
      return null;
    })}
  </>
);
