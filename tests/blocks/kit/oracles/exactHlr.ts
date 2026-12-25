/**
 * `custom:exact-hlr@1` (design section 5.5): a three-free f64 hidden-line
 * oracle for plan projection (view along -Z onto XY), and the same code as a
 * lab candidate (role challenger for tiers xs/s, `exactHlrAdapter`).
 *
 * 1. Feature edges, on vertices welded by exact float32 position: boundary
 *    edges, creases (dihedral above creaseAngleDeg), silhouettes (the two
 *    faces' normals point to opposite sides of the view), non-manifold edges,
 *    and triangle-triangle intersection segments when asked.
 * 2. For each feature edge, every triangle that does not own it and whose 2D
 *    box overlaps it (a uniform grid) clips the projected edge with its three
 *    half-planes; on that interval both depths are linear, so the occluded
 *    sub-interval solves zTri(s) > zEdge(s) + tolOcc exactly.
 * 3. The hidden intervals are united; the visible set is the complement.
 *
 * Every measure is taken in a local frame (origin = the input's float32 box
 * minimum; the f64 subtraction of float32 values is exact or ulp-close).
 *
 * Three readings of the same geometry make the invariants tolerance-safe
 * (invariants/hlr.ts):
 * - `exact`: the oracle's answer (the adapter output above);
 * - `sure`: hidden even when every triangle shrinks by tol in plan and must be
 *   2 tol above (soundness: no output sample may be surely hidden);
 * - `maybe`: hidden when a triangle grown by tol in plan could be 0.5 tol above
 *   (completeness counts only what is visible under this reading).
 * Feature classes carry the same margins: `sure` (completeness) and
 * `possible` (soundness) differ by 1 degree of crease angle, by 1e-3 of the
 * normal's z for silhouettes, and by near-coincident vertices for boundaries.
 */
import { fail, factoryOf, ok, type CommonReason, type Result } from '@core/blocks/port';
import { PORT, type HiddenLineProjection, type HlrOutput } from '@core/blocks/hidden-line-projection/port';
import type { MeshData } from '@core/mesh/extrude';

export interface ExactHlrOptions {
  creaseAngleDeg: number;
  intersectionEdges: boolean;
  /** Length tolerance (plan distance and depth), mm. */
  tol: number;
  /** Crease classification margin for the sure / possible classes, degrees (default 1). */
  angleMarginDeg?: number;
}

export type EdgeKind = 'boundary' | 'crease' | 'silhouette' | 'nonmanifold' | 'degenerate' | 'intersection' | 'interior';
export type Variant = 'exact' | 'sure' | 'maybe';

export interface SceneEdge {
  /** Local-frame endpoints (f64). */
  A: [number, number, number];
  B: [number, number, number];
  kind: EdgeKind;
  /** In the oracle's own output (the adapter's feature set). */
  nominal: boolean;
  /** Counts for completeness. */
  sure: boolean;
  /** Explains an output sample for soundness. */
  possible: boolean;
  /** Triangles that own the edge (never occlude it). */
  own: number[];
}

export interface HlrScene {
  origin: [number, number, number];
  /** Welded vertex positions, local frame, xyz. */
  P: Float64Array;
  /** Triangles (welded vertex ids), only those with three distinct ids. */
  tri: Uint32Array;
  /** Unit normal per triangle (0,0,0 for a numerically degenerate one). */
  normal: Float64Array;
  degenerate: Uint8Array;
  /** Per triangle edge (3 t + k; k = 0: v0-v1, 1: v1-v2, 2: v2-v0): a co-facing neighbour continues the surface across it. */
  continued: Uint8Array;
  /** Vertex -> position id across meshes (exact float32 position). */
  posOf: Uint32Array;
  /** Every welded mesh edge (for provenance), and the classified edges incl. intersections. */
  meshEdges: [number, number][];
  edges: SceneEdge[];
  tol: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  grid: TriGrid;
  stats: { triangles: number; degenerate: number; vertices: number; features: number; intersections: number };
}

// ---------- weld and topology ----------

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bitsOf = (x: number): number => {
  f32[0] = x;
  return u32[0];
};

const sub = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): [number, number, number] => [a[i] - b[j], a[i + 1] - b[j + 1], a[i + 2] - b[j + 2]];
const cross = (u: readonly number[], v: readonly number[]): [number, number, number] => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
const dot3 = (u: readonly number[], v: readonly number[]): number => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
const len3 = (u: readonly number[]): number => Math.hypot(u[0], u[1], u[2]);

