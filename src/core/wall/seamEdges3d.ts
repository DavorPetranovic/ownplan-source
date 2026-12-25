/**
 * 3D outline of a wall joined to a same-look neighbour (same material AND pen,
 * decided 2026-11-13): no line on the shared seam.
 *
 * Each wall is its own 3D mesh, and its crease outline is taken from that mesh
 * alone, so at every joint the wall's end face (the miter at an L, the square
 * end at a straight join, the abutting end at a T or X) drew its rim: the
 * diagonal across the top and bottom faces, plus vertical lines where the
 * combined solid has a flat side. The junction resolver already reports those
 * end faces as `ResolvedBand.hidden` spans (with the neighbour in `hiddenBy`),
 * so the 3D outline drops, per span:
 *  - a horizontal edge along the span at the wall's top, where the
 *    neighbour's top is flush (likewise at the bottom): the two top faces are
 *    one flat face there;
 *  - the part of a vertical edge at a span end that lies within both walls'
 *    height ranges, where the two side faces continue each other within the
 *    smooth angle (a straight or nearly straight join). The outer and inner
 *    corner edges of an L or a T are real edges of the combined solid and stay.
 * Differing heights or base offsets keep the real edges: a top edge where the
 * neighbour is taller or lower, and a vertical edge above or below the
 * neighbour. Where the neighbour has an opening at the seam (a door at the
 * wall end), the wall's end face shows through it and keeps its edges there.
 * The resolver hides no span between walls of different look
 * (unless one covers the other), so those keep every line.
 *
 * A wall cut by a solid operation no longer has the top (or the base) its
 * height says: a cutter may have lowered it, sloped it or notched the join.
 * Where either wall of a seam is cut, the seam carries the neighbour's drawn
 * outline (`byEdges`) and the flush test above is replaced by the bodies
 * themselves: an edge of the wall that runs along the seam is left off exactly
 * where the neighbour's body has the same edge, which is where the two
 * surfaces continue each other. A step (one wall cut lower than the other)
 * has that edge on one body only, and keeps it.
 */

import { isHostedOpening, type Id, type SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { PolyWithHoles } from '../geometry/polyTypes';
import { baseZOfWall, wallHeight } from '../model';
import { pointInPolys, spanGaps, type ResolvedBand, type WallLayer } from './junctions';
import { isOpeningDrawable, openingsOfWall, wallSegmentLength } from './openings';

export type Pt3 = [number, number, number];

/** One hidden span of a wall with the neighbour behind it: its footprint and height range. */
export interface WallSeam3d {
  span: [Vec2, Vec2];
  zMin: number;
  zMax: number;
  /** The neighbour's resolved footprint (its side faces decide whether a vertical edge is interior). */
  byPolys: PolyWithHoles[];
  /**
   * The neighbour's own hidden spans against drawn walls: footprint edges that
   * are seams with a third wall, not exterior faces (a + hub's centre square).
   */
  byHidden: [Vec2, Vec2][];
  /** The neighbour's openings: where it has no material, the wall's end face shows. */
  byGaps: OpeningGap3d[];
  /**
   * The neighbour's drawn outline (endpoint pairs), given when either wall is
   * cut by a solid operation: the edges along the seam are then matched body
   * to body instead of by the walls' heights.
   */
  byEdges?: readonly Pt3[];
  /**
   * The neighbour's height layers (`resolveWallLayers`), given when known.
   * Where either wall has more than one layer, the flush test at a top or a
   * base reads the height at which each wall's material ends at each point of
   * the span: at an L of a 900 and a 2700 wall, the mitre is flush at 900
   * where the tall wall's upper section does not cover it.
   */
  byLayers?: readonly WallLayer[];
}

/** An opening's cut as the wall mesh makes it: `t0..t1` along `dir` from `origin`, z `z0..z1`, through the wall. */
export interface OpeningGap3d {
  origin: Vec2;
  dir: Vec2;
  t0: number;
  t1: number;
  z0: number;
  z1: number;
}

/** A wall's opening cuts in mesh terms (the same strips and z range as `buildWallMesh`). */
export const wallOpeningGaps3d = (model: SceneModel, wallId: Id): OpeningGap3d[] => {
  const wall = model.walls[wallId];
  if (!wall) return [];
  const baseZ = baseZOfWall(model, wallId);
  const h = wallHeight(model, wall);
  const out: OpeningGap3d[] = [];
  for (const o of openingsOfWall(model, wallId).filter(isHostedOpening)) {
    const segLen = wallSegmentLength(model, o.wallId, o.segIndex);
    if (segLen === null || segLen === 0 || !isOpeningDrawable(o)) continue;
    const a = wall.baseline[o.segIndex];
    const b = wall.baseline[o.segIndex + 1];
    out.push({
      origin: [a[0], a[1]],
      dir: [(b[0] - a[0]) / segLen, (b[1] - a[1]) / segLen],
      t0: o.distance,
      t1: o.distance + o.width,
      z0: baseZ + (o.sillHeight ?? 0),
      z1: baseZ + (o.headHeight ?? h),
    });
  }
  return out;
};

/** Position tolerance (mm): float32 mesh coordinates against float64 rings. */
const TOL = 0.5;

/**
 * A wall's hidden spans paired with each neighbour's footprint and height range
 * (`zOf`: a wall's mesh z extent, undefined for a neighbour that is not drawn,
 * whose seam then keeps its lines; `gapsOf`: a wall's opening cuts, see
 * {@link wallOpeningGaps3d}).
 */
export const wallSeams3d = (
  bands: ReadonlyMap<Id, ResolvedBand>,
  wallId: Id,
  zOf: (wallId: Id) => { min: number; max: number } | undefined,
  gapsOf: (wallId: Id) => OpeningGap3d[] = () => [],
  edgesOf: (wallId: Id) => readonly Pt3[] | undefined = () => undefined,
  layersOf: (wallId: Id) => readonly WallLayer[] | undefined = () => undefined,
): WallSeam3d[] => {
  const band = bands.get(wallId);
  if (!band) return [];
  const out: WallSeam3d[] = [];
  band.hidden.forEach((span, i) => {
    const by = band.hiddenBy[i];
    const z = zOf(by);
    const nb = bands.get(by);
    if (!z || !nb) return;
    const byHidden = nb.hidden.filter((_, j) => zOf(nb.hiddenBy[j]) !== undefined);
    const byEdges = edgesOf(by);
    const byLayers = layersOf(by);
    out.push({
      span,
      zMin: z.min,
      zMax: z.max,
      byPolys: nb.polys,
      byHidden,
      byGaps: gapsOf(by),
      ...(byEdges ? { byEdges } : {}),
      ...(byLayers ? { byLayers } : {}),
    });
  });
  return out;
};

const near = (a: readonly number[], b: readonly number[]): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= TOL;

/** Distance from `p` to segment `a`-`b`. */
const distToSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
};

