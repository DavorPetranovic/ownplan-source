/**
 * Add vertex and Divide, the pure part (core/edgeSplit.ts): the inside guard,
 * the upright text rule, points along an arc, and Divide cascading across
 * links as a single Add vertex does.
 */
import { describe, expect, it } from 'vitest';
import {
  divideCountValid,
  divideEdgeCascade,
  dividePartsFit,
  edgeDividePoints,
  edgePathLength,
  edgePointAt,
  emptyModel,
  splitPointInside,
  uprightAngle,
  type Edge,
  type SceneModel,
} from '@core/index';
import { sampleModel } from '@core/sampleModel';

const deg = (d: number) => (d * Math.PI) / 180;

/** The edges of a profile in loop order. */
const loop = (m: SceneModel, profileId: string): Edge[] => m.profiles[profileId].edgeIds.map((id) => m.edges[id]);

/** The edges of `profileId` that lie on y = `y`, ordered by x. */
const onLine = (m: SceneModel, profileId: string, y: number): Edge[] =>
  loop(m, profileId)
    .filter((e) => Math.abs(e.start[1] - y) < 1e-6 && Math.abs(e.end[1] - y) < 1e-6)
    .sort((a, b) => Math.min(a.start[0], a.end[0]) - Math.min(b.start[0], b.end[0]));

const closedLoop = (m: SceneModel, profileId: string) => {
  const edges = loop(m, profileId);
  edges.forEach((e, i) => {
    const next = edges[(i + 1) % edges.length];
    expect(e.end[0]).toBeCloseTo(next.start[0], 6);
    expect(e.end[1]).toBeCloseTo(next.start[1], 6);
  });
};

/** The x range [lo, hi] an edge covers. */
const span = (e: Edge): [number, number] => [Math.min(e.start[0], e.end[0]), Math.max(e.start[0], e.end[0])];

describe('the inside guard', () => {
  it('keeps a new vertex clear of both ends', () => {
    expect(splitPointInside(1000, 500)).toBe(true);
    expect(splitPointInside(1000, 0)).toBe(false);
    expect(splitPointInside(1000, 0.4)).toBe(false);
    expect(splitPointInside(1000, 1000)).toBe(false);
    expect(splitPointInside(1000, 999.6)).toBe(false);
    expect(splitPointInside(1000, -5)).toBe(false);
    expect(splitPointInside(1000, 1200)).toBe(false);
    expect(splitPointInside(1000, NaN)).toBe(false);
  });

  it('Divide takes a whole number from 2 to 100', () => {
    expect([2, 3, 7, 100].every(divideCountValid)).toBe(true);
    expect([1, 0, -3, 2.5, 101, NaN].some(divideCountValid)).toBe(false);
  });

  it('Divide keeps each part longer than the end gap', () => {
    expect(dividePartsFit(30, 4)).toBe(true); // 7.5 mm parts
    expect(dividePartsFit(30, 100)).toBe(false); // 0.3 mm parts
    expect(dividePartsFit(1, 2)).toBe(false); // exactly the gap
    expect(dividePartsFit(NaN, 2)).toBe(false);
  });
});

describe('uprightAngle', () => {
  it('turns any direction into (-90, 90] degrees', () => {
    expect(uprightAngle(0)).toBeCloseTo(0);
    expect(uprightAngle(deg(90))).toBeCloseTo(deg(90));
    expect(uprightAngle(deg(135))).toBeCloseTo(deg(-45));
    expect(uprightAngle(deg(-170))).toBeCloseTo(deg(10));
    expect(uprightAngle(deg(270))).toBeCloseTo(deg(90));
    expect(uprightAngle(deg(-90))).toBeCloseTo(deg(90));
  });
});

describe('points along an edge', () => {
  it('a quarter arc: point and tangent at half its arc length', () => {
    const arc: Edge = { id: 'a', start: [1000, 0], end: [0, 1000], sweep: Math.PI / 2 };
    const length = edgePathLength(arc);
    expect(length).toBeCloseTo((Math.PI / 2) * 1000);
    const { point, dir } = edgePointAt(arc, length / 2);
    expect(point[0]).toBeCloseTo(Math.SQRT1_2 * 1000);
    expect(point[1]).toBeCloseTo(Math.SQRT1_2 * 1000);
    expect(dir[0]).toBeCloseTo(-Math.SQRT1_2);
    expect(dir[1]).toBeCloseTo(Math.SQRT1_2);
  });

  it('a straight edge: direction start to end', () => {
    const e: Edge = { id: 'e', start: [0, 0], end: [0, 400] };
    expect(edgePointAt(e, 100)).toEqual({ point: [0, 100], dir: [0, 1] });
    expect(edgeDividePoints(e, 4)).toEqual([[0, 100], [0, 200], [0, 300]]);
    expect(edgeDividePoints(e, 1)).toEqual([]);
  });
});

