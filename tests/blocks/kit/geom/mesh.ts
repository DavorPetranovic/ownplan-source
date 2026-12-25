/**
 * Translation-safe 3D mesh geometry for the mesh-boolean-3d kit (design
 * sections 5.4 and 5.5, D26). Every measure is taken in the fixture's local
 * frame (float32 positions widened to float64, minus an exact per-axis shift),
 * with the vendored robust predicates for every sign that decides a topology
 * or a membership.
 *
 * - topology: weld at tol, then split edges at T-junction vertices, then
 *   count directed edges: `closed` = every undirected edge balanced
 *   (as many a->b as b->a uses); `tJunctions` = edges that needed a split.
 * - winding number along an axis ray: exact (orient2d / orient3d) with a
 *   symbolic perturbation of the query point, so a ray through an edge or a
 *   vertex is counted once; null when the point lies on the surface.
 * - point-to-surface distance (the oracle's near-boundary skip, Hausdorff).
 */
import type { MeshData } from '@core/mesh/extrude';
import { orient2d, orient3d } from './predicates';

export type V3 = [number, number, number];

export interface LocalMesh {
  /** xyz per vertex, float64, local frame. */
  pos: Float64Array;
  /** Triangle vertex indices (3 per triangle). */
  tri: Uint32Array;
}

export interface Box3 {
  min: V3;
  max: V3;
}

const axisShift = (lo: number, hi: number): number => {
  if (!(Number.isFinite(lo) && Number.isFinite(hi))) return 0;
  if (lo > 0 && hi <= 2 * lo) return lo;
  if (hi < 0 && lo >= 2 * hi) return hi;
  return 0;
};

/** Per-axis exact shift (Sterbenz: every coordinate within a factor of 2 of the bbox minimum), else 0. */
export const meshOrigin = (meshes: Iterable<MeshData>): V3 => {
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) {
    const p = m.positions;
    for (let i = 0; i + 2 < p.length; i += 3)
      for (let k = 0; k < 3; k++) {
        if (p[i + k] < lo[k]) lo[k] = p[i + k];
        if (p[i + k] > hi[k]) hi[k] = p[i + k];
      }
  }
  return [axisShift(lo[0], hi[0]), axisShift(lo[1], hi[1]), axisShift(lo[2], hi[2])];
};

export const maxAbsMesh = (meshes: Iterable<MeshData>): number => {
  let m = 0;
  for (const x of meshes) for (let i = 0; i < x.positions.length; i++) m = Math.max(m, Math.abs(x.positions[i]));
  return m;
};

export const toLocal = (m: MeshData, o: V3): LocalMesh => {
  const n = Math.floor(m.positions.length / 3);
  const pos = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = m.positions[i * 3 + k] - o[k];
  return { pos, tri: m.indices };
};

export const vertexOf = (m: LocalMesh, i: number): V3 => [m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2]];
export const triCount = (m: LocalMesh): number => Math.floor(m.tri.length / 3);

/** Structural problems: indices out of range or a non-integral triangle count (strings, at most `limit`). */
export const indexProblems = (m: LocalMesh, limit = 4): string[] => {
  const out: string[] = [];
  const n = m.pos.length / 3;
  if (m.tri.length % 3 !== 0) out.push(`${m.tri.length} indices is not whole triangles`);
  for (let i = 0; i < m.tri.length && out.length < limit; i++) if (m.tri[i] >= n) out.push(`index ${m.tri[i]} >= ${n} vertices at ${i}`);
  for (let i = 0; i < m.pos.length && out.length < limit; i++) if (!Number.isFinite(m.pos[i])) out.push(`non-finite coordinate at ${i}`);
  return out;
};