/** Does the ring edge leaving `p` along unit `d` start on one of `spans` (a seam, not an exterior face)? */
const onSpans = (p: Vec2, d: Vec2, len: number, spans: readonly [Vec2, Vec2][]): boolean => {
  const step = Math.min(len / 2, 2);
  const q: Vec2 = [p[0] + d[0] * step, p[1] + d[1] * step];
  return spans.some(([a, b]) => distToSeg(q, a, b) <= TOL);
};

/**
 * Unit directions from `p` to the ring neighbours of every footprint vertex at
 * `p`, leaving out ring edges that lie on `seamSpans` (faces against another wall).
 */
const edgeDirsAt = (p: Vec2, polys: readonly PolyWithHoles[], seamSpans: readonly [Vec2, Vec2][]): Vec2[] => {
  const out: Vec2[] = [];
  for (const poly of polys) {
    for (const r of [poly.outer, ...poly.holes]) {
      for (let i = 0; i < r.length; i++) {
        if (!near(r[i], p)) continue;
        for (const q of [r[(i + r.length - 1) % r.length], r[(i + 1) % r.length]]) {
          const dx = q[0] - p[0];
          const dy = q[1] - p[1];
          const len = Math.hypot(dx, dy);
          if (len <= TOL) continue;
          const d: Vec2 = [dx / len, dy / len];
          if (!onSpans(p, d, len, seamSpans)) out.push(d);
        }
      }
    }
  }
  return out;
};

/**
 * Is the vertical edge at `p` (an end of `span`) interior to the two walls'
 * combined side face? The side edge of each footprint at `p` (the ring edge
 * off the seam line) must continue the other within the smooth angle. A
 * corner of an L, or a wall end abutting the side of another (T, X: no
 * neighbour vertex there), is a real edge. Ring edges that are seams with a
 * third wall do not count as side faces: at a + hub the centre square's edges
 * line up with the arms' sides, yet the arms meet there at a concave corner.
 */
