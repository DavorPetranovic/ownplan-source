/**
 * The moving panels of an opening type, derived from the type's own 3D model
 * (doors and windows as object types, v81). Pure.
 *
 * The type is evaluated closed (OpenAngle 0, OpenSlide 0), turned (OpenAngle
 * 90, OpenSlide 0, the variable's limits apply, so an awning capped at 45
 * turns 45) and slid (OpenAngle 0, OpenSlide {@link slideProbe}), each only
 * when the type has that variable. Every part is matched vertex for vertex
 * between the closed and the moved evaluation and its rigid motion
 * classified: a turn about a vertical line (a side-hung leaf, a casement), a
 * turn about a horizontal line parallel to X (an awning hung at the top of the
 * part, a hopper at its bottom, a pivot sash in between), a slide along X (a
 * horizontal slider) or along Z (a vertical slider such as a double-hung
 * sash). A part that does not move is static; one that moves any other way
 * (stretches, slides on a slant) is left out.
 *
 * Parts with the same motion that touch form one operable panel: the two bays
 * of an awning window turn about one line but stay two panels, a sash's
 * stiles, rails and glass are one. Each panel records its motion, its hinge
 * (or travel direction), the closed face rectangle in the plane of the opening
 * and the side it opens toward. From the panels come the plan's sliding arrow
 * (planSymbol.ts) and the opening lines of 3D, elevations and sections
 * ({@link panelOpeningLines}).
 *
 * Everything is in the type's local frame: X along the opening from the hinge
 * jamb, Y across the wall toward the swing side, Z up from the sill.
 */
import type { Id, OpeningLinesMode, OpeningObjectType, Parameter } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MeshData } from '../mesh/extrude';
import { evaluateOpeningType, OPENING_RESERVED, openingValuesKey, reservedKey, type OpeningHostSize, type OpeningPart } from './resolve';
import { TracedCache } from './paramReads';

export type V3 = [number, number, number];

/** Parts whose pivots (or hinge lines) lie this close (mm) hang on one hinge. */
export const PIVOT_TOL = 1;
/** A rigid motion must map every vertex within this distance (mm). */
const RIGID_TOL = 0.5;
/** Below this (radians) a moving part does not turn. */
const MIN_TURN = 1e-4;
/** A part that moves less than this (mm) is static. */
const STILL = 1e-3;
/** Parts of one motion whose closed boxes come this close (mm) are one panel. */
export const PANEL_TOUCH = 2;
/** The OpenAngle the motion analysis turns every type to (degrees). */
export const ANGLE_PROBE = 90;
/** How far the opening lines stand off a panel face in 3D (mm). */
export const OPENING_LINE_OFFSET = 1;

/** The OpenSlide the motion analysis slides a type of this width by (mm). */
export const slideProbe = (width: number): number => Math.max(1, Math.min(300, width / 4));

/** How one part moves between its closed and a moved evaluation. */
export type PartMotion =
  | { kind: 'static' }
  /** About the vertical line through the plan point `pivot` [x, y]; positive turns +X toward +Y. */
  | { kind: 'turn'; pivot: Vec2; angle: number }
  /** About the horizontal line parallel to X through `axis` [y, z]; positive turns +Y toward +Z. */
  | { kind: 'tilt'; axis: Vec2; angle: number }
  /** Straight translation by `d`. */
  | { kind: 'slide'; d: V3 }
  | { kind: 'other' };

