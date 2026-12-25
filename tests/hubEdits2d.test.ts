/**
 * Incremental scale stage 17, hub edits at 10x (plan side):
 * - `DistinctPoints` keeps the points the plan's vertex handles kept with a
 *   scan of every kept point; oracle: that loop (`vec2.equals`), on random
 *   clusters at and around the tolerance, on large coordinates, non-finite
 *   values, and on every storey's edge ends of the large stress model.
 * - `groupedEdgeIdSet` and `contextEdgeIds(m, null)` are kept per sealed
 *   tables; oracle: `groupedEdgeIdSetFull` / `contextEdgeIdsFull` after every
 *   step of 60 seeded edits, inside groups too, and the cache is reused.
 */
import './ui/indexedDBStub';
import { describe, expect, it } from 'vitest';
import {
  DistinctPoints,
  contextEdgeIds,
  contextEdgeIdsFull,
  edgeIdsOnLevel,
  groupedEdgeIdSet,
  groupedEdgeIdSetFull,
  serializeModel,
  vec2,

} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { generateStressProject } from '@state/stress/catalog';
import { useStore } from '@state/store';

/** The loop Vertices2D ran before stage 17. */
const linear = (pts: readonly Vec2[]): [number, number][] => {
  const out: [number, number][] = [];
  for (const p of pts) if (!out.some((q) => vec2.equals(q, p))) out.push([p[0], p[1]]);
  return out;
};
const grid = (pts: readonly Vec2[]) => {
  const d = new DistinctPoints();
  for (const p of pts) d.add(p);
  return d.points;
};

describe('DistinctPoints: the same points as the linear scan', () => {
  it('random clusters at the tolerance, large coordinates and non-finite values', () => {
    let s = 11;
    const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (const scale of [1, 1e3, 1e6, 1e9]) {
      const pts: Vec2[] = [];
      for (let i = 0; i < 1500; i++) {
        const base: Vec2 = [Math.round(rnd() * 40) * scale * 1e-3, Math.round(rnd() * 40) * scale * 1e-3];
        // Jitter at, just under and just over 1e-6, and at a few cell widths.
        const j = [0, 4e-7, 9.99e-7, 1e-6, 1.01e-6, 2.5e-6, 3e-6][(rnd() * 7) | 0];
        pts.push([base[0] + (rnd() < 0.5 ? -j : j), base[1] + (rnd() < 0.5 ? -j : j) * (rnd() < 0.5 ? 1 : 0)]);
      }
      expect(grid(pts)).toEqual(linear(pts));
    }
    const odd: Vec2[] = [[NaN, 0], [NaN, 0], [Infinity, 1], [Infinity, 1], [1e300, 1], [1e300, 1], [-0, 0], [0, -0], [5e-7, 0], [-5e-7, 0]];
    expect(grid(odd)).toEqual(linear(odd));
  });

  it("every storey's edge ends of the large stress model", { timeout: 90_000 }, () => {
    const m = generateStressProject('large', 1);
    for (const level of Object.keys(m.levels)) {
      const on = edgeIdsOnLevel(m, level);
      const pts: Vec2[] = [];
      for (const id of contextEdgeIdsFull(m)) {
        const e = m.edges[id];
        if (e && on.has(id)) pts.push(e.start, e.end);
      }
      if (pts.length > 6000) pts.length = 6000; // the linear oracle is quadratic
      expect(grid(pts)).toEqual(linear(pts));
    }
  });
});

describe('grouped and top-level edge ids kept per sealed tables (stage 17)', () => {
  it('equal the fresh computation along 60 seeded edits, and are reused', async () => {
    const { fuzzEdits, model2d } = await import('./helpers/fuzz2d');
    const s = useStore.getState;
    s().loadJson(serializeModel(model2d()));
    let seed = 41;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const edits = fuzzEdits(rnd);
    let steps = 0;
    let reusedGrouped = 0;
    let reusedTop = 0;
    let prevGrouped: ReadonlySet<string> | null = null;
    for (let i = 0; i < 60; i++) {
      const [, run] = edits[Math.floor(rnd() * edits.length)];
      if (!run()) continue;
      steps++;
      const m = s().model;
      const g = groupedEdgeIdSet(m);
      expect([...g].sort()).toEqual([...groupedEdgeIdSetFull(m)].sort());
      if (g === prevGrouped) reusedGrouped++;
      prevGrouped = g;
      const top = contextEdgeIds(m, null);
      expect(top).toEqual(contextEdgeIdsFull(m));
      if (contextEdgeIds(m, null) === top) reusedTop++;
    }
    expect(steps).toBeGreaterThan(30);
    expect(reusedTop).toBe(steps);
    expect(reusedGrouped).toBeGreaterThan(0);
  });
});
