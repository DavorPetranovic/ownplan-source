/**
 * Clip line work to a polygonal region with holes — used to crop a reference
 * underlay to a mask. The region is `inside(outer) AND outside(every hole)`.
 *
 * Each segment is split at every crossing of every ring edge, then each piece is
 * kept or dropped by testing its midpoint for region membership. This handles
 * concave outers, multiple holes, and segments that weave in and out, and stays
 * a pure function over plain point tuples so it can be unit-tested in isolation.
 */

import { type Vec2 } from './vec2';
import { pointInPolygon } from './pointInPolygon';

export interface ClipRegion {
  outer: Vec2[]; // open ring (>= 3 points)
  holes: Vec2[][]; // each an open ring (>= 3 points)
}

/** True if `p` is inside the outer ring and outside every hole. */
export const pointInRegion = (p: Vec2, region: ClipRegion): boolean => {
  if (!pointInPolygon(p, region.outer)) return false;
  for (const hole of region.holes) {
    if (pointInPolygon(p, hole)) return false;
  }
  return true;
};

const EPS = 1e-9;

/** Parameters t ∈ (0,1) where segment a→b crosses any edge of `ring`. */
const ringCrossings = (a: Vec2, b: Vec2, ring: Vec2[], out: number[]): void => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const c = ring[j];
    const d = ring[i];
    const ex = d[0] - c[0];
    const ey = d[1] - c[1];
    const denom = dx * ey - dy * ex;
    if (Math.abs(denom) < EPS) continue; // parallel / collinear: ignore
    const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / denom;
    const u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / denom;
    if (t > EPS && t < 1 - EPS && u >= -EPS && u <= 1 + EPS) out.push(t);
  }
};

/**
 * Clip a single segment to the region, returning the kept sub-segments (0, 1, or
 * more). Pieces are determined by splitting at every ring crossing and keeping
 * the spans whose midpoint lies in the region.
 */
export const clipSegmentToRegion = (a: Vec2, b: Vec2, region: ClipRegion): [Vec2, Vec2][] => {
  const ts: number[] = [0, 1];
  ringCrossings(a, b, region.outer, ts);
  for (const hole of region.holes) ringCrossings(a, b, hole, ts);
  ts.sort((p, q) => p - q);

  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const at = (t: number): Vec2 => [a[0] + dx * t, a[1] + dy * t];

  const kept: [Vec2, Vec2][] = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const t0 = ts[i];
    const t1 = ts[i + 1];
    if (t1 - t0 < EPS) continue; // skip duplicate/zero-length spans
    const mid = at((t0 + t1) / 2);
    if (pointInRegion(mid, region)) kept.push([at(t0), at(t1)]);
  }
  return kept;
};

/**
 * Clip a polyline (chain of points) to the region, returning a flat list of kept
 * segments. The result is segment-soup (not re-stitched into chains), which is
 * exactly what the underlay's `LineSegments` geometry consumes.
 */
export const clipPolylineToRegion = (points: Vec2[], region: ClipRegion): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    for (const seg of clipSegmentToRegion(points[i], points[i + 1], region)) out.push(seg);
  }
  return out;
};