const flatJoinAt = (
  p: Vec2,
  span: [Vec2, Vec2],
  ownPolys: readonly PolyWithHoles[],
  ownHidden: readonly [Vec2, Vec2][],
  byPolys: readonly PolyWithHoles[],
  byHidden: readonly [Vec2, Vec2][],
  cosSmooth: number,
): boolean => {
  const sx = span[1][0] - span[0][0];
  const sy = span[1][1] - span[0][1];
  const sl = Math.hypot(sx, sy);
  if (sl < 1e-9) return false;
  const offSeam = (d: Vec2) => Math.abs(d[0] * sy - d[1] * sx) / sl > 1e-3;
  const own = edgeDirsAt(p, ownPolys, ownHidden).filter(offSeam);
  const nb = edgeDirsAt(p, byPolys, byHidden).filter(offSeam);
  if (own.length !== 1 || nb.length !== 1) return false;
  // Straight join: the neighbour's side runs on opposite the wall's own.
  return -(own[0][0] * nb[0][0] + own[0][1] * nb[0][1]) >= cosSmooth - 1e-9;
};

/** Parameter along a gap's axis of plan point `p`. */
const gapT = (g: OpeningGap3d, p: readonly number[]): number => (p[0] - g.origin[0]) * g.dir[0] + (p[1] - g.origin[1]) * g.dir[1];

/**
 * The parts of `span` where the neighbour has material at height `z`: the span
 * minus the stretch inside each opening that is open at `z` (a door at the
 * bottom, a head-less cut at the top).
 */
const solidSpans = (span: [Vec2, Vec2], z: number, gaps: readonly OpeningGap3d[]): [Vec2, Vec2][] => {
  const cuts: [number, number][] = [];
  for (const g of gaps) {
    if (z < g.z0 - TOL || z > g.z1 + TOL) continue;
    const ta = gapT(g, span[0]);
    const tb = gapT(g, span[1]);
    if (Math.abs(tb - ta) < 1e-9) {
      if (ta >= g.t0 - TOL && ta <= g.t1 + TOL) return [];
      continue;
    }
    const s0 = (g.t0 - ta) / (tb - ta);
    const s1 = (g.t1 - ta) / (tb - ta);
    const lo = Math.max(0, Math.min(s0, s1));
    const hi = Math.min(1, Math.max(s0, s1));
    if (hi > lo) cuts.push([lo, hi]);
  }
  if (cuts.length === 0) return [span];
  const len = Math.hypot(span[1][0] - span[0][0], span[1][1] - span[0][1]);
  const at = (s: number): Vec2 => [span[0][0] + (span[1][0] - span[0][0]) * s, span[0][1] + (span[1][1] - span[0][1]) * s];
  return subtractIntervals(0, len, cuts.map(([a, b]): [number, number] => [a * len, b * len])).map(
    ([a, b]): [Vec2, Vec2] => [at(a / len), at(b / len)],
  );
};

/**
 * The neighbour's solid height ranges at the span end `p`: its z extent minus
 * the openings that reach the span next to `p`.
 */
const solidZAt = (p: Vec2, s: WallSeam3d): [number, number][] => {
  const other = near(s.span[0], p) ? s.span[1] : s.span[0];
  const len = Math.hypot(other[0] - p[0], other[1] - p[1]);
  if (len < 1e-9) return [[s.zMin, s.zMax]];
  const step = Math.min(len / 2, 2) / len;
  const q: Vec2 = [p[0] + (other[0] - p[0]) * step, p[1] + (other[1] - p[1]) * step];
  const cuts: [number, number][] = [];
  for (const g of s.byGaps) {
    const t = gapT(g, q);
    if (t >= g.t0 && t <= g.t1) cuts.push([g.z0, g.z1]);
  }
  return subtractIntervals(s.zMin, s.zMax, cuts);
};

/** `[lo, hi]` minus the given intervals, pieces shorter than TOL dropped. */
const subtractIntervals = (lo: number, hi: number, cuts: [number, number][]): [number, number][] => {
  cuts.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  let at = lo;
  for (const [a, b] of cuts) {
    if (a > at + TOL) out.push([at, Math.min(a, hi)]);
    at = Math.max(at, b);
    if (at >= hi) break;
  }
  if (hi - at > TOL) out.push([at, hi]);
  return out.filter(([a, b]) => b - a > TOL);
};

/** The neighbour's outline edges that run along the seam (both ends over the span in plan, not vertical). */
const seamRunEdges = (s: WallSeam3d): [Pt3, Pt3][] => {
  const out: [Pt3, Pt3][] = [];
  const e = s.byEdges ?? [];
  for (let i = 0; i + 1 < e.length; i += 2) {
    const c = e[i];
    const d = e[i + 1];
    if (near(c, d)) continue;
    if (distToSeg([c[0], c[1]], s.span[0], s.span[1]) > TOL || distToSeg([d[0], d[1]], s.span[0], s.span[1]) > TOL) continue;
    out.push([c, d]);
  }
  return out;
};

