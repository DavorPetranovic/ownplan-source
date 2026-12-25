/**
 * terrain-tin-cdt invariants (design section 5.5). Pure TypeScript; every
 * check returns { name, level, ok, measured, limit }.
 *
 * Must (any adapter):
 * - `indices`: 3 distinct integer indices per triangle, each < points + added;
 * - `added-on-crossings`: every added (Steiner) point is finite and lies within
 *   4 tol of two input constraints (@1 has no other reason to add a point);
 * - `ccw`, `degenerate`: every triangle counterclockwise (+Z), none of zero area (exact orient2d);
 * - `duplicate-triangles`, `edge-manifold`: an edge is used by at most two
 *   triangles, in opposite directions;
 * - `boundary-edges`: an edge used by one triangle lies on the domain's rim
 *   (a constraint between an odd and an even face for 'drop', the convex hull
 *   for 'keep'), so a missing triangle shows at any size;
 * - `constraints-present`: every constraint the domain needs is a triangle
 *   edge, or a chain of triangle edges through vertices on it (a T-junction
 *   vertex, an added crossing point);
 * - `delaunay` (when the input asks for it): every non-constraint interior
 *   edge is locally Delaunay (exact incircle);
 * - `vertices-used`: every input point in the domain's closure is a vertex;
 * - `area`: the triangles' area equals the domain's: for 'drop' the odd-depth
 *   faces of the constraint arrangement (geom/pslg.ts), for 'keep' the convex hull;
 * - `centroids-in-domain` ('drop'): no triangle centroid outside the domain;
 * - `coverage`: seeded samples (256 strict, 4,096 lab) away from every edge lie
 *   in exactly one triangle inside the domain and in none outside it.
 * Contract: `holes-dropped` (caps.dropsHoleInteriors): no centroid inside a hole loop of the fixture's truths.
 * Report: triangle count, crossings found in the input, faces, flat triangles
 * (all three vertices on one constraint polyline), added points, skipped samples.
 */
import type { Vec2 } from '@core/geometry/vec2';
import type { Cdt2DInput, Cdt2DOutput } from '@core/blocks/terrain-tin-cdt/port';
import type { InvariantResult } from '../port-spec';
import type { Tolerance } from '../tolerance';
import { orient2d, incircle } from '../geom/predicates';
import { originOf } from '../geom/frame';
import { orient, pointSegDist } from '../geom/segments';
import { arrangementOf, convexHull, ringAreaRel, SegGrid, type Arrangement } from '../geom/pslg';
import { mulberry32, seedOf } from '../prng';

export interface CdtTruths {
  /** Domain area ('drop') or hull area ('keep'), analytic. */
  area?: number;
  /** Triangle count, when the configuration fixes it. */
  triangles?: number;
  /** Point-index loops that are holes (contract dropsHoleInteriors). */
  holes?: number[][];
  /** Proper constraint crossings in the input. */
  crossings?: number;
}

export interface CdtCheckInput {
  input: Cdt2DInput;
  out: Cdt2DOutput;
  tol: Tolerance;
  caps: { dropsHoleInteriors?: boolean };
  truths?: CdtTruths;
  seed: string;
  /** Coverage samples in the bbox (256 strict, 4,096 lab). */
  samples: number;
}

const must = (name: string, ok: boolean, measured?: number | string, limit?: number | string, detail?: string): InvariantResult => ({
  name,
  level: 'must',
  ok,
  ...(measured !== undefined ? { measured } : {}),
  ...(limit !== undefined ? { limit } : {}),
  ...(detail ? { detail } : {}),
});
const report = (name: string, measured: number | string): InvariantResult => ({ name, level: 'report', ok: true, measured });

const ekey = (u: number, v: number): string => (u < v ? `${u},${v}` : `${v},${u}`);

