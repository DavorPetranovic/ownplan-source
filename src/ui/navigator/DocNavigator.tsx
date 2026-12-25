/**
 * The documentation Navigator (S4 / S4b, D17 B / D18 B / UI-10..25): one row
 * model (navModel.ts, treeLenses.ts) in two styles, in the approved
 * prototype's look. It replaces the single-tree NavigatorPanel.
 *
 * - Tabs style: Project, Views, Sheets and Issues.
 * - Tree style: one tree with a lens, Documentation (the four tabs' rows under
 *   bold roots), Model by type, Model by storey, or Unused (D20 B, UI-26).
 *   Tabs or Tree is a display preference (localStorage); switching keeps the
 *   selection and the open item, and reveals the row in the other style.
 * - Click rule (OQ-19 A): one click opens a view, sheet or source row and a
 *   second click does nothing (UI-18); model rows select on click and enter on
 *   double-click, Enter or the ▸ chip.
 * - One "you are here" (UI-19): the open item is bold with an accent bar; a
 *   collapsed row holding it shows a dot, and so does a hidden tab holding it.
 *   A filter never hides it: it stays listed, muted (UI-4 A).
 * - Each tab has its action row (`+ New ▾`, chips, one primary button), a
 *   search that keeps the ancestors of a match and clears on Esc (UI-24), and
 *   a row context menu (UI-23). Delete with the Navigator focused confirms a
 *   cascade and names what goes with it (UI-22).
 * - Views carry an options block (view preset / inherit / manual and their
 *   values) and folders theirs (view preset with the UI-5 A preview, sort);
 *   inheritance marks follow Options > Navigator > Inheritance marks.
 * - Model lenses are read-only (D20 B): rows select (and show what the canvas
 *   selected, UI-96), the eye hides the element itself until another item
 *   opens (UI-97), rename and delete run the ordinary commands.
 *
 * Everything the Navigator lists comes from the host model (A1), so the lists
 * stay while a 2D drawing or definition is open. Documentation edits go through
 * the store's one-commit actions (one undo step each).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { itemKindOfSpace, type SceneModel } from '@core/index';
import { useStore, hostModel } from '@state/store';
import { NAV_LENSES, NAV_TABS, useDisplayPrefs, type NavLens, type NavStyle, type NavTab } from '@state/displayPrefs';
import { LevelSettingsPanel } from '../panels/LevelSettingsPanel';
import {
  canDelete,
  canRename,
  chipsActive,
  dotTabs,
  flattenNav,
  hiddenCount,
  lensNodes,
  menuFor,
  NO_CHIPS,
  showsTone,
  type Chips,
  type FlatItem,
  type FlatRow,
  type NavMenuId,
  type NavIconName,
  type NavNode,
} from './navModel';
import { ancestorsOf, EMPTY_TEXT, holdsKey, LENS_INFO, purgePick, treeLensNodes } from './treeLenses';
import {
  clickNode,
  deleteConsequence,
  deleteTarget,
  duplicateTarget,
  enterNode,
  enterTarget,
  freshName,
  openTarget,
  opensSomething,
  placeOnOpenSheet,
  placeDefinition,
  placeFileInDrawing,
  dropOnSheet,
  railFollowsRow,
  markCreated,
  foldRenameIntoCreate,
  type CreateMark,
  railFollowsKey,
  renameTarget,
  selectedElementIds,
  toggleElementsHidden,
  updateViewCamera,
} from './navActions';
import { NavItems, type NavDragPayload, type NavRowUi } from './NavRowDoc';
import { anchorOf, MenuItem, MenuSep, Popover, type PopAnchor } from './Popover';
import { ContextMenu, DeleteConfirm } from './ContextMenu';
import type { PickOption } from './ViewOptionsBlock';
import { ProjectActions } from './ProjectTab';
import { ViewsActions } from './ViewsTab';
import { ChipButtons, SheetsActions } from './SheetsTab';
import { IssuesActions } from './IssuesTab';
import { useNavInput, useOpenKeys } from './useNavRows';
import { NavIcon } from './navIcons';
import { PurgeBar } from './PurgeBar';
import './navigator.css';
import { hostDriftViewId } from '@state/workingCopy';

const st = () => useStore.getState();

/** The store fields an open from a row changes: the tiles, and the shared items a live tile draws. */
const OPEN_FIELDS = [
  'tiles',
  'activeViewId',
  'activeView3dId',
  'activeSheetId',
  'activeLevelId',
  'activeGroupId',
  'activeTerrainId',
  'activeSpaceId',
] as const;
const openSig = (s: ReturnType<typeof st>): unknown[] => OPEN_FIELDS.map((k) => s[k]);
const sameSig = (a: unknown[], b: unknown[]) => a.every((v, i) => v === b[i]);

