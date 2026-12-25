/**
 * P1-T2 — pick via spatial index. The edge/vertex scan in `pickCandidatesAt`
 * now goes through the memoized per-model grid (core/spatial/grid). These tests
 * assert (a) results are still correct and (b) a query over a 10k-edge model is
 * *local* (it does not scan all 10k) and fast — the index's whole point.
 */
import { describe, it, expect } from 'vitest';
import { emptyModel, pickCandidatesAt, edgesInRect, entitiesInRect, createRevolve, createPolygonProfile, type SceneModel } from '../src/core/index';

/** A model of N disjoint unit edges on a √N×√N integer lattice (all top-level). */
const latticeModel = (n: number): SceneModel => {
  const m = emptyModel();
  const side = Math.ceil(Math.sqrt(n));
  let count = 0;
  for (let x = 0; x < side && count < n; x++) {
    for (let y = 0; y < side && count < n; y++, count++) {
      const id = `e_${x}_${y}`;
      m.edges[id] = { id, start: [x * 10, y * 10], end: [x * 10 + 4, y * 10] };
    }
  }
  return m;
};

describe('pick via spatial index (P1-T2)', () => {
  it('returns the local edge + its vertices, not the whole model', () => {
    const m = latticeModel(10_000);
    // Query right on edge e_50_50's start vertex (world 500,500).
    const ranked = pickCandidatesAt(m, [500, 500], 2, null);
    const ids = ranked.map((r) => r.candidate);
    // The nearby edge is present...
    expect(ids.some((c) => c.kind === 'edge' && c.id === 'e_50_50')).toBe(true);
    // ...and its start vertex...
    expect(ids.some((c) => c.kind === 'vertex')).toBe(true);
    // ...but the result is tiny, not anywhere near 10k.
    expect(ranked.length).toBeLessThan(10);
  });

  it('finds nothing when the cursor is far from any edge', () => {
    const m = latticeModel(10_000);
    expect(pickCandidatesAt(m, [-1000, -1000], 2, null)).toEqual([]);
  });

  it('10k-edge pointermove queries are fast (index warmed once)', { retry: 3 }, () => {
    const m = latticeModel(10_000);
    pickCandidatesAt(m, [0, 0], 2, null); // warm the cached index
    const start = performance.now();
    const iters = 500;
    for (let i = 0; i < iters; i++) {
      const x = (i % 100) * 10;
      const y = Math.floor(i / 100) * 10;
      pickCandidatesAt(m, [x, y], 2, null);
    }
    const perQuery = (performance.now() - start) / iters;
    // Generous bound (CI variance); the index keeps this far under the 2ms goal.
    expect(perQuery).toBeLessThan(1);
  });
});

describe('dimension annotations are hover-pick candidates', () => {
  /** A model with one free-point aligned dimension (a→b along +x, default offset). */
  const dimModel = (): SceneModel => {
    const m = emptyModel();
    m.annotations['dim1'] = {
      id: 'dim1',
      kind: 'dimension',
      dimType: 'aligned',
      a: { point: [0, 0] },
      b: { point: [1000, 0] },
    };
    return m;
  };

  it('is picked near its offset line, not on the measured baseline', () => {
    const m = dimModel();
    // Default offset 400 pushes the line to y=400; a hit there is the dimension.
    const onLine = pickCandidatesAt(m, [500, 400], 5, null);
    expect(onLine.some((r) => r.candidate.kind === 'dimension' && r.candidate.id === 'dim1')).toBe(true);
    // The baseline (y=0) is 400 away from the drawn line → no dimension candidate.
    const onBaseline = pickCandidatesAt(m, [500, 0], 5, null);
    expect(onBaseline.some((r) => r.candidate.kind === 'dimension')).toBe(false);
  });

  it('is a top-level annotation only (excluded inside a group context)', () => {
    const m = dimModel();
    expect(pickCandidatesAt(m, [500, 400], 5, 'some-group').some((r) => r.candidate.kind === 'dimension')).toBe(false);
  });
});

