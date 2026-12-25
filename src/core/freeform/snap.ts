/**
 * Snap candidates for drawing on a Free form, in world space. No camera here:
 * the caller turns a cursor ray into a point on the drawing plane first and
 * decides which candidate is near enough on screen.
 */
import { type Vec3 } from '../geometry/vec3';
import { add, distance, dot, length, lerp, normalize, projectToPlane, scale, sub } from './math3';
import { freeformEdges } from './mesh';
import { type FreeformGeometry, type Plane3 } from './types';

export interface FreeformSnapPoint {
  point: Vec3;
  kind: 'vertex' | 'midpoint';
}

/** Every vertex a face uses, then the midpoint of every edge. */
export const freeformSnapPoints = (geom: FreeformGeometry): FreeformSnapPoint[] => {
  const edges = freeformEdges(geom);
  const used = new Set<number>();
  for (const [a, b] of edges) {
    used.add(a);
    used.add(b);
  }
  const out: FreeformSnapPoint[] = [];
  for (const i of [...used].sort((a, b) => a - b)) out.push({ point: geom.vertices[i], kind: 'vertex' });
  for (const [a, b] of edges) out.push({ point: lerp(geom.vertices[a], geom.vertices[b], 0.5), kind: 'midpoint' });
  return out;
};

export type FreeformAxis = 'x' | 'y' | 'z';

const AXES: [FreeformAxis, Vec3][] = [
  ['x', [1, 0, 0]],
  ['y', [0, 1, 0]],
  ['z', [0, 0, 1]],
];

/**
 * Snap a cursor point on `plane` onto a world axis direction through `from`
 * (both taken in the plane): X or Y, and Z when the plane is vertical. An axis
 * square to the plane has no direction in it and is skipped. Returns the
 * nearest axis whose line passes within `toleranceMm` of the cursor, or null.
 */
export const axisInference = (
  from: Vec3,
  cursorOnPlane: Vec3,
  plane: Plane3,
  toleranceMm: number,
): { point: Vec3; axis: FreeformAxis } | null => {
  const start = projectToPlane(plane, from);
  const cursor = projectToPlane(plane, cursorOnPlane);
  const offset = sub(cursor, start);
  if (length(offset) < 1e-9) return null;
  const vertical = Math.abs(plane.normal[2]) < 1e-6;

  let best: { point: Vec3; axis: FreeformAxis } | null = null;
  let bestGap = toleranceMm;
  for (const [axis, world] of AXES) {
    if (axis === 'z' && !vertical) continue;
    const inPlane = sub(world, scale(plane.normal, dot(world, plane.normal)));
    if (length(inPlane) < 1e-6) continue;
    const dir = normalize(inPlane);
    const point = add(start, scale(dir, dot(offset, dir)));
    const gap = distance(point, cursor);
    if (gap <= bestGap && (best === null || gap < bestGap)) {
      best = { point, axis };
      bestGap = gap;
    }
  }
  return best;
};
