/**
 * Spaces slice (P0-T4): independent canvases (page/tab), each owning its own
 * SceneModel + undo history. The active Space's model/history live at the top of
 * the store; inactive Spaces are parked in `inactiveSpaceData` and swapped in on
 * `switchSpace`. Also hosts the per-Space **trace reference** (overlay another
 * Space as a wireframe underlay).
 *
 * One-model lens (K-01 / OM-02..05, S3): none of this is visible as "Spaces".
 * The host Space is the model; every other Space is a project item (2D
 * drawing, sheet template, definition) opened with `openItem` and left with
 * `closeItem` (Esc, or the back crumb), which walks back along `itemTrail` to
 * the item it was opened from (M7 A). Each Space keeps its own working copy
 * (open view, sheet, storey, layer and filter state, cameras, pane layout):
 * leaving a Space parks it in `workingCopies`, entering one restores it, so
 * returning from an item finds the model exactly as it was left and the
 * model's layer ids never leak into a drawing.
 */
import { cloneData } from '@core/cloneData';
import { sameModelData } from '@core/changeSet';
import { modelWarnings } from '@state/modelWarnings';
import {
  makeId,
  emptyModel,
  DEFAULT_TRACE_REF_COLOR,
  clearTraceRefs,
  type SpaceTraceRef,
  hostSpaceIdOf,
  hostModelOf,
  itemKindOfSpace,
  isHostActiveOf,
  openItemOf,
  projectItemsOf,
  type Id,
  type ProjectItemKind,
  type ProjectItems,
  type SceneModel,
  type Space,
  type PaperSize,
  clampMasterMargins,
  masterMargins,
  type ViewCamera,
  type ViewCamera3D,
  viewOf,
  removeViews,
} from '@core/index';
import { EXAMPLE_SPACE_ID, exampleReference } from '@state/dxf/exampleReference';
import { captureCamera, capturePaperView, capturePlanCamera, parkCamera3d, validPaperView } from '@render/cameraBridge';
import type { AppState } from '../store';
import type { StoreGet, StoreSet, StoreSlice } from './types';
import { MAX_HISTORY, type History } from './history';
import type { ViewportLayout } from '../viewportLayout';
import { clearedTransient } from './clearTransient';
import { defaultTilesFor, type TileCameras } from './tiles';
import { classifyLayout, planTile, primaryTile, type TileLayout } from '../tileLayout';
import { buildItemDrawings } from '../itemDrawings';
import { requestFit } from '../fitEvent';
import { endGesture } from '../gesture';

/** The Space the workspace opens with (holds the seeded sample model). */
export const DEFAULT_SPACE_ID = 'space_model';

/**
 * What one Space shows while it is open, parked when another Space opens and
 * restored when it opens again. Not saved: a file's session snapshot covers
 * the Space that was open at save time.
 */
export interface WorkingCopy {
  activeLevelId: Id;
  activeViewId: Id | null;
  activeView3dId: Id | null;
  activeSheetId: Id | null;
  /** The shared working copy (S7): its linked view, layers, works status, 3D style and scale. */
  settingsViewId: Id | null;
  hiddenLayerIds: Record<Id, boolean>;
  workingLayerPresetId: Id | null;
  activeRenovationFilterId: Id | null;
  activeStyle3dId: Id | null;
  workingScale: number | null;
  /** The drawing traced under this Space's 2D canvas (v72); null = none. */
  workingTrace: SpaceTraceRef | null;
  /** Live cameras at the moment the Space was left (null when that pane was not mounted). */
  camera2d: ViewCamera | null;
  camera3d: ViewCamera3D | null;
  viewportLayout: ViewportLayout;
  /** The view tiles (S5) and each tile's live cameras, so leaving an item finds the tiles as they were (A1, K-22). */
  tiles: TileLayout;
  tileCameras: Record<string, TileCameras>;
}

/** A project item to open: the id is the Space id; the kind, when given, must match. */
export interface ItemRef {
  kind?: ProjectItemKind;
  id: Id;
}

// --- lens selectors (read through these, never `s.model`, for model-level documentation data) ---

/** The host Space id (the model). */
export const hostSpaceId = (s: AppState): Id => hostSpaceIdOf(s);
/** The model, whether active or parked behind an open item (A1). */
export const hostModel = (s: AppState): SceneModel => hostModelOf(s);
/** True while no item is open. */
export const isHostActive = (s: AppState): boolean => isHostActiveOf(s);
/** The open item, or null while the model is. */
export const currentItem = (s: AppState): { kind: ProjectItemKind; id: Id } | null => openItemOf(s);
/** Every project item, grouped. Derived (a new object per call): memoise in components. */
export const projectItems = (s: AppState): ProjectItems => projectItemsOf(s);

/**
 * Where the back crumb and Esc lead from the open item (M7 A): the item it was
 * opened from (the last live entry of `itemTrail`); with no trail (a file
 * reopened inside an editor), a definition's placement target; else the model.
 */
