/**
 * Invariants and the coverage oracle for polygon-triangulation-2d (design
 * section 5.5). Pure TypeScript, local frame (D26), exact predicates.
 *
 * Input: flat xy `coords` (outer, then each hole; open rings) and the vertex
 * index of each hole. Output: 3 vertex indices per triangle.
 *
 * must     indices: count a multiple of 3, integers, in range [0, n) (steinerFree, @1);
 *          consistent orientation of every non-degenerate triangle;
 *          area: sum of |triangle area| = |outer| - sum |holes| (relative shoelace in the
 *          local frame, tolerance 2 * lengthMm * perimeter);
 *          inside: no triangle outside the outer or inside a hole, exactly: its centroid is in
 *          the region, no ring vertex lies strictly inside it, no ring edge crosses its edges;
 *          coverage: seeded samples in the region's bbox plus targeted samples on both sides of
 *          ring edges (near hole edges) lie in exactly one triangle inside the region and in
 *          none outside it; samples within 2 tol of a ring are skipped; and no point inside a
 *          triangle (its centroid, the midpoints towards its vertices) lies inside another
 *          triangle (overlaps that keep the total area);
 *          truth area when the fixture has one.
 * contract winding: 'ccw' = every non-degenerate triangle counterclockwise (+Z);
 *          'follows-input' = the outer ring's orientation.
 * report   degenerate triangles (repeated index, or height below lengthMm), triangle count
 *          against n + 2h - 2, min-angle p5, ring edges no triangle edge uses or covers.
 *
 * The region is measurable when the input is a polygon with holes in the port's sense: no
 * proper crossing anywhere, every hole inside its outer (touching allowed), holes pairwise
 * interior-disjoint. Otherwise (bow-tie, crossing holes, a hole outside: fixture tag
 * `invalid-input`) area, inside and coverage are measured, not judged; the indices still are.
 */
import type { Vec2 } from '@core/geometry/vec2';
import type { MultiPoly, Ring } from '@core/geometry/polyTypes';
import type { InvariantResult } from '../port-spec';
import type { Tolerance } from '../tolerance';
import { EdgeIndex } from '../geom/pip';
import { forEachCandidatePair, orient, pointSegDist, segRelation, segmentsOf } from '../geom/segments';
import { bboxEmpty, bboxOf, local, originOf, ringPerimeter, signedRingArea, type Bbox } from '../geom/frame';
import { spreadIndices, uniformSamples } from '../geom/sample';
import { mulberry32, seedOf } from '../prng';
import { holeProblems, pieceOverlapProblems, sampledPieceOverlaps } from './poly2d';

const must = (name: string, ok: boolean, measured?: number | string, limit?: number | string, detail?: string): InvariantResult => ({
  name,
  level: 'must',
  ok,
  ...(measured !== undefined ? { measured } : {}),
  ...(limit !== undefined ? { limit } : {}),
  ...(detail ? { detail } : {}),
});
const report = (name: string, measured: number | string, detail?: string): InvariantResult => ({ name, level: 'report', ok: true, measured, ...(detail ? { detail } : {}) });
/** must, or report when the input region is not measurable. */
const judged = (level: 'must' | 'report', name: string, ok: boolean, measured?: number | string, limit?: number | string, detail?: string): InvariantResult =>
  level === 'must'
    ? must(name, ok, measured, limit, detail)
    : { name, level: 'report', ok: true, measured: measured ?? '-', ...(limit !== undefined ? { limit } : {}), detail: `not judged (region not measurable)${ok ? '' : `; would fail${detail ? `: ${detail}` : ''}`}` };

// ---------- input ----------

/** The rings of a flat input: outer = [0, holeStarts[0]), hole k = [holeStarts[k], holeStarts[k+1]). */
export const ringsOfFlat = (coords: ArrayLike<number>, holeStarts: readonly number[]): Ring[] => {
  const n = Math.floor(coords.length / 2);
  const bounds = [0, ...holeStarts, n];
  const out: Ring[] = [];
  for (let k = 0; k + 1 < bounds.length; k++) {
    const r: Ring = [];
    for (let i = bounds[k]; i < bounds[k + 1]; i++) r.push([coords[2 * i], coords[2 * i + 1]]);
    out.push(r);
  }
  return out;
};