/** Uniform 2D grid over triangle boxes (plan), for occluder and pair queries. */
export class TriGrid {
  readonly nx: number;
  readonly ny: number;
  readonly cell: number;
  readonly cells: number[][];
  constructor(
    readonly minX: number,
    readonly minY: number,
    maxX: number,
    maxY: number,
    count: number,
  ) {
    const w = Math.max(maxX - minX, 1e-9);
    const h = Math.max(maxY - minY, 1e-9);
    const target = Math.max(1, Math.min(count, 1 << 20));
    let cell = Math.sqrt((w * h) / target) * 1.5;
    if (!(cell > 0)) cell = Math.max(w, h);
    cell = Math.max(cell, w / 2048, h / 2048);
    this.cell = cell;
    this.nx = Math.max(1, Math.ceil(w / cell));
    this.ny = Math.max(1, Math.ceil(h / cell));
    this.cells = Array.from({ length: this.nx * this.ny }, () => []);
  }
  private cx(x: number): number {
    return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.minX) / this.cell)));
  }
  private cy(y: number): number {
    return Math.min(this.ny - 1, Math.max(0, Math.floor((y - this.minY) / this.cell)));
  }
  insert(id: number, x0: number, y0: number, x1: number, y1: number): void {
    for (let j = this.cy(y0); j <= this.cy(y1); j++) for (let i = this.cx(x0); i <= this.cx(x1); i++) this.cells[j * this.nx + i].push(id);
  }
  /** Ids in the cells a box overlaps (with repeats; callers stamp). */
  query(x0: number, y0: number, x1: number, y1: number, cb: (id: number) => void): void {
    for (let j = this.cy(y0); j <= this.cy(y1); j++) for (let i = this.cx(x0); i <= this.cx(x1); i++) for (const id of this.cells[j * this.nx + i]) cb(id);
  }
}

