/**
 * Plan layout of the turned stairs (builders 'quarter' and 'half', turn.ts):
 * the riser lines of every step and landing on the stair's two sides, as
 * points on two boundary polylines. Pure geometry in the stair frame of a
 * LEFT turn (x up the first flight from its bottom riser face, y across it,
 * centred; the second flight lies on +y). turn.ts mirrors y for a right turn.
 *
 * A riser line runs from its point on the INNER side (the side the stair turns
 * round) to its point on the OUTER side. Each point carries its distance along
 * its side (`u` inner, `v` outer, 0 at the bottom riser line), so the region
 * between two lines is the two lines plus the boundary corners whose distance
 * lies between theirs (`regionBetween`). Plan outline, plan-cut break, winder
 * treads and their bodies are all read from that one description.
 *
 * Pure core: imports only `../geometry/vec2`.
 */
import type { Vec2 } from '../geometry/vec2';

/** A side of the stair: a polyline with the distance along it at every vertex. */
export interface TurnSide {
  pts: Vec2[];
  /** Distance along the side at each vertex; 0 at the bottom riser line. The first and last segments run far past the stair. */
  at: number[];
}

/** A riser line: inner point, outer point and their distances along their sides. */
export interface TurnLine {
  P: Vec2;
  O: Vec2;
  u: number;
  v: number;
}

export type TurnKind = 'L' | 'U' | 'W';

export interface TurnLayout {
  kind: TurnKind;
  /** Flight width, going, riser height (mm). */
  W: number;
  g: number;
  rh: number;
  /** Risers in all. */
  N: number;
  /** Risers up to the turn: the first flight with the landing tread on top ('L', 'U'); the winders start past riser line n1 - 1 ('W'). */
  n1: number;
  inner: TurnSide;
  outer: TurnSide;
  /** N riser lines, bottom to top; line N - 1 is the arrival edge. Tread i lies between line i and line i + 1. */
  lines: TurnLine[];
  /** The tread that is the landing; null = no landing (winders). */
  landing: number | null;
  /** The stair's plan outline, counter-clockwise. */
  outline: Vec2[];
  /** The walking line for the arrow, from 0.4 going past the foot to 0.4 going short of the top. */
  walk: Vec2[];
  /** Length of the walking line from the bottom riser to the arrival edge (mm). */
  runLength: number;
  /** 'W': the tapered treads, first and last tread index; null otherwise. */
  winders: { first: number; last: number } | null;
  /** 'W': where the inner corner is (x of the first flight's inner side end); the flights' runs otherwise. */
  a1: number;
  a2: number;
  /** 'U': landing depth and the gap between the flights. */
  D: number;
  G: number;
}

/** How far the sides run past the stair at each end (mm): far enough for any offset or break line. */
const LEAD = 1e6;

const EPS = 1e-9;

/** A side through `pts` (the stair part), led in and out along its end segments. `at0` = distance at pts[0]. */
const sideOf = (pts: Vec2[], at0: number): TurnSide => {
  const dir = (a: Vec2, b: Vec2): Vec2 => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return l > EPS ? [(b[0] - a[0]) / l, (b[1] - a[1]) / l] : [1, 0];
  };
  const d0 = dir(pts[0], pts[1]);
  const n = pts.length;
  const d1 = dir(pts[n - 2], pts[n - 1]);
  const out: Vec2[] = [[pts[0][0] - LEAD * d0[0], pts[0][1] - LEAD * d0[1]], ...pts, [pts[n - 1][0] + LEAD * d1[0], pts[n - 1][1] + LEAD * d1[1]]];
  const at: number[] = [at0 - LEAD, at0];
  for (let i = 1; i < n; i++) at.push(at[at.length - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  at.push(at[at.length - 1] + LEAD);
  return { pts: out, at };
};

/** The point at distance `s` along a side. */
export const sidePoint = (side: TurnSide, s: number): Vec2 => {
  const { pts, at } = side;
  let k = 0;
  while (k < at.length - 2 && s > at[k + 1]) k++;
  const span = at[k + 1] - at[k];
  const t = span > EPS ? (s - at[k]) / span : 0;
  return [pts[k][0] + t * (pts[k + 1][0] - pts[k][0]), pts[k][1] + t * (pts[k + 1][1] - pts[k][1])];
};

/**
 * Where the ray from `from` along `dir` first meets a side: the point and its
 * distance along the side. null = it does not.
 */
export const sideHit = (side: TurnSide, from: Vec2, dir: Vec2): { pt: Vec2; s: number } | null => {
  let best: { t: number; pt: Vec2; s: number } | null = null;
  const { pts, at } = side;
  for (let k = 0; k + 1 < pts.length; k++) {
    const a = pts[k];
    const ex = pts[k + 1][0] - a[0];
    const ey = pts[k + 1][1] - a[1];
    const den = dir[0] * ey - dir[1] * ex;
    if (Math.abs(den) < EPS) continue;
    const t = ((a[0] - from[0]) * ey - (a[1] - from[1]) * ex) / den;
    const w = ((a[0] - from[0]) * dir[1] - (a[1] - from[1]) * dir[0]) / den;
    if (t <= EPS || w < -1e-12 || w > 1 + 1e-12) continue;
    if (!best || t < best.t) {
      const pt: Vec2 = [from[0] + t * dir[0], from[1] + t * dir[1]];
      best = { t, pt, s: at[k] + w * (at[k + 1] - at[k]) };
    }
  }
  return best ? { pt: best.pt, s: best.s } : null;
};

/** The riser line at distances u (inner) and v (outer). */
export const lineAt = (l: Pick<TurnLayout, 'inner' | 'outer'>, u: number, v: number): TurnLine => ({
  P: sidePoint(l.inner, u),
  O: sidePoint(l.outer, v),
  u,
  v,
});

const dedupe = (ring: Vec2[]): Vec2[] => {
  const out: Vec2[] = [];
  for (const p of ring) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-7) out.push(p);
  }
  while (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-7) out.pop();
  return out;
};

