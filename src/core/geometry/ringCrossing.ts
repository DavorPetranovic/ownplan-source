/**
 * Crossing checks for user-drawn rings, run ABOVE the `polygon-boolean-2d`
 * port. A ring that crosses itself (a bow-tie) or holes that cross each other
 * or their outer ring have no single intended region: the engines read them
 * three ways (Add area of a bow-tie cutter on a 4 x 3 m square gives
 * 14.5e6 mm2 with polygon-clipping, 12.25e6 with Clipper2, 10e6 with
 * flatten-js). Such input is
 * undefined at port polygon-boolean-2d@1 and the app refuses it (user decision
 * Q7 = d, 2026-11-09).
 *
 * What counts as crossing, within `tolMm` (default {@link CROSSING_TOL_MM},
 * raised to a few ulp at survey-scale coordinates):
 *  - two edges crossing transversally;
 *  - a contact at a vertex (vertex on vertex, or vertex on another edge) where
 *    the ring passes from one side of itself to the other. A bow-tie whose
 *    lobes meet exactly at a vertex is still crossing;
 *  - two non-adjacent edges of the SAME ring running along each other for
 *    more than `tolMm` (a ring doubling back over itself, a keyhole slit).
 *    Conservative: a keyhole traversed in opposite directions is weakly simple
 *    and the engines would agree on it, but a hand-drawn cutter that runs
 *    along itself is a drawing slip, and judging which side each run leaves on
 *    is not worth the risk of letting an engine-dependent case through.
 *
 * What is accepted (the engines agree, and the lab kit scores these fixtures
 * as valid input: `holes-touch-vertex`, `hole-touch-edge`, `spike`,
 * `near-collinear-spike-1e-9`):
 *  - a ring touching itself at a vertex without passing through (a weakly
 *    simple ring: winding numbers stay 0/1, so even-odd, nonzero and Positive
 *    fill give the same region);
 *  - a zero-width spike or fold-back (A -> B -> A'), removed before the test:
 *    it encloses no area under any fill rule;
 *  - repeated vertices (closer than `tolMm`), merged first;
 *  - holes touching each other or the outer ring at a vertex or along an edge;
 *  - near-degenerate contacts within `tolMm` (a vertex 1e-9 mm past an edge
 *    that comes back on the same side is a touch).
 *
 * Stored geometry (a saved region's outline and holes) has its arcs
 * tessellated at ARC_TOL_MM (1 mm sag), so a hole touching an arc on the true
 * curve lies up to that much outside the chord. Callers judging stored rings
 * pass `tolMm = ARC_TOL_MM` (regionBoolean `crossingOperands`, the draw-time
 * hole check); a freshly drawn straight-edged ring uses the default.
 *
 * Out of scope here (reported as follow-ups): a hole wholly outside its outer
 * ring, a hole nested inside another hole, overlapping pieces of a MultiPoly,
 * and self-crossing WALL outlines (wall/mesh.ts), which are a geometry bug
 * upstream of the boolean rather than user input.
 */

import { pointInPolygon } from './pointInPolygon';
import type { MultiPoly, Ring } from './polyTypes';
import type { Vec2 } from './vec2';

/** Contact tolerance (mm): two points closer than this are one point (draw.ts `samePoint`, vec2 `equals`). */
export const CROSSING_TOL_MM = 1e-6;

type P = readonly [number, number];

/** Tolerance for a set of rings: `tolMm`, raised to ~8 ulp of the largest coordinate. */
const tolFor = (rings: readonly (readonly P[])[], tolMm: number): number => {
  let m = 0;
  for (const r of rings) for (const p of r) m = Math.max(m, Math.abs(p[0]), Math.abs(p[1]));
  return Math.max(tolMm, 8 * Number.EPSILON * m);
};

/** Shift every ring by one origin so cross products do not cancel at survey offsets. */
const shifted = (rings: readonly (readonly P[])[]): Vec2[][] => {
  let ox = Infinity;
  let oy = Infinity;
  for (const r of rings) for (const p of r) {
    ox = Math.min(ox, p[0]);
    oy = Math.min(oy, p[1]);
  }
  if (!Number.isFinite(ox)) return rings.map(() => []);
  return rings.map((r) => r.map((p) => [p[0] - ox, p[1] - oy] as Vec2));
};

const near = (a: P, b: P, tol: number): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;

/** Distance from `p` to segment ab. */
const segDist = (p: P, a: P, b: P): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
};

/** Signed distance of `p` from the line through ab (positive on the left), as -1 / 0 / 1 within `tol`. */
const side = (a: P, b: P, p: P, tol: number): number => {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const d = ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / len;
  return Math.abs(d) <= tol ? 0 : Math.sign(d);
};

/** True when b is a fold-back between a and c: c returns along ab (a zero-width spike). */
const isFold = (a: P, b: P, c: P, tol: number): boolean => {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const vx = c[0] - b[0];
  const vy = c[1] - b[1];
  if (ux * vx + uy * vy >= 0) return false;
  const longer = Math.max(Math.hypot(ux, uy), Math.hypot(vx, vy));
  return Math.abs(ux * vy - uy * vx) / longer <= tol;
};

