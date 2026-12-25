/**
 * Infinite-line utilities used by the offset solver and corner healing.
 * A line is represented by a point on it plus a (non-normalised) direction.
 */

import { type Vec2, sub, cross, add, scale } from './vec2';

export interface Line {
  point: Vec2;
  dir: Vec2;
}

export const lineFromPoints = (a: Vec2, b: Vec2): Line => ({
  point: a,
  dir: sub(b, a),
});

/**
 * Intersection of two infinite lines. Returns null when the lines are
 * parallel (or coincident) within the given epsilon.
 */
export const lineIntersection = (a: Line, b: Line, eps = 1e-9): Vec2 | null => {
  const denom = cross(a.dir, b.dir);
  if (Math.abs(denom) < eps) return null; // parallel

  const diff = sub(b.point, a.point);
  const t = cross(diff, b.dir) / denom;
  return add(a.point, scale(a.dir, t));
};