export const itemBackTarget = (s: AppState): Id => {
  const hostId = hostSpaceIdOf(s);
  for (let i = s.itemTrail.length - 1; i >= 0; i--) {
    const id = s.itemTrail[i];
    if (id !== s.activeSpaceId && s.spaces[id]) return id;
  }
  const sp = s.spaces[s.activeSpaceId];
  const target = sp?.revolve?.targetSpaceId ?? sp?.object?.targetSpaceId ?? sp?.profile?.hostSpaceId;
  if (target && target !== s.activeSpaceId && s.spaces[target]) return target;
  return hostId;
};

/**
 * The trail after moving from the active Space to `toId`: empty at the model,
 * cut back to `toId` when it is on the trail (walking back), else extended by
 * the Space being left (opening something from it).
 */
const nextTrail = (s: AppState, toId: Id): Id[] => {
  if (toId === hostSpaceIdOf(s)) return [];
  const at = s.itemTrail.indexOf(toId);
  if (at >= 0) return s.itemTrail.slice(0, at);
  return [...s.itemTrail, s.activeSpaceId];
};

/** The live working copy of the active Space. */
const captureWorkingCopy = (s: AppState): WorkingCopy => ({
  activeLevelId: s.activeLevelId,
  activeViewId: s.activeViewId,
  activeView3dId: s.activeView3dId,
  activeSheetId: s.activeSheetId,
  settingsViewId: s.settingsViewId,
  hiddenLayerIds: s.hiddenLayerIds,
  workingLayerPresetId: s.workingLayerPresetId,
  activeRenovationFilterId: s.activeRenovationFilterId,
  activeStyle3dId: s.activeStyle3dId,
  workingScale: s.workingScale,
  workingTrace: s.workingTrace,
  ...captureSessionCameras(s),
  viewportLayout: s.viewportLayout,
  tiles: s.tiles,
  tileCameras: captureTileCameras(s.tiles, s.pendingTileCameras ?? {}),
});

/**
 * Every tile's camera: the live one, else the one still parked for it (a
 * canvas that has not mounted or registered yet, as right after a load, keeps
 * the camera it is about to take). Absent for a tile with neither.
 */
export const captureTileCameras = (
  l: TileLayout | undefined,
  pending: Record<string, TileCameras> = {},
): Record<string, TileCameras> => {
  const out: Record<string, TileCameras> = {};
  for (const id of Object.keys(l?.tiles ?? {})) {
    const camera = captureCamera(id) ?? pending[id]?.camera ?? null;
    const camera3d = parkCamera3d(id) ?? pending[id]?.camera3d ?? null;
    const paper = capturePaperView(id) ?? validPaperView(pending[id]?.paper);
    if (camera || camera3d || paper) {
      out[id] = { ...(camera ? { camera } : {}), ...(camera3d ? { camera3d } : {}), ...(paper ? { paper } : {}) };
    }
  }
  return out;
};

/**
 * The shared plan and 3D cameras a save records: the live camera of the plan
 * tile (`planTile`, never a cut) and of the primary 3D tile, else the
 * cameras parked for those tiles, else the loaded file's shared session
 * cameras that no canvas has taken yet.
 */
export const captureSessionCameras = (
  s: Pick<AppState, 'tiles' | 'pendingTileCameras' | 'pendingCamera2d' | 'pendingCamera3d'>,
): { camera2d: ViewCamera | null; camera3d: ViewCamera3D | null } => {
  // (A store built without the tiles slice, as in slice tests, has neither.)
  // The shared plan camera only ever comes from a plan tile: a focused cut or
  // 2D drawing tile has its own coordinate space (its camera is in the tile's
  // own entry of `session.tiles.cameras`).
  const t2 = s.tiles ? planTile(s.tiles) : null;
  const t3 = s.tiles ? primaryTile(s.tiles, '3d') : null;
  const parked = s.pendingTileCameras ?? {};
  const live2d = s.tiles ? capturePlanCamera(t2) : captureCamera();
  return {
    camera2d: live2d ?? (t2 ? parked[t2]?.camera : null) ?? s.pendingCamera2d ?? null,
    camera3d: parkCamera3d() ?? (t3 ? parked[t3]?.camera3d : null) ?? s.pendingCamera3d ?? null,
  };
};

/**
 * The display state a Space opens with: its parked working copy, with ids the
 * model no longer holds dropped, or a clean slate (no hidden layers, no filter,
 * no style) for a Space opened for the first time.
 */
