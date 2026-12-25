/**
 * Plan cut jobs and the horizontal cut of one (solid, view-range area) piece:
 * the part of the plan cut (v73) that needs no hidden-line engine. Shared by
 * the canvas (render/scene2d/PlanCut2D.tsx) and the sheet emitters
 * (export/planPrint.ts), so a printed cut poché is the poché on screen.
 *
 * Pure module: no three.js, no React.
 */
import type { Id, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MeshData } from '../mesh/extrude';
import type { CutRegion } from '../geometry/meshSection';
import { invertTransform } from '../geometry/transform';
import { cachedSectionMeshes, gatherSectionJobs, type SectionMeshSource } from './sectionScene';
import { sharedElementMeshes } from '../mesh/sharedElementMeshes';
import { isSealedTable } from '../deps/depsIndex';
import { drawsPlanSymbol } from '../objectTypes/planSymbol';
import { planDisplayCarrierOf, planDisplayResolver } from './planDisplay';
import {
  planCutMesh,
  clipCutRegionsToArea,
  clipSegmentsToArea,
  chainsToSegments,
  cutOutlineMinusSpans,
  meshZRange,
  meshPlanBounds,
  bboxNeedsClip,
  areaReachesBbox,
  wallSeamSpans,
  OVERHEAD_EPS,
  planRangeAreas,
  isElementOnStorey,
  type PlanRangeArea,
  type SeamSpan,
} from './planCut';
import { resolveWallBands } from '../wall/junctions';
import { importedProjectionMesh } from '../mesh/imported';
import { stairStoreyRole } from '../stairs/style';
import { isLayerHidden, buildLevelIndex } from '../model';

// ---------------------------------------------------------------- stage 15 caches

const prunedFor = new WeakSet<object>();
/** The plan cut's bodies: the shared per-element cache (sectionScene.ts cachedSectionMeshes). */
export const planCutMeshSource: SectionMeshSource = cachedSectionMeshes;

/** Each mesh's height range, kept per mesh object (meshes here are never written in place). */
const zRanges = new WeakMap<MeshData, { min: number; max: number } | null>();
const cachedZRange = (m: MeshData): { min: number; max: number } | null => {
  if (zRanges.has(m)) return zRanges.get(m)!;
  const r = meshZRange(m);
  zRanges.set(m, r);
  return r;
};
const planBounds = new WeakMap<MeshData, ReturnType<typeof meshPlanBounds>>();
const cachedPlanBounds = (m: MeshData): ReturnType<typeof meshPlanBounds> => {
  if (planBounds.has(m)) return planBounds.get(m)!;
  const b = meshPlanBounds(m);
  planBounds.set(m, b);
  return b;
};

type Gathered = ReturnType<typeof gatherSectionJobs>;
/** The gather, once per published model and layer set: every storey of a plan (and print) shares it. */
const gathers = new WeakMap<SceneModel, Map<string, Gathered>>();
/** Gathers run and reused (tests, probes). */
export const planCutGatherStats = { runs: 0, reused: 0 };

const planCutGather = (model: SceneModel, hiddenLayerIds: Record<Id, boolean>): Gathered => {
  // Per model only for a published model, and not while solid operations exist: a boolean target's body
  // depends on whether the CSG engine has loaded, which the model does not say.
  const published =
    isSealedTable(model.extrusions) && isSealedTable(model.walls) && isSealedTable(model.groups) && Object.keys(model.solidOps ?? {}).length === 0;
  const key = Object.keys(hiddenLayerIds).filter((k) => hiddenLayerIds[k]).sort().join('|');
  if (published) {
    const hit = gathers.get(model)?.get(key);
    if (hit) {
      planCutGatherStats.reused++;
      return hit;
    }
  }
  planCutGatherStats.runs++;
  if (!prunedFor.has(model.walls) || !prunedFor.has(model.extrusions)) {
    sharedElementMeshes.prune(model);
    prunedFor.add(model.walls);
    prunedFor.add(model.extrusions);
  }
  const out = gatherSectionJobs(model, hiddenLayerIds, {
    terrains: false,
    stairParts: false,
    openingBodies: false,
    slabLayers: false,
    imported: false,
    plants: false,
    meshes: planCutMeshSource,
  }).filter((j) => !model.terrains[j.solidId]);
  if (published) {
    let byKey = gathers.get(model);
    if (!byKey) gathers.set(model, (byKey = new Map()));
    byKey.set(key, out);
  }
  return out;
};

