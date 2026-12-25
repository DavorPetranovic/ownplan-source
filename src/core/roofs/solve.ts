/**
 * Roof solver, stage 1: a footprint (the plate line) with one pitch, an eave
 * overhang and a gable flag per edge, to roof planes, typed lines and closed
 * prism parts. Pure core, synchronous, never throws (block rule 6).
 *
 * Method ('rect-envelope@1'): for a right-angled footprint at one pitch the
 * hip-roof height at a point is tan(pitch) x the half side of the largest
 * axis-aligned square centred there inside the outline (the L-infinity
 * distance to the boundary). Each such square lies in one maximal inscribed
 * rectangle, so the roof is the UPPER envelope, over the maximal rectangles,
 * of each rectangle's own hip roof (the LOWEST of its side planes). Valleys
 * fall out of the envelope; no straight-skeleton event simulation is needed.
 * Gables: a rectangle side lying wholly on gable-flagged edges drops its
 * plane. Combinations the rule cannot resolve are refused by the checks at
 * the end, never returned wrong.
 *
 * The solved surface is the TOP of the roof; each part runs down from it by
 * thickness / cos(pitch) with plumb sides (square-cut eaves are deferred).
 */
import type { Vec2 } from '../geometry/vec2';
import type { Vec3 } from '../geometry/vec3';
import type { MultiPoly, PolyWithHoles } from '../geometry/polyTypes';
import { fail, ok, type Result } from '../blocks/port';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { polygonTriangulation2D } from '../blocks/polygon-triangulation-2d';
import { ringCrossesItself } from '../geometry/ringCrossing';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { ROOF_SKELETON_SOLVER_ID, solveRoofSkeleton } from './skeleton';

export const ROOF_SOLVER_ID = 'rect-envelope@1';

export interface RoofSolveInput {
  /** Plate line, model mm, either orientation, implicit close. */
  footprint: readonly Vec2[];
  /** gable[i] for edge footprint[i] -> footprint[i + 1]; short or absent = pitched. */
  gable?: readonly (boolean | undefined)[];
  /** Radians, (0, 80 degrees). */
  pitch: number;
  /** Z of the plate line (mm). */
  plateZ: number;
  /** Horizontal eave overhang of pitched edges (mm, >= 0). */
  overhang: number;
  /** Horizontal overhang of gable edges (mm, >= 0); absent = 0. */
  vergeOverhang?: number;
  /** Roof thickness square to the slope (mm, > 0). */
  thickness: number;
  /** pitches[i] overrides `pitch` for edge i (radians); short, absent or undefined = the roof's pitch. */
  pitches?: readonly (number | undefined)[];
  /**
   * Solver id. Absent: rect-envelope@1, falling back to roof-skeleton-2d@1 for a
   * footprint that is not right-angled or an edge with its own pitch. An
   * explicit id runs that solver alone.
   */
  solver?: string;
}

export type RoofReason = 'invalid-input' | 'not-orthogonal' | 'no-pitched-edge' | 'unsupported' | 'engine-error';
export type RoofLineKind = 'eave' | 'verge' | 'ridge' | 'hip' | 'valley';

export interface RoofLine {
  kind: RoofLineKind;
  a: Vec3;
  b: Vec3;
}

/** One planar piece of the top surface. */
export interface RoofFace {
  /** Input footprint edge whose plane this is. */
  edge: number;
  /** Plan rings (outer counter-clockwise, holes clockwise), model mm. */
  outer: Vec2[];
  holes: Vec2[][];
  /** The same rings lifted onto the plane. */
  outer3: Vec3[];
  holes3: Vec3[][];
  /** Unit plan direction of steepest descent (the fall arrow). */
  fall: Vec2;
  /** Plan area (mm^2). */
  area: number;
  /** Pitch of this plane (radians). */
  pitch: number;
}

/** A closed prism under one face, in plain doubles (outward-facing triangles). */
export interface RoofPart {
  edge: number;
  positions: number[];
  indices: number[];
}

export interface SolvedRoof {
  /** The solver that answered: rect-envelope@1 or roof-skeleton-2d@1. */
  solver: typeof ROOF_SOLVER_ID | typeof ROOF_SKELETON_SOLVER_ID;
  faces: RoofFace[];
  lines: RoofLine[];
  /** Eave outline (plate line pushed out by the overhangs), counter-clockwise. */
  eaveOutline: Vec2[];
  /** Z of every pitched eave (plateZ - overhang * tan(pitch)). */
  eaveZ: number;
  /** Highest point of the top surface. */
  ridgeZ: number;
  parts: RoofPart[];
  /** Top-surface Z over a plan point, null outside the eave outline. */
  heightAt(p: Vec2): number | null;
}

