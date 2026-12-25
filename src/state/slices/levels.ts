/**
 * Levels slice (P2-T4): storey CRUD + the active level. Level definitions are
 * model data (undoable, persisted); `activeLevelId` is transient view state
 * (like `activeGroupId`) that scopes the plan filter (P2-T5). Every element
 * assigns to a level via `levelId` (default `level-0`); deleting an occupied
 * level reassigns its occupants rather than orphaning them, and the last level
 * can never be deleted (every model keeps at least `level-0`).
 */
import {
  makeId,
  orderedLevels,
  levelHeight,
  cascadeHeightInList,
  byLevelOrder,
  resolveSelectionTargets,
  resolvePlaceableRefs,
  hasPlaceable,
  LEVEL_0_ID,
  isFreeOpening,
  type Id,
  type Level,
  type LevelVisible,
  type PlaceableRefs,
  type SceneModel,
  type View,
  editCrossesItself,
  removeViewsOfSource,
  retargetInteriorMarkers,
  retargetKitAnnoLevel,
  retargetLevelAnnotations,
  normalizePlanDisplay,
  viewOf,
} from '@core/index';
import { freeformHomeElevations, followHomeStoreys } from '@core/freeform/storey';
import { rehomePlanting } from '@core/planting/ground';
import type { AppState } from '../store';
import { SELF_CROSSING_NOTICE } from './draw';
import { driftOf, settingsViewOf } from '@state/workingCopy';
import { setHiddenDxfLayersImperative } from '@state/dxf/dxfDrawings';
import type { StoreSlice } from './types';

/**
 * A storey going away: its beams and columns move to `fallback` (as stairs do),
 * and a column whose top was linked to it drops the link target, so the top
 * falls back to the next storey above instead of pointing at nothing.
 */
export const reassignStructural = (m: SceneModel, levelId: Id, fallback: Id): void => {
  for (const x of Object.values(m.structuralMembers ?? {})) {
    if ((x.levelId ?? LEVEL_0_ID) === levelId) x.levelId = fallback;
    if (x.kind === 'column' && x.topLevelId === levelId) delete x.topLevelId;
  }
};

/** A storey going away: its free doors and windows (v118) move to `fallback`, keeping their heights above the floor. */
export const reassignFreeOpenings = (m: SceneModel, levelId: Id, fallback: Id): void => {
  for (const o of Object.values(m.openings ?? {})) if (isFreeOpening(o) && o.levelId === levelId) o.levelId = fallback;
};

/** A storey going away: its site marks move to `fallback`, so they stay drawn, picked and printed. */
export const reassignSiteMarks = (m: SceneModel, levelId: Id, fallback: Id): void => {
  for (const a of Object.values(m.annotations)) if (a.kind === 'siteMark' && a.levelId === levelId) a.levelId = fallback;
};

/** After a storey delete took its views (D3), stop showing a view that is gone. */
const dropDeletedActiveViews = (get: () => AppState, set: (p: Partial<AppState>) => void): void => {
  const { model, activeViewId, activeView3dId } = get();
  if (activeViewId && !model.views[activeViewId]) set({ activeViewId: null });
  if (activeView3dId && !model.views[activeView3dId]) set({ activeView3dId: null });
};

/**
 * Pick the storey new elements go to from the status bar. A plan view of
 * another storey is left first, so the plan tile follows the chosen storey
 * (its title then names it) and never keeps showing a storey that is no
 * longer the one being edited.
 */
export const chooseEditStorey = (s: Pick<AppState, 'model' | 'activeViewId' | 'setActiveView' | 'setActiveLevel'>, levelId: Id): void => {
  if (!s.model.levels[levelId]) return;
  const v = s.activeViewId ? viewOf(s, s.activeViewId) : undefined;
  const left = v && v.kind === 'plan' && v.levelId && v.levelId !== levelId ? v.id : null;
  // Read before leaving: leaving resets the scale, and a scale-only change
  // still counts as unsaved.
  const before = left ? live?.get() : undefined;
  if (left) s.setActiveView(null);
  s.setActiveLevel(levelId);
  if (left) unlinkLeftView(left, before);
};

/**
 * The live store of the levels slice, so `chooseEditStorey` (which gets a
 * state snapshot from its callers) can read the tiles as they are after the
 * storey change. Set when the slice is created.
 */