/** One operable panel in the local frame. */
export interface OperablePanel {
  /** 'turn-v' about a vertical line, 'turn-h' about a horizontal line along X, 'slide-x' or 'slide-z'. */
  kind: 'turn-v' | 'turn-h' | 'slide-x' | 'slide-z';
  /** turn-h only: 'awning' (hung at the top of the panel), 'hopper' (at its bottom) or 'pivot' (between). */
  hung?: 'awning' | 'hopper' | 'pivot';
  /** turn-v: the hinge's plan point [x, y]; turn-h: the hinge line's [y, z]. Absent for a slide. */
  hinge?: Vec2;
  /** turn-v and turn-h: the turn at the probe (radians, signed as in {@link PartMotion}). */
  angle?: number;
  /** turn-v: the x of the face edge it hangs on; turn-h: the z. Absent for a slide. */
  hingeEdge?: number;
  /** Slides: the direction it opens along its axis (X for slide-x, Z for slide-z). */
  travel?: 1 | -1;
  /** The closed panel's extent: x and z in the plane of the opening, y across it. */
  face: { x: [number, number]; y: [number, number]; z: [number, number] };
  /**
   * The leaf's own y extent: the union of the parts that make up its body
   * (core, stiles, rails, glass), leaving out handles, roses, pulls and
   * standoffs. The opening lines sit on its faces.
   */
  slab: [number, number];
  /** The face it opens toward: +1 (+Y, the swing side), -1 (-Y), 0 for a slide. */
  openSide: 1 | -1 | 0;
  /** The resolver keys of its parts. */
  partKeys: string[];
}

/** The motion analysis of a type at one size. */
export interface OpeningMotion {
  /** Every part's motion by key: the OpenAngle probe's when the part turns, else the OpenSlide probe's. */
  parts: Map<string, PartMotion>;
  panels: OperablePanel[];
  /** The closed evaluation the motions are measured from (shared and cached: never mutate). */
  closed: OpeningPart[];
}

const vertexOf = (mesh: MeshData, i: number): V3 => [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];

/**
 * A rigid turn in the plane of coordinates `ia`, `ib` with coordinate `fix`
 * unchanged: its fixed point and angle; null when the part does not move that
 * way, 'still' when it does not turn at all in that plane.
 */
const planarTurn = (closed: MeshData, open: MeshData, ia: number, ib: number, fix: number): { at: Vec2; angle: number } | null | 'still' => {
  const P = closed.positions;
  const Q = open.positions;
  const n = P.length / 3;
  for (let i = fix; i < P.length; i += 3) if (Math.abs(P[i] - Q[i]) > STILL) return null;
  const a = (M: ArrayLike<number>, i: number): Vec2 => [M[i * 3 + ia], M[i * 3 + ib]];
  const c0 = a(P, 0);
  let j = 0;
  let far = 0;
  for (let i = 1; i < n; i++) {
    const c = a(P, i);
    const d = Math.hypot(c[0] - c0[0], c[1] - c0[1]);
    if (d > far) {
      far = d;
      j = i;
    }
  }
  if (far < 1) return null;
  const o0 = a(Q, 0);
  const cj = a(P, j);
  const oj = a(Q, j);
  let angle = Math.atan2(oj[1] - o0[1], oj[0] - o0[0]) - Math.atan2(cj[1] - c0[1], cj[0] - c0[0]);
  while (angle > Math.PI) angle -= 2 * Math.PI;
  while (angle < -Math.PI) angle += 2 * Math.PI;
  if (Math.abs(angle) < MIN_TURN) return 'still';
  // The fixed point p of o = p + R (c - p): (I - R) p = o - R c.
  const cs = Math.cos(angle);
  const sn = Math.sin(angle);
  const bx = o0[0] - (cs * c0[0] - sn * c0[1]);
  const by = o0[1] - (sn * c0[0] + cs * c0[1]);
  const a11 = 1 - cs;
  const a12 = sn;
  const a21 = -sn;
  const a22 = 1 - cs;
  const det = a11 * a22 - a12 * a21;
  const at: Vec2 = [(bx * a22 - a12 * by) / det, (a11 * by - a21 * bx) / det];
  // Every vertex must follow the same turn (same vertex order between evaluations).
  for (let i = 0; i < n; i++) {
    const c = a(P, i);
    const o = a(Q, i);
    const dx = c[0] - at[0];
    const dy = c[1] - at[1];
    if (Math.hypot(at[0] + cs * dx - sn * dy - o[0], at[1] + sn * dx + cs * dy - o[1]) > RIGID_TOL) return null;
  }
  return { at, angle };
};

