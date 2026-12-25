/**
 * What hides a line in a section drawing, worked out exactly: the runs of a
 * segment inside a filled shape, behind a triangle or under a cut body, each
 * as shares of the segment. Pure: section frame (h, v), no three.js.
 */
import type { Vec2 } from '../geometry/vec2';
import type { OccluderIndex } from './sectionOccluders';

export type Run = [number, number];
/** [hMin, vMin, hMax, vMax]. */
export type CoverBox = [number, number, number, number];

/** Tests of a line against a shape or a triangle made so far (tests, probes). */
export const lineCoverStats = { tests: 0 };

/**
 * Filled rings (even-odd), their sides listed by column of h, so a short line
 * meets only the sides over it. Side n runs from (e[4n], e[4n+1]) to
 * (e[4n+2], e[4n+3]); column c lists items[start[c] .. start[c + 1]].
 */
export interface RingCover {
  box: CoverBox;
  e: Float64Array;
  size: number;
  n: number;
  start: Int32Array;
  items: Int32Array;
}

const SIDES_PER_COLUMN = 4;
const MAX_COLUMNS = 512;

export const boxOfPoints = (pts: readonly Vec2[], box: CoverBox = [Infinity, Infinity, -Infinity, -Infinity]): CoverBox => {
  for (const [h, v] of pts) {
    if (h < box[0]) box[0] = h;
    if (v < box[1]) box[1] = v;
    if (h > box[2]) box[2] = h;
    if (v > box[3]) box[3] = v;
  }
  return box;
};

export const boxesMeet = (a: CoverBox, b: CoverBox): boolean => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** How a box lies to the rings: all of it inside, all of it outside, or met by a side (or near enough to one). */
export const boxInRings = (c: RingCover, at: CoverBox): 'in' | 'out' | 'met' => {
  const { box, e, start, items } = c;
  if (at[2] < box[0] || at[0] > box[2] || at[3] < box[1] || at[1] > box[3]) return 'out';
  lineCoverStats.tests++;
  const last = columnOf(c, at[2]);
  for (let col = columnOf(c, at[0]); col <= last; col++)
    for (let i = start[col]; i < start[col + 1]; i++) {
      const s = items[i] * 4;
      const [h0, v0, h1, v1] = [e[s], e[s + 1], e[s + 2], e[s + 3]];
      if ((h0 >= at[0] || h1 >= at[0]) && (h0 <= at[2] || h1 <= at[2]) && (v0 >= at[1] || v1 >= at[1]) && (v0 <= at[3] || v1 <= at[3])) return 'met';
    }
  return insideRings(c, (at[0] + at[2]) / 2, (at[1] + at[3]) / 2) ? 'in' : 'out';
};

export const ringCover = (rings: readonly (readonly Vec2[])[]): RingCover => {
  let sides = 0;
  for (const r of rings) sides += r.length;
  const box = boxOfPoints(rings[0]);
  const e = new Float64Array(sides * 4);
  let k = 0;
  for (const r of rings)
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      e[k++] = r[j][0];
      e[k++] = r[j][1];
      e[k++] = r[i][0];
      e[k++] = r[i][1];
    }
  const n = Math.min(MAX_COLUMNS, Math.max(1, Math.ceil(sides / SIDES_PER_COLUMN)));
  const size = Math.max((box[2] - box[0]) / n, 1e-9);
  const col = (h: number): number => Math.min(n - 1, Math.max(0, Math.floor((h - box[0]) / size)));
  const start = new Int32Array(n + 1);
  for (let s = 0; s < sides; s++) {
    const [c0, c1] = [col(Math.min(e[s * 4], e[s * 4 + 2])), col(Math.max(e[s * 4], e[s * 4 + 2]))];
    for (let c = c0; c <= c1; c++) start[c + 1]++;
  }
  for (let c = 0; c < n; c++) start[c + 1] += start[c];
  const items = new Int32Array(start[n]);
  const fill = start.slice(0, n);
  for (let s = 0; s < sides; s++) {
    const [c0, c1] = [col(Math.min(e[s * 4], e[s * 4 + 2])), col(Math.max(e[s * 4], e[s * 4 + 2]))];
    for (let c = c0; c <= c1; c++) items[fill[c]++] = s;
  }
  return { box, e, size, n, start, items };
};

const columnOf = (c: RingCover, h: number): number => Math.min(c.n - 1, Math.max(0, Math.floor((h - c.box[0]) / c.size)));

/** Whether (h, v) is inside the rings: the sides above it, counted. */
const insideRings = (c: RingCover, h: number, v: number): boolean => {
  const { box, e, start, items } = c;
  if (h < box[0] || h > box[2] || v < box[1] || v > box[3]) return false;
  const at = columnOf(c, h);
  let inside = false;
  for (let i = start[at]; i < start[at + 1]; i++) {
    const s = items[i] * 4;
    if (e[s] > h !== e[s + 2] > h && v < e[s + 1] + ((h - e[s]) / (e[s + 2] - e[s])) * (e[s + 3] - e[s + 1])) inside = !inside;
  }
  return inside;
};

const cuts: number[] = [];