/** Welded scene in the local frame, with classified feature edges (plus intersection segments when asked). */
export const buildScene = (meshes: readonly MeshData[], opts: ExactHlrOptions): HlrScene => {
  const tol = opts.tol;
  // Local frame: per-axis float32 minimum.
  const origin: [number, number, number] = [Infinity, Infinity, Infinity];
  for (const m of meshes) for (let i = 0; i < m.positions.length; i += 3) for (let k = 0; k < 3; k++) if (m.positions[i + k] < origin[k]) origin[k] = m.positions[i + k];
  for (let k = 0; k < 3; k++) if (!Number.isFinite(origin[k])) origin[k] = 0;

  // Exact weld by float32 bits, within each mesh: a mesh is one body, and feature edges are a body's own
  // topology (two abutting bodies keep their seam, as the vendored generator does). posOf maps a vertex to its
  // position across meshes (coincident triangles of two bodies, for the intersection pass).
  const ids = new Map<string, number>();
  const posIds = new Map<string, number>();
  const posOf: number[] = [];
  const meshOf: number[] = [];
  const pts: number[] = [];
  const triList: number[] = [];
  for (let mi = 0; mi < meshes.length; mi++) {
    const m = meshes[mi];
    const map = new Int32Array(m.positions.length / 3);
    for (let v = 0; v < map.length; v++) {
      const x = m.positions[3 * v];
      const y = m.positions[3 * v + 1];
      const z = m.positions[3 * v + 2];
      const pkey = `${bitsOf(x)},${bitsOf(y)},${bitsOf(z)}`;
      const key = `${mi}|${pkey}`;
      let id = ids.get(key);
      if (id === undefined) {
        id = pts.length / 3;
        ids.set(key, id);
        pts.push(x - origin[0], y - origin[1], z - origin[2]);
        let p = posIds.get(pkey);
        if (p === undefined) posIds.set(pkey, (p = posIds.size));
        posOf.push(p);
        meshOf.push(mi);
      }
      map[v] = id;
    }
    for (let t = 0; t + 2 < m.indices.length; t += 3) {
      const a = map[m.indices[t]];
      const b = map[m.indices[t + 1]];
      const c = map[m.indices[t + 2]];
      if (a === undefined || b === undefined || c === undefined || a === b || b === c || a === c) continue;
      triList.push(a, b, c);
    }
  }
  const P = new Float64Array(pts);
  const tri = new Uint32Array(triList);
  const T = tri.length / 3;
  const normal = new Float64Array(3 * T);
  const degenerate = new Uint8Array(T);
  let degCount = 0;
  for (let t = 0; t < T; t++) {
    const a = 3 * tri[3 * t];
    const b = 3 * tri[3 * t + 1];
    const c = 3 * tri[3 * t + 2];
    const u = sub(P, b, P, a);
    const v = sub(P, c, P, a);
    const n = cross(u, v);
    const ln = len3(n);
    const longest = Math.max(len3(u), len3(v), len3(sub(P, c, P, b)));
    // Height below tol: the normal is noise (and the triangle cannot occlude).
    if (!(ln > 0) || ln / Math.max(longest, 1e-300) < tol) {
      degenerate[t] = 1;
      degCount++;
      continue;
    }
    normal[3 * t] = n[0] / ln;
    normal[3 * t + 1] = n[1] / ln;
    normal[3 * t + 2] = n[2] / ln;
  }

  // Edges.
  interface Adj { a: number; b: number; faces: number[]; degen: number }
  const adj = new Map<string, Adj>();
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) {
      const p = tri[3 * t + k];
      const q = tri[3 * t + ((k + 1) % 3)];
      const a = Math.min(p, q);
      const b = Math.max(p, q);
      const key = `${a}_${b}`;
      let e = adj.get(key);
      if (!e) adj.set(key, (e = { a, b, faces: [], degen: 0 }));
      if (degenerate[t]) e.degen++;
      else e.faces.push(t);
    }
  }

  // Surface continuity across each triangle edge (used by the sure reading's shrink).
  const continued = new Uint8Array(3 * T);
  for (const e of adj.values()) {
    if (e.faces.length < 2) continue;
    for (const f of e.faces) {
      const zf = normal[3 * f + 2];
      if (Math.abs(zf) <= 1e-6) continue;
      if (!e.faces.some((g) => g !== f && Math.abs(normal[3 * g + 2]) > 1e-6 && Math.sign(normal[3 * g + 2]) === Math.sign(zf))) continue;
      for (let k = 0; k < 3; k++) {
        const p = tri[3 * f + k];
        const q = tri[3 * f + ((k + 1) % 3)];
        if ((p === e.a && q === e.b) || (p === e.b && q === e.a)) continued[3 * f + k] = 1;
      }
    }
  }

  // Near-coincident vertices (a coarser weld, like the vendored 1e-4 rounding, would join them), and their
  // clusters (union-find, within one mesh): the fuzzy weld the sure classification also consults.
  const weldTol = Math.max(tol, 2e-4);
  const fuzzy = new Uint8Array(P.length / 3);
  const root = Int32Array.from({ length: P.length / 3 }, (_, i) => i);
  const find = (v: number): number => {
    while (root[v] !== v) v = root[v] = root[root[v]];
    return v;
  };
  {
    const cellOf = (v: number) => [Math.floor(P[3 * v] / weldTol), Math.floor(P[3 * v + 1] / weldTol), Math.floor(P[3 * v + 2] / weldTol)];
    const buckets = new Map<string, number[]>();
    for (let v = 0; v < fuzzy.length; v++) {
      const c = cellOf(v);
      const k = `${c[0]},${c[1]},${c[2]}`;
      const b = buckets.get(k);
      if (b) b.push(v);
      else buckets.set(k, [v]);
    }
    for (let v = 0; v < fuzzy.length; v++) {
      const c = cellOf(v);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++) {
            for (const w of buckets.get(`${c[0] + dx},${c[1] + dy},${c[2] + dz}`) ?? []) {
              if (w === v || meshOf[w] !== meshOf[v]) continue;
              if (Math.hypot(P[3 * v] - P[3 * w], P[3 * v + 1] - P[3 * w + 1], P[3 * v + 2] - P[3 * w + 2]) <= weldTol) {
                fuzzy[v] = 1;
                const a = find(v), b = find(w);
                if (a !== b) root[Math.max(a, b)] = Math.min(a, b);
              }
            }
          }
    }
  }
  // Faces per edge of the fuzzy weld (only edges with a fuzzy endpoint matter): an exact boundary there (a revolve
  // or torus seam three's generators leave open by ~1e-13 mm) is surely a feature only when it is one under the
  // fuzzy weld too: a crease or silhouette between the faces from both sides, or still a boundary.
  const fuzzyFaces = new Map<string, number[]>();
  for (let t = 0; t < T; t++) {
    if (degenerate[t]) continue;
    const r = [find(tri[3 * t]), find(tri[3 * t + 1]), find(tri[3 * t + 2])];
    if (r[0] === r[1] || r[1] === r[2] || r[0] === r[2]) continue; // collapses under the fuzzy weld
    for (let k = 0; k < 3; k++) {
      const p = tri[3 * t + k];
      const q = tri[3 * t + ((k + 1) % 3)];
      if (!fuzzy[p] && !fuzzy[q]) continue;
      const key = `${Math.min(r[k], r[(k + 1) % 3])}_${Math.max(r[k], r[(k + 1) % 3])}`;
      const f = fuzzyFaces.get(key);
      if (f) f.push(t);
      else fuzzyFaces.set(key, [t]);
    }
  }

  const margin = ((opts.angleMarginDeg ?? 1) * Math.PI) / 180;
  const crease = (opts.creaseAngleDeg * Math.PI) / 180;
  const cosNom = Math.cos(crease);
  const cosSure = Math.cos(Math.min(Math.PI, crease + margin));
  const cosPoss = Math.cos(Math.max(0, crease - margin));
  const S = 1e-3;
  const sgn = (z: number) => (Math.abs(z) < 1e-10 ? 0 : Math.sign(z));

  const meshEdges: [number, number][] = [];
  const edges: SceneEdge[] = [];
  const pt = (v: number): [number, number, number] => [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
  const vertical = (z: number) => Math.abs(z) <= 1e-6;
  /** Two faces' fold: surely a feature (crease beyond the margin, or a silhouette, incl. a vertical next to a tilted face). */
  const sureFold = (f: number, g: number): boolean => {
    const d = normal[3 * f] * normal[3 * g] + normal[3 * f + 1] * normal[3 * g + 1] + normal[3 * f + 2] * normal[3 * g + 2];
    const z1 = normal[3 * f + 2];
    const z2 = normal[3 * g + 2];
    return d < cosSure || (z1 > S && z2 < -S) || (z1 < -S && z2 > S) || (vertical(z1) && Math.abs(z2) > S) || (vertical(z2) && Math.abs(z1) > S);
  };
  for (const e of adj.values()) {
    meshEdges.push([e.a, e.b]);
    const F = e.faces;
    let kind: EdgeKind = 'interior';
    let nominal = false;
    let sure = false;
    let possible = false;
    if (F.length === 0) {
      kind = 'degenerate';
      possible = true;
    } else if (F.length === 1) {
      kind = 'boundary';
      nominal = possible = true;
      if (!fuzzy[e.a] && !fuzzy[e.b]) sure = e.degen === 0;
      else {
        // A boundary only of the exact weld (an open seam): surely a feature when it is one of the fuzzy weld too.
        const ra = find(e.a), rb = find(e.b);
        const ff = ra === rb ? [] : (fuzzyFaces.get(`${Math.min(ra, rb)}_${Math.max(ra, rb)}`) ?? []);
        sure = e.degen === 0 && (ff.length === 1 || (ff.length === 2 && sureFold(ff[0], ff[1])));
      }
    } else if (F.length === 2) {
      const n1 = [normal[3 * F[0]], normal[3 * F[0] + 1], normal[3 * F[0] + 2]];
      const n2 = [normal[3 * F[1]], normal[3 * F[1] + 1], normal[3 * F[1] + 2]];
      const d = dot3(n1, n2);
      const z1 = n1[2];
      const z2 = n2[2];
      const cN = d <= cosNom;
      const cP = d <= cosPoss;
      const sN = sgn(z1) !== sgn(z2);
      // A vertical face adds no plan area, so where it meets a tilted face the tilted face's plan ends: an
      // outline (the rim band of a revolve, a riser between slopes), whatever the noise in the vertical's z.
      const sP = !((z1 > S && z2 > S) || (z1 < -S && z2 < -S));
      nominal = cN || sN;
      // Zero-area triangles on the edge (height below tol) do not change the fold of its two real faces: any engine
      // that keeps them pairs one with a real face (no normal, so a feature) and still draws the edge.
      sure = sureFold(F[0], F[1]);
      possible = cP || sP || e.degen > 0;
      kind = cN ? 'crease' : sN ? 'silhouette' : e.degen > 0 ? 'degenerate' : 'interior';
    } else {
      kind = 'nonmanifold';
      nominal = possible = true;
    }
    if (possible) edges.push({ A: pt(e.a), B: pt(e.b), kind, nominal, sure, possible, own: F });
  }

  // Plan box and occluder grid.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < P.length; i += 3) {
    if (P[i] < minX) minX = P[i];
    if (P[i] > maxX) maxX = P[i];
    if (P[i + 1] < minY) minY = P[i + 1];
    if (P[i + 1] > maxY) maxY = P[i + 1];
  }
  if (!Number.isFinite(minX)) minX = minY = maxX = maxY = 0;
  const grid = new TriGrid(minX - tol, minY - tol, maxX + tol, maxY + tol, T);
  for (let t = 0; t < T; t++) {
    if (degenerate[t]) continue;
    const a = 3 * tri[3 * t];
    const b = 3 * tri[3 * t + 1];
    const c = 3 * tri[3 * t + 2];
    grid.insert(t, Math.min(P[a], P[b], P[c]) - tol, Math.min(P[a + 1], P[b + 1], P[c + 1]) - tol, Math.max(P[a], P[b], P[c]) + tol, Math.max(P[a + 1], P[b + 1], P[c + 1]) + tol);
  }

  const scene: HlrScene = {
    origin,
    P,
    tri,
    normal,
    degenerate,
    continued,
    posOf: Uint32Array.from(posOf),
    meshEdges,
    edges,
    tol,
    bbox: { minX, minY, maxX, maxY },
    grid,
    stats: { triangles: T, degenerate: degCount, vertices: P.length / 3, features: edges.length, intersections: 0 },
  };
  if (opts.intersectionEdges) scene.stats.intersections = addIntersections(scene);
  return scene;
};