/**
 * The stretches (mm from `a`) of edge `a`-`b` that the neighbour's body also
 * has as an edge, over every body-matched seam the edge runs along.
 */
const matchedStretches = (a: Pt3, b: Pt3, seams: readonly WallSeam3d[], cache: Map<WallSeam3d, [Pt3, Pt3][]>): [number, number][] => {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  if (len <= TOL) return [];
  const u: Pt3 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len, (b[2] - a[2]) / len];
  // Distance along the edge's line of `p`, or null when `p` is off the line.
  const along = (p: Pt3): number | null => {
    const v: Pt3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const t = v[0] * u[0] + v[1] * u[1] + v[2] * u[2];
    return Math.hypot(v[0] - u[0] * t, v[1] - u[1] * t, v[2] - u[2] * t) <= TOL ? t : null;
  };
  const cuts: [number, number][] = [];
  for (const s of seams) {
    if (!s.byEdges) continue;
    if (distToSeg([a[0], a[1]], s.span[0], s.span[1]) > TOL || distToSeg([b[0], b[1]], s.span[0], s.span[1]) > TOL) continue;
    let run = cache.get(s);
    if (!run) cache.set(s, (run = seamRunEdges(s)));
    for (const [c, d] of run) {
      const tc = along(c);
      const td = along(d);
      if (tc === null || td === null) continue;
      const lo = Math.max(0, Math.min(tc, td));
      const hi = Math.min(len, Math.max(tc, td));
      if (hi - lo > TOL) cuts.push([lo, hi]);
    }
  }
  return cuts;
};

/** Is `p` inside `polys` or within TOL of their boundary? */
const inPolysTol = (p: Vec2, polys: readonly PolyWithHoles[]): boolean =>
  pointInPolys(p, polys as PolyWithHoles[]) ||
  polys.some((q) => [q.outer, ...q.holes].some((r) => r.some((v, i) => distToSeg(p, v, r[(i + 1) % r.length]) <= TOL)));

/** The z extent of the layers whose footprint covers `p`, or null where none does. */
const layerZAt = (p: Vec2, layers: readonly WallLayer[]): [number, number] | null => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const l of layers) {
    if (!inPolysTol(p, l.polys)) continue;
    lo = Math.min(lo, l.z0);
    hi = Math.max(hi, l.z1);
  }
  return hi > lo ? [lo, hi] : null;
};