/** How a part moves between its closed and a moved evaluation (same vertex order). */
export const partMotion = (closed: MeshData, open: MeshData): PartMotion => {
  const P = closed.positions;
  const Q = open.positions;
  const n = P.length / 3;
  if (Q.length !== P.length || n === 0) return { kind: 'other' };
  let moved = 0;
  for (let i = 0; i < P.length; i++) moved = Math.max(moved, Math.abs(P[i] - Q[i]));
  if (moved < STILL) return { kind: 'static' };
  // A straight translation: every vertex moves by the first one's offset.
  const d: V3 = [Q[0] - P[0], Q[1] - P[1], Q[2] - P[2]];
  let slides = true;
  for (let i = 0; i < n && slides; i++)
    if (Math.hypot(Q[i * 3] - P[i * 3] - d[0], Q[i * 3 + 1] - P[i * 3 + 1] - d[1], Q[i * 3 + 2] - P[i * 3 + 2] - d[2]) > RIGID_TOL) slides = false;
  if (slides) return { kind: 'slide', d };
  const v = planarTurn(closed, open, 0, 1, 2);
  if (v && v !== 'still') return { kind: 'turn', pivot: v.at, angle: v.angle };
  const h = planarTurn(closed, open, 1, 2, 0);
  if (h && h !== 'still') return { kind: 'tilt', axis: h.at, angle: h.angle };
  return { kind: 'other' };
};

/** True when the type's variable table has the reserved variable `key`. */
export const typeHasVariable = (type: OpeningObjectType, key: string): boolean =>
  Object.values(Object.values(type.def.groups)[0]?.variables ?? {}).some((v) => reservedKey(v.name) === key);

type Box = { x: [number, number]; y: [number, number]; z: [number, number] };

const boxOf = (mesh: MeshData): Box => {
  const b: Box = { x: [Infinity, -Infinity], y: [Infinity, -Infinity], z: [Infinity, -Infinity] };
  const P = mesh.positions;
  for (let i = 0; i < P.length; i += 3) {
    b.x = [Math.min(b.x[0], P[i]), Math.max(b.x[1], P[i])];
    b.y = [Math.min(b.y[0], P[i + 1]), Math.max(b.y[1], P[i + 1])];
    b.z = [Math.min(b.z[0], P[i + 2]), Math.max(b.z[1], P[i + 2])];
  }
  return b;
};

const joinBox = (a: Box, b: Box): Box => ({
  x: [Math.min(a.x[0], b.x[0]), Math.max(a.x[1], b.x[1])],
  y: [Math.min(a.y[0], b.y[0]), Math.max(a.y[1], b.y[1])],
  z: [Math.min(a.z[0], b.z[0]), Math.max(a.z[1], b.z[1])],
});

/** A part belongs to the leaf body when its x-z extent covers this share of the panel's. */
export const SLAB_AREA_SHARE = 0.1;
/** ...or when it runs this share of the panel's width or height (a narrow stile or rail). */
const SLAB_SPAN_SHARE = 0.9;

/**
 * The y extent of a panel's body: the union of the parts that are large in
 * the plane of the opening (core, stiles, rails, glass), so handles, roses,
 * pulls and standoffs stay out. The whole panel when no part qualifies.
 */
const panelSlab = (face: Box, boxes: Box[]): [number, number] => {
  const w = face.x[1] - face.x[0];
  const h = face.z[1] - face.z[0];
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const b of boxes) {
    const bw = b.x[1] - b.x[0];
    const bh = b.z[1] - b.z[0];
    if (bw * bh >= SLAB_AREA_SHARE * w * h || bw >= SLAB_SPAN_SHARE * w || bh >= SLAB_SPAN_SHARE * h) {
      y0 = Math.min(y0, b.y[0]);
      y1 = Math.max(y1, b.y[1]);
    }
  }
  return y0 <= y1 ? [y0, y1] : [face.y[0], face.y[1]];
};

