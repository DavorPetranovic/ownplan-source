/**
 * Painter's order for vector PDF underlays (`pdfVector.ts`): an opaque fill
 * hides the line work and the labels painted before it, as it does on paper.
 *
 * Every opaque fill the walk meets becomes an `Occluder`: the region it paints
 * (its rings after the clips, under its fill rule) plus how many polylines and
 * text runs came before it. Only those earlier ones can be hidden by it; its
 * own outline and stroke, and everything painted later, stay.
 *
 * The region is shrunk by OCCLUDE_EDGE, so line work lying on the fill's own
 * boundary (a wall outline under its wall fill, a cell border under a table
 * fill) stays. A label goes only when its glyph bodies are all covered. Fills
 * smaller than MIN_OCCLUDER_AREA are not kept as occluders:
 * they are mostly hatch dots, arrow heads and glyph-like marks that hide next
 * to nothing, and they are the bulk of a dense sheet's fills.
 *
 * A uniform grid over the occluders' boxes finds, per polyline or label, the
 * few that can hide it; a polygon occluder keeps its edges in horizontal slabs,
 * so a point or segment test reads only the edges near it.
 */
import type { Vec2 } from './dxf/prepareDxf';
import { boxesOf, clipSegment, cutChain, rectOf, type Box } from './pdfClip';

/** A point within this of an occluder's outline (output units, mm) counts as outside it. */
export const OCCLUDE_EDGE = 0.02;
/** Fills smaller than this (mm2) hide nothing. */
export const MIN_OCCLUDER_AREA = 1;
/** A polygon occluder with more edges than this keeps them in slabs. */
const SLAB_MIN_EDGES = 24;
/** An occluder covering more grid cells than this is checked for every query instead. */
const BIG_CELLS = 1024;

interface Slabs {
  y0: number;
  h: number;
  n: number;
  /** Edge indices of slab s: idx[start[s] .. start[s + 1]). */
  start: Int32Array;
  idx: Int32Array;
}

/** An opaque fill's region and the paint order it hides. */
export interface Occluder {
  /** Bounding box shrunk by OCCLUDE_EDGE: a point outside it is never hidden. */
  inner: Box;
  /** The region is one axis-aligned rectangle (then exactly `inner`, open). */
  rect: boolean;
  evenOdd: boolean;
  /** Edges as x0, y0, x1, y1 quadruples. */
  edges: Float64Array;
  /** Polylines and text runs painted before it (the ones it can hide). */
  lines: number;
  runs: number;
  slabs?: Slabs | null;
}

const ringArea = (r: Vec2[]): number => {
  let s = 0;
  for (let i = 1; i < r.length; i++) s += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1];
  return Math.abs(s) / 2;
};

/**
 * An occluder from a fill's closed rings (already cut to its clips), or null
 * when it can hide nothing: nothing painted before it, or too small.
 */
export const makeOccluder = (rings: Vec2[][], evenOdd: boolean, lines: number, runs: number): Occluder | null => {
  if (lines === 0 && runs === 0) return null;
  let area = 0;
  let n = 0;
  for (const r of rings) {
    area += ringArea(r);
    n += r.length - 1;
  }
  if (!(area >= MIN_OCCLUDER_AREA)) return null;
  const b = boxesOf(rings);
  const inner: Box = [b[0] + OCCLUDE_EDGE, b[1] + OCCLUDE_EDGE, b[2] - OCCLUDE_EDGE, b[3] - OCCLUDE_EDGE];
  if (!(inner[2] > inner[0] && inner[3] > inner[1])) return null;
  const edges = new Float64Array(n * 4);
  let k = 0;
  for (const r of rings)
    for (let i = 1; i < r.length; i++) {
      edges[k++] = r[i - 1][0];
      edges[k++] = r[i - 1][1];
      edges[k++] = r[i][0];
      edges[k++] = r[i][1];
    }
  return { inner, rect: rings.length === 1 && rectOf(rings[0]) != null, evenOdd, edges, lines, runs };
};