/** Problems that make the region of a flat input unmeasurable (empty = a polygon with holes in the port's sense). */
export const regionProblems = (rings: readonly Ring[], tol: number, limit = 6): string[] => {
  const out: string[] = [];
  const add = (s: string) => {
    if (out.length < limit) out.push(s);
  };
  if (rings.some((r) => r.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1])))) return ['non-finite coordinate'];
  const live = rings.map((r) => (r.length >= 3 ? r : []));
  const m: MultiPoly = [{ outer: live[0] ?? [], holes: live.slice(1).filter((h) => h.length) }];
  forEachCandidatePair(segmentsOf(m), (s, t) => {
    if (segRelation(s.a, s.b, t.a, t.b, tol) === 'cross') add(`crossing r${s.ring}e${s.idx} x r${t.ring}e${t.idx}`);
  });
  if (out.length) return out;
  for (const p of holeProblems(m, tol, limit)) add(p);
  // A hole edge midpoint outside the outer (a hole whose vertices all lie on the outer's boundary).
  if (m[0].outer.length && m[0].holes.length) {
    const outer = new EdgeIndex([{ outer: m[0].outer, holes: [] }], tol);
    m[0].holes.forEach((h, hi) => {
      for (let i = 0; i < h.length; i++) {
        const q = h[(i + 1) % h.length];
        const mid: Vec2 = [(h[i][0] + q[0]) / 2, (h[i][1] + q[1]) / 2];
        if (!outer.inside(mid) && !outer.nearBoundary(mid, tol)) return add(`h${hi + 1}: edge ${i} outside the outer`);
      }
    });
  }
  const holes: MultiPoly = m[0].holes.map((h) => ({ outer: h, holes: [] }));
  for (const p of pieceOverlapProblems(holes, tol, limit)) add(`holes overlap: ${p}`);
  if (!out.length && sampledPieceOverlaps(holes, tol, 'tri2d-holes') > 0) add('holes overlap (sampled)');
  return out;
};

/** A ring that encloses nothing: fewer than 3 distinct vertices, or every vertex on one line (exact). */
export const degenerateRing = (r: Ring): boolean => {
  const a = r[0];
  if (!a) return true;
  const b = r.find((p) => p[0] !== a[0] || p[1] !== a[1]);
  if (!b) return true;
  return r.every((p) => orient(a, b, p) === 0);
};

/** Does a hole touch its outer (a vertex within tol of the outer's boundary)? The `holesTouchingOuter` requirement. */
export const holeTouchesOuter = (rings: readonly Ring[], tol: number): boolean => {
  if (rings.length < 2 || rings[0].length < 3) return false;
  const outer = new EdgeIndex([{ outer: rings[0], holes: [] }], tol);
  return rings.slice(1).some((h) => h.some((v) => outer.nearBoundary(v, tol)));
};

// ---------- a uniform grid over boxes ----------

class BoxGrid {
  private readonly cells: number[][];
  private readonly side: number;
  private readonly cw: number;
  private readonly ch: number;
  constructor(
    private readonly box: Bbox,
    count: number,
  ) {
    this.side = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(Math.max(1, count)))));
    const w = box.maxX - box.minX;
    const h = box.maxY - box.minY;
    this.cw = w > 0 && Number.isFinite(w) ? w / this.side : 1;
    this.ch = h > 0 && Number.isFinite(h) ? h / this.side : 1;
    this.cells = Array.from({ length: this.side * this.side }, () => []);
  }
  private col(x: number): number {
    const c = Math.floor((x - this.box.minX) / this.cw);
    return c < 0 ? 0 : c >= this.side ? this.side - 1 : c || 0;
  }
  private row(y: number): number {
    const r = Math.floor((y - this.box.minY) / this.ch);
    return r < 0 ? 0 : r >= this.side ? this.side - 1 : r || 0;
  }
  add(id: number, b: Bbox): void {
    for (let r = this.row(b.minY); r <= this.row(b.maxY); r++) for (let c = this.col(b.minX); c <= this.col(b.maxX); c++) this.cells[r * this.side + c].push(id);
  }
  /** Ids whose cells meet the box (duplicates possible across cells; callers dedupe when it matters). */
  query(b: Bbox, out: Set<number>): Set<number> {
    out.clear();
    for (let r = this.row(b.minY); r <= this.row(b.maxY); r++) for (let c = this.col(b.minX); c <= this.col(b.maxX); c++) for (const id of this.cells[r * this.side + c]) out.add(id);
    return out;
  }
}

