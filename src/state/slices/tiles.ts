/**
 * View tiles slice (S5; K-20 to K-23, M9 B): the work area's tile tree, the
 * focused tile, and the routing that sends an opened item to a tile. The pure
 * tree operations live in `@state/tileLayout`; this slice adds ids, focus and
 * the link to the shared view state:
 *
 * - `activeSheetId` follows the focused tile: the sheet a focused sheet tile
 *   shows, else null, so sheet tools and the Properties panel speak for the
 *   tile in hand while other sheet tiles stay on screen.
 * - Each tile keeps its own viewpoint and camera (S6, LEG-29): a storey plan
 *   names its storey, a cut its view, a 3D tile its 3D view. The live tile of
 *   each canvas (`primaryTile`: the focused one, else the one focused last)
 *   speaks for the shared view state (`activeViewId` / `activeLevelId`,
 *   `activeView3dId`): focusing a tile mirrors its viewpoint into that state,
 *   so every tool works on the tile in hand, and a change made elsewhere (the
 *   Navigator, a storey key) lands in the live tile or routes. Every tile
 *   draws through the one shared set of view settings (K-20).
 *   `reconcileTiles` (run by a store subscription) does both directions.
 * - `viewportLayout` stays as the classic name of the arrangement (F2, F3 and
 *   the splits rebuild the tiles; any tile change re-derives the name).
 *
 * Nothing here touches the model: no `commit`, no undo step.
 */
import {
  makeId,
  itemHas3D,
  itemKindOfSpace,
  workingFromView,
  type Id,
  type SketchPlane,
  type ViewCamera,
  type ViewCamera3D,
  viewOf,
} from '@core/index';
import {
  canvasOf,
  classifyLayout,
  closeOtherTiles as closeOthersPure,
  closeTile as closeTilePure,
  focusTile as focusTilePure,
  itemCoordSpace,
  presetLayout,
  primaryTile,
  quadLayout,
  routeOpen as routeOpenPure,
  routeTarget,
  sameItem,
  setSplitSizes,
  setTileItem,
  singleLayout,
  splitTile as splitTilePure,
  validLayout,
  type Tile,
  type TileItem,
  type TileLayout,
} from '@state/tileLayout';
import { DEFAULT_SPLIT_FRACTION, type SplitFraction, type ViewportLayout } from '@state/viewportLayout';
import { captureCamera, captureCamera3d, validPaperView, type PaperView } from '@render/cameraBridge';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { leftViewUnlinked } from './levels';
import { clearedSelection } from './clearTransient';

/** A tile's own parked cameras, applied when its canvas mounts. */
export interface TileCameras {
  camera?: ViewCamera;
  camera3d?: ViewCamera3D;
  /** A sheet tile's pan and zoom of its page. */
  paper?: PaperView;
}

/** What the session file and a saved viewspace keep of the tiles. */
export interface TilesSnapshot {
  layout: TileLayout;
  cameras?: Record<string, TileCameras>;
}

type TilesSlice = Pick<
  AppState,
  | 'tiles'
  | 'hoveredTileId'
  | 'pendingTileCameras'
  | 'lastSplitTileId'
  | 'focusTile'
  | 'splitTile'
  | 'closeTile'
  | 'closeOtherTiles'
  | 'showInTile'
  | 'openBeside'
  | 'routeOpen'
  | 'setTileSizes'
  | 'applyTileLayout'
  | 'setHoveredTile'
  | 'clearTileCamera'
  | 'parkTilePaper'
>;

/** A fresh tile id. */
export const newTileId = (): string => makeId('tile');

/** The kind of the open Space: a 2D drawing or sheet template shows `drawing2d` tiles, the model `plan`. */
const flatItemOpen = (s: Pick<AppState, 'spaces' | 'activeSpaceId'>): boolean => {
  const k = itemKindOfSpace(s.spaces[s.activeSpaceId]);
  return k === 'drawing-2d' || k === 'sheet-template';
};

/** Whether the open Space can show 3D tiles. */
const has3d = (s: Pick<AppState, 'spaces' | 'activeSpaceId'>): boolean =>
  itemHas3D(itemKindOfSpace(s.spaces[s.activeSpaceId]));

/** Whether the open Space is an object editor (`Space.object` set). */
export const objectEditorOpen = (s: Partial<Pick<AppState, 'spaces' | 'activeSpaceId'>>): boolean =>
  !!s.activeSpaceId && !!s.spaces?.[s.activeSpaceId]?.object;