let live: { get: () => AppState; set: (p: Partial<AppState>) => void } | null = null;

/**
 * The working copy of a plain storey: no view linked, every layer shown, no
 * works status, no layer combination, the browser's default scale (D9 A).
 * Leaving a view for a plain storey drops what the view had applied (OQ-22 A,
 * UI-55). A 2D view never set the 3D style (K-24), so the 3D tiles keep
 * theirs unless the view left was a 3D view.
 */
export const plainStoreyWorkingPatch = (left: View | undefined): Partial<AppState> => ({
  settingsViewId: null,
  hiddenLayerIds: {},
  workingLayerPresetId: null,
  activeRenovationFilterId: null,
  workingScale: null,
  ...(left?.kind === '3d' ? { activeStyle3dId: null } : {}),
});

/**
 * The live 2D tile left a saved view for a plain storey (the status bar,
 * Storey Up / Down, the Storeys window, a storey row in the Navigator): when
 * the view settings were that view's and no tile shows it any more, unlink
 * them and drop the view's settings with them, so the plain storey draws with
 * the plain-storey defaults (D9 A, OQ-22 A) and no tile keeps naming a view
 * nothing shows. Unsaved changes to the view are announced as dropped, as
 * opening another view does. `before` is the store as it was before the
 * caller left the view: leaving resets the scale, and a tile change may have
 * unlinked the view already (only the link), so the link and the drift are
 * read from it.
 */
export const unlinkLeftView = (viewId: Id, before?: AppState): void => {
  if (!live) return;
  const s = live.get();
  const was = before ?? s;
  if (was.settingsViewId !== viewId) return;
  // Linked to another view since: that view's settings stay.
  if (s.settingsViewId !== viewId && s.settingsViewId !== null) return;
  if (viewShown(s, viewId)) return;
  const view = settingsViewOf(was) ?? undefined;
  if (view && driftOf(was).length) s.setNotice(`Unsaved changes to ${view.name} dropped`);
  live.set(plainStoreyWorkingPatch(view));
  setHiddenDxfLayersImperative({});
};

/** Whether a tile, or the shared 2D or 3D viewpoint, still shows `viewId`. */
export const viewShown = (s: Pick<AppState, 'activeViewId' | 'activeView3dId' | 'tiles'>, viewId: Id): boolean =>
  s.activeViewId === viewId ||
  s.activeView3dId === viewId ||
  Object.values(s.tiles.tiles).some((t) => t.item.refId === viewId);

/**
 * The tile path's form of `unlinkLeftView`: when a tile action (`before` to
 * `after`, the shared viewpoint already mirrored) took the last tile or
 * shared viewpoint off the linked view, the patch that unlinks it; else null.
 */
export const leftViewUnlinked = (before: AppState, after: AppState): Partial<AppState> | null => {
  const id = after.settingsViewId;
  if (!id || before.settingsViewId !== id) return null;
  return viewShown(before, id) && !viewShown(after, id) ? { settingsViewId: null } : null;
};

type LevelsSlice = Pick<
  AppState,
  | 'activeLevelId'
  | 'setActiveLevel'
  | 'addLevel'
  | 'renameLevel'
  | 'setLevelElevation'
  | 'setLevelHeight'
  | 'setLevelViewRange'
  | 'updatePlanRegion'
  | 'deleteLevel'
  | 'applyLevels'
  | 'assignToLevel'
  | 'assignSelectionToLevel'
  | 'setSelectionLevelSpan'
  | 'setSelectionAllLevels'
>;

/** Rebuild a model's `levels` map (in place) from an ordered list of levels,
 *  emitting clean plain objects and dropping absent `height`. */
const writeLevels = (m: SceneModel, levels: Level[]): void => {
  const before = m.levels;
  m.levels = {};
  for (const l of levels) {
    // v73 plan view range: the storey list (the Levels window's draft) never
    // edits it and may hold a stale copy, so an existing storey keeps its
    // current values; it's set through `setLevelViewRange`.
    const prev = before[l.id];
    const cutHeight = prev ? prev.cutHeight : l.cutHeight;
    const viewDepth = prev ? prev.viewDepth : l.viewDepth;
    const viewTop = prev ? prev.viewTop : l.viewTop;
    // v110: the same for "show in sections" (set through `setLevelViewRange`).
    const showInSections = prev ? prev.showInSections : l.showInSections;
    m.levels[l.id] = {
      id: l.id,
      name: l.name,
      elevation: l.elevation,
      ...(l.height != null ? { height: l.height } : {}),
      ...(cutHeight != null ? { cutHeight } : {}),
      ...(viewDepth != null ? { viewDepth } : {}),
      ...(viewTop != null ? { viewTop } : {}),
      ...(showInSections === false ? { showInSections: false } : {}),
    };
  }
};

