/**
 * Fills cut to a drawing's boundary on paper, for the DXF sheet writer (dxf.ts):
 * the drawing's own fills by one intersection, an underlay's even-odd fills
 * as one region.
 */
import type { Vec2 } from '../geometry/vec2';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { polyBool } from '../blocks';
import type { DxfFill } from './dxfPrims';

/** Whether `p` lies inside the rings, read even-odd. */
export const insideRings = (p: Vec2, rings: Vec2[][]): boolean => {
  let inside = false;
  for (const r of rings) if (pointInPolygon(p, r)) inside = !inside;
  return inside;
};

/** A fill cut to a drawing's boundary rings (outer first, holes after). */
export const clipFill = (f: DxfFill, rings: Vec2[][]): DxfFill[] => {
  const r = polyBool('intersection', [{ outer: f.rings[0], holes: f.rings.slice(1) }], [{ outer: rings[0], holes: rings.slice(1) }]);
  if (!r.ok) return [];
  return r.value.map((p) => ({ ...f, rings: [p.outer, ...p.holes] }));
};

/** Above this many rings an underlay fill is cut ring by ring and the pieces rejoined into one even-odd fill. */
const UNDERLAY_XOR_RINGS = 400;

/** An underlay fill (rings read even-odd) cut to the drawing's boundary: XOR into one region, then cut. */
export const clipUnderlayFill = (f: DxfFill, rings: Vec2[][]): DxfFill[] => {
  if (f.rings.every((r) => r.every((p) => insideRings(p, rings)))) return [f];
  if (f.rings.length === 1) return clipFill(f, rings);
  if (f.rings.length > UNDERLAY_XOR_RINGS) {
    // Intersection distributes over XOR: cut each ring alone, then put every
    // piece back into ONE fill so even-odd still makes the holes.
    const pieces = f.rings.flatMap((r) => clipFill({ ...f, rings: [r] }, rings).flatMap((p) => p.rings));
    return pieces.length ? [{ ...f, rings: pieces }] : [];
  }
  let region: { outer: Vec2[]; holes: Vec2[][] }[] = [];
  for (const r of f.rings) {
    const x = polyBool('xor', region, [{ outer: r, holes: [] }]);
    if (!x.ok) return [];
    region = x.value;
  }
  const cut = polyBool('intersection', region, [{ outer: rings[0], holes: rings.slice(1) }]);
  if (!cut.ok) return [];
  return cut.value.map((p) => ({ ...f, rings: [p.outer, ...p.holes] }));
};
