/**
 * Port `polygon-triangulation-2d@1` (design section 3.6): one polygon with
 * holes to triangles over its own vertices, in model millimetres, float64.
 * @1 is the incumbent's observable behaviour (earcut 3.0.1), quirks included:
 * holes must lie strictly inside the outer (a hole touching the outer is a
 * capability, `holesTouchingOuter`), and bottom-cap reversal stays in callers.
 */
import type { AdapterMeta, CommonReason, Result } from '../port';

export const PORT = 'polygon-triangulation-2d@1' as const;

export interface Triangulation2DCaps {
  supportsHoles: true;
  /** @1: indices refer to input vertices only; an adapter that would add vertices returns 'unsupported'. */
  steinerFree: true;
  /** A hole touching the outer (at a vertex or along an edge) is triangulated correctly; would retire the hand inset in wall/openings.ts. */
  holesTouchingOuter: boolean;
  /** 'ccw': every triangle counterclockwise (+Z) whatever the input orientation; 'follows-input': the outer's orientation. */
  winding: 'ccw' | 'follows-input';
  deterministic: boolean;
}

export interface PolygonTriangulation2D extends AdapterMeta<typeof PORT, Triangulation2DCaps> {
  /**
   * coords: flat xy (outer, then each hole; open rings, mm); holeStarts: vertex index of each hole.
   * Returns 3 vertex indices per triangle. ArrayLike so earcut's number[] passes through untouched (D20).
   * Never throws, never mutates its inputs.
   */
  triangulate(coords: ArrayLike<number>, holeStarts: readonly number[]): Result<ArrayLike<number>, CommonReason>;
}