/** Raw orientation, positive counterclockwise (exact). */
const orientRaw = (a: Vec2, b: Vec2, c: Vec2): number => -orient2d(a[0], a[1], b[0], b[1], c[0], c[1]);

/** Bucket of triangles by bbox, for point-in-triangle counts. */
class TriGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly x0: number;
  private readonly y0: number;
  private readonly size: number;
  private readonly n: number;
  constructor(private readonly tri: readonly [Vec2, Vec2, Vec2][]) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const t of tri) for (const p of t) {
      x0 = Math.min(x0, p[0]);
      y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]);
      y1 = Math.max(y1, p[1]);
    }
    this.n = Math.max(1, Math.min(512, Math.ceil(Math.sqrt(Math.max(1, tri.length)))));
    const ext = Math.max(x1 - x0, y1 - y0, 1e-9);
    this.size = Number.isFinite(ext) ? ext / this.n : 1;
    this.x0 = Number.isFinite(x0) ? x0 : 0;
    this.y0 = Number.isFinite(y0) ? y0 : 0;
    tri.forEach((t, i) => {
      const xs = t.map((p) => p[0]);
      const ys = t.map((p) => p[1]);
      for (let cx = this.c(Math.min(...xs), this.x0); cx <= this.c(Math.max(...xs), this.x0); cx++)
        for (let cy = this.c(Math.min(...ys), this.y0); cy <= this.c(Math.max(...ys), this.y0); cy++) {
          const k = cy * (this.n + 1) + cx;
          const list = this.cells.get(k);
          if (list) list.push(i);
          else this.cells.set(k, [i]);
        }
    });
  }
  private c(v: number, o: number): number {
    return Math.max(0, Math.min(this.n, Math.floor((v - o) / this.size)));
  }
  /** Triangles strictly containing p (either winding). */
  count(p: Vec2): number {
    let k = 0;
    for (const i of this.cells.get(this.c(p[1], this.y0) * (this.n + 1) + this.c(p[0], this.x0)) ?? []) {
      const [a, b, c] = this.tri[i];
      const s = Math.sign(orient(a, b, c));
      if (s !== 0 && Math.sign(orient(a, b, p)) === s && Math.sign(orient(b, c, p)) === s && Math.sign(orient(c, a, p)) === s) k++;
    }
    return k;
  }
}

/** Even-odd point in a loop of local points. */
const inLoop = (loop: readonly Vec2[], p: Vec2): boolean => {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i];
    const b = loop[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) inside = !inside;
  }
  return inside;
};

export interface CdtFacts {
  arrangement: Arrangement;
  origin: Vec2;
  local: Vec2[];
}

/** The arrangement of an input's constraints in its local frame (also used by capture and the robust generator). */
export const cdtFacts = (input: Pick<Cdt2DInput, 'points' | 'edges'>, tolMm: number, extra: readonly Vec2[] = []): CdtFacts => {
  const origin = originOf([[...input.points, ...extra]]);
  const local = [...input.points, ...extra].map((p) => [p[0] - origin[0], p[1] - origin[1]] as Vec2);
  return { arrangement: arrangementOf(local.slice(0, input.points.length), input.edges, tolMm), origin, local };
};