/** The item the live 2D tile shows: the shared viewpoint (the active view, else the active storey's plan). */
export const shared2dItem = (
  s: Pick<AppState, 'spaces' | 'activeSpaceId' | 'activeViewId' | 'activeLevelId' | 'model'> &
    Partial<Pick<AppState, 'objectSketchPlane'>>,
): TileItem => {
  if (flatItemOpen(s)) return { kind: 'drawing2d', refId: s.activeViewId ?? s.activeSpaceId };
  const v = s.activeViewId ? viewOf(s, s.activeViewId) : undefined;
  if (v && (v.kind === 'section' || v.kind === 'elevation')) return { kind: 'cut', refId: v.id };
  if (v) return { kind: 'plan', refId: v.id };
  // An object editor's live tile looks along the shared sketch plane.
  const plane = objectEditorOpen(s) ? s.objectSketchPlane : undefined;
  return { kind: 'plan', refId: null, levelId: s.activeLevelId, ...(plane && plane !== 'top' ? { plane } : {}) };
};

/**
 * The sketch plane a 2D tile of an object editor looks along: the live tile
 * (and a canvas outside any tile) the shared `objectSketchPlane`, any other
 * plan tile its own (`TileItem.plane`). Top everywhere outside an object
 * editor.
 */
export const tileSketchPlane = (
  s: Pick<AppState, 'tiles'> & Partial<Pick<AppState, 'spaces' | 'activeSpaceId' | 'objectSketchPlane'>>,
  tileId: string | null,
): SketchPlane => {
  if (!objectEditorOpen(s)) return 'top';
  const t = tileId ? s.tiles.tiles[tileId] : undefined;
  if (!t || primaryTile(s.tiles, '2d') === tileId) return s.objectSketchPlane ?? 'top';
  return t.item.kind === 'plan' ? t.item.plane ?? 'top' : 'top';
};

/**
 * Whether a 2D tile takes plan input (draw / place tools and the plan-XY
 * transforms): every tile outside an object editor, and an object editor's
 * Top tile. Its Front / Side / Left tiles show the object in elevation, where
 * a plan point would land in the wrong plane.
 */
export const planInputTile = (
  s: Pick<AppState, 'tiles'> & Partial<Pick<AppState, 'spaces' | 'activeSpaceId' | 'objectSketchPlane'>>,
  tileId: string | null,
): boolean => tileSketchPlane(s, tileId) === 'top';

/**
 * Whether the tile in hand is an object editor elevation, so a plan-XY
 * transform (move, rotate, mirror, push/pull, split) must not start.
 */
export const planInputBlocked = (
  s: Partial<Pick<AppState, 'spaces' | 'activeSpaceId' | 'objectSketchPlane' | 'tiles'>>,
): boolean => {
  if (!objectEditorOpen(s) || (s.objectSketchPlane ?? 'top') === 'top') return false;
  // `objectSketchPlane` is the plane of the last focused 2D tile: with a 3D
  // tile in hand, a plan-XY transform picked there is fine.
  const f = s.tiles?.tiles[s.tiles.focusedTileId];
  return !f || canvasOf(f.item.kind) === '2d';
};

/**
 * The 2D tile that carries the plan tool HUDs (typed X/Y entry and the like):
 * the live 2D tile, except in an object editor whose live 2D tile is an
 * elevation, where it is the most recently used Top tile (none: null), so a
 * typed plan delta is never offered inside an elevation.
 */
export const planHudTile = (
  s: Pick<AppState, 'tiles'> & Partial<Pick<AppState, 'spaces' | 'activeSpaceId' | 'objectSketchPlane'>>,
): string | null => {
  const live = primaryTile(s.tiles, '2d');
  if (!objectEditorOpen(s) || planInputTile(s, live)) return live;
  const top = Object.values(s.tiles.tiles)
    .filter((t) => canvasOf(t.item.kind) === '2d' && t.id !== live && planInputTile(s, t.id))
    .sort((a, b) => b.at - a.at)[0];
  return top ? top.id : null;
};

/** The status-bar prompt and notice for plan input refused in an elevation tile. */
export const PLAN_INPUT_HINT = 'Draw in the Top view';
export const PLAN_TRANSFORM_NOTICE = 'Move, rotate and mirror in the Top view';

/**
 * Guard for the start of a plan-XY transform: true (and a notice) when the
 * tile in hand is an object editor elevation, so the caller does not start.
 */
export const planTransformRefused = (
  s: Partial<Pick<AppState, 'spaces' | 'activeSpaceId' | 'objectSketchPlane' | 'tiles'>> & Pick<AppState, 'setNotice'>,
): boolean => {
  if (!planInputBlocked(s)) return false;
  s.setNotice(PLAN_TRANSFORM_NOTICE);
  return true;
};

/**
 * The view and storey a plan, cut or 2D drawing item names (null where it
 * names none, or names one that is gone). A 2D drawing item names one of the
 * drawing's own views, or the drawing itself (no view).
 */
