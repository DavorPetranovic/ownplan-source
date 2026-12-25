/**
 * Walls trimmed to a roof (v92, roof stage 5, decision D5).
 *
 * A wall with `topRoofId` keeps its own record (baseline, height, openings);
 * only its derived top changes. Under the roof's eave outline the top is
 *
 *   top(p) = max(underside(p), floor),  floor = min(own top, plate line Z)
 *
 * where `underside` is the roof's lower surface (the solved top surface less
 * thickness / cos(pitch), the depth of every roof part). So a gable end wall
 * rises to the roof underside, a wall drawn taller than the roof is cut down
 * to it, and a wall under an eave (whose top is at or below the plate line)
 * keeps its top: the underside there runs below the plate. Outside the eave
 * outline the wall keeps its own top. Nothing is stored back; the wall mesh
 * (`buildWallMesh`) reads this on every build, so moving the wall, editing
 * the roof or changing its pitch re-trims it, and releasing the link (deleting
 * `topRoofId`) restores the flat top exactly.
 *
 * That rule raises a wall only when it runs along the roof's footprint (a
 * perimeter wall, so a gable end). Any other linked wall (a partition under
 * the roof) is only cut down: its top is min(underside, own top), never below
 * a 1 mm sliver over its base.
 *
 * The link is dormant (the wall keeps its flat top) while the wall and the
 * roof sit on different storeys, or while the plate line is at or below the
 * wall's base: a roof storey change, a deleted storey or a paste onto another
 * floor never collapses the wall.
 *
 * The plan is split into cells with one top each: every roof face clipped
 * to the wall body, then split on the lines where the underside meets the
 * lower and upper bounds (the cell takes the underside plane between them,
 * the bound beyond them).
 */
import type { Id, Roof, SceneModel, Wall } from '../types';
import { LEVEL_0_ID } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { Vec3 } from '../geometry/vec3';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { resolveRoof, roofHomeLevel, roofPitch, roofPlateZ } from '../roofs/resolve';
import type { SolvedRoofElement } from '../roofs/resolve';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { baseZOfWall, levelOfWall, wallThickness } from '../model';

/** z = a x + b y + c (model mm). */
export interface TopPlane {
  a: number;
  b: number;
  c: number;
}

export const evalTopPlane = (pl: TopPlane, x: number, y: number): number => pl.a * x + pl.b * y + pl.c;

/** One plan cell of a trimmed wall with its top. */
export interface TrimCell {
  ring: Vec2[];
  holes: Vec2[][];
  /** The top over this cell; null = the wall's own top (outside the eave outline). */
  top: TopPlane | null;
}

/** What a trimmed wall's mesh needs from its roof. */
export interface WallRoofTop {
  roofId: Id;
  /** Each face's underside plane with its plan rings. */
  faces: { outer: Vec2[]; holes: Vec2[][]; underside: TopPlane }[];
  eaveOutline: Vec2[];
  /** Highest point of the roof's top surface (an upper bound of every trimmed top). */
  ridgeZ: number;
  plateZ: number;
  /** thickness / cos(pitch): how far the underside runs below the top surface. */
  depth: number;
  /** The wall runs along the roof footprint: its top may rise to the underside (else it is only cut down). */
  raise: boolean;
}

const BIG = 1e7; // half-plane extent (mm), as wall/mesh.ts strips

/** Plane through a planar 3D ring (Newell normal); null when the ring is vertical or degenerate. */
const planeOfRing = (r: Vec3[]): TopPlane | null => {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    nx += (p[1] - q[1]) * (p[2] + q[2]);
    ny += (p[2] - q[2]) * (p[0] + q[0]);
    nz += (p[0] - q[0]) * (p[1] + q[1]);
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  if (Math.abs(nz) < 1e-9 * (Math.abs(nx) + Math.abs(ny) + 1)) return null;
  const n = r.length;
  cx /= n;
  cy /= n;
  cz /= n;
  const a = -nx / nz;
  const b = -ny / nz;
  return { a, b, c: cz - a * cx - b * cy };
};

/**
 * The solved roof a wall's top follows, or null: no link, no roof, roof
 * unsolved, wall and roof on different storeys, or plate line at or below the
 * wall's base (a dormant link: the wall keeps its own flat top).
 */
