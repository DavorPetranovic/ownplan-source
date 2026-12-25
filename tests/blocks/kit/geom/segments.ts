/**
 * Exact segment predicates (robust orient2d) and a sweep that finds every
 * candidate segment pair, for the simplicity and disjointness invariants
 * (design section 5.5). Call in the local frame (geom/frame.ts).
 *
 * The spec names "brute force to 5k edges, grid above"; a sort-and-sweep on
 * x-extent visits the same pairs that overlap in x, so one code path serves
 * every size.
 */
import type { Vec2 } from '@core/geometry/vec2';
import type { MultiPoly } from '@core/geometry/polyTypes';
import { orient2d } from './predicates';

/** Exact orientation: > 0 when c is left of a->b (a, b, c counterclockwise), < 0 right, 0 collinear. */
export const orient = (a: Vec2, b: Vec2, c: Vec2): number => -orient2d(a[0], a[1], b[0], b[1], c[0], c[1]);

const sgn = (v: number): -1 | 0 | 1 => (v > 0 ? 1 : v < 0 ? -1 : 0);

/** Distance from p to segment a-b. */
export const pointSegDist = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
};

/** p collinear with a-b (caller checked): is it within the closed segment? */
const onCollinear = (a: Vec2, b: Vec2, p: Vec2): boolean =>
  Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);

export type SegRelation = 'none' | 'cross' | 'touch' | 'overlap';

/**
 * Relation of closed segments a-b and c-d, exact:
 * - `cross`: they cross at one point interior to both;
 * - `overlap`: collinear with a shared piece of positive length;
 * - `touch`: they share exactly one point that is an endpoint of at least one of them;
 * - `none`.
 * `nearTol` > 0 downgrades a crossing whose crossing point lies within nearTol of an
 * endpoint to `touch` (float noise around a vertex that should lie on an edge).
 */
export const segRelation = (a: Vec2, b: Vec2, c: Vec2, d: Vec2, nearTol = 0): SegRelation => {
  if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0])) return 'none';
  if (Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) return 'none';
  const o1 = sgn(orient(a, b, c));
  const o2 = sgn(orient(a, b, d));
  const o3 = sgn(orient(c, d, a));
  const o4 = sgn(orient(c, d, b));
  if (o1 === 0 && o2 === 0 && o3 === 0 && o4 === 0) {
    // Collinear (or degenerate): compare the projections on the dominant axis.
    const ax = Math.abs(b[0] - a[0]) + Math.abs(d[0] - c[0]) >= Math.abs(b[1] - a[1]) + Math.abs(d[1] - c[1]) ? 0 : 1;
    const lo = Math.max(Math.min(a[ax], b[ax]), Math.min(c[ax], d[ax]));
    const hi = Math.min(Math.max(a[ax], b[ax]), Math.max(c[ax], d[ax]));
    if (hi < lo) return 'none';
    return hi > lo ? 'overlap' : 'touch';
  }
  if (o1 * o2 < 0 && o3 * o4 < 0) {
    if (nearTol > 0) {
      const m = Math.min(pointSegDist(a, c, d), pointSegDist(b, c, d), pointSegDist(c, a, b), pointSegDist(d, a, b));
      if (m <= nearTol) return 'touch';
    }
    return 'cross';
  }
  if ((o1 === 0 && onCollinear(a, b, c)) || (o2 === 0 && onCollinear(a, b, d)) || (o3 === 0 && onCollinear(c, d, a)) || (o4 === 0 && onCollinear(c, d, b)))
    return 'touch';
  return 'none';
};

export interface Seg {
  a: Vec2;
  b: Vec2;
  piece: number;
  ring: number; // 0 = outer, 1.. = holes
  idx: number; // edge index within the ring
  n: number; // ring length (edges)
}

export const segmentsOf = (m: MultiPoly): Seg[] => {
  const out: Seg[] = [];
  m.forEach((p, piece) => {
    [p.outer, ...p.holes].forEach((r, ring) => {
      for (let i = 0; i < r.length; i++) out.push({ a: r[i], b: r[(i + 1) % r.length], piece, ring, idx: i, n: r.length });
    });
  });
  return out;
};

/** Calls cb for every pair of segments whose x-extents overlap (each unordered pair once). */
export const forEachCandidatePair = (segs: readonly Seg[], cb: (s: Seg, t: Seg) => void): void => {
  const order = segs.map((s, i) => ({ s, i, lo: Math.min(s.a[0], s.b[0]), hi: Math.max(s.a[0], s.b[0]) })).sort((u, v) => u.lo - v.lo);
  for (let i = 0; i < order.length; i++) {
    const u = order[i];
    for (let j = i + 1; j < order.length && order[j].lo <= u.hi; j++) cb(u.s, order[j].s);
  }
};

/** Are s and t consecutive edges of one ring (sharing a vertex by construction)? */
export const adjacent = (s: Seg, t: Seg): boolean =>
  s.piece === t.piece && s.ring === t.ring && (t.idx === (s.idx + 1) % s.n || s.idx === (t.idx + 1) % t.n);

export interface SegmentDefects {
  /** Proper crossings anywhere (a ring crossing itself, another ring, or another piece). */
  crossings: string[];
  /** Positive-length collinear overlap within a ring (incl. a fold-back) or between rings of one piece. */
  overlaps: string[];
  /** A ring touching itself away from its consecutive edges (pinch or vertex on a non-adjacent edge). */
  selfTouches: string[];
  /** Positive-length collinear overlap between different pieces (reported only). */
  pieceOverlaps: string[];
}

