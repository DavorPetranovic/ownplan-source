/**
 * Wall junction resolution: automatic "wall cleanup" where walls meet (L
 * corners, T butts, X crossings, N-way hubs, chains meeting chains). Each wall
 * stays its own derived solid (per-wall pen/material/height/level); junctions
 * are resolved by adjusting the *derived* band, never the inputs. Nothing is
 * persisted: connectivity is read from baseline coincidence every derive.
 *
 * The resolver reads every wall as **runs** (one per baseline segment, straight
 * or curved) over a derived **node graph** (Phase 1):
 *
 *  1. **Nodes.** Every wall end (a "cap") is a node candidate; run ends within
 *     {@link NODE_TOL} cluster into one node, and a run whose interior passes
 *     within the tolerance is a *through* run there (a T host). A chain's
 *     interior vertex and a closed loop's seam are through spokes of their own
 *     wall: the wall wraps its own corner, visitors butt against it. A wall may
 *     meet itself. Since v77 a chain is stored as one wall per run sharing a
 *     `chainId`; where other walls reach one of its corners, the two runs of
 *     the chain meeting there pair into one through run the same way
 *     ({@link pairChainRuns}), so the corner still wraps.
 *  2. **Miter.** At a node with a cap, spokes are sorted by angle and each
 *     consecutive pair's facing faces meet at a corner (today's L and T). A cap
 *     against a through run meets that run's real face (curved hosts, chain
 *     vertices) and follows it between its corners. A corner further than
 *     {@link MITER_LIMIT} face offsets from the node (a wedge under about 14
 *     degrees for equal walls) or past a cap's own run (a bow tie) is dropped:
 *     that side stays square. Two caps nearly in line with no miter make a step
 *     (the weaker butts on the stronger's square end); at a node of three or
 *     more spokes where two caps lost their miter, every cap stays square. The
 *     priority clip settles the rest.
 *  3. **Hub.** Three or more caps enclose a hub polygon (the Y triangle, the +
 *     square), as do two or more caps onto one straight through run (a V onto
 *     a wall, closed by the wall's face): the highest-priority cap takes it.
 *  4. **Priority clip.** Any run still overlapping a run of another wall loses
 *     the overlap to the stronger one: a run that continues beats a run that
 *     ends inside the other, then the thicker wall, then the older wall. This
 *     cuts the weaker wall at an X crossing (it shows as pieces in plan and its
 *     3D volume excludes the crossing) and trims overshoots, ends landing on a
 *     face and near-miss ends (an end past the other band by no more than its
 *     own thickness still counts as ending there). Only walls that always show
 *     together clip each other (same renovation status and layer,
 *     {@link coVisible}). A small clipped-off piece that carries none of its
 *     wall's centre line (a crumb from a very sharp joint) goes to the wall
 *     that cut it.
 *  5. **Output.** Per wall, its run pieces as `polys` (outer + holes, CCW / CW),
 *     plus the drawable `strokes`: every boundary edge, minus spans covered by
 *     another wall, minus seams against a joined wall with the same material
 *     AND pen (a different material or pen still draws the seam).
 *
 * Pure functions over the model; memoized by model identity (a fresh model per
 * `commit`, like the pick spatial index). Across models (incremental scale,
 * stage 8) each storey's bands and layers are kept while their inputs are, so
 * a commit re-resolves only the storeys it touched (see `storeyBandCache`).
 */

import { type SceneModel, type Id, type Wall, LEVEL_0_ID } from '../types';
import {
  type Vec2,
  add,
  sub,
  scale,
  normalize,
  normalLeft,
  normalRight,
  dot,
  cross,
  length,
  equals,
} from '../geometry/vec2';
import { lineFromPoints, lineIntersection } from '../geometry/line';
import { pointInPolygon } from '../geometry/pointInPolygon';
import type { PolyWithHoles } from '../geometry/polyTypes';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { wallThickness, baseZOfWall, wallHeight } from '../model';
import { offsetPolyline, wallOffsets, wallBaselineRuns } from './outline';
import { isSealedTable } from '../deps/depsIndex';
import { sameSignature, sameValue } from '../sameValue';
import { freezeShared, registerPrune } from '../derived/cacheCare';

/** Node tolerance (mm, decided 2026-11-13): wall ends within 1 mm of each other,
 *  or of another run, join. Snapped ends are exact; this rescues unsnapped input. */
export const NODE_TOL = 1;
/** A miter corner further from its node than this many face offsets is a spike. */
const MITER_LIMIT = 8;
/** Areas below this (mm2) are float noise, not a real overlap. */
const AREA_EPS = 0.01;
/** A clipped-off piece below this many thickness² (and off the centre line) is a crumb. */
const CRUMB = 0.05;
/** Probe distance (mm) either side of a stroke when classifying it. */
const PROBE = 0.05;

export interface ResolvedBand {
  /**
   * The resolved body: disjoint pieces, each an outer ring (CCW) plus holes
   * (CW). One piece for an ordinary wall, one piece with a hole for a closed
   * loop, several pieces for a wall cut by a stronger wall at an X crossing.
   * Fill, pick, 3D mesh and projections read this.
   */
  polys: PolyWithHoles[];
  /**
   * One ring for callers that need a single outline: the band ring of an
   * unclipped wall (a closed loop's ring is cut open at its seam into a slit
   * polygon), else the outer ring of the largest piece.
   */
  ring: Vec2[];
  /** Drawable outline segments: hidden and same-look seam spans removed. */
  strokes: [Vec2, Vec2][];
  /**
   * The boundary spans left out of `strokes` (covered by another wall, or a
   * quiet seam between two walls of the same material and pen). Views that
   * outline the wall's body from another source (the plan cut's sliced mesh,
   * the below-cut projection) subtract these so they draw no line there
   * either; see {@link subtractSpans}.
   */
  hidden: [Vec2, Vec2][];
  /**
   * The wall behind each `hidden` span (same order): the 2D resolver is
   * height-blind, so a view that cuts or projects at a height keeps a span
   * hidden only where that neighbour actually meets the wall there.
   */
  hiddenBy: Id[];
  /** Set when the wall resolves to one piece with exactly one hole (a closed loop). */
  loops?: { outer: Vec2[]; hole: Vec2[] };
}

interface WallGeom {
  wall: Wall;
  /** Creation order (index in `model.walls`): the older wall wins a tie. */
  order: number;
  thickness: number;
  pts: Vec2[];
  /** Index in `pts` of each baseline vertex (run i = pts[starts[i]..starts[i+1]]). */
  starts: number[];
  off: { left: number; right: number };
  leftFace: Vec2[];
  rightFace: Vec2[];
  closed: boolean;
}

/** A run end or through pass incident to a node: a ray leaving it + its faces. */
interface Spoke {
  g: WallGeom;
  origin: Vec2; // the run's own point at the node (its faces are offset from here)
  dir: Vec2; // unit, pointing away from the node along the run
  leftOff: number;
  rightOff: number;
  cap: 'start' | 'end' | null; // which wall end this reshapes; null = passes through
  /** Chord length from `origin` to the far end of its run (a corner past it is a bow tie). */
  runLen: number;
  /**
   * The spoke's face polylines (spoke-left / spoke-right). For a cap: its own
   * faces from the node outward, within its run. For a through spoke: the
   * wall's whole face (a cap meeting it follows the real, possibly curved, face).
   */
  leftPoly: Vec2[];
  rightPoly: Vec2[];
  leftCorner: Vec2 | null;
  rightCorner: Vec2 | null;
  leftInfo: CornerInfo | null;
  rightInfo: CornerInfo | null;
  /** Shared by the two spokes of one chain's corner kept continuous (see {@link pairChainRuns}). */
  pair?: object;
}

/** How a cap's corner was found: face points it collapses, and where it sits on a host face. */
interface CornerInfo {
  /** Cap face points from the node end replaced by the corner (0 = only the end point). */
  trim: number;
  /** The through spoke's face the corner lies on, and its position there (segment + fraction). */
  host?: { poly: Vec2[]; param: number };
}

/** A reshaped wall end: its two face corners and any points between them. */
interface CapOverride {
  left: Vec2; // wall-left face end
  right: Vec2; // wall-right face end
  /** Extra cap points, ordered from the ring's previous vertex to its next. */
  extra: Vec2[];
  /** Face points from the wall end collapsed onto the corner (a curved cap that overran it). */
  trimLeft: number;
  trimRight: number;
}