const touch = (a: Box, b: Box): boolean =>
  (['x', 'y', 'z'] as const).every((k) => a[k][0] <= b[k][1] + PANEL_TOUCH && b[k][0] <= a[k][1] + PANEL_TOUCH);

/** Two part motions are the same rigid motion. */
const sameMotion = (a: PartMotion, b: PartMotion): boolean => {
  if (a.kind === 'turn' && b.kind === 'turn')
    return Math.hypot(a.pivot[0] - b.pivot[0], a.pivot[1] - b.pivot[1]) <= PIVOT_TOL && Math.abs(a.angle - b.angle) < 1e-3;
  if (a.kind === 'tilt' && b.kind === 'tilt')
    return Math.hypot(a.axis[0] - b.axis[0], a.axis[1] - b.axis[1]) <= PIVOT_TOL && Math.abs(a.angle - b.angle) < 1e-3;
  if (a.kind === 'slide' && b.kind === 'slide') return Math.hypot(a.d[0] - b.d[0], a.d[1] - b.d[1], a.d[2] - b.d[2]) <= RIGID_TOL;
  return false;
};

/**
 * Classify every part and group the moving ones into panels (uncached).
 * `turned` is the OpenAngle probe and `slid` the OpenSlide probe, null when
 * the type lacks that variable.
 */
export const deriveOpeningMotion = (closed: OpeningPart[], turned: OpeningPart[] | null, slid: OpeningPart[] | null): OpeningMotion => {
  const turnedBy = new Map((turned ?? []).map((p) => [p.key, p]));
  const slidBy = new Map((slid ?? []).map((p) => [p.key, p]));
  const parts = new Map<string, PartMotion>();
  type Mover = { part: OpeningPart; motion: PartMotion; moved: OpeningPart; box: Box };
  const movers: Mover[] = [];
  for (const p of closed) {
    let motion: PartMotion = { kind: 'static' };
    let moved: OpeningPart | undefined;
    const t = turnedBy.get(p.key);
    if (t) {
      motion = partMotion(p.mesh, t.mesh);
      moved = t;
    }
    const s = slidBy.get(p.key);
    if (motion.kind === 'static' && s) {
      motion = partMotion(p.mesh, s.mesh);
      moved = s;
    }
    parts.set(p.key, motion);
    if (moved && (motion.kind === 'turn' || motion.kind === 'tilt' || motion.kind === 'slide'))
      movers.push({ part: p, motion, moved, box: boxOf(p.mesh) });
  }
  // One motion, then touching closed boxes (union-find in part order).
  const parent = movers.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < movers.length; i++)
    for (let j = i + 1; j < movers.length; j++)
      if (sameMotion(movers[i].motion, movers[j].motion) && touch(movers[i].box, movers[j].box)) {
        const a = find(i);
        const b = find(j);
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
      }
  const groups = new Map<number, Mover[]>();
  movers.forEach((mv, i) => {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(mv);
    else groups.set(r, [mv]);
  });
  const panels: OperablePanel[] = [];
  for (const g of groups.values()) {
    const face = g.slice(1).reduce((b, mv) => joinBox(b, mv.box), g[0].box);
    const slab = panelSlab(face, g.map((mv) => mv.box));
    const m = g[0].motion;
    // The side it opens toward: where its vertices go across the wall, on average.
    let dy = 0;
    for (const mv of g) {
      const P = mv.part.mesh.positions;
      const Q = mv.moved.mesh.positions;
      for (let i = 1; i < P.length; i += 3) dy += Q[i] - P[i];
    }
    const side: 1 | -1 = dy >= 0 ? 1 : -1;
    const partKeys = g.map((mv) => mv.part.key);
    if (m.kind === 'turn') {
      const pivot: Vec2 = [g.reduce((s, mv) => s + (mv.motion as { pivot: Vec2 }).pivot[0], 0) / g.length, g.reduce((s, mv) => s + (mv.motion as { pivot: Vec2 }).pivot[1], 0) / g.length];
      const hingeEdge = Math.abs(pivot[0] - face.x[0]) <= Math.abs(pivot[0] - face.x[1]) ? face.x[0] : face.x[1];
      panels.push({ kind: 'turn-v', hinge: pivot, angle: m.angle, hingeEdge, face, slab, openSide: side, partKeys });
    } else if (m.kind === 'tilt') {
      const axis: Vec2 = [g.reduce((s, mv) => s + (mv.motion as { axis: Vec2 }).axis[0], 0) / g.length, g.reduce((s, mv) => s + (mv.motion as { axis: Vec2 }).axis[1], 0) / g.length];
      const span = Math.max(1e-9, face.z[1] - face.z[0]);
      const t = (axis[1] - face.z[0]) / span;
      const hung = t >= 0.8 ? 'awning' : t <= 0.2 ? 'hopper' : 'pivot';
      const hingeEdge = hung === 'awning' ? face.z[1] : hung === 'hopper' ? face.z[0] : t >= 0.5 ? face.z[1] : face.z[0];
      panels.push({ kind: 'turn-h', hung, hinge: axis, angle: m.angle, hingeEdge, face, slab, openSide: side, partKeys });
    } else if (m.kind === 'slide') {
      const [dx, dyy, dz] = m.d;
      if (Math.abs(dyy) <= RIGID_TOL && Math.abs(dz) <= RIGID_TOL && Math.abs(dx) > RIGID_TOL)
        panels.push({ kind: 'slide-x', travel: dx > 0 ? 1 : -1, face, slab, openSide: 0, partKeys });
      else if (Math.abs(dx) <= RIGID_TOL && Math.abs(dyy) <= RIGID_TOL && Math.abs(dz) > RIGID_TOL)
        panels.push({ kind: 'slide-z', travel: dz > 0 ? 1 : -1, face, slab, openSide: 0, partKeys });
      // A slide on a slant is no panel kind the drawings know.
    }
  }
  // A stable order: along the opening, then up.
  panels.sort((a, b) => a.face.x[0] - b.face.x[0] || a.face.z[0] - b.face.z[0]);
  return { parts, panels, closed };
};