/** Adds the runs of a→b inside the rings to `out`; true when they hide all of it. */
export const ringRuns = (c: RingCover, a: Vec2, b: Vec2, out: Run[]): boolean => {
  const { box, e, start, items } = c;
  const ax = a[0];
  const ay = a[1];
  const dx = b[0] - ax;
  const dy = b[1] - ay;
  const lo = dx < 0 ? b[0] : ax;
  const hi = dx < 0 ? ax : b[0];
  if (hi < box[0] || lo > box[2] || Math.max(ay, b[1]) < box[1] || Math.min(ay, b[1]) > box[3]) return false;
  lineCoverStats.tests++;
  cuts.length = 0;
  const last = columnOf(c, hi);
  for (let at = columnOf(c, lo); at <= last; at++)
    for (let i = start[at]; i < start[at + 1]; i++) {
      const s = items[i] * 4;
      const ex = e[s + 2] - e[s];
      const ey = e[s + 3] - e[s + 1];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const qx = e[s] - ax;
      const qy = e[s + 1] - ay;
      // Compared before dividing: most sides are not met.
      const t = den > 0 ? qx * ey - qy * ex : qy * ex - qx * ey;
      const size = den > 0 ? den : -den;
      if (!(t > 0 && t < size)) continue;
      const u = den > 0 ? qx * dy - qy * dx : qy * dx - qx * dy;
      if (u >= 0 && u <= size) cuts.push(t / size);
    }
  if (cuts.length === 0) {
    if (!insideRings(c, ax + dx / 2, ay + dy / 2)) return false;
    out.push([0, 1]);
    return true;
  }
  if (cuts.length > 1) cuts.sort((p, q) => p - q);
  cuts.push(1);
  let from = 0;
  for (let i = 0; i < cuts.length; i++) {
    const to = cuts[i];
    if (to - from < 1e-12) continue;
    const m = (from + to) / 2;
    if (insideRings(c, ax + m * dx, ay + m * dy)) out.push([from, to]);
    from = to;
  }
  return false;
};

/** The underside of what the plane cuts, as its sides by h: [h0, v0, h1, v1] with h0 < h1. */
export const roofSides = (rings: readonly (readonly Vec2[])[]): [number, number, number, number][] =>
  rings.flatMap((r) =>
    r.flatMap((q, i): [number, number, number, number][] => {
      const p = r[(i + r.length - 1) % r.length];
      return p[0] === q[0] ? [] : p[0] < q[0] ? [[p[0], p[1], q[0], q[1]]] : [[q[0], q[1], p[0], p[1]]];
    }),
  );

/** Adds the runs of a→b that lie under one of the sides (something cut stands over them). */
export const underRuns = (sides: readonly [number, number, number, number][], a: Vec2, b: Vec2, out: Run[]): void => {
  const dx = b[0] - a[0];
  for (const [h0, v0, h1, v1] of sides) {
    let t0 = 0;
    let t1 = 1;
    if (Math.abs(dx) < 1e-9) {
      if (a[0] < h0 || a[0] > h1) continue;
    } else {
      const [p, q] = [(h0 - a[0]) / dx, (h1 - a[0]) / dx];
      t0 = Math.max(0, Math.min(p, q));
      t1 = Math.min(1, Math.max(p, q));
      if (t0 >= t1) continue;
    }
    // How far the side is over the line at both ends of the shared run.
    const over = (t: number): number => v0 + ((a[0] + t * dx - h0) / (h1 - h0)) * (v1 - v0) - (a[1] + t * (b[1] - a[1]));
    const [f0, f1] = [over(t0), over(t1)];
    if (f0 <= 0 && f1 <= 0) continue;
    const t = t0 + (f0 / (f0 - f1)) * (t1 - t0);
    if (f0 <= 0) t0 = t;
    else if (f1 <= 0) t1 = t;
    if (t1 > t0) out.push([t0, t1]);
  }
};

/** The run of a→b inside the part of triangle `t` nearer than depth `w`; null for none. */
export const triangleRun = (X: OccluderIndex, t: number, a: Vec2, b: Vec2, w: number): Run | null => {
  lineCoverStats.tests++;
  const k = t * 3;
  const ring: Vec2[] = [];
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    const di = X.tw[k + i] - w;
    const dj = X.tw[k + j] - w;
    if (di < 0) ring.push([X.th[k + i], X.tv[k + i]]);
    if (di < 0 !== dj < 0) {
      const s = di / (di - dj);
      ring.push([X.th[k + i] + s * (X.th[k + j] - X.th[k + i]), X.tv[k + i] + s * (X.tv[k + j] - X.tv[k + i])]);
    }
  }
  if (ring.length < 3) return null;
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  if (Math.abs(area) < 1e-3) return null; // seen on edge
  const turn = area > 0 ? 1 : -1;
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const ex = ring[i][0] - ring[j][0];
    const ey = ring[i][1] - ring[j][1];
    // Inside is to the left of each side (counter-clockwise).
    const at = turn * (ex * (a[1] - ring[j][1]) - ey * (a[0] - ring[j][0]));
    const step = turn * (ex * dy - ey * dx);
    if (Math.abs(step) < 1e-12) {
      if (at <= 0) return null;
      continue;
    }
    const u = -at / step;
    if (step > 0) t0 = Math.max(t0, u);
    else t1 = Math.min(t1, u);
    if (t0 >= t1) return null;
  }
  return [t0, t1];
};

/** Shorter pieces (mm) are dropped. */
const MIN_PIECE = 2;

/** What is left of a→b after the covered runs, pieces that touch kept as one. */
export const uncovered = (a: Vec2, b: Vec2, runs: Run[]): Run[] => {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (runs.length === 0) return len > 0 ? [[0, 1]] : [];
  runs.sort((p, q) => p[0] - q[0]);
  const gap = MIN_PIECE / (len || 1);
  const out: Run[] = [];
  let at = 0;
  for (const [s, e] of runs) {
    if (s - at > gap) out.push([at, s]);
    at = Math.max(at, e);
  }
  if (1 - at > gap) out.push([at, 1]);
  return out;
};

export const pieceOf = (a: Vec2, b: Vec2, [s, e]: Run): [Vec2, Vec2] => [
  s <= 0 ? a : [a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1])],
  e >= 1 ? b : [a[0] + e * (b[0] - a[0]), a[1] + e * (b[1] - a[1])],
];