export const boxOf = (ms: Iterable<LocalMesh>): Box3 => {
  const b: Box3 = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const m of ms) {
    // Only vertices that a triangle uses (an adapter may leave unused vertices behind).
    for (let t = 0; t < m.tri.length; t++) {
      const i = m.tri[t] * 3;
      for (let k = 0; k < 3; k++) {
        const v = m.pos[i + k];
        if (v < b.min[k]) b.min[k] = v;
        if (v > b.max[k]) b.max[k] = v;
      }
    }
  }
  return b;
};
export const boxEmpty = (b: Box3): boolean => !(b.min[0] <= b.max[0] && b.min[1] <= b.max[1] && b.min[2] <= b.max[2]);
export const boxUnion = (a: Box3, b: Box3): Box3 => ({
  min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
  max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
});
/** How far `inner` sticks out of `outer` (0 when contained). An empty `inner` is contained in anything. */
export const boxExcess = (inner: Box3, outer: Box3): number => {
  if (boxEmpty(inner)) return 0;
  if (boxEmpty(outer)) return Infinity;
  let e = 0;
  for (let k = 0; k < 3; k++) e = Math.max(e, outer.min[k] - inner.min[k], inner.max[k] - outer.max[k]);
  return e;
};

/** Signed volume by the divergence theorem, relative to the first used vertex (no huge cross terms). */
export const signedVolume = (m: LocalMesh): number => {
  if (m.tri.length < 3) return 0;
  const r = m.tri[0] * 3;
  const [rx, ry, rz] = [m.pos[r], m.pos[r + 1], m.pos[r + 2]];
  let v = 0;
  for (let t = 0; t + 2 < m.tri.length; t += 3) {
    const a = m.tri[t] * 3;
    const b = m.tri[t + 1] * 3;
    const c = m.tri[t + 2] * 3;
    const ax = m.pos[a] - rx, ay = m.pos[a + 1] - ry, az = m.pos[a + 2] - rz;
    const bx = m.pos[b] - rx, by = m.pos[b + 1] - ry, bz = m.pos[b + 2] - rz;
    const cx = m.pos[c] - rx, cy = m.pos[c + 1] - ry, cz = m.pos[c + 2] - rz;
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
};

const triArea = (m: LocalMesh, t: number): { area: number; longest: number } => {
  const a = m.tri[t] * 3;
  const b = m.tri[t + 1] * 3;
  const c = m.tri[t + 2] * 3;
  const ux = m.pos[b] - m.pos[a], uy = m.pos[b + 1] - m.pos[a + 1], uz = m.pos[b + 2] - m.pos[a + 2];
  const vx = m.pos[c] - m.pos[a], vy = m.pos[c + 1] - m.pos[a + 1], vz = m.pos[c + 2] - m.pos[a + 2];
  const wx = m.pos[c] - m.pos[b], wy = m.pos[c + 1] - m.pos[b + 1], wz = m.pos[c + 2] - m.pos[b + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  return { area: Math.hypot(nx, ny, nz) / 2, longest: Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(wx, wy, wz)) };
};

export const surfaceArea = (m: LocalMesh): number => {
  let s = 0;
  for (let t = 0; t + 2 < m.tri.length; t += 3) s += triArea(m, t).area;
  return s;
};

/** Triangles whose height (2 area / longest edge) is below tol: needles, caps and zero-area triangles. */
export const degenerateTriangles = (m: LocalMesh, tol: number): { count: number; worstHeight: number } => {
  let count = 0;
  let worst = Infinity;
  for (let t = 0; t + 2 < m.tri.length; t += 3) {
    const { area, longest } = triArea(m, t);
    const h = longest > 0 ? (2 * area) / longest : 0;
    if (h < tol) {
      count++;
      worst = Math.min(worst, h);
    }
  }
  return { count, worstHeight: count ? worst : NaN };
};

// ---------- weld and topology ----------

/** Vertex -> canonical id, merging vertices closer than tol (grid of cell tol, 27 neighbours). */
export const weld = (m: LocalMesh, tol: number): { id: Uint32Array; canon: V3[] } => {
  const n = m.pos.length / 3;
  const id = new Uint32Array(n);
  const canon: V3[] = [];
  const cell = Math.max(tol, 1e-300);
  // Numeric cell hash; a collision only adds candidates, which the distance test filters.
  const grid = new Map<number, number[]>();
  const key = (i: number, j: number, k: number) => (Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791)) | 0;
  const t2 = tol * tol;
  for (let v = 0; v < n; v++) {
    const p: V3 = [m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]];
    const ci = Math.floor(p[0] / cell), cj = Math.floor(p[1] / cell), ck = Math.floor(p[2] / cell);
    let found = -1;
    for (let di = -1; di <= 1 && found < 0; di++)
      for (let dj = -1; dj <= 1 && found < 0; dj++)
        for (let dk = -1; dk <= 1 && found < 0; dk++) {
          for (const c of grid.get(key(ci + di, cj + dj, ck + dk)) ?? []) {
            const q = canon[c];
            if ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2 <= t2) {
              found = c;
              break;
            }
          }
        }
    if (found < 0) {
      found = canon.length;
      canon.push(p);
      const k = key(ci, cj, ck);
      const list = grid.get(k);
      if (list) list.push(found);
      else grid.set(k, [found]);
    }
    id[v] = found;
  }
  return { id, canon };
};