const itemViewpoint = (
  s: Pick<AppState, 'model'> & Partial<Pick<AppState, 'spaces' | 'spaceOrder' | 'activeSpaceId' | 'inactiveSpaceData'>>,
  item: TileItem,
): { viewId: Id | null; levelId: Id | null } => {
  // Views from the model's one list (v115), storeys from the open Space.
  const m = s.model;
  const v = item.refId ? viewOf(s, item.refId) : undefined;
  // A 2D drawing tile shows a view of the open drawing only; a plan tile, a model view.
  const ofItem = item.kind === 'drawing2d' ? v?.itemId === s.activeSpaceId : !v?.itemId;
  const fits =
    !!v && ofItem && (item.kind === 'cut' ? v.kind === 'section' || v.kind === 'elevation' : v.kind === 'plan');
  const own = item.levelId && m.levels[item.levelId] ? item.levelId : null;
  if (!fits) return { viewId: null, levelId: own };
  const lv = v!.kind === 'plan' && v!.levelId && m.levels[v!.levelId] ? v!.levelId : own;
  return { viewId: v!.id, levelId: lv };
};

/** Whether a 2D tile item keeps a viewpoint of its own: a plan, a cut, a 2D drawing. */
const ownsViewpoint = (item: TileItem): boolean => item.kind === 'plan' || item.kind === 'cut' || item.kind === 'drawing2d';

/** What a 2D model tile draws (S6): its storey and view, and whether it is the live tile. */
export interface TileViewpoint {
  levelId: Id;
  viewId: Id | null;
  /** The live 2D tile (or no tile): it draws the shared viewpoint and takes the tools. */
  live: boolean;
}

/**
 * The viewpoint a 2D tile draws. The live tile and a canvas outside any tile
 * draw the shared viewpoint; another plan, cut or 2D drawing tile draws its
 * own (its storey falls back to the shared one when it names none).
 */
export const tileViewpoint = (
  s: Pick<AppState, 'tiles' | 'model' | 'activeLevelId' | 'activeViewId'>,
  tileId: string | null,
): TileViewpoint => {
  const t = tileId ? s.tiles.tiles[tileId] : undefined;
  if (!t || !ownsViewpoint(t.item) || primaryTile(s.tiles, '2d') === tileId)
    return { levelId: s.activeLevelId, viewId: s.activeViewId, live: true };
  const vp = itemViewpoint(s, t.item);
  return { levelId: vp.levelId ?? s.activeLevelId, viewId: vp.viewId, live: false };
};

/**
 * A 2D tile that is not live keeps its own item, mended when its view or
 * storey is gone. A 2D drawing tile keeps one of the open drawing's views,
 * else shows the plain drawing.
 */
const own2dItem = (s: Pick<AppState, 'model' | 'activeLevelId' | 'activeSpaceId'>, item: TileItem): TileItem => {
  if (item.kind === 'drawing2d') {
    if (item.refId === s.activeSpaceId || itemViewpoint(s, item).viewId) return item;
    return { kind: 'drawing2d', refId: s.activeSpaceId };
  }
  if (item.kind !== 'plan' && item.kind !== 'cut') return item;
  const vp = itemViewpoint(s, item);
  if (item.refId && vp.viewId) return item;
  const levelId = vp.levelId ?? s.activeLevelId;
  if (item.kind === 'plan' && !item.refId && item.levelId === levelId) return item;
  // A mended storey plan keeps the sketch plane it looks along (object editors).
  return { kind: 'plan', refId: null, levelId, ...(item.kind === 'plan' && item.plane ? { plane: item.plane } : {}) };
};

/**
 * The item a sheet or document tile turns back into when its sheet closes:
 * the plan, cut or 3D view it showed before (`Tile.back`, mended when its
 * view or storey is gone; a 3D view only while the open Space shows 3D),
 * else the shared viewpoint. A stair editor that took over a sheet or a
 * document gives that back while it still exists.
 */
export const backItem = (
  s: Pick<AppState, 'spaces' | 'activeSpaceId' | 'activeViewId' | 'activeLevelId' | 'model'>,
  t: Tile | undefined,
): TileItem => {
  if (t?.back && (canvasOf(t.back.kind) === 'sheet' || canvasOf(t.back.kind) === 'doc')) {
    return itemExists(s, t.back) ? t.back : shared2dItem(s);
  }
  if (!t?.back || flatItemOpen(s)) return shared2dItem(s);
  if (t.back.kind === '3d') return has3d(s) ? own3dItem(s, t.back) : shared2dItem(s);
  return own2dItem(s, t.back);
};

