/**
 * Which solids a plan draws as hidden-line projections (Projections2D):
 * revolves, sweeps, lofts, free forms (v119), **tilted** extrusions, sloped or
 * rolled beams (v82, `structuralNeedsProjection`) and imported models, the
 * solids whose plan cannot be drawn from an authored profile. Shared by the
 * canvas and the sheet emitters; the projection itself needs the render
 * layer's HLR engine, so a printing caller computes it per job id
 * (render/projection/planExport.ts) and hands the segments in.
 *
 * Meshes are in each job's own frame: a top-level solid in world, an imported
 * model in its local frame (placed by position + plan rotation), a group
 * member in its group's local frame (placed by the group transform).
 *
 * Pure module: no three.js, no React.
 */
import { LEVEL_0_ID, type Id, type SceneModel, type RenovationStatus, type LevelVisible, type StructuralMember } from '../types';
import type { MeshData } from '../mesh/extrude';
import type { Vec2 } from '../geometry/vec2';
import { revolveSectionMeshes } from '../mesh/revolve';
import { buildSweepMesh } from '../mesh/sweep';
import { buildLoftMesh } from '../mesh/loft';
import { buildExtrusionMesh } from '../mesh/extrude';
import { importedProjectionMesh } from '../mesh/imported';
import { freeformMeshes } from '../mesh/freeform';
import { buildStructuralMesh } from '../structural';
import { defMemberIds, isGroupHidden } from '../group';
import { drawsPlanSymbol } from '../objectTypes/planSymbol';
import { isLayerHidden, isShownOnLevel, buildLevelIndex, isBooleanTarget, isOperator } from '../model';
import { solidCutBody } from '../boolean/display2d';
import { isRenoHidden, renoStyle, statusOf, type RenoContext } from '../renovation';
import { planDisplayResolver, type PlanDisplayCarrier } from './planDisplay';
import { planCutProjectedReach } from './planCutJobs';
import { copyId, translateMesh } from './sectionScene';
import { memberArrayOffsets } from '../objectMembers';

/** A renovation override look for a projection: its colour and line type. */
export interface ProjectionRenoLook {
  color?: string;
  lineTypeId?: Id;
}

export interface PlanProjectionJobs {
  top: { id: Id; meshes: MeshData[]; renoLook?: ProjectionRenoLook }[];
  imported: { id: Id; meshes: MeshData[]; position: Vec2; rotation: number; /** World height of the local frame's zero. */ baseZ: number; renoLook?: ProjectionRenoLook }[];
  grouped: { groupId: Id; renoLook?: ProjectionRenoLook; members: { id: Id; meshes: MeshData[] }[] }[];
}

/**
 * Which beams and columns get an HLR plan line beside their plan symbol (v82).
 * The plan symbol draws a column's placed profile (exact: a column is vertical)
 * and a beam's outline seen from above. That outline is the whole truth only
 * for a level beam standing upright (roll 0), whose top face covers the rest of
 * the section. A sloped beam shows its top and end faces at an angle, and a
 * rolled one shows flange and web edges inside the outline.
 */
export const structuralNeedsProjection = (x: StructuralMember): boolean => {
  if (x.kind !== 'beam') return false;
  const sloped = Math.abs(x.endZ - x.startZ) > 1e-6;
  const rolled = typeof x.roll === 'number' && Math.abs(x.roll) > 1e-9;
  return sloped || rolled;
};

/** Meshes for one revolve / sweep / loft / tilted extrusion (uncut body; [] when degenerate). */
export const projectedSolidMeshes = (model: SceneModel, kind: 'revolve' | 'sweep' | 'loft' | 'extrusion', id: Id): MeshData[] => {
  if (kind === 'revolve') {
    const r = model.revolves[id];
    return r ? revolveSectionMeshes(model, r).map((s) => s.mesh) : [];
  }
  if (kind === 'sweep') {
    const sw = model.sweeps[id];
    const m = sw ? buildSweepMesh(model, sw) : null;
    return m ? [m] : [];
  }
  if (kind === 'extrusion') {
    const ex = model.extrusions[id];
    const m = ex ? buildExtrusionMesh(model, ex) : null;
    return m ? [m] : [];
  }
  const lf = model.lofts[id];
  const m = lf ? buildLoftMesh(model, lf) : null;
  return m ? [m] : [];
};

