/**
 * Region types shared by the 2D boolean facade (`regionBoolean.ts`, which
 * re-exports them) and the `polygon-boolean-2d` block port. Moved verbatim
 * from regionBoolean.ts so the port can name them without importing the facade.
 */
import type { Vec2 } from './vec2';

/** An open polygon ring (first vertex not repeated), ≥ 3 points when valid. */
export type Ring = Vec2[];

/** One connected region piece: an outer ring plus zero or more hole rings. */
export interface PolyWithHoles {
  outer: Ring;
  holes: Ring[];
}

/** A region as a set of disjoint pieces (a solid maps to a single piece today). */
export type MultiPoly = PolyWithHoles[];
