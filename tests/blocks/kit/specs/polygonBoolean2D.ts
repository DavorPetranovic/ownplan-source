/**
 * PortSpec of polygon-boolean-2d@1 (design sections 3.4, 5.1, 5.5). A fixture
 * is a pair (A, B); the spec runs all four ops on it, the identities in
 * invariants/poly2d.ts check the ops against each other, and the pair's
 * outcome is the worst of its four.
 */
import { fail, type Fail } from '@core/blocks/port';
import { PORT, type BoolOp, type PolygonBoolean2D } from '@core/blocks/polygon-boolean-2d/port';
import type { MultiPoly } from '@core/geometry/polyTypes';
import type { FixtureJson } from '../fixture';
import type { InvariantResult, PortSpec } from '../port-spec';
import type { InputMeasures, Tolerance } from '../tolerance';
import { hashValue } from '../hash';
import { localMulti, maxAbsOf, originOf, ringPerimeter, ringsOf } from '../geom/frame';
import { hausdorffMulti } from '../geom/hausdorff';
import { describeTransform, lengthScale, transformMulti, type Transform2D } from '../geom/transform';
import { boolCapProbe, contractProbe, deterministicProbe, rangeProbes } from '../probes';
import { OPS, checkPoly2D, sameRegion, type Poly2DTruths } from '../invariants/poly2d';
import { run, type PolyBoolIn, type PolyBoolOut } from './polygonBoolean2D.run';

export type { PolyBoolIn, PolyBoolOut } from './polygonBoolean2D.run';

const isPiece = (v: unknown): boolean => {
  const p = v as { outer?: unknown; holes?: unknown };
  const ring = (r: unknown) => Array.isArray(r) && r.every((q) => Array.isArray(q) && q.length === 2 && q.every((x) => typeof x === 'number'));
  return typeof v === 'object' && v !== null && ring(p.outer) && Array.isArray(p.holes) && (p.holes as unknown[]).every(ring);
};

export const decodePolyBool = (fx: Pick<FixtureJson, 'id' | 'input'>): PolyBoolIn => {
  const i = fx.input as { subject?: unknown; clip?: unknown };
  const okMulti = (m: unknown) => Array.isArray(m) && m.every(isPiece);
  if (!i || !okMulti(i.subject) || !okMulti(i.clip)) throw new Error(`[kit] ${fx.id}: input must be { subject: MultiPoly, clip: MultiPoly }`);
  return { subject: i.subject as MultiPoly, clip: i.clip as MultiPoly };
};

export const measurePolyBool = (input: PolyBoolIn): InputMeasures => {
  let perimeterMm = 0;
  for (const r of ringsOf(input.subject, input.clip)) perimeterMm += ringPerimeter(r);
  return { maxAbs: maxAbsOf(ringsOf(input.subject, input.clip)), perimeterMm, surfaceAreaMm2: 0 };
};

/** Output for hashing: values and reasons, never the free-text detail. */
const hashable = (out: PolyBoolOut) => OPS.map((op) => (out[op].ok ? { ok: true, value: out[op].value } : { ok: false, reason: (out[op] as Fail<string>).reason }));

const okValue = (out: PolyBoolOut, op: BoolOp): MultiPoly | null => {
  const r = out[op];
  return r.ok ? r.value : null;
};

export const polygonBoolean2DSpec: PortSpec<PolygonBoolean2D, PolyBoolIn, PolyBoolOut> = {
  block: 'polygon-boolean-2d',
  port: PORT,
  float32: false,
  decode: decodePolyBool,
  run,
  measure: measurePolyBool,
  check(input, out, tol, caps, ctx) {
    const outputs: Partial<Record<BoolOp, MultiPoly | null>> = {};
    for (const op of OPS) outputs[op] = okValue(out, op);
    const c = caps as { orientation?: string; quantumMm?: number };
    return checkPoly2D({
      subject: input.subject,
      clip: input.clip,
      outputs,
      tol,
      caps: { orientation: c.orientation, quantumMm: c.quantumMm },
      truths: ctx.fixture.truths as Poly2DTruths,
      seed: ctx.fixture.id,
      samples: ctx.samples,
      pieceSampleCap: ctx.pieceSampleCap,
      membership: ctx.fixture.tags.includes('invalid-input') ? 'report' : 'must',
    });
  },
  compare(a, b) {
    let d = 0;
    for (const op of OPS) {
      const x = okValue(a, op);
      const y = okValue(b, op);
      if (!x || !y) {
        if (x !== y) d = Infinity;
        continue;
      }
      const o = originOf(ringsOf(x, y));
      d = Math.max(d, hausdorffMulti(localMulti(x, o), localMulti(y, o)));
    }
    return { distanceMm: d };
  },
  hash: (out) => hashValue(hashable(out)),
  probes: [
    deterministicProbe,
    boolCapProbe('holesTouchingOuter'),
    boolCapProbe('acceptsOverlappingPieces'),
    contractProbe('orientation', 'normalized'),
    ...rangeProbes,
  ],
  failureOf(out) {
    for (const op of OPS) {
      const r = out[op];
      if (!r.ok) return fail(r.reason, `${op}${r.detail ? `: ${r.detail}` : ''}`);
    }
    return null;
  },
  metamorphic: {
    input: (input, t) =>
      t.kind === 'swap-operands' ? { subject: input.clip, clip: input.subject } : { subject: transformMulti(t, input.subject), clip: transformMulti(t, input.clip) },
    relate(base, copy, t: Transform2D, tolBase: Tolerance, tolCopy: Tolerance): InvariantResult[] {
      const res: InvariantResult[] = [];
      const k = lengthScale(t);
      const lenTol = tolCopy.lengthMm + k * tolBase.lengthMm;
      const areaTol = 2 * (tolCopy.areaMm2 + k * k * tolBase.areaMm2);
      for (const op of OPS) {
        if (t.kind === 'swap-operands' && op === 'difference') continue; // A - B and B - A are unrelated
        const x = okValue(base, op);
        const y = okValue(copy, op);
        if (!x || !y) continue; // each side's own outcome covers a failure
        const tx = t.kind === 'swap-operands' ? x : transformMulti(t, x);
        res.push(...sameRegion(`metamorphic:${op}`, tx, y, lenTol, areaTol, `${describeTransform(t)}|${op}`));
      }
      return res;
    },
  },
};
