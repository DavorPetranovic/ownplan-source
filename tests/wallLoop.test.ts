/**
 * Closed wall loops (core/wall/loop.ts): the outer face of a ring of walls
 * around a point, wall thickness included, for "Roof over walls" (and later
 * rooms, from the inner face). L and U layouts, two thicknesses, an open ring
 * and points outside.
 */
import { describe, expect, it } from 'vitest';
import { LEVEL_0_ID, createWall, emptyModel, wallLoopAt, wallLoopOuterBoundary, type SceneModel } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';

const L: Vec2[] = [
  [0, 0],
  [12000, 0],
  [12000, 6000],
  [6000, 6000],
  [6000, 10000],
  [0, 10000],
];
const U: Vec2[] = [
  [0, 0],
  [10000, 0],
  [10000, 8000],
  [7000, 8000],
  [7000, 3000],
  [3000, 3000],
  [3000, 8000],
  [0, 8000],
];

/** Walls along a closed outline (centre line), `skip` leaves one side out. */
const walls = (outline: Vec2[], thickness: number, skip = -1): SceneModel => {
  const m = emptyModel();
  outline.forEach((a, i) => {
    if (i === skip) return;
    createWall(m, [a, outline[(i + 1) % outline.length]], `W${i}`, { thickness, levelId: LEVEL_0_ID });
  });
  return m;
};

/** The outline pushed out by d (counter-clockwise, right-angled corners). */
const offsetOut = (outline: Vec2[], d: number): Vec2[] => {
  const n = outline.length;
  const lines = outline.map((a, i) => {
    const b = outline[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const nx = (b[1] - a[1]) / len;
    const ny = -(b[0] - a[0]) / len;
    return { a: [a[0] + nx * d, a[1] + ny * d] as Vec2, horizontal: Math.abs(b[1] - a[1]) < 1e-9 };
  });
  return outline.map((_, i) => {
    const prev = lines[(i - 1 + n) % n];
    const cur = lines[i];
    // Corner i joins the previous line and this one: one fixes x, the other y.
    return cur.horizontal ? ([prev.a[0], cur.a[1]] as Vec2) : ([cur.a[0], prev.a[1]] as Vec2);
  });
};

const key = (p: Vec2): string => `${Math.round(p[0])},${Math.round(p[1])}`;
const sameRing = (a: Vec2[] | null, b: Vec2[]): void => {
  expect(a).not.toBeNull();
  expect(a!.length).toBe(b.length);
  expect(new Set(a!.map(key))).toEqual(new Set(b.map(key)));
};
const area = (r: Vec2[]): number => r.reduce((s, p, i) => s + (p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1]), 0) / 2;

describe('wallLoopOuterBoundary', () => {
  it('an L of 200 mm walls: the outer face is the centre line pushed out by 100', () => {
    const ring = wallLoopOuterBoundary(walls(L, 200), [3000, 3000], LEVEL_0_ID);
    sameRing(ring, offsetOut(L, 100));
    // Counter-clockwise.
    expect(area(ring!)).toBeGreaterThan(0);
  });

  it('a U of 300 mm walls: the outer face follows the notch, pushed out by 150', () => {
    const ring = wallLoopOuterBoundary(walls(U, 300), [1500, 4000], LEVEL_0_ID);
    sameRing(ring, offsetOut(U, 150));
  });

  it('the inner face of the same loop is pushed in by half the thickness', () => {
    const loop = wallLoopAt(walls(U, 300), [8500, 1500], LEVEL_0_ID);
    expect(loop).not.toBeNull();
    sameRing(loop!.inner, offsetOut(U, -150));
  });

  it('a point outside the loop, in the U notch, or on a wall body gives null', () => {
    const m = walls(U, 300);
    expect(wallLoopOuterBoundary(m, [20000, 0], LEVEL_0_ID)).toBeNull();
    expect(wallLoopOuterBoundary(m, [5000, 6000], LEVEL_0_ID)).toBeNull();
    expect(wallLoopOuterBoundary(m, [5000, 0], LEVEL_0_ID)).toBeNull();
  });

  it('a ring with a wall missing is no loop', () => {
    expect(wallLoopOuterBoundary(walls(L, 200, 2), [3000, 3000], LEVEL_0_ID)).toBeNull();
  });

  it('walls of another storey do not count', () => {
    expect(wallLoopOuterBoundary(walls(L, 200), [3000, 3000], 'level-other')).toBeNull();
  });
});