/** Plan placement of a job cut in its own frame (imported models). */
export interface PlanCutPlace {
  position: Vec2;
  rotation: number;
  /** World height of the frame's z = 0. */
  baseZ: number;
}

/** One solid to cut, before the render layer adds its stair helpers. */
export interface PlanCutJobBase {
  id: Id;
  /** The selectable element this job belongs to (`group/member#i` → group). */
  selectId: Id;
  meshes: MeshData[];
  color?: string;
  /** Set when the job is a stair (projected as a flight, no poché). */
  stairId?: Id;
  /** Local frame: plan placement + base height (absent = world frame). */
  place?: PlanCutPlace;
  /** Walls: the band spans left undrawn, each with its neighbour's height range. */
  hidden?: SeamSpan[];
  /** Walls with `hidden`: the wall's own top (mesh z max). */
  top?: number;
}

/** The selectable element a section job id belongs to (`group/member#i` → group). */
export const planCutSelectIdOf = (jobId: Id): Id => jobId.split('#')[0].split('/')[0];

/**
 * Every solid of the model as plan-cut jobs for storey `levelId`: the section
 * jobs (group members baked to world, boolean targets as their cut bodies;
 * no terrain, stairs whole, typed opening bodies left out) plus imported
 * models in their own frame. A stair on the storey it arrives at is left out
 * (its plan symbol draws it there). Walls carry their seam spans.
 */
export const planCutJobs = (model: SceneModel, hiddenLayerIds: Record<Id, boolean>, levelId: Id): PlanCutJobBase[] =>
  jobsFrom(model, planCutGather(model, hiddenLayerIds), hiddenLayerIds, levelId);

/**
 * The elements set to draw as a projection on storey `levelId` (v105, v108)
 * that the plan cut would draw there if they were cut: their jobs reach a
 * piece of the storey's view range that draws something. Such an element is
 * projected on this storey whatever storey it belongs to, as the cut would
 * have drawn it (a tall tree homed on the ground storey shows on the floors
 * its range crosses). Read by planProjectionJobs and the plan's pick set.
 */
export const planCutProjectedReach = (
  model: SceneModel,
  hiddenLayerIds: Record<Id, boolean>,
  levelId: Id,
  cutHeight?: number,
): Set<Id> => {
  const ids = new Set<Id>();
  const jobs = jobsFrom(model, planCutGather(model, hiddenLayerIds), hiddenLayerIds, levelId, true);
  if (jobs.length === 0) return ids;
  const index = buildLevelIndex(model);
  for (const p of planCutPieces(jobs, planRangeAreas(model, levelId, cutHeight))) {
    const id = p.job.selectId;
    if (ids.has(id)) continue;
    if (planCutPieceDraws(p.job, p.area.range, isElementOnStorey(model, id, levelId, index))) ids.add(id);
  }
  return ids;
};

/** {@link planCutJobs} with every body built and nothing cached (the oracle of tests/stage15.test.ts). */
export const planCutJobsFull = (model: SceneModel, hiddenLayerIds: Record<Id, boolean>, levelId: Id): PlanCutJobBase[] =>
  jobsFrom(
    model,
    gatherSectionJobs(model, hiddenLayerIds, { terrains: false, stairParts: false, openingBodies: false, slabLayers: false, imported: false, plants: false }).filter(
      (j) => !model.terrains[j.solidId],
    ),
    hiddenLayerIds,
    levelId,
  );