// --- Cache (bounded, oldest first) ---------------------------------------------------

/** Entries the cache keeps: every opening of a large model, a few sizes each. */
export const MOTION_CACHE_MAX = 4096;
const motionCache = new TracedCache<OpeningMotion>(MOTION_CACHE_MAX);

/** Drop every cached motion analysis (tests). */
export const clearOpeningMotionCache = (): void => motionCache.clear();

const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * The cache key of a type at a size with the opening's own values, without
 * the parameters: the caches over a motion analysis add the values of the
 * parameters its evaluations read (paramReads.ts).
 */
export const openingTypeKey = (
  type: OpeningObjectType,
  host: OpeningHostSize,
  values: Record<Id, number> | undefined,
): string => [type.id, type.rev, r6(host.width), r6(host.height), r6(host.thickness), openingValuesKey(values)].join('|');

/**
 * The motion analysis of a type at a host size (cached): the closed, turned
 * and slid evaluations come from the resolver's own cache. A type without
 * OpenAngle is not turned, one without OpenSlide not slid. The entry keys on
 * the parameters those evaluations read.
 */
export const openingTypeMotion = (
  type: OpeningObjectType,
  host: OpeningHostSize,
  values: Record<Id, number> | undefined,
  parameters: Record<Id, Parameter>,
): OpeningMotion =>
  motionCache.getOrCompute(openingTypeKey(type, host, values), parameters, () => {
    const closed = evaluateOpeningType(type, host, values, parameters, { closed: true });
    const turned = typeHasVariable(type, OPENING_RESERVED.openAngle)
      ? evaluateOpeningType(type, host, values, parameters, { openAngle: ANGLE_PROBE, openSlide: 0 })
      : null;
    const slid = typeHasVariable(type, OPENING_RESERVED.openSlide)
      ? evaluateOpeningType(type, host, values, parameters, { openAngle: 0, openSlide: slideProbe(host.width) })
      : null;
    return deriveOpeningMotion(closed, turned, slid);
  });