// ---------- triangle-triangle intersection segments ----------

const triPts = (s: HlrScene, t: number): [number, number, number][] => [0, 1, 2].map((k) => {
  const v = 3 * s.tri[3 * t + k];
  return [s.P[v], s.P[v + 1], s.P[v + 2]] as [number, number, number];
});

/** Points where triangle `pts` meets the plane (n, q); up to two, deduped. */
const planeCut = (pts: [number, number, number][], d: number[], eps: number): [number, number, number][] => {
  const out: [number, number, number][] = [];
  const push = (p: [number, number, number]) => {
    if (!out.some((o) => Math.hypot(o[0] - p[0], o[1] - p[1], o[2] - p[2]) <= eps)) out.push(p);
  };
  for (let k = 0; k < 3; k++) if (Math.abs(d[k]) <= eps) push(pts[k]);
  for (let k = 0; k < 3; k++) {
    const j = (k + 1) % 3;
    if ((d[k] > eps && d[j] < -eps) || (d[k] < -eps && d[j] > eps)) {
      const s = d[k] / (d[k] - d[j]);
      push([pts[k][0] + s * (pts[j][0] - pts[k][0]), pts[k][1] + s * (pts[j][1] - pts[k][1]), pts[k][2] + s * (pts[j][2] - pts[k][2])]);
    }
  }
  return out;
};

