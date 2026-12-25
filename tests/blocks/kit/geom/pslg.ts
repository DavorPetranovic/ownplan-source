/**
 * Faces of a planar straight-line graph, for the terrain-tin-cdt oracle
 * (design section 5.5). Call in the local frame (geom/frame.ts).
 *
 * The port's `exterior: 'drop'` keeps what cdt2d keeps: the triangles an odd
 * number of constraint crossings away from the outside (cdt2d floods from the
 * hull and flips sides at each constraint it crosses). The oracle computes the
 * same region from the constraints alone, never from an engine's output:
 *
 * 1. Noding: points within `tol` merge; an edge is split at every vertex
 *    within `tol` of its interior (a T-junction) and at every proper crossing
 *    with another edge (the crossing point is a new vertex).
 * 2. A half-edge structure: outgoing half-edges sorted by angle at each
 *    vertex; each face is traced with the face on the left of its half-edges.
 *    A component's outer face is its face of least signed area.
 * 3. Nesting: a component lies in the face that a leftward ray from its
 *    leftmost vertex meets first (outer faces resolved through their own
 *    component's parent; the recursion always moves left, so it ends).
 * 4. Depth: breadth-first over faces adjacent across a noded edge, from the
 *    unbounded face. Odd depth = the 'drop' domain.
 *
 * Point location (`locate`) uses the same leftward ray, so a sample, a
 * centroid or an isolated point gets the face that contains it.
 */
import type { Vec2 } from '@core/geometry/vec2';
import { orient, pointSegDist } from './segments';

export const UNBOUNDED = -1;

/** Uniform-grid bucket of segments (padded by `pad`), for proximity queries. */
export class SegGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly x0: number;
  private readonly y0: number;
  private readonly size: number;
  private readonly nx: number;
  constructor(
    private readonly segs: readonly (readonly [Vec2, Vec2])[],
    pad: number,
  ) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [a, b] of segs) {
      x0 = Math.min(x0, a[0], b[0]);
      y0 = Math.min(y0, a[1], b[1]);
      x1 = Math.max(x1, a[0], b[0]);
      y1 = Math.max(y1, a[1], b[1]);
    }
    const ext = Math.max(x1 - x0, y1 - y0, 1e-9);
    const n = Math.max(1, Math.min(512, Math.ceil(Math.sqrt(Math.max(1, segs.length)))));
    this.size = Number.isFinite(ext) ? ext / n : 1;
    this.x0 = Number.isFinite(x0) ? x0 - pad : 0;
    this.y0 = Number.isFinite(y0) ? y0 - pad : 0;
    this.nx = n + 3;
    segs.forEach(([a, b], i) => {
      const cx0 = this.cx(Math.min(a[0], b[0]) - pad);
      const cx1 = this.cx(Math.max(a[0], b[0]) + pad);
      const cy0 = this.cy(Math.min(a[1], b[1]) - pad);
      const cy1 = this.cy(Math.max(a[1], b[1]) + pad);
      for (let x = cx0; x <= cx1; x++) for (let y = cy0; y <= cy1; y++) this.push(x, y, i);
    });
  }
  private cx(x: number): number {
    return Math.max(0, Math.min(this.nx - 1, Math.floor((x - this.x0) / this.size)));
  }
  private cy(y: number): number {
    return Math.max(0, Math.min(this.nx - 1, Math.floor((y - this.y0) / this.size)));
  }
  private push(x: number, y: number, i: number): void {
    const k = y * this.nx + x;
    const c = this.cells.get(k);
    if (c) c.push(i);
    else this.cells.set(k, [i]);
  }
  /** Segment indices that may lie within `pad` of p. */
  near(p: Vec2): readonly number[] {
    return this.cells.get(this.cy(p[1]) * this.nx + this.cx(p[0])) ?? [];
  }
  /** Is p within d (<= pad) of a segment? */
  within(p: Vec2, d: number): boolean {
    for (const i of this.near(p)) {
      const [a, b] = this.segs[i];
      if (pointSegDist(p, a, b) <= d) return true;
    }
    return false;
  }
}

