/**
 * Apply a 2D region boolean (Add area / Subtract area) to a plan region (v73,
 * a cut-height zone of one storey's plan).
 *
 * A plan region's outline is a single plain ring (`PlanRegion.outline`, world
 * plan mm, no holes field), so the mapper follows the text box one: the result
 * replaces the outline **in place** (same id, level, cut height and view range).
 * A result that splits into pieces or holds a hole cannot be stored as one ring
 * and is refused (`oneRing`), leaving the model untouched.
 */
import { type SceneModel, type Id } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { unionRegion, subtractRegion, type Ring } from '../geometry/regionBoolean';
import { type RegionBooleanOp, type RegionBooleanOutcome } from './types';

export const applyPlanRegionBoolean = (m: SceneModel, regionId: Id, op: RegionBooleanOp, cutter: Ring): RegionBooleanOutcome => {
  const region = m.planRegions?.[regionId];
  if (!region || region.outline.length < 3) return { ok: false, reason: 'degenerate', createdIds: [] };
  const base = [{ outer: region.outline, holes: [] as Ring[] }];
  const res = op === 'add' ? unionRegion(base, cutter) : subtractRegion(base, cutter);
  if (!res.ok) return { ok: false, reason: res.reason, createdIds: [] };
  if (res.pieces.length !== 1 || res.pieces[0].holes.length > 0) return { ok: false, reason: 'oneRing', createdIds: [] };
  region.outline = res.pieces[0].outer.map((p): Vec2 => [p[0], p[1]]);
  return { ok: true, createdIds: [] };
};
