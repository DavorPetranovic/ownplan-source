/**
 * Rectangle corner builders for the draw command. Pure functions on `[x,y]`
 * tuples — the overlay uses them for both the live preview and the committed
 * profile, and they are unit-tested directly.
 */

import { type Vec2 } from './vec2';

/**
 * Axis-aligned rectangle from two opposite corners `a` and `b`, returned as a
 * CCW-ish vertex loop (a → (b.x,a.y) → b → (a.x,b.y)). Winding follows the drag
 * direction, matching the freehand polygon tool (the rest of the pipeline is
 * winding-tolerant).
 */
export const axisRectCorners = (a: Vec2, b: Vec2): Vec2[] => [
  [a[0], a[1]],
  [b[0], a[1]],
  [b[0], b[1]],
  [a[0], b[1]],
];

/**
 * Rotated rectangle from a base edge `a → b` and a third point `c` whose signed
 * perpendicular distance from that edge sets the rectangle's height. Returns the
 * loop a → b → b+h·n → a+h·n, where n is the left normal of a→b. A zero-length
 * base has no direction, so the points are returned as-is (degenerate).
 */
export const rotatedRectCorners = (a: Vec2, b: Vec2, c: Vec2): Vec2[] => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return [a, b, c, a];
  const nx = -dy / len; // left normal of a→b
  const ny = dx / len;
  const h = (c[0] - b[0]) * nx + (c[1] - b[1]) * ny; // signed perpendicular distance
  return [
    [a[0], a[1]],
    [b[0], b[1]],
    [b[0] + nx * h, b[1] + ny * h],
    [a[0] + nx * h, a[1] + ny * h],
  ];
};