const restoredWorkingCopy = (
  wc: WorkingCopy | undefined,
  m: SceneModel,
  fresh: () => TileLayout,
  /** The trace the Space showed last (state `itemTraces`, from the file): used on a first open. */
  firstTrace: SpaceTraceRef | null = null,
  /** The model's one view list (v115): a 2D drawing's views live there, not in `m`. */
  views: SceneModel['views'] = m.views,
): Partial<AppState> => {
  if (!wc) {
    // First open: the Space's default tiles (one 2D drawing tile for a flat item).
    const tiles = fresh();
    return {
      workingTrace: firstTrace,
      hiddenLayerIds: {},
      activeRenovationFilterId: null,
      activeStyle3dId: null,
      tiles,
      viewportLayout: classifyLayout(tiles),
      pendingTileCameras: {},
    };
  }
  const hidden: Record<Id, boolean> = {};
  for (const [id, on] of Object.entries(wc.hiddenLayerIds)) if (on && m.layers[id]) hidden[id] = true;
  return {
    ...(m.levels[wc.activeLevelId] ? { activeLevelId: wc.activeLevelId } : {}),
    activeViewId: wc.activeViewId && (views[wc.activeViewId] ?? m.views[wc.activeViewId]) ? wc.activeViewId : null,
    activeView3dId: wc.activeView3dId && (views[wc.activeView3dId] ?? m.views[wc.activeView3dId]) ? wc.activeView3dId : null,
    settingsViewId: wc.settingsViewId && (views[wc.settingsViewId] ?? m.views[wc.settingsViewId]) ? wc.settingsViewId : null,
    workingLayerPresetId:
      wc.workingLayerPresetId && m.layerPresets[wc.workingLayerPresetId] ? wc.workingLayerPresetId : null,
    workingScale: wc.workingScale,
    workingTrace: wc.workingTrace ?? null,
    activeSheetId: wc.activeSheetId && m.sheets[wc.activeSheetId] ? wc.activeSheetId : null,
    hiddenLayerIds: hidden,
    activeRenovationFilterId:
      wc.activeRenovationFilterId && m.renovationFilters[wc.activeRenovationFilterId]
        ? wc.activeRenovationFilterId
        : null,
    activeStyle3dId: wc.activeStyle3dId && m.styles3d[wc.activeStyle3dId] ? wc.activeStyle3dId : null,
    // Each tile's own camera when they were captured; the single shared one otherwise.
    pendingCamera2d: Object.keys(wc.tileCameras).length ? null : wc.camera2d,
    pendingCamera3d: Object.keys(wc.tileCameras).length ? null : wc.camera3d,
    viewportLayout: wc.viewportLayout,
    tiles: wc.tiles ?? fresh(),
    pendingTileCameras: wc.tileCameras,
  };
};

// --- creating a project item is one undo step on the model ------------------

/**
 * A new 2D drawing or sheet template lives outside the model (its own record
 * and content), so the model's history cannot take it back on its own.
 * Creating one records an undo step on the model (the model before, then an
 * identical copy) and files the new item under the model it replaced. The
 * Undo command reads that step: undoing it removes the item (parked here so
 * Redo can bring it back), and inside the new item, before anything was drawn
 * in it, Undo leaves the item and takes its creation back (UI-35).
 */
interface ItemCreation {
  id: Id;
  /** The removed item, while its creation is undone (for Redo). */
  stash?: { space: Space; at: number; data?: AppState['inactiveSpaceData'][Id]; wc?: WorkingCopy };
}
/** Keyed by the model the creation step replaced (the step's history entry). */
const itemCreations = new WeakMap<SceneModel, ItemCreation>();
/** Keyed by the model a Redo would bring back after a creation was undone. */
const undoneCreations = new WeakMap<SceneModel, ItemCreation>();

const topOf = (past: SceneModel[] | undefined): SceneModel | undefined => past?.[past.length - 1];

/**
 * File an item made outside `createItem` under the model step that replaced
 * `model` on the active history, so Undo takes the item back with that step
 * and Redo brings it back (a catalog door or window added from a Type select).
 */
export const fileItemCreation = (model: SceneModel, id: Id): void => {
  itemCreations.set(model, { id });
};

/**
 * The item whose creation the next Undo takes back, or null when Undo is an
 * ordinary model step. `inside` is true when the new item is open with
 * nothing of its own to undo.
 */
export const itemCreationToUndo = (s: AppState): { id: Id; inside: boolean } | null => {
  const hostId = hostSpaceIdOf(s);
  // A creation recorded on the active Space's own history (any item made from
  // the model, or a definition duplicated from inside an editor).
  const own = topOf(s.history.past);
  const ownEntry = own && itemCreations.get(own);
  if (ownEntry && s.spaces[ownEntry.id] && ownEntry.id !== s.activeSpaceId) return { id: ownEntry.id, inside: false };
  if (s.activeSpaceId === hostId) return null;
  if (s.history.past.length) return null;
  const top = topOf(s.inactiveSpaceData[hostId]?.history.past);
  const e = top && itemCreations.get(top);
  return e && e.id === s.activeSpaceId ? { id: e.id, inside: true } : null;
};

/** Whether Undo has anything to take back (a model step or an item's creation). */
export const canUndoProject = (s: AppState): boolean => s.history.past.length > 0 || !!itemCreationToUndo(s);