/** Push the parameters along `a`-`b` (0..1) where a ring edge of `layers` crosses or touches it. */
const crossParams = (a: Vec2, b: Vec2, layers: readonly WallLayer[], out: number[]): void => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return;
  const len = Math.sqrt(l2);
  for (const l of layers) {
    for (const poly of l.polys) {
      for (const r of [poly.outer, ...poly.holes]) {
        for (let i = 0; i < r.length; i++) {
          const c = r[i];
          const d = r[(i + 1) % r.length];
          // A ring vertex on the span line (an edge along the span, a touching corner).
          if (Math.abs((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / len <= TOL) out.push(((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / l2);
          const ex = d[0] - c[0];
          const ey = d[1] - c[1];
          const den = dx * ey - dy * ex;
          if (Math.abs(den) < 1e-12) continue;
          const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / den;
          const u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / den;
          if (u >= -1e-9 && u <= 1 + 1e-9) out.push(t);
        }
      }
    }
  }
};

/**
 * The parts of seam `s` where both walls' material ends at height `z`, at
 * its top (`top`) or at its base, read from the two walls' height layers: a
 * stretch where either wall continues past `z` keeps its edge.
 */
const flushLayerSpans = (s: WallSeam3d, ownLayers: readonly WallLayer[], z: number, top: boolean): [Vec2, Vec2][] => {
  const [a, b] = s.span;
  const nbLayers = s.byLayers ?? [];
  const ts = [0, 1];
  crossParams(a, b, ownLayers, ts);
  crossParams(a, b, nbLayers, ts);
  const cuts = ts.filter((t) => t >= 0 && t <= 1).sort((x, y) => x - y);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const at = (t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const k = top ? 1 : 0;
  const out: [Vec2, Vec2][] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const t0 = cuts[i];
    const t1 = cuts[i + 1];
    if ((t1 - t0) * len <= TOL) continue;
    const mid = at((t0 + t1) / 2);
    const own = layerZAt(mid, ownLayers);
    const nb = layerZAt(mid, nbLayers);
    if (own && nb && Math.abs(own[k] - z) <= TOL && Math.abs(nb[k] - z) <= TOL) out.push([at(t0), at(t1)]);
  }
  return out;
};

/**
 * A wall's 3D outline (segment endpoint pairs, `buildEdgePoints` format) minus
 * the edges on its same-look seams (see the module note). `ownZ` is the wall's
 * own mesh z extent; `smoothAngleDeg` the crease threshold the outline was
 * built with. `ownLayers` (`resolveWallLayers`) makes the flush test at a top
 * or a base height-aware on seams where either wall has more than one layer.
 */
export const dropSeamEdges3d = (
  points: readonly Pt3[],
  ownPolys: readonly PolyWithHoles[],
  ownZ: { min: number; max: number },
  seams: readonly WallSeam3d[],
  smoothAngleDeg: number,
  ownLayers?: readonly WallLayer[],
): Pt3[] => {
  if (seams.length === 0) return points.map((p) => [p[0], p[1], p[2]]);
  const cosSmooth = Math.cos((smoothAngleDeg * Math.PI) / 180);
  const ownHidden = seams.map((s) => s.span);
  const matched = seams.some((s) => s.byEdges);
  const runCache = new Map<WallSeam3d, [Pt3, Pt3][]>();
  const out: Pt3[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const a = points[i];
    const b = points[i + 1];
    const horizontal = Math.abs(a[2] - b[2]) <= TOL;
    if (horizontal || (matched && !near(a, b))) {
      // The kept stretches of the edge, as fractions of its length.
      let pieces: [number, number][] = [[0, 1]];
      if (horizontal) {
        // Off the spans where the neighbour's face at this height is flush
        // (seams matched body to body are handled below).
        const z = (a[2] + b[2]) / 2;
        const spans = seams
          .filter((s) => !s.byEdges)
          .flatMap((s): [Vec2, Vec2][] => {
            // Walls of different heights: flush where both walls' material ends at z.
            if (ownLayers && s.byLayers && (ownLayers.length > 1 || s.byLayers.length > 1)) {
              return [...flushLayerSpans(s, ownLayers, z, true), ...flushLayerSpans(s, ownLayers, z, false)].flatMap((sp) =>
                solidSpans(sp, z, s.byGaps),
              );
            }
            const flush =
              (Math.abs(z - ownZ.max) <= TOL && Math.abs(s.zMax - ownZ.max) <= TOL) ||
              (Math.abs(z - ownZ.min) <= TOL && Math.abs(s.zMin - ownZ.min) <= TOL);
            return flush ? solidSpans(s.span, z, s.byGaps) : [];
          });
        if (spans.length > 0) pieces = spanGaps([a[0], a[1]], [b[0], b[1]], spans);
      }
      if (matched) {
        // Off the stretches the neighbour's body has as an edge too.
        const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        const cuts = matchedStretches(a, b, seams, runCache);
        if (cuts.length > 0 && len > TOL) {
          pieces = pieces.flatMap(([t0, t1]) =>
            subtractIntervals(t0 * len, t1 * len, cuts.map(([lo, hi]): [number, number] => [lo, hi])).map(
              ([lo, hi]): [number, number] => [lo / len, hi / len],
            ),
          );
        }
      }
      if (pieces.length === 1 && pieces[0][0] === 0 && pieces[0][1] === 1) {
        out.push(a, b);
        continue;
      }
      for (const [t0, t1] of pieces) {
        out.push(
          [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0, a[2] + (b[2] - a[2]) * t0],
          [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1, a[2] + (b[2] - a[2]) * t1],
        );
      }
      continue;
    }
    if (near(a, b)) {
      // Vertical: off the height both walls share, where the side faces continue each other.
      const p: Vec2 = [a[0], a[1]];
      const cuts: [number, number][] = [];
      for (const s of seams) {
        if (!near(s.span[0], p) && !near(s.span[1], p)) continue;
        if (!flatJoinAt(p, s.span, ownPolys, ownHidden, s.byPolys, s.byHidden, cosSmooth)) continue;
        for (const [zlo, zhi] of solidZAt(p, s)) {
          const lo = Math.max(ownZ.min, zlo);
          const hi = Math.min(ownZ.max, zhi);
          if (hi > lo) cuts.push([lo, hi]);
        }
      }
      if (cuts.length === 0) {
        out.push(a, b);
        continue;
      }
      const z0 = Math.min(a[2], b[2]);
      const z1 = Math.max(a[2], b[2]);
      for (const [lo, hi] of subtractIntervals(z0, z1, cuts)) out.push([a[0], a[1], lo], [b[0], b[1], hi]);
      continue;
    }
    out.push(a, b);
  }
  return out;
};