export interface Topology {
  /** Triangles that are not degenerate in index space after the weld. */
  triangles: number;
  /** Triangles that collapsed (two corners welded together). */
  collapsed: number;
  /** Undirected edges whose a->b and b->a counts differ after T-junction splitting. */
  unbalanced: number;
  /** Undirected edges used more than twice (two sheets touching along an edge). */
  nonManifold: number;
  /** Edges that had to be split at a vertex lying on them (within tol). */
  tJunctions: number;
  /** Every undirected edge balanced: the surface has no boundary (watertight) and a consistent orientation. */
  closed: boolean;
}

// Numeric edge keys (canonical ids stay far below 2^26, so a * 2^26 + b is exact): string keys tripled the
// strict line's time on the dense fixtures.
const K26 = 67108864;
const dkey = (a: number, b: number) => a * K26 + b;
const ekey = (a: number, b: number) => (a < b ? a * K26 + b : b * K26 + a);

/** Distance of p from segment ab, and its parameter in [0, 1]. */
const segDist = (p: V3, a: V3, b: V3): { d: number; t: number } => {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const L = ux * ux + uy * uy + uz * uz;
  if (L === 0) return { d: Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]), t: 0 };
  const t = ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy + (p[2] - a[2]) * uz) / L;
  const c = Math.max(0, Math.min(1, t));
  return { d: Math.hypot(p[0] - a[0] - c * ux, p[1] - a[1] - c * uy, p[2] - a[2] - c * uz), t };
};

export const topology = (m: LocalMesh, tol: number): Topology => {
  const { id, canon } = weld(m, tol);
  const directed = new Map<number, number>(); // dkey(a, b) -> uses
  const undirected = new Map<number, [number, number]>();
  let triangles = 0;
  let collapsed = 0;
  const add = (a: number, b: number, k = 1) => {
    directed.set(dkey(a, b), (directed.get(dkey(a, b)) ?? 0) + k);
    if (!undirected.has(ekey(a, b))) undirected.set(ekey(a, b), a < b ? [a, b] : [b, a]);
  };
  for (let t = 0; t + 2 < m.tri.length; t += 3) {
    const a = id[m.tri[t]], b = id[m.tri[t + 1]], c = id[m.tri[t + 2]];
    if (a === b || b === c || c === a) {
      collapsed++;
      continue;
    }
    triangles++;
    add(a, b);
    add(b, c);
    add(c, a);
  }
  const uses = (a: number, b: number) => directed.get(dkey(a, b)) ?? 0;
  const unbalancedKeys = () => [...undirected.entries()].filter(([, [a, b]]) => uses(a, b) !== uses(b, a));

  // T-junctions: split each unbalanced edge at the canonical vertices strictly inside it (within tol).
  let tJunctions = 0;
  const bad = unbalancedKeys();
  if (bad.length) {
    const order = canon.map((_, i) => i).sort((i, j) => canon[i][0] - canon[j][0]);
    const xs = order.map((i) => canon[i][0]);
    const lowerBound = (x: number) => {
      let lo = 0, hi = xs.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (xs[mid] < x) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    for (const [k, [a, b]] of bad) {
      const A = canon[a], B = canon[b];
      const inner: { v: number; t: number }[] = [];
      const x0 = Math.min(A[0], B[0]) - tol, x1 = Math.max(A[0], B[0]) + tol;
      for (let s = lowerBound(x0); s < xs.length && xs[s] <= x1; s++) {
        const v = order[s];
        if (v === a || v === b) continue;
        const q = segDist(canon[v], A, B);
        if (q.d <= tol && q.t > 0 && q.t < 1) inner.push({ v, t: q.t });
      }
      if (!inner.length) continue;
      tJunctions++;
      inner.sort((p, q) => p.t - q.t);
      const chain = [a, ...inner.map((x) => x.v), b];
      const ab = uses(a, b), ba = uses(b, a);
      directed.delete(dkey(a, b));
      directed.delete(dkey(b, a));
      undirected.delete(k);
      for (let i = 0; i + 1 < chain.length; i++) {
        if (ab) add(chain[i], chain[i + 1], ab);
        if (ba) add(chain[i + 1], chain[i], ba);
      }
    }
  }
  let unbalanced = 0;
  let nonManifold = 0;
  for (const [a, b] of undirected.values()) {
    const x = uses(a, b), y = uses(b, a);
    if (x !== y) unbalanced++;
    if (x + y > 2) nonManifold++;
  }
  return { triangles, collapsed, unbalanced, nonManifold, tJunctions, closed: unbalanced === 0 };
};

// ---------- winding number along axis rays (exact) ----------

/** orient3d sign of this vendored build, calibrated once: +1 when det(b - a, c - a, d - a) > 0 gives orient3d > 0. */
const O3 = Math.sign(orient3d(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1));
/** Sign of det(b - a, c - a, d - a), exact. */
const det3 = (a: V3, b: V3, c: V3, d: V3): number =>
  O3 * Math.sign(orient3d(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]));