/** A 3D tile that is not live keeps its own 3D view while it exists. */
const own3dItem = (s: Pick<AppState, 'model'>, item: TileItem): TileItem =>
  !item.refId || viewOf(s, item.refId)?.kind === '3d' ? item : { kind: '3d', refId: null };

/**
 * The shared view state a tile action asks for (S6): when the live 2D or 3D
 * tile changed (focus moved, or the tile menu gave it another viewpoint), its
 * viewpoint goes into `activeViewId` / `activeLevelId` / `activeView3dId`,
 * the way the tile menu moves a viewpoint (the view settings stay, K-20).
 * Null when nothing needs to change.
 */
const mirrorPatch = (s: AppState, prev: AppState): Partial<AppState> | null => {
  const patch: Partial<AppState> = {};
  const changed = (canvas: '2d' | '3d'): Tile | null => {
    const id = primaryTile(s.tiles, canvas);
    const t = id ? s.tiles.tiles[id] : undefined;
    if (!t) return null;
    const before = prev.tiles.tiles[t.id];
    return primaryTile(prev.tiles, canvas) !== t.id || !before || !sameItem(before.item, t.item) ? t : null;
  };
  const t2 = changed('2d');
  if (t2) mirror2d(s, t2.item, patch, t2.back);
  const t3 = has3d(s) ? changed('3d') : null;
  if (t3) mirror3d(s, t3.item, patch);
  return Object.keys(patch).length ? patch : null;
};

/**
 * The scale to restore when the shared viewpoint shows `viewId` again: the
 * linked view's own scale while the working scale is the plain storey's
 * browser default (null), as `linkView` does when the linked view reopens
 * (D9 A). Null when nothing needs restoring.
 */
export const linkedViewScale = (
  s: Pick<AppState, 'model' | 'settingsViewId' | 'workingScale'>,
  viewId: Id,
): number | null => {
  if (s.workingScale !== null || viewId !== s.settingsViewId) return null;
  const view = viewOf(s, viewId);
  return view ? workingFromView(view, s.model).scale : null;
};

/**
 * Write a plan, cut or 2D drawing tile's viewpoint into `patch` as the shared 2D viewpoint
 * (see `mirrorPatch`). A cut names no storey of its own, so it takes the
 * storey of the plan the tile showed before it (`back`, the plan Escape
 * returns to); with no such plan the shared storey stays as it is.
 */
const mirror2d = (s: AppState, item: TileItem, patch: Partial<AppState>, back?: TileItem): void => {
  if (!ownsViewpoint(item)) return;
  const own = itemViewpoint(s, item);
  const vp =
    item.kind === 'cut' && !own.levelId && back?.kind === 'plan'
      ? { ...own, levelId: itemViewpoint(s, back).levelId }
      : own;
  if (vp.viewId !== s.activeViewId) {
    // As `setActiveView` with the settings kept: leaving a view leaves its
    // reveal mode, and a plain storey takes the browser's scale (D9 A).
    patch.activeViewId = vp.viewId;
    patch.revealHiddenInView = false;
    if (!vp.viewId) patch.workingScale = null;
  }
  if (vp.viewId) {
    // Back on the linked view from a plain storey: its scale applies again.
    const scale = linkedViewScale(s, vp.viewId);
    if (scale !== null) patch.workingScale = scale;
  }
  if (vp.levelId && vp.levelId !== s.activeLevelId) patch.activeLevelId = vp.levelId;
  // An object editor's tools work on the sketch plane of the tile in hand.
  if (objectEditorOpen(s)) {
    const plane: SketchPlane = item.kind === 'plan' ? item.plane ?? 'top' : 'top';
    if (plane !== s.objectSketchPlane) patch.objectSketchPlane = plane;
  }
};

/** Write a 3D tile's view into `patch` as the shared 3D view. */
const mirror3d = (s: AppState, item: TileItem, patch: Partial<AppState>): void => {
  const ref = item.refId && viewOf(s, item.refId)?.kind === '3d' ? item.refId : null;
  if (ref !== s.activeView3dId) patch.activeView3dId = ref;
};

/**
 * Whether a sheet, issue set or stair a tile item names exists (an Issue record
 * is taken on trust: the ledger may still be loading, and its viewer says so).
 */
const itemExists = (s: Pick<AppState, 'model'>, item: TileItem): boolean => {
  if (item.kind === 'sheet') return !!(item.refId && s.model.sheets[item.refId]);
  if (item.kind === 'issueSet') return !!(item.refId && s.model.issueSets[item.refId]);
  if (item.kind === 'issue') return !!item.refId;
  if (item.kind === 'stair') return !!(item.refId && s.model.stairs?.[item.refId]);
  if (item.kind === 'schedule') return !!(item.refId && s.model.schedules?.[item.refId]);
  return true;
};