const boxOfPts = (...ps: Vec2[]): Bbox => {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of ps) {
    if (p[0] < b.minX) b.minX = p[0];
    if (p[1] < b.minY) b.minY = p[1];
    if (p[0] > b.maxX) b.maxX = p[0];
    if (p[1] > b.maxY) b.maxY = p[1];
  }
  return b;
};
const pad = (b: Bbox, d: number): Bbox => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d });

/** Triangle centroids tested by the coverage oracle (evenly spread above this). */
const CENTROID_CAP = 20_000;

// ---------- the check ----------

export interface Tri2DTruths {
  /** Region area (mm2): an independent truth, never an engine's output. */
  area?: number;
}

export interface Tri2DCheckInput {
  coords: ArrayLike<number>;
  holeStarts: readonly number[];
  /** The adapter's output: 3 indices per triangle. */
  tris: ArrayLike<number>;
  tol: Tolerance;
  caps: { winding?: string };
  truths?: Tri2DTruths;
  /** Seeds the samples (the fixture id). */
  seed: string;
  /** Uniform samples in the region's bbox (256 strict, 4,096 lab). */
  samples: number;
  /** Ring edges that get targeted samples on both sides (64 strict, unlimited lab). */
  edgeSampleCap: number;
  /** 'report' forces area, inside and coverage to report level (fixture tag `invalid-input`). */
  region?: 'must' | 'report';
}

/**
 * Samples at 1/3 and 2/3 along each edge, `delta` and `delta / 7` off each side. The second offset
 * keeps samples inside bands as thin as `delta` itself (the Walls2D poche: hole quads inset 1 mm from
 * the faces, where a 1 mm offset lands on the opposite face and is skipped as near the boundary).
 */
const edgeSamples = (rings: readonly Ring[], cap: number, len: number): Vec2[] => {
  const edges: [Vec2, Vec2][] = [];
  for (const r of rings) for (let i = 0; i < r.length; i++) edges.push([r[i], r[(i + 1) % r.length]]);
  const out: Vec2[] = [];
  for (const i of spreadIndices(edges.length, cap)) {
    const [a, b] = edges[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy);
    if (!(l > 4 * len)) continue;
    const nx = -dy / l;
    const ny = dx / l;
    const delta = Math.max(4 * len, Math.min(1e-3 * l, 1));
    const offsets = delta / 7 > 4 * len ? [delta, delta / 7] : [delta];
    for (const t of [1 / 3, 2 / 3]) {
      const px = a[0] + t * dx;
      const py = a[1] + t * dy;
      for (const d of offsets) out.push([px + nx * d, py + ny * d], [px - nx * d, py - ny * d]);
    }
  }
  return out;
};