/** Counterclockwise-positive 2D orientation, exact (robust-predicates' orient2d is clockwise-positive). */
const ccw = (au: number, av: number, bu: number, bv: number, cu: number, cv: number): number => -Math.sign(orient2d(au, av, bu, bv, cu, cv));

/** The (u, v) plane of an axis ray, cyclic so that the normal's axis component is ccw(a, b, c) in (u, v). */
const UV: readonly [number, number][] = [
  [1, 2],
  [2, 0],
  [0, 1],
];

/** p + (eps, eps^2) strictly left of a -> b (symbolic perturbation; ties broken the same way for every triangle). */
const leftOf = (au: number, av: number, bu: number, bv: number, pu: number, pv: number): boolean => {
  const o = ccw(au, av, bu, bv, pu, pv);
  if (o !== 0) return o > 0;
  return bv < av || (bv === av && bu > au);
};

class AxisGrid {
  readonly cells: number[][];
  readonly n: number;
  readonly lo: [number, number];
  readonly size: [number, number];
  constructor(
    readonly mesh: LocalMesh,
    readonly axis: 0 | 1 | 2,
  ) {
    const [iu, iv] = UV[axis];
    const tc = triCount(mesh);
    this.n = Math.max(1, Math.min(128, Math.ceil(Math.sqrt(tc))));
    let lu = Infinity, lv = Infinity, hu = -Infinity, hv = -Infinity;
    for (let t = 0; t < mesh.tri.length; t++) {
      const i = mesh.tri[t] * 3;
      lu = Math.min(lu, mesh.pos[i + iu]);
      hu = Math.max(hu, mesh.pos[i + iu]);
      lv = Math.min(lv, mesh.pos[i + iv]);
      hv = Math.max(hv, mesh.pos[i + iv]);
    }
    this.lo = [lu, lv];
    this.size = [Math.max((hu - lu) / this.n, 1e-300), Math.max((hv - lv) / this.n, 1e-300)];
    this.cells = Array.from({ length: this.n * this.n }, () => []);
    for (let t = 0; t + 2 < mesh.tri.length; t += 3) {
      let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
      for (let k = 0; k < 3; k++) {
        const i = mesh.tri[t + k] * 3;
        a = Math.min(a, mesh.pos[i + iu]);
        c = Math.max(c, mesh.pos[i + iu]);
        b = Math.min(b, mesh.pos[i + iv]);
        d = Math.max(d, mesh.pos[i + iv]);
      }
      const [i0, j0] = this.cellOf(a, b);
      const [i1, j1] = this.cellOf(c, d);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) this.cells[i * this.n + j].push(t);
    }
  }
  cellOf(u: number, v: number): [number, number] {
    const i = Math.min(this.n - 1, Math.max(0, Math.floor((u - this.lo[0]) / this.size[0])));
    const j = Math.min(this.n - 1, Math.max(0, Math.floor((v - this.lo[1]) / this.size[1])));
    return [i, j];
  }
  /** Winding number of p along +axis; null when p lies on the surface. */
  winding(p: V3): number | null {
    const [iu, iv] = UV[this.axis];
    const pu = p[iu], pv = p[iv];
    if (!(pu >= this.lo[0] && pv >= this.lo[1] && pu <= this.lo[0] + this.n * this.size[0] && pv <= this.lo[1] + this.n * this.size[1])) return 0;
    const [ci, cj] = this.cellOf(pu, pv);
    const m = this.mesh;
    let w = 0;
    for (const t of this.cells[ci * this.n + cj]) {
      const A: V3 = vertexOf(m, m.tri[t]);
      let B: V3 = vertexOf(m, m.tri[t + 1]);
      let C: V3 = vertexOf(m, m.tri[t + 2]);
      const s = ccw(A[iu], A[iv], B[iu], B[iv], C[iu], C[iv]);
      if (s === 0) continue; // parallel to the ray: never crossed under the perturbation
      if (s < 0) [B, C] = [C, B];
      if (!leftOf(A[iu], A[iv], B[iu], B[iv], pu, pv) || !leftOf(B[iu], B[iv], C[iu], C[iv], pu, pv) || !leftOf(C[iu], C[iv], A[iu], A[iv], pu, pv)) continue;
      // The crossing is ahead of p (along +axis) when det(B - A, C - A, p - A) has the sign opposite to the
      // normal's axis component (positive after the swap above).
      const d = det3(A, B, C, p);
      if (d === 0) return null;
      if (d < 0) w += s;
    }
    return w;
  }
}