/** Undo, taking a new item's creation back with the model step it recorded. */
export const undoProject = (get: StoreGet, set: StoreSet): void => {
  const c = itemCreationToUndo(get());
  if (!c) {
    get().undo();
    return;
  }
  if (c.inside) get().ensureHostActive();
  const s = get();
  const entry = itemCreations.get(topOf(s.history.past)!);
  if (!entry || !s.spaces[c.id] || s.activeSpaceId === c.id) {
    s.undo();
    return;
  }
  entry.stash = {
    space: s.spaces[c.id],
    at: s.spaceOrder.indexOf(c.id),
    data: s.inactiveSpaceData[c.id],
    wc: s.workingCopies[c.id],
  };
  s.deleteSpace(c.id);
  get().undo();
  const redoKey = get().history.future[0];
  if (redoKey) undoneCreations.set(redoKey, entry);
  // The rail or the tiles may have named the item.
  const rail = get().railItem;
  if (rail?.kind === 'template' && rail.id === c.id) set({ railItem: null });
};

/** Redo, bringing back an item whose creation was undone with the model step. */
export const redoProject = (get: StoreGet, set: StoreSet): void => {
  const s = get();
  const next = s.history.future[0];
  // Keyed by the active history's next model, so it only matches the Space the creation was undone in.
  const entry = next ? undoneCreations.get(next) : undefined;
  if (entry?.stash && !s.spaces[entry.id]) {
    const { space, at, data, wc } = entry.stash;
    const order = [...s.spaceOrder];
    order.splice(at >= 0 ? Math.min(at, order.length) : order.length, 0, entry.id);
    set({
      spaces: { ...s.spaces, [entry.id]: space },
      spaceOrder: order,
      inactiveSpaceData: data ? { ...s.inactiveSpaceData, [entry.id]: data } : s.inactiveSpaceData,
      workingCopies: wc ? { ...s.workingCopies, [entry.id]: wc } : s.workingCopies,
    });
    entry.stash = undefined;
  }
  get().redo();
};

/** A 2D-only Space seeded with the built-in example DXF reference. */
const exampleSpaceModel = (): SceneModel => {
  const m = emptyModel();
  const ref = exampleReference();
  m.references[ref.id] = ref;
  return m;
};

type SpacesSlice = Pick<
  AppState,
  | 'spaces'
  | 'spaceOrder'
  | 'activeSpaceId'
  | 'inactiveSpaceData'
  | 'addSpace'
  | 'switchSpace'
  | 'renameSpace'
  | 'setSpaceKind'
  | 'deleteSpace'
  | 'duplicateSpace'
  | 'setTraceRefSpace'
  | 'setTraceRefColor'
  | 'setTraceRefEnabled'
  | 'addMasterSpace'
  | 'setMasterSize'
  | 'setMasterMargins'
  | 'masterModelById'
  | 'mastersForRender'
  | 'itemsForRender'
  | 'workingCopies'
  | 'itemTrail'
  | 'openItem'
  | 'closeItem'
  | 'ensureHostActive'
  | 'addItem'
  | 'openView'
  | 'openSheet'
>;

/** Does any view or view preset of this model trace the Space? */
const modelTracesSpace = (m: SceneModel, spaceId: Id): boolean =>
  Object.values(m.views).some((v) => v.trace?.spaceId === spaceId) ||
  Object.values(m.viewPresets).some((p) => p.settings.trace?.spaceId === spaceId);

/** A trace a Space may show: its target exists and is not the Space itself. */
export const validTrace = (
  t: SpaceTraceRef | null | undefined,
  spaces: Record<Id, unknown>,
  ownerSpaceId: Id,
): t is SpaceTraceRef => !!t && !!spaces[t.spaceId] && t.spaceId !== ownerSpaceId;

/** The remembered traces with one Space's current trace recorded (or dropped when it has none). */
export const rememberTrace = (
  traces: Record<Id, SpaceTraceRef>,
  spaceId: Id,
  trace: SpaceTraceRef | null,
): Record<Id, SpaceTraceRef> => {
  const next = { ...traces };
  if (trace) next[spaceId] = trace;
  else delete next[spaceId];
  return next;
};