const where = (s: Seg): string => `p${s.piece}r${s.ring}e${s.idx}`;

/**
 * Edge-length prefix sums per ring, so "the edges between s and t (the shorter way round) total at most tol"
 * is O(1): such edges are adjacent within tolerance, and a touch or a crossing between them is float noise
 * around a sub-tolerance edge, not a pinch.
 */
const ringPrefix = (m: MultiPoly): Map<string, Float64Array> => {
  const out = new Map<string, Float64Array>();
  m.forEach((p, pi) =>
    [p.outer, ...p.holes].forEach((r, ri) => {
      const pre = new Float64Array(r.length + 1);
      for (let i = 0; i < r.length; i++) {
        const a = r[i];
        const b = r[(i + 1) % r.length];
        pre[i + 1] = pre[i] + Math.hypot(b[0] - a[0], b[1] - a[1]);
      }
      out.set(`${pi}/${ri}`, pre);
    }),
  );
  return out;
};

const nearlyAdjacent = (s: Seg, t: Seg, pre: Map<string, Float64Array>, tol: number): boolean => {
  if (tol <= 0 || s.piece !== t.piece || s.ring !== t.ring) return false;
  const p = pre.get(`${s.piece}/${s.ring}`) as Float64Array;
  const [i, j] = s.idx < t.idx ? [s.idx, t.idx] : [t.idx, s.idx];
  const inner = p[j] - p[i + 1]; // edges i+1 .. j-1
  const outer = p[s.n] - p[j + 1] + p[i]; // edges j+1 .. n-1, 0 .. i-1
  return Math.min(inner, outer) <= tol;
};

/**
 * Zero-width spurs within tolerance: in a ring wider than the tolerance (|area| > tol * perimeter; a whole
 * sub-tolerance sliver ring has no width to fold), two consecutive edges (or two edges joined by a chain shorter
 * than tol) that fold back onto each other: the shorter is longer than 2 tol and its far end lies within tol (plus
 * the chain) of the other edge, so the whole shorter edge does (distance to a segment is convex along a segment).
 * `segmentDefects` sees only an exactly collinear fold-back (an `overlap`); this is the near-collinear one, such as
 * the 1,224 mm long, 1.6e-9 mm wide spur clipper2-wasm returned on fuzz-rooms-5eed03-2 (lab/build-log/M1F, open
 * issue 7). Exact fold-backs are left to `segmentDefects`. Call in the local frame.
 */
export const ringSpurs = (m: MultiPoly, tol: number, limit = 8): string[] => {
  const out: string[] = [];
  m.forEach((p, pi) =>
    [p.outer, ...p.holes].forEach((r, ri) => {
      const n = r.length;
      if (n < 3 || out.length > limit) return;
      const len = (i: number) => Math.hypot(r[(i + 1) % n][0] - r[i][0], r[(i + 1) % n][1] - r[i][1]);
      let area2 = 0;
      let perimeter = 0;
      const [x0, y0] = r[0];
      for (let i = 0; i < n; i++) {
        const a = r[i];
        const b = r[(i + 1) % n];
        area2 += (a[0] - x0) * (b[1] - y0) - (b[0] - x0) * (a[1] - y0);
        perimeter += len(i);
      }
      if (!(Math.abs(area2) / 2 > tol * perimeter)) return;
      for (let i = 0; i < n && out.length <= limit; i++) {
        let chain = 0;
        for (let k = 1; k < n - 1; k++) {
          const j = (i + k) % n;
          if (k > 1) chain += len((i + k - 1) % n);
          if (chain > tol) break;
          const a = r[i], b = r[(i + 1) % n], c = r[j], d = r[(j + 1) % n];
          const ls = len(i), lt = len(j);
          if (Math.min(ls, lt) <= 2 * tol) continue;
          if ((b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1]) >= 0) continue; // no fold-back
          if (segRelation(a, b, c, d) === 'overlap') continue; // exactly collinear: an overlap already
          const slack = tol + chain;
          const far = ls <= lt ? pointSegDist(a, c, d) : pointSegDist(d, a, b);
          if (far > slack) continue;
          if (out.length < limit) out.push(`p${pi}r${ri}v${(i + 1) % n} (${Math.min(ls, lt).toPrecision(4)} mm long, ${far.toPrecision(2)} mm wide)`);
          else out.push('...');
          break;
        }
      }
    }),
  );
  return out;
};

export const segmentDefects = (m: MultiPoly, nearTol: number, limit = 8): SegmentDefects => {
  const d: SegmentDefects = { crossings: [], overlaps: [], selfTouches: [], pieceOverlaps: [] };
  const push = (list: string[], s: Seg, t: Seg) => {
    if (list.length < limit) list.push(`${where(s)}x${where(t)}`);
    else if (list.length === limit) list.push('...');
  };
  const pre = ringPrefix(m);
  forEachCandidatePair(segmentsOf(m), (s, t) => {
    const adj = adjacent(s, t);
    const rel = segRelation(s.a, s.b, t.a, t.b, nearTol);
    if (rel === 'none') return;
    if (rel !== 'overlap' && !adj && nearlyAdjacent(s, t, pre, nearTol)) return;
    if (rel === 'cross') return push(d.crossings, s, t);
    const samePiece = s.piece === t.piece;
    const sameRing = samePiece && s.ring === t.ring;
    if (rel === 'overlap') {
      if (samePiece) push(d.overlaps, s, t);
      else push(d.pieceOverlaps, s, t);
      return;
    }
    // touch
    if (sameRing && !adj && s.n > 3) push(d.selfTouches, s, t);
  });
  return d;
};