interface Run {
  g: WallGeom;
  index: number;
  quad: Vec2[];
  box: Box;
  /** The wall's free ends this run carries (inside another band = it terminates there). */
  ends: Vec2[];
}

type Box = [number, number, number, number];

const cache = new WeakMap<SceneModel, Map<Id, ResolvedBand>>();

/** Resolved bands for every wall (junction cleanup applied), memoized per model. */
export const resolveWallBands = (model: SceneModel): Map<Id, ResolvedBand> => {
  let c = cache.get(model);
  if (!c) {
    c = computeResolvedBands(model);
    cache.set(model, c);
  }
  return c;
};

/** Convenience: the resolved outline ring of one wall (see {@link ResolvedBand.ring}). */
export const resolvedWallRing = (model: SceneModel, wallId: Id): Vec2[] =>
  resolveWallBands(model).get(wallId)?.ring ?? [];

/** Convenience: the resolved body pieces of one wall (see {@link ResolvedBand.polys}). */
export const resolvedWallPolys = (model: SceneModel, wallId: Id): PolyWithHoles[] =>
  resolveWallBands(model).get(wallId)?.polys ?? [];

/**
 * One height layer of a wall's body: the junction-resolved pieces it has from
 * `z0` up to `z1` (world mm). See {@link resolveWallLayers}.
 */
export interface WallLayer {
  z0: number;
  z1: number;
  polys: PolyWithHoles[];
}

const layerCache = new WeakMap<SceneModel, Map<Id, WallLayer[]>>();

/**
 * The height-aware wall bodies (gap G32), memoized per model: each wall's
 * resolved pieces as a stack of layers, bottom to top. Junction clean-up
 * applies only over the vertical range two walls share. Where a 900 mm wall
 * meets a 2700 mm wall, the tall wall takes the junction shape up to 900 and
 * its own unjoined section above it (no slot, its end face and corner kept),
 * and the short wall is resolved as before. A wall whose neighbours all share
 * its height range has one layer, equal to {@link resolveWallBands}. The 3D
 * mesh (and through it sections and the plan cut) reads these; the 2D plan
 * symbol keeps the height-blind {@link resolveWallBands}.
 */
export const resolveWallLayers = (model: SceneModel): Map<Id, WallLayer[]> => {
  let c = layerCache.get(model);
  if (!c) {
    c = computeWallLayers(model);
    layerCache.set(model, c);
  }
  return c;
};

/** Height tolerance (mm): wall tops or bases closer than this count as level. */
const LAYER_Z_TOL = 0.5;

const samePolys = (a: PolyWithHoles[], b: PolyWithHoles[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const sameRing = (r: Vec2[], q: Vec2[]) =>
    r.length === q.length && r.every((p, i) => Math.abs(p[0] - q[i][0]) <= 1e-6 && Math.abs(p[1] - q[i][1]) <= 1e-6);
  return a.every(
    (p, i) => sameRing(p.outer, b[i].outer) && p.holes.length === b[i].holes.length && p.holes.every((h, j) => sameRing(h, b[i].holes[j])),
  );
};

/**
 * Walls of one storey that can affect each other's junctions: their unjoined
 * bands, grown by their thickness and the node tolerance, touch (transitively).
 */
const junctionComponents = (geoms: WallGeom[]): WallGeom[][] => {
  const live = geoms.filter((g) => g.leftFace.length >= 2);
  const boxes = live.map((g) => {
    const b = boxOf([...g.leftFace, ...g.rightFace]);
    const m = g.thickness + NODE_TOL;
    return [b[0] - m, b[1] - m, b[2] + m, b[3] + m] as Box;
  });
  const parent = live.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const order = live.map((_, i) => i).sort((i, j) => boxes[i][0] - boxes[j][0]);
  for (let a = 0; a < order.length; a++) {
    const i = order[a];
    for (let b = a + 1; b < order.length; b++) {
      const j = order[b];
      if (boxes[j][0] > boxes[i][2]) break;
      if (boxes[i][1] <= boxes[j][3] && boxes[j][1] <= boxes[i][3]) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, WallGeom[]>();
  live.forEach((g, i) => {
    const r = find(i);
    const list = groups.get(r);
    if (list) list.push(g);
    else groups.set(r, [g]);
  });
  return [...groups.values()];
};

/** One storey's layers (geoms in table order, `base` holding their resolved bands), written into `out`. */
const storeyLayers = (model: SceneModel, geoms: WallGeom[], base: Map<Id, ResolvedBand>, out: Map<Id, WallLayer[]>): void => {
  const range = new Map<WallGeom, [number, number]>();
  for (const g of geoms) {
    const z0 = baseZOfWall(model, g.wall.id);
    range.set(g, [z0, z0 + wallHeight(model, g.wall)]);
  }
  const whole = (g: WallGeom) => {
    const [z0, z1] = range.get(g)!;
    out.set(g.wall.id, [{ z0, z1, polys: base.get(g.wall.id)?.polys ?? [] }]);
  };
  for (const g of geoms) whole(g);
  for (const comp of junctionComponents(geoms)) {
    if (comp.length < 2) continue;
    const [a0, a1] = range.get(comp[0])!;
    const level = comp.every((g) => {
      const [z0, z1] = range.get(g)!;
      return Math.abs(z0 - a0) <= LAYER_Z_TOL && Math.abs(z1 - a1) <= LAYER_Z_TOL;
    });
    if (level) continue;
    // Breakpoints: every base and top in the group (near-equal heights merge).
    const zs: number[] = [];
    for (const z of comp.flatMap((g) => range.get(g)!).sort((x, y) => x - y)) {
      if (zs.length === 0 || z - zs[zs.length - 1] > LAYER_Z_TOL) zs.push(z);
    }
    const layers = new Map<WallGeom, WallLayer[]>();
    for (let i = 0; i + 1 < zs.length; i++) {
      const lo = zs[i];
      const hi = zs[i + 1];
      const mid = (lo + hi) / 2;
      const present = comp.filter((g) => {
        const [z0, z1] = range.get(g)!;
        return z0 < mid && z1 > mid;
      });
      if (present.length === 0) continue;
      let res = base;
      if (present.length < comp.length) {
        res = new Map();
        resolveLevelGroup(present, res);
      }
      for (const g of present) {
        const polys = res.get(g.wall.id)?.polys ?? [];
        const list = layers.get(g) ?? [];
        const prev = list[list.length - 1];
        if (prev && Math.abs(prev.z1 - lo) <= LAYER_Z_TOL && samePolys(prev.polys, polys)) prev.z1 = hi;
        else list.push({ z0: lo, z1: hi, polys });
        layers.set(g, list);
      }
    }
    for (const [g, list] of layers) {
      // The wall's own base and top stand exactly (breakpoints merged within the tolerance).
      const [z0, z1] = range.get(g)!;
      list[0].z0 = z0;
      list[list.length - 1].z1 = z1;
      out.set(g.wall.id, list);
    }
  }
};

/** The full recompute of every wall's layers over `base` (default: bands resolved afresh, the oracle). */
export const computeWallLayersFull = (model: SceneModel, base: Map<Id, ResolvedBand> = computeResolvedBandsFull(model)): Map<Id, WallLayer[]> => {
  const out = new Map<Id, WallLayer[]>();
  for (const geoms of levelGroups(model).values()) storeyLayers(model, geoms, base, out);
  return out;
};

/** Per storey: the inputs its layers were computed from (per wall: band, record, order, thickness, base, top) and the layers. */
const storeyLayerCache = new Map<Id, { sig: unknown[]; layers: Map<Id, WallLayer[]> }>();

const computeWallLayers = (model: SceneModel): Map<Id, WallLayer[]> => {
  if (!isSealedTable(model.walls)) return computeWallLayersFull(model, resolveWallBands(model));
  const base = resolveWallBands(model);
  const out = new Map<Id, WallLayer[]>();
  for (const [lvl, inp] of storeyInputs(model)) {
    const sig: unknown[] = [];
    inp.walls.forEach((w, i) => {
      const z0 = baseZOfWall(model, w.id);
      sig.push(base.get(w.id), w, inp.orders[i], inp.thickness[i], z0, z0 + wallHeight(model, w));
    });
    const hit = storeyLayerCache.get(lvl);
    let res: Map<Id, WallLayer[]>;
    if (hit && sameSignature(hit.sig, sig)) {
      res = hit.layers;
      storeyStats.layersReused++;
    } else {
      res = new Map();
      storeyLayers(model, storeyGeoms(inp), base, res);
      if (hit) for (const [id, l] of res) if (hit.layers.has(id) && sameValue(hit.layers.get(id), l)) res.set(id, hit.layers.get(id)!);
      for (const l of res.values()) freezeShared(l);
      storeyLayerCache.set(lvl, { sig, layers: res });
      storeyStats.layersResolved++;
    }
    for (const [id, l] of res) out.set(id, l);
  }
  return out;
};

/** True when `p` lies inside a piece (inside its outer ring, outside its holes). */
export const pointInPolys = (p: Vec2, polys: PolyWithHoles[]): boolean =>
  polys.some((q) => pointInPolygon(p, q.outer) && !q.holes.some((h) => pointInPolygon(p, h)));

const near = (a: Vec2, b: Vec2): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= NODE_TOL;

const signedArea = (ring: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

const polysArea = (ps: PolyWithHoles[]): number =>
  ps.reduce((s, p) => s + Math.abs(signedArea(p.outer)) - p.holes.reduce((h, r) => h + Math.abs(signedArea(r)), 0), 0);

const boxOf = (pts: Vec2[]): Box => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    if (p[0] < x0) x0 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[0] > x1) x1 = p[0];
    if (p[1] > y1) y1 = p[1];
  }
  return [x0, y0, x1, y1];
};

/** Boxes overlap by more than `m` (negative `m` = also when within -m of touching). */
const boxesOverlap = (a: Box, b: Box, m = 1e-6): boolean =>
  a[0] < b[2] - m && b[0] < a[2] - m && a[1] < b[3] - m && b[1] < a[3] - m;

const distToSegment = (p: Vec2, a: Vec2, b: Vec2): { d: number; t: number; len: number } => {
  const ab = sub(b, a);
  const len = length(ab);
  if (len < 1e-12) return { d: length(sub(p, a)), t: 0, len };
  const t = Math.max(0, Math.min(len, dot(sub(p, a), ab) / len));
  const q = add(a, scale(ab, t / len));
  return { d: length(sub(p, q)), t, len };
};

const distToRing = (p: Vec2, ring: Vec2[]): number => {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) best = Math.min(best, distToSegment(p, ring[i], ring[(i + 1) % ring.length]).d);
  return best;
};

