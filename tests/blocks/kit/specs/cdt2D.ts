/**
 * PortSpec of terrain-tin-cdt@1 (design sections 3.6, 5.1, 5.5). A fixture is
 * one `triangulate` call: `input` is the port's Cdt2DInput as JSON
 * (`{ points, edges, delaunay, exterior }`), `truths` the analytic area,
 * triangle count, hole loops or crossing count where the case fixes them.
 *
 * Caps a fixture can require (`requires`, design 5.8): duplicate points need
 * `requiresDedupedPoints=false`, a vertex on a constraint's interior needs
 * `requiresConformedEdges=false`. Crossing constraints are `may-fail`, tagged
 * `probe:resolvesCrossings`: an adapter claiming `resolvesCrossings` must pass
 * them (added points on both crossing edges); any other adapter passes or
 * fails them gracefully (`crossing-constraints`, `engine-error`), and an ok
 * answer that drops a constraint is `wrong`.
 *
 * Metamorphic transforms (geom/transform.ts) read as: geometric kinds map the
 * points; `ring-reverse` reverses every constraint; `shuffle-pieces` shuffles
 * the constraint list; `ring-shift` relabels the points cyclically (point i
 * becomes point i + by).
 */
import { PORT, type ConstrainedDelaunay2D } from '@core/blocks/terrain-tin-cdt/port';
import type { Vec2 } from '@core/geometry/vec2';
import type { FixtureJson } from '../fixture';
import type { InvariantResult, PortSpec } from '../port-spec';
import type { InputMeasures, Tolerance } from '../tolerance';
import { hashValue } from '../hash';
import { originOf } from '../geom/frame';
import { describeTransform, isGeometric, lengthScale, mapPoint, type Transform2D } from '../geom/transform';
import { SegGrid } from '../geom/pslg';
import { pointSegDist } from '../geom/segments';
import { mulberry32 } from '../prng';
import { boolCapProbe, contractProbe, deterministicProbe } from '../probes';
import { checkCdt2D, type CdtTruths } from '../invariants/cdt2d';
import { run, type CdtIn, type CdtOut } from './cdt2D.run';

export type { CdtIn, CdtOut } from './cdt2D.run';

const isVec = (q: unknown): boolean => Array.isArray(q) && q.length === 2 && q.every((x) => typeof x === 'number');

export const decodeCdt = (fx: Pick<FixtureJson, 'id' | 'input'>): CdtIn => {
  const i = fx.input as { points?: unknown; edges?: unknown; delaunay?: unknown; exterior?: unknown };
  const pts = i?.points;
  const edges = i?.edges;
  const okPts = Array.isArray(pts) && pts.every(isVec);
  const n = okPts ? (pts as unknown[]).length : 0;
  const okEdges =
    Array.isArray(edges) && edges.every((e) => Array.isArray(e) && e.length === 2 && e.every((k) => Number.isInteger(k) && k >= 0 && k < n));
  if (!i || !okPts || !okEdges || typeof i.delaunay !== 'boolean' || (i.exterior !== 'drop' && i.exterior !== 'keep'))
    throw new Error(`[kit] ${fx.id}: input must be { points: Vec2[], edges: [i, j][] (indices in range), delaunay: boolean, exterior: 'drop' | 'keep' }`);
  return { points: pts as Vec2[], edges: edges as [number, number][], delaunay: i.delaunay, exterior: i.exterior };
};

export const measureCdt = (input: CdtIn): InputMeasures => {
  let maxAbs = 0;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of input.points) {
    maxAbs = Math.max(maxAbs, Math.abs(p[0]), Math.abs(p[1]));
    x0 = Math.min(x0, p[0]);
    y0 = Math.min(y0, p[1]);
    x1 = Math.max(x1, p[0]);
    y1 = Math.max(y1, p[1]);
  }
  let perimeterMm = Number.isFinite(x0) ? 2 * (x1 - x0 + (y1 - y0)) : 0;
  for (const [a, b] of input.edges) perimeterMm += Math.hypot(input.points[b][0] - input.points[a][0], input.points[b][1] - input.points[a][1]);
  return { maxAbs, perimeterMm, surfaceAreaMm2: 0 };
};

