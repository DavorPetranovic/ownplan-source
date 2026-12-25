/**
 * Dev-note regressions (round 8):
 * - A hole crossing a contour used to make the whole surface vanish (crossing
 *   cdt2d constraints threw): contour constraints are now clipped to the
 *   usable surface (inside boundary, outside holes), so the mesh survives and
 *   the contour still shapes the surface outside the hole.
 * - Measure tool: arrow keys lock an axis, Shift is a transient ortho lock.
 */

import { describe, it, expect } from 'vitest';
import { emptyModel, terrainMesh, sampleTerrainElevation, type SceneModel } from '../src/core/index';
import { createMeasureSlice } from '@state/slices/measure';

const siteWithHoleAndContour = (): SceneModel => {
  const m = emptyModel();
  m.terrains['t'] = {
    id: 't',
    name: 'Site',
    boundary: [
      [0, 0, 0],
      [10000, 0, 0],
      [10000, 10000, 0],
      [0, 10000, 0],
    ],
    points: {},
    // A contour straight through the hole (and past it) at y=5000, z=2000.
    contours: {
      c1: { id: 'c1', points: [[1000, 5000, 2000], [9000, 5000, 2000]] },
    },
    regions: {},
    holes: [
      [
        [4000, 4000, 0],
        [6000, 4000, 0],
        [6000, 6000, 0],
        [4000, 6000, 0],
      ],
    ],
  };
  return m;
};

describe('holes crossing contours', () => {
  it('the surface survives and the hole stays void', () => {
    const t = siteWithHoleAndContour().terrains['t'];
    const mesh = terrainMesh(t);
    expect(mesh).not.toBeNull(); // used to vanish entirely
    expect(sampleTerrainElevation(t, [5000, 5000])).toBeNull(); // inside the hole
    // The contour still shapes the surface outside the hole.
    expect(sampleTerrainElevation(t, [2000, 5000])).toBeCloseTo(2000, 3);
    expect(sampleTerrainElevation(t, [8000, 5000])).toBeCloseTo(2000, 3);
  });

  it('a contour running past the boundary no longer kills the mesh either', () => {
    const t = siteWithHoleAndContour().terrains['t'];
    t.contours['c2'] = { id: 'c2', points: [[-2000, 2000, 500], [12000, 2000, 500]] };
    expect(terrainMesh(t)).not.toBeNull();
    expect(sampleTerrainElevation(t, [5000, 2000])).toBeCloseTo(500, 3);
  });
});

describe('measure axis lock', () => {
  const harness = () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let state: any = {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const set = (patch: any) => (state = { ...state, ...patch });
    const get = () => state;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    Object.assign(state, createMeasureSlice(set, get, (() => {}) as any));
    return get;
  };

  it('arrow lock pins the axis to the last point; tapping again frees it', () => {
    const get = harness();
    get().startMeasure();
    get().addMeasurePoint([1000, 1000]);
    get().toggleMeasureAxisLock('x');
    get().setMeasureCursor([5000, 4000]);
    expect(get().measure.cursor).toEqual([5000, 1000]); // y pinned
    get().addMeasurePoint([5000, 4000]);
    expect(get().measure.points[1]).toEqual([5000, 1000]);
    get().toggleMeasureAxisLock('x');
    expect(get().measure.axisLock).toBeNull();
  });

  it('ortho (Shift) locks the dominant axis transiently', () => {
    const get = harness();
    get().startMeasure();
    get().addMeasurePoint([0, 0]);
    get().setMeasureOrtho(true);
    get().setMeasureCursor([3000, 800]);
    expect(get().measure.cursor).toEqual([3000, 0]); // x dominant
    get().setMeasureCursor([500, 4000]);
    expect(get().measure.cursor).toEqual([0, 4000]); // y dominant
    get().setMeasureOrtho(false);
    get().setMeasureCursor([500, 4000]);
    expect(get().measure.cursor).toEqual([500, 4000]);
  });
});
