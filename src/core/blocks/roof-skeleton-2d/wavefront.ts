/**
 * Production adapter of `roof-skeleton-2d@1`: an in-house weighted wavefront,
 * written for Ownplan with campskeleton (Apache-2.0, Tom Kelly) as the reading
 * reference for the event model. No code is copied from it.
 *
 * Method. Every edge line moves inward at its own speed; each wavefront vertex
 * is the meeting point of its two lines and moves at a constant velocity
 * between events. One step finds the earliest event over the whole wavefront
 * (O(n^2): every edge collapse, every reflex vertex against every edge of its
 * loop), moves every vertex to that rise, and then settles the topology:
 *
 * 1. Cluster: vertices closer than `eps` become one point (union-find), so
 *    simultaneous events at one point (a pyramid apex, a hip-to-ridge corner,
 *    two reflex vertices meeting) are handled as one.
 * 2. Edge events: consecutive vertices of a loop in one cluster merge.
 * 3. Split events: a reflex vertex touching an edge of its loop (or another
 *    vertex of its loop) splits the loop in two at that point.
 * 4. Loops with fewer than three vertices or no area are gone.
 *
 * Steps 2 and 3 repeat until nothing changes. Each step records, for every
 * wavefront edge, the quadrilateral it swept since the previous step; the
 * quads of one input edge are glued into its face by cancelling the shared
 * sides (after splitting T-junctions) and chaining what is left into rings.
 * Positions are snapped to the cluster point at every step, so the quads of
 * consecutive steps share exactly equal corners.
 */
import { fail, ok, type Result } from '../port';
import type { Vec2 } from '../../geometry/vec2';
import { PORT, type RoofSkeleton2D, type SkeletonFace, type SkeletonInput, type SkeletonOutput, type SkeletonReason } from './port';

export const WAVEFRONT_REV = 1;
export const WAVEFRONT_ID = `custom:weighted-wavefront@${WAVEFRONT_REV}`;
const MAX_VERTICES = 256;
const RATE = 1e-12;

interface Line {
  dx: number;
  dy: number;
  /** Inward unit normal. */
  nx: number;
  ny: number;
  /** n . x = c + s * h on the line at rise h. */
  c: number;
  s: number;
}

interface WV {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Position at the previous step (the bottom of this step's quads). */
  px: number;
  py: number;
  ein: number;
  eout: number;
  cl: number;
}

interface Quad {
  line: number;
  pts: Vec2[];
  t0: number;
  t1: number;
}

class Stop extends Error {
  constructor(
    readonly reason: SkeletonReason,
    detail: string,
  ) {
    super(detail);
  }
}

const signedArea = (r: readonly Vec2[]): number => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return s / 2;
};

const segDist = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(ax + t * dx - px, ay + t * dy - py);
};

/** Proper or touching intersection of segments ab and cd. */
const segsMeet = (a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean => {
  const o = (p: Vec2, q: Vec2, r: Vec2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const on = (p: Vec2, q: Vec2, r: Vec2, v: number) =>
    v === 0 && Math.min(p[0], q[0]) <= r[0] && r[0] <= Math.max(p[0], q[0]) && Math.min(p[1], q[1]) <= r[1] && r[1] <= Math.max(p[1], q[1]);
  return on(c, d, a, d1) || on(c, d, b, d2) || on(a, b, c, d3) || on(a, b, d, d4);
};

const validate = (input: SkeletonInput): string | null => {
  const { ring, speeds } = input;
  if (!Array.isArray(ring) || !Array.isArray(speeds)) return 'ring and speeds must be arrays';
  const n = ring.length;
  if (n < 3) return 'fewer than three points';
  if (n > MAX_VERTICES) return `more than ${MAX_VERTICES} points`;
  if (speeds.length !== n) return 'one speed per edge';
  if (!ring.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))) return 'a point is not finite';
  if (!speeds.every((s) => Number.isFinite(s) && s >= 0)) return 'a speed is negative or not finite';
  if (!speeds.some((s) => s > 0)) return 'every edge is static';
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const c = ring[(i + 2) % n];
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (l1 === 0) return `edge ${i} has no length`;
    if (l2 === 0) continue;
    const cr = ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) / (l1 * l2);
    if (Math.abs(cr) < 1e-12) return `edges ${i} and ${(i + 1) % n} are in line`;
  }
  if (!(signedArea(ring) > 0)) return 'the ring is not counter-clockwise';
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segsMeet(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) return `edges ${i} and ${j} cross`;
    }
  return null;
};