/** The intersection segment of two non-parallel triangles, or null. Exported for kit self-tests. */
export const triTriSegment = (
  A: [number, number, number][],
  nA: readonly number[],
  B: [number, number, number][],
  nB: readonly number[],
  eps: number,
): { X: [number, number, number]; Y: [number, number, number]; proper: boolean; spanA: number; spanB: number } | null => {
  const dA = A.map((p) => dot3(nB, [p[0] - B[0][0], p[1] - B[0][1], p[2] - B[0][2]]));
  if ((dA[0] > eps && dA[1] > eps && dA[2] > eps) || (dA[0] < -eps && dA[1] < -eps && dA[2] < -eps)) return null;
  const dB = B.map((p) => dot3(nA, [p[0] - A[0][0], p[1] - A[0][1], p[2] - A[0][2]]));
  if ((dB[0] > eps && dB[1] > eps && dB[2] > eps) || (dB[0] < -eps && dB[1] < -eps && dB[2] < -eps)) return null;
  const sa = planeCut(A, dA, eps);
  const sb = planeCut(B, dB, eps);
  if (sa.length < 2 || sb.length < 2) return null;
  const L = cross(nA, nB);
  const ta = sa.map((p) => dot3(L, p));
  const tb = sb.map((p) => dot3(L, p));
  const lo = Math.max(Math.min(ta[0], ta[1]), Math.min(tb[0], tb[1]));
  const hi = Math.min(Math.max(ta[0], ta[1]), Math.max(tb[0], tb[1]));
  if (!(hi > lo)) return null;
  const at = (t: number): [number, number, number] => {
    const s = (t - ta[0]) / (ta[1] - ta[0]);
    return [sa[0][0] + s * (sa[1][0] - sa[0][0]), sa[0][1] + s * (sa[1][1] - sa[0][1]), sa[0][2] + s * (sa[1][2] - sa[0][2])];
  };
  const spanA = Math.min(Math.max(...dA), -Math.min(...dA));
  const spanB = Math.min(Math.max(...dB), -Math.min(...dB));
  return { X: at(lo), Y: at(hi), proper: spanA > 0 && spanB > 0, spanA, spanB };
};

const addIntersections = (s: HlrScene): number => {
  const T = s.tri.length / 3;
  const tol = s.tol;
  const eps = 1e-9 * Math.max(1, s.bbox.maxX - s.bbox.minX, s.bbox.maxY - s.bbox.minY);
  const stamp = new Int32Array(T).fill(-1);
  const zr = new Float64Array(2 * T);
  for (let t = 0; t < T; t++) {
    const p = triPts(s, t);
    zr[2 * t] = Math.min(p[0][2], p[1][2], p[2][2]);
    zr[2 * t + 1] = Math.max(p[0][2], p[1][2], p[2][2]);
  }
  let added = 0;
  for (let i = 0; i < T; i++) {
    if (s.degenerate[i]) continue;
    const A = triPts(s, i);
    const nA = [s.normal[3 * i], s.normal[3 * i + 1], s.normal[3 * i + 2]];
    const ia = [s.tri[3 * i], s.tri[3 * i + 1], s.tri[3 * i + 2]];
    const x0 = Math.min(A[0][0], A[1][0], A[2][0]);
    const x1 = Math.max(A[0][0], A[1][0], A[2][0]);
    const y0 = Math.min(A[0][1], A[1][1], A[2][1]);
    const y1 = Math.max(A[0][1], A[1][1], A[2][1]);
    s.grid.query(x0 - tol, y0 - tol, x1 + tol, y1 + tol, (j) => {
      if (j <= i || stamp[j] === i || s.degenerate[j]) return;
      stamp[j] = i;
      if (zr[2 * j] > zr[2 * i + 1] + tol || zr[2 * j + 1] < zr[2 * i] - tol) return;
      const jb = [s.tri[3 * j], s.tri[3 * j + 1], s.tri[3 * j + 2]];
      let shared = 0;
      for (const v of ia) if (jb.some((w) => s.posOf[w] === s.posOf[v])) shared++;
      if (shared >= 2) return; // triangles on one edge (the vendored areTrianglesOnEdge)
      const nB = [s.normal[3 * j], s.normal[3 * j + 1], s.normal[3 * j + 2]];
      const c = Math.abs(dot3(nA, nB));
      if (c > 1 - 1e-6) return; // near-parallel (the vendored skips these too)
      const B = triPts(s, j);
      const seg = triTriSegment(A, nA, B, nB, eps);
      if (!seg) return;
      const L = Math.hypot(seg.Y[0] - seg.X[0], seg.Y[1] - seg.X[1], seg.Y[2] - seg.X[2]);
      if (L <= tol) return;
      const isEdgeOf = (pts: [number, number, number][]) =>
        [0, 1, 2].some((k) => {
          const p = pts[k];
          const q = pts[(k + 1) % 3];
          const d1 = Math.hypot(p[0] - seg.X[0], p[1] - seg.X[1], p[2] - seg.X[2]) + Math.hypot(q[0] - seg.Y[0], q[1] - seg.Y[1], q[2] - seg.Y[2]);
          const d2 = Math.hypot(p[0] - seg.Y[0], p[1] - seg.Y[1], p[2] - seg.Y[2]) + Math.hypot(q[0] - seg.X[0], q[1] - seg.X[1], q[2] - seg.X[2]);
          return Math.min(d1, d2) <= eps;
        });
      if (isEdgeOf(A) || isEdgeOf(B)) return;
      const sure = c < 1 - 1e-3 && seg.spanA > 10 * tol && seg.spanB > 10 * tol;
      s.edges.push({ A: seg.X, B: seg.Y, kind: 'intersection', nominal: true, sure, possible: true, own: [i, j] });
      added++;
    });
  }
  return added;
};