/** Merge repeated vertices (wrap included) and drop zero-width spikes until none remain. */
const cleanRing = (r: readonly P[], tol: number): Vec2[] => {
  let pts: Vec2[] = r.map((p) => [p[0], p[1]] as Vec2);
  for (;;) {
    const out: Vec2[] = [];
    for (const p of pts) if (!out.length || !near(out[out.length - 1], p, tol)) out.push(p);
    while (out.length > 1 && near(out[0], out[out.length - 1], tol)) out.pop();
    const n = out.length;
    if (n < 3) return out;
    let fold = -1;
    for (let i = 0; i < n && fold < 0; i++) if (isFold(out[(i + n - 1) % n], out[i], out[(i + 1) % n], tol)) fold = i;
    if (fold < 0) return out;
    out.splice(fold, 1);
    pts = out;
  }
};

/** CCW angle of `to - from`. */
const angle = (from: P, to: P): number => Math.atan2(to[1] - from[1], to[0] - from[0]);
const ccw = (from: number, to: number): number => {
  const d = to - from;
  return d < 0 ? d + 2 * Math.PI : d;
};

/**
 * Whether two passes through one point cross: pass A leaves along rays a1, a2 and
 * pass B along b1, b2 (angles). They cross when exactly one of B's rays lies in
 * the CCW sector from a1 to a2. A ray shared by both passes (an overlap) counts
 * as crossing (see the module note).
 */
const passesCross = (a1: number, a2: number, b1: number, b2: number): boolean => {
  const span = ccw(a1, a2);
  const e = 1e-12;
  const t1 = ccw(a1, b1);
  const t2 = ccw(a1, b2);
  for (const t of [t1, t2]) if (t < e || Math.abs(t - span) < e || t > 2 * Math.PI - e) return true;
  return t1 < span !== t2 < span;
};

interface Seg {
  a: Vec2;
  b: Vec2;
  i: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const segsOf = (r: Vec2[]): Seg[] =>
  r.map((a, i) => {
    const b = r[(i + 1) % r.length];
    return { a, b, i, x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]), y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]) };
  });

/** Every pair of segments whose boxes overlap within `tol` (sort and sweep on x). */
const boxPairs = (s: Seg[], tol: number, visit: (e: Seg, f: Seg) => boolean): boolean => {
  const order = [...s].sort((p, q) => p.x0 - q.x0);
  for (let i = 0; i < order.length; i++) {
    const e = order[i];
    for (let j = i + 1; j < order.length && order[j].x0 <= e.x1 + tol; j++) {
      const f = order[j];
      if (f.y0 > e.y1 + tol || e.y0 > f.y1 + tol) continue;
      if (visit(e, f)) return true;
    }
  }
  return false;
};

/**
 * True when an edit of a stored outline must be refused: it makes a ring cross
 * itself. An outline that crossed already (an older save) stays editable, so it
 * can be repaired a corner at a time.
 */
export const editCrossesItself = (before: readonly P[], after: readonly P[]): boolean =>
  ringCrossesItself(after) && !ringCrossesItself(before);

/**
 * True when the open ring crosses itself (see the module note for what counts).
 * A ring with fewer than 3 distinct vertices after cleaning encloses nothing and
 * is not crossing; the callers' own `< 3` / zero-area checks refuse it.
 */
export const ringCrossesItself = (ring: readonly P[], tolMm = CROSSING_TOL_MM): boolean => {
  const tol = tolFor([ring], tolMm);
  const r = cleanRing(shifted([ring])[0], tol);
  const n = r.length;
  if (n < 4) return false; // a triangle cannot cross itself
  const adjacent = (i: number, j: number): boolean => Math.abs(i - j) === 1 || Math.abs(i - j) === n - 1;

  // Vertex contacts found on the way: `k:i` = vertex k lies on edge i (not incident to k).
  const contacts = new Set<string>();
  const crossing = boxPairs(segsOf(r), tol, (e, f) => {
    if (adjacent(e.i, f.i)) return false;
    const s1 = side(e.a, e.b, f.a, tol);
    const s2 = side(e.a, e.b, f.b, tol);
    const s3 = side(f.a, f.b, e.a, tol);
    const s4 = side(f.a, f.b, e.b, tol);
    if (s1 * s2 < 0 && s3 * s4 < 0) return true; // transversal crossing
    if (s1 === 0 && s2 === 0) {
      // Collinear: an overlap longer than tol means the ring runs along itself.
      const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]);
      const ux = (e.b[0] - e.a[0]) / len;
      const uy = (e.b[1] - e.a[1]) / len;
      const ta = (f.a[0] - e.a[0]) * ux + (f.a[1] - e.a[1]) * uy;
      const tb = (f.b[0] - e.a[0]) * ux + (f.b[1] - e.a[1]) * uy;
      if (Math.min(len, Math.max(ta, tb)) - Math.max(0, Math.min(ta, tb)) > tol) return true;
    }
    // Vertex contacts (each vertex starts its own edge: vertex index = edge index).
    if (segDist(f.a, e.a, e.b) <= tol) contacts.add(`${f.i}:${e.i}`);
    if (segDist(f.b, e.a, e.b) <= tol) contacts.add(`${(f.i + 1) % n}:${e.i}`);
    if (segDist(e.a, f.a, f.b) <= tol) contacts.add(`${e.i}:${f.i}`);
    if (segDist(e.b, f.a, f.b) <= tol) contacts.add(`${(e.i + 1) % n}:${f.i}`);
    return false;
  });
  if (crossing) return true;

  for (const key of contacts) {
    const [k, i] = key.split(':').map(Number);
    const v = r[k];
    if (i === k || (i + 1) % n === k) continue;
    const a1 = angle(v, r[(k + n - 1) % n]);
    const a2 = angle(v, r[(k + 1) % n]);
    const i1 = (i + 1) % n;
    // The contact is on edge i: at one of its vertices, or in its interior.
    const m = near(v, r[i], tol) ? i : near(v, r[i1], tol) ? i1 : -1;
    const [b1, b2] =
      m >= 0 ? [angle(v, r[(m + n - 1) % n]), angle(v, r[(m + 1) % n])] : [angle(v, r[i]), angle(v, r[i1])];
    if (passesCross(a1, a2, b1, b2)) return true;
  }
  return false;
};