const slabsOf = (o: Occluder): Slabs | null => {
  if (o.slabs !== undefined) return o.slabs;
  const e = o.edges;
  const m = e.length / 4;
  if (o.rect || m <= SLAB_MIN_EDGES) return (o.slabs = null);
  const y0 = o.inner[1] - OCCLUDE_EDGE;
  const span = o.inner[3] + OCCLUDE_EDGE - y0;
  const n = Math.max(1, Math.min(512, Math.ceil(m / 8)));
  const h = span / n;
  if (!(h > 0)) return (o.slabs = null);
  const at = (y: number) => Math.max(0, Math.min(n - 1, Math.floor((y - y0) / h)));
  const start = new Int32Array(n + 1);
  for (let i = 0; i < e.length; i += 4) {
    const s1 = at(Math.max(e[i + 1], e[i + 3]) + OCCLUDE_EDGE);
    for (let s = at(Math.min(e[i + 1], e[i + 3]) - OCCLUDE_EDGE); s <= s1; s++) start[s + 1]++;
  }
  for (let s = 0; s < n; s++) start[s + 1] += start[s];
  const fill = start.slice(0, n);
  const idx = new Int32Array(start[n]);
  for (let i = 0; i < e.length; i += 4) {
    const s1 = at(Math.max(e[i + 1], e[i + 3]) + OCCLUDE_EDGE);
    for (let s = at(Math.min(e[i + 1], e[i + 3]) - OCCLUDE_EDGE); s <= s1; s++) idx[fill[s]++] = i;
  }
  return (o.slabs = { y0, h, n, start, idx });
};
const slabAt = (sl: Slabs, y: number) => Math.max(0, Math.min(sl.n - 1, Math.floor((y - sl.y0) / sl.h)));

/** Whether an occluder hides a point: inside its region (fill rule) and farther than OCCLUDE_EDGE from its outline. */
export const hiddenAt = (o: Occluder, x: number, y: number): boolean => {
  const b = o.inner;
  if (!(x > b[0] && x < b[2] && y > b[1] && y < b[3])) return false;
  if (o.rect) return true;
  const e = o.edges;
  const sl = slabsOf(o);
  let lo = 0;
  let hi = e.length / 4;
  if (sl) {
    const s = slabAt(sl, y);
    lo = sl.start[s];
    hi = sl.start[s + 1];
  }
  let wn = 0;
  for (let j = lo; j < hi; j++) {
    const i = sl ? sl.idx[j] : j * 4;
    const x0 = e[i];
    const y0 = e[i + 1];
    const x1 = e[i + 2];
    const y1 = e[i + 3];
    if (y0 <= y) {
      if (y1 > y && (x1 - x0) * (y - y0) - (x - x0) * (y1 - y0) > 0) wn++;
    } else if (y1 <= y && (x1 - x0) * (y - y0) - (x - x0) * (y1 - y0) < 0) wn--;
  }
  if (!(o.evenOdd ? wn & 1 : wn !== 0)) return false;
  const g2 = OCCLUDE_EDGE * OCCLUDE_EDGE;
  for (let j = lo; j < hi; j++) {
    const i = sl ? sl.idx[j] : j * 4;
    const x0 = e[i];
    const y0 = e[i + 1];
    if (Math.min(x0, e[i + 2]) - OCCLUDE_EDGE > x || Math.max(x0, e[i + 2]) + OCCLUDE_EDGE < x) continue;
    const dx = e[i + 2] - x0;
    const dy = e[i + 3] - y0;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / l2)) : 0;
    const qx = x0 + dx * t - x;
    const qy = y0 + dy * t - y;
    if (qx * qx + qy * qy <= g2) return false;
  }
  return true;
};