// ---------- occlusion of one edge ----------

export type Interval = [number, number];

/** Sorted, merged union of intervals within [0, 1]. */
export const unite = (xs: Interval[]): Interval[] => {
  const s = xs.filter((x) => x[1] > x[0]).sort((a, b) => a[0] - b[0]);
  const out: Interval[] = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
    else out.push([x[0], x[1]]);
  }
  return out;
};
export const complement = (xs: Interval[]): Interval[] => {
  const out: Interval[] = [];
  let at = 0;
  for (const [a, b] of xs) {
    if (a > at) out.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < 1) out.push([at, 1]);
  return out;
};
export const inIntervals = (xs: readonly Interval[], s: number): boolean => xs.some(([a, b]) => s >= a && s <= b);

/** Clip s in [lo, hi] to f(s) = f0 + s * df >= 0. */
const clipLinear = (lo: number, hi: number, f0: number, df: number): Interval | null => {
  if (df === 0) return f0 >= 0 ? [lo, hi] : null;
  const r = -f0 / df;
  if (df > 0) lo = Math.max(lo, r);
  else hi = Math.min(hi, r);
  return hi > lo ? [lo, hi] : null;
};

/**
 * Parameter intervals of edge e hidden by any non-owning triangle, under one reading (see the file header).
 * The edge runs A (s = 0) to B (s = 1); intervals are in s.
 */
