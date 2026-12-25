/**
 * Plan print inputs the pure core exporters cannot compute themselves
 * (G13 print parity): the hidden-line projections of revolves, sweeps, lofts,
 * tilted extrusions and imported models need the HLR engine (three.js), so
 * the UI-layer export commands call this first and pass the result in
 * `SheetRenderOptions`, as they do for section beyond lines (sectionExport.ts).
 *
 * The plan cut switch is the display's own (View ▸ Plan Cut), so a printed
 * plan draws what the plan on screen draws.
 */
import {
  type SceneModel,
  type Id,
  type MeshData,
  type View,
  type PlanPrintOptions,
  planProjectionJobs,
  projectionJobMeshes,
  renoContext,
  hiddenLayerMap,
  resolveViewSettings,
  modelViewOf,
} from '@core/index';
import { useDisplayPrefs } from '@state/displayPrefs';
import { hlrSegmentsNow, warmHlrContents } from './hlrCache';
import type { PlanSegments } from './hlr';
import { precomputeView3d } from './view3dExport';

/**
 * HLR plan segments for every projected solid of the plan views placed on
 * `sheetIds`, keyed by job id (one run per solid, shared by every view and
 * group instance that shows it). Each view's storey, hidden layers and
 * renovation filter pick the jobs, as the sheet will.
 */
export const precomputePlanProjections = (model: SceneModel, sheetIds: Id[]): Record<Id, Float32Array> =>
  precomputePlanProjectionsForViews(model, sheetPlanViews(model, sheetIds));

/** The projected solids' meshes of the plan views among `views`, by job id. */
const planViewMeshes = (model: SceneModel, views: View[]): Map<Id, MeshData[]> => {
  const meshes = new Map<Id, MeshData[]>();
  for (const view of views) {
    if (view.kind !== 'plan' || view.sectionLineId) continue;
    const jobs = planProjectionJobs(model, {
      levelId: view.levelId ?? 'level-0',
      reno: renoContext(model, resolveViewSettings(view, model).renovationFilterId),
      hidden: hiddenLayerMap(resolveViewSettings(view, model)),
      // Every job the print may draw, plan cut on or off (v108: a placed object as a projection).
      cutOn: true,
      cutHeight: view.cutHeight,
    });
    for (const [id, m] of projectionJobMeshes(jobs)) meshes.set(id, m);
  }
  return meshes;
};

/** The plan views placed on `sheetIds`. */
const sheetPlanViews = (model: SceneModel, sheetIds: Id[]): View[] => {
  const views: View[] = [];
  for (const sheetId of sheetIds) {
    const sheet = model.sheets[sheetId];
    if (!sheet) continue;
    for (const vp of Object.values(sheet.viewports)) {
      const view = model.views[vp.viewId];
      if (view && modelViewOf(model, vp)) views.push(view);
    }
  }
  return views;
};

/**
 * Stage 17: before printing `sheetIds`, project their plans' heavy solids in
 * the HLR worker pool, in parallel and off the main thread (hlrCache
 * `warmHlrContents`); the synchronous print then reads the results. Resolves
 * with the number of contents projected (0 without workers: the print
 * computes everything itself, as before).
 */
export const warmPlanProjections = (model: SceneModel, sheetIds: Id[]): Promise<number> =>
  warmHlrContents(planViewMeshes(model, sheetPlanViews(model, sheetIds)).values());

/** HLR plan segments for the projected solids of the plan views among `views` (a DXF of one view). */
export const precomputePlanProjectionsForViews = (model: SceneModel, views: View[]): Record<Id, Float32Array> => {
  const meshes = planViewMeshes(model, views);
  const out: Record<Id, Float32Array> = {};
  // Stage 17: one HLR per content (N placements of one imported def share it),
  // and none for a solid the screen already projected.
  const seen = new Map<string, PlanSegments>();
  for (const [id, m] of meshes) {
    if (m.length === 0) continue;
    try {
      out[id] = hlrSegmentsNow(m, 'plan', id, seen);
    } catch {
      // A solid the engine cannot project prints without its projection;
      // the rest of the sheet still prints.
    }
  }
  return out;
};

/**
 * The plan print options for exporting `sheetIds`: the display's plan cut
 * switch, the projections, and the 3D views' hidden-line drawings (G22).
 */
export const planPrintOptionsFor = (model: SceneModel, sheetIds: Id[]): PlanPrintOptions => ({
  planCut: useDisplayPrefs.getState().planCut,
  planProjections: precomputePlanProjections(model, sheetIds),
  view3d: precomputeView3d(model, sheetIds),
});

/**
 * The plan print options for publishing an issue: the projections, and the
 * plan cut off whatever the display shows, so an issue's recorded PDF and SVG
 * never depend on a display switch.
 */
export const issuePlanPrintOptions = (model: SceneModel, sheetIds: Id[]): PlanPrintOptions => ({
  planCut: false,
  planProjections: precomputePlanProjections(model, sheetIds),
  view3d: precomputeView3d(model, sheetIds),
});