// --- Symbols drawn from the panels ------------------------------------------------

/**
 * An arrow from `from` to `to` with an open head: the shaft, then the head as
 * one polyline of two short strokes meeting at the tip (30 degrees off the
 * shaft, `head` long).
 */
export const arrowPolylines = (from: Vec2, to: Vec2, head: number): Vec2[][] => {
  const len = Math.hypot(to[0] - from[0], to[1] - from[1]);
  if (!(len > 0)) return [];
  const u: Vec2 = [(to[0] - from[0]) / len, (to[1] - from[1]) / len];
  const c = Math.cos(Math.PI / 6);
  const s = Math.sin(Math.PI / 6);
  const back = (sn: number): Vec2 => [to[0] - head * (c * u[0] - sn * u[1]), to[1] - head * (sn * u[0] + c * u[1])];
  return [
    [from, to],
    [back(s), to, back(-s)],
  ];
};

/** Share of the panel width the plan's sliding arrow takes. */
export const PLAN_ARROW_SHARE = 0.4;

/**
 * The plan's sliding arrow of a panel that slides along X: on its own track
 * (the middle of its closed y), centred on the panel, {@link PLAN_ARROW_SHARE}
 * of its width long, pointing the way it opens. Local plan polylines; empty
 * for any other panel.
 */
export const panelPlanArrow = (p: OperablePanel): Vec2[][] => {
  if (p.kind !== 'slide-x' || !p.travel) return [];
  const w = p.face.x[1] - p.face.x[0];
  const len = PLAN_ARROW_SHARE * w;
  const cx = (p.face.x[0] + p.face.x[1]) / 2;
  const y = (p.face.y[0] + p.face.y[1]) / 2;
  const half = (len / 2) * p.travel;
  return arrowPolylines([cx - half, y], [cx + half, y], Math.min(len * 0.3, 120));
};

/** Share of the panel's extent along its travel the face arrow of a slider takes. */
export const FACE_ARROW_SHARE = 0.6;

/**
 * The opening lines of a panel on the plane y = `y` of the local frame
 * (closed position), as polylines of [x, y, z] points:
 *  - a turn about a vertical line: 'converge' runs from the two corners of the
 *    free edge to the middle of the hinge edge (apex on the hinge side),
 *    'diverge' from the two hinge-edge corners to the middle of the free edge;
 *  - a turn about a horizontal line: the same with top and bottom;
 *  - a slide: an arrow across the face the way it opens, in both conventions.
 * 'off' gives none.
 */
export const panelOpeningLines = (p: OperablePanel, mode: OpeningLinesMode, y: number): V3[][] => {
  if (mode === 'off') return [];
  const [x0, x1] = p.face.x;
  const [z0, z1] = p.face.z;
  const xm = (x0 + x1) / 2;
  const zm = (z0 + z1) / 2;
  const converge = mode === 'converge';
  if (p.kind === 'turn-v') {
    const xh = p.hingeEdge ?? x0;
    const xf = xh === x0 ? x1 : x0;
    const [base, apex] = converge ? [xf, xh] : [xh, xf];
    return [[[base, y, z0], [apex, y, zm], [base, y, z1]]];
  }
  if (p.kind === 'turn-h') {
    const zh = p.hingeEdge ?? z1;
    const zf = zh === z0 ? z1 : z0;
    const [base, apex] = converge ? [zf, zh] : [zh, zf];
    return [[[x0, y, base], [xm, y, apex], [x1, y, base]]];
  }
  const t = p.travel ?? 1;
  if (p.kind === 'slide-x') {
    const half = ((FACE_ARROW_SHARE * (x1 - x0)) / 2) * t;
    const head = Math.min(0.25 * FACE_ARROW_SHARE * (x1 - x0), 150);
    return arrowPolylines([xm - half, zm], [xm + half, zm], head).map((pl) => pl.map(([x, z]): V3 => [x, y, z]));
  }
  const half = ((FACE_ARROW_SHARE * (z1 - z0)) / 2) * t;
  const head = Math.min(0.25 * FACE_ARROW_SHARE * (z1 - z0), 150);
  return arrowPolylines([zm - half, xm], [zm + half, xm], head).map((pl) => pl.map(([z, x]): V3 => [x, y, z]));
};