/** Every placeable element record (`LevelVisible`) named by `refs`, looked up
 *  live in `m` so the callback can mutate its storey-visibility fields. */
const eachPlaceable = (
  m: SceneModel,
  refs: PlaceableRefs,
  fn: (el: LevelVisible) => void,
  homeLevelId?: Id,
): void => {
  for (const id of refs.extrusionIds) { const e = m.extrusions[id]; if (e) fn(e); }
  for (const id of refs.revolveIds) { const r = m.revolves[id]; if (r) fn(r); }
  for (const id of refs.wallIds) { const w = m.walls[id]; if (w) fn(w); }
  for (const id of refs.terrainIds) { const t = m.terrains[id]; if (t) fn(t); }
  for (const id of refs.groupIds) { const g = m.groups[id]; if (g) fn(g); }
  for (const id of refs.openPathIds) { const p = m.profiles[id]; if (p) fn(p); }
  for (const id of refs.filledRegionIds) { const fr = m.filledRegions[id]; if (fr) fn(fr); }
  for (const id of refs.importedModelIds) { const im = m.importedModels[id]; if (im) fn(im); }
  for (const id of refs.textIds) {
    const a = m.annotations[id];
    if (a?.kind !== 'text') continue;
    // A legacy note has no home storey; pin it to the storey the edit is made
    // on, so "Home only" / a range means the level the user is looking at.
    if (a.levelId == null && homeLevelId) a.levelId = homeLevelId;
    fn(a);
  }
};

/** The full placeable selection (single pick + marquee) from the live store. */
const selectionPlaceables = (s: AppState): PlaceableRefs =>
  resolvePlaceableRefs(s.model, {
    edgeIds: s.selectedEdgeIds,
    extrusionId: s.selectedExtrusionId,
    revolveId: s.selectedRevolveId,
    terrainId: s.selectedTerrainId,
    wallId: s.selectedWallId,
    groupId: s.selectedGroupId,
    annotationId: s.selectedAnnotationId,
    filledRegionId: s.selectedFilledRegionId,
    importedModelId: s.selectedImportedModelId,
    openingId: s.selectedOpeningId,
    multi: s.multiSelection,
  });