/** Twice the signed area of a ring (positive = counter-clockwise). */
export const ringArea2 = (ring: Vec2[]): number => {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return s;
};

/**
 * The plan region between riser line `a` and a later line `b`, counter-
 * clockwise: a's inner point, a's outer point, the outer corners between them,
 * b's outer point, b's inner point, the inner corners between them. Points that
 * coincide are given once (the landing of an L stair has one inner point).
 */
export const regionBetween = (l: Pick<TurnLayout, 'inner' | 'outer'>, a: TurnLine, b: TurnLine): Vec2[] => {
  const ring: Vec2[] = [a.P, a.O];
  const { outer, inner } = l;
  for (let k = 0; k < outer.pts.length; k++) if (outer.at[k] > a.v + 1e-7 && outer.at[k] < b.v - 1e-7) ring.push(outer.pts[k]);
  ring.push(b.O, b.P);
  for (let k = inner.pts.length - 1; k >= 0; k--) if (inner.at[k] < b.u - 1e-7 && inner.at[k] > a.u + 1e-7) ring.push(inner.pts[k]);
  return dedupe(ring);
};

/** The walking line of a winder stair at `d` from its inner side: straight, a quarter circle round the inner corner, straight. */
export const winderPath = (a1: number, W: number, d: number, from: number, to: number): Vec2[] => {
  const cx = a1;
  const cy = W / 2;
  const A = (Math.PI / 2) * d;
  const at = (s: number): Vec2 => {
    if (s <= a1) return [s, cy - d];
    if (s >= a1 + A) return [cx + d, cy + (s - a1 - A)];
    const th = (s - a1) / d;
    return [cx + d * Math.sin(th), cy - d * Math.cos(th)];
  };
  const ss = [from, to];
  const ARC = 90;
  for (let k = 0; k <= ARC; k++) ss.push(a1 + (A * k) / ARC);
  return [...new Set(ss.filter((s) => s >= from - EPS && s <= to + EPS))].sort((p, q) => p - q).map(at);
};

