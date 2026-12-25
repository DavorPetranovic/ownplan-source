/**
 * Minimal 2D vector math. Vectors are plain [x, y] tuples so they serialise
 * cleanly to JSON and stay decoupled from any rendering library.
 */

export type Vec2 = [number, number];

export const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
export const scale = (a: Vec2, s: number): Vec2 => [a[0] * s, a[1] * s];
export const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];

/** 2D cross product (returns scalar z-component). */
export const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];

export const length = (a: Vec2): number => Math.hypot(a[0], a[1]);

export const distance = (a: Vec2, b: Vec2): number => length(sub(a, b));

export const normalize = (a: Vec2): Vec2 => {
  const len = length(a);
  if (len === 0) return [0, 0];
  return [a[0] / len, a[1] / len];
};

/** Left-hand normal (90 deg CCW rotation). */
export const normalLeft = (a: Vec2): Vec2 => [-a[1], a[0]];

/** Right-hand normal (90 deg CW rotation). */
export const normalRight = (a: Vec2): Vec2 => [a[1], -a[0]];

export const equals = (a: Vec2, b: Vec2, eps = 1e-6): boolean =>
  Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps;

export const clone = (a: Vec2): Vec2 => [a[0], a[1]];
