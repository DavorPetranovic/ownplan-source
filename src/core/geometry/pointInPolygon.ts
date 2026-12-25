/**
 * Point-in-polygon test (ray casting / even-odd rule) for a closed ring of 2D
 * points. Used by entity picking to decide whether the cursor lands on a
 * polygon face. Points on the boundary are treated as inside (the picker also
 * snaps to edges separately, so exact boundary behaviour is not critical).
 */

import { type Vec2 } from './vec2';

/** True if `p` lies inside the closed polygon defined by `ring` (>=3 points). */
export const pointInPolygon = (p: Vec2, ring: Vec2[]): boolean => {
  const n = ring.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects =
      yi > p[1] !== yj > p[1] &&
      p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
};
