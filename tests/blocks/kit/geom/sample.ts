/**
 * Seeded sample points for the membership oracles (design section 5.5):
 * uniform samples in a joint bbox, plus a jittered k x k grid inside each
 * piece's bbox so slivers and small islands are hit, plus points just off
 * every edge and vertex (boundarySamples) so a small wrong region next to an
 * edge is hit whatever the bbox.
 */
import type { Vec2 } from '@core/geometry/vec2';
import type { MultiPoly } from '@core/geometry/polyTypes';
import type { Bbox } from './frame';
import type { Rng } from '../prng';

export const uniformSamples = (b: Bbox, n: number, rnd: Rng): Vec2[] => {
  const out: Vec2[] = [];
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  if (!(w >= 0 && h >= 0)) return out;
  for (let i = 0; i < n; i++) out.push([b.minX + rnd() * w, b.minY + rnd() * h]);
  return out;
};

/** k x k jittered grid (k = 4 gives the spec's 16 per piece). */
export const stratifiedSamples = (b: Bbox, rnd: Rng, k = 4): Vec2[] => {
  const out: Vec2[] = [];
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  if (!(w >= 0 && h >= 0)) return out;
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) out.push([b.minX + ((i + rnd()) / k) * w, b.minY + ((j + rnd()) / k) * h]);
  return out;
};

/**
 * Points a distance `d` off both sides of every edge midpoint and every vertex of `m` (a vertex along the bisector
 * of its two edge normals, mitred so both edges are about `d` away, at most 4 d). Uniform and per-piece samples
 * thin out with the bbox, so a wrong region bordering an edge can hide beside a large input (a 120 x 240 mm error
 * next to the 2e7 mm strip wall/mesh.ts cuts with: kit self-test in poly2d.test.ts); a point just off the edge it
 * borders is not. Call in the local frame.
 */
export const boundarySamples = (m: MultiPoly, d: number): Vec2[] => {
  const out: Vec2[] = [];
  for (const p of m) {
    for (const r of [p.outer, ...p.holes]) {
      const n = r.length;
      if (n < 2) continue;
      const nx = new Float64Array(n);
      const ny = new Float64Array(n);
      const has = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const a = r[i];
        const b = r[(i + 1) % n];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (!(len > 0 && Number.isFinite(len))) continue;
        nx[i] = -dy / len;
        ny[i] = dx / len;
        has[i] = 1;
        const mx = a[0] + dx / 2;
        const my = a[1] + dy / 2;
        out.push([mx + d * nx[i], my + d * ny[i]], [mx - d * nx[i], my - d * ny[i]]);
      }
      for (let i = 0; i < n; i++) {
        const j = (i + n - 1) % n;
        if (!has[i] && !has[j]) continue;
        const k = has[i] ? i : j;
        let bx = nx[i] + nx[j];
        let by = ny[i] + ny[j];
        let len = Math.hypot(bx, by);
        if (len < 1e-9) {
          bx = nx[k];
          by = ny[k];
          len = 1;
        }
        bx /= len;
        by /= len;
        const s = d / Math.max(0.25, Math.abs(bx * nx[k] + by * ny[k]));
        const q = r[i];
        out.push([q[0] + s * bx, q[1] + s * by], [q[0] - s * bx, q[1] - s * by]);
      }
    }
  }
  return out;
};

/** At most `cap` indices out of n, evenly spread and always including the first and last. */
export const spreadIndices = (n: number, cap: number): number[] => {
  if (n <= cap) return Array.from({ length: n }, (_, i) => i);
  const out = new Set<number>();
  for (let i = 0; i < cap; i++) out.add(Math.round((i * (n - 1)) / (cap - 1)));
  return [...out];
};
