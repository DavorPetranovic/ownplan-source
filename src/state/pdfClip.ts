/**
 * Clipping and ring geometry for vector PDF underlays (`pdfVector.ts`): clip
 * paths (W / W*) as rectangles or polygons under their fill rule, strokes cut
 * to them, fills intersected with them, and the thin-ring test for fills.
 * Output units (paper mm) throughout.
 */
import { polyBool } from '@core/blocks/polygon-boolean-2d';
import type { MultiPoly } from '@core/geometry/polyTypes';
import type { Vec2 } from './dxf/prepareDxf';

/** A clip keeps what lies within this of it (output units): edge hairlines a few hundredths of a mm outside stay. */
const CLIP_GROW = 0.05;
/** A filled ring whose area / perimeter is below this (thinner than about 0.005 mm) paints nothing. */
const SLIVER_RATIO = 0.0025;
/** Most rings a fill or a clip may have for an exact region boolean; past it the fill's outline is cut instead. */
const MAX_BOOL_RINGS = 200;

/** [x0, y0, x1, y1]. */
export type Box = [number, number, number, number];

/** A clipping path in output units, with what the cuts need built once. */
export interface Clip {
  /** Closed rings. */
  rings: Vec2[][];
  evenOdd: boolean;
  /** Bounding box, grown by CLIP_GROW. */
  bbox: Box;
  /** Set when the clip is axis-aligned rectangles (grown by CLIP_GROW; `rawRects` as drawn). */
  rects: Box[] | null;
  rawRects: Box[] | null;
  /** Edges as x0, y0, x1, y1 quadruples. */
  edges: Float64Array;
  /** The region for fill booleans, built on first use (null: not representable). */
  region?: MultiPoly | null;
}

const boxOf = (pts: Vec2[]): Box => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
};
export const boxesOf = (rings: Vec2[][]): Box => {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rings) {
    const o = boxOf(r);
    b[0] = Math.min(b[0], o[0]);
    b[1] = Math.min(b[1], o[1]);
    b[2] = Math.max(b[2], o[2]);
    b[3] = Math.max(b[3], o[3]);
  }
  return b;
};
const grow = (b: Box, d: number): Box => [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
const boxesMeet = (a: Box, b: Box): boolean => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const boxWithin = (a: Box, b: Box): boolean => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];
export const inBox = (p: Vec2, b: Box): boolean => p[0] >= b[0] && p[1] >= b[1] && p[0] <= b[2] && p[1] <= b[3];

/** A chain closed back to its start. */
export const closedRing = (c: Vec2[]): Vec2[] => {
  const f = c[0];
  const l = c[c.length - 1];
  return f[0] === l[0] && f[1] === l[1] ? c : [...c, [f[0], f[1]]];
};

/** A closed ring's box when it is an axis-aligned rectangle (4 corners), else null. */
export const rectOf = (r: Vec2[]): Box | null => {
  if (r.length !== 5) return null;
  const b = boxOf(r);
  const e = 1e-6 * Math.max(1, b[2] - b[0], b[3] - b[1]);
  const near = (v: number, a: number) => Math.abs(v - a) <= e;
  for (let i = 0; i < 4; i++) {
    const p = r[i];
    const q = r[i + 1];
    if (!(near(p[0], b[0]) || near(p[0], b[2])) || !(near(p[1], b[1]) || near(p[1], b[3]))) return null;
    if (!near(p[0], q[0]) && !near(p[1], q[1])) return null; // a diagonal
  }
  return b;
};

/** Twice the signed area of a closed ring (CCW positive). */
const signedArea2 = (r: Vec2[]): number => {
  let s = 0;
  for (let i = 1; i < r.length; i++) s += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1];
  return s;
};
const perimeterOf = (r: Vec2[]): number => {
  let s = 0;
  for (let i = 1; i < r.length; i++) s += Math.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]);
  return s;
};

/**
 * Whether a closed ring is thin all along: the middle of every edge lies within
 * `d` of another edge (the far side of a strip, or the neighbour at a sharp
 * end). A ring with a thick part (a body behind a ragged outline) fails at that
 * part's edges. Rings past 1024 edges count as not thin.
 */