/**
 * Two walls that always show together: same renovation status (absent =
 * existing) and same layer. Only these cut each other in the priority clip or
 * hide each other's outline: the resolver is cached per model, with no view, so
 * a wall that a renovation filter or a hidden layer can remove on its own must
 * never take area or lines from another wall (it would leave a hole where it
 * is hidden). Miters and hubs still form across them, as before Phase 1.
 */
const coVisible = (a: Wall, b: Wall): boolean =>
  (a.renovation ?? 'existing') === (b.renovation ?? 'existing') && (a.layerId ?? null) === (b.layerId ?? null);

/** Two walls whose seam is not drawn: same material AND same pen (decided 2026-11-13). */
const sameLook = (a: Wall, b: Wall): boolean =>
  (a.materialId ?? null) === (b.materialId ?? null) && (a.penId ?? null) === (b.penId ?? null);

/** The face support line of a spoke (left or right), as an infinite line. */
const faceLine = (s: Spoke, side: 'left' | 'right') => {
  const n = side === 'left' ? scale(normalLeft(s.dir), s.leftOff) : scale(normalRight(s.dir), s.rightOff);
  const base = add(s.origin, n);
  return lineFromPoints(base, add(base, s.dir));
};

/** Does polyline `line` pass through the interior of `piece` (a vertex inside, or a segment crossing its edge)? */
const carriesLine = (piece: PolyWithHoles, line: Vec2[]): boolean => {
  if (line.some((q) => pointInPolys(q, [piece]))) return true;
  for (const r of [piece.outer, ...piece.holes]) {
    for (let i = 0; i < r.length; i++) {
      const c = r[i];
      const d = r[(i + 1) % r.length];
      for (let j = 0; j + 1 < line.length; j++) if (crossParam(line[j], line[j + 1], c, d) !== null) return true;
    }
  }
  return false;
};

/** A ring without consecutive repeated points (wrap included). */
const dropRepeats = (r: Vec2[]): Vec2[] => {
  const out: Vec2[] = [];
  for (const p of r) {
    const q = out[out.length - 1];
    if (!q || Math.abs(q[0] - p[0]) > 1e-9 || Math.abs(q[1] - p[1]) > 1e-9) out.push(p);
  }
  while (out.length > 1 && Math.abs(out[0][0] - out[out.length - 1][0]) <= 1e-9 && Math.abs(out[0][1] - out[out.length - 1][1]) <= 1e-9)
    out.pop();
  return out;
};

/**
 * Where a cap's face `F` (from the node outward, its first segment extended
 * back past the node) first meets the polyline `H` (a through run's face).
 * Prefers the first hit along `F` beyond its node point; else the hit on the
 * extension nearest that point. `trim` = the F segment hit (the face points
 * before it collapse onto the corner); `param` = segment + fraction along H.
 */
const capFaceHit = (F: Vec2[], H: Vec2[]): { pt: Vec2; trim: number; param: number } | null => {
  let best: { pt: Vec2; trim: number; param: number; pos: number } | null = null;
  let walked = 0;
  for (let j = 0; j + 1 < F.length; j++) {
    const a = F[j];
    const r = sub(F[j + 1], a);
    const len = length(r);
    if (len < 1e-9) continue;
    for (let h = 0; h + 1 < H.length; h++) {
      const c = H[h];
      const q = sub(H[h + 1], c);
      const denom = cross(r, q);
      if (Math.abs(denom) < 1e-12) continue;
      const t = cross(sub(c, a), q) / denom;
      const u = cross(sub(c, a), r) / denom;
      if (u < -1e-9 || u > 1 + 1e-9 || t > 1 + 1e-9 || (j > 0 && t < -1e-9)) continue;
      const pos = walked + t * len;
      const better = !best || (pos >= 0 ? best.pos < 0 || pos < best.pos : best.pos < 0 && pos > best.pos);
      if (better) best = { pt: add(a, scale(r, t)), trim: j, param: h + Math.min(1, Math.max(0, u)), pos };
    }
    walked += len;
    if (best && best.pos >= 0) break; // later segments only lie further along F
  }
  return best ? { pt: best.pt, trim: best.trim, param: best.param } : null;
};

/** The vertices of polyline `H` strictly between positions `from` and `to` (segment + fraction), in that order. */
const faceBetween = (H: Vec2[], from: number, to: number): Vec2[] => {
  const out: Vec2[] = [];
  if (from < to) for (let i = Math.floor(from + 1e-9) + 1; i < to - 1e-9; i++) out.push(H[i]);
  else for (let i = Math.ceil(from - 1e-9) - 1; i > to + 1e-9; i--) out.push(H[i]);
  return out;
};

/** The full recompute of every wall's band (the oracle; also the path for an unsealed walls table). */
export const computeResolvedBandsFull = (model: SceneModel): Map<Id, ResolvedBand> => {
  const out = new Map<Id, ResolvedBand>();
  for (const geoms of levelGroups(model).values()) resolveLevelGroup(geoms, out);
  return out;
};

/**
 * Per storey (incremental scale, stage 8): the inputs its bands were resolved
 * from and the bands, in the order the resolver wrote them. A storey's bands
 * read only its own walls: each wall's record, its creation order (index in
 * `model.walls`, which breaks ties and pairs chain runs) and its thickness
 * (wall type, parameter or own value), so a storey whose list of
 * (record, order, thickness) is unchanged keeps its bands. A recomputed
 * storey keeps the old object of every band whose value did not change.
 * Records compare by identity first, so the walls table must be sealed (the
 * store's models, frozen models); any other model resolves in full.
 */
const storeyBandCache = new Map<Id, { sig: unknown[]; bands: Map<Id, ResolvedBand> }>();

/** Storeys resolved and reused since the last reset (tests, probes). */
export const storeyStats = { bandsResolved: 0, bandsReused: 0, layersResolved: 0, layersReused: 0 };

/** Storeys held by the band and layer caches (tests). */
export const storeyCacheKeys = (): { bands: Id[]; layers: Id[] } => ({ bands: [...storeyBandCache.keys()], layers: [...storeyLayerCache.keys()] });