/**
 * True when ring `a` crosses ring `b` (two rings each assumed not to cross
 * itself): `a` has a stretch strictly inside `b` and another strictly outside.
 * Touching at a vertex or along an edge is not crossing. One direction suffices:
 * if `a` stays inside-or-on `b`, `b` cannot reach strictly inside `a`.
 */
export const ringsCross = (a: readonly P[], b: readonly P[], tolMm = CROSSING_TOL_MM): boolean => {
  const tol = tolFor([a, b], tolMm);
  const [ra, rb] = shifted([a, b]).map((r) => cleanRing(r, tol));
  if (ra.length < 3 || rb.length < 3) return false;
  const bx0 = Math.min(...rb.map((p) => p[0])) - tol;
  const bx1 = Math.max(...rb.map((p) => p[0])) + tol;
  const by0 = Math.min(...rb.map((p) => p[1])) - tol;
  const by1 = Math.max(...rb.map((p) => p[1])) + tol;
  const sb = segsOf(rb);
  let inside = false;
  let outside = false;
  const classify = (p: Vec2): void => {
    if (p[0] < bx0 || p[0] > bx1 || p[1] < by0 || p[1] > by1) {
      outside = true;
      return;
    }
    for (const s of sb) if (segDist(p, s.a, s.b) <= tol) return; // on b's boundary
    if (pointInPolygon(p, rb)) inside = true;
    else outside = true;
  };
  for (const e of segsOf(ra)) {
    const dx = e.b[0] - e.a[0];
    const dy = e.b[1] - e.a[1];
    const len = Math.hypot(dx, dy);
    // Split the edge where b touches or crosses it, then judge each stretch by its midpoint.
    const ts = [0, 1];
    if (!(e.x1 < bx0 || e.x0 > bx1 || e.y1 < by0 || e.y0 > by1)) {
      for (const f of sb) {
        for (const q of [f.a, f.b]) {
          if (segDist(q, e.a, e.b) <= tol) ts.push(((q[0] - e.a[0]) * dx + (q[1] - e.a[1]) * dy) / (len * len));
        }
        const den = dx * (f.b[1] - f.a[1]) - dy * (f.b[0] - f.a[0]);
        if (den !== 0) {
          const t = ((f.a[0] - e.a[0]) * (f.b[1] - f.a[1]) - (f.a[1] - e.a[1]) * (f.b[0] - f.a[0])) / den;
          const u = ((f.a[0] - e.a[0]) * dy - (f.a[1] - e.a[1]) * dx) / den;
          if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
        }
      }
    }
    ts.sort((p, q) => p - q);
    for (let j = 1; j < ts.length; j++) {
      if ((ts[j] - ts[j - 1]) * len <= tol) continue;
      const t = (ts[j] + ts[j - 1]) / 2;
      classify([e.a[0] + t * dx, e.a[1] + t * dy]);
      if (inside && outside) return true;
    }
  }
  return false;
};

/**
 * True when any piece of `region` has an outer or hole ring that crosses
 * itself, a hole that crosses its outer ring, or two holes that cross each
 * other. Pieces are not checked against each other (overlapping pieces are a
 * separate question, design `acceptsOverlappingPieces`).
 */
export const regionCrossesItself = (region: MultiPoly, tolMm = CROSSING_TOL_MM): boolean => {
  for (const piece of region) {
    const rings: Ring[] = [piece.outer, ...piece.holes];
    if (rings.some((r) => ringCrossesItself(r, tolMm))) return true;
    for (const h of piece.holes) if (ringsCross(h, piece.outer, tolMm)) return true;
    for (let i = 0; i < piece.holes.length; i++)
      for (let j = i + 1; j < piece.holes.length; j++) if (ringsCross(piece.holes[i], piece.holes[j], tolMm)) return true;
  }
  return false;
};