/** The parts of segment a-b an occluder hides, appended to `out` as t0, t1 pairs. */
const hiddenOnSegment = (o: Occluder, a: Vec2, b: Vec2, out: number[]): void => {
  const sx0 = Math.min(a[0], b[0]);
  const sx1 = Math.max(a[0], b[0]);
  const sy0 = Math.min(a[1], b[1]);
  const sy1 = Math.max(a[1], b[1]);
  const ib = o.inner;
  if (sx1 <= ib[0] || sx0 >= ib[2] || sy1 <= ib[1] || sy0 >= ib[3]) return;
  if (o.rect) {
    const t = clipSegment(a, b, ib[0], ib[1], ib[2], ib[3]);
    if (t && t[1] > t[0]) out.push(t[0], t[1]);
    return;
  }
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx === 0 && dy === 0) {
    if (hiddenAt(o, a[0], a[1])) out.push(0, 1);
    return;
  }
  const ts = [0, 1];
  const e = o.edges;
  const sl = slabsOf(o);
  const l2 = dx * dx + dy * dy;
  const g = 2 * OCCLUDE_EDGE;
  /**
   * A corner of the outline close to the segment also breaks it: a line
   * running along one edge and on past the corner into the fill crosses the
   * next edge at its very end, where the crossing test can miss it.
   */
  const corner = (vx: number, vy: number) => {
    const wx = vx - a[0];
    const wy = vy - a[1];
    const t = (wx * dx + wy * dy) / l2;
    if (t > 0 && t < 1 && Math.abs(wx * dy - wy * dx) <= g * Math.sqrt(l2)) ts.push(t);
  };
  const visit = (i: number) => {
    const px = e[i];
    const py = e[i + 1];
    const ex = e[i + 2] - px;
    const ey = e[i + 3] - py;
    if (Math.max(px, px + ex) < sx0 - g || Math.min(px, px + ex) > sx1 + g || Math.max(py, py + ey) < sy0 - g || Math.min(py, py + ey) > sy1 + g) return;
    corner(px, py);
    const den = dx * ey - dy * ex;
    if (den === 0) return; // parallel: the midpoint tests settle it
    const wx = px - a[0];
    const wy = py - a[1];
    const t = (wx * ey - wy * ex) / den;
    const u = (wx * dy - wy * dx) / den;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
  };
  if (sl) {
    const s1 = slabAt(sl, sy1);
    for (let j = sl.start[slabAt(sl, sy0)]; j < sl.start[s1 + 1]; j++) visit(sl.idx[j]); // an edge in two slabs only repeats a break
  } else for (let i = 0; i < e.length; i += 4) visit(i);
  ts.sort((p, q) => p - q);
  for (let i = 1; i < ts.length; i++) {
    const t0 = ts[i - 1];
    const t1 = ts[i];
    if (!(t1 - t0 > 1e-12)) continue;
    const m = (t0 + t1) / 2;
    if (hiddenAt(o, a[0] + dx * m, a[1] + dy * m)) {
      const last = out.length;
      if (last && out[last - 1] === t0) out[last - 1] = t1;
      else out.push(t0, t1);
    }
  }
};

/** A uniform grid over occluder boxes; occluders covering many cells sit in a list every query reads. */
interface Grid {
  query: (b: Box, visit: (o: Occluder) => void) => void;
}
const gridOf = (occ: Occluder[]): Grid => {
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  for (const o of occ) {
    bx0 = Math.min(bx0, o.inner[0]);
    by0 = Math.min(by0, o.inner[1]);
    bx1 = Math.max(bx1, o.inner[2]);
    by1 = Math.max(by1, o.inner[3]);
  }
  const side = Math.max(1, Math.min(256, Math.ceil(2 * Math.sqrt(occ.length))));
  const cw = (bx1 - bx0) / side || 1;
  const ch = (by1 - by0) / side || 1;
  const cx = (x: number) => Math.max(0, Math.min(side - 1, Math.floor((x - bx0) / cw)));
  const cy = (y: number) => Math.max(0, Math.min(side - 1, Math.floor((y - by0) / ch)));
  const big: number[] = [];
  const start = new Int32Array(side * side + 1);
  const cells = (o: Occluder) => [cx(o.inner[0]), cy(o.inner[1]), cx(o.inner[2]), cy(o.inner[3])];
  const isBig = occ.map((o) => {
    const [x0, y0, x1, y1] = cells(o);
    return (x1 - x0 + 1) * (y1 - y0 + 1) > BIG_CELLS;
  });
  occ.forEach((o, k) => {
    if (isBig[k]) return void big.push(k);
    const [x0, y0, x1, y1] = cells(o);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) start[y * side + x + 1]++;
  });
  for (let c = 0; c < side * side; c++) start[c + 1] += start[c];
  const fill = start.slice(0, side * side);
  const idx = new Int32Array(start[side * side]);
  occ.forEach((o, k) => {
    if (isBig[k]) return;
    const [x0, y0, x1, y1] = cells(o);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) idx[fill[y * side + x]++] = k;
  });
  const stamp = new Int32Array(occ.length);
  let tick = 0;
  return {
    query: (b, visit) => {
      if (b[2] < bx0 || b[0] > bx1 || b[3] < by0 || b[1] > by1) {
        for (const k of big) visit(occ[k]);
        return;
      }
      tick++;
      const x0 = cx(b[0]);
      const x1 = cx(b[2]);
      const y1 = cy(b[3]);
      for (let y = cy(b[1]); y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const c = y * side + x;
          for (let j = start[c]; j < start[c + 1]; j++) {
            const k = idx[j];
            if (stamp[k] === tick) continue;
            stamp[k] = tick;
            visit(occ[k]);
          }
        }
      for (const k of big) visit(occ[k]);
    },
  };
};