export const checkTri2D = (c: Tri2DCheckInput): InvariantResult[] => {
  const res: InvariantResult[] = [];
  const len = c.tol.lengthMm;
  const n = Math.floor(c.coords.length / 2);
  const T = c.tris;

  // Indices.
  const bad = Array.from({ length: T.length }, (_, i) => T[i]).filter((v) => !Number.isInteger(v));
  res.push(must('index-count', T.length % 3 === 0 && bad.length === 0, T.length % 3 === 0 ? `${bad.length} non-integer` : `${T.length} indices`, 'a multiple of 3, integers'));
  let outOfRange = 0;
  for (let i = 0; i < T.length; i++) if (!(T[i] >= 0 && T[i] < n)) outOfRange++;
  res.push(must('indices-in-range', outOfRange === 0, outOfRange, 0, outOfRange ? `indices outside [0, ${n}) (steinerFree)` : undefined));
  if (T.length % 3 !== 0 || bad.length || outOfRange) return res; // the geometry below would index garbage

  // Local frame.
  const rawRings = ringsOfFlat(c.coords, c.holeStarts);
  const o = originOf(rawRings);
  const rings = rawRings.map((r) => local(r, o));
  const P: Vec2[] = rings.flat();
  const m = T.length / 3;
  const regionOk = regionProblems(rings, len);
  const level: 'must' | 'report' = c.region === 'report' || regionOk.length ? 'report' : 'must';
  if (regionOk.length) res.push(report('region-not-measurable', regionOk.length, regionOk.join('; ')));

  // Triangles: exact orientation sign, area, degeneracy.
  const sign = new Int8Array(m);
  const area = new Float64Array(m);
  const degenerate = new Uint8Array(m);
  let nDeg = 0;
  const angles: number[] = [];
  for (let t = 0; t < m; t++) {
    const ia = T[3 * t];
    const ib = T[3 * t + 1];
    const ic = T[3 * t + 2];
    const a = P[ia];
    const b = P[ib];
    const d = P[ic];
    const o2 = orient(a, b, d);
    sign[t] = o2 > 0 ? 1 : o2 < 0 ? -1 : 0;
    const ar = ((b[0] - a[0]) * (d[1] - a[1]) - (d[0] - a[0]) * (b[1] - a[1])) / 2;
    area[t] = Math.abs(ar);
    const lab = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const lbc = Math.hypot(d[0] - b[0], d[1] - b[1]);
    const lca = Math.hypot(a[0] - d[0], a[1] - d[1]);
    const longest = Math.max(lab, lbc, lca);
    // Height over the longest edge below the length tolerance (or a repeated index): degenerate.
    if (ia === ib || ib === ic || ic === ia || sign[t] === 0 || area[t] <= (len * longest) / 2) {
      degenerate[t] = 1;
      nDeg++;
    } else {
      const ang = (x: number, y: number, z: number) => Math.acos(Math.max(-1, Math.min(1, (x * x + y * y - z * z) / (2 * x * y))));
      angles.push(Math.min(ang(lab, lca, lbc), ang(lab, lbc, lca), ang(lbc, lca, lab)) * (180 / Math.PI));
    }
  }
  res.push(report('degenerate-triangles', nDeg));
  let pos = 0;
  let neg = 0;
  for (let t = 0; t < m; t++) if (!degenerate[t]) sign[t] > 0 ? pos++ : neg++;
  res.push(must('orientation-consistent', pos === 0 || neg === 0, Math.min(pos, neg), 0, pos && neg ? `${pos} CCW and ${neg} CW triangles` : undefined));
  const outerArea = rings[0] ? signedRingArea(rings[0]) : 0;
  if (c.caps.winding === 'ccw') res.push({ name: 'winding=ccw', level: 'contract', ok: neg === 0, measured: neg, limit: 0, ...(neg ? { detail: `${neg} CW triangles` } : {}) });
  else if (c.caps.winding === 'follows-input') {
    const wrong = outerArea >= 0 ? neg : pos;
    res.push({ name: 'winding=follows-input', level: 'contract', ok: wrong === 0, measured: wrong, limit: 0, ...(wrong ? { detail: `${wrong} triangles against the outer's orientation` } : {}) });
  }

  // Area: relative shoelace in the local frame.
  let sum = 0;
  for (let t = 0; t < m; t++) sum += area[t];
  const region = Math.abs(outerArea) - rings.slice(1).reduce((s, h) => s + Math.abs(signedRingArea(h)), 0);
  const aTol = c.tol.areaMm2;
  const rel = (x: number, y: number) => (Math.max(Math.abs(x), Math.abs(y)) > 0 ? Math.abs(x - y) / Math.max(Math.abs(x), Math.abs(y)) : 0);
  res.push(judged(level, 'area', Math.abs(sum - region) <= aTol, sum, `${region} +- ${aTol.toExponential(2)}`, Math.abs(sum - region) > aTol ? `triangles ${sum}, region ${region} (relative ${rel(sum, region).toExponential(2)})` : undefined));
  if (typeof c.truths?.area === 'number') {
    const tr = c.truths.area;
    res.push(must('truth-area', Math.abs(sum - tr) <= aTol + 1e-12 * Math.abs(tr), sum, tr, Math.abs(sum - tr) > aTol ? `relative ${rel(sum, tr).toExponential(2)}` : undefined));
  }
  res.push(report('triangle-count', m, `n + 2h - 2 = ${n + 2 * (rings.length - 1) - 2}`));
  if (angles.length) {
    angles.sort((x, y) => x - y);
    res.push(report('min-angle-p5', Number(angles[Math.floor(0.05 * (angles.length - 1))].toFixed(3))));
  }

  // Inside: no triangle outside the outer or inside a hole (exact predicates, len-tolerant at touches).
  // A degenerate ring (under 3 distinct vertices, or all collinear) encloses nothing: its vertices and edges
  // may lie inside triangles of a right answer (a zero-area hole left out), so they are not obstacles.
  const solid = rings.map((r) => !degenerateRing(r));
  const outerLive = solid[0] ? rings[0] : [];
  const regionIdx = new EdgeIndex([{ outer: outerLive, holes: rings.slice(1).filter((_, k) => solid[k + 1]) }], 2 * len);
  const box = bboxOf(rings);
  const ringEdges = segmentsOf([{ outer: outerLive, holes: rings.slice(1).filter((_, k) => solid[k + 1]) }]);
  const edgeGrid = new BoxGrid(pad(box, 4 * len), ringEdges.length);
  ringEdges.forEach((s, i) => edgeGrid.add(i, pad(boxOfPts(s.a, s.b), len)));
  const vertGrid = new BoxGrid(pad(box, 4 * len), P.length);
  let vbase = 0;
  rings.forEach((r, k) => {
    if (solid[k]) for (let i = 0; i < r.length; i++) vertGrid.add(vbase + i, boxOfPts(r[i]));
    vbase += r.length;
  });
  const outside: string[] = [];
  const scratch = new Set<number>();
  let nOutside = 0;
  for (let t = 0; t < m; t++) {
    if (degenerate[t]) continue;
    const idx = [T[3 * t], T[3 * t + 1], T[3 * t + 2]];
    const [a, b, d] = idx.map((i) => P[i]);
    const s = sign[t];
    let why = '';
    const cen: Vec2 = [(a[0] + b[0] + d[0]) / 3, (a[1] + b[1] + d[1]) / 3];
    if (!regionIdx.nearBoundary(cen, len) && !regionIdx.inside(cen)) why = 'centroid outside the region';
    const tb = boxOfPts(a, b, d);
    if (!why) {
      for (const v of vertGrid.query(tb, scratch)) {
        if (idx.includes(v)) continue;
        const q = P[v];
        if (s * orient(a, b, q) > 0 && s * orient(b, d, q) > 0 && s * orient(d, a, q) > 0 && pointSegDist(q, a, b) > len && pointSegDist(q, b, d) > len && pointSegDist(q, d, a) > len) {
          why = `ring vertex ${v} inside`;
          break;
        }
      }
    }
    if (!why) {
      for (const [u, w] of [[a, b], [b, d], [d, a]] as [Vec2, Vec2][]) {
        for (const e of edgeGrid.query(boxOfPts(u, w), scratch)) {
          const re = ringEdges[e];
          if (segRelation(u, w, re.a, re.b, len) === 'cross') {
            why = `crosses ring r${re.ring}e${re.idx}`;
            break;
          }
        }
        if (why) break;
      }
    }
    if (why) {
      nOutside++;
      if (outside.length < 6) outside.push(`t${t} [${idx.join(',')}]: ${why}`);
    }
  }
  res.push(judged(level, 'inside', nOutside === 0, nOutside, 0, outside.join('; ') || undefined));

  // Coverage oracle: uniform samples + targeted samples on both sides of ring edges.
  const triBoxes: Bbox[] = [];
  const triGrid = new BoxGrid(pad(box, 4 * len), m);
  for (let t = 0; t < m; t++) {
    const b = boxOfPts(P[T[3 * t]], P[T[3 * t + 1]], P[T[3 * t + 2]]);
    triBoxes.push(b);
    if (!degenerate[t]) triGrid.add(t, b);
  }
  const rnd = mulberry32(seedOf(`${c.seed}|tri2d`));
  const samples = bboxEmpty(box) ? [] : [...uniformSamples(box, c.samples, rnd), ...edgeSamples(rings, c.edgeSampleCap, len)];
  let judgedN = 0;
  let gaps = 0;
  let overlaps = 0;
  let leaks = 0;
  const firstBad: string[] = [];
  const pb: Bbox = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  for (const p of samples) {
    if (regionIdx.nearBoundary(p, 2 * len)) continue;
    pb.minX = pb.maxX = p[0];
    pb.minY = pb.maxY = p[1];
    let count = 0;
    let onEdge = false;
    for (const t of triGrid.query(pb, scratch)) {
      const b = triBoxes[t];
      if (p[0] < b.minX || p[0] > b.maxX || p[1] < b.minY || p[1] > b.maxY) continue;
      const s = sign[t];
      const a = P[T[3 * t]];
      const bb = P[T[3 * t + 1]];
      const d = P[T[3 * t + 2]];
      const o1 = s * orient(a, bb, p);
      const o2 = s * orient(bb, d, p);
      const o3 = s * orient(d, a, p);
      if (o1 < 0 || o2 < 0 || o3 < 0) continue;
      if (o1 === 0 || o2 === 0 || o3 === 0) onEdge = true;
      count++;
    }
    if (onEdge) continue; // exactly on a triangle edge: shared by two triangles, not judged
    judgedN++;
    const inside = regionIdx.inside(p);
    if (inside && count === 0) gaps++;
    else if (inside && count > 1) overlaps++;
    else if (!inside && count > 0) leaks++;
    else continue;
    if (firstBad.length < 3) firstBad.push(`${p[0] + o[0]},${p[1] + o[1]} in ${count} triangles (${inside ? 'inside' : 'outside'} the region)`);
  }
  // Targeted samples inside each triangle (its centroid and the midpoints between the centroid and
  // each vertex): no other triangle may contain one (strictly, farther than the length tolerance from
  // its edges). A triangle moved elsewhere keeps the total area and can sit in a band too thin for
  // uniform samples; its interior points lie in the triangle it now overlaps.
  const W: [number, number, number][] = [
    [1 / 3, 1 / 3, 1 / 3],
    [2 / 3, 1 / 6, 1 / 6],
    [1 / 6, 2 / 3, 1 / 6],
    [1 / 6, 1 / 6, 2 / 3],
  ];
  const strictlyIn = (u: number, p: Vec2): boolean => {
    const b = triBoxes[u];
    if (p[0] < b.minX || p[0] > b.maxX || p[1] < b.minY || p[1] > b.maxY) return false;
    const s = sign[u];
    const a = P[T[3 * u]];
    const bb = P[T[3 * u + 1]];
    const d = P[T[3 * u + 2]];
    return s * orient(a, bb, p) > 0 && s * orient(bb, d, p) > 0 && s * orient(d, a, p) > 0 && pointSegDist(p, a, bb) > len && pointSegDist(p, bb, d) > len && pointSegDist(p, d, a) > len;
  };
  let centroidN = 0;
  let centroidOverlaps = 0;
  for (const t of spreadIndices(m, CENTROID_CAP)) {
    if (degenerate[t]) continue;
    const p0 = P[T[3 * t]];
    const p1 = P[T[3 * t + 1]];
    const p2 = P[T[3 * t + 2]];
    centroidN++;
    let other = -1;
    for (const [w0, w1, w2] of W) {
      const p: Vec2 = [w0 * p0[0] + w1 * p1[0] + w2 * p2[0], w0 * p0[1] + w1 * p1[1] + w2 * p2[1]];
      pb.minX = pb.maxX = p[0];
      pb.minY = pb.maxY = p[1];
      for (const u of triGrid.query(pb, scratch)) {
        if (u !== t && strictlyIn(u, p)) {
          other = u;
          break;
        }
      }
      if (other >= 0) break;
    }
    if (other < 0) continue;
    centroidOverlaps++;
    if (firstBad.length < 3) firstBad.push(`interior of t${t} inside t${other}`);
  }
  const covBad = gaps + overlaps + leaks + centroidOverlaps;
  res.push(
    judged(
      level,
      'coverage',
      covBad === 0,
      covBad,
      0,
      covBad ? `${gaps} gaps, ${overlaps} overlaps, ${leaks} outside the region, of ${judgedN} samples; ${centroidOverlaps} of ${centroidN} triangles with an interior point inside another triangle; ${firstBad.join('; ')}` : undefined,
    ),
  );
  res.push(report('coverage-samples', judgedN));
  res.push(report('coverage-centroids', centroidN));

  // Ring edges no triangle edge uses or covers (earcut drops collinear and repeated vertices: informational).
  const used = new Set<string>();
  for (let t = 0; t < m; t++) {
    const idx = [T[3 * t], T[3 * t + 1], T[3 * t + 2]];
    for (let k = 0; k < 3; k++) {
      const u = idx[k];
      const w = idx[(k + 1) % 3];
      used.add(u < w ? `${u},${w}` : `${w},${u}`);
    }
  }
  let unused = 0;
  let base = 0;
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const u = base + i;
      const w = base + ((i + 1) % r.length);
      if (r.length < 3 || ringPerimeter([r[i], r[(i + 1) % r.length]]) <= len) continue;
      if (!used.has(u < w ? `${u},${w}` : `${w},${u}`)) unused++;
    }
    base += r.length;
  }
  res.push(report('ring-edges-not-triangle-edges', unused));
  return res;
};