export const createLevelsSlice: StoreSlice<LevelsSlice> = (set, get, commit) => {
  live = { get, set };
  return {
  activeLevelId: LEVEL_0_ID,

  setActiveLevel: (levelId) => {
    // Switching level is a navigation to model space: it also closes any open
    // sheet, so the sheet overlay never sits on top of a freshly chosen plan.
    if (get().model.levels[levelId]) set({ activeLevelId: levelId, activeSheetId: null });
  },

  addLevel: (name, elevation) => {
    const id = makeId('level');
    const m0 = get().model;
    const ordered = orderedLevels(m0);
    const top = ordered[ordered.length - 1];
    // Default a new storey directly above the current top (its elevation + height).
    const z = elevation ?? (top ? top.elevation + levelHeight(m0, top.id) : 0);
    const trimmed = name?.trim() || `Level ${Object.keys(m0.levels).length}`;
    commit((m) => {
      m.levels[id] = { id, name: trimmed, elevation: z };
      return m;
    });
    return id;
  },

  renameLevel: (levelId, name) =>
    commit((m) => {
      const l = m.levels[levelId];
      const trimmed = name.trim();
      if (l && trimmed) l.name = trimmed;
      return m;
    }),

  setLevelElevation: (levelId, elevation) =>
    commit((m) => {
      const l = m.levels[levelId];
      if (!l) return m;
      // Free forms hold world heights: the ones homed here move with the storey.
      const homes = freeformHomeElevations(m);
      l.elevation = elevation;
      followHomeStoreys(m, homes);
      return m;
    }),

  // Set a level's "height to next" — the gap up to the storey above — cascading
  // the levels above so they keep their spacing (see `cascadeHeightInList`). The
  // top level (none above) stores an explicit `height` instead.
  setLevelHeight: (levelId, height) => {
    const m0 = get().model;
    if (!m0.levels[levelId]) return;
    const next = cascadeHeightInList(Object.values(m0.levels), levelId, height);
    commit((m) => {
      const homes = freeformHomeElevations(m);
      writeLevels(m, next);
      followHomeStoreys(m, homes); // the storeys above cascade, and their free forms with them
      return m;
    });
  },

  // Plan view range (v73). A non-finite / negative value clears the field to
  // its default (cut 1200 above the level, depth 0).
  setLevelViewRange: (levelId, patch) =>
    commit((m) => {
      const l = m.levels[levelId];
      if (!l) return m;
      if ('cutHeight' in patch) {
        if (patch.cutHeight != null && Number.isFinite(patch.cutHeight)) l.cutHeight = patch.cutHeight;
        else delete l.cutHeight;
      }
      if ('viewDepth' in patch) {
        if (patch.viewDepth != null && Number.isFinite(patch.viewDepth) && patch.viewDepth >= 0) l.viewDepth = patch.viewDepth;
        else delete l.viewDepth;
      }
      if ('viewTop' in patch) {
        if (patch.viewTop != null && Number.isFinite(patch.viewTop) && patch.viewTop >= 0) l.viewTop = patch.viewTop;
        else delete l.viewTop;
      }
      // v110: only `false` is stored (absent = the datum shows in sections).
      if ('showInSections' in patch) {
        if (patch.showInSections === false) l.showInSections = false;
        else delete l.showInSections;
      }
      return m;
    }),

  updatePlanRegion: (id, patch) => {
    // An outline that crosses itself is refused, as the draw tool refuses it.
    const own = get().model.planRegions?.[id];
    if (patch?.outline && own && editCrossesItself(own.outline, patch.outline)) {
      get().setNotice(SELF_CROSSING_NOTICE);
      return;
    }
    // A deleted region takes its selection and palette with it.
    if (patch === null && get().selectedPlanRegionId === id)
      set({ selectedPlanRegionId: null, ...(get().palette?.target.kind === 'planRegion' ? { palette: null } : {}) });
    commit((m) => {
      const r = m.planRegions?.[id];
      if (!r) return m;
      if (patch === null) {
        delete m.planRegions![id];
        return m;
      }
      if (patch.cutHeight != null && Number.isFinite(patch.cutHeight)) r.cutHeight = patch.cutHeight;
      if ('viewDepth' in patch) {
        if (patch.viewDepth != null && Number.isFinite(patch.viewDepth) && patch.viewDepth >= 0) r.viewDepth = patch.viewDepth;
        else delete r.viewDepth;
      }
      if ('viewTop' in patch) {
        if (patch.viewTop != null && Number.isFinite(patch.viewTop) && patch.viewTop >= 0) r.viewTop = patch.viewTop;
        else delete r.viewTop;
      }
      if (patch.outline && patch.outline.length >= 3) r.outline = patch.outline;
      if (patch.name !== undefined) r.name = patch.name;
      return m;
    });
  },

  deleteLevel: (levelId) => {
    const m0 = get().model;
    if (Object.keys(m0.levels).length <= 1) return; // keep at least one storey
    if (!m0.levels[levelId]) return;
    // Reassign occupants to the nearest remaining level (below by elevation, else
    // the lowest), so no element is left pointing at a deleted storey.
    const remaining = orderedLevels(m0).filter((l) => l.id !== levelId);
    const gone = m0.levels[levelId];
    const fallback =
      [...remaining].reverse().find((l) => l.elevation <= gone.elevation)?.id ?? remaining[0].id;
    commit((m) => {
      const homes = freeformHomeElevations(m);
      rehomePlanting(m, new Map([[levelId, fallback]]));
      for (const ex of Object.values(m.extrusions)) if ((ex.levelId ?? LEVEL_0_ID) === levelId) ex.levelId = fallback;
      for (const g of Object.values(m.groups)) if (g.levelId === levelId) g.levelId = fallback;
      for (const t of Object.values(m.terrains)) if (t.levelId === levelId) t.levelId = fallback;
      for (const st of Object.values(m.stairs ?? {})) if (st.levelId === levelId) st.levelId = fallback;
      for (const rf of Object.values(m.roofs ?? {})) if ((rf.levelId ?? LEVEL_0_ID) === levelId) rf.levelId = fallback;
      for (const rm of Object.values(m.rooms ?? {})) if ((rm.levelId ?? LEVEL_0_ID) === levelId) rm.levelId = fallback;
      for (const rl of Object.values(m.railings ?? {})) if ((rl.levelId ?? LEVEL_0_ID) === levelId) rl.levelId = fallback;
      for (const ff of Object.values(m.freeforms ?? {})) if ((ff.levelId ?? LEVEL_0_ID) === levelId) ff.levelId = fallback;
      for (const p of Object.values(m.lamps ?? {})) if ((p.levelId ?? LEVEL_0_ID) === levelId) p.levelId = fallback;
      reassignStructural(m, levelId, fallback);
      reassignFreeOpenings(m, levelId, fallback);
      reassignSiteMarks(m, levelId, fallback);
      retargetInteriorMarkers(m, levelId, fallback);
      retargetKitAnnoLevel(m, levelId, fallback);
      retargetLevelAnnotations(m, levelId, fallback);
      delete m.levels[levelId];
      // A re-homed free form lands on its new storey's floor, as a re-homed slab does.
      followHomeStoreys(m, homes);
      // A storey's plan regions belong to its plan: they go with it.
      for (const r of Object.values(m.planRegions ?? {})) if (r.levelId === levelId) delete m.planRegions![r.id];
      // D3: a storey's plan views and their drawings go with it, in this one commit.
      removeViewsOfSource(m, { kind: 'storey', levelId });
      // Per-storey plan display rules (v108) naming the storey go with it.
      normalizePlanDisplay(m);
      return m;
    });
    if (get().activeLevelId === levelId) set({ activeLevelId: fallback });
    dropDeletedActiveViews(get, set);
  },

  // Commit a whole edited level list in one undoable step — the batch apply
  // behind the Levels window's draft. Levels keep their id across the edit, so
  // only *removed* ids need their occupants reassigned (to the nearest surviving
  // level below by RL, else the lowest). The active level is repointed if it was
  // deleted. New levels carry client-generated ids and simply appear.
  applyLevels: (levels) => {
    const m0 = get().model;
    if (levels.length === 0) return; // never wipe out every storey
    const keptIds = new Set(levels.map((l) => l.id));
    const removed = Object.keys(m0.levels).filter((id) => !keptIds.has(id));
    const ordered = [...levels].sort(byLevelOrder);
    const fallbackFor = (elev: number): string =>
      [...ordered].reverse().find((l) => l.elevation <= elev)?.id ?? ordered[0].id;
    commit((m) => {
      const homes = freeformHomeElevations(m);
      const homeOf = new Map(removed.map((rid) => [rid, fallbackFor(m.levels[rid]?.elevation ?? 0)]));
      rehomePlanting(m, homeOf);
      for (const [rid, fb] of homeOf) {
        for (const ex of Object.values(m.extrusions)) if ((ex.levelId ?? LEVEL_0_ID) === rid) ex.levelId = fb;
        for (const g of Object.values(m.groups)) if (g.levelId === rid) g.levelId = fb;
        for (const t of Object.values(m.terrains)) if (t.levelId === rid) t.levelId = fb;
        for (const st of Object.values(m.stairs ?? {})) if (st.levelId === rid) st.levelId = fb;
        for (const rf of Object.values(m.roofs ?? {})) if ((rf.levelId ?? LEVEL_0_ID) === rid) rf.levelId = fb;
        for (const rm of Object.values(m.rooms ?? {})) if ((rm.levelId ?? LEVEL_0_ID) === rid) rm.levelId = fb;
        for (const rl of Object.values(m.railings ?? {})) if ((rl.levelId ?? LEVEL_0_ID) === rid) rl.levelId = fb;
        for (const ff of Object.values(m.freeforms ?? {})) if ((ff.levelId ?? LEVEL_0_ID) === rid) ff.levelId = fb;
        for (const p of Object.values(m.lamps ?? {})) if ((p.levelId ?? LEVEL_0_ID) === rid) p.levelId = fb;
        reassignStructural(m, rid, fb);
        reassignFreeOpenings(m, rid, fb);
        reassignSiteMarks(m, rid, fb);
        retargetInteriorMarkers(m, rid, fb);
        retargetKitAnnoLevel(m, rid, fb);
        retargetLevelAnnotations(m, rid, fb);
        removeViewsOfSource(m, { kind: 'storey', levelId: rid }); // D3
        for (const r of Object.values(m.planRegions ?? {})) if (r.levelId === rid) delete m.planRegions![r.id];
      }
      writeLevels(m, levels);
      // Free forms follow their storey: a changed elevation, or the storey a removed one handed them to.
      followHomeStoreys(m, homes);
      // Per-storey plan display rules (v108) naming a removed storey go with it.
      normalizePlanDisplay(m);
      return m;
    });
    dropDeletedActiveViews(get, set);
    if (!get().model.levels[get().activeLevelId]) set({ activeLevelId: ordered[0].id });
  },

  assignToLevel: (extrusionIds, levelId) =>
    commit((m) => {
      if (!m.levels[levelId]) return m;
      for (const id of extrusionIds) {
        const ex = m.extrusions[id];
        if (ex) ex.levelId = levelId;
      }
      return m;
    }),

  assignSelectionToLevel: (levelId) => {
    const s = get();
    if (!s.model.levels[levelId]) return;
    // Resolve the current selection to the entities a level can own: a selected
    // group directly, terrains, solids (a face / the edges' solids), and open
    // paths (the edges' polyline profiles).
    const { extrusionIds, openPathIds, terrainIds } = resolveSelectionTargets(s.model, {
      edgeIds: s.selectedEdgeIds,
      extrusionId: s.selectedExtrusionId,
      terrainId: s.selectedTerrainId,
    });
    const groupId = s.selectedGroupId;
    // A selected text note re-homes like any other placeable.
    const textId =
      s.selectedAnnotationId && s.model.annotations[s.selectedAnnotationId]?.kind === 'text'
        ? s.selectedAnnotationId
        : null;
    // Free doors and windows (v118), single pick or marquee; a hosted one stays on its wall's storey.
    const { openingIds } = selectionPlaceables(s);
    if (extrusionIds.length === 0 && openPathIds.length === 0 && terrainIds.length === 0 && !groupId && !textId && openingIds.length === 0)
      return;
    commit((m) => {
      for (const id of extrusionIds) {
        const ex = m.extrusions[id];
        if (ex) ex.levelId = levelId;
      }
      for (const id of openPathIds) {
        const p = m.profiles[id];
        if (p) p.levelId = levelId;
      }
      for (const id of terrainIds) {
        const t = m.terrains[id];
        if (t) t.levelId = levelId;
      }
      if (groupId && m.groups[groupId]) m.groups[groupId].levelId = levelId;
      if (textId) {
        const a = m.annotations[textId];
        if (a?.kind === 'text') a.levelId = levelId;
      }
      for (const id of openingIds) {
        const o = m.openings?.[id];
        if (o && isFreeOpening(o)) o.levelId = levelId;
      }
      return m;
    });
  },

  // Set the **relative storey span** (`above` up / `below` down from home) on every
  // placeable in the selection — solids, walls, terrains, groups, and open paths
  // alike. 0/0 = home only, so it drops the field to keep the model clean; any span
  // clears `allLevels` (the two are exclusive). Counts are clamped to ≥ 0 integers.
  setSelectionLevelSpan: (above, below) => {
    const refs = selectionPlaceables(get());
    if (!hasPlaceable(refs)) return;
    const a = Math.max(0, Math.floor(above));
    const b = Math.max(0, Math.floor(below));
    commit((m) => {
      eachPlaceable(m, refs, (el) => {
        delete el.allLevels;
        if (a === 0 && b === 0) delete el.levelSpan;
        else el.levelSpan = { above: a, below: b };
      }, get().activeLevelId);
      return m;
    });
  },

  // Toggle "show on every storey" on the selection. Turning it on clears any
  // relative span (the two are exclusive); turning it off drops back to home only.
  setSelectionAllLevels: (on) => {
    const refs = selectionPlaceables(get());
    if (!hasPlaceable(refs)) return;
    commit((m) => {
      eachPlaceable(m, refs, (el) => {
        if (on) {
          el.allLevels = true;
          delete el.levelSpan;
        } else {
          delete el.allLevels;
        }
      }, get().activeLevelId);
      return m;
    });
  },
  };
};
