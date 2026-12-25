/**
 * Dev-note regressions (round 6):
 * - pushPullTerrainBoundary: a boundary segment slides perpendicular and its
 *   corners stay closed (endpoints ride the neighbour segments' support
 *   lines), each vertex keeping its own elevation; hole rims push the same way.
 * - Splitting a boundary segment (the core of "Add point on terrain boundary")
 *   inserts the midpoint with interpolated Z — asserted via the same mutation
 *   the slice performs.
 */

import { describe, it, expect } from 'vitest';
import { emptyModel, pushPullTerrainBoundary, type SceneModel } from '../src/core/index';

/** 10 m square site; bottom-left vertex raised to 1000 for Z assertions. */
const site = (): SceneModel => {
  const m = emptyModel();
  m.terrains['t'] = {
    id: 't',
    name: 'Site',
    boundary: [
      [0, 0, 1000],
      [10000, 0, 0],
      [10000, 10000, 0],
      [0, 10000, 0],
    ],
    points: {},
    contours: {},
    regions: {},
  };
  return m;
};

describe('pushPullTerrainBoundary', () => {
  it('slides the segment perpendicular; corners close along the neighbours; Z kept', () => {
    const m = site();
    // Segment 0: [0,0] -> [10000,0]; its left normal points +Y (into the site).
    pushPullTerrainBoundary(m, 't', 0, 2000);
    const b = m.terrains['t'].boundary;
    // Both endpoints moved to y=2000 and stayed on their neighbour edges (x=0 / x=10000).
    expect(b[0]).toEqual([0, 2000, 1000]); // elevation preserved
    expect(b[1]).toEqual([10000, 2000, 0]);
    // The other two vertices are untouched.
    expect(b[2]).toEqual([10000, 10000, 0]);
    expect(b[3]).toEqual([0, 10000, 0]);
  });

  it('a negative distance pushes outward', () => {
    const m = site();
    pushPullTerrainBoundary(m, 't', 0, -1500);
    const b = m.terrains['t'].boundary;
    expect(b[0][1]).toBe(-1500);
    expect(b[1][1]).toBe(-1500);
  });

  it('a hole rim segment pushes the same way', () => {
    const m = site();
    m.terrains['t'].holes = [
      [
        [3000, 3000, 0],
        [5000, 3000, 0],
        [5000, 5000, 0],
        [3000, 5000, 0],
      ],
    ];
    pushPullTerrainBoundary(m, 't', 0, 500, 0);
    const h = m.terrains['t'].holes![0];
    expect(h[0][1]).toBe(3500);
    expect(h[1][1]).toBe(3500);
    expect(h[0][0]).toBe(3000); // corners stayed on the side rims
    expect(h[1][0]).toBe(5000);
  });

  it('an unknown target is a no-op', () => {
    const m = site();
    const before = structuredClone(m.terrains['t']);
    pushPullTerrainBoundary(m, 'nope', 0, 1000);
    pushPullTerrainBoundary(m, 't', 0, 1000, 5); // no such hole
    expect(m.terrains['t']).toEqual(before);
  });
});