const run = (input: SkeletonInput): SkeletonOutput => {
  const ring = input.ring;
  const n = ring.length;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of ring) {
    minX = Math.min(minX, p[0]);
    minY = Math.min(minY, p[1]);
    maxX = Math.max(maxX, p[0]);
    maxY = Math.max(maxY, p[1]);
  }
  const L = Math.hypot(maxX - minX, maxY - minY);
  const eps = Math.max(1e-6, 1e-7 * L);

  const lines: Line[] = ring.map((a, i) => {
    const b = ring[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dx = (b[0] - a[0]) / len;
    const dy = (b[1] - a[1]) / len;
    return { dx, dy, nx: -dy, ny: dx, c: -dy * a[0] + dx * a[1], s: input.speeds[i] };
  });

  const setVelocity = (v: WV): void => {
    const a = lines[v.ein];
    const b = lines[v.eout];
    const det = a.nx * b.ny - a.ny * b.nx;
    if (Math.abs(det) > 1e-9) {
      v.vx = (a.s * b.ny - a.ny * b.s) / det;
      v.vy = (a.nx * b.s - a.s * b.nx) / det;
      return;
    }
    if (a.nx * b.nx + a.ny * b.ny > 0 && Math.abs(a.s - b.s) <= 1e-9 * (1 + Math.max(a.s, b.s))) {
      v.vx = a.nx * a.s;
      v.vy = a.ny * a.s;
      return;
    }
    throw new Stop('degenerate', `parallel edges ${v.ein} and ${v.eout} meet with different speeds`);
  };
  const reflex = (v: WV): boolean => {
    const a = lines[v.ein];
    const b = lines[v.eout];
    return a.dx * b.dy - a.dy * b.dx < -1e-12;
  };

  let loops: WV[][] = [
    ring.map((p, i) => ({ x: p[0], y: p[1], vx: 0, vy: 0, px: p[0], py: p[1], ein: (i - 1 + n) % n, eout: i, cl: i })),
  ];
  for (const v of loops[0]) setVelocity(v);

  const quads: Quad[] = [];
  let tau = 0;
  let idle = 0;
  const cap = 64 + 16 * n * n;
  for (let iter = 0; loops.length; iter++) {
    if (iter > cap) throw new Stop('engine-error', 'the wavefront did not settle');

    // 1. Earliest event.
    let dt = Infinity;
    for (const loop of loops) {
      const m = loop.length;
      for (let k = 0; k < m; k++) {
        const A = loop[k];
        const B = loop[(k + 1) % m];
        const l = lines[A.eout];
        const len = l.dx * (B.x - A.x) + l.dy * (B.y - A.y);
        const rate = l.dx * (B.vx - A.vx) + l.dy * (B.vy - A.vy);
        if (rate < -RATE) dt = Math.min(dt, Math.max(0, len) / -rate);
      }
      for (const V of loop) {
        if (!reflex(V)) continue;
        for (let k = 0; k < m; k++) {
          const A = loop[k];
          const B = loop[(k + 1) % m];
          if (A === V || B === V) continue;
          const l = lines[A.eout];
          const f = l.nx * V.x + l.ny * V.y - (l.c + l.s * tau);
          const rate = l.nx * V.vx + l.ny * V.vy - l.s;
          if (f < -eps || rate >= -RATE) continue;
          const t = Math.max(0, f) / -rate;
          if (t >= dt) continue;
          const ax = A.x + A.vx * t;
          const ay = A.y + A.vy * t;
          const u = l.dx * (V.x + V.vx * t - ax) + l.dy * (V.y + V.vy * t - ay);
          const len = l.dx * (B.x + B.vx * t - ax) + l.dy * (B.y + B.vy * t - ay);
          if (u >= -eps && u <= len + eps) dt = t;
        }
      }
    }
    if (!Number.isFinite(dt)) throw new Stop('engine-error', `the wavefront stopped with ${loops.length} loop(s) left`);
    if (dt <= 0) {
      if (++idle > 8) throw new Stop('engine-error', 'an event repeats without progress');
    } else idle = 0;

    // 2. Advance every vertex.
    const all = loops.flat();
    for (const v of all) {
      v.px = v.x;
      v.py = v.y;
      v.x += v.vx * dt;
      v.y += v.vy * dt;
    }
    const t0 = tau;
    tau += dt;

    // 3. Cluster and snap.
    const parent = all.map((_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++)
        if (Math.abs(all[i].x - all[j].x) < eps && Math.abs(all[i].y - all[j].y) < eps && Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y) < eps)
          parent[find(i)] = find(j);
    const sum = new Map<number, [number, number, number]>();
    all.forEach((v, i) => {
      const r = find(i);
      const s = sum.get(r) ?? [0, 0, 0];
      s[0] += v.x;
      s[1] += v.y;
      s[2] += 1;
      sum.set(r, s);
    });
    all.forEach((v, i) => {
      const r = find(i);
      const s = sum.get(r)!;
      v.cl = r;
      if (s[2] > 1) {
        v.x = s[0] / s[2];
        v.y = s[1] / s[2];
      }
    });

    // 4. The quads swept in this step.
    if (dt > 0)
      for (const loop of loops) {
        const m = loop.length;
        for (let k = 0; k < m; k++) {
          const A = loop[k];
          const B = loop[(k + 1) % m];
          if (!(lines[A.eout].s > 0)) continue;
          quads.push({ line: A.eout, pts: [[A.px, A.py], [B.px, B.py], [B.x, B.y], [A.x, A.y]], t0, t1: tau });
        }
      }

    // 5. Topology.
    const make = (from: WV, ein: number, eout: number): WV => ({ x: from.x, y: from.y, vx: 0, vy: 0, px: from.x, py: from.y, ein, eout, cl: from.cl });
    let changed = true;
    let guardN = 0;
    while (changed) {
      if (++guardN > 4 * n + 64) throw new Stop('engine-error', 'the topology did not settle');
      changed = false;
      const next: WV[][] = [];
      for (const loop of loops) {
        const m = loop.length;
        if (loop.every((v) => v.cl === loop[0].cl)) {
          changed = true;
          continue;
        }
        let s = 0;
        while (loop[s].cl === loop[(s - 1 + m) % m].cl) s++;
        const r = [...loop.slice(s), ...loop.slice(0, s)];
        const out: WV[] = [];
        for (let i = 0; i < m; ) {
          let j = i;
          while (j + 1 < m && r[j + 1].cl === r[i].cl) j++;
          out.push(j === i ? r[i] : make(r[i], r[i].ein, r[j].eout));
          i = j + 1;
        }
        if (out.length !== m) changed = true;
        if (out.length >= 3) next.push(out);
        else changed = changed || out.length !== m;
      }
      loops = next;
      if (changed) continue;
      // Splits.
      split: for (let li = 0; li < loops.length; li++) {
        const loop = loops[li];
        const m = loop.length;
        for (let vi = 0; vi < m; vi++) {
          const V = loop[vi];
          if (!reflex(V)) continue;
          const R = [...loop.slice(vi), ...loop.slice(0, vi)];
          for (let a = 1; a + 1 < m; a++) {
            const A = R[a];
            const B = R[a + 1];
            if (A.cl !== V.cl && B.cl !== V.cl && segDist(V.x, V.y, A.x, A.y, B.x, B.y) >= 2 * eps) continue;
            const v2 = make(V, A.eout, V.eout);
            const v1 = make(V, V.ein, A.eout);
            const loop2 = [...R.slice(1, a + 1), v2];
            const loop1 = [...R.slice(a + 1), v1];
            loops = [...loops.slice(0, li), ...[loop1, loop2].filter((q) => q.length >= 3), ...loops.slice(li + 1)];
            changed = true;
            break split;
          }
        }
      }
    }
    // Loops with no area left are gone; their remaining sweep is below the tolerance.
    loops = loops.filter((loop) => {
      const pts = loop.map((v) => [v.x, v.y] as Vec2);
      let per = 0;
      for (let i = 0; i < pts.length; i++) per += Math.hypot(pts[(i + 1) % pts.length][0] - pts[i][0], pts[(i + 1) % pts.length][1] - pts[i][1]);
      return Math.abs(signedArea(pts)) > eps * per;
    });
    for (const loop of loops) for (const v of loop) setVelocity(v);
  }

  // Each quad corner lies on its own line at its own rise.
  for (const q of quads) {
    const l = lines[q.line];
    const rises = [q.t0, q.t0, q.t1, q.t1];
    q.pts.forEach((p, k) => {
      const off = l.nx * p[0] + l.ny * p[1] - (l.c + l.s * rises[k]);
      if (Math.abs(off) > 16 * eps * (1 + l.s)) throw new Stop('engine-error', `edge ${q.line} left its line by ${off.toExponential(2)} mm`);
    });
  }

  const faces: SkeletonFace[] = [];
  for (let e = 0; e < n; e++) {
    if (!(lines[e].s > 0)) continue;
    faces.push(...glue(quads.filter((q) => q.line === e), e, eps));
  }
  return { faces, height: tau };
};