const TOL = 1e-6; // mm, coordinate equality
const AREA_TOL = 1; // mm^2, sliver threshold
const ORTHO_TOL = Math.tan((0.01 * Math.PI) / 180);
const MAX_PITCH = (80 * Math.PI) / 180;
const MAX_GRID_LINES = 80;

type Axis = 'h' | 'v'; // h: constant y; v: constant x
interface Edge {
  a: Vec2;
  b: Vec2;
  orig: number;
  gable: boolean;
}
interface AxisEdge {
  axis: Axis;
  c: number; // the constant coordinate
  dir: 1 | -1; // +1 when the edge runs along +x (h) or +y (v)
  /** Outward normal sign along the axis normal (y for h, x for v). */
  out: 1 | -1;
  orig: number;
  gable: boolean;
}
/** z = ax*x + ay*y + b in the local frame. */
interface Plane {
  key: string;
  ax: number;
  ay: number;
  b: number;
}

// ---------------------------------------------------------------------------
// Small geometry helpers (local frame).

const signedArea = (r: readonly Vec2[]): number => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return s / 2;
};
const ringArea = (p: PolyWithHoles): number =>
  Math.abs(signedArea(p.outer)) - p.holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0);
const evalPlane = (pl: Plane, q: Vec2): number => pl.ax * q[0] + pl.ay * q[1] + pl.b;

/**
 * Local-frame snap grid (2^-10 mm). With one pitch every roof line is
 * axis-parallel or at 45 degrees, so once the outline sits on this grid every
 * intersection lands exactly on it too: the 2D boolean sees exactly coincident
 * vertices instead of near misses (polygon-clipping threw on a near miss).
 */
const GRID = 1024;
const snap = (v: number): number => Math.round(v * GRID) / GRID;

/** Keep the part of a convex ring where f(q) = gx*x + gy*y + g0 <= 0 (Sutherland-Hodgman). */
const clipHalf = (ring: Vec2[], gx: number, gy: number, g0: number): Vec2[] => {
  const out: Vec2[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    const fp = gx * p[0] + gy * p[1] + g0;
    const fq = gx * q[0] + gy * q[1] + g0;
    if (fp <= TOL) out.push(p);
    if ((fp < -TOL && fq > TOL) || (fp > TOL && fq < -TOL)) {
      const t = fp / (fp - fq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  // Drop repeats.
  const clean: Vec2[] = [];
  for (const raw of out) {
    const v: Vec2 = [snap(raw[0]), snap(raw[1])];
    const last = clean[clean.length - 1];
    if (!last || Math.abs(last[0] - v[0]) > TOL || Math.abs(last[1] - v[1]) > TOL) clean.push(v);
  }
  if (clean.length > 1) {
    const f = clean[0];
    const l = clean[clean.length - 1];
    if (Math.abs(f[0] - l[0]) <= TOL && Math.abs(f[1] - l[1]) <= TOL) clean.pop();
  }
  return clean.length >= 3 && Math.abs(signedArea(clean)) > AREA_TOL ? clean : [];
};

/** q inside the ring or within 1e-4 mm of its boundary. */
const inOrOn = (q: Vec2, ring: Vec2[]): boolean => {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const s = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
    if (Math.hypot(a[0] + s * dx - q[0], a[1] + s * dy - q[1]) <= 1e-4) return true;
  }
  return pointInPolygon(q, ring);
};

/**
 * `outer` covers `inner` (both hole-free pieces of one convex-celled plane):
 * every vertex of inner in or on outer, and inner's vertex average strictly inside.
 */
const covers = (outer: PolyWithHoles, inner: PolyWithHoles): boolean => {
  if (outer.holes.length || inner.holes.length) return false;
  if (!inner.outer.every((v) => inOrOn(v, outer.outer))) return false;
  const n = inner.outer.length;
  const c: Vec2 = [inner.outer.reduce((s, v) => s + v[0], 0) / n, inner.outer.reduce((s, v) => s + v[1], 0) / n];
  return pointInPolygon(c, outer.outer);
};

const uniqSorted =(vals: number[]): number[] => {
  const s = [...vals].sort((x, y) => x - y);
  const out: number[] = [];
  for (const v of s) if (!out.length || v - out[out.length - 1] > TOL) out.push(v);
  return out;
};

// ---------------------------------------------------------------------------
// Input cleaning.

/** Drop zero-length edges and merge collinear runs; null + reason on bad input. */
const cleanEdges = (edges: Edge[]): Edge[] | string => {
  let es = edges.filter((e) => Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]) > 1e-3);
  // Re-link after dropping: each edge starts where the previous one ended.
  for (let i = 0; i < es.length; i++) es[i] = { ...es[i], a: es[(i - 1 + es.length) % es.length].b };
  let changed = true;
  while (changed && es.length >= 3) {
    changed = false;
    for (let i = 0; i < es.length; i++) {
      const e = es[i];
      const f = es[(i + 1) % es.length];
      const d1: Vec2 = [e.b[0] - e.a[0], e.b[1] - e.a[1]];
      const d2: Vec2 = [f.b[0] - f.a[0], f.b[1] - f.a[1]];
      const l1 = Math.hypot(d1[0], d1[1]);
      const l2 = Math.hypot(d2[0], d2[1]);
      const cr = (d1[0] * d2[1] - d1[1] * d2[0]) / (l1 * l2);
      if (Math.abs(cr) > 1e-9) continue;
      if (d1[0] * d2[0] + d1[1] * d2[1] < 0) return 'the outline folds back on itself';
      if (e.gable !== f.gable) return `edges ${e.orig} and ${f.orig} are in line but only one is a gable`;
      const merged: Edge = { a: e.a, b: f.b, orig: Math.min(e.orig, f.orig), gable: e.gable };
      const j = (i + 1) % es.length;
      es = es.filter((_, k) => k !== i && k !== j);
      es.splice(j === 0 ? es.length : i, 0, merged);
      changed = true;
      break;
    }
  }
  return es.length >= 4 ? es : 'fewer than four edges';
};