const thinAllAlong = (r: Vec2[], d: number): boolean => {
  const n = r.length - 1;
  if (n > 1024) return false;
  const d2 = d * d;
  for (let i = 0; i < n; i++) {
    const mx = (r[i][0] + r[i + 1][0]) / 2;
    const my = (r[i][1] + r[i + 1][1]) / 2;
    let near = false;
    for (let j = 0; j < n && !near; j++) {
      if (j === i) continue;
      const a = r[j];
      const dx = r[j + 1][0] - a[0];
      const dy = r[j + 1][1] - a[1];
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((mx - a[0]) * dx + (my - a[1]) * dy) / l2)) : 0;
      const qx = a[0] + dx * t - mx;
      const qy = a[1] + dy * t - my;
      near = qx * qx + qy * qy <= d2;
    }
    if (!near) return false;
  }
  return true;
};

/** A filled ring too thin to paint anything: area / perimeter under SLIVER_RATIO, and thin all along (4 · SLIVER_RATIO). */
export const isSliver = (r: Vec2[]): boolean => Math.abs(signedArea2(r)) / 2 < SLIVER_RATIO * perimeterOf(r) && thinAllAlong(r, 4 * SLIVER_RATIO);

/** A clip from a path's chains (rings closed implicitly, as PDF does). */
export const makeClip = (chains: Vec2[][], evenOdd: boolean): Clip => {
  const rings = chains.map(closedRing);
  let n = 0;
  for (const r of rings) n += r.length - 1;
  const edges = new Float64Array(n * 4);
  let k = 0;
  for (const r of rings)
    for (let i = 1; i < r.length; i++) {
      edges[k++] = r[i - 1][0];
      edges[k++] = r[i - 1][1];
      edges[k++] = r[i][0];
      edges[k++] = r[i][1];
    }
  let rawRects: Box[] | null = rings.map(rectOf).every((b) => b) ? (rings.map(rectOf) as Box[]) : null;
  // Rectangles that overlap under even-odd cancel: leave those to the polygon test.
  if (rawRects && evenOdd && rawRects.length > 1) {
    if (rawRects.length > 64) rawRects = null;
    else
      outer: for (let i = 0; i < rawRects.length; i++)
        for (let j = i + 1; j < rawRects.length; j++) {
          const a = rawRects[i];
          const b = rawRects[j];
          if (a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]) {
            rawRects = null;
            break outer;
          }
        }
  }
  return {
    rings,
    evenOdd,
    bbox: rings.length ? grow(boxesOf(rings), CLIP_GROW) : [Infinity, Infinity, -Infinity, -Infinity],
    rects: rawRects ? rawRects.map((b) => grow(b, CLIP_GROW)) : null,
    rawRects,
    edges,
  };
};

/**
 * A rectangle [x0, y0, x1, y1] through an affine m ([a, b, c, d, e, f], pdf.js
 * order) as a clip: a form's or group's BBox. A rectangle clip when the
 * transform keeps it axis-aligned, a polygon clip when it turns it.
 */
export const boxClip = (b: ArrayLike<number>, m: ArrayLike<number>): Clip => {
  const at = (x: number, y: number): Vec2 => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  return makeClip([[at(b[0], b[1]), at(b[2], b[1]), at(b[2], b[3]), at(b[0], b[3])]], false);
};

/** Whether a point is inside a clip (its fill rule), or within CLIP_GROW of its outline. */
export const insideClip = (c: Clip, p: Vec2): boolean => {
  if (!inBox(p, c.bbox)) return false;
  if (c.rects) return c.rects.some((r) => inBox(p, r));
  const [x, y] = p;
  const e = c.edges;
  let wn = 0;
  for (let i = 0; i < e.length; i += 4) {
    const x0 = e[i];
    const y0 = e[i + 1];
    const x1 = e[i + 2];
    const y1 = e[i + 3];
    if (y0 <= y) {
      if (y1 > y && (x1 - x0) * (y - y0) - (x - x0) * (y1 - y0) > 0) wn++;
    } else if (y1 <= y && (x1 - x0) * (y - y0) - (x - x0) * (y1 - y0) < 0) wn--;
  }
  if (c.evenOdd ? wn & 1 : wn !== 0) return true;
  // Near the outline.
  const g2 = CLIP_GROW * CLIP_GROW;
  for (let i = 0; i < e.length; i += 4) {
    const x0 = e[i];
    const y0 = e[i + 1];
    const dx = e[i + 2] - x0;
    const dy = e[i + 3] - y0;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / l2)) : 0;
    const qx = x0 + dx * t - x;
    const qy = y0 + dy * t - y;
    if (qx * qx + qy * qy <= g2) return true;
  }
  return false;
};

