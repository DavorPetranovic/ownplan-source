/**
 * The marquee (box) rules: what counts as inside an axis-aligned box
 * [min, max]. `window` needs the whole shape inside; `crossing` takes a shape
 * the box touches. Shared by the plan marquee (core/pick.ts `entitiesInRect`)
 * and its per-element passes (core/marqueeUnits.ts).
 */
import { type Vec2 } from './vec2';
import { pointInPolygon } from './pointInPolygon';

/** The two box rules (left to right = window, right to left = crossing). */
export type BoxRule = 'crossing' | 'window';

export const inAabb = (p: Vec2, min: Vec2, max: Vec2): boolean =>
  p[0] >= min[0] && p[0] <= max[0] && p[1] >= min[1] && p[1] <= max[1];

// Segment-segment intersection via orientation tests.
const ccw = (a: Vec2, b: Vec2, c: Vec2): boolean =>
  (c[1] - a[1]) * (b[0] - a[0]) > (b[1] - a[1]) * (c[0] - a[0]);
const segSeg = (a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean =>
  ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);

/** True if segment a→b is inside or crosses the axis-aligned box [min, max]. */
export const segmentHitsBox = (a: Vec2, b: Vec2, min: Vec2, max: Vec2): boolean => {
  if (inAabb(a, min, max) || inAabb(b, min, max)) return true;
  const c: Vec2[] = [
    [min[0], min[1]],
    [max[0], min[1]],
    [max[0], max[1]],
    [min[0], max[1]],
  ];
  for (let i = 0; i < 4; i++) if (segSeg(a, b, c[i], c[(i + 1) % 4])) return true;
  return false;
};

/**
 * A closed ring (polygon) under the active box rule:
 *  - `window`  — every vertex inside the box.
 *  - `crossing` — any vertex inside, any edge crossing a box side, or the box
 *    fully inside the ring (its centre lands in the polygon).
 */
export const ringInRect = (ring: Vec2[], min: Vec2, max: Vec2, mode: BoxRule): boolean => {
  if (ring.length === 0) return false;
  if (mode === 'window') return ring.every((p) => inAabb(p, min, max));
  for (let i = 0; i < ring.length; i++) {
    if (segmentHitsBox(ring[i], ring[(i + 1) % ring.length], min, max)) return true;
  }
  // Box entirely inside the ring: a box corner (here the centre) is interior.
  return pointInPolygon([(min[0] + max[0]) / 2, (min[1] + max[1]) / 2], ring);
};

/** An open polyline (a line, not an area) under the box rule. */
export const polylineInRect = (pts: Vec2[], min: Vec2, max: Vec2, mode: BoxRule): boolean => {
  if (pts.length === 0) return false;
  if (mode === 'window') return pts.every((p) => inAabb(p, min, max));
  if (pts.length === 1) return inAabb(pts[0], min, max);
  for (let i = 0; i + 1 < pts.length; i++) if (segmentHitsBox(pts[i], pts[i + 1], min, max)) return true;
  return false;
};

/** Several rings that draw as one element: window needs them all inside, crossing any one. */
export const ringsInRect = (rings: Vec2[][], min: Vec2, max: Vec2, mode: BoxRule): boolean => {
  const drawn = rings.filter((r) => r.length >= 3);
  if (drawn.length === 0) return false;
  return mode === 'window'
    ? drawn.every((r) => ringInRect(r, min, max, mode))
    : drawn.some((r) => ringInRect(r, min, max, mode));
};
