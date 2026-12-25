/**
 * PortSpec of polygon-triangulation-2d@1 (design sections 3.6, 5.1, 5.5). A
 * fixture is one polygon with holes, stored as rings (`input.rings`: the
 * outer, then each hole; open rings, mm) so a diff shows which ring changed;
 * decode flattens it into exactly what the app's call sites pass
 * (`coords` = flat xy, `holeStarts` = the vertex index of each hole).
 */
import { PORT, type PolygonTriangulation2D } from '@core/blocks/polygon-triangulation-2d/port';
import type { Vec2 } from '@core/geometry/vec2';
import type { FixtureJson } from '../fixture';
import type { InvariantResult, PortSpec } from '../port-spec';
import type { InputMeasures } from '../tolerance';
import { hashValue } from '../hash';
import { ringPerimeter } from '../geom/frame';
import { mapPoint, type Transform2D } from '../geom/transform';
import { boolCapProbe, contractProbe, deterministicProbe } from '../probes';
import { checkTri2D, ringsOfFlat, triDistance, type Tri2DTruths } from '../invariants/tri2d';
import { run, type TriIn, type TriOut } from './triangulation2D.run';

export type { TriIn, TriOut } from './triangulation2D.run';

/** Rings -> the flat input earcut and every adapter takes. */
export const flatOf = (rings: readonly (readonly Vec2[])[]): TriIn => {
  const coords: number[] = [];
  const holeStarts: number[] = [];
  rings.forEach((r, k) => {
    if (k > 0) holeStarts.push(coords.length / 2);
    for (const p of r) coords.push(p[0], p[1]);
  });
  return { coords, holeStarts };
};

/** The flat input -> rings (exact inverse of flatOf for sorted, in-range holeStarts). */
export const ringsOf = (input: TriIn): Vec2[][] => ringsOfFlat(input.coords, input.holeStarts);

export const decodeTri = (fx: Pick<FixtureJson, 'id' | 'input'>): TriIn => {
  const i = fx.input as { rings?: unknown };
  const point = (q: unknown) => Array.isArray(q) && q.length === 2 && q.every((x) => typeof x === 'number');
  if (!i || !Array.isArray(i.rings) || !i.rings.length || !i.rings.every((r) => Array.isArray(r) && r.every(point)))
    throw new Error(`[kit] ${fx.id}: input must be { rings: [outer, ...holes] } of [x, y] points`);
  return flatOf(i.rings as Vec2[][]);
};

export const measureTri = (input: TriIn): InputMeasures => {
  let maxAbs = 0;
  for (let i = 0; i < input.coords.length; i++) maxAbs = Math.max(maxAbs, Math.abs(input.coords[i]));
  const perimeterMm = ringsOf(input).reduce((s, r) => s + ringPerimeter(r), 0);
  return { maxAbs, perimeterMm, surfaceAreaMm2: 0 };
};

const sameIndices = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

export const triangulation2DSpec: PortSpec<PolygonTriangulation2D, TriIn, TriOut> = {
  block: 'polygon-triangulation-2d',
  port: PORT,
  float32: false,
  decode: decodeTri,
  run,
  measure: measureTri,
  check(input, out, tol, caps, ctx) {
    return checkTri2D({
      coords: input.coords,
      holeStarts: input.holeStarts,
      tris: out,
      tol,
      caps: { winding: (caps as { winding?: string }).winding },
      truths: ctx.fixture.truths as Tri2DTruths,
      seed: ctx.fixture.id,
      samples: ctx.samples,
      edgeSampleCap: ctx.pieceSampleCap,
      region: ctx.fixture.tags.includes('invalid-input') ? 'report' : 'must',
    });
  },
  compare(a, b, _tol, input) {
    if (sameIndices(a, b)) return { distanceMm: 0 };
    return { distanceMm: input ? triDistance(input.coords, input.holeStarts, a, b) : Infinity };
  },
  // Plain numbers: an adapter's typed array and another's number[] with the same indices hash alike.
  hash: (out) => hashValue(Array.from(out)),
  probes: [deterministicProbe, boolCapProbe('holesTouchingOuter'), contractProbe('winding', 'ccw'), contractProbe('winding', 'follows-input')],
  metamorphic: {
    input: (input, t) => transformTri(t, input),
    // A triangulation is not unique, so out(T(x)) is not compared with T(out(x)): the copy is judged by
    // the full invariants on its own input (area, inside, coverage), which is the relation that matters.
    // Only the triangle counts are reported.
    relate: (base, copy): InvariantResult[] => [{ name: 'metamorphic:triangles', level: 'report', ok: true, measured: copy.length / 3, detail: `base ${base.length / 3}` }],
  },
};

/** A metamorphic transform of a flat input (geometric ones map points; ring-shift and ring-reverse re-encode the rings). */
export const transformTri = (t: Transform2D, input: TriIn): TriIn => {
  const rings = ringsOf(input);
  if (t.kind === 'translate' || t.kind === 'rotate90' || t.kind === 'mirror-x' || t.kind === 'scale') return flatOf(rings.map((r) => r.map((p) => mapPoint(t, p))));
  if (t.kind === 'ring-shift') return flatOf(rings.map((r) => (r.length ? [...r.slice(t.by % r.length), ...r.slice(0, t.by % r.length)] : r)));
  if (t.kind === 'ring-reverse') return flatOf(rings.map((r) => [...r].reverse()));
  return flatOf(rings);
};