/** Forget the per-storey caches (tests; a cold derive). */
export const clearStoreyCaches = (): void => {
  storeyBandCache.clear();
  storeyLayerCache.clear();
  componentBandCache.clear();
  componentStats.resolved = componentStats.reused = 0;
  storeyStats.bandsResolved = storeyStats.bandsReused = storeyStats.layersResolved = storeyStats.layersReused = 0;
};

// Drop the storeys a new walls table no longer has (derived/cacheCare.ts).
registerPrune({
  name: 'wall storeys',
  table: (m) => m.walls,
  sweep: (m) => {
    const live = new Set<Id>();
    for (const w of Object.values(m.walls ?? {})) live.add(w.levelId ?? LEVEL_0_ID);
    for (const c of [storeyBandCache, storeyLayerCache, componentBandCache]) for (const lvl of [...c.keys()]) if (!live.has(lvl)) c.delete(lvl);
  },
});

interface StoreyInputs {
  walls: Wall[];
  orders: number[];
  thickness: number[];
}

/** The walls of each storey with their order and thickness, storeys in order of first appearance. */
const storeyInputs = (model: SceneModel): Map<Id, StoreyInputs> => {
  const byLevel = new Map<Id, StoreyInputs>();
  let order = 0;
  for (const wall of Object.values(model.walls)) {
    const lvl = wall.levelId ?? LEVEL_0_ID;
    let inp = byLevel.get(lvl);
    if (!inp) byLevel.set(lvl, (inp = { walls: [], orders: [], thickness: [] }));
    inp.walls.push(wall);
    inp.orders.push(order++);
    inp.thickness.push(wallThickness(model, wall));
  }
  return byLevel;
};

const storeyGeoms = (inp: StoreyInputs): WallGeom[] => inp.walls.map((w, i) => wallGeom(w, inp.orders[i], inp.thickness[i]));

/**
 * Per storey and junction component (stage 17): the bands of each group of
 * walls that can touch, keyed by the component's walls. A storey whose walls
 * changed re-resolves only the components whose walls, order or thickness
 * changed; walls of two components never meet, so a component resolves
 * alone exactly as inside its storey (the piece index keeps the storey's cell
 * size). Bands are written in the storey's wall order, as the storey resolver
 * writes them.
 */
const componentBandCache = new Map<Id, Map<string, { sig: unknown[]; bands: Map<Id, ResolvedBand> }>>();

/** Junction components resolved and reused (tests, probes). */
export const componentStats = { resolved: 0, reused: 0 };

const resolveStoreyByComponents = (
  lvl: Id,
  inp: StoreyInputs,
  out: Map<Id, ResolvedBand>,
): void => {
  const geoms = storeyGeoms(inp);
  const thick = geoms.map((g) => g.thickness);
  const cell = pieceCell(thick);
  const sigOf = new Map<WallGeom, unknown[]>();
  geoms.forEach((g, i) => sigOf.set(g, [inp.walls[i], inp.orders[i], inp.thickness[i]]));
  const comps = junctionComponents(geoms);
  const inComp = new Set(comps.flat());
  for (const g of geoms) if (!inComp.has(g)) comps.push([g]);
  const prev = componentBandCache.get(lvl) ?? new Map<string, { sig: unknown[]; bands: Map<Id, ResolvedBand> }>();
  const next = new Map<string, { sig: unknown[]; bands: Map<Id, ResolvedBand> }>();
  const tmp = new Map<Id, ResolvedBand>();
  for (const comp of comps) {
    // Storey order inside the component (the resolver's tie-breaks read it).
    comp.sort((a, b) => a.order - b.order);
    const key = comp.map((g) => g.wall.id).join('|');
    // The storey's index cell size is an input too (it orders the index's answers).
    const sig = [cell, ...comp.flatMap((g) => sigOf.get(g)!)];
    const hit = prev.get(key);
    if (hit && sameSignature(hit.sig, sig)) {
      for (const [id, b] of hit.bands) tmp.set(id, b);
      next.set(key, hit);
      componentStats.reused++;
      continue;
    }
    const bands = new Map<Id, ResolvedBand>();
    resolveLevelGroup(comp, bands, thick);
    next.set(key, { sig, bands });
    for (const [id, b] of bands) tmp.set(id, b);
    componentStats.resolved++;
  }
  componentBandCache.set(lvl, next);
  for (const g of geoms) {
    const b = tmp.get(g.wall.id);
    if (b) out.set(g.wall.id, b);
  }
};

const computeResolvedBands = (model: SceneModel): Map<Id, ResolvedBand> => {
  if (!isSealedTable(model.walls)) return computeResolvedBandsFull(model);
  const out = new Map<Id, ResolvedBand>();
  for (const [lvl, inp] of storeyInputs(model)) {
    const sig: unknown[] = [];
    inp.walls.forEach((w, i) => sig.push(w, inp.orders[i], inp.thickness[i]));
    const hit = storeyBandCache.get(lvl);
    let res: Map<Id, ResolvedBand>;
    if (hit && sameSignature(hit.sig, sig)) {
      res = hit.bands;
      storeyStats.bandsReused++;
    } else {
      res = new Map();
      resolveStoreyByComponents(lvl, inp, res);
      if (hit) for (const [id, b] of res) if (hit.bands.has(id) && sameValue(hit.bands.get(id), b)) res.set(id, hit.bands.get(id)!);
      for (const b of res.values()) freezeShared(b);
      storeyBandCache.set(lvl, { sig, bands: res });
      storeyStats.bandsResolved++;
    }
    for (const [id, b] of res) out.set(id, b);
  }
  return out;
};

/** One wall's geometry for the resolver. */
const wallGeom = (wall: Wall, order: number, t: number): WallGeom => {
  // Curved runs tessellate here so miters and faces follow the curve; a
  // straight wall keeps its baseline (no added vertices).
  const { pts, starts } = wallBaselineRuns(wall);
  const ok = pts.length >= 2 && t > 0;
  const off = ok ? wallOffsets(wall.justification, t) : { left: 0, right: 0 };
  return {
    wall,
    order,
    thickness: t,
    pts,
    starts,
    off,
    leftFace: ok ? offsetPolyline(pts, off.left) : [],
    rightFace: ok ? offsetPolyline(pts, -off.right) : [],
    // Same closed-loop test as offsetPolyline, so the faces miter the seam.
    closed: pts.length >= 4 && equals(pts[0], pts[pts.length - 1]),
  };
};

/** Every wall's geometry, grouped by storey (walls only join others on the same storey). */
const levelGroups = (model: SceneModel): Map<Id, WallGeom[]> => {
  const byLevel = new Map<Id, WallGeom[]>();
  for (const [lvl, inp] of storeyInputs(model)) byLevel.set(lvl, storeyGeoms(inp));
  return byLevel;
};

/**
 * Every spoke incident to node `p` across `geoms`. A run end within the node
 * tolerance contributes one spoke; a run passing within the tolerance through
 * its interior contributes two (both directions). A spoke is a `cap` only at a
 * wall's free start/end (a closed loop has none).
 */