const keyOf = (p: Vec2): string => `${p[0]},${p[1]}`;

/** Glue one edge's quads into rings: split T-junctions, cancel shared sides, chain the rest. */
const glue = (quads: Quad[], edge: number, eps: number): SkeletonFace[] => {
  const pts = new Map<string, Vec2>();
  for (const q of quads) for (const p of q.pts) pts.set(keyOf(p), p);
  const verts = [...pts.values()];
  const count = new Map<string, number>(); // "a|b" -> net directed count
  const add = (a: Vec2, b: Vec2): void => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    if (ka === kb) return;
    const back = `${kb}|${ka}`;
    const nb = count.get(back) ?? 0;
    if (nb > 0) {
      if (nb === 1) count.delete(back);
      else count.set(back, nb - 1);
      return;
    }
    count.set(`${ka}|${kb}`, (count.get(`${ka}|${kb}`) ?? 0) + 1);
  };
  for (const q of quads)
    for (let k = 0; k < 4; k++) {
      const a = q.pts[k];
      const b = q.pts[(k + 1) % 4];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      if (l2 === 0) continue;
      const cuts: [number, Vec2][] = [];
      for (const v of verts) {
        const t = ((v[0] - a[0]) * dx + (v[1] - a[1]) * dy) / l2;
        if (t <= 0 || t >= 1) continue;
        if (keyOf(v) === keyOf(a) || keyOf(v) === keyOf(b)) continue;
        if (Math.hypot(a[0] + t * dx - v[0], a[1] + t * dy - v[1]) < eps) cuts.push([t, v]);
      }
      cuts.sort((p, r) => p[0] - r[0]);
      let prev = a;
      for (const [, v] of cuts) {
        add(prev, v);
        prev = v;
      }
      add(prev, b);
    }

  // Chain.
  const outgoing = new Map<string, string[]>();
  for (const [k, c] of count) {
    const [ka, kb] = k.split('|');
    for (let i = 0; i < c; i++) outgoing.set(ka, [...(outgoing.get(ka) ?? []), kb]);
  }
  const rings: Vec2[][] = [];
  for (const start of [...outgoing.keys()].sort()) {
    while ((outgoing.get(start) ?? []).length) {
      const ring: Vec2[] = [pts.get(start)!];
      let prevK = start;
      let cur = outgoing.get(start)!.shift()!;
      let steps = 0;
      while (cur !== start) {
        if (++steps > 100000) throw new Stop('engine-error', `face ${edge} does not close`);
        const p = pts.get(cur)!;
        ring.push(p);
        const opts = outgoing.get(cur) ?? [];
        if (!opts.length) throw new Stop('engine-error', `face ${edge} has an open boundary`);
        const q = pts.get(prevK)!;
        const ix = p[0] - q[0];
        const iy = p[1] - q[1];
        let best = 0;
        let bestAng = -Infinity;
        opts.forEach((o, i) => {
          const r = pts.get(o)!;
          const ox = r[0] - p[0];
          const oy = r[1] - p[1];
          const ang = Math.atan2(ix * oy - iy * ox, ix * ox + iy * oy);
          if (ang > bestAng) {
            bestAng = ang;
            best = i;
          }
        });
        const nextK = opts.splice(best, 1)[0];
        prevK = cur;
        cur = nextK;
      }
      rings.push(simplify(ring, eps));
    }
  }

  const outers: SkeletonFace[] = [];
  const holes: Vec2[][] = [];
  for (const r of rings) {
    if (r.length < 3) continue;
    const a = signedArea(r);
    if (Math.abs(a) <= eps * eps) continue;
    if (a > 0) outers.push({ edge, outer: r, holes: [] });
    else holes.push(r);
  }
  for (const h of holes) {
    const host = outers.find((f) => inside(h[0], f.outer)) ?? outers[0];
    if (host) host.holes.push(h);
  }
  return outers;
};