export const hiddenIntervals = (s: HlrScene, e: SceneEdge, variant: Variant, stamp?: Int32Array, mark = 0): Interval[] => {
  const tol = s.tol;
  const ax = e.A[0];
  const ay = e.A[1];
  const az = e.A[2];
  const dx = e.B[0] - ax;
  const dy = e.B[1] - ay;
  const dz = e.B[2] - az;
  const own = new Set(e.own);
  const hidden: Interval[] = [];
  const seen = stamp ?? new Int32Array(s.tri.length / 3).fill(-1);
  const P = s.P;
  const thr = variant === 'exact' ? tol : variant === 'sure' ? 2 * tol : 0.5 * tol;
  const m = variant === 'exact' ? 0 : variant === 'sure' ? tol : -tol;
  const pad = variant === 'maybe' ? tol : 0;
  s.grid.query(Math.min(ax, ax + dx) - tol, Math.min(ay, ay + dy) - tol, Math.max(ax, ax + dx) + tol, Math.max(ay, ay + dy) + tol, (t) => {
    if (seen[t] === mark) return;
    seen[t] = mark;
    if (own.has(t)) return;
    const i0 = 3 * s.tri[3 * t];
    const i1 = 3 * s.tri[3 * t + 1];
    const i2 = 3 * s.tri[3 * t + 2];
    let p0x = P[i0], p0y = P[i0 + 1];
    let p1x = P[i1], p1y = P[i1 + 1];
    let p2x = P[i2], p2y = P[i2 + 1];
    const zmax = Math.max(P[i0 + 2], P[i1 + 2], P[i2 + 2]);
    // Quick reject: the whole triangle is not above the edge's lowest point by the threshold.
    if (zmax <= Math.min(az, az + dz) + thr) return;
    const bx0 = Math.min(p0x, p1x, p2x) - pad, bx1 = Math.max(p0x, p1x, p2x) + pad;
    const by0 = Math.min(p0y, p1y, p2y) - pad, by1 = Math.max(p0y, p1y, p2y) + pad;
    if (Math.max(ax, ax + dx) < bx0 || Math.min(ax, ax + dx) > bx1 || Math.max(ay, ay + dy) < by0 || Math.min(ay, ay + dy) > by1) return;
    const nx = s.normal[3 * t];
    const ny = s.normal[3 * t + 1];
    const nz = s.normal[3 * t + 2];
    let area2 = (p1x - p0x) * (p2y - p0y) - (p2x - p0x) * (p1y - p0y);
    let iv: Interval | null = [0, 1];
    let zAt0: number;
    let dzAt: number;
    const steep = Math.abs(area2) <= 1e-12 * Math.max(1e-300, (bx1 - bx0) ** 2 + (by1 - by0) ** 2) || nz === 0;
    if (steep) {
      if (variant !== 'maybe') return; // a vertical face covers no plan area
      // Maybe: within tol of the face's longest plan edge, below its top.
      const cand: [number, number, number, number][] = [
        [p0x, p0y, p1x, p1y],
        [p1x, p1y, p2x, p2y],
        [p2x, p2y, p0x, p0y],
      ];
      cand.sort((a, b) => Math.hypot(b[2] - b[0], b[3] - b[1]) - Math.hypot(a[2] - a[0], a[3] - a[1]));
      const [qx, qy, rx, ry] = cand[0];
      const L = Math.hypot(rx - qx, ry - qy);
      if (!(L > 0)) {
        // A point in plan: a disc of radius tol, as its box.
        for (const [f0, df] of [
          [ax - (qx - tol), dx],
          [qx + tol - ax, -dx],
          [ay - (qy - tol), dy],
          [qy + tol - ay, -dy],
        ]) if (iv) iv = clipLinear(iv[0], iv[1], f0, df);
      } else {
        const ux = (rx - qx) / L;
        const uy = (ry - qy) / L;
        for (const [f0, df] of [
          [tol - (-(ax - qx) * uy + (ay - qy) * ux), -(-dx * uy + dy * ux)],
          [tol + (-(ax - qx) * uy + (ay - qy) * ux), -dx * uy + dy * ux],
          [(ax - qx) * ux + (ay - qy) * uy + tol, dx * ux + dy * uy],
          [L + tol - ((ax - qx) * ux + (ay - qy) * uy), -(dx * ux + dy * uy)],
        ]) if (iv) iv = clipLinear(iv[0], iv[1], f0, df);
      }
      if (!iv) return;
      // zUpper = zmax, constant: zmax > az + s dz + thr.
      iv = clipLinear(iv[0], iv[1], zmax - az - thr, -dz);
      if (iv) hidden.push(iv);
      return;
    }
    // Edge k of the triangle: 0 = v0-v1, 1 = v1-v2, 2 = v2-v0; after a CCW swap the order is 2, 1, 0.
    let order = [0, 1, 2];
    if (area2 < 0) {
      [p1x, p2x] = [p2x, p1x];
      [p1y, p2y] = [p2y, p1y];
      area2 = -area2;
      order = [2, 1, 0];
    }
    // Half-planes n . (x - p) >= m with n the inward (left) unit normal of each CCW edge. A shrink (sure) skips
    // an edge the occluding surface continues across (a co-facing neighbour), so a face's triangulation leaves
    // no uncovered band along its diagonals.
    const hp = (qx: number, qy: number, rx: number, ry: number, k: number) => {
      const L = Math.hypot(rx - qx, ry - qy);
      const inx = -(ry - qy) / L;
      const iny = (rx - qx) / L;
      const mm = m > 0 && s.continued[3 * t + k] ? 0 : m;
      return [inx * (ax - qx) + iny * (ay - qy) - mm, inx * dx + iny * dy] as const;
    };
    for (const [f0, df] of [hp(p0x, p0y, p1x, p1y, order[0]), hp(p1x, p1y, p2x, p2y, order[1]), hp(p2x, p2y, p0x, p0y, order[2])]) {
      if (!iv) break;
      iv = clipLinear(iv[0], iv[1], f0, df);
    }
    if (iv && pad) {
      for (const [f0, df] of [
        [ax - bx0, dx],
        [bx1 - ax, -dx],
        [ay - by0, dy],
        [by1 - ay, -dy],
      ]) if (iv) iv = clipLinear(iv[0], iv[1], f0, df);
    }
    if (!iv) return;
    // Plane depth at the edge's plan point x(s): z = P0z - (nx (x - P0x) + ny (y - P0y)) / nz.
    const z0 = P[i0 + 2] - (nx * (ax - P[i0]) + ny * (ay - P[i0 + 1])) / nz;
    const dzs = -(nx * dx + ny * dy) / nz;
    zAt0 = z0;
    dzAt = dzs;
    if (variant !== 'maybe') {
      // Depth difference d(s) = zTri(s) - zEdge(s) - thr > 0.
      iv = clipLinear(iv[0], iv[1], zAt0 - az - thr, dzAt - dz);
    } else {
      // Upper bound of the face's depth over the tol-neighbourhood: min(zmax, plane + slope * tol).
      const slope = Math.hypot(nx, ny) / Math.abs(nz);
      iv = clipLinear(iv[0], iv[1], zAt0 + slope * tol - az - thr, dzAt - dz);
      if (iv) iv = clipLinear(iv[0], iv[1], zmax - az - thr, -dz);
    }
    if (iv) hidden.push(iv);
  });
  return unite(hidden);
};