const meets = (a: Box, b: Box): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const within = (a: Box, b: Box): boolean => a[0] > b[0] && a[1] > b[1] && a[2] < b[2] && a[3] < b[3];

/** [0, 1] minus sorted-or-not hidden t0, t1 pairs (pieces shorter than 1e-9 dropped). */
const keepOf = (hidden: number[]): [number, number][] => {
  const iv: [number, number][] = [];
  for (let i = 0; i < hidden.length; i += 2) iv.push([hidden[i], hidden[i + 1]]);
  iv.sort((p, q) => p[0] - q[0]);
  const keep: [number, number][] = [];
  let t = 0;
  for (const [a, b] of iv) {
    if (a - t > 1e-9) keep.push([t, a]);
    if (b > t) t = b;
  }
  if (1 - t > 1e-9) keep.push([t, 1]);
  return keep;
};

/**
 * Line work with what later opaque fills hide cut away: polyline i can be
 * hidden only by an occluder with `lines > i`. The parts outside every such
 * occluder stay, with their polyline's meta.
 */
export const occludeLines = <M>(polylines: Vec2[][], meta: M[], occluders: Occluder[]): { polylines: Vec2[][]; meta: M[] } => {
  const occ = occluders.filter((o) => o.lines > 0);
  if (!occ.length) return { polylines, meta };
  let last = 0;
  for (const o of occ) last = Math.max(last, o.lines);
  const grid = gridOf(occ);
  const outLines: Vec2[][] = [];
  const outMeta: M[] = [];
  const cands: Occluder[] = [];
  const hidden: number[] = [];
  for (let i = 0; i < polylines.length; i++) {
    const pl = polylines[i];
    if (i >= last) {
      outLines.push(pl);
      outMeta.push(meta[i]);
      continue;
    }
    const b = boxesOf([pl]);
    cands.length = 0;
    let gone = false;
    grid.query(b, (o) => {
      if (gone || o.lines <= i || !meets(b, o.inner)) return;
      if (o.rect && within(b, o.inner)) gone = true;
      else cands.push(o);
    });
    if (gone) continue;
    if (!cands.length) {
      outLines.push(pl);
      outMeta.push(meta[i]);
      continue;
    }
    const before = outLines.length;
    cutChain(
      pl,
      (p, q) => {
        hidden.length = 0;
        for (const o of cands) hiddenOnSegment(o, p, q, hidden);
        return hidden.length ? keepOf(hidden) : [[0, 1]];
      },
      outLines,
    );
    for (let k = before; k < outLines.length; k++) outMeta.push(meta[i]);
  }
  return { polylines: outLines, meta: outMeta };
};

/** Where a label's glyphs are tested: heights as shares of the cap height, and positions along the baseline. */
const LABEL_ROWS = [0.2, 0.5, 0.8];
const LABEL_COLS = [1 / 12, 3 / 12, 5 / 12, 7 / 12, 9 / 12, 11 / 12];

/**
 * Whether the glyphs on the part from-to of a text run's baseline (run index
 * `run`; `up` is the cap height across the baseline) are hidden by fills
 * painted after that run: every point of a grid over the glyph bodies lies
 * under one. A fill whose edge runs along the baseline, or one covering only
 * part of the text, leaves it: some of its ink still shows.
 */
export type LabelOcclusion = (from: Vec2, to: Vec2, up: Vec2, run: number) => boolean;

export const labelOcclusion = (occluders: Occluder[] | undefined): LabelOcclusion | null => {
  const occ = (occluders ?? []).filter((o) => o.runs > 0);
  if (!occ.length) return null;
  const grid = gridOf(occ);
  return (from, to, up, run) => {
    const pts: Vec2[] = [];
    const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const h of LABEL_ROWS)
      for (const t of LABEL_COLS) {
        const x = from[0] + (to[0] - from[0]) * t + up[0] * h;
        const y = from[1] + (to[1] - from[1]) * t + up[1] * h;
        pts.push([x, y]);
        b[0] = Math.min(b[0], x);
        b[1] = Math.min(b[1], y);
        b[2] = Math.max(b[2], x);
        b[3] = Math.max(b[3], y);
      }
    const cands: Occluder[] = [];
    grid.query(b, (o) => {
      if (o.runs > run) cands.push(o);
    });
    return cands.length > 0 && pts.every(([x, y]) => cands.some((o) => hiddenAt(o, x, y)));
  };
};