/** `projected`: only the jobs left out because their element draws as a projection on this storey. */
const jobsFrom = (
  model: SceneModel,
  sectionJobs: Gathered,
  hiddenLayerIds: Record<Id, boolean>,
  levelId: Id,
  projected = false,
): PlanCutJobBase[] => {
  const bands = resolveWallBands(model);
  // Each wall's height range (its mesh z extent), for its neighbours' seams.
  const wallZ = new Map<Id, { min: number; max: number }>();
  for (const j of sectionJobs) {
    if (!model.walls[j.solidId]) continue;
    for (const m of j.meshes) {
      const r = cachedZRange(m);
      if (!r) continue;
      const z = wallZ.get(j.solidId);
      wallZ.set(j.solidId, z ? { min: Math.min(z.min, r.min), max: Math.max(z.max, r.max) } : r);
    }
  }
  const seamsOf = (id: Id): SeamSpan[] => wallSeamSpans(model.walls[id] ? bands.get(id) : undefined, (w) => wallZ.get(w));
  const out: PlanCutJobBase[] = [];
  // Plan display on this storey (v105, v108 rules): a group's setting covers its members.
  const displayOf = planDisplayResolver(model, levelId);
  for (const j of sectionJobs) {
    const selectId = planCutSelectIdOf(j.solidId);
    // A placed object with its own plan symbol is drawn by it, never cut (v90).
    if (drawsPlanSymbol(model.groups[selectId])) continue;
    // An element set to draw as a projection is never cut (v105): the plan draws its whole projection.
    if ((displayOf(planDisplayCarrierOf(model, selectId)) === 'projection') !== projected) continue;
    // A roof's downpipe is drawn on plans by its symbol (roofDownpipesOnPlan), never cut (R6).
    if (model.roofs?.[selectId] && j.solidId.includes('#downpipe:')) continue;
    const st = model.stairs?.[selectId];
    if (st && stairStoreyRole(model, st, levelId) === 'above') continue;
    const hidden = seamsOf(j.solidId);
    const top = wallZ.get(j.solidId)?.max;
    out.push({
      ...(hidden.length && top !== undefined ? { hidden, top } : {}),
      id: j.solidId,
      selectId,
      meshes: j.meshes,
      color: j.color,
      ...(st ? { stairId: st.id } : {}),
    });
  }
  for (const im of Object.values(model.importedModels)) {
    if (isLayerHidden(im.layerId, hiddenLayerIds) || (displayOf(im) === 'projection') !== projected) continue;
    const level = model.levels[im.levelId ?? ''] ?? Object.values(model.levels)[0];
    out.push({
      id: im.id,
      selectId: im.id,
      meshes: [importedProjectionMesh(model, im)],
      color: im.materialId ? model.materials[im.materialId]?.color : undefined,
      place: { position: im.position, rotation: im.rotation, baseZ: (level?.elevation ?? 0) + (im.baseOffset ?? 0) },
    });
  }
  return out;
};

const toLocal = (ring: Vec2[], place: PlanCutPlace): Vec2[] =>
  ring.map((p) => invertTransform({ position: place.position, rotation: place.rotation }, p));

/** A view-range area expressed in a job's own frame (unchanged for a world-frame job). */
export const localPlanArea = (area: PlanRangeArea, place: PlanCutPlace | undefined): PlanRangeArea => {
  if (!place) return area;
  return {
    ...area,
    range: {
      cutZ: area.range.cutZ - place.baseZ,
      bottomZ: area.range.bottomZ - place.baseZ,
      topZ: area.range.topZ - place.baseZ,
    },
    ...(area.inside ? { inside: toLocal(area.inside, place) } : {}),
    outside: area.outside.map((o) => toLocal(o, place)),
  };
};

/** One (job, area) pair to draw: the area in the job's frame, and whether results need clipping to it. */
export interface PlanCutPiece<J extends PlanCutJobBase = PlanCutJobBase> {
  key: string;
  job: J;
  area: PlanRangeArea;
  clip: boolean;
}

/**
 * Whether a job can draw anything in a view range (stage 15, the storey
 * filter): every part of a piece (the cut and the below projection, the
 * overhead and a stair's flight) needs a mesh reaching into
 * [min(bottom, cut), max(top, cut)] (planCut.ts cutAndBelowMeshes with
 * clipMeshToViewRange and planCutMesh, overheadMeshes, flightMeshes). A job
 * whose every mesh lies wholly below or wholly above it draws nothing there,
 * so its piece is left out before any cutting.
 */
export const jobReachesRange = (job: PlanCutJobBase, range: PlanRangeArea['range']): boolean => {
  const lo = Math.min(range.bottomZ, range.cutZ);
  const hi = Math.max(range.topZ, range.cutZ);
  for (const m of job.meshes) {
    const z = cachedZRange(m);
    if (z && z.max >= lo && z.min <= hi) return true;
  }
  return false;
};

