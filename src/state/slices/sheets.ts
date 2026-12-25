/**
 * Sheets / views slice (P4-T5, P4a-T1). Views + sheets are model data
 * (undoable); `activeViewId` / `activeSheetId` are transient view state.
 * Activating a `plan` view also sets the active level (P4-T3), so switching a
 * view swaps level + scale together. Per-view graphic overrides (P4a) write into
 * `View.overrides.byEntity`, which `resolveAppearance` reads.
 */
import {
  makeId,
  PAPER_SIZES_MM,
  fitDrawing,
  releaseAligned,
  drawingCenter,
  drawingTakesCrop,
  frameEditOf,
  movedPictureRing,
  ringFrame,
  offsetBoundaryEdge,
  offsetBoundaryVertex,
  boundaryEdgeOutwardNormal,
  type Id,
  type ViewKind,
  type PaperSize,
  type AttrDelta,
  type View,
  type SceneModel,
  resolveViewSettings,
  ownViewSettings,
  effectiveHiddenLayers,
  hiddenLayerMap,
  effectiveLayerPresetId,
  workingSettings,
  workingFromView,
  nextSheetNumber,
  nextDrawingNumber,
  removeViews,
  effectiveSheetSize,
  freeDrawingRect,
  docOps,
  drawingFrameRect,
  itemKindOfSpace,
  viewOf,
  hostModelOf,
  viewResolveModelOf,
} from '@core/index';
import { getHiddenDxfLayers, setHiddenDxfLayersImperative } from '@state/dxf/dxfDrawings';
import { useDisplayPrefs } from '@state/displayPrefs';
import { driftOf, settingsViewOf, workingPatchFromView } from '@state/workingCopy';
import type { AppState, PaletteState } from '../store';
import type { StoreGet, StoreSet, StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { backItem, linkedViewScale, tilesPatch } from './tiles';
import { commitOnHost, commitView } from './hostCommit';

/**
 * The name a new sheet gets: the first free 'Sheet n' among the sheets' names
 * (a count of sheets repeats a name once one was deleted or renamed).
 */
export const newSheetName = (sheets: Record<string, { name: string }>): string => {
  const used = new Set(Object.values(sheets).map((x) => x.name));
  let n = 1;
  while (used.has(`Sheet ${n}`)) n += 1;
  return `Sheet ${n}`;
};

/**
 * True when the open palette acts on a drawing (or one of its boundary
 * handles) other than `viewportId`. Such a palette closes when the selection
 * or the rail moves on: it would act on a drawing no longer picked.
 */
export const staleDrawingPalette = (p: PaletteState | null, viewportId: Id | null): boolean =>
  !!p &&
  (p.target.kind === 'drawing' || p.target.kind === 'drawingEdge' || p.target.kind === 'drawingVertex') &&
  p.target.id !== viewportId;

/** The notice when a view is placed on a sheet that already shows it. */
export const ALREADY_ON_SHEET_NOTICE = 'Already on this sheet';

/**
 * True when the sheet already has a drawing of the view (a 2D drawing lined
 * up with it does not count). One rule for the Place view picker, the
 * Navigator's Place on open sheet, a drop and `addDrawing` itself.
 */
export const sheetShowsView = (sheet: Pick<SceneModel['sheets'][string], 'viewports'> | undefined, viewId: Id): boolean =>
  !!sheet && Object.values(sheet.viewports).some((vp) => !vp.itemId && vp.viewId === viewId);
import { setTileItem } from '@state/tileLayout';

/**
 * A 3D view's display settings as one bundle. Every tile draws through the
 * shared working copy (S7, M9 B), S6's tiles with their own viewpoints too;
 * this bundle is kept for tiles with settings of their own (later, K-20).
 */
export interface Pane3D {
  hiddenLayerIds: Record<Id, boolean>;
  renovationFilterId: Id | null;
  style3dId: Id | null;
}

/** Materialize a view's resolved settings (DM-72) as the 3D pane bundle. */
export const pane3dFromView = (view: View, m: SceneModel): Pane3D => {
  const resolved = resolveViewSettings(view, m);
  return { hiddenLayerIds: hiddenLayerMap(resolved), renovationFilterId: resolved.renovationFilterId, style3dId: resolved.style3dId };
};

type SheetsSlice = Pick<
  AppState,
  | 'activeViewId'
  | 'activeView3dId'
  | 'pendingCamera2d'
  | 'pendingCamera3d'
  | 'activeSheetId'
  | 'setActiveView'
  | 'setActiveView3d'
  | 'setActiveSheet'
  | 'addView'
  | 'addRoofPlanView'
  | 'addPartsPlanView'
  | 'saveCurrentView'
  | 'saveCurrentView3d'
  | 'toggleViewLayer'
  | 'toggleViewDxfLayer'
  | 'renameView'
  | 'setViewLevel'
  | 'setViewRenovationFilter'
  | 'setViewStyle3d'
  | 'updateView'
  | 'deleteView'
  | 'addSheet'
  | 'renameSheet'
  | 'setSheetSize'
  | 'setSheetMaster'
  | 'deleteSheet'
  | 'addViewport'
  | 'addDrawing'
  | 'moveViewport'
  | 'removeViewport'
  | 'setViewportClip'
  | 'moveFrameHandle'
  | 'selectedDrawing'
  | 'selectDrawing'
  | 'sheetTool'
  | 'startSheetTool'
  | 'cancelSheetTool'
  | 'sheetBoundaryOp'
  | 'startSheetBoundaryOp'
  | 'setSheetBoundaryOpValue'
  | 'beginSheetBoundaryOpKeyboard'
  | 'commitSheetBoundaryOp'
  | 'cancelSheetBoundaryOp'
  | 'setTitleBlock'
  | 'setViewOverride'
  | 'revealHiddenInView'
  | 'toggleRevealHidden'
  | 'hideSelectionInView'
  | 'unhideEntityInView'
  | 'unhideAllInView'
>;

/**
 * Open a view's settings for every tile (M9 B): its stored settings become
 * the working copy, and the tiles link to it. Temporary changes to the view
 * linked before are dropped without a prompt, with a notice (OQ-22 A).
 * Opening the linked view again keeps its working copy (opening is
 * idempotent, UI-18).
 */
/**
 * A name for a new view no other view carries: `base` itself when free, else
 * `base 2`, `base 3`, ... A count-based name repeats after a delete.
 */
export const freshViewName = (m: SceneModel, base: string): string => {
  const taken = new Set(Object.values(m.views).map((v) => v.name));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
};

/** The default name base of a new view: a plan after its storey, else its kind. */
const viewNameBase = (m: SceneModel, kind: ViewKind, levelId: Id | undefined): string => {
  if (kind === 'plan') return (levelId && m.levels[levelId]?.name?.trim()) || 'Plan';
  if (kind === '3d') return 'View 3D';
  return `${kind[0].toUpperCase()}${kind.slice(1)}`;
};

/** The model a view's settings resolve against (its drawing's layers, the model's folders and presets). */
const resolveModelOf = (s: AppState, view: View): SceneModel => viewResolveModelOf(s, view) ?? s.model;

const linkView = (get: StoreGet, set: StoreSet, view: View): void => {
  const s = get();
  if (s.settingsViewId === view.id && viewOf(s, view.id)) {
    // Back from a plain storey: the view's scale applies again (D9 A).
    const scale = workingFromView(view, resolveModelOf(s, view)).scale;
    if (s.workingScale === null && scale !== null) set({ workingScale: scale });
    return;
  }
  const before = settingsViewOf(s);
  if (before && driftOf(s).length) s.setNotice(`Unsaved changes to ${before.name} dropped`);
  set(workingPatchFromView(view, resolveModelOf(s, view)));
  // DXF underlay layer visibility lives in a separate store; restore it too.
  setHiddenDxfLayersImperative(view.hiddenDxfLayers ?? {});
};

export const createSheetsSlice: StoreSlice<SheetsSlice> = (set, get, commit) => ({
  activeViewId: null,
  activeView3dId: null,
  // Session cameras restored from a loaded file, waiting for their canvas —
  // applied + cleared by CameraSync / CameraSync3D once mounted.
  pendingCamera2d: null,
  pendingCamera3d: null,
  revealHiddenInView: false,
  activeSheetId: null,

  setActiveView: (viewId, opts) => {
    if (viewId === null) {
      // Leaving the view also leaves its Show hidden elements mode (it ghosts
      // the active view's hidden elements, so it means nothing without one;
      // the status bar chip and the View settings card exit it too). A plain
      // storey keeps the browser's default scale (D9 A); the tiles stay
      // linked to the view whose settings they draw through.
      set({ activeViewId: null, revealHiddenInView: false, workingScale: null });
      return;
    }
    const view = viewOf(get(), viewId);
    if (!view) return;
    // A view opens where it lives (v115): a 2D drawing's view in its drawing,
    // a model view in the model; a view only the open item holds, in place.
    if (view.itemId) {
      if (get().activeSpaceId !== view.itemId && !get().openItem({ kind: 'drawing-2d', id: view.itemId })) return;
    } else if (!get().model.views[viewId]) get().ensureHostActive();
    // Activating a view restores what it captured: its level (P4-T3). The saved
    // camera is restored separately by `CameraSync` (the camera lives in the
    // r3f canvas, not the store). Activating a view is a navigation to model
    // space: it closes any open sheet (a sheet and a model context are never
    // both "where you are").
    set({
      activeViewId: viewId,
      activeSheetId: null,
      revealHiddenInView: false,
      ...(view.kind === 'plan' && view.levelId ? { activeLevelId: view.levelId } : {}),
    });
    // A tile's viewpoint menu moves the viewpoint only (K-20): the settings
    // stay, except that the linked view coming back from a plain storey takes
    // its own scale again (D9 A, as `linkView`).
    if (opts?.keepSettings) {
      const scale = linkedViewScale(get(), viewId);
      if (scale !== null) set({ workingScale: scale });
      return;
    }
    linkView(get, set, view);
  },

  // Capture the live viewport (camera passed in by the UI, plus the active level,
  // space, and layer visibility) as a new plan view, and make it active.
  saveCurrentView: (camera) => {
    const { activeLevelId, activeSpaceId, hiddenLayerIds, activeRenovationFilterId, workingScale, model } = get();
    // The scale the canvas draws at: the working scale, else (a plain storey)
    // the browser's display default, which the View settings card shows and sets.
    const scale = workingScale ?? useDisplayPrefs.getState().planScale;
    const hidden = Object.keys(hiddenLayerIds).filter((id) => hiddenLayerIds[id]);
    const layerPresetId = effectiveLayerPresetId(model, workingSettings(get()));
    const id = makeId('view');
    // In a 2D drawing the view joins the model's one view list (v115), naming
    // its drawing, and takes the drawing's name: its storey is an internal one
    // nobody named.
    const space = get().spaces?.[activeSpaceId];
    const inDrawing = itemKindOfSpace(space) === 'drawing-2d';
    const drawingName = inDrawing ? space?.name?.trim() : undefined;
    const n = freshViewName(inDrawing ? hostModelOf(get()) : model, drawingName || viewNameBase(model, 'plan', activeLevelId));
    const hiddenDxf = getHiddenDxfLayers();
    const write = (m: SceneModel) => {
      m.views[id] = {
        id,
        name: n,
        kind: 'plan',
        levelId: activeLevelId,
        scale,
        spaceId: activeSpaceId,
        ...(inDrawing ? { itemId: activeSpaceId } : {}),
        hiddenLayers: hidden,
        ...(layerPresetId ? { layerPresetId } : {}),
        hiddenDxfLayers: hiddenDxf,
        ...(camera ? { camera } : {}),
        ...(activeRenovationFilterId ? { renovationFilterId: activeRenovationFilterId } : {}),
        // The trace on screen goes with it (v72), so the new view shows no change.
        ...(get().workingTrace ? { trace: { ...get().workingTrace! } } : {}),
        // A plan view carries no 3D style (K-24).
      };
      return m;
    };
    if (inDrawing) commitOnHost(get, set, commit, 'view.save', write);
    else commit(write);
    // The new view holds the working copy as it is: link the tiles to it.
    set({ activeViewId: id, settingsViewId: id, workingScale: scale });
    return id;
  },

  // Show a 3D view in the 3D tiles: its saved `camera3d` is restored by
  // `CameraSync3D` (the camera lives in the r3f canvas, not the store), and,
  // like any view opened, its settings become the working copy every tile
  // draws through (M9 B). Null shows the plain model and keeps the settings.
  setActiveView3d: (viewId, opts) => {
    if (viewId === null) {
      set({ activeView3dId: null });
      return;
    }
    const view = viewOf(get(), viewId);
    if (!view) return;
    set({ activeView3dId: viewId });
    if (!opts?.keepSettings) linkView(get, set, view);
  },

  // Capture the live 3D tile (orbit camera passed in by the UI, plus the
  // working copy's layer / works status / style settings) as a new `3d` view,
  // and show it in the 3D tiles.
  saveCurrentView3d: (camera3d) => {
    const { hiddenLayerIds, activeRenovationFilterId: renoId, activeStyle3dId: styleId, activeSpaceId, model } = get();
    const hidden = Object.keys(hiddenLayerIds).filter((id) => hiddenLayerIds[id]);
    const layerPresetId = effectiveLayerPresetId(model, workingSettings(get()));
    const id = makeId('view');
    const n = freshViewName(model, viewNameBase(model, '3d', undefined));
    commit((m) => {
      m.views[id] = {
        id,
        name: n,
        kind: '3d',
        scale: 100,
        spaceId: activeSpaceId,
        hiddenLayers: hidden,
        ...(layerPresetId ? { layerPresetId } : {}),
        ...(camera3d ? { camera3d } : {}),
        ...(renoId ? { renovationFilterId: renoId } : {}),
        ...(styleId ? { style3dId: styleId } : {}),
      };
      return m;
    });
    get().setActiveView3d(id);
    return id;
  },

  // Assign / clear a view's renovation filter, reflecting immediately when the
  // tiles are linked to the view (the `toggleViewLayer` pattern).
  setViewRenovationFilter: (viewId, filterId) => {
    const view = viewOf(get(), viewId);
    if (!view) return;
    if (filterId && !resolveModelOf(get(), view).renovationFilters[filterId]) return;
    commitView(get, set, commit, 'view.renovationFilter', viewId, (m) => {
      const v = m.views[viewId];
      if (!v) return m;
      if (filterId) v.renovationFilterId = filterId;
      else delete v.renovationFilterId;
      return m;
    });
    // The tiles drawn through this view follow at once (no drift).
    if (get().settingsViewId === viewId) {
      const v = viewOf(get(), viewId);
      if (v) set({ activeRenovationFilterId: resolveViewSettings(v, resolveModelOf(get(), v)).renovationFilterId });
    }
  },

  toggleViewLayer: (viewId, layerId) => {
    const view = viewOf(get(), viewId);
    if (!view) return;
    // Edits the view's own (Manual) layer set. When the view's own settings
    // point at a layer preset, that preset would win over the inline set, so
    // the toggle starts from the preset's hidden set and drops the preset (its
    // grey and lock states stop applying to this view).
    const own = ownViewSettings(view);
    const next = new Set(effectiveHiddenLayers(resolveModelOf(get(), view), own));
    if (next.has(layerId)) next.delete(layerId);
    else next.add(layerId);
    const hidden = [...next];
    commitView(get, set, commit, 'view.toggleLayer', viewId, (m) => {
      const v = m.views[viewId];
      if (!v) return m;
      v.hiddenLayers = hidden;
      delete v.layerPresetId;
      return m;
    });
    // Reflect immediately when editing the view the tiles are linked to.
    if (get().settingsViewId === viewId) {
      const v = viewOf(get(), viewId);
      const resolved = v ? resolveViewSettings(v, resolveModelOf(get(), v)) : null;
      if (resolved) set({ hiddenLayerIds: hiddenLayerMap(resolved), workingLayerPresetId: resolved.layerPresetId });
    }
  },

  toggleViewDxfLayer: (viewId, refId, layerName) => {
    const view = viewOf(get(), viewId);
    if (!view) return;
    const map: Record<string, string[]> = { ...(view.hiddenDxfLayers ?? {}) };
    const cur = new Set(map[refId] ?? []);
    if (cur.has(layerName)) cur.delete(layerName);
    else cur.add(layerName);
    if (cur.size === 0) delete map[refId];
    else map[refId] = [...cur];
    commitView(get, set, commit, 'view.toggleDxfLayer', viewId, (m) => {
      const v = m.views[viewId];
      if (v) v.hiddenDxfLayers = map;
      return m;
    });
    // Sync the live underlays when editing the linked view.
    if (get().settingsViewId === viewId) setHiddenDxfLayersImperative(map);
  },

  // A sheet opens in a view tile (S5): the store subscription routes it to the
  // tile showing it, else the last sheet tile, else the focused tile. Closing
  // the sheet (null) turns the focused sheet tile into the plan, as closing
  // the sheet once uncovered the plan pane.
  setActiveSheet: (sheetId) => {
    if (sheetId !== null) {
      if (get().model.sheets[sheetId]) set({ activeSheetId: sheetId });
      return;
    }
    const s = get();
    const f = s.tiles.tiles[s.tiles.focusedTileId];
    if (f && f.item.kind === 'sheet') set(tilesPatch(s, setTileItem(s.tiles, f.id, backItem(s, f))));
    else set({ activeSheetId: null });
  },

  addView: (kind: ViewKind, name, opts) => {
    const id = makeId('view');
    const levelId = opts?.levelId ?? (kind === 'plan' ? get().activeLevelId : undefined);
    const n = name?.trim() || freshViewName(get().model, viewNameBase(get().model, kind, levelId));
    commit((m) => {
      m.views[id] = { id, name: n, kind, levelId, scale: opts?.scale ?? 100 };
      return m;
    });
    return id;
  },

  addRoofPlanView: (opts = {}) => {
    const levelId = docOps.topStoreyId(get().model);
    if (!levelId) return null;
    const id = makeId('view');
    const name = freshViewName(get().model, 'Roof Plan');
    const scale = get().workingScale ?? useDisplayPrefs.getState().planScale;
    commit((m) => {
      m.views[id] = { id, name, kind: 'plan', levelId, scale, roofPlan: true, ...(opts.rl ? { roofPlanRl: true } : {}) };
      return m;
    });
    get().setActiveView(id);
    return id;
  },

  addPartsPlanView: (kind) => {
    const levelId = get().activeLevelId;
    if (!get().model.levels[levelId]) return null;
    const id = makeId('view');
    const name = freshViewName(get().model, kind === 'ceiling' ? 'Reflected Ceiling Plan' : 'Footing Plan');
    const scale = get().workingScale ?? useDisplayPrefs.getState().planScale;
    commit((m) => {
      m.views[id] = { id, name, kind: 'plan', levelId, scale, partsPlan: kind };
      return m;
    });
    get().setActiveView(id);
    return id;
  },

  renameView: (viewId, name) =>
    commitView(get, set, commit, 'view.rename', viewId, (m) => {
      const v = m.views[viewId];
      const t = name.trim();
      if (v && t) v.name = t;
      return m;
    }),

  setViewLevel: (viewId, levelId) =>
    commitView(get, set, commit, 'view.level', viewId, (m) => {
      const v = m.views[viewId];
      if (v) v.levelId = levelId ?? undefined;
      return m;
    }),

  // Assign / clear a view's 3D style preset, reflecting immediately when the
  // tiles are linked to the view (the `setViewRenovationFilter` pattern).
  setViewStyle3d: (viewId, styleId) => {
    const view = viewOf(get(), viewId);
    if (!view) return;
    if (styleId && !resolveModelOf(get(), view).styles3d[styleId]) return;
    commitView(get, set, commit, 'view.style3d', viewId, (m) => {
      const v = m.views[viewId];
      if (!v) return m;
      if (styleId) v.style3dId = styleId;
      else delete v.style3dId;
      return m;
    });
    // Only a 3D view drives the 3D tiles' style (K-24).
    if (get().settingsViewId === viewId && view.kind === '3d') {
      const v = viewOf(get(), viewId);
      if (v) set({ activeStyle3dId: resolveViewSettings(v, resolveModelOf(get(), v)).style3dId });
    }
  },

  updateView: (viewId, patch: Partial<View>) =>
    commitView(get, set, commit, 'view.update', viewId, (m) => {
      const v = m.views[viewId];
      if (v) Object.assign(v, patch, { id: v.id });
      return m;
    }),

  deleteView: (viewId) => {
    commitView(get, set, commit, 'view.delete', viewId, (m) => {
      // The view goes with its drawings and folder entry (no dangling placements).
      removeViews(m, [viewId]);
      return m;
    });
    if (get().activeViewId === viewId) set({ activeViewId: null });
    if (get().activeView3dId === viewId) set({ activeView3dId: null });
  },

  addSheet: (size: PaperSize = 'A1', name, opts) => {
    const id = makeId('sheet');
    const n = name?.trim() || newSheetName(get().model.sheets);
    // A new sheet adopts the default sheet template (UI-77), else the first one
    // when any exists (its title block + page size render through it);
    // template-less projects keep the legacy strip.
    const isTemplate = (sid: Id | undefined): sid is Id => !!sid && !!get().spaces?.[sid]?.master;
    const flagged = get().model.docSettings?.defaultTemplateId;
    const firstMaster = isTemplate(flagged) ? flagged : (get().spaceOrder ?? []).find(isTemplate);
    const groupId = opts?.groupId && get().model.sheetGroups[opts.groupId] ? opts.groupId : undefined;
    commit((m) => {
      // A stored number (v71, R-06): the one asked for when no other sheet
      // prints it, else the next free one in the sheet's group; appended to the book.
      const asked = opts?.number?.trim();
      const taken = asked ? Object.values(m.sheets).some((s) => s.number === asked) : true;
      m.sheets[id] = {
        id,
        name: n,
        number: asked && !taken ? asked : nextSheetNumber(m, groupId),
        size,
        viewports: {},
        titleStrip: 'margin',
        ...(groupId ? { groupId } : {}),
        ...(firstMaster ? { masterId: firstMaster } : {}),
      };
      m.sheetOrder = [...m.sheetOrder.filter((sid) => sid !== id), id];
      return m;
    });
    set({ activeSheetId: id });
    return id;
  },

  // Assign / clear the master layout a sheet renders through.
  setSheetMaster: (sheetId, masterId) => {
    if (masterId && !get().spaces[masterId]?.master) return;
    commit((m) => {
      const s = m.sheets[sheetId];
      if (!s) return m;
      if (masterId) s.masterId = masterId;
      else delete s.masterId;
      return m;
    });
  },

  renameSheet: (sheetId, name) =>
    commit((m) => {
      const s = m.sheets[sheetId];
      const t = name.trim();
      if (s && t) s.name = t;
      return m;
    }),

  setSheetSize: (sheetId, size) =>
    commit((m) => {
      const s = m.sheets[sheetId];
      if (s) s.size = size;
      return m;
    }),

  deleteSheet: (sheetId) => {
    commit((m) => {
      delete m.sheets[sheetId];
      m.sheetOrder = m.sheetOrder.filter((sid) => sid !== sheetId);
      return m;
    });
    if (get().activeSheetId === sheetId) set({ activeSheetId: null });
  },

  // Kept as an alias of `addDrawing` (the neutral name, v71); callers migrate over time.
  addViewport: (sheetId, viewId, rect) => get().addDrawing(sheetId, viewId, rect),

  addDrawing: (sheetId, viewId, rect) => {
    const v = viewOf(get(), viewId);
    if (!v || !get().model.sheets[sheetId]) return null;
    // A second drawing of the same view on the same sheet is refused (another
    // sheet may hold it), the same rule the Place view picker shows.
    if (sheetShowsView(get().model.sheets[sheetId], viewId)) {
      get().setNotice?.(ALREADY_ON_SHEET_NOTICE);
      return null;
    }
    const id = makeId('vp');
    // The page the sheet actually prints on: its master's when it has one.
    const masters = get().model.sheets[sheetId].masterId ? get().mastersForRender() : undefined;
    // A view of a 2D drawing (v115) is sized from the drawing's content.
    const items = v.itemId ? get().itemsForRender() : undefined;
    const now = get().model;
    // Default a drawing to the view's natural content size (stage 4) in the
    // first free spot (UI-61: never stacked on another drawing); callers
    // with a drop point pass `rect` instead. Its content sits centred either way (v129).
    const page = PAPER_SIZES_MM[effectiveSheetSize(now.sheets[sheetId], masters)];
    const { size, center } = fitDrawing(now, now.views[viewId] ?? v, page, items);
    const r = rect ?? freeDrawingRect(Object.values(now.sheets[sheetId].viewports).map((o) => drawingFrameRect(now, o)), size, page);
    commit((m) => {
      const s = m.sheets[sheetId];
      if (!s || !m.views[viewId]) return m;
      // A stored number (v71, R-06): deleting a drawing never renumbers the rest.
      s.viewports[id] = { id, viewId, sheetRect: r, number: nextDrawingNumber(s), ...(center ? { center } : {}) };
      return m;
    });
    return id;
  },

  moveViewport: (sheetId, viewportId, rect) =>
    commit((m) => {
      const vp = m.sheets[sheetId]?.viewports[viewportId];
      if (vp) vp.sheetRect = { ...vp.sheetRect, ...rect };
      return m;
    }),

  removeViewport: (sheetId, viewportId) => {
    commit((m) => {
      const s = m.sheets[sheetId];
      if (!s) return m;
      // 2D drawings lined up with this one stand alone, at the scale and the place they printed at.
      for (const o of Object.values(s.viewports)) if (o.alignWith === viewportId) releaseAligned(m, s, o);
      delete s.viewports[viewportId];
      return m;
    });
    // A selection (and a rail) on the deleted drawing would point at nothing.
    const st = get();
    const sel = st.selectedDrawing;
    const gone = sel?.sheetId === sheetId && sel.viewportId === viewportId;
    const rail = st.railItem;
    const railGone = rail?.kind === 'drawing' && rail.sheetId === sheetId && rail.viewportId === viewportId;
    const p = st.palette;
    const paletteGone =
      !!p && (p.target.kind === 'drawing' || p.target.kind === 'drawingEdge' || p.target.kind === 'drawingVertex') &&
      p.target.id === viewportId;
    if (gone || railGone || paletteGone)
      set({
        ...(gone ? { selectedDrawing: null } : {}),
        ...(railGone ? { railItem: null } : {}),
        ...(paletteGone ? { palette: null } : {}),
      });
  },

  // Set / clear a drawing's crop (the drawing's coords; null clears). Rings need >= 3
  // points; a degenerate ring clears instead of storing an invisible drawing.
  // A crop holds the drawing where it is: one without a centre point gets its own (v129).
  setViewportClip: (sheetId, viewportId, clip) => {
    const now = get().model;
    const placed = now.sheets[sheetId]?.viewports[viewportId];
    const view = placed && drawingTakesCrop(now, placed) ? now.views[placed.viewId] : undefined;
    const center = view && placed && clip ? drawingCenter(now, view, placed) : null;
    commit((m) => {
      const vp = m.sheets[sheetId]?.viewports[viewportId];
      if (!vp) return m;
      if (clip && clip.outer.length >= 3) {
        vp.clip = clip;
        if (center) vp.center = center;
      } else delete vp.clip;
      return m;
    });
  },

  // A dragged frame edge or corner: a picture's rectangle, any other drawing's crop.
  moveFrameHandle: (sheetId, viewportId, kind, index, d) => {
    const m = get().model;
    const vp = m.sheets[sheetId]?.viewports[viewportId];
    const view = vp ? m.views[vp.viewId] : undefined;
    const e = vp && view ? frameEditOf(m, view, vp) : null;
    if (!vp || !e || index >= e.ring.length) return;
    if (e.picture) get().moveViewport(sheetId, viewportId, ringFrame(movedPictureRing(e.ring, kind, index, d)));
    else {
      const next = kind === 'edge' ? offsetBoundaryEdge(e.ring, index, d) : offsetBoundaryVertex(e.ring, index, d);
      if (next !== e.ring) get().setViewportClip(sheetId, viewportId, { outer: next as [number, number][], holes: vp.clip?.holes ?? [] });
    }
  },

  // --- drawing selection + boundary tools (stage 5) ---
  selectedDrawing: null,

  // Selecting a drawing is a selection like any other: every model `selected*`
  // stands down (and vice versa — `clearedSelection` clears this too).
  selectDrawing: (sel) => {
    if (sel && !get().model.sheets[sel.sheetId]?.viewports[sel.viewportId]) return;
    const palette = staleDrawingPalette(get().palette, sel?.viewportId ?? null) ? { palette: null } : {};
    if (sel) set({ ...clearedSelection(), selectedDrawing: sel, ...palette });
    else set({ selectedDrawing: null, ...palette });
  },

  sheetTool: null,

  startSheetTool: (kind, sheetId, viewportId) => {
    if (!get().model.sheets[sheetId]?.viewports[viewportId]) return;
    // The gesture owns the sheet cursor; the palette closes so the page is
    // clear, and any hover pick stands down (it would route the next press).
    set({ sheetTool: { kind, sheetId, viewportId }, palette: null, hover: null });
  },

  cancelSheetTool: () => set({ sheetTool: null }),

  // --- armed boundary commands (the plan's Push/pull / Move grammar) ---
  sheetBoundaryOp: null,

  startSheetBoundaryOp: (kind, sheetId, viewportId, index) => {
    const vp = get().model.sheets[sheetId]?.viewports[viewportId];
    if (!vp) return;
    // The palette stays open — it becomes the command's live HUD; the hover
    // pick stands down so the commit click can't route elsewhere.
    set({
      sheetBoundaryOp: { kind, sheetId, viewportId, index, distance: 0, dx: 0, dy: 0, keyboard: false },
      hover: null,
    });
  },

  setSheetBoundaryOpValue: (v, keyboard) => {
    const op = get().sheetBoundaryOp;
    if (!op) return;
    if (!keyboard && op.keyboard) return; // typing owns the value; the cursor stands down
    set({ sheetBoundaryOp: { ...op, ...v, ...(keyboard ? { keyboard: true } : {}) } });
  },

  beginSheetBoundaryOpKeyboard: () => {
    const op = get().sheetBoundaryOp;
    if (op && !op.keyboard) set({ sheetBoundaryOp: { ...op, keyboard: true } });
  },

  commitSheetBoundaryOp: () => {
    const op = get().sheetBoundaryOp;
    if (!op) return;
    set({ sheetBoundaryOp: null });
    const m = get().model;
    const vp = m.sheets[op.sheetId]?.viewports[op.viewportId];
    const view = vp ? m.views[vp.viewId] : undefined;
    if (!vp || !view) return;
    const e = frameEditOf(m, view, vp);
    if (!e || op.index >= e.ring.length) return;
    const n = op.kind === 'pushpull' ? boundaryEdgeOutwardNormal(e.ring, op.index) : null;
    if (op.kind === 'pushpull' && !n) return;
    const d: [number, number] = n ? [n[0] * op.distance, n[1] * op.distance] : [op.dx, op.dy];
    if (d[0] || d[1]) get().moveFrameHandle(op.sheetId, op.viewportId, n ? 'edge' : 'vertex', op.index, d);
  },

  cancelSheetBoundaryOp: () => set({ sheetBoundaryOp: null }),

  setTitleBlock: (sheetId, patch) =>
    commit((m) => {
      const s = m.sheets[sheetId];
      if (s) s.titleBlock = { ...s.titleBlock, ...patch };
      return m;
    }),

  // --- P4a: per-view graphic overrides ---
  setViewOverride: (viewId, entityId, delta: AttrDelta | null) =>
    commit((m) => {
      const v = m.views[viewId];
      if (!v) return m;
      const byEntity = { ...(v.overrides?.byEntity ?? {}) };
      if (delta === null) delete byEntity[entityId];
      else byEntity[entityId] = { ...byEntity[entityId], ...delta };
      v.overrides = { ...v.overrides, byEntity };
      return m;
    }),

  // --- per-view element hiding (dev-note feature) ---
  // Hidden state is a P4a per-entity override (`hidden: true`) on the ACTIVE
  // view, so it is per-view, undoable, and already honoured by the batched /
  // sheet renderers and the SVG/PDF emitters. "Reveal" is a transient editing
  // mode that ghosts the hidden elements so they can be picked and unhidden.
  toggleRevealHidden: () => set({ revealHiddenInView: !get().revealHiddenInView }),

  hideSelectionInView: () => {
    const s = get();
    const viewId = s.activeViewId;
    if (!viewId || !viewOf(s, viewId)) return;
    const edgeIds = s.currentSelectionRefs().edgeIds;
    if (edgeIds.length === 0) return;
    commitView(get, set, commit, 'view.hideSelection', viewId, (m) => {
      const v = m.views[viewId];
      if (!v) return m;
      const byEntity = { ...(v.overrides?.byEntity ?? {}) };
      for (const id of edgeIds) byEntity[id] = { ...byEntity[id], hidden: true };
      v.overrides = { ...v.overrides, byEntity };
      return m;
    });
    get().clearSelection();
  },

  unhideEntityInView: (entityId) => {
    const viewId = get().activeViewId;
    if (!viewId) return;
    commitView(get, set, commit, 'view.unhide', viewId, (m) => {
      const v = m.views[viewId];
      const delta = v?.overrides?.byEntity?.[entityId];
      if (!v || !delta) return m;
      const { hidden: _hidden, ...rest } = delta;
      const byEntity = { ...(v.overrides?.byEntity ?? {}) };
      if (Object.keys(rest).length === 0) delete byEntity[entityId];
      else byEntity[entityId] = rest;
      v.overrides = { ...v.overrides, byEntity };
      return m;
    });
    set({ palette: null });
  },

  unhideAllInView: () => {
    const viewId = get().activeViewId;
    if (!viewId) return;
    commitView(get, set, commit, 'view.unhideAll', viewId, (m) => {
      const v = m.views[viewId];
      if (!v?.overrides?.byEntity) return m;
      const byEntity: typeof v.overrides.byEntity = {};
      for (const [id, delta] of Object.entries(v.overrides.byEntity)) {
        const { hidden: _hidden, ...rest } = delta;
        if (Object.keys(rest).length > 0) byEntity[id] = rest;
      }
      v.overrides = { ...v.overrides, byEntity };
      return m;
    });
  },
});