export const wallRoofTop = (m: SceneModel, wall: Wall): WallRoofTop | null => {
  const roofId = wall.topRoofId;
  const roof = roofId ? m.roofs?.[roofId] : undefined;
  if (!roofId || !roof || !m.walls[wall.id]) return null;
  if ((levelOfWall(m, wall.id)?.id ?? LEVEL_0_ID) !== (roofHomeLevel(m, roof)?.id ?? LEVEL_0_ID)) return null;
  if (roofPlateZ(m, roof) <= baseZOfWall(m, wall.id) + 1) return null;
  // The uncut roof plane: a skylight hole leaves the wall under it whole.
  const resolved = resolveRoof(m, roof, { openings: false });
  if (resolved.status !== 'solved') return null;
  return roofTopOf(m, roof, resolved, alongFootprint(wall.baseline, roof.footprint, wallThickness(m, wall) + 1));
};

/** Whether a wall's roof link takes effect (see {@link wallRoofTop}). */
export const wallTrimActive = (m: SceneModel, wallId: Id): boolean => {
  const w = m.walls[wallId];
  return !!w?.topRoofId && wallRoofTop(m, w) !== null;
};

/** Every baseline vertex and segment midpoint lies within `tol` of the footprint ring. */
const alongFootprint = (baseline: Vec2[], footprint: Vec2[], tol: number): boolean => {
  if (baseline.length < 2 || footprint.length < 3) return false;
  const pts: Vec2[] = [...baseline];
  for (let i = 0; i + 1 < baseline.length; i++)
    pts.push([(baseline[i][0] + baseline[i + 1][0]) / 2, (baseline[i][1] + baseline[i + 1][1]) / 2]);
  return pts.every((p) => distToRing(p, footprint) <= tol);
};

const roofTopOf = (m: SceneModel, roof: Roof, resolved: SolvedRoofElement, raise: boolean): WallRoofTop | null => {
  const pitch = roofPitch(m, roof);
  const depth = roof.thickness / Math.cos(pitch);
  if (!Number.isFinite(depth)) return null;
  const faces: WallRoofTop['faces'] = [];
  for (const f of resolved.faces) {
    const top = planeOfRing(f.outer3);
    if (!top) continue;
    faces.push({ outer: f.outer, holes: f.holes, underside: { a: top.a, b: top.b, c: top.c - depth } });
  }
  if (faces.length === 0) return null;
  return { roofId: roof.id, faces, eaveOutline: resolved.eaveOutline, ridgeZ: resolved.ridgeZ, plateZ: roofPlateZ(m, roof), depth, raise };
};

/** Polygon boolean of one ring-with-holes against another; [] on an engine refusal. */
const clip = (
  op: 'intersection' | 'difference',
  ring: Vec2[],
  holes: Vec2[][],
  outer: Vec2[],
  outerHoles: Vec2[][] = [],
): { ring: Vec2[]; holes: Vec2[][] }[] => {
  const r = polyBool(op, [{ outer: ring, holes }], [{ outer, holes: outerHoles }]);
  if (!r.ok) return [];
  return r.value
    .filter((p) => p.outer.length >= 3)
    .map((p) => ({ ring: p.outer, holes: p.holes.filter((h) => h.length >= 3) }));
};

/** The half-plane where `pl` is at or above `z` (a large rectangle). */
const halfPlaneAbove = (pl: TopPlane, z: number, above: boolean): Vec2[] | null => {
  const g2 = pl.a * pl.a + pl.b * pl.b;
  if (g2 < 1e-18) return null; // flat: wholly above or below
  const g = Math.sqrt(g2);
  const ux = pl.a / g;
  const uy = pl.b / g;
  // A point on the line a x + b y + c = z.
  const k = (z - pl.c) / g2;
  const px = pl.a * k;
  const py = pl.b * k;
  const s = above ? 1 : -1;
  const dx = -uy;
  const dy = ux;
  const r: Vec2[] = [
    [px - dx * BIG, py - dy * BIG],
    [px + dx * BIG, py + dy * BIG],
    [px + dx * BIG + s * ux * BIG, py + dy * BIG + s * uy * BIG],
    [px - dx * BIG + s * ux * BIG, py - dy * BIG + s * uy * BIG],
  ];
  return r;
};

/**
 * Split one body piece of a trimmed wall into cells with one top each: under
 * the eave outline the top is the underside clamped to `lo..hi` (see the
 * module note); outside it the cell keeps the wall's own top (`top: null`).
 */
