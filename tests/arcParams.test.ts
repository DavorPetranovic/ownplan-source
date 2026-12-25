/**
 * Curved geometry Phase C — parameter-driven arcs.
 *
 * A **sweep** ('angle') parameter sets an edge's included angle directly; a
 * **radius** ('distance') parameter recomputes the sweep so the arc holds that
 * radius as its chord changes. Both propagate through `resolveModel` when the
 * parameter value changes.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  resolveModel,
  createOpenPathProfile,
  arcRadius,
  sweepForRadius,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
} from '@core/index';

/** One straight edge (0,0)→(1000,0) as an open path; returns its edge id. */
const oneEdge = (m: SceneModel): Id => {
  const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'p', LEVEL_0_ID);
  return m.profiles[pid].edgeIds[0];
};

const withEnd = (m: SceneModel, eid: Id, end: [number, number]): SceneModel => ({
  ...m,
  edges: { ...m.edges, [eid]: { ...m.edges[eid], end } },
});

describe('sweepForRadius (pure)', () => {
  it('inverts arcRadius', () => {
    const sweep = sweepForRadius(1000, 800, 0.1);
    expect(arcRadius(1000, sweep)).toBeCloseTo(800, 6);
    expect(sweep).toBeGreaterThan(0); // preserved CCW sign
  });

  it('clamps to a semicircle when the radius is below chord/2', () => {
    expect(sweepForRadius(1000, 400, 0)).toBeCloseTo(Math.PI, 9); // r<500 → semicircle
  });

  it('preserves the sign and the major-arc class', () => {
    expect(sweepForRadius(1000, 800, -0.1)).toBeLessThan(0);
    expect(Math.abs(sweepForRadius(1000, 800, 4))).toBeGreaterThan(Math.PI); // major stays major
  });
});

describe('sweep parameter drives the included angle', () => {
  it('sets and updates the sweep from an angle parameter (degrees)', () => {
    const m = emptyModel();
    const eid = oneEdge(m);
    m.parameters['pa'] = { id: 'pa', name: 'Angle', value: 90, unit: 'deg', kind: 'angle' };
    m.edges[eid].sweepParameterId = 'pa';

    expect(resolveModel(m).edges[eid].sweep).toBeCloseTo(Math.PI / 2, 6);

    m.parameters['pa'].value = 45;
    expect(resolveModel(m).edges[eid].sweep).toBeCloseTo(Math.PI / 4, 6);
  });
});

describe('radius parameter holds the radius', () => {
  it('recomputes sweep to keep the radius as the chord changes', () => {
    const m = emptyModel();
    const eid = oneEdge(m);
    m.parameters['pr'] = { id: 'pr', name: 'Radius', value: 800, unit: 'mm' };
    m.edges[eid].radiusParameterId = 'pr';

    const r1 = resolveModel(m);
    expect(arcRadius(1000, r1.edges[eid].sweep!)).toBeCloseTo(800, 3);

    // Lengthen the chord to 1200 → the sweep must re-solve to still give r=800.
    const r2 = resolveModel(withEnd(r1, eid, [1200, 0]));
    expect(arcRadius(1200, r2.edges[eid].sweep!)).toBeCloseTo(800, 3);
  });

  it('propagates a radius parameter value change', () => {
    const m = emptyModel();
    const eid = oneEdge(m);
    m.parameters['pr'] = { id: 'pr', name: 'Radius', value: 800, unit: 'mm' };
    m.edges[eid].radiusParameterId = 'pr';
    expect(arcRadius(1000, resolveModel(m).edges[eid].sweep!)).toBeCloseTo(800, 3);

    m.parameters['pr'].value = 600;
    expect(arcRadius(1000, resolveModel(m).edges[eid].sweep!)).toBeCloseTo(600, 3);
  });
});