export { shownTilesOf, shownTilesSig } from './useNavRows';

/** What an empty tab says: the same words as the Documentation lens's boxes. */
export const TAB_EMPTY: Partial<Record<NavTab, string>> = { sheets: EMPTY_TEXT.sheets, views: EMPTY_TEXT.views };

const TABS: [NavTab, string][] = [
  ['project', 'Project'],
  ['views', 'Views'],
  ['sheets', 'Sheets'],
  ['issues', 'Issues'],
];

/** One line of a `+ New ▾` (or Place view) menu. */
export interface NewItem {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  /** Kind icon (the Place view picker, UI-60). */
  icon?: NavIconName;
  /** One muted datum on the right (a view's scale, or why a row is disabled). */
  datum?: string;
}
export type MenuLine = NewItem | { sep: true };

/** What the tab action rows get from the shell. */
export interface NavShell {
  host: SceneModel;
  selKey: string | null;
  chips: Chips;
  setChips: (c: Chips) => void;
  newOpen: boolean;
  openNew: (anchor: Element, items: MenuLine[], label?: string) => void;
  /** After a create: expand the given rows, select the new row and start its rename (unless `rename: false`). */
  afterCreate: (rowKey: string, expand: string[], opts?: { rename?: boolean }) => void;
  levelSettingsOpen: boolean;
  setLevelSettingsOpen: (open: boolean) => void;
  /** Views tab Settings button: whether every listed view shows its settings, and the toggle. */
  viewSettings: { any: boolean; on: boolean; toggle: () => void };
}

type Pop =
  | { kind: 'new'; anchor: PopAnchor; items: MenuLine[]; label: string }
  | { kind: 'pick'; anchor: PopAnchor; cellKey: string; options: PickOption[]; onPick: (v: string) => void }
  | { kind: 'ctx'; anchor: PopAnchor; node: NavNode }
  | { kind: 'confirm'; anchor: PopAnchor; node: NavNode; consequence: string; blocked: boolean }
  | { kind: 'lens'; anchor: PopAnchor }
  | { kind: 'purge' };

/** The chips a surface shows (Views: Placed; Sheets and the Tree's Documentation lens: Placed and Issued). */
const CHIP_SURFACES: Partial<Record<string, true>> = { views: true, sheets: true, 'lens:doc': true };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The purge confirm stays open while In Purge ticks change, so its count follows them. */
export const isPurgeTick = (target: Element): boolean => target.closest('.dn-pk') !== null;

/** A 2D drawing is open: the model's view list is still edited in place (v115). */
const inDrawing = (): boolean => {
  const s = useStore.getState();
  return itemKindOfSpace(s.spaces[s.activeSpaceId]) === 'drawing-2d';
};

