/**
 * 2D rigid transform (translation + rotation about +Z) on `[x, y]` tuples.
 *
 * Used to place a group's local-coordinate contents into world space. A group
 * stores its geometry relative to its own origin; rendering applies the
 * transform (or wraps the geometry in a transformed three.js group) and the
 * editor converts world cursor points back to local via `invertTransform`.
 *
 * Pure data + pure functions — no rendering, no Three.js. Scale is intentionally
 * omitted for the MVP; adding it later only touches this module.
 */

import { type Vec2 } from './vec2';

/** Rigid placement: rotate `rotation` radians about +Z, then translate by `position`. */
export interface Transform {
  position: Vec2;
  /** Rotation about +Z, in radians. */
  rotation: number;
}

export const identity = (): Transform => ({ position: [0, 0], rotation: 0 });

/** Local → world: `world = position + R(rotation) · p`. */
export const applyTransform = (t: Transform, p: Vec2): Vec2 => {
  const c = Math.cos(t.rotation);
  const s = Math.sin(t.rotation);
  return [t.position[0] + c * p[0] - s * p[1], t.position[1] + s * p[0] + c * p[1]];
};

/** World → local: `local = R(-rotation) · (p - position)` (inverse of applyTransform). */
export const invertTransform = (t: Transform, p: Vec2): Vec2 => {
  const c = Math.cos(t.rotation);
  const s = Math.sin(t.rotation);
  const dx = p[0] - t.position[0];
  const dy = p[1] - t.position[1];
  // R(-θ): [ c  s; -s  c ]
  return [c * dx + s * dy, -s * dx + c * dy];
};
