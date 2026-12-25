/**
 * Port `roof-skeleton-2d@1` (roof stage 7): the weighted straight skeleton of one
 * simple polygon, as the faces each edge sweeps while every edge moves inward
 * at its own speed. Model millimetres, float64.
 *
 * Time is rise: at rise h, edge i's line has moved `speeds[i] * h` inward. A
 * roof edge at pitch p has speed 1 / tan(p); a gable edge has speed 0 (it never
 * moves and sweeps no face). The height of a point x of edge i's face is
 * `n_i . (x - ring[i]) / speeds[i]`, with n_i the inward unit normal of edge i.
 *
 * Preconditions: `ring` is simple and counter-clockwise, holds at least three
 * points, has no zero-length edge and no two consecutive collinear edges;
 * `speeds` has one finite, non-negative value per edge and at least one above
 * zero. A violation is `invalid-input`.
 */
import type { AdapterMeta, CommonReason, Result } from '../port';
import type { Vec2 } from '../../geometry/vec2';

export const PORT = 'roof-skeleton-2d@1' as const;

export interface SkeletonInput {
  /** Simple polygon, counter-clockwise, implicit close (mm). */
  ring: readonly Vec2[];
  /** speeds[i] for edge ring[i] -> ring[i + 1]: inward advance (mm) per mm of rise; 0 = static. */
  speeds: readonly number[];
}

/** The region edge `edge` sweeps: outer ring counter-clockwise, holes clockwise. */
export interface SkeletonFace {
  edge: number;
  outer: Vec2[];
  holes: Vec2[][];
}

export interface SkeletonOutput {
  /** One or more pieces per moving edge; a static edge has none. */
  faces: SkeletonFace[];
  /** Rise at which the last of the wavefront collapsed (mm). */
  height: number;
}

export type SkeletonReason = CommonReason | 'degenerate';

export interface SkeletonCaps {
  /** Edges may carry different non-zero speeds. */
  weighted: boolean;
  /** Edges may carry speed 0 (gables). */
  staticEdges: boolean;
  /** Same input, same output, run to run. */
  deterministic: boolean;
  /** Largest ring the adapter accepts. */
  maxVertices: number;
}

export interface RoofSkeleton2D extends AdapterMeta<typeof PORT, SkeletonCaps> {
  /** Never throws, never mutates its input. */
  skeleton(input: SkeletonInput): Result<SkeletonOutput, SkeletonReason>;
}