// ---------- comparison (differential report) ----------

/**
 * Distance between two triangulations of the same input, as an equivalent boundary displacement (mm):
 * (|area difference| + the area where their coverage differs, from seeded samples) / perimeter. Two
 * valid triangulations of one region are 0 apart however their triangles differ.
 */
export const triDistance = (coords: ArrayLike<number>, holeStarts: readonly number[], a: ArrayLike<number>, b: ArrayLike<number>, samples = 1024): number => {
  const n = Math.floor(coords.length / 2);
  const okIdx = (t: ArrayLike<number>) => t.length % 3 === 0 && Array.from({ length: t.length }, (_, i) => t[i]).every((v) => Number.isInteger(v) && v >= 0 && v < n);
  if (!okIdx(a) || !okIdx(b)) return Infinity;
  const rawRings = ringsOfFlat(coords, holeStarts);
  const o = originOf(rawRings);
  const rings = rawRings.map((r) => local(r, o));
  const P = rings.flat();
  const box = bboxOf(rings);
  const perim = rings.reduce((s, r) => s + ringPerimeter(r), 0) || 1;
  const areaOf = (t: ArrayLike<number>) => {
    let s = 0;
    for (let i = 0; i < t.length; i += 3) {
      const p = P[t[i]];
      const q = P[t[i + 1]];
      const r = P[t[i + 2]];
      s += Math.abs((q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1])) / 2;
    }
    return s;
  };
  const covers = (t: ArrayLike<number>, p: Vec2): boolean => {
    for (let i = 0; i < t.length; i += 3) {
      const x = P[t[i]];
      const y = P[t[i + 1]];
      const z = P[t[i + 2]];
      const o1 = orient(x, y, p);
      const o2 = orient(y, z, p);
      const o3 = orient(z, x, p);
      if ((o1 >= 0 && o2 >= 0 && o3 >= 0) || (o1 <= 0 && o2 <= 0 && o3 <= 0)) {
        if (o1 !== 0 || o2 !== 0 || o3 !== 0) return true;
      }
    }
    return false;
  };
  let mismatch = 0;
  if (!bboxEmpty(box)) {
    const rnd = mulberry32(seedOf(`tri-compare|${n}`));
    const pts = uniformSamples(box, Math.min(samples, Math.max(64, Math.floor(2e6 / Math.max(1, a.length + b.length)))), rnd);
    for (const p of pts) if (covers(a, p) !== covers(b, p)) mismatch++;
    mismatch = (mismatch / Math.max(1, pts.length)) * (box.maxX - box.minX) * (box.maxY - box.minY);
  }
  return (Math.abs(areaOf(a) - areaOf(b)) + mismatch) / perim;
};
