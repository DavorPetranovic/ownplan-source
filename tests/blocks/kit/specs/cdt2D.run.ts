/**
 * The terrain-tin-cdt port call, and nothing else: lab hosts bundle this file
 * next to a candidate (design 5.9). One fixture is one `triangulate` call; an
 * ok result also carries the input's points, so `compare` and the metamorphic
 * relation (which see outputs only) can measure triangles in millimetres.
 */
import { ok, type Result } from '@core/blocks/port';
import type { Vec2 } from '@core/geometry/vec2';
import type { Cdt2DInput, Cdt2DOutput, ConstrainedDelaunay2D } from '@core/blocks/terrain-tin-cdt/port';

export type CdtIn = Cdt2DInput;
export type CdtOut = Cdt2DOutput & { readonly points: readonly Vec2[] };

export const run = (adapter: ConstrainedDelaunay2D, input: CdtIn): Result<CdtOut, string> => {
  const r = adapter.triangulate(input);
  return r.ok ? ok({ ...r.value, points: input.points }, r.warnings) : r;
};