// ---------------------------------------------------------------------------

const solveRectEnvelope = (input: RoofSolveInput): Result<SolvedRoof, RoofReason> => {
  const { pitch, plateZ, overhang, thickness } = input;
  const verge = input.vergeOverhang ?? 0;
  const nums = [pitch, plateZ, overhang, verge, thickness, ...input.footprint.flat()];
  if (!nums.every(Number.isFinite)) return fail('invalid-input', 'a value is not a finite number');
  if (!(pitch > 0 && pitch < MAX_PITCH)) return fail('invalid-input', 'pitch must be between 0 and 80 degrees');
  if (overhang < 0 || verge < 0) return fail('invalid-input', 'overhangs cannot be negative');
  if (!(thickness > 0)) return fail('invalid-input', 'thickness must be above zero');
  const fp = input.footprint;
  if (fp.length < 4) return fail('invalid-input', 'fewer than four corners');

  // Edges with their input index, oriented counter-clockwise.
  let edges: Edge[] = fp.map((a, i) => ({
    a: [a[0], a[1]] as Vec2,
    b: [fp[(i + 1) % fp.length][0], fp[(i + 1) % fp.length][1]] as Vec2,
    orig: i,
    gable: !!input.gable?.[i],
  }));
  const cleaned = cleanEdges(edges);
  if (typeof cleaned === 'string') return fail('invalid-input', cleaned);
  edges = cleaned;
  const area0 = signedArea(edges.map((e) => e.a));
  if (Math.abs(area0) < AREA_TOL) return fail('invalid-input', 'the outline has no area');
  if (area0 < 0) edges = edges.reverse().map((e) => ({ ...e, a: e.b, b: e.a }));
  if (!edges.some((e) => !e.gable)) return fail('no-pitched-edge', 'every edge is a gable');

  // Local frame: longest edge along +x, origin at its start.
  const longest = edges.reduce((m, e) =>
    Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]) > Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]) ? e : m,
  );
  const o = longest.a;
  const L = Math.hypot(longest.b[0] - o[0], longest.b[1] - o[1]);
  const u: Vec2 = [(longest.b[0] - o[0]) / L, (longest.b[1] - o[1]) / L];
  const toLocal = (p: Vec2): Vec2 => {
    const dx = p[0] - o[0];
    const dy = p[1] - o[1];
    return [dx * u[0] + dy * u[1], -dx * u[1] + dy * u[0]];
  };
  const toWorld = (p: Vec2): Vec2 => [o[0] + p[0] * u[0] - p[1] * u[1], o[1] + p[0] * u[1] + p[1] * u[0]];

  // Classify every edge as horizontal or vertical in the local frame.
  const ax: AxisEdge[] = [];
  for (const e of edges) {
    const a = toLocal(e.a);
    const b = toLocal(e.b);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (Math.abs(dy) <= ORTHO_TOL * len) {
      const dir = dx > 0 ? 1 : -1;
      // Counter-clockwise ring: outward normal = right of the direction = (dy, -dx) -> y sign -dir.
      ax.push({ axis: 'h', c: snap((a[1] + b[1]) / 2), dir, out: dir === 1 ? -1 : 1, orig: e.orig, gable: e.gable });
    } else if (Math.abs(dx) <= ORTHO_TOL * len) {
      const dir = dy > 0 ? 1 : -1;
      ax.push({ axis: 'v', c: snap((a[0] + b[0]) / 2), dir, out: dir === 1 ? 1 : -1, orig: e.orig, gable: e.gable });
    } else {
      return fail('not-orthogonal', `edge ${e.orig} is not at a right angle to the longest edge`);
    }
  }
  for (let i = 0; i < ax.length; i++)
    if (ax[i].axis === ax[(i + 1) % ax.length].axis)
      return fail('not-orthogonal', `edges ${ax[i].orig} and ${ax[(i + 1) % ax.length].orig} do not turn a corner`);

  /** Ring from axis edges: vertex i = start of edge i = (x of the v edge, y of the h edge). */
  const ringOf = (es: AxisEdge[], shift: (e: AxisEdge) => number): Vec2[] =>
    es.map((e, i) => {
      const p = es[(i - 1 + es.length) % es.length];
      const ce = e.c + shift(e);
      const cp = p.c + shift(p);
      return e.axis === 'h' ? [cp, ce] : [ce, cp];
    });
  const plate = ringOf(ax, () => 0);
  if (ringCrossesItself(plate)) return fail('invalid-input', 'the outline crosses itself');

  const t = Math.tan(pitch);
  const eaveZ = plateZ - overhang * t;
  const eave = ax.map((e) => ({ ...e, c: snap(e.c + e.out * (e.gable ? verge : overhang)) }));
  const outline = ringOf(eave, () => 0);
  for (let i = 0; i < eave.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    const d = eave[i].axis === 'h' ? b[0] - a[0] : b[1] - a[1];
    if (d * eave[i].dir <= 1e-3) return fail('invalid-input', `the overhang swallows edge ${eave[i].orig}`);
  }
  if (ringCrossesItself(outline)) return fail('invalid-input', 'the overhang makes the eave outline cross itself');
  const outlineArea = signedArea(outline);

  // Grid of the outline and its inside cells.
  const xs = uniqSorted(eave.filter((e) => e.axis === 'v').map((e) => e.c));
  const ys = uniqSorted(eave.filter((e) => e.axis === 'h').map((e) => e.c));
  if (xs.length > MAX_GRID_LINES || ys.length > MAX_GRID_LINES) return fail('invalid-input', 'too many corners');
  const nx = xs.length - 1;
  let minGap = Infinity;
  for (const g of [xs, ys]) for (let k = 1; k < g.length; k++) minGap = Math.min(minGap, g[k] - g[k - 1]);
  const ny = ys.length - 1;
  const inside: boolean[][] = [];
  for (let i = 0; i < nx; i++) {
    inside.push([]);
    for (let j = 0; j < ny; j++)
      inside[i].push(pointInPolygon([(xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2], outline));
  }
  // Prefix sums: S[i][j] = inside cells in [0,i) x [0,j).
  const S: number[][] = Array.from({ length: nx + 1 }, () => new Array<number>(ny + 1).fill(0));
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++) S[i + 1][j + 1] = S[i][j + 1] + S[i + 1][j] - S[i][j] + (inside[i][j] ? 1 : 0);
  const full = (i0: number, i1: number, j0: number, j1: number): boolean =>
    i0 >= 0 && j0 >= 0 && i1 <= nx && j1 <= ny && i1 > i0 && j1 > j0 &&
    S[i1][j1] - S[i0][j1] - S[i1][j0] + S[i0][j0] === (i1 - i0) * (j1 - j0);

  /** Is the boundary along this rectangle side wholly gable (every grid cell of it on a gable edge facing out)? */
  const sideAllGable = (axis: Axis, c: number, out: 1 | -1, from: number, to: number, cuts: number[]): boolean => {
    for (let k = from; k < to; k++) {
      const mid = (cuts[k] + cuts[k + 1]) / 2;
      const hit = eave.some((e) => {
        if (e.axis !== axis || e.out !== out || Math.abs(e.c - c) > TOL || !e.gable) return false;
        const i = eave.indexOf(e);
        const a = outline[i];
        const b = outline[(i + 1) % outline.length];
        const lo = axis === 'h' ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]);
        const hi = axis === 'h' ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]);
        return mid > lo && mid < hi;
      });
      if (!hit) return false;
    }
    return true;
  };

  /** Plane rising inward from the line axis=c; `inward` is +1 when the roof rises toward +axis. */
  const planeOf = (axis: 'x' | 'y', c: number, inward: 1 | -1): Plane => ({
    key: `${axis}:${c.toFixed(6)}:${inward}`,
    ax: axis === 'x' ? t * inward : 0,
    ay: axis === 'y' ? t * inward : 0,
    b: eaveZ - t * inward * c,
  });

  interface Rect {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
    planes: Plane[];
  }
  const rects: Rect[] = [];
  for (let i0 = 0; i0 < nx; i0++)
    for (let i1 = i0 + 1; i1 <= nx; i1++)
      for (let j0 = 0; j0 < ny; j0++)
        for (let j1 = j0 + 1; j1 <= ny; j1++) {
          if (!full(i0, i1, j0, j1)) continue;
          if (full(i0 - 1, i1, j0, j1) || full(i0, i1 + 1, j0, j1) || full(i0, i1, j0 - 1, j1) || full(i0, i1, j0, j1 + 1))
            continue;
          const x0 = xs[i0];
          const x1 = xs[i1];
          const y0 = ys[j0];
          const y1 = ys[j1];
          const planes: Plane[] = [];
          if (!sideAllGable('v', x0, -1, j0, j1, ys)) planes.push(planeOf('x', x0, 1));
          if (!sideAllGable('v', x1, 1, j0, j1, ys)) planes.push(planeOf('x', x1, -1));
          if (!sideAllGable('h', y0, -1, i0, i1, xs)) planes.push(planeOf('y', y0, 1));
          if (!sideAllGable('h', y1, 1, i0, i1, xs)) planes.push(planeOf('y', y1, -1));
          if (planes.length === 0) return fail('unsupported', 'a part of the roof has gables on every side');
          rects.push({ x0, x1, y0, y1, planes });
        }
  if (rects.length === 0) return fail('engine-error', 'no rectangle found inside the outline');

  const rectRing = (r: Rect): Vec2[] => [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
  const inRect = (r: Rect, q: Vec2): boolean =>
    q[0] >= r.x0 - TOL && q[0] <= r.x1 + TOL && q[1] >= r.y0 - TOL && q[1] <= r.y1 + TOL;
  const rectHeight = (r: Rect, q: Vec2): number => Math.min(...r.planes.map((pl) => evalPlane(pl, q)));
  const heightLocal = (q: Vec2): number | null => {
    let best: number | null = null;
    for (const r of rects) if (inRect(r, q)) best = Math.max(best ?? -Infinity, rectHeight(r, q));
    return best;
  };

  // Pieces per plane: the rectangle's own cell minus every higher region of the others.
  const byPlane = new Map<string, { plane: Plane; pieces: MultiPoly }>();
  for (const r of rects) {
    for (const s of r.planes) {
      let cell = rectRing(r);
      for (const s2 of r.planes) {
        if (s2 === s) continue;
        cell = clipHalf(cell, s.ax - s2.ax, s.ay - s2.ay, s.b - s2.b);
        if (!cell.length) break;
      }
      if (!cell.length) continue;
      const higher: MultiPoly = [];
      for (const r2 of rects) {
        if (r2 === r || r2.planes.some((p) => p.key === s.key)) continue;
        if (r2.x1 <= Math.min(...cell.map((v) => v[0])) + TOL || r2.x0 >= Math.max(...cell.map((v) => v[0])) - TOL) continue;
        if (r2.y1 <= Math.min(...cell.map((v) => v[1])) + TOL || r2.y0 >= Math.max(...cell.map((v) => v[1])) - TOL) continue;
        // r2 stands higher where every one of its planes is above s.
        let c = rectRing(r2);
        for (const p of r2.planes) {
          c = clipHalf(c, s.ax - p.ax, s.ay - p.ay, s.b - p.b);
          if (!c.length) break;
        }
        if (c.length) higher.push({ outer: c, holes: [] });
      }
      let pieces: MultiPoly = [{ outer: cell, holes: [] }];
      if (higher.length) {
        const d = polyBool('difference', pieces, higher);
        if (d.ok) pieces = d.value;
        else {
          // One region at a time: a smaller call often avoids the case the engine trips on.
          for (const h of higher) {
            const d1 = polyBool('difference', pieces, [h]);
            if (!d1.ok) return fail('engine-error', `2D boolean: ${d1.reason}`);
            pieces = d1.value.filter((p) => ringArea(p) > AREA_TOL);
            if (!pieces.length) break;
          }
        }
      }
      pieces = pieces.filter((p) => ringArea(p) > AREA_TOL);
      if (!pieces.length) continue;
      const slot = byPlane.get(s.key);
      if (!slot) byPlane.set(s.key, { plane: s, pieces });
      else {
        const u2 = polyBool('union', slot.pieces, pieces);
        if (u2.ok) slot.pieces = u2.value;
        else {
          // Fallback: add only what the plane does not hold yet (a piece wholly inside
          // a held one tripped the union). If that fails too, keep the pieces apart;
          // any overlap then fails the area check below.
          const d = polyBool('difference', pieces, slot.pieces);
          const fresh = d.ok ? d.value.filter((p) => ringArea(p) > AREA_TOL) : pieces;
          // Containment needs no engine: drop pieces a held one already covers, and the reverse.
          const held = slot.pieces.filter((h) => !fresh.some((p) => covers(p, h)));
          slot.pieces = [...held, ...fresh.filter((p) => !held.some((h) => covers(h, p)))];
        }
      }
    }
  }

  /**
   * Which outline edge owns one piece of a plane: among the edges on the plane's
   * base line (collinear edges of a U or a comb share one plane), the one the
   * piece's own boundary runs along furthest. null = the piece touches no edge
   * of its line (a plane with no eave).
   */
  const ownerOf = (pl: Plane, poly: PolyWithHoles): AxisEdge | null => {
    const isX = pl.ax !== 0;
    const inward = Math.sign(isX ? pl.ax : pl.ay);
    const c = isX ? -(pl.b - eaveZ) / pl.ax : -(pl.b - eaveZ) / pl.ay;
    const along = isX ? 1 : 0; // coordinate that runs along the line
    const across = isX ? 0 : 1;
    const spans: [number, number][] = [];
    const r = poly.outer;
    for (let i = 0; i < r.length; i++) {
      const p = r[i];
      const q = r[(i + 1) % r.length];
      if (Math.abs(p[across] - c) <= 1e-4 && Math.abs(q[across] - c) <= 1e-4)
        spans.push([Math.min(p[along], q[along]), Math.max(p[along], q[along])]);
    }
    let best: AxisEdge | null = null;
    let bestLen = 1e-3;
    eave.forEach((e, i) => {
      if (e.axis !== (isX ? 'v' : 'h') || e.out !== -inward || Math.abs(e.c - c) > 1e-4) return;
      const a = outline[i][along];
      const b = outline[(i + 1) % outline.length][along];
      const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
      const len = spans.reduce((s, [s0, s1]) => s + Math.max(0, Math.min(hi, s1) - Math.max(lo, s0)), 0);
      if (len > bestLen) {
        best = e;
        bestLen = len;
      }
    });
    return best;
  };

  interface LocalFace {
    plane: Plane;
    edge: number;
    poly: PolyWithHoles;
  }
  const faces: LocalFace[] = [];
  for (const { plane, pieces } of byPlane.values()) {
    for (const poly of pieces) {
      if (ringArea(poly) <= AREA_TOL) continue;
      const owner: AxisEdge | null = ownerOf(plane, poly);
      if (!owner) return fail('unsupported', 'this gable layout leaves a plane with no eave');
      // A plane falling to a gable-flagged edge means the flag could not be honoured there.
      if (owner.gable) return fail('unsupported', `the gable on edge ${owner.orig} cannot stand with this layout`);
      faces.push({ plane, edge: owner.orig, poly });
    }
  }

  // Checks: the faces tile the outline, every face agrees with the envelope, pitched eaves sit at eave height.
  const faceArea = faces.reduce((s, f) => s + ringArea(f.poly), 0);
  if (Math.abs(faceArea - outlineArea) > Math.max(AREA_TOL * faces.length * 4, outlineArea * 1e-7))
    return fail('unsupported', `the roof faces cover ${faceArea.toFixed(0)} of ${outlineArea.toFixed(0)} mm2`);
  for (let i = 0; i < eave.length; i++) {
    const e = eave[i];
    if (e.gable) continue;
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const eps = Math.min(1, len / 4, minGap / 4); // stay short of the far side of a thin part
    const m: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const q: Vec2 = e.axis === 'h' ? [m[0], m[1] - e.out * eps] : [m[0] - e.out * eps, m[1]];
    const z = heightLocal(q);
    if (z === null || Math.abs(z - (eaveZ + t * eps)) > 1e-4)
      return fail('unsupported', `the eave of edge ${e.orig} does not sit at eave height with these gables`);
  }

  // Lines: split face boundaries at every face vertex, dedupe, classify from the surface.
  const verts: Vec2[] = [];
  for (const f of faces) for (const r of [f.poly.outer, ...f.poly.holes]) verts.push(...r);
  const segs = new Map<string, [Vec2, Vec2]>();
  const keyOf = (p: Vec2): string => `${p[0].toFixed(3)},${p[1].toFixed(3)}`;
  for (const f of faces)
    for (const r of [f.poly.outer, ...f.poly.holes])
      for (let i = 0; i < r.length; i++) {
        const a = r[i];
        const b = r[(i + 1) % r.length];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len2 = dx * dx + dy * dy;
        if (len2 < 1e-6) continue;
        const cuts = [0, 1];
        for (const v of verts) {
          const s = ((v[0] - a[0]) * dx + (v[1] - a[1]) * dy) / len2;
          if (s <= 1e-9 || s >= 1 - 1e-9) continue;
          const px = a[0] + s * dx - v[0];
          const py = a[1] + s * dy - v[1];
          if (px * px + py * py < 1e-6) cuts.push(s);
        }
        cuts.sort((p, q) => p - q);
        for (let k = 0; k + 1 < cuts.length; k++) {
          if (cuts[k + 1] - cuts[k] < 1e-9) continue;
          const p: Vec2 = [a[0] + cuts[k] * dx, a[1] + cuts[k] * dy];
          const q: Vec2 = [a[0] + cuts[k + 1] * dx, a[1] + cuts[k + 1] * dy];
          const ka = keyOf(p);
          const kb = keyOf(q);
          if (ka === kb) continue;
          const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
          if (!segs.has(key)) segs.set(key, [p, q]);
        }
      }

  const onOutline = (m: Vec2): AxisEdge | null => {
    for (let i = 0; i < eave.length; i++) {
      const e = eave[i];
      const a = outline[i];
      const b = outline[(i + 1) % outline.length];
      if (e.axis === 'h') {
        if (Math.abs(m[1] - e.c) <= 1e-4 && m[0] >= Math.min(a[0], b[0]) - 1e-4 && m[0] <= Math.max(a[0], b[0]) + 1e-4) return e;
      } else if (Math.abs(m[0] - e.c) <= 1e-4 && m[1] >= Math.min(a[1], b[1]) - 1e-4 && m[1] <= Math.max(a[1], b[1]) + 1e-4)
        return e;
    }
    return null;
  };

  const local: { kind: RoofLineKind; a: Vec2; b: Vec2 }[] = [];
  for (const [a, b] of segs.values()) {
    const m: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const on = onOutline(m);
    if (on) {
      // By the surface, not the flag alone: a verge rises off the eave height.
      const za = heightLocal(a) ?? eaveZ;
      const zb = heightLocal(b) ?? eaveZ;
      const flat = Math.abs(za - eaveZ) < 1e-6 && Math.abs(zb - eaveZ) < 1e-6;
      local.push({ kind: on.gable && !flat ? 'verge' : 'eave', a, b });
      continue;
    }
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    const eps = Math.min(0.5, len / 8);
    const n: Vec2 = [(-dy / len) * eps, (dx / len) * eps];
    const z0 = heightLocal(m);
    const zl = heightLocal([m[0] + n[0], m[1] + n[1]]);
    const zr = heightLocal([m[0] - n[0], m[1] - n[1]]);
    if (z0 === null || zl === null || zr === null) continue;
    const bend = z0 - (zl + zr) / 2;
    if (Math.abs(bend) < 1e-7 * Math.max(1, t * eps)) continue; // a seam inside one plane
    const za = heightLocal(a) ?? z0;
    const zb = heightLocal(b) ?? z0;
    const kind: RoofLineKind = bend < 0 ? 'valley' : Math.abs(za - zb) < 1e-6 ? 'ridge' : 'hip';
    local.push({ kind, a, b });
  }

  // Merge collinear runs of one kind through vertices where exactly two of that kind meet.
  let merging = true;
  while (merging) {
    merging = false;
    const ends = new Map<string, number[]>();
    local.forEach((l, i) => {
      for (const p of [l.a, l.b]) {
        const k = `${l.kind}@${keyOf(p)}`;
        ends.set(k, [...(ends.get(k) ?? []), i]);
      }
    });
    for (const [k, ids] of ends) {
      if (ids.length !== 2) continue;
      const [i, j] = ids;
      const l1 = local[i];
      const l2 = local[j];
      const at = k.slice(k.indexOf('@') + 1);
      const p1 = keyOf(l1.a) === at ? l1.b : l1.a;
      const p2 = keyOf(l2.a) === at ? l2.b : l2.a;
      const mid = keyOf(l1.a) === at ? l1.a : l1.b;
      const cr = (mid[0] - p1[0]) * (p2[1] - p1[1]) - (mid[1] - p1[1]) * (p2[0] - p1[0]);
      const span = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      if (Math.abs(cr) > 1e-6 * span) continue;
      // Straight in 3D too: a verge or valley that rises and falls again stays two lines.
      const z1 = heightLocal(p1);
      const z2 = heightLocal(p2);
      const zm = heightLocal(mid);
      if (z1 === null || z2 === null || zm === null) continue;
      const s = Math.hypot(mid[0] - p1[0], mid[1] - p1[1]) / span;
      if (Math.abs(zm - (z1 + s * (z2 - z1))) > 1e-6) continue;
      local[i] = { kind: l1.kind, a: p1, b: p2 };
      local.splice(j, 1);
      merging = true;
      break;
    }
  }

  // Back to the world frame.
  const lift = (p: Vec2, pl?: Plane): Vec3 => {
    const w = toWorld(p);
    return [w[0], w[1], pl ? evalPlane(pl, p) : (heightLocal(p) ?? eaveZ)];
  };
  const vertical = thickness / Math.cos(pitch);
  const parts: RoofPart[] = [];
  const outFaces: RoofFace[] = [];
  let ridgeZ = -Infinity;
  for (const f of faces) {
    const rings = [f.poly.outer, ...f.poly.holes];
    const flat: number[] = [];
    const holeStarts: number[] = [];
    for (let k = 0; k < rings.length; k++) {
      if (k > 0) holeStarts.push(flat.length / 2);
      for (const p of rings[k]) flat.push(p[0], p[1]);
    }
    const tri = polygonTriangulation2D.get().triangulate(flat, holeStarts);
    if (!tri.ok) return fail('engine-error', `triangulation: ${tri.reason}`);
    const nv = flat.length / 2;
    const positions: number[] = [];
    for (let k = 0; k < nv; k++) {
      const p: Vec2 = [flat[2 * k], flat[2 * k + 1]];
      const z = evalPlane(f.plane, p);
      ridgeZ = Math.max(ridgeZ, z);
      const w = toWorld(p);
      positions.push(w[0], w[1], z);
    }
    for (let k = 0; k < nv; k++) positions.push(positions[3 * k], positions[3 * k + 1], positions[3 * k + 2] - vertical);
    const indices: number[] = [];
    const ids = tri.value;
    for (let k = 0; k + 2 < ids.length; k += 3) {
      let [i0, i1, i2] = [ids[k], ids[k + 1], ids[k + 2]];
      const c =
        (flat[2 * i1] - flat[2 * i0]) * (flat[2 * i2 + 1] - flat[2 * i0 + 1]) -
        (flat[2 * i1 + 1] - flat[2 * i0 + 1]) * (flat[2 * i2] - flat[2 * i0]);
      if (c < 0) [i1, i2] = [i2, i1];
      indices.push(i0, i1, i2); // top, facing up
      indices.push(i0 + nv, i2 + nv, i1 + nv); // bottom, facing down
    }
    let base = 0;
    for (const r of rings) {
      for (let k = 0; k < r.length; k++) {
        const a = base + k;
        const b = base + ((k + 1) % r.length);
        indices.push(a, a + nv, b + nv, a, b + nv, b);
      }
      base += r.length;
    }
    parts.push({ edge: f.edge, positions, indices });
    const fallLocal: Vec2 = [-Math.sign(f.plane.ax), -Math.sign(f.plane.ay)];
    const fw = toWorld(fallLocal);
    const ow = toWorld([0, 0]);
    outFaces.push({
      edge: f.edge,
      outer: f.poly.outer.map(toWorld),
      holes: f.poly.holes.map((h) => h.map(toWorld)),
      outer3: f.poly.outer.map((p) => lift(p, f.plane)),
      holes3: f.poly.holes.map((h) => h.map((p) => lift(p, f.plane))),
      fall: [fw[0] - ow[0], fw[1] - ow[1]],
      area: ringArea(f.poly),
      pitch,
    });
  }

  return ok({
    solver: ROOF_SOLVER_ID,
    faces: outFaces,
    lines: local.map((l) => ({ kind: l.kind, a: lift(l.a), b: lift(l.b) })),
    eaveOutline: outline.map(toWorld),
    eaveZ,
    ridgeZ,
    parts,
    heightAt: (p: Vec2) => heightLocal(toLocal(p)),
  });
};

