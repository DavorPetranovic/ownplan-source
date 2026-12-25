/**
 * FROZEN ORACLE COPY (incremental scale, stage 3). Do not edit.
 *
 * Verbatim copy of src/core/geometry/offset.ts at stream/scale f1af428d (behaviour identical to
 * origin/main 4e3d05cd), imports rewritten only. The solver kernel that
 * replaces resolveModel (stages 4, 10, 12, 13) must keep matching this copy on
 * the fixtures and stress models (tests/oracle/frozenResolve.test.ts), so the
 * two cannot share a bug. A deliberate behaviour change (stage 12) updates the
 * expectations in its own tests, never this file. Its content hash is pinned
 * by tests/oracle/frozenResolve.test.ts.
 */
/**
 * Parallel offset of an edge. Given a reference edge and a desired distance +
 * side, produce a dependent edge that stays parallel to the reference.
 *
 * The dependent edge keeps its own length/extent by projecting its existing
 * endpoints onto the offset line. This preserves the user's drawn geometry as
 * much as possible while enforcing the parallel + distance relationship.
 * Corner healing (see cornerHealing.ts) then reconnects adjacent edges.
 */

import {
  type Vec2,
  sub,
  add,
  scale,
  dot,
  normalize,
  normalLeft,
  normalRight,
} from '../../../src/core/geometry/vec2';
import type { OffsetSide } from '../../../src/core/types';

export interface Segment {
  start: Vec2;
  end: Vec2;
}

/**
 * Offset `reference` by `distance` on the given `side`, then reproject the
 * `dependent` segment's endpoints onto the resulting infinite line so it
 * remains parallel at the correct distance without arbitrarily changing length.
 */
export const offsetEdge = (
  reference: Segment,
  dependent: Segment,
  distance: number,
  side: OffsetSide,
): Segment => {
  const dir = normalize(sub(reference.end, reference.start));
  const normal = side === 'left' ? normalLeft(dir) : normalRight(dir);
  const offset = scale(normal, distance);

  // A point on the target (offset) line and its direction (parallel to ref).
  const linePoint = add(reference.start, offset);

  const project = (p: Vec2): Vec2 => {
    const rel = sub(p, linePoint);
    const t = dot(rel, dir); // distance along the line direction
    return add(linePoint, scale(dir, t));
  };

  return {
    start: project(dependent.start),
    end: project(dependent.end),
  };
};

/**
 * Rigid offset: reposition `dependent` so it follows `reference` while keeping
 * **its own** direction (it does not rotate to stay parallel — it moves as a
 * whole). The target support line passes through `referenceMid + offset` with
 * the dependent's current direction; the dependent's endpoints are projected
 * onto it. Because that line is parallel to the dependent segment, the
 * projection is a rigid perpendicular translation — length is preserved — and
 * it is idempotent (re-resolving a settled edge is a no-op), so corner healing
 * can reconnect neighbours just as it does for the parallel case.
 */
export const rigidOffsetEdge = (
  reference: Segment,
  dependent: Segment,
  offset: Vec2,
): Segment => {
  const refMid = scale(add(reference.start, reference.end), 0.5);
  const target = add(refMid, offset);
  const dir = normalize(sub(dependent.end, dependent.start));

  const project = (p: Vec2): Vec2 => {
    const rel = sub(p, target);
    const t = dot(rel, dir); // distance along the line direction
    return add(target, scale(dir, t));
  };

  return {
    start: project(dependent.start),
    end: project(dependent.end),
  };
};

/**
 * Vertex ← edge offset (v50): the point a driven corner must sit at to be
 * `distance` from the reference edge's line on the given `side`. Only the
 * point's normal component moves — its position along the reference direction
 * is kept — mirroring how {@link offsetEdge} slides a dependent edge. Solving
 * then drags every coincident endpoint to the result (a vertex move).
 */
export const offsetVertexPoint = (
  reference: Segment,
  point: Vec2,
  distance: number,
  side: OffsetSide,
): Vec2 => {
  const dir = normalize(sub(reference.end, reference.start));
  const normal = side === 'left' ? normalLeft(dir) : normalRight(dir);
  const rel = sub(point, reference.start);
  const t = dot(rel, dir); // keep the tangential coordinate
  return add(add(reference.start, scale(dir, t)), scale(normal, distance));
};

/**
 * Signed perpendicular distance from the reference edge's line to a point,
 * measured along the reference's left normal. Used to detect the current
 * distance and side when a link is first created.
 */
export const signedOffset = (reference: Segment, point: Vec2): number => {
  const dir = normalize(sub(reference.end, reference.start));
  const normal = normalLeft(dir);
  return dot(sub(point, reference.start), normal);
};

/** Detect the current distance + side between a reference and dependent edge. */
export const detectOffset = (
  reference: Segment,
  dependent: Segment,
): { distance: number; side: OffsetSide } => {
  const mid: Vec2 = scale(add(dependent.start, dependent.end), 0.5);
  const signed = signedOffset(reference, mid);
  return {
    distance: Math.abs(signed),
    side: signed >= 0 ? 'left' : 'right',
  };
};
