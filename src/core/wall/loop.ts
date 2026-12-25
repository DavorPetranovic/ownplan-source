/**
 * Closed wall loops in plan: the region a ring of walls encloses, and the
 * outer face of that ring. Pure core. The walls of one storey are read through
 * their junction-resolved bodies (`resolveWallBands`), so corners are mitred
 * and wall thickness counts, then unioned through the `polygon-boolean-2d`
 * slot. A closed ring of walls unions to one piece with a hole; the hole is the
 * inside face, the piece's outer ring the outside face.
 *
 * Used by "Roof over walls" (the outer face is the plate line) and later by
 * rooms (the inner face).
 */
import { LEVEL_0_ID, type Id, type SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MultiPoly, PolyWithHoles } from '../geometry/polyTypes';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { resolveWallBands } from './junctions';

/** The loop of walls around a point: its outer face and the inner face the point lies in. */
export interface WallLoop {
  /** Outside face of the walls, counter-clockwise, collinear points dropped. */
  outer: Vec2[];
  /** Inside face (the hole the point lies in), counter-clockwise, collinear points dropped. */
  inner: Vec2[];
}

const signedArea = (ring: readonly Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

/** A ring counter-clockwise, repeated and collinear points (within `tol` mm) dropped. */
export const cleanRing = (ring: readonly Vec2[], tol = 0.5): Vec2[] => {
  let pts = ring.map((p) => [p[0], p[1]] as Vec2);
  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    for (let i = 0; i < pts.length && pts.length >= 3; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length];
      const b = pts[i];
      const c = pts[(i + 1) % pts.length];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const same = Math.hypot(b[0] - a[0], b[1] - a[1]) <= tol;
      // Distance of b from the line a-c: area of the triangle / base.
      const off = len > 0 ? Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / len : 0;
      if (same || off <= tol) {
        pts = pts.filter((_, j) => j !== i);
        changed = true;
        i--;
      }
    }
  }
  if (pts.length < 3) return [];
  return signedArea(pts) < 0 ? pts.reverse() : pts;
};

/** Union of the resolved wall bodies of one storey; null when the boolean refuses. */
export const wallUnionOnLevel = (m: SceneModel, levelId: Id): MultiPoly | null => {
  const bands = resolveWallBands(m);
  let acc: MultiPoly | null = null;
  for (const w of Object.values(m.walls)) {
    if ((w.levelId ?? LEVEL_0_ID) !== levelId) continue;
    const polys = bands.get(w.id)?.polys ?? [];
    for (const p of polys) {
      if (p.outer.length < 3) continue;
      if (!acc) {
        acc = [p];
        continue;
      }
      const r = polyBool('union', acc, [p]);
      if (!r.ok) return null;
      acc = r.value;
    }
  }
  return acc ?? [];
};

/**
 * The closed loop of walls on `levelId` whose inside contains `point`: the
 * innermost hole of the storey's wall union holding the point, with the outer
 * ring of that piece. Null when the point is not enclosed by walls (or lies on
 * a wall body).
 */
export const wallLoopAt = (m: SceneModel, point: Vec2, levelId: Id = LEVEL_0_ID): WallLoop | null => {
  const union = wallUnionOnLevel(m, levelId);
  return union ? wallLoopInUnion(union, point) : null;
};

/** {@link wallLoopAt} on a wall union already computed (a pointer preview reuses one union per model). */
export const wallLoopInUnion = (union: MultiPoly, point: Vec2): WallLoop | null => {
  let best: { piece: PolyWithHoles; hole: Vec2[]; area: number } | null = null;
  for (const piece of union) {
    if (!pointInPolygon(point, piece.outer)) continue;
    for (const hole of piece.holes) {
      if (!pointInPolygon(point, hole)) continue;
      const area = Math.abs(signedArea(hole));
      if (!best || area < best.area) best = { piece, hole, area };
    }
  }
  if (!best) return null;
  const outer = cleanRing(best.piece.outer);
  const inner = cleanRing(best.hole);
  if (outer.length < 3 || inner.length < 3) return null;
  return { outer, inner };
};

/**
 * The OUTER face of the closed loop of walls around `point` on `levelId`
 * (counter-clockwise, wall thickness included), or null when no loop of walls
 * encloses the point.
 */
export const wallLoopOuterBoundary = (m: SceneModel, point: Vec2, levelId: Id = LEVEL_0_ID): Vec2[] | null =>
  wallLoopAt(m, point, levelId)?.outer ?? null;