const spokesAt = (geoms: WallGeom[], p: Vec2): Spoke[] => {
  const out: Spoke[] = [];
  const P = boxOf([p]);
  for (const g of geoms) {
    if (g.leftFace.length < 2) continue;
    const { pts, starts, off } = g;
    const last = pts.length - 1;
    for (let r = 0; r + 1 < starts.length; r++) {
      const a = starts[r];
      const b = starts[r + 1];
      if (b <= a) continue;
      const runBox = boxOf(pts.slice(a, b + 1));
      if (!boxesOverlap(runBox, P, -NODE_TOL)) continue;
      const atStart = near(pts[a], p);
      const atEnd = near(pts[b], p);
      const chord = length(sub(pts[b], pts[a]));
      const blank = { leftCorner: null, rightCorner: null, leftInfo: null, rightInfo: null };
      if (atStart) {
        const d = normalize(sub(pts[a + 1], pts[a]));
        const cap = a === 0 && !g.closed ? 'start' : null;
        if (d[0] !== 0 || d[1] !== 0)
          out.push({
            g,
            origin: pts[a],
            dir: d,
            leftOff: off.left,
            rightOff: off.right,
            cap,
            runLen: chord,
            leftPoly: cap ? g.leftFace.slice(a, b + 1) : g.leftFace,
            rightPoly: cap ? g.rightFace.slice(a, b + 1) : g.rightFace,
            ...blank,
          });
      }
      if (atEnd) {
        // Leaving the node backwards: dir = -draw, so left/right faces swap.
        const d = normalize(sub(pts[b - 1], pts[b]));
        const cap = b === last && !g.closed ? 'end' : null;
        if (d[0] !== 0 || d[1] !== 0)
          out.push({
            g,
            origin: pts[b],
            dir: d,
            leftOff: off.right,
            rightOff: off.left,
            cap,
            runLen: chord,
            leftPoly: cap ? g.rightFace.slice(a, b + 1).reverse() : g.rightFace,
            rightPoly: cap ? g.leftFace.slice(a, b + 1).reverse() : g.leftFace,
            ...blank,
          });
      }
      if (atStart || atEnd) continue;
      // Interior pass (T host / X leg): the nearest sub-segment within tolerance.
      for (let k = a; k < b; k++) {
        const { d, t, len } = distToSegment(p, pts[k], pts[k + 1]);
        if (d > NODE_TOL || len < 1e-9) continue;
        const D = normalize(sub(pts[k + 1], pts[k]));
        const o = add(pts[k], scale(D, t));
        const fwd = { leftOff: off.left, rightOff: off.right, leftPoly: g.leftFace, rightPoly: g.rightFace };
        const bwd = { leftOff: off.right, rightOff: off.left, leftPoly: g.rightFace, rightPoly: g.leftFace };
        out.push({ g, origin: o, dir: D, cap: null, runLen: length(sub(pts[b], o)), ...fwd, ...blank });
        out.push({ g, origin: o, dir: scale(D, -1), cap: null, runLen: length(sub(pts[a], o)), ...bwd, ...blank });
        break;
      }
    }
  }
  return out;
};

/**
 * A wall's own continuity across separate walls (v77, walls stored as
 * segments): at a node three or more spokes reach, the end of one wall and the
 * start of the next wall of the same drawn chain ({@link Wall.chainId}, equal
 * offsets) become one through run, as the chain's interior vertex was before
 * v77. The chain wraps its corner (both ends take the corner's miter points)
 * and every other wall at the node butts against its faces. Consecutive runs
 * (creation order) pair first; a pair whose corner would spike is left alone.
 */
const pairChainRuns = (spokes: Spoke[], caps: Map<Id, { start?: CapOverride; end?: CapOverride }>): void => {
  const cands: [Spoke, Spoke][] = [];
  for (const s of spokes) {
    const chain = s.g.wall.chainId;
    if (s.cap !== 'end' || !chain) continue;
    for (const t of spokes) {
      if (t.cap !== 'start' || t.g === s.g || t.g.wall.chainId !== chain) continue;
      if (Math.abs(s.g.off.left - t.g.off.left) > 1e-6 || Math.abs(s.g.off.right - t.g.off.right) > 1e-6) continue;
      cands.push([s, t]);
    }
  }
  const rank = ([s, t]: [Spoke, Spoke]) => (t.g.order - s.g.order === 1 ? 0 : 1);
  cands.sort((a, b) => rank(a) - rank(b));
  const used = new Set<Spoke>();
  for (const [s, t] of cands) {
    if (used.has(s) || used.has(t)) continue;
    const ns = s.g.pts.length - 1;
    const node = s.g.pts[ns];
    const path = [...s.g.pts.slice(0, ns), node, ...t.g.pts.slice(1)];
    const L = offsetPolyline(path, s.g.off.left);
    const R = offsetPolyline(path, -s.g.off.right);
    const reach = Math.max(s.g.off.left, s.g.off.right, 1) * MITER_LIMIT;
    if (!L[ns] || !R[ns] || length(sub(L[ns], node)) > reach || length(sub(R[ns], node)) > reach) continue;
    used.add(s);
    used.add(t);
    const token = {};
    // s leaves the node backwards along its wall (spoke-left = wall-right), t forwards.
    Object.assign(s, { cap: null, leftPoly: R, rightPoly: L, pair: token });
    Object.assign(t, { cap: null, leftPoly: L, rightPoly: R, pair: token });
    const corner = (): CapOverride => ({ left: L[ns], right: R[ns], extra: [], trimLeft: 0, trimRight: 0 });
    const cs = caps.get(s.g.wall.id) ?? {};
    cs.end = corner();
    caps.set(s.g.wall.id, cs);
    const ct = caps.get(t.g.wall.id) ?? {};
    ct.start = corner();
    caps.set(t.g.wall.id, ct);
  }
};

/** Higher priority first: thicker, then older. */
const strongerWall = (a: WallGeom, b: WallGeom): boolean =>
  a.thickness !== b.thickness ? a.thickness > b.thickness : a.order < b.order;

