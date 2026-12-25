/**
 * PortSpec of roof-skeleton-2d@1 (roof stage 7). A fixture is one weighted
 * polygon: `input.ring` (counter-clockwise, open, mm) and `input.speeds` (one
 * per edge, 0 = static). Invariants: kit/invariants/skeleton2d.ts.
 */
import { PORT, type RoofSkeleton2D } from '@core/blocks/roof-skeleton-2d/port';
import type { Vec2 } from '@core/geometry/vec2';
import type { FixtureJson } from '../fixture';
import type { PortSpec } from '../port-spec';
import type { InputMeasures } from '../tolerance';
import { hashValue } from '../hash';
import { ringPerimeter } from '../geom/frame';
import { boolCapProbe, deterministicProbe } from '../probes';
import { checkSkeleton2D, skeletonDistance, type SkeletonTruths } from '../invariants/skeleton2d';
import { run, type SkelIn, type SkelOut } from './roofSkeleton2D.run';

export type { SkelIn, SkelOut } from './roofSkeleton2D.run';

export const decodeSkeleton = (fx: Pick<FixtureJson, 'id' | 'input'>): SkelIn => {
  const i = fx.input as { ring?: unknown; speeds?: unknown };
  const point = (q: unknown) => Array.isArray(q) && q.length === 2 && q.every((x) => typeof x === 'number');
  if (!i || !Array.isArray(i.ring) || !i.ring.every(point) || !Array.isArray(i.speeds) || !i.speeds.every((s) => typeof s === 'number'))
    throw new Error(`[kit] ${fx.id}: input must be { ring: [x, y][], speeds: number[] }`);
  return { ring: i.ring as Vec2[], speeds: i.speeds as number[] };
};

export const measureSkeleton = (input: SkelIn): InputMeasures => {
  let maxAbs = 0;
  for (const p of input.ring) maxAbs = Math.max(maxAbs, Math.abs(p[0]), Math.abs(p[1]));
  return { maxAbs, perimeterMm: ringPerimeter(input.ring.map((p) => [p[0], p[1]] as Vec2)), surfaceAreaMm2: 0 };
};

export const roofSkeleton2DSpec: PortSpec<RoofSkeleton2D, SkelIn, SkelOut> = {
  block: 'roof-skeleton-2d',
  port: PORT,
  float32: false,
  decode: decodeSkeleton,
  run,
  measure: measureSkeleton,
  check: (input, out, tol, _caps, ctx) => checkSkeleton2D(input, out, tol, ctx.fixture.truths as SkeletonTruths),
  compare: (a, b) => ({ distanceMm: skeletonDistance(a, b) }),
  hash: (out) => hashValue(out),
  probes: [deterministicProbe, boolCapProbe('weighted'), boolCapProbe('staticEdges')],
};