/** Convex hull (monotone chain, exact orient), counterclockwise, collinear points dropped. */
export const convexHull = (pts: readonly Vec2[]): Vec2[] => {
  const s = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const uniq: Vec2[] = [];
  for (const p of s) if (!uniq.length || uniq[uniq.length - 1][0] !== p[0] || uniq[uniq.length - 1][1] !== p[1]) uniq.push(p);
  if (uniq.length < 3) return uniq;
  const half = (list: Vec2[]): Vec2[] => {
    const h: Vec2[] = [];
    for (const p of list) {
      while (h.length >= 2 && orient(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...half(uniq), ...half([...uniq].reverse())];
};

/** Area of a ring relative to its first vertex (positive = counterclockwise). */
export const ringAreaRel = (r: readonly Vec2[]): number => {
  if (r.length < 3) return 0;
  const [ox, oy] = r[0];
  let a = 0;
  for (let i = 1; i + 1 < r.length; i++) a += (r[i][0] - ox) * (r[i + 1][1] - oy) - (r[i + 1][0] - ox) * (r[i][1] - oy);
  return a / 2;
};

export interface Arrangement {
  /** Arrangement vertices: merged input points, then crossing points. */
  vertices: Vec2[];
  /** Input point index -> arrangement vertex. */
  vertexOf: Int32Array;
  /** Noded edges, undirected (u < v). Half-edge 2e runs u -> v, 2e + 1 runs v -> u. */
  edges: [number, number][];
  /** Noded edges of each input edge, in order (empty for a zero-length or degenerate input edge). */
  chains: number[][];
  /** Proper crossings found between input edges (0 for a valid, non-crossing input). */
  crossings: number;
  /** Crossing points (local frame), one per proper crossing (merged within tol). */
  crossingPoints: Vec2[];
  /** Depth of the face on each side of noded edge e: [left of u->v, right of u->v]. */
  sideDepth(e: number): [number, number];
  /** Constraint crossings from the outside to the face containing p (p not on an edge). */
  depthAt(p: Vec2): number;
  /** Area of the odd-depth faces: the 'drop' domain. */
  oddArea: number;
  /** Number of faces, bounded faces with odd depth (report). */
  faces: number;
  oddFaces: number;
}

const key = (u: number, v: number): string => (u < v ? `${u},${v}` : `${v},${u}`);

export const arrangementOf = (points: readonly Vec2[], inEdges: readonly (readonly [number, number])[], tol: number): Arrangement => {
  // ---- merge points within tol ----
  const vertices: Vec2[] = [];
  const cell = Math.max(tol, 1e-300) * 2;
  const buckets = new Map<string, number[]>();
  const bkey = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  const findOrAdd = (p: Vec2): number => {
    const bx = Math.floor(p[0] / cell);
    const by = Math.floor(p[1] / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        for (const j of buckets.get(`${bx + dx},${by + dy}`) ?? []) {
          const q = vertices[j];
          if (Math.hypot(q[0] - p[0], q[1] - p[1]) <= tol) return j;
        }
      }
    const id = vertices.length;
    vertices.push([p[0], p[1]]);
    const k = bkey(p[0], p[1]);
    const b = buckets.get(k);
    if (b) b.push(id);
    else buckets.set(k, [id]);
    return id;
  };
  const vertexOf = new Int32Array(points.length);
  points.forEach((p, i) => (vertexOf[i] = findOrAdd(p)));

  // ---- input edges on merged vertices ----
  const base: [number, number][] = inEdges.map(([a, b]) => [vertexOf[a], vertexOf[b]]);
  const splits: { t: number; v: number }[][] = base.map(() => []);
  const segOf = (i: number): [Vec2, Vec2] => [vertices[base[i][0]], vertices[base[i][1]]];
  const live = base.map(([a, b]) => a !== b);

  // T-junctions: a vertex within tol of an edge's interior splits it.
  const segs = base.map((_, i) => segOf(i));
  const grid = new SegGrid(segs, tol);
  const vertexCount0 = vertices.length;
  for (let v = 0; v < vertexCount0; v++) {
    const p = vertices[v];
    for (const i of grid.near(p)) {
      if (!live[i]) continue;
      const [a, b] = base[i];
      if (v === a || v === b) continue;
      const [pa, pb] = segs[i];
      if (pointSegDist(p, pa, pb) > tol) continue;
      const dx = pb[0] - pa[0];
      const dy = pb[1] - pa[1];
      const t = ((p[0] - pa[0]) * dx + (p[1] - pa[1]) * dy) / (dx * dx + dy * dy);
      if (t > 0 && t < 1) splits[i].push({ t, v });
    }
  }

  // Proper crossings (exact orientation), candidate pairs by x-extent sweep.
  let crossings = 0;
  const crossingPoints: Vec2[] = [];
  const order = base
    .map((_, i) => i)
    .filter((i) => live[i])
    .map((i) => ({ i, lo: Math.min(segs[i][0][0], segs[i][1][0]), hi: Math.max(segs[i][0][0], segs[i][1][0]) }))
    .sort((u, w) => u.lo - w.lo);
  for (let x = 0; x < order.length; x++) {
    const u = order[x];
    const [a, b] = segs[u.i];
    for (let y = x + 1; y < order.length && order[y].lo <= u.hi; y++) {
      const w = order[y];
      const [ea, eb] = base[u.i];
      const [fa, fb] = base[w.i];
      if (ea === fa || ea === fb || eb === fa || eb === fb) continue;
      const [c, d] = segs[w.i];
      if (Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue;
      const o1 = orient(a, b, c);
      const o2 = orient(a, b, d);
      const o3 = orient(c, d, a);
      const o4 = orient(c, d, b);
      if (!(o1 * o2 < 0 && o3 * o4 < 0)) continue;
      // T-junction already handled when an endpoint is within tol of the other edge.
      if (Math.min(pointSegDist(a, c, d), pointSegDist(b, c, d), pointSegDist(c, a, b), pointSegDist(d, a, b)) <= tol) continue;
      const rx = b[0] - a[0];
      const ry = b[1] - a[1];
      const sx = d[0] - c[0];
      const sy = d[1] - c[1];
      const den = rx * sy - ry * sx;
      const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den;
      const p: Vec2 = [a[0] + t * rx, a[1] + t * ry];
      const v = findOrAdd(p);
      if (v >= vertexCount0 && !crossingPoints.some((q) => q === vertices[v])) crossingPoints.push(vertices[v]);
      crossings++;
      const tOn = (s: [Vec2, Vec2]) => {
        const ddx = s[1][0] - s[0][0];
        const ddy = s[1][1] - s[0][1];
        return ((vertices[v][0] - s[0][0]) * ddx + (vertices[v][1] - s[0][1]) * ddy) / (ddx * ddx + ddy * ddy);
      };
      for (const [i, s] of [
        [u.i, segs[u.i]],
        [w.i, segs[w.i]],
      ] as [number, [Vec2, Vec2]][]) {
        const tt = tOn(s);
        if (v !== base[i][0] && v !== base[i][1] && tt > 0 && tt < 1) splits[i].push({ t: tt, v });
      }
    }
  }

  // ---- noded, deduped edges ----
  const edgeIndex = new Map<string, number>();
  const edges: [number, number][] = [];
  const chains: number[][] = base.map((_, i) => {
    if (!live[i]) return [];
    const [a, b] = base[i];
    const pts = [a, ...splits[i].sort((p, q) => p.t - q.t).map((s) => s.v), b];
    const chain: number[] = [];
    for (let k = 0; k + 1 < pts.length; k++) {
      const u = pts[k];
      const v = pts[k + 1];
      if (u === v) continue;
      const kk = key(u, v);
      let e = edgeIndex.get(kk);
      if (e === undefined) {
        e = edges.length;
        edges.push(u < v ? [u, v] : [v, u]);
        edgeIndex.set(kk, e);
      }
      chain.push(e);
    }
    return chain;
  });

  // ---- half-edges, faces ----
  const H = edges.length * 2;
  const org = (h: number) => (h & 1 ? edges[h >> 1][1] : edges[h >> 1][0]);
  const dst = (h: number) => (h & 1 ? edges[h >> 1][0] : edges[h >> 1][1]);
  const out: number[][] = vertices.map(() => []);
  for (let h = 0; h < H; h++) out[org(h)].push(h);
  const ang = (h: number) => {
    const a = vertices[org(h)];
    const b = vertices[dst(h)];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  };
  const pos = new Int32Array(H);
  for (const list of out) {
    list.sort((p, q) => ang(p) - ang(q));
    list.forEach((h, i) => (pos[h] = i));
  }
  const next = (h: number): number => {
    const list = out[dst(h)];
    const k = pos[h ^ 1];
    return list[(k - 1 + list.length) % list.length];
  };
  const faceOf = new Int32Array(H).fill(-1);
  const faceArea: number[] = [];
  const faceFirst: number[] = [];
  for (let h0 = 0; h0 < H; h0++) {
    if (faceOf[h0] >= 0) continue;
    const f = faceArea.length;
    const o = vertices[org(h0)];
    let area = 0;
    let h = h0;
    for (let steps = 0; steps <= H && faceOf[h] < 0; steps++) {
      faceOf[h] = f;
      const p = vertices[org(h)];
      const q = vertices[dst(h)];
      area += ((p[0] - o[0]) * (q[1] - o[1]) - (q[0] - o[0]) * (p[1] - o[1])) / 2;
      h = next(h);
    }
    faceArea.push(area);
    faceFirst.push(h0);
  }

  // ---- components and their outer faces ----
  const parentUf = vertices.map((_, i) => i);
  const find = (i: number): number => {
    while (parentUf[i] !== i) {
      parentUf[i] = parentUf[parentUf[i]];
      i = parentUf[i];
    }
    return i;
  };
  for (const [u, v] of edges) parentUf[find(u)] = find(v);
  const compOfFace = faceFirst.map((h) => find(org(h)));
  const outerOfComp = new Map<number, number>();
  faceArea.forEach((a, f) => {
    const c = compOfFace[f];
    const cur = outerOfComp.get(c);
    if (cur === undefined || a < faceArea[cur]) outerOfComp.set(c, f);
  });
  const isOuter = (f: number) => outerOfComp.get(compOfFace[f]) === f;
  const leftmost = new Map<number, number>();
  vertices.forEach((p, v) => {
    if (!out[v].length) return;
    const c = find(v);
    const cur = leftmost.get(c);
    if (cur === undefined || p[0] < vertices[cur][0] || (p[0] === vertices[cur][0] && p[1] < vertices[cur][1])) leftmost.set(c, v);
  });

  // Rows of noded edges for the leftward ray.
  let ymin = Infinity;
  let ymax = -Infinity;
  for (const p of vertices) {
    ymin = Math.min(ymin, p[1]);
    ymax = Math.max(ymax, p[1]);
  }
  const nRows = Math.max(1, Math.min(4096, Math.ceil(Math.sqrt(Math.max(1, edges.length)))));
  const rowH = Number.isFinite(ymax - ymin) && ymax > ymin ? (ymax - ymin) / nRows : 1;
  const rowOf = (y: number) => Math.max(0, Math.min(nRows - 1, Math.floor((y - ymin) / rowH)));
  const rows: number[][] = Array.from({ length: nRows }, () => []);
  edges.forEach(([u, v], e) => {
    const a = vertices[u][1];
    const b = vertices[v][1];
    if (a === b) return; // horizontal: never crossed by the half-open rule
    for (let r = rowOf(Math.min(a, b)); r <= rowOf(Math.max(a, b)); r++) rows[r].push(e);
  });

  /** Raw face (not merged) east of the nearest edge a leftward ray from p meets, skipping component `skip`; -1 = none. */
  const rayFace = (p: Vec2, skip: number): number => {
    if (!edges.length || p[1] < ymin || p[1] > ymax) return -1;
    let best = -1;
    let bx = -Infinity;
    let bs = -Infinity;
    for (const e of rows[rowOf(p[1])]) {
      const [u, v] = edges[e];
      if (skip >= 0 && find(u) === skip) continue;
      const a = vertices[u];
      const b = vertices[v];
      if (a[1] > p[1] === b[1] > p[1]) continue;
      const x = a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
      if (!(x < p[0])) continue;
      const slope = (b[0] - a[0]) / (b[1] - a[1]);
      if (x > bx || (x === bx && slope > bs)) {
        bx = x;
        bs = slope;
        best = e;
      }
    }
    if (best < 0) return -1;
    const [u, v] = edges[best];
    // East of an upward u -> v is its right side = the left of v -> u.
    return vertices[v][1] > vertices[u][1] ? faceOf[2 * best + 1] : faceOf[2 * best];
  };

  const compParent = new Map<number, number>(); // component -> merged face (bounded face id or UNBOUNDED)
  const merged = (f: number): number => (f < 0 ? UNBOUNDED : isOuter(f) ? parentOfComp(compOfFace[f]) : f);
  function parentOfComp(c: number): number {
    const have = compParent.get(c);
    if (have !== undefined) return have;
    const v = leftmost.get(c);
    const r = v === undefined ? UNBOUNDED : merged(rayFace(vertices[v], c));
    compParent.set(c, r);
    return r;
  }

  // ---- depth over merged faces ----
  const adj = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    if (a === b) return;
    adj.set(a, [...(adj.get(a) ?? []), b]);
    adj.set(b, [...(adj.get(b) ?? []), a]);
  };
  for (let e = 0; e < edges.length; e++) link(merged(faceOf[2 * e]), merged(faceOf[2 * e + 1]));
  const depth = new Map<number, number>([[UNBOUNDED, 0]]);
  const queue = [UNBOUNDED];
  while (queue.length) {
    const f = queue.shift() as number;
    for (const g of adj.get(f) ?? []) {
      if (depth.has(g)) continue;
      depth.set(g, (depth.get(f) as number) + 1);
      queue.push(g);
    }
  }
  const depthOf = (f: number) => depth.get(f) ?? 0;

  let oddArea = 0;
  let faces = 0;
  let oddFaces = 0;
  faceArea.forEach((a, f) => {
    if (isOuter(f)) return;
    faces++;
    if (depthOf(f) % 2 === 1) {
      oddFaces++;
      oddArea += a;
    }
  });
  for (const [c, f] of outerOfComp) {
    const parent = parentOfComp(c);
    if (parent !== UNBOUNDED && depthOf(parent) % 2 === 1) oddArea -= Math.abs(faceArea[f]);
  }

  return {
    vertices,
    vertexOf,
    edges,
    chains,
    crossings,
    crossingPoints,
    sideDepth: (e) => [depthOf(merged(faceOf[2 * e])), depthOf(merged(faceOf[2 * e + 1]))],
    depthAt: (p) => depthOf(merged(rayFace(p, -1))),
    oddArea,
    faces,
    oddFaces,
  };
};