/** Resolve junctions among one storey's walls, writing each into `out`. */
const resolveLevelGroup = (geoms: WallGeom[], out: Map<Id, ResolvedBand>, indexThicknesses: number[] = geoms.map((g) => g.thickness)): void => {
  // --- Nodes: cluster every free wall end within the tolerance ---
  const nodes: Vec2[] = [];
  for (const g of geoms) {
    if (g.leftFace.length < 2 || g.closed) continue;
    for (const p of [g.pts[0], g.pts[g.pts.length - 1]]) if (!nodes.some((q) => near(p, q))) nodes.push(p);
  }

  // --- Miter (+ hub) at every node: per-wall cap overrides ---
  const caps = new Map<Id, { start?: CapOverride; end?: CapOverride }>();
  const selfTouch = new Set<Id>();
  for (const p of nodes) {
    const spokes = spokesAt(geoms, p);
    if (spokes.length >= 3) pairChainRuns(spokes, caps);
    if (spokes.length < 2 || !spokes.some((s) => s.cap)) continue;
    // A wall meeting itself (self T, near-closed loop) unions its runs below.
    for (const s of spokes) {
      if (s.cap && spokes.some((o) => o !== s && o.g === s.g)) selfTouch.add(s.g.wall.id);
    }

    // `+ 0` folds -0 so due west always sorts at +pi.
    const ang = (s: Spoke) => Math.atan2(s.dir[1] + 0, s.dir[0] + 0);
    // Collinear spokes keep a stable order (wall creation order).
    spokes.sort((a, b) => ang(a) - ang(b) || a.g.order - b.g.order);
    const k = spokes.length;
    for (let i = 0; i < k; i++) {
      const s = spokes[i];
      const next = spokes[(i + 1) % k];
      // The wedge between s (lower angle) and next (CCW) is bounded by s's LEFT
      // face and next's RIGHT face; their meet is the shared corner. A cap
      // against a through run meets that run's real face (curved hosts, chain
      // vertices); two caps meet on their face lines.
      let corner: Vec2 | null = null;
      let sInfo: CornerInfo | null = null;
      let nInfo: CornerInfo | null = null;
      if (s.cap && !next.cap) {
        const h = capFaceHit(s.leftPoly, next.rightPoly);
        if (h) {
          corner = h.pt;
          sInfo = { trim: h.trim, host: { poly: next.rightPoly, param: h.param } };
        }
      } else if (!s.cap && next.cap) {
        const h = capFaceHit(next.rightPoly, s.leftPoly);
        if (h) {
          corner = h.pt;
          nInfo = { trim: h.trim, host: { poly: s.leftPoly, param: h.param } };
        }
      }
      if (!corner) corner = lineIntersection(faceLine(s, 'left'), faceLine(next, 'right'));
      // Miter limit: a corner far out is a spike (a sliver wedge); a corner past
      // a cap's own run is a bow tie (collinear walls of unequal thickness).
      const reach = Math.max(s.leftOff, s.rightOff, next.leftOff, next.rightOff, 1) * MITER_LIMIT;
      const pastRun = (t: Spoke, c: Vec2) => t.cap !== null && dot(sub(c, t.origin), t.dir) >= t.runLen;
      if (corner && (length(sub(corner, p)) > reach || pastRun(s, corner) || pastRun(next, corner))) corner = null;
      s.leftCorner = corner;
      next.rightCorner = corner;
      s.leftInfo = corner ? (sInfo ?? { trim: 0 }) : null;
      next.rightInfo = corner ? (nInfo ?? { trim: 0 }) : null;
    }
    // Three or more spokes where two caps lost their miter (a sliver wedge):
    // the remaining corners no longer meet the square ends, so every cap at the
    // node stays square and the priority clip settles the overlaps.
    if (k >= 3 && spokes.some((s, i) => s.cap && spokes[(i + 1) % k].cap && !s.leftCorner)) {
      for (const s of spokes) {
        s.leftCorner = s.rightCorner = null;
        s.leftInfo = s.rightInfo = null;
      }
    }

    // Hub: 3+ spokes, at least one cap, every corner finite except between the
    // two halves of one straight through run (a V or K of caps onto a wall) →
    // the strongest cap takes the polygon the corners enclose.
    let hubWinner = -1;
    const corners = spokes.map((s) => s.leftCorner);
    const throughPair = (i: number) => {
      const s = spokes[i];
      const n = spokes[(i + 1) % k];
      const same = s.g === n.g || (!!s.pair && s.pair === n.pair);
      return !s.cap && !n.cap && same && dot(s.dir, n.dir) < -1 + 1e-9;
    };
    const pairs = spokes.map((_, i) => throughPair(i));
    // A bent through run (a chain's corner, or two runs of one chain paired by
    // pairChainRuns) with the caps on its outer side: the hub is bounded by that
    // outer face between the two caps next to it, not by the inner corner
    // (without this, two caps on the outside of a chain corner left a void).
    const bendAt = (i: number) => {
      const s = spokes[i];
      const n = spokes[(i + 1) % k];
      const same = s.g === n.g || (!!s.pair && s.pair === n.pair);
      return !s.cap && !n.cap && same && !pairs[i];
    };
    const bends = spokes.map((_, i) => bendAt(i));
    let bent = bends.filter(Boolean).length === 1 && !pairs.some(Boolean) ? bends.indexOf(true) : -1;
    let bentFace: Vec2[] = [];
    if (bent >= 0 && k >= 4) {
      const after = spokes[(bent + 2) % k].rightInfo?.host; // corner bent+1: through -> cap
      const before = spokes[(bent - 1 + k) % k].leftInfo?.host; // corner bent-1: cap -> through
      if (after && before && after.poly === before.poly) bentFace = faceBetween(after.poly, after.param, before.param);
      else bent = -1;
    } else bent = -1;
    const throughOk =
      spokes.every((s, i) => s.cap || pairs[i] || pairs[(i - 1 + k) % k] || i === bent || i === (bent + 1) % k) &&
      pairs.filter(Boolean).length <= 1;
    if (k >= 3 && throughOk && corners.every((c, i) => c !== null || pairs[i] || i === bent)) {
      const hub = corners.flatMap((c, i) => (i === bent ? [...bentFace].reverse() : c ? [c] : []));
      if (hub.length >= 3 && Math.abs(signedArea(hub)) > AREA_EPS) {
        for (let i = 0; i < k; i++) {
          if (spokes[i].cap && (hubWinner < 0 || strongerWall(spokes[i].g, spokes[hubWinner].g))) hubWinner = i;
        }
      }
    }

    // Step: two caps nearly in line whose miter was dropped (unequal
    // thicknesses). The stronger end stays square; the weaker one butts on that
    // square end, so no wedge notch opens between them.
    let stepEnd: { origin: Vec2; normal: Vec2 } | null = null;
    let stepWeaker: Spoke | null = null;
    if (k === 2 && spokes[0].cap && spokes[1].cap && !corners[0] && !corners[1] && dot(spokes[0].dir, spokes[1].dir) < -0.9) {
      const [st, wk] = strongerWall(spokes[0].g, spokes[1].g) ? [spokes[0], spokes[1]] : [spokes[1], spokes[0]];
      stepEnd = { origin: st.origin, normal: normalLeft(st.dir) };
      stepWeaker = wk;
    }
    const onStep = (s: Spoke, side: 'left' | 'right'): Vec2 | null => {
      if (!stepEnd || s !== stepWeaker) return null;
      const c = lineIntersection(faceLine(s, side), lineFromPoints(stepEnd.origin, add(stepEnd.origin, stepEnd.normal)));
      const reach = Math.max(s.leftOff, s.rightOff, 1) * MITER_LIMIT;
      return c && length(sub(c, p)) <= reach ? c : null;
    };

    for (let i = 0; i < k; i++) {
      const s = spokes[i];
      if (!s.cap) continue; // through run: not reshaped
      // A side with no finite miter stays square at the wall's end.
      const lc = s.leftCorner ?? onStep(s, 'left') ?? add(s.origin, scale(normalLeft(s.dir), s.leftOff));
      const rc = s.rightCorner ?? onStep(s, 'right') ?? add(s.origin, scale(normalRight(s.dir), s.rightOff));
      const trimL = s.leftInfo?.trim ?? 0;
      const trimR = s.rightInfo?.trim ?? 0;
      // Cap points from the spoke's right corner to its left corner: around the
      // hub, or along a host face both corners lie on (a curved host's face).
      let between: Vec2[] = [];
      if (i === hubWinner) {
        for (let j = 2; j < k; j++) {
          const at = (i - j + k) % k;
          const c = corners[at];
          if (at === bent) between.push(...bentFace);
          else if (c) between.push(c);
        }
      } else {
        const hr = s.rightInfo?.host;
        const hl = s.leftInfo?.host;
        if (hr && hl && hr.poly === hl.poly) between = faceBetween(hr.poly, hr.param, hl.param);
      }
      const prev = caps.get(s.g.wall.id) ?? {};
      // START cap: spoke-left = wall-left, ring runs right → left across it.
      // END cap: spoke reversed, spoke-left = wall-right, ring runs left → right
      // across it, which is again spoke-right → spoke-left.
      if (s.cap === 'start') prev.start = { left: lc, right: rc, extra: between, trimLeft: trimL, trimRight: trimR };
      else prev.end = { left: rc, right: lc, extra: between, trimLeft: trimR, trimRight: trimL };
      caps.set(s.g.wall.id, prev);
    }
  }

  // --- Rings and run quads (cap overrides applied to the faces) ---
  const rings = new Map<Id, Vec2[]>();
  const runsOf = new Map<Id, Run[]>();
  const allRuns: Run[] = [];
  for (const g of geoms) {
    const id = g.wall.id;
    if (g.leftFace.length < 2) {
      rings.set(id, []);
      runsOf.set(id, []);
      continue;
    }
    const left = g.leftFace.map((p) => [p[0], p[1]] as Vec2);
    const right = g.rightFace.map((p) => [p[0], p[1]] as Vec2);
    const last = left.length - 1;
    const ov = caps.get(id);
    if (ov?.start) {
      for (let i = 0; i <= ov.start.trimLeft; i++) left[i] = ov.start.left;
      for (let i = 0; i <= ov.start.trimRight; i++) right[i] = ov.start.right;
    }
    if (ov?.end) {
      for (let i = 0; i <= ov.end.trimLeft; i++) left[last - i] = ov.end.left;
      for (let i = 0; i <= ov.end.trimRight; i++) right[last - i] = ov.end.right;
    }
    const startExtra = ov?.start?.extra ?? [];
    const endExtra = ov?.end?.extra ?? [];
    // A capped wall drops repeated points (collapsed trims, a corner on a face vertex).
    const tidy = (r: Vec2[]) => (ov ? dropRepeats(r) : r);
    rings.set(id, tidy([...left, ...endExtra, ...[...right].reverse(), ...startExtra]));

    const runs: Run[] = [];
    for (let r = 0; r + 1 < g.starts.length; r++) {
      const a = g.starts[r];
      const b = g.starts[r + 1];
      if (b <= a) continue;
      const quad = tidy([
        ...left.slice(a, b + 1),
        ...(b === last ? endExtra : []),
        ...right.slice(a, b + 1).reverse(),
        ...(a === 0 ? startExtra : []),
      ]);
      if (Math.abs(signedArea(quad)) < AREA_EPS) continue;
      const ends: Vec2[] = [];
      if (!g.closed && a === 0) ends.push(g.pts[0]);
      if (!g.closed && b === last) ends.push(g.pts[last]);
      const run: Run = { g, index: r, quad, box: boxOf(quad), ends };
      runs.push(run);
      allRuns.push(run);
    }
    runsOf.set(id, runs);

    // A chain folding back over itself: non-adjacent runs touching, or a hairpin.
    for (let i = 0; i < runs.length && !selfTouch.has(id); i++) {
      for (let j = i + 2; j < runs.length; j++) {
        if (g.closed && i === 0 && j === runs.length - 1) continue;
        if (boxesOverlap(runs[i].box, runs[j].box, -NODE_TOL)) {
          selfTouch.add(id);
          break;
        }
      }
    }
  }

  // --- Priority clip: a weaker run loses its overlap with a stronger one ---
  // A run ends in another when its free end lies inside that band, or past it
  // by no more than its own thickness: a short overshoot is a sloppy T, so the
  // wall that continues keeps priority whatever the thicknesses (a thick stem
  // 20 mm past a thin wall must not sever it). A longer run past is an X.
  const endsIn = (e: Vec2, r: Run, quad: Vec2[]) =>
    pointInPolygon(e, quad) || distToRing(e, quad) <= Math.max(NODE_TOL, r.g.thickness);
  const terminatesIn = (r: Run, s: Run) => r.ends.some((e) => endsIn(e, r, s.quad));
  const beats = (s: Run, r: Run): boolean => {
    const rEnds = terminatesIn(r, s);
    const sEnds = terminatesIn(s, r);
    if (rEnds !== sEnds) return rEnds; // the run that continues wins
    return strongerWall(s.g, r.g);
  };
  const clippers = new Map<Run, Run[]>();
  const sorted = [...allRuns].sort((a, b) => a.box[0] - b.box[0]);
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const s = sorted[j];
      if (s.box[0] >= r.box[2]) break;
      if (s.g === r.g || !boxesOverlap(r.box, s.box) || !coVisible(s.g.wall, r.g.wall)) continue;
      const [loser, winner] = beats(s, r) ? [r, s] : [s, r];
      const list = clippers.get(loser);
      if (list) list.push(winner);
      else clippers.set(loser, [winner]);
    }
  }

  // --- Per-wall body pieces ---
  const polysOf = new Map<Id, PolyWithHoles[]>();
  const ringOf = new Map<Id, Vec2[]>();
  const loopsOf = new Map<Id, { outer: Vec2[]; hole: Vec2[] }>();
  const crumbsFor = new Map<Id, PolyWithHoles[]>();
  for (const g of geoms) {
    const id = g.wall.id;
    const ring = rings.get(id) ?? [];
    const runs = runsOf.get(id) ?? [];
    if (ring.length < 3 || runs.length === 0) {
      polysOf.set(id, []);
      ringOf.set(id, ring);
      continue;
    }
    let clipped = false;
    const pieces: PolyWithHoles[] = [];
    for (const run of runs) {
      const subject: PolyWithHoles = { outer: run.quad, holes: [] };
      const cl = clippers.get(run);
      if (!cl) {
        pieces.push(subject);
        continue;
      }
      const res = polyBool('difference', [subject], cl.map((w) => ({ outer: w.quad, holes: [] })));
      if (!res.ok) {
        pieces.push(subject);
        continue;
      }
      const kept = res.value as PolyWithHoles[];
      if (polysArea(kept) < Math.abs(signedArea(run.quad)) - AREA_EPS) clipped = true;
      pieces.push(...kept);
    }

    if (clipped || selfTouch.has(id)) {
      const res = pieces.length > 1 ? polyBool('union', [pieces[0]], pieces.slice(1)) : null;
      let polys = (res && res.ok ? (res.value as PolyWithHoles[]) : pieces).filter(
        (p) => p.outer.length >= 3 && Math.abs(signedArea(p.outer)) > AREA_EPS,
      );
      // Crumbs: a small piece that carries none of the wall's centre line is a
      // sliver of its face left over by the clip (two walls meeting at a very
      // sharp angle). It goes to the wall that cut it, so the loser does not
      // become a separate fill patch and 3D solid of a few mm2.
      if (polys.length > 1) {
        const centre = offsetPolyline(g.pts, (g.off.left - g.off.right) / 2);
        const winners = [...new Set(runs.flatMap((r) => clippers.get(r) ?? []))];
        polys = polys.filter((piece) => {
          if (polysArea([piece]) > CRUMB * g.thickness * g.thickness || carriesLine(piece, centre)) return true;
          const w = winners.find((r) => piece.outer.some((q) => distToRing(q, r.quad) < 1e-3));
          if (!w) return true;
          const list = crumbsFor.get(w.g.wall.id);
          if (list) list.push(piece);
          else crumbsFor.set(w.g.wall.id, [piece]);
          return false;
        });
      }
      polysOf.set(id, polys.map(normalizePoly));
      const largest = polys.reduce<PolyWithHoles | null>(
        (best, p) => (!best || Math.abs(signedArea(p.outer)) > Math.abs(signedArea(best.outer)) ? p : best),
        null,
      );
      ringOf.set(id, largest ? largest.outer : []);
      continue;
    }

    ringOf.set(id, ring);
    if (g.closed) {
      // A clean closed loop: each face once (without its repeated seam vertex);
      // the larger face is the outer.
      const n = g.leftFace.length;
      const faceA = ring.slice(0, n - 1);
      const faceB = ring.slice(n, 2 * n - 1);
      const [outer, hole] =
        Math.abs(signedArea(faceA)) >= Math.abs(signedArea(faceB)) ? [faceA, faceB] : [faceB, faceA];
      polysOf.set(id, [normalizePoly({ outer, holes: [hole] })]);
    } else {
      polysOf.set(id, [normalizePoly({ outer: ring, holes: [] })]);
    }
  }
  for (const [id, crumbs] of crumbsFor) {
    const own = polysOf.get(id) ?? [];
    const res = polyBool('union', own, crumbs);
    if (!res.ok) continue;
    const polys = (res.value as PolyWithHoles[])
      .filter((p) => p.outer.length >= 3 && Math.abs(signedArea(p.outer)) > AREA_EPS)
      .map(normalizePoly);
    polysOf.set(id, polys);
    const largest = polys.reduce<PolyWithHoles | null>(
      (best, p) => (!best || Math.abs(signedArea(p.outer)) > Math.abs(signedArea(best.outer)) ? p : best),
      null,
    );
    if (largest) ringOf.set(id, largest.outer);
  }
  for (const [id, polys] of polysOf) {
    if (polys.length === 1 && polys[0].holes.length === 1) loopsOf.set(id, { outer: polys[0].outer, hole: polys[0].holes[0] });
  }

  // --- Strokes: boundary edges minus covered spans and same-look seams ---
  const index = new PieceIndex(indexThicknesses);
  for (const g of geoms) for (const piece of polysOf.get(g.wall.id) ?? []) index.add(g.wall, piece);
  for (const g of geoms) {
    const id = g.wall.id;
    const polys = polysOf.get(id) ?? [];
    const ring = ringOf.get(id) ?? [];
    const loops = loopsOf.get(id);
    const strokes: [Vec2, Vec2][] = [];
    const hidden: [Vec2, Vec2][] = [];
    const hiddenBy: Id[] = [];
    for (const piece of polys) {
      for (const r of [piece.outer, ...piece.holes]) {
        for (let i = 0; i < r.length; i++) {
          for (const seg of visibleSpans(g.wall, r[i], r[(i + 1) % r.length], index, hidden, hiddenBy)) strokes.push(seg);
        }
      }
    }
    out.set(id, loops ? { polys, ring, strokes, hidden, hiddenBy, loops } : { polys, ring, strokes, hidden, hiddenBy });
  }
};