export const DocNavigator = () => {
  // --- store ---
  const host = useStore(hostModel);
  const activeSheetId = useStore((s) => s.activeSheetId);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  // The linked view's row carries a dot while the tiles' settings differ from it (S7),
  // read through the host so it stays while a 2D drawing is open (A1).
  const driftKey = useStore((s) => {
    const id = hostDriftViewId(s);
    return id ? `view:${id}` : null;
  });

  // --- preferences ---
  const tab = useDisplayPrefs((p) => p.navTab);
  const setTab = useDisplayPrefs((p) => p.setNavTab);
  const style = useDisplayPrefs((p) => p.navStyle);
  const setStyle = useDisplayPrefs((p) => p.setNavStyle);
  const lens = useDisplayPrefs((p) => p.navLens);
  const setLens = useDisplayPrefs((p) => p.setNavLens);
  const marks = useDisplayPrefs((p) => p.inheritanceMarks);
  const navOpen = useDisplayPrefs((p) => p.navOpen);
  const setNavOpen = useDisplayPrefs((p) => p.setNavOpen);
  const tree = style === 'tree';
  const modelLens = tree && (lens === 'type' || lens === 'storey');
  /** What the list shows: a tab, or a Tree lens. Queries, chips and filter folds are kept per surface. */
  const surface = tree ? `lens:${lens}` : tab;

  // Rows the canvas has selected (Model lenses): a stable string so unrelated store changes do not re-render.
  const pickedSig = useStore((s) => (modelLens ? [...selectedElementIds(s)].sort().join(',') : ''));
  const picked = useMemo(
    () => new Set(pickedSig ? pickedSig.split(',').map((id) => `el:${id}`) : []),
    [pickedSig],
  );

  // --- local state ---
  const [queries, setQueries] = useState<Record<string, string>>({});
  const [chipsBySurface, setChipsBySurface] = useState<Partial<Record<string, Chips>>>({});
  const [filterClosed, setFilterClosed] = useState<{ sig: string; keys: Set<string> }>({ sig: '', keys: new Set() });
  const [selKey, setSelKey] = useState<string | null>(null);
  const [renameKey, setRenameKey] = useState<string | null>(null);
  const [optionsOpen, setOptionsOpen] = useState<Set<string>>(new Set());
  // Shared with the Properties rail: either surface shows and resolves the waiting choice.
  const pending = useStore((s) => s.pendingFolderPreset);
  const [pop, setPop] = useState<Pop | null>(null);
  const [levelSettingsOpen, setLevelSettingsOpen] = useState(false);
  /** Purge ticks the user changed (Unused lens); the rest use their default. */
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  /** A row to scroll into view once the list shows it (after a style switch). */
  const [reveal, setReveal] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /**
   * Whether a row opened something into a tile since keyboard focus entered
   * the list. The next Esc then belongs to that tile (a section steps back, a
   * sheet closes): the list lets go of focus and passes the key on.
   */
  const openedRef = useRef(false);
  /** Run a row action and note whether it changed what the tiles show. */
  const noteOpen = (fn: () => void) => {
    const before = openSig(st());
    fn();
    if (!sameSig(openSig(st()), before)) openedRef.current = true;
  };
  /** The row just created, while its first inline rename is pending (folded into the create step). */
  const createdRef = useRef<CreateMark | null>(null);

  // --- rows ---
  const input = useNavInput();
  const lenses = useMemo(() => lensNodes(input), [input]);
  const treeNodes = useMemo(() => (tree ? treeLensNodes(lens, input) : null), [tree, lens, input]);
  const [openKeys, currentKeys] = useOpenKeys();
  const dots = useMemo(() => (tree ? new Set<NavTab>() : dotTabs(lenses, openKeys, tab)), [tree, lenses, openKeys, tab]);

  const query = queries[surface] ?? '';
  const setQuery = (q: string) => setQueries((all) => ({ ...all, [surface]: q }));
  const chips = CHIP_SURFACES[surface] ? chipsBySurface[surface] ?? NO_CHIPS : null;
  // A filter opens what matches; folding a row then lasts only as long as that filter.
  const sig = `${surface}|${query.trim().toLowerCase()}|${chips ? `${chips.placed}${chips.issued}` : ''}`;
  const closedKeys = filterClosed.sig === sig ? filterClosed.keys : new Set<string>();
  const nodes = treeNodes ?? lenses[tab];
  const items: FlatItem[] = useMemo(
    () =>
      flattenNav(nodes, {
        isOpen: (key, def) => navOpen[key] ?? def,
        filterClosed: closedKeys,
        openKeys,
        optionsOpen,
        query,
        chips,
        marks,
      }),
    // closedKeys follows sig
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, navOpen, filterClosed, sig, openKeys, optionsOpen, query, chips?.placed, chips?.issued, marks],
  );
  const hidden = hiddenCount(nodes, chips, openKeys);
  // The views the list shows now, for the Settings button (expand every view's settings).
  const visibleViewKeys = items.flatMap((it) => (it.type === 'row' && it.node.options === 'view' ? [it.node.key] : []));
  const allViewSettingsOpen = visibleViewKeys.length > 0 && visibleViewKeys.every((k) => optionsOpen.has(k));
  const filtering = !!query.trim() || chipsActive(chips);
  const eyeHidden = Object.keys(hiddenElementIds).length;

  // A row that disappears (deleted, undone) drops its selection and rename.
  useEffect(() => {
    if (renameKey && !items.some((it) => it.type === 'row' && it.node.key === renameKey)) setRenameKey(null);
  }, [items, renameKey]);

  // The open item changed from outside the Navigator (the back crumb, Esc, a
  // tile): a selected row that was open and is no longer open drops the
  // selection, so the fill follows the open row instead of the row left behind.
  // A Navigator click selects the row it opens, which stays open here.
  const prevOpenKeys = useRef(openKeys);
  useEffect(() => {
    const prev = prevOpenKeys.current;
    prevOpenKeys.current = openKeys;
    if (selKey && prev.has(selKey) && !openKeys.has(selKey)) setSelKey(null);
  }, [openKeys, selKey]);

  // --- helpers ---
  const rowEl = (key: string): Element | null =>
    listRef.current?.querySelector(`[data-key="${CSS.escape(key)}"]`) ?? null;
  const closePop = useCallback(() => setPop(null), []);
  const purgeBtnRef = useRef<HTMLButtonElement>(null);

  // After a style switch, scroll the kept row into view once it is listed.
  useEffect(() => {
    if (!reveal) return;
    rowEl(reveal)?.scrollIntoView?.({ block: 'nearest' });
    setReveal(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, reveal]);

  /**
   * Tabs <-> Tree (D17 B): the selection and the open item stay. The row
   * they name is revealed in the other style: the Tree picks the lens that
   * lists it (the current one first, then Documentation), the Tabs style the
   * tab that does; its ancestors open and it scrolls into view.
   */
  const switchStyle = (next: NavStyle) => {
    if (next === style) return;
    setPop(null);
    setRenameKey(null);
    const key = selKey ?? [...openKeys][0] ?? null;
    let target: NavNode[] | null = null;
    if (key && next === 'tree') {
      const order: NavLens[] = [lens, 'doc', ...NAV_LENSES.filter((l) => l !== lens && l !== 'doc')];
      const found = order.find((l) => holdsKey(treeLensNodes(l, input), key));
      if (found) {
        if (found !== lens) setLens(found);
        target = treeLensNodes(found, input);
      }
    } else if (key) {
      const order: NavTab[] = [tab, ...NAV_TABS.filter((t) => t !== tab)];
      const found = order.find((t) => holdsKey(lenses[t], key));
      if (found) {
        if (found !== tab) setTab(found);
        target = lenses[found];
      }
    }
    if (key && target) {
      for (const a of ancestorsOf(target, key) ?? []) if (navOpen[a] === false || navOpen[a] === undefined) setNavOpen(a, true);
      setReveal(key);
    }
    setStyle(next);
  };

  const toggleRow = (row: FlatRow) => {
    if (!row.hasChildren) return;
    if (row.forced) {
      const keys = new Set(closedKeys);
      if (keys.has(row.node.key)) keys.delete(row.node.key);
      else keys.add(row.node.key);
      setFilterClosed({ sig, keys });
    } else setNavOpen(row.node.key, !row.open);
  };

  /** Alt-click on a folder chevron: show or hide the settings of every view inside. */
  const toggleAllOptions = (row: FlatRow) => {
    const keys: string[] = [];
    const walk = (n: NavNode) => {
      for (const c of n.children ?? []) {
        if (c.options === 'view') keys.push(c.key);
        walk(c);
      }
    };
    walk(row.node);
    if (!keys.length) return;
    const allOpen = keys.every((k) => optionsOpen.has(k));
    const next = new Set(optionsOpen);
    for (const k of keys) {
      if (allOpen) next.delete(k);
      else next.add(k);
    }
    setOptionsOpen(next);
    if (!row.open) setNavOpen(row.node.key, true);
  };

  const requestDelete = (n: NavNode, anchor: PopAnchor) => {
    const consequence = deleteConsequence(n.target);
    if (!consequence) {
      deleteTarget(n.target);
      setPop(null);
      return;
    }
    const blocked = n.target.t === 'storey' && Object.keys(host.levels).length <= 1;
    setPop({ kind: 'confirm', anchor, node: n, consequence, blocked });
  };

  const startRename = (key: string) => {
    createdRef.current = null;
    setSelKey(key);
    setRenameKey(key);
  };

  const afterCreate = (rowKey: string, expand: string[], opts?: { rename?: boolean }) => {
    for (const k of expand) setNavOpen(k, true);
    setQuery('');
    if (opts?.rename === false) {
      // The item's own dialog takes the name (a view preset).
      createdRef.current = null;
      setSelKey(rowKey);
    } else {
      startRename(rowKey);
      // The name typed next belongs to the create: one undo step for both.
      createdRef.current = markCreated(rowKey);
    }
    // The new row is the last thing picked: the Properties rail follows it (UI-40),
    // and a row with no rail editor (a preset) empties the rail.
    railFollowsKey(rowKey);
  };

  const runMenu = (n: NavNode, id: NavMenuId, anchor: PopAnchor) => {
    setPop(null);
    const t = n.target;
    switch (id) {
      case 'open':
        if (opensSomething(t, openKeys.has(n.key))) openTarget(t);
        return;
      case 'rename':
        startRename(n.key);
        return;
      case 'duplicate': {
        const key = duplicateTarget(t);
        if (key) startRename(key);
        return;
      }
      case 'place':
        placeOnOpenSheet(t);
        return;
      case 'placeFile':
        if (t.t === 'drawing2d') placeFileInDrawing(t.id);
        return;
      case 'placeInto':
        if (t.t === 'definition') placeDefinition(t.id);
        return;
      case 'updateCamera':
        if (t.t === 'view') updateViewCamera(t.id);
        return;
      case 'publish':
        if (t.t === 'issueSet') st().openPublish(t.id);
        return;
      case 'editPreset':
        if (t.t === 'viewPreset') st().openPresetEditor(t.id);
        return;
      case 'newSubfolder': {
        if (t.t !== 'folder') return;
        st().ensureHostActive();
        const id = st().addViewFolder(freshName('Folder', Object.values(host.viewFolders).map((f) => f.name)), t.id);
        if (id) afterCreate(`folder:${id}`, [n.key]);
        return;
      }
      case 'storeySettings':
        setLevelSettingsOpen(true);
        return;
      case 'newObject':
      case 'newRevolve': {
        // Editors open from the model, never nested inside another editor.
        st().ensureHostActive();
        const sid = id === 'newObject' ? st().addObjectSpace() : st().addRevolveSpace();
        afterCreate(`def:${sid}`, ['p:contents', n.key], { rename: false });
        return;
      }
      case 'openView':
        if (t.t === 'drawing') {
          const dvp = host.sheets[t.sheetId]?.viewports[t.viewportId];
          if (dvp?.scheduleId) openTarget({ t: 'schedule', id: dvp.scheduleId });
          else if (dvp?.viewId) openTarget({ t: 'view', id: dvp.viewId });
        }
        return;
      case 'delete':
        requestDelete(n, anchor);
        return;
      default:
        return;
    }
  };

  const tickOn = (n: NavNode): boolean => ticks[n.key] ?? !!n.tick;
  const purge = useMemo(
    () => (tree && lens === 'unused' && treeNodes ? purgePick(treeNodes, (n) => ticks[n.key] ?? !!n.tick) : null),
    [tree, lens, treeNodes, ticks],
  );
  const purgeViews = purge?.viewIds.length ?? 0;
  const purgePresets = (purge?.viewPresetIds.length ?? 0) + (purge?.layerPresetIds.length ?? 0);
  const purgeFolders = purge?.folderIds.length ?? 0;
  const purgeSummary =
    purge && (purgeViews || purgePresets || purgeFolders)
      ? `Remove ${[
          purgeViews ? plural(purgeViews, 'view') : '',
          purgePresets ? plural(purgePresets, 'preset') : '',
          purgeFolders ? plural(purgeFolders, 'folder') : '',
        ]
          .filter(Boolean)
          .join(', ')
          .replace(/, ([^,]*)$/, ' and $1')}`
      : null;

  // The selected row only counts while this list shows it: the open row keeps its fill otherwise.
  const shownSelKey = selKey && items.some((it) => it.type === 'row' && it.node.key === selKey) ? selKey : null;
  const ui: NavRowUi = {
    host,
    currentKeys,
    selKey: shownSelKey,
    renameKey,
    optionsOpen,
    showTone: showsTone(marks),
    openCell: pop?.kind === 'pick' ? pop.cellKey : null,
    pending,
    driftKey,
    openPicker: (anchor, cellKey, options, onPick) =>
      setPop({ kind: 'pick', anchor: anchorOf(anchor), cellKey, options, onPick }),
    onClick: (row) => {
      listRef.current?.focus({ preventScroll: true });
      setSelKey(row.node.key);
      if (row.node.locked) return;
      // A click selects; a group row (a sheet group, a folder, a kind group such as
      // Plans) folds on its chevron, double-click and Enter only.
      if (row.node.action !== 'toggle') noteOpen(() => clickNode(row.node, row.on));
      // The Properties rail follows the row picked (UI-40); a row with no editor empties it.
      railFollowsRow(row.node);
    },
    onDouble: (row) => {
      if (row.node.action === 'select' && !row.node.locked) noteOpen(() => enterNode(row.node, row.on));
      // A group row the single click only selects expands / collapses here.
      else if (row.node.action === 'toggle' && !row.node.locked) toggleRow(row);
    },
    onToggle: (row, alt) => {
      if (alt && row.node.target.t === 'folder') toggleAllOptions(row);
      else toggleRow(row);
    },
    onEnterChip: (row) => {
      setSelKey(row.node.key);
      noteOpen(() => enterTarget(row.node.target));
    },
    onOptions: (row) => {
      // One click expands the settings and selects the row (it does not open the view).
      setSelKey(row.node.key);
      railFollowsRow(row.node);
      // A view preset's button opens the preset dialog.
      if (row.node.options === 'preset') {
        if (row.node.target.t === 'viewPreset') st().openPresetEditor(row.node.target.id);
        return;
      }
      const next = new Set(optionsOpen);
      if (next.has(row.node.key)) {
        next.delete(row.node.key);
        if (pending && row.node.key === `folder:${pending.folderId}`) st().resolveFolderPreset(null);
      } else next.add(row.node.key);
      setOptionsOpen(next);
    },
    onContext: (row, e: MouseEvent) => {
      e.preventDefault();
      setSelKey(row.node.key);
      // Properties follows the highlighted row, as on a click (a heading has no item).
      if (!row.node.heading) railFollowsRow(row.node);
      // A row with nothing to offer (a heading, a Model lens container) opens no empty menu.
      if (row.node.heading || !menuFor(row.node, { sheetOpen: true, host, onModel: true }).length) return;
      setPop({ kind: 'ctx', anchor: { x: e.clientX, y: e.clientY }, node: row.node });
    },
    onRenameDone: (row, name, how) => {
      setRenameKey(null);
      const created = createdRef.current?.key === row.node.key ? createdRef.current : null;
      createdRef.current = null;
      if (name !== null && name.trim() && name.trim() !== (row.node.name ?? row.node.label)) {
        renameTarget(row.node.target, name);
        if (created) foldRenameIntoCreate(created);
      }
      // A key (Enter, Escape) hands focus back to the list for arrow keys. A blur
      // means the user clicked somewhere else (a Properties field): focus stays there.
      if (how === 'key') listRef.current?.focus({ preventScroll: true });
    },
    onDrop: (target, p: NavDragPayload) => {
      // Filing a view or folder runs with a 2D drawing open too (v115: the
      // edit lands on the model's view list); a sheet drop opens the model.
      if (target.dropSheet || target.dropGroup || !inDrawing()) st().ensureHostActive();
      // Every drop is one store action, one undo step (4.2.5).
      if (target.dropSheet) {
        dropOnSheet(target.dropSheet, p);
        setNavOpen(target.key, true);
        return;
      }
      if (target.dropGroup && p.kind === 'view') {
        const sheetId = st().placeViewOnNewSheet(p.id, target.dropGroup);
        if (sheetId) {
          st().openSheet(sheetId);
          afterCreate(`sheet:${sheetId}`, [target.key]);
        }
        return;
      }
      if (target.dropFolder === undefined) return;
      if (p.kind === 'view') st().moveViewToFolder(p.id, target.dropFolder);
      else if (p.kind === 'folder' && p.id !== target.dropFolder) st().moveFolder(p.id, target.dropFolder);
      if (target.dropFolder) setNavOpen(target.key, true);
    },
    onFolderPreset: (folderId, presetId) => {
      setPop(null);
      st().chooseFolderPreset(folderId, presetId);
    },
    onResolvePending: (policy) => st().resolveFolderPreset(policy),
    ...(modelLens
      ? {
          eye: { hidden: hiddenElementIds, onEye: (row: FlatRow) => toggleElementsHidden(row.node.els ?? []) },
          picked,
        }
      : {}),
    ...(tree && lens === 'unused'
      ? { tick: { on: tickOn, onTick: (row: FlatRow) => setTicks((t) => ({ ...t, [row.node.key]: !tickOn(row.node) })) } }
      : {}),
  };

  // --- keyboard (Navigator focus) ---
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (renameKey || e.target !== e.currentTarget) return;
    // Ctrl / Cmd + an arrow is an app shortcut (Storey Up / Down), so it goes on
    // to the global dispatcher. Alt + an arrow stays here: no app shortcut uses
    // it, and passed on, Alt + Left / Right is the browser's Back / Forward.
    if (e.key.startsWith('Arrow') && (e.ctrlKey || e.metaKey)) return;
    const rows = items.filter((it): it is FlatRow => it.type === 'row');
    const at = rows.findIndex((r) => r.node.key === selKey);
    const row = at >= 0 ? rows[at] : null;
    let handled = true;
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const next = rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) {
          // Moving through the list makes the next Esc the list's again.
          openedRef.current = false;
          setSelKey(next.node.key);
          rowEl(next.node.key)?.scrollIntoView?.({ block: 'nearest' });
        }
        break;
      }
      case 'ArrowRight':
      case 'ArrowLeft':
        if (row && row.hasChildren && row.open === (e.key === 'ArrowLeft')) toggleRow(row);
        break;
      case 'Enter':
        if (!row || row.node.locked) break;
        if (row.node.action === 'toggle') toggleRow(row);
        else noteOpen(() => enterNode(row.node, row.on));
        break;
      case 'F2':
        if (row && canRename(row.node)) startRename(row.node.key);
        break;
      case 'Delete':
      case 'Backspace': {
        if (!row || !canDelete(row.node)) break;
        const el = rowEl(row.node.key);
        requestDelete(row.node, el ? anchorOf(el) : { x: 40, y: 40 });
        break;
      }
      case 'Escape':
        // The filter is the Navigator's to clear. With nothing to cancel here,
        // Esc hands focus back to the work area. While the user only moved
        // through the list the keypress is spent, so the window-level handlers
        // (a sheet tile closing, a section tile stepping back) never see it.
        // Right after a row opened an item into a tile, the Esc is that
        // tile's: the list lets go of focus and passes the key on.
        if (query) setQuery('');
        else if (openedRef.current) {
          openedRef.current = false;
          e.currentTarget.blur();
          return;
        } else e.currentTarget.blur();
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const shell: NavShell = {
    host,
    selKey,
    chips: chips ?? NO_CHIPS,
    setChips: (c) => setChipsBySurface((all) => ({ ...all, [surface]: c })),
    newOpen: pop?.kind === 'new',
    openNew: (anchor, lines, label = 'New') => setPop({ kind: 'new', anchor: anchorOf(anchor), items: lines, label }),
    afterCreate,
    levelSettingsOpen,
    setLevelSettingsOpen,
    viewSettings: {
      any: visibleViewKeys.length > 0,
      on: allViewSettingsOpen,
      toggle: () => {
        const next = new Set(optionsOpen);
        for (const k of visibleViewKeys) {
          if (allViewSettingsOpen) next.delete(k);
          else next.add(k);
        }
        setOptionsOpen(next);
      },
    },
  };

  const search = (
    <label className="dn-srch">
      <NavIcon name="search" size={14} />
      <input
        type="text"
        name="filter"
        autoComplete="off"
        placeholder="Filter"
        aria-label="Filter"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setQuery('');
          }
        }}
      />
      {query && (
        <button type="button" className="dn-x" title="Clear filter" onClick={() => setQuery('')}>
          <NavIcon name="close" size={12} />
        </button>
      )}
    </label>
  );

  const styleToggle = (
    <div className="dn-sty" role="group" aria-label="Navigator style">
      {(
        [
          ['tabs', 'Tabs'],
          ['tree', 'Tree'],
        ] as [NavStyle, string][]
      ).map(([id, label]) => (
        <button
          key={id}
          type="button"
          className={style === id ? 'on' : ''}
          title={label}
          aria-label={label}
          aria-pressed={style === id}
          onClick={() => switchStyle(id)}
        >
          <NavIcon name={id} size={14} />
        </button>
      ))}
    </div>
  );

  let head: ReactNode;
  let actions: ReactNode = null;
  if (!tree) {
    head = (
      <div className="dn-tabs" role="tablist" aria-label="Navigator tabs">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`dn-tab${tab === id ? ' on' : ''}`}
            title={dots.has(id) ? 'Holds the open item' : undefined}
            onClick={() => setTab(id)}
          >
            {label}
            {dots.has(id) && <span className="dn-dot" aria-hidden="true" />}
          </button>
        ))}
      </div>
    );
    if (tab === 'project') actions = <ProjectActions shell={shell} search={search} />;
    else if (tab === 'views') actions = <ViewsActions shell={shell} search={search} />;
    else if (tab === 'sheets') actions = <SheetsActions shell={shell} search={search} />;
    else if (tab === 'issues') actions = <IssuesActions shell={shell} search={search} />;
  } else {
    const info = LENS_INFO[lens];
    head = (
      <button
        type="button"
        className={`dn-lens${pop?.kind === 'lens' ? ' on' : ''}`}
        aria-haspopup="menu"
        aria-label={`Lens: ${info.label}`}
        onClick={(e) => setPop({ kind: 'lens', anchor: anchorOf(e.currentTarget) })}
      >
        <NavIcon name={info.icon} />
        <span className="dn-name">{info.label}</span>
        <NavIcon name="chevd" size={12} />
      </button>
    );
    actions = (
      <div className="dn-act">
        {search}
        {lens === 'doc' && (
          <>
            <ChipButtons shell={shell} which={['placed', 'issued']} what="both" />
            <button
              type="button"
              className={`dn-btn icon${shell.viewSettings.on ? ' on' : ''}`}
              disabled={!shell.viewSettings.any}
              aria-pressed={shell.viewSettings.on}
              aria-label="Expand the settings of every visible view"
              title="Expand the settings of every visible view"
              onClick={shell.viewSettings.toggle}
            >
              <NavIcon name="expand" size={14} />
            </button>
          </>
        )}
        {modelLens && eyeHidden > 0 && (
          <button type="button" className="dn-link" title="Show every element the eye hid" onClick={() => st().showAllElements()}>
            Show {eyeHidden} hidden
          </button>
        )}
        {lens === 'unused' && (
          <button
            ref={purgeBtnRef}
            type="button"
            className={`dn-btn${pop?.kind === 'purge' ? ' on' : ''}`}
            aria-expanded={pop?.kind === 'purge'}
            onClick={() => setPop((p) => (p?.kind === 'purge' ? null : { kind: 'purge' }))}
          >
            Purge…
          </button>
        )}
        {lens === 'unused' && pop?.kind === 'purge' && (
          <PurgeBar
            summary={purgeSummary}
            toggleRef={purgeBtnRef}
            keepOpenOn={isPurgeTick}
            onClose={closePop}
            onPurge={() => {
              setPop(null);
              st().ensureHostActive();
              if (purge) st().purgeUnused(purge);
            }}
          />
        )}
      </div>
    );
  }

  return (
    <section className="doc-nav" aria-label="Navigator">
      <div className="dn-head">
        {head}
        {styleToggle}
      </div>
      {actions}
      <div
        ref={listRef}
        className="dn-list"
        role="tree"
        aria-label={tree ? `${LENS_INFO[lens].label} list` : `${TABS.find(([id]) => id === tab)?.[1]} list`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          // Focus entering the list from outside starts a fresh walk through it.
          if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) openedRef.current = false;
        }}
      >
        <NavItems items={items} ui={ui} />
        {filtering && !items.length && <div className="dn-empty">Nothing matches</div>}
        {!filtering && modelLens && !items.length && <div className="dn-empty">The model is empty</div>}
        {!filtering && !tree && !items.length && TAB_EMPTY[tab] && <div className="dn-empty">{TAB_EMPTY[tab]}</div>}
        {hidden > 0 && (
          <div className="dn-hidden-line">
            <span>{hidden} hidden</span>
            <button type="button" className="dn-link" onClick={() => shell.setChips(NO_CHIPS)}>
              Clear filters
            </button>
          </div>
        )}
      </div>

      {pop?.kind === 'new' && (
        <Popover anchor={pop.anchor} onClose={closePop} label={pop.label}>
          {pop.items.map((it, i) =>
            'sep' in it ? (
              <MenuSep key={`sep${i}`} />
            ) : (
              <MenuItem
                key={`${it.label}${i}`}
                label={it.label}
                disabled={it.disabled}
                title={it.title}
                icon={it.icon}
                datum={it.datum}
                onClick={() => {
                  setPop(null);
                  it.onClick();
                }}
              />
            ),
          )}
        </Popover>
      )}
      {pop?.kind === 'lens' && (
        <Popover anchor={pop.anchor} onClose={closePop} label="Lens">
          {NAV_LENSES.map((l) => (
            <MenuItem
              key={l}
              label={LENS_INFO[l].label}
              checked={lens === l}
              onClick={() => {
                setPop(null);
                setLens(l);
              }}
            />
          ))}
        </Popover>
      )}
      {pop?.kind === 'pick' && (
        <Popover anchor={pop.anchor} onClose={closePop} label="Choose a value">
          {pop.options.map((o) => (
            <MenuItem
              key={o.value}
              label={o.label}
              checked={!!o.checked}
              disabled={o.disabled}
              onClick={() => {
                setPop(null);
                if (!o.checked) pop.onPick(o.value);
              }}
            />
          ))}
        </Popover>
      )}
      {pop?.kind === 'ctx' && (
        <ContextMenu
          node={pop.node}
          anchor={pop.anchor}
          host={host}
          sheetOpen={!!activeSheetId && !!host.sheets[activeSheetId]}
          onClose={closePop}
          onRun={(id) => runMenu(pop.node, id, pop.anchor)}
          onMoveTo={(folderId) => {
            setPop(null);
            const t = pop.node.target;
            if (t.t !== 'view') return;
            if (!inDrawing()) st().ensureHostActive();
            st().moveViewToFolder(t.id, folderId);
            if (folderId) setNavOpen(`folder:${folderId}`, true);
          }}
        />
      )}
      {pop?.kind === 'confirm' && (
        <DeleteConfirm
          anchor={pop.anchor}
          label={pop.node.label}
          consequence={pop.consequence}
          blocked={pop.blocked}
          onCancel={closePop}
          onConfirm={() => {
            setPop(null);
            deleteTarget(pop.node.target);
          }}
        />
      )}
      {levelSettingsOpen && <LevelSettingsPanel onClose={() => setLevelSettingsOpen(false)} />}
    </section>
  );
};
