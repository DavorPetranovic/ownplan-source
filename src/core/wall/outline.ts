/**
 * Derived wall geometry: turn a wall's authoring inputs (baseline polyline +
 * thickness + justification) into a closed band **outline** polygon. This is the
 * 2D footprint the wall fill, the wall linework, and the extruded solid all
 * derive from — the "store inputs, derive geometry" rule (mirrors how a Terrain
 * derives its TIN and an Extrusion derives its mesh). No edges/links are
 * materialised: a wall is a single object whose body is recomputed on demand.
 */

import {
  type Vec2,
  add,
  sub,
  scale,
  normalize,
  normalLeft,
  equals,
} from '../geometry/vec2';
import { lineFromPoints, lineIntersection } from '../geometry/line';
import { isArc, tessellateArc, ARC_TOL_MM } from '../geometry/arc';
import type { SceneModel, Wall } from '../types';
import { wallThickness } from '../model';

/**
 * The wall baseline as a dense polyline, with any curved segments
 * ({@link Wall.baselineArcs}) tessellated to `tolerance`. A straight wall (no
 * arcs) returns its baseline unchanged — `tessellateArc` is never called — so
 * curved-wall support adds zero vertices and zero behaviour change to the vast
 * majority of walls. The single entry point the outline + junction derivations
 * use in place of the raw `baseline`, so both curve consistently.
 */
export const wallBaselinePolyline = (wall: Wall, tolerance = ARC_TOL_MM): Vec2[] =>
  wallBaselineRuns(wall, tolerance).pts;

/**
 * {@link wallBaselinePolyline} plus where each baseline vertex landed in it:
 * `starts[i]` is the index in `pts` of `baseline[i]`, so run `i` (the straight
 * or curved segment baseline[i] to baseline[i+1]) spans `pts[starts[i]..starts[i+1]]`.
 * The junction resolver reads walls as runs through this.
 */
export const wallBaselineRuns = (wall: Wall, tolerance = ARC_TOL_MM): { pts: Vec2[]; starts: number[] } => {
  const base = wall.baseline;
  const arcs = wall.baselineArcs;
  const plain = () => ({ pts: base.map((p) => [p[0], p[1]] as Vec2), starts: base.map((_, i) => i) });
  if (base.length < 2 || !arcs || arcs.length === 0) return plain();
  const sweepOf = new Map<number, number>();
  for (const a of arcs) if (isArc(a.sweep)) sweepOf.set(a.segment, a.sweep);
  if (sweepOf.size === 0) return plain();

  const out: Vec2[] = [];
  const starts: number[] = [];
  for (let i = 0; i + 1 < base.length; i++) {
    starts.push(out.length);
    const sweep = sweepOf.get(i);
    const pts = sweep !== undefined ? tessellateArc(base[i], base[i + 1], sweep, tolerance) : [base[i], base[i + 1]];
    // Drop each segment's last point (== the next segment's first); the final
    // baseline vertex is appended once after the loop.
    for (let j = 0; j + 1 < pts.length; j++) out.push([pts[j][0], pts[j][1]]);
  }
  const lastP = base[base.length - 1];
  starts.push(out.length);
  out.push([lastP[0], lastP[1]]);
  return { pts: out, starts };
};

/**
 * Offset a polyline sideways by a signed `distance` (positive = the segment's
 * left normal), returning one offset point per input vertex with **mitered**
 * corners. Interior vertices sit at the intersection of the two adjacent offset
 * support lines (so a corner stays sharp and watertight); collinear / degenerate
 * joints fall back to a perpendicular offset.
 *
 * A **closed** baseline (first vertex ≈ last, e.g. a rectangular wall run drawn
 * with the rectangle method) miters the shared start/end vertex too — using its
 * wrap-around incident segments — so all corners read sharp, not just the
 * interior ones. An **open** path offsets its two free ends perpendicular to
 * their single adjacent segment, as before.
 */
export const offsetPolyline = (points: Vec2[], distance: number): Vec2[] => {
  const n = points.length;
  if (n < 2) return points.map((p) => [p[0], p[1]] as Vec2);
  if (distance === 0) return points.map((p) => [p[0], p[1]] as Vec2);

  // Per-segment left normal and the offset support line for that segment.
  const normals: Vec2[] = [];
  for (let i = 0; i + 1 < n; i++) {
    normals.push(normalLeft(normalize(sub(points[i + 1], points[i]))));
  }

  // Miter where the segment (aStart→aEnd, normal aN) meets (bStart→bEnd, normal
  // bN): intersect the two offset support lines, or null when they're parallel.
  const miter = (aStart: Vec2, aEnd: Vec2, aN: Vec2, bStart: Vec2, bEnd: Vec2, bN: Vec2): Vec2 | null =>
    lineIntersection(
      lineFromPoints(add(aStart, scale(aN, distance)), add(aEnd, scale(aN, distance))),
      lineFromPoints(add(bStart, scale(bN, distance)), add(bEnd, scale(bN, distance))),
    );

  // A closed loop's shared vertex is mitered from its wrap-around segments (the
  // last segment into it, the first segment out of it); both endpoints reuse it.
  const closed = n >= 4 && equals(points[0], points[n - 1]);
  const sharedMiter = closed
    ? miter(points[n - 2], points[n - 1], normals[n - 2], points[0], points[1], normals[0]) ??
      add(points[0], scale(normals[n - 2], distance))
    : null;

  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    if (i === 0 || i === n - 1) {
      if (sharedMiter) out.push([sharedMiter[0], sharedMiter[1]]);
      else if (i === 0) out.push(add(points[0], scale(normals[0], distance)));
      else out.push(add(points[n - 1], scale(normals[n - 2], distance)));
    } else {
      const hit = miter(points[i - 1], points[i], normals[i - 1], points[i], points[i + 1], normals[i]);
      // Parallel (collinear) joint: perpendicular offset of the shared vertex.
      out.push(hit ?? add(points[i], scale(normals[i - 1], distance)));
    }
  }
  return out;
};

/** The signed left/right offsets a justification splits the thickness into. */
export const wallOffsets = (
  justification: Wall['justification'],
  thickness: number,
): { left: number; right: number } => {
  switch (justification) {
    case 'left':
      return { left: thickness, right: 0 };
    case 'right':
      return { left: 0, right: thickness };
    case 'center':
    default:
      return { left: thickness / 2, right: thickness / 2 };
  }
};

/**
 * The closed band outline of a wall (world mm), as an ordered vertex loop: the
 * left face forward, a square end cap, the right face back, a square start cap.
 * Returns an empty array for a degenerate wall (< 2 baseline points or zero
 * thickness). Winding is not guaranteed — the mesh/fill consumers normalise it.
 */
export const wallOutline = (model: SceneModel, wall: Wall): Vec2[] => {
  const pts = wallBaselinePolyline(wall);
  if (pts.length < 2) return [];
  const t = wallThickness(model, wall);
  if (t <= 0) return [];

  const { left, right } = wallOffsets(wall.justification, t);
  const leftFace = offsetPolyline(pts, left);
  const rightFace = offsetPolyline(pts, -right);
  // Walk the left face forward, then the right face backward → a closed ring.
  return [...leftFace, ...rightFace.reverse()];
};
