/**
 * roof-skeleton-2d invariants (roof stage 7). Pure TypeScript, independent of
 * any adapter: what a weighted straight skeleton must be, read from its faces.
 *
 * - faces: only moving edges own faces, each edge index in range;
 * - area: the faces tile the input ring (sum of face areas = ring area);
 * - own-edge: every face piece runs along its own input edge, and every
 *   moving edge is covered end to end by its faces;
 * - one-height: a face vertex has one height across every face it touches
 *   (height on face e = n_e . (x - ring[e]) / speeds[e]); none is negative;
 * - truth `height`: the rise of the last collapse, when the fixture states it.
 */
import type { SkeletonInput, SkeletonOutput } from '@core/blocks/roof-skeleton-2d/port';
import type { Vec2 } from '@core/geometry/vec2';
import type { InvariantResult } from '../port-spec';
import type { Tolerance } from '../tolerance';

export interface SkeletonTruths {
  area?: number;
  height?: number;
}

const signedArea = (r: readonly Vec2[]): number => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return s / 2;
};

const segDist = (q: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const s = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(a[0] + s * dx - q[0], a[1] + s * dy - q[1]);
};

const ringDist = (q: Vec2, ring: readonly Vec2[]): number => {
  let d = Infinity;
  for (let i = 0; i < ring.length; i++) d = Math.min(d, segDist(q, ring[i], ring[(i + 1) % ring.length]));
  return d;
};

export const checkSkeleton2D = (input: SkeletonInput, out: SkeletonOutput, tol: Tolerance, truths: SkeletonTruths = {}): InvariantResult[] => {
  const { ring, speeds } = input;
  const n = ring.length;
  const res: InvariantResult[] = [];
  const len = tol.lengthMm;

  const badEdge = out.faces.filter((f) => !(f.edge >= 0 && f.edge < n && speeds[f.edge] > 0));
  res.push({ name: 'faces', level: 'must', ok: badEdge.length === 0, measured: badEdge.length, limit: 0, detail: badEdge.length ? `edges ${badEdge.map((f) => f.edge).join(',')}` : undefined });
  if (badEdge.length) return res;

  const ringArea = signedArea(ring);
  const faceArea = out.faces.reduce((s, f) => s + Math.abs(signedArea(f.outer)) - f.holes.reduce((t, h) => t + Math.abs(signedArea(h)), 0), 0);
  res.push({ name: 'area', level: 'must', ok: Math.abs(faceArea - ringArea) <= tol.areaMm2, measured: Math.abs(faceArea - ringArea), limit: tol.areaMm2 });
  if (truths.area !== undefined)
    res.push({ name: 'truth:area', level: 'must', ok: Math.abs(ringArea - truths.area) <= tol.areaMm2, measured: ringArea, limit: truths.area });

  const covered = new Array<number>(n).fill(0);
  let orphan = 0;
  for (const f of out.faces) {
    const a = ring[f.edge];
    const b = ring[(f.edge + 1) % n];
    let held = 0;
    for (let i = 0; i < f.outer.length; i++) {
      const p = f.outer[i];
      const q = f.outer[(i + 1) % f.outer.length];
      if (segDist(p, a, b) <= len && segDist(q, a, b) <= len) held += Math.hypot(q[0] - p[0], q[1] - p[1]);
    }
    if (held <= len) orphan++;
    covered[f.edge] += held;
  }
  let gaps = 0;
  for (let e = 0; e < n; e++) {
    if (!(speeds[e] > 0)) continue;
    const l = Math.hypot(ring[(e + 1) % n][0] - ring[e][0], ring[(e + 1) % n][1] - ring[e][1]);
    if (Math.abs(covered[e] - l) > 4 * len) gaps++;
  }
  res.push({ name: 'own-edge', level: 'must', ok: orphan === 0 && gaps === 0, measured: orphan + gaps, limit: 0, detail: orphan || gaps ? `${orphan} face(s) off their edge, ${gaps} edge(s) not covered` : undefined });

  const height = (e: number, x: Vec2): number => {
    const a = ring[e];
    const b = ring[(e + 1) % n];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const nx = -(b[1] - a[1]) / l;
    const ny = (b[0] - a[0]) / l;
    return (nx * (x[0] - a[0]) + ny * (x[1] - a[1])) / speeds[e];
  };
  const maxSpeed = Math.max(...speeds);
  const minMoving = Math.min(...speeds.filter((s) => s > 0));
  const zTol = (8 * len) / minMoving + len * maxSpeed;
  let worst = 0;
  let below = 0;
  for (const f of out.faces)
    for (const v of [f.outer, ...f.holes].flat()) {
      const z = height(f.edge, v);
      if (z < -zTol) below++;
      for (const g of out.faces) {
        if (g === f || ringDist(v, g.outer) > len) continue;
        worst = Math.max(worst, Math.abs(height(g.edge, v) - z));
      }
    }
  res.push({ name: 'one-height', level: 'must', ok: worst <= zTol && below === 0, measured: worst, limit: zTol, detail: below ? `${below} vertex(es) below zero` : undefined });
  if (truths.height !== undefined)
    res.push({ name: 'truth:height', level: 'must', ok: Math.abs(out.height - truths.height) <= zTol, measured: out.height, limit: truths.height });
  return res;
};

/** Largest distance from a face vertex of one output to the same edge's faces in the other (both ways). */
export const skeletonDistance = (a: SkeletonOutput, b: SkeletonOutput): number => {
  let d = 0;
  const one = (x: SkeletonOutput, y: SkeletonOutput) => {
    for (const f of x.faces) {
      const others = y.faces.filter((g) => g.edge === f.edge);
      if (!others.length) return Infinity;
      for (const v of f.outer) d = Math.max(d, Math.min(...others.map((g) => ringDist(v, g.outer))));
    }
    return d;
  };
  return Math.max(one(a, b), one(b, a));
};