/** Triangles as sorted coordinate triples (what two outputs are compared on). */
const coordKey = (p: readonly number[]): string => `${p[0]},${p[1]}`;
const triSet = (out: CdtOut, map: (p: Vec2) => Vec2 = (p) => p): Set<string> => {
  const all: Vec2[] = [...out.points, ...(out.added ?? [])];
  return new Set(out.triangles.map((t) => t.map((i) => coordKey(map(all[i]))).sort().join('|')));
};
const edgeList = (out: CdtOut): Map<string, [Vec2, Vec2]> => {
  const all: Vec2[] = [...out.points, ...(out.added ?? [])];
  const m = new Map<string, [Vec2, Vec2]>();
  for (const t of out.triangles)
    for (let k = 0; k < 3; k++) {
      const a = all[t[k]];
      const b = all[t[(k + 1) % 3]];
      const ka = coordKey(a);
      const kb = coordKey(b);
      m.set(ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`, [a, b]);
    }
  return m;
};
/** Sum of triangle areas in the output's local frame. */
const areaOf = (out: CdtOut): number => {
  const all: Vec2[] = [...out.points, ...(out.added ?? [])];
  const o = originOf([all]);
  let s = 0;
  const at = (i: number): Vec2 => [all[i][0] - o[0], all[i][1] - o[1]];
  for (const [i, j, k] of out.triangles) {
    const a = at(i);
    const b = at(j);
    const c = at(k);
    s += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  }
  return s;
};

export const cdt2DSpec: PortSpec<ConstrainedDelaunay2D, CdtIn, CdtOut> = {
  block: 'terrain-tin-cdt',
  port: PORT,
  float32: false,
  decode: decodeCdt,
  run,
  measure: measureCdt,
  check(input, out, tol, caps, ctx) {
    return checkCdt2D({
      input,
      out,
      tol,
      caps: caps as { dropsHoleInteriors?: boolean },
      truths: ctx.fixture.truths as CdtTruths,
      seed: ctx.fixture.id,
      samples: ctx.samples,
    });
  },
  /**
   * 0 when both outputs hold the same triangles (by coordinates), else the largest distance from a midpoint of
   * an edge only one of them has to the other's edges: two valid CDTs of cocircular points differ by a flipped
   * diagonal (both pass the oracle; the triage decides), a wrong one by a missing piece.
   */
  compare(a, b) {
    const sa = triSet(a);
    const sb = triSet(b);
    if (sa.size === sb.size && [...sa].every((k) => sb.has(k))) return { distanceMm: 0 };
    const ea = edgeList(a);
    const eb = edgeList(b);
    let d = 0;
    for (const [x, y] of [
      [ea, eb],
      [eb, ea],
    ] as const) {
      const other = [...y.values()];
      if (!other.length) return { distanceMm: Infinity };
      const grid = new SegGrid(other, 0);
      for (const [k, [p, q]] of x) {
        if (y.has(k)) continue;
        const m: Vec2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        let best = Infinity;
        for (const i of grid.near(m)) best = Math.min(best, pointSegDist(m, other[i][0], other[i][1]));
        if (!Number.isFinite(best)) best = Math.min(...other.map(([u, v]) => pointSegDist(m, u, v)));
        // A flipped diagonal crosses its counterpart near the middle: report at least a tenth of the edge.
        d = Math.max(d, best, Math.hypot(q[0] - p[0], q[1] - p[1]) / 10);
      }
    }
    return { distanceMm: d };
  },
  hash: (out) => hashValue({ triangles: out.triangles, added: out.added ?? [] }),
  probes: [deterministicProbe, boolCapProbe('resolvesCrossings'), contractProbe('dropsHoleInteriors', true)],
  metamorphic: {
    input(input, t: Transform2D): CdtIn {
      if (isGeometric(t)) return { ...input, points: input.points.map((p) => mapPoint(t, p)), edges: input.edges.map(([a, b]) => [a, b]) };
      if (t.kind === 'ring-reverse') return { ...input, points: input.points.map((p) => [p[0], p[1]]), edges: input.edges.map(([a, b]) => [b, a]) };
      if (t.kind === 'shuffle-pieces') {
        const rnd = mulberry32(t.seed);
        const edges = input.edges.map(([a, b]) => [a, b] as [number, number]);
        for (let i = edges.length - 1; i > 0; i--) {
          const j = Math.floor(rnd() * (i + 1));
          [edges[i], edges[j]] = [edges[j], edges[i]];
        }
        return { ...input, points: input.points.map((p) => [p[0], p[1]]), edges };
      }
      if (t.kind === 'ring-shift') {
        const n = input.points.length;
        const to = (i: number) => (((i + t.by) % n) + n) % n;
        const points: Vec2[] = new Array(n);
        input.points.forEach((p, i) => (points[to(i)] = [p[0], p[1]]));
        return { ...input, points, edges: input.edges.map(([a, b]) => [to(a), to(b)]) };
      }
      return input;
    },
    relate(base, copy, t: Transform2D, tolBase: Tolerance, tolCopy: Tolerance): InvariantResult[] {
      const k = lengthScale(t);
      const res: InvariantResult[] = [];
      const aBase = areaOf(base);
      const aCopy = areaOf(copy);
      const areaTol = 2 * (tolCopy.areaMm2 + k * k * tolBase.areaMm2) + 1e-12 * aCopy;
      res.push({ name: 'metamorphic:area', level: 'must', ok: Math.abs(aCopy - k * k * aBase) <= areaTol, measured: aCopy - k * k * aBase, limit: areaTol, detail: describeTransform(t) });
      res.push({ name: 'metamorphic:triangles', level: 'must', ok: copy.triangles.length === base.triangles.length, measured: copy.triangles.length, limit: base.triangles.length, detail: describeTransform(t) });
      res.push({ name: 'metamorphic:added', level: 'must', ok: (copy.added ?? []).length === (base.added ?? []).length, measured: (copy.added ?? []).length, limit: (base.added ?? []).length });
      const sb = triSet(base, isGeometric(t) ? (p) => mapPoint(t, p) : (p) => p);
      const sc = triSet(copy);
      const same = sb.size === sc.size && [...sb].every((x) => sc.has(x));
      res.push({ name: 'metamorphic:same-triangles', level: 'report', ok: true, measured: same ? 'yes' : 'no' });
      return res;
    },
  },
};