/** The item a 3D tile shows: the applied 3D view, else the plain model. */
export const shared3dItem = (s: Pick<AppState, 'activeView3dId'>): TileItem => ({
  kind: '3d',
  refId: s.activeView3dId,
});

/** Every model selection field reset; the sheet drawing selection and the rail item are kept. */
const modelSelectionCleared = (): Partial<AppState> => {
  const { selectedDrawing: _d, railItem: _r, ...rest } = clearedSelection();
  return rest;
};

/**
 * The patch for a new tile layout: the layout, its classic name, and the
 * sheet that follows the focused tile.
 */
export const tilesPatch = (
  s: Pick<AppState, 'model' | 'activeSheetId' | 'selectedDrawing'> &
    Partial<Pick<AppState, 'sheetPlaceArm' | 'sheetTool' | 'sheetBoundaryOp' | 'draw'>>,
  layout: TileLayout,
): Partial<AppState> => {
  const f = layout.tiles[layout.focusedTileId];
  const sheet = f && f.item.kind === 'sheet' && f.item.refId && s.model.sheets[f.item.refId] ? f.item.refId : null;
  return {
    tiles: layout,
    viewportLayout: classifyLayout(layout),
    ...(sheet !== s.activeSheetId ? { activeSheetId: sheet } : {}),
    // Focus entering a sheet drops the model selection, so Properties shows the
    // sheet; the drawing selection and the rail item stay as they are.
    ...(sheet && sheet !== s.activeSheetId ? modelSelectionCleared() : {}),
    // A drawing selection belongs to the sheet it was made on.
    ...(s.selectedDrawing && s.selectedDrawing.sheetId !== sheet ? { selectedDrawing: null } : {}),
    // An armed sheet gesture belongs to the sheet in hand: focus leaving that
    // sheet disarms it, so Esc in the other tile has nothing left to cancel and
    // the click that brings focus back places nothing.
    ...(s.sheetPlaceArm && (sheet === null || sheet !== s.activeSheetId) ? { sheetPlaceArm: null } : {}),
    ...(s.sheetTool && s.sheetTool.sheetId !== sheet ? { sheetTool: null } : {}),
    ...(s.sheetBoundaryOp && s.sheetBoundaryOp.sheetId !== sheet ? { sheetBoundaryOp: null } : {}),
    // A drawing's crop-area draw is drawn on its sheet: it goes the same way.
    ...(s.draw?.regionTarget?.kind === 'drawingCrop' && s.draw.regionTarget.sheetId !== sheet ? { draw: null } : {}),
  };
};

/**
 * The four views an object editor opens on (Dev Notes 37a4cc11): Top (plan),
 * Front, Left (seen from -X, world +Y to the left) and 3D, in a 2x2 grid with
 * Top focused. Right (the 'side' plane) stays one Views pick away.
 */
export const objectEditorTiles = (): TileLayout =>
  quadLayout(
    [newTileId(), newTileId(), newTileId(), newTileId()],
    [
      { kind: 'plan', refId: null },
      { kind: 'plan', refId: null, plane: 'front' },
      { kind: 'plan', refId: null, plane: 'left' },
      { kind: '3d', refId: null },
    ],
  );

/** The tiles a Space opens with when it has no parked working copy. */
export const defaultTilesFor = (
  space: Parameters<typeof itemKindOfSpace>[0],
  spaceId: Id,
  layout: ViewportLayout,
  fraction: SplitFraction = DEFAULT_SPLIT_FRACTION,
): TileLayout => {
  // An object editor opens on its four views, whatever the classic layout.
  if (space?.object) return objectEditorTiles();
  const kind = itemKindOfSpace(space);
  const flat = kind === 'drawing-2d' || kind === 'sheet-template';
  const item2d: TileItem = flat ? { kind: 'drawing2d', refId: spaceId } : { kind: 'plan', refId: null };
  const seed = singleLayout(newTileId(), item2d);
  return presetLayout(seed, layout, { newId: newTileId, item2d, canShow3D: itemHas3D(kind), fraction });
};

/** Rebuild the tiles for a classic layout (F2, F3, the splits) in the open Space. */
export const presetTilesFor = (s: AppState, layout: ViewportLayout): TileLayout =>
  presetLayout(s.tiles, layout, {
    newId: newTileId,
    item2d: shared2dItem(s),
    canShow3D: has3d(s),
    fraction: s.splitFraction,
  });

