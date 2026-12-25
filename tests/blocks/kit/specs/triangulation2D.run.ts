/**
 * The polygon-triangulation-2d port call, and nothing else: lab hosts bundle
 * this file next to a candidate (design 5.9). The output is handed back as a
 * plain number[] (earcut's own array passes through untouched): a typed or
 * custom ArrayLike would not survive the JSON the lab saves outputs in.
 */
import { ok, type Result } from '@core/blocks/port';
import type { PolygonTriangulation2D } from '@core/blocks/polygon-triangulation-2d/port';

export interface TriIn {
  /** Flat xy: the outer ring, then each hole (open rings, mm). */
  coords: number[];
  /** Vertex index of each hole's first vertex. */
  holeStarts: number[];
}
export type TriOut = number[];

export const run = (adapter: PolygonTriangulation2D, input: TriIn): Result<TriOut, string> => {
  const r = adapter.triangulate(input.coords, input.holeStarts);
  if (!r.ok) return r;
  return Array.isArray(r.value) ? (r as Result<TriOut, string>) : ok(Array.from(r.value));
};