describe('divideEdgeCascade', () => {
  it('a straight edge into 3: equal parts, the profile reads start to end, the original id keeps the start', () => {
    const m = sampleModel();
    const others = Object.keys(m.edges).filter((id) => !id.startsWith('edge_outer_01') && !id.startsWith('edge_inner_01'));
    expect(divideEdgeCascade(m, 'edge_outer_01', 3)).toBe(2);
    const ids = m.profiles.outer_profile.edgeIds;
    expect(ids).toHaveLength(6);
    expect(ids[0]).toBe('edge_outer_01');
    const parts = ids.slice(0, 3).map((id) => m.edges[id]);
    expect(parts[0].start).toEqual([0, 0]);
    expect(parts[0].end[0]).toBeCloseTo(8000 / 3);
    expect(parts[1].end[0]).toBeCloseTo((2 * 8000) / 3);
    expect(parts[2].end).toEqual([8000, 0]);
    closedLoop(m, 'outer_profile');
    closedLoop(m, 'inner_profile');
    for (const id of others) expect(m.edges[id]).toBeDefined();
  });

  it('an arc into 4: equal arc lengths on the same circle', () => {
    const m = emptyModel();
    m.edges.a = { id: 'a', start: [1000, 0], end: [-1000, 0], sweep: Math.PI };
    divideEdgeCascade(m, 'a', 4);
    const parts = Object.values(m.edges);
    expect(parts).toHaveLength(4);
    for (const e of parts) {
      expect(edgePathLength(e)).toBeCloseTo((Math.PI * 1000) / 4);
      expect(Math.hypot(e.start[0], e.start[1])).toBeCloseTo(1000);
      expect(Math.hypot(e.end[0], e.end[1])).toBeCloseTo(1000);
    }
  });

  it.each([2, 3, 7])('a reference edge into %i: the dependent is cut to match and every pair stays linked', (n) => {
    const m = sampleModel();
    divideEdgeCascade(m, 'edge_outer_01', n);
    const refs = onLine(m, 'outer_profile', 0);
    const deps = onLine(m, 'inner_profile', 300);
    expect(refs).toHaveLength(n);
    expect(deps).toHaveLength(n);
    for (const r of refs) {
      const links = Object.values(m.links).filter((l) => l.referenceEdgeId === r.id);
      expect(links).toHaveLength(1);
      const d = m.edges[links[0].dependentEdgeId];
      const [lo, hi] = span(r);
      const mid = (d.start[0] + d.end[0]) / 2;
      expect(mid > lo && mid < hi).toBe(true); // paired with the part beside it
    }
  });

  it('a reference edge whose dependent runs the other way: every pair stays linked to the part beside it', () => {
    const m = sampleModel();
    const d = m.edges.edge_inner_01;
    [d.start, d.end] = [d.end, d.start];
    divideEdgeCascade(m, 'edge_outer_01', 3);
    const refs = onLine(m, 'outer_profile', 0);
    expect(refs).toHaveLength(3);
    for (const r of refs) {
      const links = Object.values(m.links).filter((l) => l.referenceEdgeId === r.id);
      expect(links).toHaveLength(1);
      const dep = m.edges[links[0].dependentEdgeId];
      const [lo, hi] = span(r);
      const mid = (dep.start[0] + dep.end[0]) / 2;
      expect(mid > lo && mid < hi).toBe(true);
    }
  });

  it('a cut past the dependent (overhang) leaves the short end part unlinked', () => {
    const m = sampleModel();
    divideEdgeCascade(m, 'edge_outer_01', 40); // first cut at 200, inside the 300 corner
    const refs = onLine(m, 'outer_profile', 0);
    expect(refs).toHaveLength(40);
    const first = refs[0];
    expect(Object.values(m.links).some((l) => l.referenceEdgeId === first.id)).toBe(false);
    const last = refs[refs.length - 1];
    expect(Object.values(m.links).some((l) => l.referenceEdgeId === last.id)).toBe(false);
    closedLoop(m, 'inner_profile');
  });

  it('a dependent edge into 3: every part is driven by the same reference', () => {
    const m = sampleModel();
    divideEdgeCascade(m, 'edge_inner_01', 3);
    const deps = onLine(m, 'inner_profile', 300);
    expect(deps).toHaveLength(3);
    for (const d of deps) {
      const links = Object.values(m.links).filter((l) => l.dependentEdgeId === d.id);
      expect(links).toHaveLength(1);
      expect(links[0].referenceEdgeId).toBe('edge_outer_01');
    }
  });

  it('a driven corner: an end corner moves to the last part, a start corner stays on the first', () => {
    const m = sampleModel();
    const vo = (id: string, end: 'start' | 'end') => {
      m.links[id] = { id, type: 'vertexOffset', referenceEdgeId: 'edge_outer_02', dependentEdgeId: 'edge_outer_01', dependentEnd: end, distance: 0, side: 'left' };
    };
    vo('vo_end', 'end');
    vo('vo_start', 'start');
    divideEdgeCascade(m, 'edge_outer_01', 3);
    const refs = onLine(m, 'outer_profile', 0);
    expect(m.links.vo_start.dependentEdgeId).toBe(refs[0].id);
    expect(m.links.vo_end.dependentEdgeId).toBe(refs[2].id);
    expect(m.edges[m.links.vo_end.dependentEdgeId].end).toEqual([8000, 0]);
  });

  it('a gone edge or a bad count cuts nothing', () => {
    const m = sampleModel();
    expect(divideEdgeCascade(m, 'nope', 3)).toBe(0);
    expect(divideEdgeCascade(m, 'edge_outer_01', 1)).toBe(0);
    expect(m.profiles.outer_profile.edgeIds).toHaveLength(4);
  });
});