/** The landing stairs: an L (quarter turn, square landing) or a U (half turn, landing `D` deep across both flights and the gap `G`). */
export const landingLayout = (kind: 'L' | 'U', W: number, g: number, rh: number, N: number, n1: number, D: number, G: number): TurnLayout => {
  const h = W / 2;
  const n2 = N - n1;
  const run1 = (n1 - 1) * g;
  const run2 = (n2 - 1) * g;
  const lines: TurnLine[] = [];
  let inner: TurnSide;
  let outer: TurnSide;
  let outline: Vec2[];
  let walk: Vec2[];
  let runLength: number;
  for (let i = 0; i < n1; i++) lines.push({ P: [i * g, h], O: [i * g, -h], u: i * g, v: i * g });
  if (kind === 'L') {
    inner = sideOf([[0, h], [run1, h], [run1, h + run2]], 0);
    outer = sideOf([[0, -h], [run1 + W, -h], [run1 + W, h + run2]], 0);
    for (let j = 0; j < n2; j++) {
      const y = h + j * g;
      lines.push({ P: [run1, y], O: [run1 + W, y], u: run1 + j * g, v: run1 + 2 * W + j * g });
    }
    outline = [[0, -h], [run1 + W, -h], [run1 + W, h + run2], [run1, h + run2], [run1, h], [0, h]];
    walk = [[0.4 * g, 0], [run1 + h, 0], [run1 + h, h + run2 - 0.4 * g]];
    runLength = run1 + W + run2;
  } else {
    const far = 3 * h + G;
    inner = sideOf([[0, h], [run1, h], [run1, h + G], [run1 - run2, h + G]], 0);
    outer = sideOf([[0, -h], [run1 + D, -h], [run1 + D, far], [run1 - run2, far]], 0);
    for (let j = 0; j < n2; j++) {
      const x = run1 - j * g;
      lines.push({ P: [x, h + G], O: [x, far], u: run1 + G + j * g, v: run1 + 2 * D + 2 * W + G + j * g });
    }
    outline = [[0, -h], [run1 + D, -h], [run1 + D, far], [run1 - run2, far], [run1 - run2, h + G], [run1, h + G], [run1, h], [0, h]];
    walk = [[0.4 * g, 0], [run1 + D / 2, 0], [run1 + D / 2, W + G], [run1 - run2 + 0.4 * g, W + G]];
    runLength = run1 + D + W + G + run2;
  }
  return {
    kind,
    W,
    g,
    rh,
    N,
    n1,
    inner,
    outer,
    lines,
    landing: n1 - 1,
    outline: dedupe(outline),
    walk,
    runLength,
    winders: null,
    a1: run1,
    a2: run2,
    D: kind === 'L' ? W : D,
    G: kind === 'L' ? 0 : G,
  };
};

/** The going a quarter turn of winders takes on the centre line (mm): a quarter circle of half the width. */
export const winderTurnLength = (W: number): number => (Math.PI * W) / 4;

/**
 * Balanced winders in place of an L stair's landing. Every tread has the going
 * `g` on the centre line, which runs straight, round a quarter circle of half
 * the width about the inner corner and straight again. The `k` tapered treads
 * are spread over the turn and past it: their inner ends are evenly spaced
 * along the inner side between the two square riser lines that bound them, and
 * each riser line runs from its inner end through its point on the centre line
 * to the outer side. Riser line n1 - 1 is where the first flight's inner side
 * meets the turn (a1 = (n1 - 1) x going). null = the turn does not fit.
 */
export const winderLayout = (W: number, g: number, rh: number, N: number, n1: number, k: number): TurnLayout | null => {
  const h = W / 2;
  const L = (N - 1) * g;
  const A = winderTurnLength(W);
  const a1 = (n1 - 1) * g;
  const a2 = L - a1 - A;
  if (a1 < -EPS || a2 < -EPS) return null;
  const inner = sideOf([[0, h], [a1, h], [a1, h + Math.max(a2, 0)]], 0);
  const outer = sideOf([[0, -h], [a1 + W, -h], [a1 + W, h + Math.max(a2, 0)]], 0);
  const centre = (s: number): Vec2 => {
    if (s <= a1) return [s, 0];
    if (s >= a1 + A) return [a1 + h, h + (s - a1 - A)];
    const th = (s - a1) / h;
    return [a1 + h * Math.sin(th), h - h * Math.cos(th)];
  };
  // The square riser lines either side of the turn, then the zone widened to k treads.
  const iA0 = Math.min(n1 - 1, N - 1);
  const iB0 = Math.min(N - 1, Math.ceil((a1 + A) / g - 1e-9));
  const extra = Math.max(0, k - (iB0 - iA0));
  let iA = Math.max(0, iA0 - Math.floor(extra / 2));
  let iB = Math.min(N - 1, iB0 + (extra - (iA0 - iA)));
  iA = Math.max(0, Math.min(iA, iB - k));
  if (iB <= iA) iB = Math.min(N - 1, iA + 1);
  const squareU = (s: number): number => (s <= a1 ? s : a1 + (s - a1 - A));
  const uA = squareU(iA * g);
  const uB = squareU(iB * g);
  const lines: TurnLine[] = [];
  for (let i = 0; i < N; i++) {
    const s = i * g;
    if (i <= iA || i >= iB) {
      if (s <= a1 + EPS) lines.push({ P: [s, h], O: [s, -h], u: s, v: s });
      else {
        const t = s - a1 - A;
        lines.push({ P: [a1, h + t], O: [a1 + W, h + t], u: a1 + t, v: a1 + 2 * W + t });
      }
      continue;
    }
    const u = uA + ((uB - uA) * (i - iA)) / (iB - iA);
    const P = sidePoint(inner, u);
    const Q = centre(s);
    const hit = sideHit(outer, Q, [Q[0] - P[0], Q[1] - P[1]]);
    if (!hit) return null;
    lines.push({ P, O: hit.pt, u, v: hit.s });
  }
  const top = h + Math.max(a2, 0);
  const outline: Vec2[] = dedupe([[0, -h], [a1 + W, -h], [a1 + W, top], [a1, top], [a1, h], [0, h]]);
  const walk = winderPath(a1, W, h, 0.4 * g, L - 0.4 * g);
  return {
    kind: 'W',
    W,
    g,
    rh,
    N,
    n1,
    inner,
    outer,
    lines,
    landing: null,
    outline,
    walk,
    runLength: L,
    winders: { first: iA, last: iB - 1 },
    a1,
    a2: Math.max(a2, 0),
    D: 0,
    G: 0,
  };
};

