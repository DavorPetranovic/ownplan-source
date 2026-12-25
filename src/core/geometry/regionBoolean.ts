/**
 * Generic 2D polygon boolean for the higher-order **Add area / Subtract area**
 * region tools. A region is modelled as a {@link MultiPoly} — a set of disjoint
 * pieces, each an outer ring plus zero or more hole rings — matching the way a
 * solid stores `outerProfileId` + `holeProfileIds`. `unionRegion` merges a drawn
 * ring into the region; `subtractRegion` differences it out.
 *
 * Rings are stored the repo's way: an **open** loop of `Vec2` (first vertex not
 * repeated), same as the draw / measure commands and `profileVertices`. The heavy
 * lifting is delegated to the `polygon-boolean-2d` block (`polyBool`; production
 * adapter polygon-clipping, pure JS, epsilon-robust), which takes and returns
 * open rings; the gesture rules below stay above the port.
 *
 * Callers get a discriminated {@link BooleanResult} so a no-op / empty / disjoint
 * gesture is rejected cleanly (no mutation) rather than silently mangling the
 * region — see the reasons on {@link BooleanFailure}.
 */

import { ARC_TOL_MM } from './arc';
import { polygonArea } from './polygon';
import type { MultiPoly, Ring } from './polyTypes';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { regionCrossesItself, ringCrossesItself } from './ringCrossing';

// The region types live in ./polyTypes (shared with the polygon-boolean-2d block port).
export type { MultiPoly, PolyWithHoles, Ring } from './polyTypes';

/**
 * Why a boolean produced no usable change:
 *  - `noop`      — the drawn area changed nothing (fully inside on add / no
 *                  overlap on subtract).
 *  - `empty`     — a subtract removed the whole region.
 *  - `disjoint`  — an add whose area doesn't touch the region (would spawn a
 *                  separate island, so it's rejected — "must overlap").
 *  - `degenerate`— the cutter ring was invalid (fewer than 3 points, or it
 *                  crosses itself: see `ringCrossing.ts`), the region crosses
 *                  itself (a bow-tie outline, holes crossing each other or
 *                  the outer), or the clipping library threw. Crossing input
 *                  is undefined at port polygon-boolean-2d@1 (the engines
 *                  read it three ways), so it is refused here, above the port.
 *  - `tilted`    — the target is a tilted extrusion (v59): its plan outline is
 *                  no longer its profile, so a 2D region boolean on the
 *                  profile wouldn't reshape the visible footprint. Rejected
 *                  before any geometry runs — see `applyExtrusionBoolean`.
 */
export type BooleanFailure = 'noop' | 'empty' | 'disjoint' | 'degenerate' | 'tilted';

export type BooleanResult =
  | { ok: true; pieces: MultiPoly }
  | { ok: false; reason: BooleanFailure };

/** Net enclosed area of a region (outer areas minus their holes). */
export const regionArea = (region: MultiPoly): number => {
  let a = 0;
  for (const piece of region) {
    a += polygonArea(piece.outer);
    for (const h of piece.holes) a -= polygonArea(h);
  }
  return a;
};

/**
 * Relative-tolerance "same area" test. Areas are mm², so they can be large
 * (millions); a relative epsilon keeps the no-op check meaningful at any scale.
 */
const sameArea = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(a, b, 1) * 1e-6;

/**
 * Crossing operands have no single meaning at the port (user decision Q7 = d): refuse them before it runs.
 * The base is stored geometry whose arcs were tessellated at ARC_TOL_MM, so a hole touching (or lying just
 * inside) an arc edge can sit up to that sag outside the chord: the base is judged at ARC_TOL_MM.
 */
const crossingOperands = (base: MultiPoly, ring: Ring): boolean =>
  ringCrossesItself(ring) || regionCrossesItself(base, ARC_TOL_MM);

/** Merge `add` into `base` (both open rings). Rejects a non-overlapping add. */
export const unionRegion = (base: MultiPoly, add: Ring): BooleanResult => {
  if (add.length < 3 || crossingOperands(base, add)) return { ok: false, reason: 'degenerate' };
  const r = polyBool('union', base, [{ outer: add, holes: [] }]);
  // A port failure (the library threw) is the old `catch`: degenerate.
  if (!r.ok) return { ok: false, reason: 'degenerate' };
  const out: MultiPoly = r.value;
  // A union that yields more pieces than we started with means the drawn area
  // didn't touch the region — reject it (an add "must overlap").
  if (out.length > base.length) return { ok: false, reason: 'disjoint' };
  if (out.length === 0) return { ok: false, reason: 'empty' };
  if (sameArea(regionArea(out), regionArea(base))) return { ok: false, reason: 'noop' };
  return { ok: true, pieces: out };
};

/** Difference `cut` out of `base` (both open rings). Rejects a no-op / total cut. */
export const subtractRegion = (base: MultiPoly, cut: Ring): BooleanResult => {
  if (cut.length < 3 || crossingOperands(base, cut)) return { ok: false, reason: 'degenerate' };
  const r = polyBool('difference', base, [{ outer: cut, holes: [] }]);
  if (!r.ok) return { ok: false, reason: 'degenerate' };
  const out: MultiPoly = r.value;
  const area = regionArea(out);
  if (out.length === 0 || area <= regionArea(base) * 1e-9) return { ok: false, reason: 'empty' };
  if (sameArea(area, regionArea(base))) return { ok: false, reason: 'noop' };
  return { ok: true, pieces: out };
};