/** Solver ids this build knows. */
export const ROOF_SOLVER_IDS: readonly string[] = [ROOF_SOLVER_ID, ROOF_SKELETON_SOLVER_ID];

/** An edge pitch that differs from the roof's own (a gable edge has no pitch). */
const hasOwnPitch = (input: RoofSolveInput): boolean =>
  (input.pitches ?? []).some((p, i) => p !== undefined && p !== null && !input.gable?.[i] && Math.abs(p - input.pitch) > 1e-9);

/**
 * Solve a roof (stage 1 rect-envelope, stage 7 straight skeleton). With no
 * `solver`, right-angled footprints at one pitch take rect-envelope@1 and the
 * rest (splayed or angled edges, triangles, per-edge pitch) take
 * roof-skeleton-2d@1. Never throws.
 */
export const solveRoof = (input: RoofSolveInput): Result<SolvedRoof, RoofReason> => {
  if (input.solver === ROOF_SKELETON_SOLVER_ID) return solveRoofSkeleton(input);
  if (input.solver !== undefined && input.solver !== ROOF_SOLVER_ID)
    return fail('invalid-input', `this version does not have the roof solver "${input.solver}"`);
  if (hasOwnPitch(input)) {
    if (input.solver === ROOF_SOLVER_ID) return fail('unsupported', 'an edge pitch needs the roof-skeleton-2d@1 solver');
    return solveRoofSkeleton(input);
  }
  const r = solveRectEnvelope(input);
  if (input.solver === undefined && !r.ok) {
    const fewCorners = r.reason === 'invalid-input' && /^fewer than four/.test(r.detail ?? '');
    if (r.reason === 'not-orthogonal' || fewCorners) return solveRoofSkeleton(input);
  }
  return r;
};