/** Sorted, merged parameter intervals (zero-length ones dropped). */
const mergeIntervals = (iv: [number, number][]): [number, number][] => {
  if (iv.length < 2) return iv.filter(([a, b]) => b > a);
  iv.sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  for (const [a, b] of iv) {
    if (!(b > a)) continue;
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
};

/** The parts of segment a-b inside a clip, as parameter intervals. */
const segmentIntervals = (c: Clip, a: Vec2, b: Vec2): [number, number][] => {
  if (a[0] === b[0] && a[1] === b[1]) return insideClip(c, a) ? [[0, 1]] : [];
  const sb: Box = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  if (!boxesMeet(sb, c.bbox)) return [];
  if (c.rects) {
    const iv: [number, number][] = [];
    for (const r of c.rects) {
      const t = clipSegment(a, b, r[0], r[1], r[2], r[3]);
      if (t) iv.push(t);
    }
    return mergeIntervals(iv);
  }
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const ts = [0, 1];
  const e = c.edges;
  for (let i = 0; i < e.length; i += 4) {
    const px = e[i];
    const py = e[i + 1];
    const ex = e[i + 2] - px;
    const ey = e[i + 3] - py;
    if (Math.max(px, px + ex) < sb[0] || Math.min(px, px + ex) > sb[2] || Math.max(py, py + ey) < sb[1] || Math.min(py, py + ey) > sb[3]) continue;
    const den = dx * ey - dy * ex;
    if (den === 0) continue; // parallel: the midpoint tests settle it
    const wx = px - a[0];
    const wy = py - a[1];
    const t = (wx * ey - wy * ex) / den;
    const u = (wx * dy - wy * dx) / den;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
  }
  ts.sort((p, q) => p - q);
  const iv: [number, number][] = [];
  for (let i = 1; i < ts.length; i++) {
    const t0 = ts[i - 1];
    const t1 = ts[i];
    if (!(t1 - t0 > 1e-12)) continue;
    const m = (t0 + t1) / 2;
    if (insideClip(c, [a[0] + dx * m, a[1] + dy * m])) iv.push([t0, t1]);
  }
  return mergeIntervals(iv);
};

/** A chain cut to the parts `keep` returns for each segment (parameter intervals, sorted). */
export const cutChain = (pl: Vec2[], keep: (a: Vec2, b: Vec2) => [number, number][], out: Vec2[][]): void => {
  let run: Vec2[] | null = null;
  const flush = () => {
    if (run && run.length > 1) out.push(run);
    run = null;
  };
  for (let j = 1; j < pl.length; j++) {
    const a = pl[j - 1];
    const b = pl[j];
    const iv = keep(a, b);
    if (!iv.length) flush();
    const at = (u: number): Vec2 => (u === 0 ? a : u === 1 ? b : [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
    for (const [t0, t1] of iv) {
      if (!run || t0 > 0) {
        flush();
        run = [at(t0)];
      }
      (run as Vec2[]).push(at(t1));
      if (t1 < 1) flush();
    }
  }
  flush();
};

/** Chains cut to every clip in turn. */
export const clipChains = (chains: Vec2[][], clips: Clip[]): Vec2[][] => {
  let cur = chains;
  for (const c of clips) {
    const next: Vec2[][] = [];
    for (const pl of cur) {
      const b = boxOf(pl);
      if (!boxesMeet(b, c.bbox)) continue;
      if (c.rects ? c.rects.some((r) => boxWithin(b, r)) : false) {
        next.push(pl);
        continue;
      }
      cutChain(pl, (p, q) => segmentIntervals(c, p, q), next);
    }
    cur = next;
    if (!cur.length) break;
  }
  return cur;
};

const openRing = (r: Vec2[]): Vec2[] => r.slice(0, -1);

/** Closed rings under a fill rule as a region (null when it cannot be built exactly). */
const regionOf = (rings: Vec2[][], evenOdd: boolean): MultiPoly | null => {
  const rs = rings.filter((r) => r.length >= 4);
  if (!rs.length) return [];
  if (rs.length > MAX_BOOL_RINGS) return null;
  const pieces = rs.map((r) => ({ outer: openRing(r), holes: [] as Vec2[][] }));
  if (pieces.length === 1) return pieces;
  const signs = rs.map((r) => Math.sign(signedArea2(r)));
  // Nonzero with every ring turning the same way is their union; anything else is even-odd here.
  if (!evenOdd && signs.every((s) => s === signs[0])) {
    const r = polyBool('union', [pieces[0]], pieces.slice(1));
    return r.ok ? r.value : null;
  }
  let acc: MultiPoly = [pieces[0]];
  for (let i = 1; i < pieces.length; i++) {
    const r = polyBool('xor', acc, [pieces[i]]);
    if (!r.ok) return null;
    acc = r.value;
  }
  return acc;
};
const clipRegion = (c: Clip): MultiPoly | null => {
  if (c.region === undefined) c.region = c.rawRects && c.rawRects.length === 1 ? [{ outer: rectRing(c.rawRects[0]).slice(0, -1), holes: [] }] : regionOf(c.rings, c.evenOdd);
  return c.region;
};
const rectRing = (b: Box): Vec2[] => [
  [b[0], b[1]],
  [b[2], b[1]],
  [b[2], b[3]],
  [b[0], b[3]],
  [b[0], b[1]],
];

/**
 * A fill's closed rings cut to the clips: the rings of the region it paints.
 * The rings come back as they were when no clip cuts them (read them under
 * the fill's own rule); any cut region is outer rings and holes, read
 * even-odd. When the exact region boolean cannot be made (too many rings, a
 * failed boolean), each ring is cut on its own and the pieces are read
 * even-odd: intersection distributes over XOR, so that is exact for an
 * even-odd fill and close for a nonzero one. Null only when no ring can be
 * cut (the caller cuts the outline).
 */
export const clipFillRings = (rings: Vec2[][], evenOdd: boolean, clips: Clip[]): Vec2[][] | null => {
  const exact = clipFillExact(rings, evenOdd, clips);
  if (exact || rings.length < 2) return exact;
  let cut = false;
  const out: Vec2[][] = [];
  for (const r of rings) {
    const piece = clipFillExact([r], false, clips);
    if (!piece) continue;
    cut = true;
    // A ring no clip cuts comes back as itself: closed, fine to read even-odd.
    out.push(...piece);
  }
  return cut ? out : null;
};

/** `clipFillRings` by one region boolean; null when that cannot be made. */
const clipFillExact = (rings: Vec2[][], evenOdd: boolean, clips: Clip[]): Vec2[][] | null => {
  const fb = boxesOf(rings);
  const active: Clip[] = [];
  for (const c of clips) {
    if (!boxesMeet(fb, c.bbox)) return [];
    if (c.rects && c.rects.some((r) => boxWithin(fb, r))) continue;
    active.push(c);
  }
  if (!active.length) return rings;
  const fr = rings.length === 1 ? rectOf(rings[0]) : null;
  if (fr && active.every((c) => c.rawRects && c.rawRects.length === 1)) {
    const b: Box = [...fr];
    for (const c of active) {
      const r = c.rawRects![0];
      b[0] = Math.max(b[0], r[0]);
      b[1] = Math.max(b[1], r[1]);
      b[2] = Math.min(b[2], r[2]);
      b[3] = Math.min(b[3], r[3]);
    }
    return b[2] > b[0] && b[3] > b[1] ? [rectRing(b)] : [];
  }
  let region = regionOf(rings, evenOdd);
  if (!region) return null;
  for (const c of active) {
    const cr = clipRegion(c);
    if (!cr) return null;
    if (!cr.length) return [];
    const r = polyBool('intersection', region, cr);
    if (!r.ok) return null;
    region = r.value;
    if (!region.length) return [];
  }
  const out: Vec2[][] = [];
  for (const p of region) for (const r of [p.outer, ...p.holes]) if (r.length >= 3) out.push(closedRing(r));
  return out;
};

/** Liang-Barsky: the part of segment a-b inside the rectangle [x0, x1] x [y0, y1], as parameters [t0, t1], or null. */
export const clipSegment = (a: Vec2, b: Vec2, x0: number, y0: number, x1: number, y1: number): [number, number] | null => {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const edges: [number, number][] = [
    [-dx, a[0] - x0],
    [dx, x1 - a[0]],
    [-dy, a[1] - y0],
    [dy, y1 - a[1]],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [t0, t1];
};