/** Membership of points in a closed oriented mesh: nonzero winding along +x, +y and +z, majority of the three. */
export class MeshInside {
  private readonly grids: AxisGrid[];
  private readonly box: Box3;
  constructor(mesh: LocalMesh) {
    this.grids = [new AxisGrid(mesh, 0), new AxisGrid(mesh, 1), new AxisGrid(mesh, 2)];
    this.box = boxOf([mesh]);
  }
  /** inside: majority vote; split: the three rays disagree (an open or self-overlapping surface); onSurface: exactly on it. */
  classify(p: V3): { inside: boolean; split: boolean; onSurface: boolean; winding: number[] } {
    // Strictly outside the closed box: no ray from p meets the surface (every winding is 0).
    const b = this.box;
    if (boxEmpty(b) || p[0] < b.min[0] || p[1] < b.min[1] || p[2] < b.min[2] || p[0] > b.max[0] || p[1] > b.max[1] || p[2] > b.max[2])
      return { inside: false, split: false, onSurface: false, winding: [0, 0, 0] };
    const w: number[] = [];
    for (const g of this.grids) {
      const x = g.winding(p);
      if (x === null) return { inside: false, split: false, onSurface: true, winding: [] };
      w.push(x);
    }
    const votes = w.filter((x) => x !== 0).length;
    return { inside: votes >= 2, split: votes !== 0 && votes !== 3, onSurface: false, winding: w };
  }
}

// ---------- distance to the surface ----------

/** Closest distance from p to triangle abc (Ericson, Real-Time Collision Detection 5.1.5). */
export const pointTriangleDistance = (p: V3, a: V3, b: V3, c: V3): number => {
  const sub = (x: V3, y: V3): V3 => [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
  const dot = (x: V3, y: V3) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  const dist = (q: V3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  if (d1 <= 0 && d2 <= 0) return dist(a);
  const bp = sub(p, b);
  const d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return dist(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return dist([a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]]);
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return dist(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return dist([a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]]);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return dist([b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])]);
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  return dist([a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]);
};

