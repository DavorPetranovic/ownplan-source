/**
 * Apply a 2D region boolean (Add area / Subtract area) to an underlay's crop
 * (`Reference.clip`: an outer ring plus holes, stored in the underlay's own
 * local frame so it tracks the drawing through placement edits).
 *
 * The base is the crop when set, else the underlay's frame (`underlayRings`,
 * the same seed its boundary edits start from), so a never-cropped underlay
 * can be carved too. The drawn cutter arrives in world (plan) coordinates and
 * is taken into the local frame first (`refLocalFromWorld`, a similarity, so
 * the boolean commutes with it). A crop holds one outer ring and its holes: a
 * result that splits into pieces is refused (`oneRing`), the model untouched.
 */
import { type SceneModel, type Id, DEFAULT_PLACEMENT } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { unionRegion, subtractRegion, type Ring } from '../geometry/regionBoolean';
import { refLocalFromWorld, underlayRings } from '../geometry/placement';
import { type RegionBooleanOp, type RegionBooleanOutcome } from './types';

const copy = (r: Ring): Vec2[] => r.map((p): Vec2 => [p[0], p[1]]);

export const applyReferenceCropBoolean = (
  m: SceneModel,
  referenceId: Id,
  op: RegionBooleanOp,
  cutter: Ring,
  bounds?: { min: Vec2; max: Vec2 },
): RegionBooleanOutcome => {
  const ref = m.references[referenceId];
  const placement = ref?.placement ?? DEFAULT_PLACEMENT;
  const rings = ref ? underlayRings(ref, bounds ? { bounds } : null) : null;
  if (!ref || !rings || rings[0].length < 3 || !(placement.scale > 0)) return { ok: false, reason: 'degenerate', createdIds: [] };
  const local = cutter.map((p) => refLocalFromWorld(placement, p));
  const base = [{ outer: rings[0], holes: rings.slice(1) }];
  const res = op === 'add' ? unionRegion(base, local) : subtractRegion(base, local);
  if (!res.ok) return { ok: false, reason: res.reason, createdIds: [] };
  if (res.pieces.length !== 1) return { ok: false, reason: 'oneRing', createdIds: [] };
  ref.clip = { outer: copy(res.pieces[0].outer), holes: res.pieces[0].holes.map(copy) };
  return { ok: true, createdIds: [] };
};
