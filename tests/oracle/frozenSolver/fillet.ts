/**
 * FROZEN ORACLE COPY (incremental scale, stage 3). Do not edit.
 *
 * Verbatim copy of src/core/geometry/fillet.ts at stream/scale f1af428d (behaviour identical to
 * origin/main 4e3d05cd), imports rewritten only. The solver kernel that
 * replaces resolveModel (stages 4, 10, 12, 13) must keep matching this copy on
 * the fixtures and stress models (tests/oracle/frozenResolve.test.ts), so the
 * two cannot share a bug. A deliberate behaviour change (stage 12) updates the
 * expectations in its own tests, never this file. Its content hash is pinned
 * by tests/oracle/frozenResolve.test.ts.
 */
/**
 * Corner fillet geometry — the pure tangent-arc math behind rounding a
 * straight profile corner. Given the two far endpoints and the shared corner,
 * it returns the tangent points and the signed arc sweep that rounds the
 * corner with a given radius. Zero SceneModel awareness (mirrors offset.ts);
 * the model-level splice lives in model.ts `filletProfileVertex`.
 *
 * Rounded corners are the most common curve in architectural plans, and this
 * is the first Phase-B authoring path exercising `Edge.sweep` end-to-end.
 */

import { type Vec2, sub, add, scale, dot, distance, normalize } from '../../../src/core/geometry/vec2';
import { sweepThroughPoint, isArc } from '../../../src/core/geometry/arc';
import { lineFromPoints, lineIntersection } from '../../../src/core/geometry/line';

export type FilletFailure =
  | 'not-corner' // the two edges are collinear (nothing to round)
  | 'radius-too-large' // the tangent trim would exceed an adjacent edge
  | 'degenerate'; // zero-length neighbour or non-positive radius

export interface FilletArc {
  /** Tangent point on the incoming edge (where its trimmed end lands). */
  t1: Vec2;
  /** Tangent point on the outgoing edge (where its trimmed start lands). */
  t2: Vec2;
  /** Signed included angle of the rounding arc (t1 → t2). */
  sweep: number;
}

/**
 * Tangent arc that rounds the corner at `corner` between edges reaching out to
 * `prev` (incoming) and `next` (outgoing), with the given `radius`.
 *
 * The arc is tangent to both edges: the trim distance from the corner is
 * `d = radius / tan(θ/2)` where θ is the interior angle, so a larger radius or
 * a sharper corner consumes more edge — rejected as `radius-too-large` when
 * either neighbour is shorter than `d`.
 */
export const filletArc = (
  prev: Vec2,
  corner: Vec2,
  next: Vec2,
  radius: number,
  eps = 1e-6,
): { ok: true; arc: FilletArc } | { ok: false; reason: FilletFailure } => {
  if (!(radius > 0)) return { ok: false, reason: 'degenerate' };

  const inLen = distance(prev, corner);
  const outLen = distance(next, corner);
  if (inLen <= eps || outLen <= eps) return { ok: false, reason: 'degenerate' };

  // Unit directions pointing away from the corner along each edge.
  const u = normalize(sub(prev, corner));
  const v = normalize(sub(next, corner));

  // Interior half-angle from the dot product. Collinear (θ ≈ 0 or π) has no
  // corner to round.
  const c = Math.max(-1, Math.min(1, dot(u, v)));
  const theta = Math.acos(c); // interior angle ∈ [0, π]
  const half = theta / 2;
  const sinHalf = Math.sin(half);
  const tanHalf = Math.tan(half);
  if (!(sinHalf > 1e-6) || !(tanHalf > 1e-9)) return { ok: false, reason: 'not-corner' };

  const d = radius / tanHalf; // tangent-point distance from the corner
  if (d > inLen - eps || d > outLen - eps) return { ok: false, reason: 'radius-too-large' };

  const t1 = add(corner, scale(u, d)); // tangent point on the incoming edge
  const t2 = add(corner, scale(v, d)); // tangent point on the outgoing edge

  // Arc apex: the fillet centre sits on the interior bisector at r/sin(θ/2)
  // from the corner; the arc's nearest point to the corner is the bulge apex,
  // which fixes the sweep sign robustly via the 3-point construction.
  const bisector = normalize(add(u, v));
  const center = add(corner, scale(bisector, radius / sinHalf));
  const apex = add(center, scale(normalize(sub(corner, center)), radius));

  const sweep = sweepThroughPoint(t1, apex, t2);
  if (!isArc(sweep)) return { ok: false, reason: 'not-corner' };

  return { ok: true, arc: { t1, t2, sweep } };
};

/**
 * Re-derive a *live* fillet (v52) from its two straight neighbours' current
 * support lines + a radius. Each neighbour is given as its far endpoint and its
 * current shared (tangent) endpoint — two points that define its support line;
 * their intersection is the virtual corner the arc rounds. Returns the fresh
 * tangent points (`t1` on neighbour 1, `t2` on neighbour 2) and signed sweep,
 * or null when the neighbours are parallel (no corner) or the radius no longer
 * fits between them. Unlike holding a fixed chord, this slides the tangent
 * points along the walls so the arc stays tangent. See {@link FilletLink}.
 */
export const refilletArc = (
  far1: Vec2,
  near1: Vec2,
  near2: Vec2,
  far2: Vec2,
  radius: number,
  eps = 1e-6,
): { t1: Vec2; t2: Vec2; sweep: number } | null => {
  const corner = lineIntersection(lineFromPoints(far1, near1), lineFromPoints(near2, far2));
  if (!corner) return null; // parallel neighbours — no corner to round
  const res = filletArc(far1, corner, far2, radius, eps);
  return res.ok ? res.arc : null;
};