/**
 * The rigid motion that carries `from` onto `to` (the same part, same vertex
 * order), fitted on three well-spread vertices; null when the part is
 * degenerate or the vertex counts differ.
 */
export const rigidFit = (from: MeshData, to: MeshData): ((p: V3) => V3) | null => {
  const n = from.positions.length / 3;
  if (to.positions.length !== from.positions.length || n < 3) return null;
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const p0 = vertexOf(from, 0);
  let i1 = 0;
  let best = 0;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(...sub(vertexOf(from, i), p0));
    if (d > best) {
      best = d;
      i1 = i;
    }
  }
  if (best < 1e-6) return null;
  const e1 = sub(vertexOf(from, i1), p0).map((c) => c / best) as V3;
  let i2 = 0;
  best = 0;
  for (let i = 1; i < n; i++) {
    const v = sub(vertexOf(from, i), p0);
    const d = Math.hypot(...cross(v, e1));
    if (d > best) {
      best = d;
      i2 = i;
    }
  }
  if (best < 1e-6) return null;
  const frame = (m: MeshData): [V3, V3, V3, V3] | null => {
    const o = vertexOf(m, 0);
    const a = sub(vertexOf(m, i1), o);
    const la = Math.hypot(...a);
    if (la < 1e-9) return null;
    const u = a.map((c) => c / la) as V3;
    const b = sub(vertexOf(m, i2), o);
    const bp = sub(b, u.map((c) => c * dot(b, u)) as V3);
    const lb = Math.hypot(...bp);
    if (lb < 1e-9) return null;
    const v = bp.map((c) => c / lb) as V3;
    return [o, u, v, cross(u, v)];
  };
  const F = frame(from);
  const G = frame(to);
  if (!F || !G) return null;
  return (p: V3): V3 => {
    const d = sub(p, F[0]);
    const a = dot(d, F[1]);
    const b = dot(d, F[2]);
    const c = dot(d, F[3]);
    return [0, 1, 2].map((k) => G[0][k] + a * G[1][k] + b * G[2][k] + c * G[3][k]) as V3;
  };
};

/**
 * The opening lines of every panel of a typed opening as it is drawn in 3D:
 * on both faces of each panel's body (its slab, {@link OPENING_LINE_OFFSET} off them), moved
 * with the panel to where `drawn` (the opening's own evaluation) has it. Flat
 * local segment pairs [x0, y0, z0, x1, y1, z1, ...]; empty when `mode` is
 * 'off' or nothing operates.
 */
export const openingLines3dLocal = (motion: OpeningMotion, drawn: OpeningPart[], mode: OpeningLinesMode): Float32Array => {
  if (mode === 'off' || motion.panels.length === 0) return new Float32Array(0);
  const closedBy = new Map(motion.closed.map((p) => [p.key, p]));
  const drawnBy = new Map(drawn.map((p) => [p.key, p]));
  const out: number[] = [];
  for (const panel of motion.panels) {
    const key = panel.partKeys.find((k) => closedBy.has(k) && drawnBy.has(k));
    if (!key) continue;
    const move = rigidFit(closedBy.get(key)!.mesh, drawnBy.get(key)!.mesh);
    if (!move) continue;
    for (const y of [panel.slab[0] - OPENING_LINE_OFFSET, panel.slab[1] + OPENING_LINE_OFFSET])
      for (const pl of panelOpeningLines(panel, mode, y))
        for (let i = 0; i + 1 < pl.length; i++) out.push(...move(pl[i]), ...move(pl[i + 1]));
  }
  return new Float32Array(out);
};