// ---------- the oracle as an HLR engine ----------

export interface ExactHlrResult {
  scene: HlrScene;
  /** Visible plan segments of the nominal feature edges, world frame, float32 [x0, y0, x1, y1, ...] (stride 6 with heights). */
  visible: Float32Array;
  /** The hidden parts of the same edges, when asked (`hidden`). */
  hidden?: Float32Array;
  ms: number;
}

/** What else to return: heights per endpoint (stride 6, the plan3d form), the hidden parts. Kit self-tests use both. */
export interface ExactHlrOutputs {
  heights?: boolean;
  hidden?: boolean;
}

/** Plan HLR by the exact method (step 2 and 3 of the header) over the nominal feature edges. */
export const exactHlr = (meshes: readonly MeshData[], opts: ExactHlrOptions, outputs: ExactHlrOutputs = {}): ExactHlrResult => {
  const t0 = performance.now();
  const scene = buildScene(meshes, opts);
  const out: number[] = [];
  const hid: number[] = [];
  const stamp = new Int32Array(scene.tri.length / 3).fill(-1);
  const [ox, oy, oz] = scene.origin;
  const emit = (to: number[], e: SceneEdge, a: number, b: number) => {
    const dx = e.B[0] - e.A[0];
    const dy = e.B[1] - e.A[1];
    const x0 = Math.fround(ox + e.A[0] + a * dx);
    const y0 = Math.fround(oy + e.A[1] + a * dy);
    const x1 = Math.fround(ox + e.A[0] + b * dx);
    const y1 = Math.fround(oy + e.A[1] + b * dy);
    if (Math.hypot(x1 - x0, y1 - y0) < 1e-6) return; // the port drops zero-length segments
    if (!outputs.heights) to.push(x0, y0, x1, y1);
    else {
      const dz = e.B[2] - e.A[2];
      to.push(x0, y0, Math.fround(oz + e.A[2] + a * dz), x1, y1, Math.fround(oz + e.A[2] + b * dz));
    }
  };
  scene.edges.forEach((e, k) => {
    if (!e.nominal) return;
    if (Math.hypot(e.B[0] - e.A[0], e.B[1] - e.A[1]) < 1e-6) return; // a vertical edge projects to a point
    const hiddenIv = hiddenIntervals(scene, e, 'exact', stamp, k);
    for (const [a, b] of complement(hiddenIv)) emit(out, e, a, b);
    if (outputs.hidden) for (const [a, b] of hiddenIv) emit(hid, e, a, b);
  });
  return { scene, visible: new Float32Array(out), ...(outputs.hidden ? { hidden: new Float32Array(hid) } : {}), ms: performance.now() - t0 };
};

/** ulp-based length tolerance of float32 meshes (design 5.6: 16 ulp at the largest coordinate), floor 1e-6 mm. */
export const meshTolerance = (meshes: readonly MeshData[]): number => {
  let m = 0;
  for (const mesh of meshes) for (let i = 0; i < mesh.positions.length; i++) m = Math.max(m, Math.abs(mesh.positions[i]));
  return Math.max(1e-6, 16 * 2 ** (Math.floor(Math.log2(Math.max(m, 2 ** -60))) - 23));
};

/** The oracle as a candidate engine (lab: custom:exact-hlr@1; slow is fine). */
export const exactHlrAdapter: HiddenLineProjection = {
  port: PORT,
  id: 'custom:exact-hlr@1',
  licence: 'LicenseRef-ownplan-authored',
  loading: 'bundled',
  layer: 'core',
  caps: { modes: ['plan'], hiddenEdges: false, intersectionEdges: true, creaseAngleDeg: 50, cooperative: false, domFree: true, deterministic: true },
  // eslint-disable-next-line require-yield
  *task(req): Generator<void, Result<HlrOutput, CommonReason>> {
    if (req.mode !== 'plan') return fail('unsupported', `mode ${req.mode}`);
    try {
      const r = exactHlr(req.meshes, { creaseAngleDeg: 50, intersectionEdges: true, tol: meshTolerance(req.meshes) });
      return ok({ stride: 4, visible: r.visible });
    } catch (err) {
      return fail('engine-error', err);
    }
  },
};
export const exactHlrFactory = factoryOf(exactHlrAdapter);
