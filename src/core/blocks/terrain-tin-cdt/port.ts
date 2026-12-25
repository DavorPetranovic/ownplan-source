/**
 * Port `terrain-tin-cdt@1` (design section 3.6, D19): a constrained Delaunay
 * triangulation at call-site level, in model millimetres, float64. @1 is the
 * incumbent's observable behaviour (cdt2d 1.0.0), quirks included.
 *
 * `exterior` (the two app calls, src/core/terrain/triangulate.ts):
 * - 'drop' = cdt2d `exterior: false` (the base TIN). cdt2d floods from the
 *   convex hull and flips sides at every constraint it crosses, keeping the
 *   triangles an odd number of constraint crossings from the outside: the
 *   boundary region minus whatever a second loop encloses (a simple hole, and
 *   also the inside of a closed contour). Open polylines do not separate.
 * - 'keep' = cdt2d's default (the per-triangle region pass): every triangle
 *   of the convex hull of the points.
 *
 * Preconditions the caller meets for the incumbent (caps say which an
 * adapter needs): points deduped (callers intern at DEDUP_EPS = 1e-4 mm),
 * constraint edges conformed (no point on an edge's interior; the caller runs
 * conformEdges), constraints that do not cross one another.
 */
import type { AdapterMeta, CommonReason, Result } from '../port';
import type { Vec2 } from '../../geometry/vec2';

export const PORT = 'terrain-tin-cdt@1' as const;
export const EXTERIOR_MODES = ['drop', 'keep'] as const;

export interface Cdt2DCaps {
  requiresDedupedPoints: boolean; // cdt2d: true (callers intern at DEDUP_EPS = 1e-4 mm)
  requiresConformedEdges: boolean; // true = the caller runs conformEdges first (cdt2d: true)
  dropsHoleInteriors: boolean; // true = the caller skips its hole-centroid filter (cdt2d: false)
  resolvesCrossings: boolean; // crossing constraints get intersection points, returned in `added`
  deterministic: boolean;
}

export interface Cdt2DInput {
  points: readonly Vec2[]; // cdt2d's own shape: the incumbent converts nothing
  edges: readonly (readonly [number, number])[];
  delaunay: boolean;
  exterior: 'drop' | 'keep'; // 'drop' = exterior:false (triangulate.ts base TIN); 'keep' = default (region pass)
}

/** Triangles index `points`, then `added` (index points.length + k is added[k]). */
export interface Cdt2DOutput {
  triangles: [number, number, number][];
  added?: Vec2[];
}

export type CdtReason = CommonReason | 'crossing-constraints';

export interface ConstrainedDelaunay2D extends AdapterMeta<typeof PORT, Cdt2DCaps> {
  /** Never throws, never mutates its input. An empty triangle list is a valid result (fewer than 3 points, all collinear). */
  triangulate(input: Cdt2DInput): Result<Cdt2DOutput, CdtReason>;
}
// Terrain keeps "every vertex has an input Z" in @1: callers treat a non-empty `added` as failure
// (return null / keep the triangle whole, as today) until a decision says how Z is assigned at a crossing.