/** Distance queries against the triangles of several meshes, through a uniform grid of padded triangle boxes. */
export class SurfaceIndex {
  private readonly tris: [V3, V3, V3][] = [];
  private readonly cells = new Map<string, number[]>();
  private readonly cell: number;
  constructor(
    meshes: readonly LocalMesh[],
    private readonly pad: number,
  ) {
    for (const m of meshes) for (let t = 0; t + 2 < m.tri.length; t += 3) this.tris.push([vertexOf(m, m.tri[t]), vertexOf(m, m.tri[t + 1]), vertexOf(m, m.tri[t + 2])]);
    const b = boxOf(meshes);
    const ext = boxEmpty(b) ? 1 : Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2], 1e-9);
    this.cell = Math.max(ext / Math.max(1, Math.cbrt(this.tris.length) * 2), pad, 1e-9);
    this.tris.forEach(([a, bb, c], i) => {
      const lo = [0, 1, 2].map((k) => Math.floor((Math.min(a[k], bb[k], c[k]) - pad) / this.cell));
      const hi = [0, 1, 2].map((k) => Math.floor((Math.max(a[k], bb[k], c[k]) + pad) / this.cell));
      for (let x = lo[0]; x <= hi[0]; x++)
        for (let y = lo[1]; y <= hi[1]; y++)
          for (let z = lo[2]; z <= hi[2]; z++) {
            const k = `${x},${y},${z}`;
            const list = this.cells.get(k);
            if (list) list.push(i);
            else this.cells.set(k, [i]);
          }
    });
  }
  /** True when p lies within `pad` of any triangle. */
  near(p: V3): boolean {
    const k = `${Math.floor(p[0] / this.cell)},${Math.floor(p[1] / this.cell)},${Math.floor(p[2] / this.cell)}`;
    for (const i of this.cells.get(k) ?? []) {
      const [a, b, c] = this.tris[i];
      if (pointTriangleDistance(p, a, b, c) <= this.pad) return true;
    }
    return false;
  }
  /**
   * Distance from p to the nearest triangle: grid shells around p's cell, stopping once the best distance is no
   * more than the shell's inner radius (a triangle first met in shell r + 1 is at least r cells away); brute
   * force when the shells outgrow the grid (a far-off point).
   */
  distance(p: V3): number {
    const c = [0, 1, 2].map((k) => Math.floor(p[k] / this.cell));
    let best = Infinity;
    const seen = new Set<number>();
    const maxR = 2 * Math.ceil(Math.cbrt(Math.max(1, this.tris.length))) + 4;
    for (let r = 0; r <= maxR; r++) {
      for (let x = -r; x <= r; x++)
        for (let y = -r; y <= r; y++)
          for (let z = -r; z <= r; z++) {
            if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) !== r) continue;
            for (const i of this.cells.get(`${c[0] + x},${c[1] + y},${c[2] + z}`) ?? []) {
              if (seen.has(i)) continue;
              seen.add(i);
              const [a, b, t] = this.tris[i];
              best = Math.min(best, pointTriangleDistance(p, a, b, t));
            }
          }
      if (best <= r * this.cell) return best;
    }
    for (const [a, b, t] of this.tris) best = Math.min(best, pointTriangleDistance(p, a, b, t));
    return best;
  }
  get size(): number {
    return this.tris.length;
  }
}

/** One-sided vertex-to-surface Hausdorff from a's used vertices to b's triangles, both ways (max). */
export const hausdorffMesh = (a: LocalMesh, b: LocalMesh): number => {
  const ta = triCount(a), tb = triCount(b);
  if (ta === 0 && tb === 0) return 0;
  if (ta === 0 || tb === 0) return Infinity;
  const one = (x: LocalMesh, y: LocalMesh) => {
    const idx = new SurfaceIndex([y], 0);
    const used = new Set<number>(x.tri);
    let d = 0;
    for (const v of used) d = Math.max(d, idx.distance(vertexOf(x, v)));
    return d;
  };
  return Math.max(one(a, b), one(b, a));
};
