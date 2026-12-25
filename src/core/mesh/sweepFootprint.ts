/**
 * Plan footprints of swept and lofted solids: the area a click in plan selects
 * them by (pick.ts) and the translucent pick fill the plan draws under their
 * projected linework.
 *
 * A sweep's footprint is its rail widened by the cross-section's width: the
 * station points offset along `railNormals` by the anchored section's x range,
 * exactly where the mesh puts the outermost profile points, so the footprint and
 * the 3D body agree. A loft's footprint is the convex hull of its section
 * rings: a ruled skin between stacked sections never leaves that hull in plan.
 */

import { type Vec2 } from '../geometry/vec2';
import { type SceneModel, type SweepSolid, type LoftSolid } from '../types';
import { profileRing } from '../model';
import { railPolyline, railNormals, anchorSection } from './sweep';

/** Convex hull (monotone chain), counter-clockwise, first point not repeated. */
const convexHull = (points: Vec2[]): Vec2[] => {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (seq: Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const p of seq) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 1e-9) out.pop();
      out.push(p);
    }
    return out;
  };
  const lower = half(pts);
  const upper = half([...pts].reverse());
  return lower.slice(0, -1).concat(upper.slice(0, -1));
};

/** The plan footprint ring of a sweep ([] when degenerate). */
export const sweepFootprint = (m: SceneModel, sweep: SweepSolid): Vec2[] => {
  const profile = profileRing(m, sweep.profileId);
  const rail = railPolyline(m, sweep.railProfileId);
  if (profile.length < 3 || rail.length < 2) return [];
  const section = anchorSection(profile);
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of section) {
    if (p[0] < lo) lo = p[0];
    if (p[0] > hi) hi = p[0];
  }
  if (!(hi - lo > 1e-9)) return [];
  const perp = railNormals(rail);
  const left: Vec2[] = rail.map((r, k) => [r[0] + hi * perp[k][0], r[1] + hi * perp[k][1]]);
  const right: Vec2[] = rail.map((r, k) => [r[0] + lo * perp[k][0], r[1] + lo * perp[k][1]]);
  return [...right, ...left.reverse()];
};

/** The plan footprint ring of a loft: the convex hull of its sections ([] when degenerate). */
export const loftFootprint = (m: SceneModel, loft: LoftSolid): Vec2[] => {
  const pts: Vec2[] = [];
  for (const pid of loft.sectionProfileIds) for (const p of profileRing(m, pid)) pts.push(p);
  if (pts.length < 3) return [];
  const hull = convexHull(pts);
  return hull.length >= 3 ? hull : [];
};