describe('marquee via spatial index (P1-T3)', () => {
  it('selects exactly the edges inside / crossing the box', () => {
    const m = latticeModel(10_000);
    // Each edge e_x_y is the horizontal segment (x·10, y·10)→(x·10+4, y·10).
    // A box over x∈[18,44], y∈[18,22] catches only the y=20 row (y index 2) at
    // x indices 2,3,4 (origins 20,30,40; the x=4 edge ends exactly at 44).
    const ids = edgesInRect(m, [18, 18], [44, 22], null);
    expect([...ids].sort()).toEqual(['e_2_2', 'e_3_2', 'e_4_2']);
  });

  it('a box clear of all edges selects nothing', () => {
    const m = latticeModel(10_000);
    expect(edgesInRect(m, [-100, -100], [-90, -90], null)).toEqual([]);
  });
});

describe('multi-kind marquee (entitiesInRect)', () => {
  /** A scene with an enclosed + a crossing edge, two text notes, and a terrain. */
  const scene = (): SceneModel => {
    const m = emptyModel();
    m.edges['e_in'] = { id: 'e_in', start: [10, 10], end: [20, 20] }; // wholly inside [0,0]-[100,100]
    m.edges['e_cross'] = { id: 'e_cross', start: [90, 50], end: [150, 50] }; // crosses the right side
    m.annotations['t_in'] = { id: 't_in', kind: 'text', position: [50, 50], text: 'in' };
    m.annotations['t_out'] = { id: 't_out', kind: 'text', position: [500, 500], text: 'out' };
    m.terrains['ter'] = {
      id: 'ter',
      name: 'Site',
      boundary: [
        [200, 200, 0],
        [260, 200, 0],
        [260, 260, 0],
        [200, 260, 0],
      ],
      points: {},
      contours: {},
      regions: {},
    };
    return m;
  };

  it('crossing grabs anything the box touches; window only the fully-enclosed', () => {
    const m = scene();
    const crossing = entitiesInRect(m, [0, 0], [100, 100], 'crossing', null);
    expect([...crossing.edgeIds].sort()).toEqual(['e_cross', 'e_in']);
    expect(crossing.annotationIds).toEqual(['t_in']);

    const win = entitiesInRect(m, [0, 0], [100, 100], 'window', null);
    expect(win.edgeIds).toEqual(['e_in']); // the crossing edge is excluded
    expect(win.annotationIds).toEqual(['t_in']); // a point anchor is the same either way
  });

  it('a ring (terrain) needs full containment for window, mere overlap for crossing', () => {
    const m = scene();
    // Box fully containing the terrain → selected under both rules.
    expect(entitiesInRect(m, [190, 190], [270, 270], 'window', null).terrainIds).toEqual(['ter']);
    // Box clipping only a corner → crossing yes, window no.
    expect(entitiesInRect(m, [250, 250], [300, 300], 'crossing', null).terrainIds).toEqual(['ter']);
    expect(entitiesInRect(m, [250, 250], [300, 300], 'window', null).terrainIds).toEqual([]);
  });

  it('a box clear of everything selects nothing of any kind', () => {
    const m = scene();
    const sel = entitiesInRect(m, [-100, -100], [-90, -90], 'crossing', null);
    expect(sel.edgeIds).toEqual([]);
    expect(sel.annotationIds).toEqual([]);
    expect(sel.terrainIds).toEqual([]);
  });
});

// A placed revolve is pickable by its plan footprint (dev note: it was absent
// from the Tab hover-pick list, so only an overlapping terrain showed).
describe('pickCandidatesAt — revolve footprint', () => {
  const withRevolve = (): { m: SceneModel; id: string } => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[100, 100], [300, 100], [300, 300], [100, 300]], 'sec');
    const id = createRevolve(m, [{ profileId: pid }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true });
    return { m, id };
  };

  it('is a candidate when the cursor is over the footprint', () => {
    const { m, id } = withRevolve(); // upright full lathe → footprint disc r≈300 at origin
    const ranked = pickCandidatesAt(m, [0, 0], 2, null);
    expect(ranked.some((r) => r.candidate.kind === 'revolve' && r.candidate.id === id)).toBe(true);
  });

  it('is not a candidate away from the footprint', () => {
    const { m } = withRevolve();
    const ranked = pickCandidatesAt(m, [5000, 5000], 2, null);
    expect(ranked.some((r) => r.candidate.kind === 'revolve')).toBe(false);
  });
});