const inside = (p: Vec2, ring: Vec2[]): boolean => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
};

/** Drop repeated points and points on a straight run. */
const simplify = (ring: Vec2[], eps: number): Vec2[] => {
  let r = ring.slice();
  let changed = true;
  while (changed && r.length >= 3) {
    changed = false;
    for (let i = 0; i < r.length; i++) {
      const a = r[(i - 1 + r.length) % r.length];
      const b = r[i];
      const c = r[(i + 1) % r.length];
      const lac = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
      const same = Math.hypot(b[0] - a[0], b[1] - a[1]) < eps;
      if (same || (lac > 0 && Math.abs(cr) <= eps * lac && dot >= 0)) {
        r = [...r.slice(0, i), ...r.slice(i + 1)];
        changed = true;
        break;
      }
    }
  }
  return r;
};

export const weightedWavefront: RoofSkeleton2D = {
  port: PORT,
  id: WAVEFRONT_ID,
  licence: 'LicenseRef-ownplan-authored',
  loading: 'bundled',
  layer: 'core',
  caps: { weighted: true, staticEdges: true, deterministic: true, maxVertices: MAX_VERTICES },
  skeleton(input): Result<SkeletonOutput, SkeletonReason> {
    const bad = validate(input);
    if (bad) return fail('invalid-input', bad);
    try {
      return ok(run(input));
    } catch (err) {
      if (err instanceof Stop) return fail(err.reason, err.message);
      return fail('engine-error', err);
    }
  },
};