export const createTilesSlice: StoreSlice<TilesSlice> = (set, get) => {
  /** Apply a new layout (and the sheet focus that follows it). */
  const apply = (layout: TileLayout | null): boolean => {
    if (!layout) return false;
    const before = get();
    const prev = before.tiles;
    set((s) => tilesPatch(s, layout));
    // The store subscription has mirrored the live tile into the shared view
    // state by now. A tile action that left the linked view (Esc back to the
    // plan, the tile menu, a focus change) unlinks it as the storey chooser
    // does, so no badge or drift names a view no tile shows. `setActiveView`
    // from elsewhere keeps its own rules (a plain storey stays linked, D9 A).
    const unlink = leftViewUnlinked(before, get());
    if (unlink) set(unlink);
    // A 2D camera still parked for a tile belongs to the item it showed;
    // another coordinate space (plan to cut, one cut to another) frames anew.
    const cams = get().pendingTileCameras;
    for (const id of Object.keys(cams)) {
      const was = prev.tiles[id];
      const now = layout.tiles[id];
      if (cams[id].camera && was && now && itemCoordSpace(was.item) !== itemCoordSpace(now.item)) {
        get().clearTileCamera(id, 'camera');
      }
      // A parked page pan/zoom belongs to the sheet the tile showed.
      if (cams[id]?.paper && was && now && (now.item.kind !== 'sheet' || now.item.refId !== was.item.refId)) {
        get().clearTileCamera(id, 'paper');
      }
    }
    return true;
  };

  return {
    tiles: defaultTilesFor(undefined, '', '2d'),
    hoveredTileId: null,
    pendingTileCameras: {},
    lastSplitTileId: null,

    focusTile: (id) => {
      const l = get().tiles;
      if (!l.tiles[id] || l.focusedTileId === id) return;
      apply(focusTilePure(l, id));
    },

    splitTile: (id, side) => {
      const tileId = newTileId();
      const src = get().tiles.tiles[id];
      if (!apply(splitTilePure(get().tiles, id, side, tileId))) return null;
      // The new tile opens where the source tile looks: its camera parks for
      // the new canvas (CameraSync / CameraSync3D apply it on mount).
      // Only within one coordinate space: a cut's camera stands in section
      // coordinates, which mean nothing to a plan.
      const nt = get().tiles.tiles[tileId];
      const same = !!src && !!nt && itemCoordSpace(src.item) === itemCoordSpace(nt.item);
      const canvas = src && same ? canvasOf(src.item.kind) : null;
      const camera = canvas === '2d' ? captureCamera(id) : null;
      const camera3d = canvas === '3d' ? captureCamera3d(id) : null;
      const parked: TileCameras | null = camera ? { camera } : camera3d ? { camera3d } : null;
      set({
        lastSplitTileId: tileId,
        ...(parked ? { pendingTileCameras: { ...get().pendingTileCameras, [tileId]: parked } } : {}),
      });
      return tileId;
    },

    closeTile: (id) => {
      apply(closeTilePure(get().tiles, id));
      const cams = get().pendingTileCameras;
      if (cams[id]) {
        const next = { ...cams };
        delete next[id];
        set({ pendingTileCameras: next });
      }
    },

    closeOtherTiles: (id) => {
      apply(closeOthersPure(get().tiles, id ?? get().tiles.focusedTileId));
    },

    showInTile: (id, item) => {
      const s = get();
      if (!s.tiles.tiles[id]) return;
      if (canvasOf(item.kind) === '3d' && !has3d(s)) return;
      if (!itemExists(s, item)) return;
      apply(setTileItem(s.tiles, id, item));
    },

    openBeside: (item) => {
      const s = get();
      if (canvasOf(item.kind) === '3d' && !has3d(s)) return null;
      if (!itemExists(s, item)) return null;
      const l = s.tiles;
      const tileId = newTileId();
      // Beside the plan in hand: to its right while it has the work area to
      // itself, under it once the area is split.
      const from = primaryTile(l, '2d') ?? l.focusedTileId;
      const split = splitTilePure(l, from, l.tree.t === 'leaf' ? 'right' : 'down', tileId, item);
      // The tile exists for this item: closing the item closes it (`Tile.beside`).
      const next = split && { ...split, tiles: { ...split.tiles, [tileId]: { ...split.tiles[tileId], beside: true as const } } };
      // `lastSplitTileId` stays as it is: the new tile has its item, so no viewpoint menu opens.
      return apply(next) ? tileId : null;
    },

    routeOpen: (item) => {
      const s = get();
      if (canvasOf(item.kind) === '3d' && !has3d(s)) return null;
      if (!itemExists(s, item)) return null;
      const { layout, tileId } = routeOpenPure(s.tiles, item);
      apply(layout);
      return tileId;
    },

    setTileSizes: (path, sizes) => {
      const l = get().tiles;
      const next = setSplitSizes(l, path, sizes);
      if (next === l) return;
      set({ tiles: next });
      // A two-tile layout keeps the classic divider position in step, so
      // F2/F3 and the splits come back at the same share (persisted).
      if (path.length === 0 && next.tree.t === 'split' && next.tree.kids.length === 2) {
        get().setSplitFraction(next.tree.dir === 'row' ? 'v' : 'h', next.tree.sizes[0]);
      }
    },

    applyTileLayout: (raw, cameras) => {
      const layout = validLayout(raw);
      if (!layout) return false;
      apply(layout);
      if (cameras) {
        const keep: Record<string, TileCameras> = {};
        for (const [id, c] of Object.entries(cameras)) {
          if (!layout.tiles[id] || !c) continue;
          // A page pan/zoom only means something to a sheet tile, and only when readable.
          const { paper, ...rest } = c;
          const page = layout.tiles[id].item.kind === 'sheet' ? validPaperView(paper) : null;
          const cams: TileCameras = page ? { ...rest, paper: page } : rest;
          if (cams.camera || cams.camera3d || cams.paper) keep[id] = cams;
        }
        set({ pendingTileCameras: keep });
      }
      return true;
    },

    setHoveredTile: (id) => {
      if (get().hoveredTileId !== id) set({ hoveredTileId: id });
    },

    parkTilePaper: (id, paper) => {
      const tile = get().tiles.tiles[id];
      if (!tile || tile.item.kind !== 'sheet') return;
      const page = validPaperView(paper);
      if (!page) return;
      const cams = get().pendingTileCameras;
      set({ pendingTileCameras: { ...cams, [id]: { ...cams[id], paper: page } } });
    },

    clearTileCamera: (id, which) => {
      const cur = get().pendingTileCameras[id];
      if (!cur?.[which]) return;
      const rest = { ...cur };
      delete rest[which];
      const next = { ...get().pendingTileCameras };
      if (rest.camera || rest.camera3d || rest.paper) next[id] = rest;
      else delete next[id];
      set({ pendingTileCameras: next });
    },
  };
};