/**
 * The projection jobs of a plan. `levelId` null turns the storey filter off
 * (the canvas does, inside an open context); `activeGroupId` is the open
 * group (shown whatever its storey); `focusedId` is an object editor's focused
 * member, whose flat profile stands in for its projection. `only:
 * 'projection'` keeps just the elements set to draw as a projection (v105,
 * {@link planDisplayOf}): what the canvas draws beside the plan cut. Their
 * per-storey rules (v108) read `displayLevelId` (default `levelId`). With
 * `cutOn` (implied by `only`), a placed object set to draw as a projection
 * projects every member, since the plan cut leaves all of it out. With
 * `cutOn` and a storey, an element drawn as a projection also projects on
 * every other storey whose cut would have drawn it ({@link planCutProjectedReach},
 * `cutHeight` = the view's cut height), so a rule never hides it there.
 */
export const planProjectionJobs = (
  model: SceneModel,
  opts: {
    levelId: Id | null;
    reno: RenoContext | null;
    hidden: Record<Id, boolean>;
    activeGroupId?: Id | null;
    focusedId?: Id | null;
    only?: 'projection';
    displayLevelId?: Id | null;
    cutOn?: boolean;
    cutHeight?: number;
  },
): PlanProjectionJobs => {
  const { levelId, reno, hidden } = opts;
  // `only: 'projection'`: the kinds without the setting (tilted extrusions,
  // beams, group members) stay with the plan cut.
  const only = opts.only === 'projection';
  const displayOf = planDisplayResolver(model, opts.displayLevelId !== undefined ? opts.displayLevelId : levelId);
  const picked = (el: PlanDisplayCarrier) => !only || displayOf(el) === 'projection';
  const cutOn = only || opts.cutOn === true;
  const levelIndex = buildLevelIndex(model);
  const onLevel = (el: LevelVisible) => levelId === null || isShownOnLevel(el, levelId, levelIndex);
  // The projected elements the cut would have drawn on this storey (built on first need).
  let reach: Set<Id> | null = null;
  const reached = (id: Id): boolean => {
    if (!cutOn || levelId === null) return false;
    reach ??= planCutProjectedReach(model, hidden, levelId, opts.cutHeight);
    return reach.has(id);
  };
  // Shown on this storey: its own storeys, or (drawn as a projection) where the cut reaches it.
  const onPlan = (el: LevelVisible & PlanDisplayCarrier & { id: Id }) =>
    onLevel(el) || (displayOf(el) === 'projection' && reached(el.id));
  const memberGroup = new Map<Id, Id>(); // revolveId / tilted-extrusionId → owning groupId
  for (const g of Object.values(model.groups))
    for (const mid of defMemberIds(model, g)) {
      if (model.revolves[mid] || model.extrusions[mid]?.tilt) memberGroup.set(mid, g.id);
    }
  const visible = (el: { levelId?: Id; layerId?: Id; renovation?: RenovationStatus }) =>
    onLevel(el) && !isRenoHidden(el, reno) && !isLayerHidden(el.layerId, hidden);
  const visibleCarrier = (el: LevelVisible & PlanDisplayCarrier & { id: Id; layerId?: Id; renovation?: RenovationStatus }) =>
    !isRenoHidden(el, reno) && !isLayerHidden(el.layerId, hidden) && onPlan(el);
  // The filter's 'override' action restyles the projection linework too:
  // colour and the override line type.
  const overrideLook = (el: { renovation?: RenovationStatus }): ProjectionRenoLook | undefined => {
    const rs = renoStyle(statusOf(el), reno);
    if (!rs) return undefined;
    return { color: rs.color, ...(rs.lineTypeId ? { lineTypeId: rs.lineTypeId } : {}) };
  };

  const top: PlanProjectionJobs['top'] = [];
  for (const r of Object.values(model.revolves)) {
    if (memberGroup.has(r.id) || !picked(r) || !visibleCarrier(r)) continue;
    top.push({ id: r.id, meshes: projectedSolidMeshes(model, 'revolve', r.id), renoLook: overrideLook(r) });
  }
  for (const sw of Object.values(model.sweeps)) {
    if (!picked(sw) || !visibleCarrier(sw)) continue;
    top.push({ id: sw.id, meshes: projectedSolidMeshes(model, 'sweep', sw.id), renoLook: overrideLook(sw) });
  }
  for (const lf of Object.values(model.lofts)) {
    if (!picked(lf) || !visibleCarrier(lf)) continue;
    top.push({ id: lf.id, meshes: projectedSolidMeshes(model, 'loft', lf.id), renoLook: overrideLook(lf) });
  }
  // Tilted extrusions only (v59): a plumb extrusion's plan footprint is exact.
  for (const ex of Object.values(model.extrusions)) {
    if (only || !ex.tilt || memberGroup.has(ex.id) || !visible(ex) || ex.id === opts.focusedId) continue;
    top.push({ id: ex.id, meshes: projectedSolidMeshes(model, 'extrusion', ex.id), renoLook: overrideLook(ex) });
  }
  // Free forms (v119): no authored profile, so the body projects whole, as a
  // loft does. They carry no plan-display setting: under the plan cut the cut
  // draws them, so `only` leaves them out.
  for (const { freeform: ff, mesh } of freeformMeshes(model)) {
    if (only || !visible(ff)) continue;
    top.push({ id: ff.id, meshes: [mesh], renoLook: overrideLook(ff) });
  }
  // Structural members (v82): only the beams whose plan symbol is not the
  // whole truth (sloped or rolled; see structuralNeedsProjection).
  // A solid-op target projects its cut body (the plain one while the engine
  // loads). An operator that only cuts is left out under the plan cut, like
  // its ring symbol (the cut ghosts it, sectionScene).
  for (const x of Object.values(model.structuralMembers ?? {})) {
    if (only || !structuralNeedsProjection(x) || !visible(x)) continue;
    const target = isBooleanTarget(model, x.id);
    if (cutOn && !target && isOperator(model, x.id)) continue;
    const m = (target ? solidCutBody(model, x.id) : null) ?? buildStructuralMesh(model, x);
    if (m) top.push({ id: x.id, meshes: [m], renoLook: overrideLook(x) });
  }

  // Imported 3D models (v61): the LOCAL oriented mesh, placed by position +
  // plan rotation, so moving one never recomputes its projection.
  const imported: PlanProjectionJobs['imported'] = [];
  for (const im of Object.values(model.importedModels)) {
    if (!picked(im) || !visibleCarrier(im)) continue;
    imported.push({
      id: im.id,
      meshes: [importedProjectionMesh(model, im)],
      position: [im.position[0], im.position[1]],
      rotation: im.rotation,
      baseZ: (model.levels[im.levelId ?? LEVEL_0_ID]?.elevation ?? 0) + (im.baseOffset ?? 0),
      renoLook: overrideLook(im),
    });
  }

  const grouped: PlanProjectionJobs['grouped'] = [];
  for (const g of Object.values(model.groups)) {
    if (isGroupHidden(g, hidden)) continue;
    // Left out of the plan cut whole (planCutJobs), so projected whole.
    const whole = cutOn && displayOf(g) === 'projection';
    if (only && !whole) continue;
    if (g.id !== opts.activeGroupId && !onPlan(g)) continue;
    // A closed object with its own plan symbol draws that instead (v90).
    if (g.id !== opts.activeGroupId && drawsPlanSymbol(g)) continue;
    if (isRenoHidden(g, reno)) continue;
    // A placed object drawn as a projection (v108) projects every prism and
    // revolve member; otherwise only the members whose plan an authored
    // profile cannot draw (revolves, tilted prisms). An arrayed member (v81)
    // projects each copy under the cut's name (`<group>/<member>#c<i>`): the
    // copies follow this placement's variables, so they are not shared.
    const members = defMemberIds(model, g)
      .filter((mid) => {
        if (isLayerHidden((model.revolves[mid] ?? model.extrusions[mid])?.layerId, hidden)) return false;
        return Boolean(model.revolves[mid]) || Boolean(model.extrusions[mid] && (whole || model.extrusions[mid].tilt));
      })
      .flatMap((mid) => {
        const meshes = projectedSolidMeshes(model, model.revolves[mid] ? 'revolve' : 'extrusion', mid);
        if (!model.memberArrays?.[mid]) return [{ id: mid, meshes }];
        return memberArrayOffsets(model, mid, g.variables).map((d, c) => ({ id: copyId(`${g.id}/${mid}`, c), meshes: meshes.map((m) => translateMesh(m, d)) }));
      });
    // Members take the group's status (the unit carries the renovation).
    if (members.length > 0) grouped.push({ groupId: g.id, renoLook: overrideLook(g), members });
  }
  return { top, imported, grouped };
};

/** Every job of a set as (id, meshes) once: what a printing caller projects (one HLR run per id). */
export const projectionJobMeshes = (jobs: PlanProjectionJobs): Map<Id, MeshData[]> => {
  const out = new Map<Id, MeshData[]>();
  for (const j of jobs.top) out.set(j.id, j.meshes);
  for (const j of jobs.imported) out.set(j.id, j.meshes);
  for (const g of jobs.grouped) for (const mbr of g.members) out.set(mbr.id, mbr.meshes);
  return out;
};