export const createSpacesSlice: StoreSlice<SpacesSlice> = (set, get, commit) => {
  /**
   * Stage 12 (behaviour fix 5): a Space parked with other parameter values
   * comes back with the current ones (project-global, v58), and its
   * parameter-driven geometry (links, arcs, fillets, member variables) is
   * resolved against them before it is shown, as one history-less commit with
   * the passes. Up to stage 11 it was shown unresolved until its next edit.
   *
   * Definition Spaces (revolve editors, object and opening type editors) keep
   * the stage 11 behaviour: their parked model feeds a definition hash
   * (syncPlacedRevolves, syncPlacedObjects, syncOpeningTypes), so a resolve on
   * entry would change the hash and a plain round trip back to the host would
   * rebuild every placed instance under new ids, as an undo step there.
   */
  const resolveCarriedParameters = (
    spaceId: Id,
    parked: SceneModel['parameters'],
    current: SceneModel['parameters'],
  ): void => {
    const space = get().spaces[spaceId];
    if (!space || space.revolve || space.object || space.profile) return;
    if (parked === current || sameModelData(parked, current)) return;
    commit((m) => m, 'space.parameters', { history: false, passes: true });
  };

  /**
   * Create a project item as one undo step on the model: the model's history
   * takes a step (the same model, a new reference), then the item is made and
   * opened from the model.
   */
  const createItem = (make: () => Id): Id => {
    // A slider or scrub preview lands first (stage 11): this steps the model outside commit.
    endGesture(null, { close: true });
    get().ensureHostActive();
    const { model, history } = get();
    set({ model: { ...model }, history: { past: [...history.past, model].slice(-MAX_HISTORY), future: [] } });
    const id = make();
    itemCreations.set(model, { id });
    return id;
  };

  return {
  // The workspace opens on the 2D+3D "Model" Space (the sample), with a 2D-only
  // "Reference" Space parked alongside that hosts the built-in example DXF underlay.
  spaces: {
    [DEFAULT_SPACE_ID]: { id: DEFAULT_SPACE_ID, name: 'Model', kind: '2d3d' },
    [EXAMPLE_SPACE_ID]: { id: EXAMPLE_SPACE_ID, name: 'Reference', kind: '2d' },
  },
  spaceOrder: [DEFAULT_SPACE_ID, EXAMPLE_SPACE_ID],
  activeSpaceId: DEFAULT_SPACE_ID,
  inactiveSpaceData: {
    [EXAMPLE_SPACE_ID]: { model: exampleSpaceModel(), history: { past: [], future: [] } },
  },

  workingCopies: {},
  itemTrail: [],

  addSpace: (name, kind) => {
    // A slider or scrub preview lands first (stage 11): this parks the model outside commit.
    endGesture(null, { close: true });
    const id = makeId('space');
    const { spaces, spaceOrder, activeSpaceId, model, history, inactiveSpaceData, workingCopies } = get();
    // Default names use the lens vocabulary (no "Space" in anything visible).
    const sameKind = Object.values(spaces).filter((sp) => sp.kind === kind && !sp.revolve && !sp.object && !sp.profile && !sp.master);
    const trimmed = name.trim() || `${kind === '2d' ? '2D drawing' : 'Model'} ${sameKind.length + 1}`;
    // Park the current active Space, then make the new (empty) Space active.
    // Parameters are project-global (v58): a brand-new Space must see the
    // existing set immediately, not start empty — carry the outgoing model's
    // current `.parameters` onto the fresh one (the only other place a model
    // becomes active — `commit()` only ever touches `get().model`, never a
    // parked one — so this is the sole point staleness could enter here).
    set({
      spaces: { ...spaces, [id]: { id, name: trimmed, kind } },
      spaceOrder: [...spaceOrder, id],
      activeSpaceId: id,
      model: { ...emptyModel(), parameters: model.parameters, textStyles: model.textStyles },
      history: { past: [], future: [] },
      inactiveSpaceData: { ...inactiveSpaceData, [activeSpaceId]: { model, history } },
      ...clearedTransient(),
      ...restoredWorkingCopy(undefined, model, () =>
        defaultTilesFor({ kind }, id, get().viewportLayout, get().splitFraction),
      ),
      workingCopies: { ...workingCopies, [activeSpaceId]: captureWorkingCopy(get()) },
      // The new item was opened from the Space just left.
      itemTrail: [...get().itemTrail, activeSpaceId],
    });
    return id;
  },

  switchSpace: (spaceId) => {
    // A slider or scrub preview lands first (stage 11): this replaces the model outside commit.
    endGesture(null, { close: true });
    const { activeSpaceId, spaces, model, history, inactiveSpaceData, workingCopies } = get();
    if (spaceId === activeSpaceId || !spaces[spaceId]) return;
    const target = inactiveSpaceData[spaceId];
    if (!target) return;
    // Park the outgoing Space's model+history; load the incoming one's.
    // Parameters are project-global (v58) — the incoming (possibly stale-parked)
    // model's `.parameters` is overwritten with the outgoing model's CURRENT
    // copy, so every resolver/UI dropdown that reads `model.parameters` stays
    // correct with no changes of their own.
    const nextInactive = { ...inactiveSpaceData, [activeSpaceId]: { model, history } };
    delete nextInactive[spaceId];
    // Park the outgoing working copy, restore the incoming one (one-model lens).
    const nextCopies = { ...workingCopies, [activeSpaceId]: captureWorkingCopy(get()) };
    const incoming = nextCopies[spaceId];
    delete nextCopies[spaceId];
    const itemTrail = nextTrail(get(), spaceId);
    const shown = { ...target.model, parameters: model.parameters, textStyles: model.textStyles };
    set({
      activeSpaceId: spaceId,
      model: shown,
      history: target.history,
      inactiveSpaceData: nextInactive,
      ...clearedTransient(),
      // The incoming model's own warnings (final review; a resolve below commits its own).
      ...modelWarnings(shown),
      ...restoredWorkingCopy(
        incoming,
        target.model,
        () => defaultTilesFor(spaces[spaceId], spaceId, get().viewportLayout, get().splitFraction),
        get().itemTraces[spaceId] ?? null,
        hostModelOf({ spaces, spaceOrder: get().spaceOrder, activeSpaceId: spaceId, model: target.model, inactiveSpaceData: nextInactive }).views,
      ),
      workingCopies: nextCopies,
      itemTraces: rememberTrace(get().itemTraces, activeSpaceId, get().workingTrace),
      itemTrail,
    });
    resolveCarriedParameters(spaceId, target.model.parameters, model.parameters);
    // Placed revolves are live instances (v49): entering a Space re-syncs any
    // whose revolve-editor definition changed since placement/last sync.
    get().syncPlacedRevolves();
    // Placed objects are live instances too (v56) — same contract, over groups.
    get().syncPlacedObjects();
    // Door and window types (v81) too: the model's snapshot of each object
    // type its openings use is rebuilt when that object Space changed.
    get().syncOpeningTypes();
    // Profile editors (Dev Note 0994667d): the host takes back an edited
    // outline; an editor opened shows its profile as the host has it now.
    get().syncEditedProfiles();
  },

  renameSpace: (spaceId, name) => {
    const { spaces } = get();
    const space = spaces[spaceId];
    const trimmed = name.trim();
    if (!space || !trimmed || trimmed === space.name) return;
    set({ spaces: { ...spaces, [spaceId]: { ...space, name: trimmed } } });
  },

  setSpaceKind: (spaceId, kind) => {
    const { spaces } = get();
    const space = spaces[spaceId];
    if (!space || space.kind === kind) return;
    set({ spaces: { ...spaces, [spaceId]: { ...space, kind } } });
  },

  deleteSpace: (spaceId) => {
    // A slider or scrub preview lands first (stage 11): this replaces the model outside commit.
    endGesture(null, { close: true });
    const { spaces, spaceOrder, activeSpaceId, model, inactiveSpaceData } = get();
    if (spaceOrder.length <= 1 || !spaces[spaceId]) return; // keep at least one Space
    const nextOrder = spaceOrder.filter((s) => s !== spaceId);
    const nextSpaces = { ...spaces };
    delete nextSpaces[spaceId];
    // Drop every trace of the deleted Space (no dangling refs): in the parked
    // models' views and presets, the parked working copies, the remembered
    // item traces and the live canvas. The live model's views follow below.
    // A deleted 2D drawing's views (v115: in the model's one list) go with it,
    // with their sheet drawings and folder entries (D3 C).
    const ownViews = (m: SceneModel): Id[] => Object.values(m.views).filter((v) => v.itemId === spaceId).map((v) => v.id);
    const touches = (m: SceneModel) => modelTracesSpace(m, spaceId) || ownViews(m).length > 0;
    const cleanUp = (m: SceneModel) => {
      clearTraceRefs(m, spaceId);
      removeViews(m, ownViews(m));
    };
    const cleaned = (m: SceneModel): SceneModel => {
      if (!touches(m)) return m;
      const m2 = cloneData(m);
      cleanUp(m2);
      return m2;
    };
    // The undo history too: an undo must not bring the deleted drawing's views back.
    const cleanHistory = (h: History): History =>
      h.past.some(touches) || h.future.some(touches) ? { past: h.past.map(cleaned), future: h.future.map(cleaned) } : h;
    const nextInactive = { ...inactiveSpaceData };
    for (const [sid, d] of Object.entries(nextInactive)) {
      if (!d) continue;
      const history = cleanHistory(d.history);
      if (!touches(d.model) && history === d.history) continue;
      nextInactive[sid] = { ...d, model: cleaned(d.model), history };
    }
    const tracesIt = (t: SpaceTraceRef | null | undefined) => t?.spaceId === spaceId;
    const nextWorkingCopies = Object.fromEntries(
      Object.entries(get().workingCopies).map(([sid, wc]) => [sid, tracesIt(wc.workingTrace) ? { ...wc, workingTrace: null } : wc]),
    );
    const nextItemTraces = Object.fromEntries(
      Object.entries(get().itemTraces).filter(([sid, t]) => sid !== spaceId && !tracesIt(t)),
    );
    set({
      workingCopies: nextWorkingCopies,
      itemTraces: nextItemTraces,
      ...(tracesIt(get().workingTrace) ? { workingTrace: null } : {}),
    });
    // A history-less commit (stage 4): the delete cannot be undone, so the
    // cleanup adds no undo step either; it runs no pass and emits its ChangeSet.
    if (spaceId !== activeSpaceId && touches(model)) {
      commit(
        (m) => {
          cleanUp(m);
          return m;
        },
        'space.traceCleanup',
        { history: false },
      );
    }

    if (spaceId === activeSpaceId) {
      // Deleting the active Space: discard its model+history, fall back to a
      // neighbour and load it as the new active Space. Its geometry/history
      // is discarded, but parameters are project-global (v58) — carry the
      // (about to be discarded) active model's current `.parameters` onto the
      // fallback the same way switchSpace/addSpace do, so deleting the active
      // Space can never regress the fallback's parameter set to a stale copy.
      // The fallback is the host when one is left (the model, not a neighbour).
      const fallbackId = hostSpaceIdOf({ spaces: nextSpaces, spaceOrder: nextOrder, activeSpaceId: nextOrder[0] });
      const target = nextInactive[fallbackId];
      delete nextInactive[fallbackId];
      const nextCopies = { ...get().workingCopies };
      const incoming = nextCopies[fallbackId];
      delete nextCopies[fallbackId];
      delete nextCopies[spaceId];
      const shown = { ...target.model, parameters: model.parameters, textStyles: model.textStyles };
      set({
        spaces: nextSpaces,
        spaceOrder: nextOrder,
        activeSpaceId: fallbackId,
        model: shown,
        history: target.history,
        inactiveSpaceData: nextInactive,
        ...clearedTransient(),
        ...modelWarnings(shown),
        ...restoredWorkingCopy(incoming, target.model, () =>
          defaultTilesFor(nextSpaces[fallbackId], fallbackId, get().viewportLayout, get().splitFraction),
        ),
        workingCopies: nextCopies,
        itemTrail: [],
      });
      resolveCarriedParameters(fallbackId, target.model.parameters, model.parameters);
    } else {
      delete nextInactive[spaceId];
      const nextCopies = { ...get().workingCopies };
      delete nextCopies[spaceId];
      set({
        spaces: nextSpaces,
        spaceOrder: nextOrder,
        inactiveSpaceData: nextInactive,
        workingCopies: nextCopies,
        history: cleanHistory(get().history),
        itemTrail: get().itemTrail.filter((id) => id !== spaceId),
      });
    }
  },

  duplicateSpace: (spaceId) => {
    // A slider or scrub preview lands first (stage 11): this steps the model outside commit.
    endGesture(null, { close: true });
    const s = get();
    const src = s.spaces[spaceId];
    if (!src || !(src.object || src.revolve)) return null;
    const srcModel = spaceId === s.activeSpaceId ? s.model : s.inactiveSpaceData[spaceId]?.model;
    if (!srcModel) return null;
    const id = makeId('space');
    const used = new Set(Object.values(s.spaces).map((sp) => sp.name));
    let name = `${src.name} copy`;
    for (let n = 2; used.has(name); n++) name = `${src.name} copy ${n}`;
    const copy: Space = { ...cloneData(src), id, name };
    const order = [...s.spaceOrder];
    order.splice(order.indexOf(spaceId) + 1, 0, id);
    // One undo step on the active Space (the same model, a new reference),
    // filed as this item's creation so Undo removes the copy (undoProject).
    const { model, history } = s;
    set({
      model: { ...model },
      history: { past: [...history.past, model].slice(-MAX_HISTORY), future: [] },
      spaces: { ...s.spaces, [id]: copy },
      spaceOrder: order,
      inactiveSpaceData: {
        ...s.inactiveSpaceData,
        [id]: { model: cloneData(srcModel), history: { past: [], future: [] } },
      },
    });
    itemCreations.set(model, { id });
    return id;
  },

  // --- one-model lens: project items (2D drawings, sheet templates, definitions) ---

  openItem: (ref) => {
    const { spaces, activeSpaceId } = get();
    const space = spaces[ref.id];
    if (!space) return false;
    if (ref.kind && itemKindOfSpace(space) !== ref.kind) return false;
    if (ref.id === activeSpaceId) return true;
    if (ref.id === hostSpaceIdOf(get())) {
      get().ensureHostActive();
      return true;
    }
    get().switchSpace(ref.id);
    return get().activeSpaceId === ref.id;
  },

  closeItem: () => {
    const s = get();
    if (isHostActiveOf(s)) return;
    const backId = itemBackTarget(s);
    // Walking back never records the item left: cut the trail at the target
    // (a target off the trail, an editor's placement target, starts it fresh).
    const at = s.itemTrail.indexOf(backId);
    const itemTrail = at >= 0 ? s.itemTrail.slice(0, at) : [];
    s.switchSpace(backId);
    if (get().activeSpaceId === backId) set({ itemTrail });
  },

  ensureHostActive: () => {
    const s = get();
    if (isHostActiveOf(s)) return;
    s.switchSpace(hostSpaceIdOf(s));
  },

  addItem: (kind) => {
    // A new item opens at once, like any other open (the model's working copy is parked).
    if (kind === 'sheet-template') return get().addMasterSpace();
    return createItem(() => get().addSpace('', '2d'));
  },

  openView: (viewId) => {
    if (!viewId) {
      get().setActiveView(null);
      return;
    }
    // Every view lives in the model's one list (v115): a 2D drawing's view
    // opens its drawing first, a model view returns to the model first, and a
    // view only the open item holds (an editor's own) opens in place.
    const found = viewOf(get(), viewId);
    if (!found) return;
    if (found.itemId) {
      if (get().activeSpaceId !== found.itemId && !get().openItem({ kind: 'drawing-2d', id: found.itemId })) return;
    } else if (hostModelOf(get()).views[viewId]) get().ensureHostActive();
    const view = viewOf(get(), viewId);
    if (!view) return;
    if (view.kind === '3d') get().setActiveView3d(viewId);
    else get().setActiveView(viewId);
  },

  openSheet: (sheetId) => {
    if (!sheetId) {
      get().setActiveSheet(null);
      return;
    }
    if (!get().model.sheets[sheetId]) {
      if (!hostModelOf(get()).sheets[sheetId]) return;
      get().ensureHostActive();
    }
    if (get().model.sheets[sheetId]) get().setActiveSheet(sheetId);
  },

  // --- trace (a view setting since v72): the working canvas's trace ---------
  // Like the other working-copy fields these are not undoable; Update view
  // writes the trace into the linked view (or its preset).
  setTraceRefSpace: (refSpaceId) => {
    const { spaces, activeSpaceId, workingTrace } = get();
    // Clearing, or choosing the open Space itself (a no-op), removes it.
    if (!refSpaceId || refSpaceId === activeSpaceId || !spaces[refSpaceId]) {
      if (workingTrace) set({ workingTrace: null });
      return;
    }
    // Replace the traced Space, keeping any existing colour/enabled.
    set({
      workingTrace: {
        spaceId: refSpaceId,
        color: workingTrace?.color ?? DEFAULT_TRACE_REF_COLOR,
        enabled: workingTrace?.enabled ?? true,
      },
    });
  },

  setTraceRefColor: (color) => {
    const t = get().workingTrace;
    if (!t || t.color === color) return;
    set({ workingTrace: { ...t, color } });
  },

  setTraceRefEnabled: (enabled) => {
    const t = get().workingTrace;
    if (!t || t.enabled === enabled) return;
    // An "off" trace with no drawing (a preset's explicit Off) has nothing to show.
    if (enabled && !get().spaces[t.spaceId]) return;
    set({ workingTrace: { ...t, enabled } });
  },

  // --- master layouts (P-layouts): a 2D-only Space that IS a paper page ---

  // Create a master-layout Space (the `addObjectSpace` pattern): an ordinary
  // '2d' Space flagged `master`, so the whole 2D toolset draws the titleblock.
  addMasterSpace: (size: PaperSize = 'A1') =>
    createItem(() => {
      const count = Object.values(get().spaces).filter((s) => s.master).length + 1;
      const id = get().addSpace(`Sheet template ${count}`, '2d');
      const { spaces } = get();
      set({
        spaces: {
          ...spaces,
          [id]: { ...spaces[id], master: { size } },
        },
      });
      // The new template opens on its page: frame it once its canvas has
      // drawn (two frames: the pane re-lays out first), as a first open does.
      if (typeof requestAnimationFrame === 'function')
        requestAnimationFrame(() => requestAnimationFrame(() => requestFit('2d')));
      return id;
    }),

  setMasterSize: (spaceId, size) => {
    const { spaces } = get();
    const space = spaces[spaceId];
    if (!space?.master || space.master.size === size) return;
    set({ spaces: { ...spaces, [spaceId]: { ...space, master: { ...space.master, size } } } });
  },

  // The template's printable margin (paper mm per side), clamped to its page;
  // a side that is not a number keeps its current value. Space metadata, like
  // the page size: no model edit, no undo step.
  setMasterMargins: (spaceId, margins) => {
    const { spaces } = get();
    const space = spaces[spaceId];
    if (!space?.master) return;
    const now = masterMargins(space.master);
    const next = clampMasterMargins(space.master.size, margins, now);
    if ((['top', 'right', 'bottom', 'left'] as const).every((k) => next[k] === now[k])) return;
    set({ spaces: { ...spaces, [spaceId]: { ...space, master: { ...space.master, margins: next } } } });
  },

  // Resolve a master Space's model whether it is parked or currently active
  // (the sheet renderer + exporters read the master's content through this).
  masterModelById: (spaceId) => {
    const { spaces, activeSpaceId, inactiveSpaceData, model } = get();
    if (!spaces[spaceId]?.master) return null;
    if (spaceId === activeSpaceId) return model;
    return inactiveSpaceData[spaceId]?.model ?? null;
  },

  // Every master resolved for rendering/export: id → { size, model }. Built on
  // demand (cheap: no copies) and handed to `sheetToSvg` / `sheetsToPdf` /
  // the on-screen SheetView, which stay store-free.
  mastersForRender: () => {
    const { spaces } = get();
    const out: Record<string, { size: PaperSize; model: SceneModel }> = {};
    for (const space of Object.values(spaces)) {
      if (!space.master) continue;
      const model = get().masterModelById(space.id);
      if (model) out[space.id] = { size: space.master.size, model };
    }
    return out;
  },

  // Every 2D drawing resolved for the sheet renderers (A4): id -> its model
  // and flattened DXF underlays, the `mastersForRender` sibling.
  itemsForRender: () => buildItemDrawings(get()),
  };
};