/**
 * Keep the tiles and the shared view state in step after any store change
 * (run by the subscription at the end of store.ts; returns the patch, or null
 * when nothing needs to change).
 *
 * When the change itself set the tiles (a tile action, a Space switch, a
 * restored session) and the live 2D or 3D tile now shows another viewpoint,
 * that viewpoint goes into the shared state (S6: focus mirrors). Otherwise
 * opening routes (K-20):
 *
 * - a sheet becoming active goes to the tile showing it, else the last sheet
 *   tile, else the focused tile;
 * - the sheet closing under a focused sheet tile (another storey, a group, a
 *   selection from the Navigator) sends focus to the plan the same way;
 * - a newly active 2D view, storey, group or terrain, and a newly applied 3D
 *   view, go to the tile showing it, else the tile of its kind in hand or
 *   used last (`routeTarget`).
 *
 * Then the live tile of each canvas takes the shared viewpoint; the other
 * plan, cut and 3D tiles keep their own (mended when their view or storey is
 * gone). Sheet tiles whose sheet is gone, issue set tiles whose set is gone
 * (S9), stair editor tiles whose stair is gone, and 3D tiles in a Space
 * without 3D, turn into the plan. A 2D drawing's tiles keep their own view
 * the same way (no storeys).
 */
export const reconcileTiles = (s: AppState, prev: AppState): Partial<AppState> | null => {
  let l = s.tiles;
  const explicit = s.tiles !== prev.tiles;
  const item2d = shared2dItem(s);
  const item3d = shared3dItem(s);
  const threeOk = has3d(s);
  const flat = flatItemOpen(s);
  const objEd = objectEditorOpen(s);

  if (explicit) {
    const mirror = mirrorPatch(s, prev);
    if (mirror) return mirror;
  }

  /**
   * Route an item unless the focused tile, or the live tile of the item's
   * canvas, already shows it. The live tile case is the shared state catching
   * up with a handover (a tile action moved the live 2D tile to another plan
   * tile and `mirrorPatch` wrote its storey): nothing new was opened, so
   * focus stays on the tile the user changed.
   */
  const route = (item: TileItem) => {
    const t = routeTarget(l, item);
    if (!sameItem(l.tiles[t].item, item)) {
      l = routeOpenPure(l, item).layout;
      return;
    }
    if (t === l.focusedTileId || t === primaryTile(l, canvasOf(item.kind))) return;
    l = routeOpenPure(l, item).layout;
  };

  if (!explicit) {
    const f = l.tiles[l.focusedTileId];
    if (s.activeSheetId && s.model.sheets[s.activeSheetId]) {
      const want: TileItem = { kind: 'sheet', refId: s.activeSheetId };
      if (!f || !sameItem(f.item, want)) l = routeOpenPure(l, want).layout;
    } else if (!s.activeSheetId && prev.activeSheetId && f && f.item.kind === 'sheet') {
      l = routeOpenPure(l, item2d).layout;
    } else {
      const opened2d =
        (s.activeViewId && s.activeViewId !== prev.activeViewId) ||
        (!s.activeViewId && s.activeLevelId !== prev.activeLevelId) ||
        (s.activeGroupId && s.activeGroupId !== prev.activeGroupId) ||
        (s.activeTerrainId && s.activeTerrainId !== prev.activeTerrainId);
      const opened3d = s.activeView3dId && s.activeView3dId !== prev.activeView3dId;
      // A 2D drawing's tiles each keep their own view, so a view opened there
      // goes to the tile showing it, as in the model.
      if (opened2d) route(item2d);
      else if (opened3d && threeOk) route(item3d);
    }
  }

  // Bring every tile's item in step with what it can show (no stamp: nothing new opened).
  const live2 = primaryTile(l, '2d');
  const live3 = primaryTile(l, '3d');
  // Routing can hand the live tile of a canvas to another tile without any
  // tile action (the focused plan tile turned into a sheet, so the plan tile
  // used before it speaks for the plan now). That tile keeps its own
  // viewpoint, and the shared state follows it, as a focus change does.
  const handover: Partial<AppState> = {};
  let keep2: string | null = null;
  let keep3: string | null = null;
  if (!explicit) {
    const t2 = live2 ? l.tiles[live2] : undefined;
    if (t2 && live2 !== primaryTile(s.tiles, '2d') && ownsViewpoint(t2.item) && !sameItem(t2.item, item2d)) {
      keep2 = t2.id;
      mirror2d(s, own2dItem(s, t2.item), handover, t2.back);
    }
    const t3 = threeOk && live3 ? l.tiles[live3] : undefined;
    if (t3 && live3 !== primaryTile(s.tiles, '3d') && !sameItem(t3.item, item3d)) {
      keep3 = t3.id;
      mirror3d(s, own3dItem(s, t3.item), handover);
    }
  }
  let tiles = l.tiles;
  for (const t of Object.values(l.tiles)) {
    const c = canvasOf(t.item.kind);
    let want: TileItem = t.item;
    // A 2D drawing's tiles each keep their own view, as plan tiles do; a
    // drawing tile left over in the model (or a plan tile in a drawing)
    // takes the shared viewpoint.
    if (c === '2d') {
      want =
        (t.id === live2 && t.id !== keep2) || (t.item.kind === 'drawing2d') !== flat ? item2d : own2dItem(s, t.item);
      // A sketch plane only means something in an object editor.
      if (want.plane && !objEd) {
        const { plane: _p, ...rest } = want;
        want = rest;
      }
    }
    else if (c === '3d') want = !threeOk ? item2d : t.id === live3 && t.id !== keep3 ? item3d : own3dItem(s, t.item);
    else if ((c === 'sheet' || c === 'doc') && !itemExists(s, t.item)) want = backItem(s, t);
    if (!sameItem(want, t.item) || want.levelId !== t.item.levelId || want.plane !== t.item.plane) {
      if (tiles === l.tiles) tiles = { ...l.tiles };
      const next: Tile = { ...t, item: want };
      // A plan tile the shared view turns into a cut remembers the plan (see
      // `Tile.back`); a tile back on a plan has nothing to go back to.
      if (want.kind === 'cut' && t.item.kind === 'plan') next.back = { ...t.item };
      else if (want.kind === 'plan' && t.item.kind === 'cut') delete next.back;
      // A tile opened for an item that is gone is a tile like any other.
      if (want.kind !== t.item.kind) delete next.beside;
      tiles[t.id] = next;
    }
  }
  if (tiles !== l.tiles) l = { ...l, tiles };

  // The stair editor took over the windows and its stair is gone (undo past its
  // creation, a load): the windows it took over come back, as on a close.
  const back = s.stairEditorBack;
  if (back && !Object.values(l.tiles).some((t) => t.item.kind === 'stair')) {
    const restore = back.spaceId === s.activeSpaceId ? tilesPatch(s, back.layout) : {};
    return { ...restore, stairEditorBack: null };
  }

  if (l === s.tiles) {
    // Tiles unchanged: only a sheet that is gone, or a sheet focus written
    // apart from the tiles (and what belongs to that sheet), needs fixing.
    const { tiles: _t, viewportLayout: _v, ...rest } = tilesPatch(s, l);
    return Object.keys(rest).length ? rest : null;
  }
  return { ...tilesPatch(s, l), ...handover };
};