/**
 * Whether a piece draws anything, from height ranges only: the cut and the
 * below projection (a mesh starting below the cut that reaches the range's
 * bottom), or, for a job of this storey (`onStorey`), the overhead (a mesh
 * starting in [cut, top)) or a stair's flight. The tests of
 * render/scene2d/PlanCut2D.tsx CutPiece (cutAndBelowMeshes, clipMeshToViewRange,
 * overheadMeshes, flightMeshes). Unlike {@link jobReachesRange} a solid based
 * at the top (the next storey's floor) draws nothing.
 */
export const planCutPieceDraws = (job: PlanCutJobBase, range: PlanRangeArea['range'], onStorey: boolean): boolean => {
  const overhead = onStorey && range.topZ > range.cutZ + OVERHEAD_EPS;
  for (const m of job.meshes) {
    const z = cachedZRange(m);
    if (!z) continue;
    if (z.min < range.cutZ - OVERHEAD_EPS && range.cutZ >= range.bottomZ && z.max >= range.bottomZ) return true;
    if (!overhead) continue;
    if (job.stairId ? z.min <= range.topZ && z.max >= range.bottomZ : z.min >= range.cutZ - OVERHEAD_EPS && z.min < range.topZ - OVERHEAD_EPS && z.max >= range.cutZ)
      return true;
  }
  return false;
};

/** Pieces left out by the storey filter (tests, probes). */
export const planCutPieceStats = { kept: 0, outOfRange: 0 };
/** The storey filter's switch (tests compare the output with it off). */
export const planCutStoreyFilter = { on: true };

/** The (job, area) pairs of a plan: each job with every area its plan bbox and height range reach. */
export const planCutPieces = <J extends PlanCutJobBase>(jobs: J[], areas: PlanRangeArea[]): PlanCutPiece<J>[] => {
  const out: PlanCutPiece<J>[] = [];
  for (const job of jobs) {
    let b: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    for (const m of job.meshes) {
      const mb = cachedPlanBounds(m);
      if (!mb) continue;
      b = b
        ? { minX: Math.min(b.minX, mb.minX), minY: Math.min(b.minY, mb.minY), maxX: Math.max(b.maxX, mb.maxX), maxY: Math.max(b.maxY, mb.maxY) }
        : mb;
    }
    if (!b) continue;
    for (const worldArea of areas) {
      const area = localPlanArea(worldArea, job.place);
      if (!areaReachesBbox(b, area)) continue;
      // The storey filter: a job wholly below or above this range draws nothing in it.
      if (planCutStoreyFilter.on && !jobReachesRange(job, area.range)) {
        planCutPieceStats.outOfRange++;
        continue;
      }
      planCutPieceStats.kept++;
      out.push({ key: `${job.id}@${area.id}`, job, area, clip: bboxNeedsClip(b, area) });
    }
  }
  return out;
};

/** The horizontal cut of one piece: poché regions, open chains (flat segments) and, for a wall with seams, its outline. */
export interface PlanCutPieceCut {
  regions: CutRegion[];
  chains: Float32Array;
  /** A wall with seams at the cut outlines as segments, seams left out (null = outline the regions). */
  outline: Float32Array | null;
}

/**
 * Cut `lower` (the meshes that take part in the cut, `cutAndBelowMeshes`) at
 * the area's cut height, clipped to the area when `clip`; `atCut` are the
 * wall seam spans that hold at this cut (`seamSpansAtCut`).
 */
export const planCutPieceCut = (
  lower: MeshData[],
  area: PlanRangeArea,
  clip: boolean,
  atCut: readonly [Vec2, Vec2][],
): PlanCutPieceCut => {
  const regions: CutRegion[] = [];
  const chains: Vec2[][] = [];
  for (const m of lower) {
    const c = planCutMesh(m, area.range.cutZ);
    regions.push(...c.regions);
    chains.push(...c.chains);
  }
  const kept = clip ? clipCutRegionsToArea(regions, area) : regions;
  return {
    regions: kept,
    chains: clip ? clipSegmentsToArea(chainsToSegments(chains), area) : chainsToSegments(chains),
    outline: atCut.length ? cutOutlineMinusSpans(kept, atCut) : null,
  };
};