export const checkCdt2D = (c: CdtCheckInput): InvariantResult[] => {
  const { input, out, tol } = c;
  const res: InvariantResult[] = [];
  const n = input.points.length;
  const added = out.added ?? [];
  const all: Vec2[] = [...input.points, ...added];
  const tris = out.triangles;
  const L = tol.lengthMm;

  // ---- indices ----
  const badIdx = tris.filter((t) => !Array.isArray(t) || t.length !== 3 || t.some((i) => !Number.isInteger(i) || i < 0 || i >= all.length) || t[0] === t[1] || t[1] === t[2] || t[0] === t[2]);
  res.push(must('indices', badIdx.length === 0, badIdx.length, 0, badIdx.length ? JSON.stringify(badIdx.slice(0, 3)) : undefined));
  if (badIdx.length) return res;

  const { arrangement: arr, local } = cdtFacts(input, L, added);
  const inSegs: [Vec2, Vec2][] = input.edges.filter(([a, b]) => a !== b).map(([a, b]) => [local[a], local[b]]);

  // ---- added points ----
  if (added.length) {
    const g = new SegGrid(inSegs, 4 * L);
    const off = added
      .map((p, k) => ({ k, p: local[n + k], finite: Number.isFinite(p[0]) && Number.isFinite(p[1]) }))
      .filter(({ p, finite }) => !finite || g.near(p).filter((i) => pointSegDist(p, inSegs[i][0], inSegs[i][1]) <= 4 * L).length < 2);
    res.push(must('added-on-crossings', off.length === 0, off.length, 0, off.length ? `added[${off[0].k}] = ${JSON.stringify(added[off[0].k])}` : undefined));
  }

  // ---- orientation, degeneracy, duplicates, manifold ----
  let cw = 0;
  let degenerate = 0;
  const seen = new Set<string>();
  let dupes = 0;
  // Vertices with identical coordinates are one vertex (an adapter may use either copy of a duplicate input point).
  const canonKey = new Map<string, number>();
  const canon = all.map((p, i) => {
    const k = `${p[0]},${p[1]}`;
    const have = canonKey.get(k);
    if (have !== undefined) return have;
    canonKey.set(k, i);
    return i;
  });
  const uses = new Map<string, { t: number; from: number; to: number }[]>();
  tris.forEach((t, ti) => {
    const o = orientRaw(all[t[0]], all[t[1]], all[t[2]]);
    if (o === 0) degenerate++;
    else if (o < 0) cw++;
    const s = [canon[t[0]], canon[t[1]], canon[t[2]]].sort((x, y) => x - y).join(',');
    if (seen.has(s)) dupes++;
    seen.add(s);
    for (let k = 0; k < 3; k++) {
      const from = canon[t[k]];
      const to = canon[t[(k + 1) % 3]];
      const key = ekey(from, to);
      const list = uses.get(key);
      if (list) list.push({ t: ti, from, to });
      else uses.set(key, [{ t: ti, from, to }]);
    }
  });
  res.push(must('ccw', cw === 0, cw, 0));
  res.push(must('degenerate', degenerate === 0, degenerate, 0));
  res.push(must('duplicate-triangles', dupes === 0, dupes, 0));
  let nonManifold = 0;
  for (const list of uses.values()) if (list.length > 2 || (list.length === 2 && list[0].from === list[1].from)) nonManifold++;
  res.push(must('edge-manifold', nonManifold === 0, nonManifold, 0));

  // ---- which constraints and points the domain needs ----
  const drop = input.exterior === 'drop';
  const hullLocal = convexHull(local);
  const hullArea = ringAreaRel(hullLocal);

  // ---- domain boundary ----
  // An edge of a single triangle lies on the domain's rim: a noded constraint with an odd face on one side
  // and an even one on the other ('drop'), or the convex hull ('keep'). A missing triangle of any size leaves
  // such an edge inside the domain; area and coverage see a gap only above the area tolerance or under a sample
  // (a 1 mm triangle at survey offsets is 0.5 mm2 against a tolerance of about 11 mm2).
  {
    const pad = 4 * L;
    const rim: [Vec2, Vec2][] = drop
      ? arr.edges
          .filter((_, e) => {
            const [l, r] = arr.sideDepth(e);
            return l % 2 !== r % 2;
          })
          .map(([u, v]) => [arr.vertices[u], arr.vertices[v]])
      : hullLocal.map((p, i) => [p, hullLocal[(i + 1) % hullLocal.length]]);
    const rimGrid = new SegGrid(rim, pad);
    const onRim = (a: Vec2, b: Vec2) =>
      [0, 0.25, 0.5, 0.75, 1].every((t) => rimGrid.within([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], pad));
    let open = 0;
    let first = '';
    for (const [k, list] of uses) {
      if (list.length !== 1) continue;
      const [u, v] = k.split(',').map(Number);
      if (rim.length && onRim(local[u], local[v])) continue;
      open++;
      if (!first) first = `edge ${k} of triangle ${list[0].t}`;
    }
    res.push(must('boundary-edges', open === 0, open, 0, first || undefined));
  }
  const edgeRequired = (e: number) => {
    if (!drop) return hullArea > tol.areaMm2;
    const [l, r] = arr.sideDepth(e);
    return l % 2 === 1 || r % 2 === 1;
  };
  const inputRequired = input.edges.map((_, i) => arr.chains[i].some(edgeRequired));

  // ---- constraint presence ----
  // The used output vertices on each constraint (within 4 tol: its ends, T-junction vertices, added crossing
  // points), in order along it: every stretch between two consecutive ones that the domain needs must be a
  // triangle edge, and every such edge is a constraint edge for the Delaunay check. A stretch is needed when the
  // kit's noded sub-edge under its middle has an odd face on a side ('keep': always).
  const used = [...new Set(tris.flatMap((t) => t.map((i) => canon[i])))].sort((p, q) => local[p][0] - local[q][0]);
  const usedX = used.map((v) => local[v][0]);
  const firstAtLeast = (x: number) => {
    let lo = 0;
    let hi = usedX.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (usedX[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const constrained = new Set<string>();
  const missing: string[] = [];
  input.edges.forEach(([ia, ib], i) => {
    if (!inputRequired[i]) return;
    const a = canon[ia];
    const b = canon[ib];
    if (a === b) return;
    const pa = local[a];
    const pb = local[b];
    const dx = pb[0] - pa[0];
    const dy = pb[1] - pa[1];
    const l2 = dx * dx + dy * dy;
    const tOf = (p: Vec2) => ((p[0] - pa[0]) * dx + (p[1] - pa[1]) * dy) / l2;
    const pad = 4 * L;
    const on: { v: number; t: number }[] = [];
    for (let s = firstAtLeast(Math.min(pa[0], pb[0]) - pad); s < used.length && usedX[s] <= Math.max(pa[0], pb[0]) + pad; s++) {
      const v = used[s];
      const p = local[v];
      if (v !== a && v !== b && pointSegDist(p, pa, pb) > pad) continue;
      const t = v === a ? 0 : v === b ? 1 : tOf(p);
      if (t < -1e-12 || t > 1 + 1e-12) continue;
      on.push({ v, t });
    }
    on.sort((p, q) => p.t - q.t);
    // The kit's noded sub-edges of this constraint, by their parameter range along it.
    const chain = arr.chains[i].map((e) => {
      const [u, v] = arr.edges[e];
      const tu = tOf(arr.vertices[u]);
      const tv = tOf(arr.vertices[v]);
      return { e, lo: Math.min(tu, tv), hi: Math.max(tu, tv) };
    });
    const needed = (tm: number) => chain.some((c) => c.lo <= tm && tm <= c.hi && edgeRequired(c.e));
    let bad = false;
    for (let k = 0; k + 1 < on.length; k++) {
      const key = ekey(on[k].v, on[k + 1].v);
      if (uses.has(key)) constrained.add(key);
      else if (needed((on[k].t + on[k + 1].t) / 2)) bad = true;
    }
    // A needed stretch at either end with no used vertex there (an end missing from the output).
    if (!bad) {
      const t0 = on.length ? on[0].t : 1;
      const t1 = on.length ? on[on.length - 1].t : 0;
      if (on.length < 2 ? needed(0.5) : (t0 > 1e-9 && needed(t0 / 2)) || (t1 < 1 - 1e-9 && needed((1 + t1) / 2))) bad = true;
    }
    if (bad) missing.push(`${ia}-${ib}`);
  });
  res.push(must('constraints-present', missing.length === 0, missing.length, 0, missing.length ? `missing ${missing.slice(0, 6).join(' ')}` : undefined));

  // ---- locally Delaunay ----
  if (input.delaunay) {
    let bad = 0;
    let first = '';
    for (const [key, list] of uses) {
      if (list.length !== 2 || constrained.has(key)) continue;
      const [u, v] = key.split(',').map(Number);
      const t1 = tris[list[0].t].map((i) => canon[i]);
      const t2 = tris[list[1].t].map((i) => canon[i]);
      const c1 = t1.find((x) => x !== u && x !== v) as number;
      const d = t2.find((x) => x !== u && x !== v) as number;
      // (from, to, c1) is t1 in its own order.
      const { from, to } = list[0];
      const A = all[from];
      const B = all[to];
      const C = all[c1];
      const D = all[d];
      const o = orientRaw(A, B, C);
      if (o === 0) continue; // degenerate counted above
      const ic = o > 0 ? incircle(A[0], A[1], B[0], B[1], C[0], C[1], D[0], D[1]) : incircle(B[0], B[1], A[0], A[1], C[0], C[1], D[0], D[1]);
      if (ic > 0) {
        bad++;
        if (!first) first = `edge ${key}`;
      }
    }
    res.push(must('delaunay', bad === 0, bad, 0, first || undefined));
  }

  // ---- input vertices used ----
  const usedArr = new Set<number>();
  for (const t of tris) for (const i of t) if (i < n) usedArr.add(arr.vertexOf[i]);
  const incident = new Map<number, number[]>();
  arr.edges.forEach(([u, v], e) => {
    incident.set(u, [...(incident.get(u) ?? []), e]);
    incident.set(v, [...(incident.get(v) ?? []), e]);
  });
  const unused: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = arr.vertexOf[i];
    if (usedArr.has(v)) continue;
    let need: boolean;
    if (!drop) need = hullArea > tol.areaMm2;
    else {
      const inc = incident.get(v);
      need = inc ? inc.some(edgeRequired) : arr.depthAt(local[i]) % 2 === 1;
    }
    if (need) unused.push(i);
  }
  res.push(must('vertices-used', unused.length === 0, unused.length, 0, unused.length ? `points ${unused.slice(0, 8).join(',')}` : undefined));

  // ---- area ----
  const triLocal: [Vec2, Vec2, Vec2][] = tris.map((t) => [local[t[0]], local[t[1]], local[t[2]]]);
  let sum = 0;
  for (const [a, b, cc] of triLocal) sum += Math.abs((b[0] - a[0]) * (cc[1] - a[1]) - (cc[0] - a[0]) * (b[1] - a[1])) / 2;
  const domain = drop ? arr.oddArea : hullArea;
  const areaTol = tol.areaMm2 + 1e-12 * Math.abs(domain);
  res.push(must('area', Math.abs(sum - domain) <= areaTol, sum - domain, areaTol, `triangles ${sum}, domain ${domain}`));
  const truths = c.truths ?? {};
  if (truths.area !== undefined) res.push(must('truth-area', Math.abs(sum - truths.area) <= areaTol, sum - truths.area, areaTol));
  if (truths.triangles !== undefined) res.push(must('truth-triangles', tris.length === truths.triangles, tris.length, truths.triangles));

  // ---- centroids in the domain ('drop'), coverage ----
  const constraintGrid = new SegGrid(arr.edges.map(([u, v]) => [arr.vertices[u], arr.vertices[v]] as [Vec2, Vec2]), 2 * L);
  if (drop) {
    let outside = 0;
    let first = -1;
    triLocal.forEach(([a, b, cc], ti) => {
      const p: Vec2 = [(a[0] + b[0] + cc[0]) / 3, (a[1] + b[1] + cc[1]) / 3];
      if (constraintGrid.within(p, 2 * L)) return;
      if (arr.depthAt(p) % 2 === 0) {
        outside++;
        if (first < 0) first = ti;
      }
    });
    res.push(must('centroids-in-domain', outside === 0, outside, 0, first >= 0 ? `triangle ${first} ${JSON.stringify(tris[first])}` : undefined));
  }
  const triEdges = new SegGrid(
    triLocal.flatMap(([a, b, cc]) => [
      [a, b],
      [b, cc],
      [cc, a],
    ] as [Vec2, Vec2][]),
    2 * L,
  );
  const tg = new TriGrid(triLocal);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of local) {
    x0 = Math.min(x0, p[0]);
    y0 = Math.min(y0, p[1]);
    x1 = Math.max(x1, p[0]);
    y1 = Math.max(y1, p[1]);
  }
  const rnd = mulberry32(seedOf(`${c.seed}|cdt-coverage`));
  let judged = 0;
  let skipped = 0;
  let bad = 0;
  let firstBad = '';
  if (Number.isFinite(x0) && x1 > x0 && y1 > y0) {
    for (let s = 0; s < c.samples; s++) {
      const p: Vec2 = [x0 + rnd() * (x1 - x0), y0 + rnd() * (y1 - y0)];
      if (constraintGrid.within(p, 2 * L) || triEdges.within(p, 2 * L)) {
        skipped++;
        continue;
      }
      const inside = drop ? arr.depthAt(p) % 2 === 1 : hullLocal.length >= 3 && inLoop(hullLocal, p) && hullArea > 0;
      const k = tg.count(p);
      judged++;
      if (k !== (inside ? 1 : 0)) {
        bad++;
        if (!firstBad) firstBad = `sample ${JSON.stringify(p)} in ${k} triangles, ${inside ? 'inside' : 'outside'} the domain`;
      }
    }
  }
  res.push(must('coverage', bad === 0, `${bad}/${judged}`, 0, firstBad || undefined));

  // ---- contract: hole interiors ----
  if (c.caps.dropsHoleInteriors && drop && truths.holes?.length) {
    const loops = truths.holes.map((h) => h.map((i) => local[i]));
    const inHole = triLocal.filter(([a, b, cc]) => {
      const p: Vec2 = [(a[0] + b[0] + cc[0]) / 3, (a[1] + b[1] + cc[1]) / 3];
      return loops.some((l) => inLoop(l, p));
    }).length;
    res.push({ name: 'holes-dropped', level: 'contract', ok: inHole === 0, measured: inHole, limit: 0 });
  }

  // ---- report ----
  res.push(report('triangles', tris.length));
  res.push(report('added', added.length));
  res.push(report('crossings', arr.crossings));
  res.push(report('faces', `${arr.faces} (${arr.oddFaces} odd)`));
  res.push(report('coverage-skipped', skipped));
  // Flat triangles: all three vertices on one constraint polyline (a contour bend gives a flat terrace).
  const deg = new Map<number, number>();
  for (const [a, b] of input.edges) {
    if (a === b) continue;
    deg.set(canon[a], (deg.get(canon[a]) ?? 0) + 1);
    deg.set(canon[b], (deg.get(canon[b]) ?? 0) + 1);
  }
  const chainOf = new Map<number, number>();
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r) as number;
    return r;
  };
  for (const [a0, b0] of input.edges) {
    const a = canon[a0];
    const b = canon[b0];
    if (a === b) continue;
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    if ((deg.get(a) ?? 0) <= 2 && (deg.get(b) ?? 0) <= 2) parent.set(find(a), find(b));
  }
  for (const v of parent.keys()) chainOf.set(v, find(v));
  let flat = 0;
  for (const t of tris) {
    const ch = t.map((i) => chainOf.get(canon[i]));
    if (ch[0] !== undefined && ch[0] === ch[1] && ch[1] === ch[2]) flat++;
  }
  res.push(report('flat-triangles', flat));
  return res;
};