interface IndexedPiece {
  wall: Wall;
  poly: PolyWithHoles;
  box: Box;
  /** Query stamp, so a piece filed in several cells is visited once per query. */
  seen: number;
}

/**
 * A uniform grid over every resolved piece of one storey, so the stroke pass
 * only tests the pieces near an edge (without it, long crossing walls made the
 * pass grow with the square of the crossings). A piece too large for the grid
 * is kept in a list every query visits.
 */
/** The piece index's cell size for walls of these thicknesses (four times the median, at least 100). */
const pieceCell = (thicknesses: number[]): number => {
  const t = thicknesses.filter((x) => x > 0).sort((a, b) => a - b);
  return Math.max(100, 4 * (t.length ? t[t.length >> 1] : 100));
};

class PieceIndex {
  private cell: number;
  private cells = new Map<string, IndexedPiece[]>();
  private big: IndexedPiece[] = [];
  private stamp = 0;

  constructor(thicknesses: number[]) {
    this.cell = pieceCell(thicknesses);
  }

  add(wall: Wall, poly: PolyWithHoles): void {
    const box = boxOf(poly.outer);
    const e: IndexedPiece = { wall, poly, box, seen: 0 };
    const [i0, j0, i1, j1] = this.range(box);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 4096) {
      this.big.push(e);
      return;
    }
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) {
        const k = `${i},${j}`;
        const list = this.cells.get(k);
        if (list) list.push(e);
        else this.cells.set(k, [e]);
      }
  }

  /** Pieces whose box meets `box` grown by `m`. */
  query(box: Box, m: number): IndexedPiece[] {
    const q: Box = [box[0] - m, box[1] - m, box[2] + m, box[3] + m];
    const stamp = ++this.stamp;
    const out: IndexedPiece[] = [];
    const take = (e: IndexedPiece) => {
      if (e.seen === stamp) return;
      e.seen = stamp;
      if (e.box[0] <= q[2] && q[0] <= e.box[2] && e.box[1] <= q[3] && q[1] <= e.box[3]) out.push(e);
    };
    for (const e of this.big) take(e);
    const [i0, j0, i1, j1] = this.range(q);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 4 * this.cells.size) {
      for (const list of this.cells.values()) for (const e of list) take(e);
      return out;
    }
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) for (const e of this.cells.get(`${i},${j}`) ?? []) take(e);
    return out;
  }

  private range(b: Box): [number, number, number, number] {
    const c = this.cell;
    return [Math.floor(b[0] / c), Math.floor(b[1] / c), Math.floor(b[2] / c), Math.floor(b[3] / c)];
  }
}