/**
 * Where a riser line meets a walking line (a polyline): its distance along
 * that line. null = it does not.
 */
const crossAlong = (path: Vec2[], a: Vec2, b: Vec2): number | null => {
  let acc = 0;
  for (let k = 0; k + 1 < path.length; k++) {
    const p = path[k];
    const q = path[k + 1];
    const ex = q[0] - p[0];
    const ey = q[1] - p[1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const den = dx * ey - dy * ex;
    const len = Math.hypot(ex, ey);
    if (Math.abs(den) > EPS) {
      const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / den;
      const w = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / den;
      if (t >= -1e-9 && t <= 1 + 1e-9 && w >= -1e-9 && w <= 1 + 1e-9) return acc + w * len;
    }
    acc += len;
  }
  return null;
};

/**
 * The walking line `d` from the inner side of a winder stair, led past both
 * ends. Up to the centre line it keeps `d` from the inner side, a quarter
 * circle round the inner corner. Past the centre it keeps `W - d` from the
 * outer side, which turns at a square corner.
 */
export const measureLine = (l: Pick<TurnLayout, 'a1' | 'a2' | 'W' | 'runLength'>, d: number): Vec2[] => {
  if (d <= l.W / 2 + EPS) return winderPath(l.a1, l.W, d, -l.W, l.runLength + l.W);
  const y = l.W / 2 - d;
  const x = l.a1 + d;
  return [[-l.W, y], [x, y], [x, l.W / 2 + l.a2 + l.W]];
};

/**
 * The going of every tread of a winder stair on a walking line `d` from the
 * inner side (`measureLine`): the distance along that line between its two
 * riser lines. One entry per tread (N - 1); null where a riser line misses it.
 */
export const goingsAt = (l: TurnLayout, d: number): (number | null)[] => {
  const path = measureLine(l, d);
  const at = l.lines.map((ln) => crossAlong(path, ln.P, ln.O));
  const out: (number | null)[] = [];
  for (let i = 0; i + 1 < at.length; i++) {
    const p = at[i];
    const q = at[i + 1];
    out.push(p === null || q === null ? null : q - p);
  }
  return out;
};

/**
 * A ring grown outward by `grow[k]` on edge k (edge k runs from ring[k] to
 * ring[k + 1]); counter-clockwise ring. Each vertex moves to where its two
 * grown edges meet (straight on when they are parallel).
 */
export const growRing = (ring: Vec2[], grow: number[]): Vec2[] => {
  const n = ring.length;
  const line = (k: number): { p: Vec2; d: Vec2 } => {
    const a = ring[k];
    const b = ring[(k + 1) % n];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const d: Vec2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    // Outward of a counter-clockwise ring: right of the edge.
    const o: Vec2 = [d[1], -d[0]];
    return { p: [a[0] + o[0] * grow[k], a[1] + o[1] * grow[k]], d };
  };
  const out: Vec2[] = [];
  for (let k = 0; k < n; k++) {
    const e0 = line((k - 1 + n) % n);
    const e1 = line(k);
    const den = e0.d[0] * e1.d[1] - e0.d[1] * e1.d[0];
    if (Math.abs(den) < 1e-9) {
      out.push([ring[k][0] + e1.d[1] * grow[k], ring[k][1] - e1.d[0] * grow[k]]);
      continue;
    }
    const t = ((e1.p[0] - e0.p[0]) * e1.d[1] - (e1.p[1] - e0.p[1]) * e1.d[0]) / den;
    out.push([e0.p[0] + t * e0.d[0], e0.p[1] + t * e0.d[1]]);
  }
  return out;
};
