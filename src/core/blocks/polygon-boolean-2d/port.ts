/**
 * Port `polygon-boolean-2d@1` (design section 3.4): binary 2D booleans on
 * regions with holes, in model millimetres, float64. @1 is the incumbent's
 * observable behaviour (polygon-clipping 0.15.7), quirks included.
 */
import type { AdapterMeta, CommonReason, Result } from '../port';
import type { MultiPoly } from '../../geometry/polyTypes';

export const PORT = 'polygon-boolean-2d@1' as const;
export type BoolOp = 'union' | 'intersection' | 'difference' | 'xor';
export const BOOL_OPS: readonly BoolOp[] = ['union', 'intersection', 'difference', 'xor'];

export interface PolygonBoolean2DCaps {
  supportsHoles: true; // required
  deterministic: boolean; // probe: two fresh hosts, identical hashes
  acceptsOverlappingPieces: boolean; // pieces of one MultiPoly may overlap (plan-cut outside areas)
  holesTouchingOuter: boolean; // input hole touching its outer at a vertex or edge
  orientation: 'library' | 'normalized'; // @1 records the incumbent; 'normalized' = outer CCW, holes CW (probed)
  quantumMm: number; // 0 = floating point; > 0 = snap grid of an integer clipper
  maxAbsCoordMm: number; // representable range; Infinity for float libraries
}

export interface PolygonBoolean2D extends AdapterMeta<typeof PORT, PolygonBoolean2DCaps> {
  /**
   * subject `op` clip. In: open rings (first vertex not repeated), >= 3 points, mm, any orientation;
   * pieces pairwise disjoint unless caps.acceptsOverlappingPieces.
   * Out: open rings, outer then holes, >= 3 vertices each; [] is a valid empty result.
   * Never throws, never mutates its inputs.
   */
  apply(op: BoolOp, subject: MultiPoly, clip: MultiPoly): Result<MultiPoly, CommonReason>;
}