/** Outer ring CCW, holes CW (the solid lies left of every edge). */
const normalizePoly = (p: PolyWithHoles): PolyWithHoles => ({
  outer: signedArea(p.outer) < 0 ? [...p.outer].reverse() : p.outer,
  holes: p.holes.map((h) => (signedArea(h) > 0 ? [...h].reverse() : h)),
});

const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** Param `t∈[0,1]` along a→b where it crosses c→d, or null (no proper crossing). */
const crossParam = (a: Vec2, b: Vec2, c: Vec2, d: Vec2): number | null => {
  const r = sub(b, a);
  const s = sub(d, c);
  const denom = cross(r, s);
  if (Math.abs(denom) < 1e-12) return null; // parallel / collinear
  const t = cross(sub(c, a), s) / denom;
  const u = cross(sub(c, a), r) / denom;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return Math.min(1, Math.max(0, t));
};

/**
 * The drawable sub-spans of boundary edge a→b of `wall` (its solid on the
 * left). The edge is split wherever another wall's boundary crosses or touches
 * it; each piece is then probed just outside and just inside:
 *  - both probes inside one other wall: the span is covered, not drawn;
 *  - outside probe inside another wall: a seam, drawn unless the two walls
 *    share material and pen;
 *  - otherwise: a real outline, drawn.
 * Adjacent kept spans merge; the spans left out go to `hidden`.
 */
const visibleSpans = (
  wall: Wall,
  a: Vec2,
  b: Vec2,
  index: PieceIndex,
  hidden: [Vec2, Vec2][],
  hiddenBy: Id[],
): [Vec2, Vec2][] => {
  const ab = sub(b, a);
  const len = length(ab);
  if (len < 1e-9) return [];
  const dir = scale(ab, 1 / len);
  const outward = normalRight(dir);
  const nearby = index
    .query(boxOf([a, b]), NODE_TOL)
    .filter((e) => e.wall.id !== wall.id && coVisible(wall, e.wall));
  if (nearby.length === 0) return [[a, b]];
  const ts = [0, 1];
  for (const e of nearby) {
    for (const r of [e.poly.outer, ...e.poly.holes]) {
      for (let i = 0; i < r.length; i++) {
        const c = r[i];
        const d = r[(i + 1) % r.length];
        // Collinear overlap: split at the other edge's ends.
        const dc = cross(dir, sub(c, a));
        const dd = cross(dir, sub(d, a));
        if (Math.abs(dc) < 1e-3 && Math.abs(dd) < 1e-3) {
          for (const q of [c, d]) {
            const t = dot(sub(q, a), dir) / len;
            if (t > 0 && t < 1) ts.push(t);
          }
          continue;
        }
        const t = crossParam(a, b, c, d);
        if (t !== null) ts.push(t);
      }
    }
  }
  ts.sort((x, y) => x - y);
  const inPiece = (p: Vec2, e: IndexedPiece) =>
    p[0] >= e.box[0] && p[0] <= e.box[2] && p[1] >= e.box[1] && p[1] <= e.box[3] && pointInPolys(p, [e.poly]);
  const out: [Vec2, Vec2][] = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const t0 = ts[i];
    const t1 = ts[i + 1];
    if ((t1 - t0) * len < 1e-6) continue; // duplicates / slivers
    const mid = lerp(a, b, (t0 + t1) / 2);
    const pOut = add(mid, scale(outward, PROBE));
    const pIn = add(mid, scale(outward, -PROBE));
    let by: Id | null = null;
    for (const e of nearby) {
      if (!inPiece(pOut, e)) continue;
      // Covered (the inside probe is in the same wall, any of its pieces), or a quiet seam.
      if (sameLook(wall, e.wall) || nearby.some((f) => f.wall === e.wall && inPiece(pIn, f))) {
        by = e.wall.id;
        break;
      }
    }
    const p0 = lerp(a, b, t0);
    const p1 = lerp(a, b, t1);
    if (by !== null) {
      hidden.push([p0, p1]);
      hiddenBy.push(by);
      continue;
    }
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev[1][0] - p0[0]) < 1e-9 && Math.abs(prev[1][1] - p0[1]) < 1e-9) prev[1] = p1;
    else out.push([p0, p1]);
  }
  return out;
};

/** Across-line tolerance (mm) for {@link spanGaps}: float32 mesh coordinates stay well inside it. */
const SPAN_TOL = 0.5;

/**
 * The parts of segment p→q NOT covered by any of `spans` (segments lying on
 * p→q's line, within {@link SPAN_TOL} across it), as parameter intervals
 * `[t0, t1]` along p→q (0 = p, 1 = q), in order. A span off the line, or
 * crossing it, removes nothing. Pieces shorter than `minLen` mm are dropped.
 */
export const spanGaps = (
  p: readonly [number, number],
  q: readonly [number, number],
  spans: readonly (readonly [readonly [number, number], readonly [number, number]])[],
  minLen = 0.5,
): [number, number][] => {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return [];
  const ux = dx / len;
  const uy = dy / len;
  const cuts: [number, number][] = [];
  for (const [a, b] of spans) {
    const da = (a[0] - p[0]) * -uy + (a[1] - p[1]) * ux;
    const db = (b[0] - p[0]) * -uy + (b[1] - p[1]) * ux;
    if (Math.abs(da) > SPAN_TOL || Math.abs(db) > SPAN_TOL) continue;
    const sa = ((a[0] - p[0]) * ux + (a[1] - p[1]) * uy) / len;
    const sb = ((b[0] - p[0]) * ux + (b[1] - p[1]) * uy) / len;
    const lo = Math.max(0, Math.min(sa, sb));
    const hi = Math.min(1, Math.max(sa, sb));
    if (hi > lo) cuts.push([lo, hi]);
  }
  if (cuts.length === 0) return [[0, 1]];
  cuts.sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  const keep = (t0: number, t1: number) => {
    if ((t1 - t0) * len >= minLen) out.push([t0, t1]);
  };
  // Spans meeting within the tolerance count as one (a run of hidden spans).
  const join = SPAN_TOL / len;
  let at = 0;
  for (const [lo, hi] of cuts) {
    if (lo > at + join) keep(at, lo);
    at = Math.max(at, hi);
  }
  if (at < 1 - join) keep(at, 1);
  return out;
};

/** Segments minus the given spans (see {@link spanGaps}): a wall's `hidden` spans off a slice of its body. */
export const subtractSpans = (
  segs: readonly (readonly [Vec2, Vec2])[],
  spans: readonly (readonly [Vec2, Vec2])[],
): [Vec2, Vec2][] => {
  if (spans.length === 0) return segs.map(([a, b]) => [a, b]);
  const out: [Vec2, Vec2][] = [];
  for (const [a, b] of segs) for (const [t0, t1] of spanGaps(a, b, spans)) out.push([lerp(a, b, t0), lerp(a, b, t1)]);
  return out;
};