export const trimCells = (
  rt: WallRoofTop,
  piece: { outer: Vec2[]; holes: Vec2[][] },
  lo: number,
  hi: number = Infinity,
): TrimCell[] => {
  const out: TrimCell[] = [];
  const flat = (c: number): TopPlane => ({ a: 0, b: 0, c });
  for (const f of rt.faces) {
    for (const part of clip('intersection', piece.outer, piece.holes, f.outer, f.holes)) {
      const u = f.underside;
      const below = halfPlaneAbove(u, lo, false);
      if (!below) {
        out.push({ ...part, top: u.c < lo ? flat(lo) : u.c > hi ? flat(hi) : u });
        continue;
      }
      // Underside under `lo`: the floor.
      for (const c of clip('intersection', part.ring, part.holes, below)) out.push({ ...c, top: flat(lo) });
      // Underside at or over `lo`: the underside, capped at `hi`.
      for (const c of clip('intersection', part.ring, part.holes, halfPlaneAbove(u, lo, true)!)) {
        if (!Number.isFinite(hi)) {
          out.push({ ...c, top: u });
          continue;
        }
        for (const d of clip('intersection', c.ring, c.holes, halfPlaneAbove(u, hi, false)!)) out.push({ ...d, top: u });
        for (const d of clip('intersection', c.ring, c.holes, halfPlaneAbove(u, hi, true)!)) out.push({ ...d, top: flat(hi) });
      }
    }
  }
  for (const c of clip('difference', piece.outer, piece.holes, rt.eaveOutline)) out.push({ ...c, top: null });
  return out;
};

/** Distance from `p` to the ring's nearest edge. */
const distToRing = (p: Vec2, r: Vec2[]): number => {
  let best = Infinity;
  for (let i = 0; i < r.length; i++) {
    const a = r[i];
    const b = r[(i + 1) % r.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
    best = Math.min(best, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t));
  }
  return best;
};

/** Within this distance (mm) of the eave outline a baseline end counts as under it. */
const UNDER_TOL = 1;

/**
 * The walls "Trim walls to roof" links: on the roof's storey, baseline under
 * the eave outline (its midpoint and both ends inside or on it).
 */
export const wallsUnderRoof = (m: SceneModel, roofId: Id): Id[] => {
  const roof = m.roofs?.[roofId];
  if (!roof) return [];
  const resolved = resolveRoof(m, roof);
  if (resolved.status !== 'solved') return [];
  const ring = resolved.eaveOutline;
  const levelId = roofHomeLevel(m, roof)?.id ?? LEVEL_0_ID;
  const inside = (p: Vec2): boolean => pointInPolygon(p, ring) || distToRing(p, ring) <= UNDER_TOL;
  const out: Id[] = [];
  for (const w of Object.values(m.walls)) {
    if ((w.levelId ?? LEVEL_0_ID) !== levelId || w.baseline.length < 2) continue;
    const a = w.baseline[0];
    const b = w.baseline[w.baseline.length - 1];
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (inside(mid) && inside(a) && inside(b)) out.push(w.id);
  }
  return out;
};

/** The walls whose top follows `roofId`. */
export const wallsTrimmedTo = (m: SceneModel, roofId: Id): Id[] =>
  Object.values(m.walls)
    .filter((w) => w.topRoofId === roofId)
    .map((w) => w.id);

/** Link every wall under the roof to it (mutates); returns the walls linked. */
export const trimWallsToRoof = (m: SceneModel, roofId: Id): Id[] => {
  const ids = wallsUnderRoof(m, roofId);
  for (const id of ids) m.walls[id] = { ...m.walls[id], topRoofId: roofId };
  return ids;
};

/** Drop the roof link of every wall trimmed to `roofId` (mutates); returns the walls released. */
export const releaseWallsFromRoof = (m: SceneModel, roofId: Id): Id[] => {
  const ids = wallsTrimmedTo(m, roofId);
  for (const id of ids) {
    const { topRoofId: _gone, ...rest } = m.walls[id];
    m.walls[id] = rest;
  }
  return ids;
};

/** Load: drop a `topRoofId` that names no roof (mutates). */
export const pruneWallRoofLinks = (m: SceneModel): void => {
  for (const [id, w] of Object.entries(m.walls)) {
    if (w.topRoofId === undefined) continue;
    if (typeof w.topRoofId === 'string' && m.roofs?.[w.topRoofId]) continue;
    const { topRoofId: _gone, ...rest } = w;
    m.walls[id] = rest;
  }
};
