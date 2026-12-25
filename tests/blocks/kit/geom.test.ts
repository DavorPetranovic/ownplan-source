/**
 * Kit self-tests on hand-made cases: geometry (design 5.4, risk 8 "kit
 * numeric error mistaken for an adapter defect").
 */
import { describe, it, expect } from 'vitest';
import type { Vec2 } from '@core/geometry/vec2';
import type { MultiPoly, Ring } from '@core/geometry/polyTypes';
import { bboxOf, local, localMulti, multiArea, originOf, ringPerimeter, signedRingArea } from './geom/frame';
import { orient, pointSegDist, segRelation, segmentDefects } from './geom/segments';
import { EdgeIndex, insideMulti } from './geom/pip';
import { hausdorffMulti } from './geom/hausdorff';
import { mapPoint, transformMulti } from './geom/transform';
import { spreadIndices, stratifiedSamples, uniformSamples } from './geom/sample';
import { mulberry32 } from './prng';
import { incircle, orient3d } from './geom/predicates';

const rect = (x: number, y: number, w: number, h: number): Ring => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
const naiveArea = (r: Ring): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

describe('kit geom: predicates', () => {
  it('orient is positive for a left turn and exact on collinear points', () => {
    expect(orient([0, 0], [1, 0], [0, 1])).toBeGreaterThan(0);
    expect(orient([0, 0], [1, 0], [0, -1])).toBeLessThan(0);
    expect(orient([0, 0], [1, 1], [3, 3])).toBe(0);
    // 0.1 + 0.2 style near-collinearity: the exact predicate is not fooled.
    expect(orient([0.1, 0.1], [0.3, 0.3], [0.2, 0.2 + 1e-17])).toBe(orient([0.1, 0.1], [0.3, 0.3], [0.2, 0.2]));
  });

  it('vendored incircle and orient3d answer the textbook cases', () => {
    expect(incircle(0, 0, 1, 0, 0, 1, 0.3, 0.3)).toBeGreaterThan(0); // inside the circle through a, b, c (CCW)
    expect(incircle(0, 0, 1, 0, 0, 1, 2, 2)).toBeLessThan(0);
    expect(orient3d(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1)).not.toBe(0);
    expect(orient3d(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0)).toBe(0);
  });

  it('segRelation classifies cross, touch, overlap and none', () => {
    expect(segRelation([0, 0], [2, 2], [0, 2], [2, 0])).toBe('cross');
    expect(segRelation([0, 0], [2, 0], [1, 0], [1, 5])).toBe('touch'); // T-junction
    expect(segRelation([0, 0], [2, 0], [2, 0], [3, 1])).toBe('touch'); // shared endpoint
    expect(segRelation([0, 0], [2, 0], [1, 0], [3, 0])).toBe('overlap');
    expect(segRelation([0, 0], [2, 0], [2, 0], [3, 0])).toBe('touch'); // collinear, one point in common
    expect(segRelation([0, 0], [2, 0], [3, 0], [4, 0])).toBe('none');
    expect(segRelation([0, 0], [2, 0], [0, 1], [2, 1])).toBe('none');
    // A crossing within nearTol of an endpoint is float noise around a touch.
    expect(segRelation([0, 0], [2, 0], [1, -1e-12], [1, 5])).toBe('cross');
    expect(segRelation([0, 0], [2, 0], [1, -1e-12], [1, 5], 1e-6)).toBe('touch');
  });

  it('pointSegDist measures to the segment, not the line', () => {
    expect(pointSegDist([1, 1], [0, 0], [2, 0])).toBe(1);
    expect(pointSegDist([5, 0], [0, 0], [2, 0])).toBe(3);
  });
});

describe('kit geom: local frame (D26)', () => {
  it('area at survey offsets: the naive shoelace fails, the local relative one is exact', () => {
    const r = rect(3e8, 6.25e9, 1, 1);
    expect(Math.abs(naiveArea(r) - 1)).toBeGreaterThan(1); // why the kit recentres
    const o = originOf([r]);
    expect(o).toEqual([3e8, 6.25e9]);
    expect(signedRingArea(local(r, o))).toBe(1);
    expect(signedRingArea(r)).toBe(1); // relative to the first vertex, even unshifted
  });

  it('shifts an axis only when every subtraction is exact (Sterbenz)', () => {
    expect(originOf([rect(1e5, 1e5, 1200, 1200)])).toEqual([1e5, 1e5]);
    expect(originOf([rect(-8000, -100, 38000, 30200)])).toEqual([0, 0]); // straddles 0: no shift
    expect(originOf([rect(1000, 1000, 1200, 1200)])).toEqual([0, 0]); // 2200 > 2 x 1000
    expect(originOf([rect(-3000, -3000, 1000, 1000)])).toEqual([-2000, -2000]); // negative axis: shift by the max
    expect(originOf([])).toEqual([0, 0]);
    // The case that broke the spec's "origin = bbox minimum": two vertices 1 ulp apart stay apart.
    const a: Vec2 = [6988.114217768059, 3090.9626441250184];
    const b: Vec2 = [6988.114217768060, 3090.9626441250184];
    expect(a[0]).not.toBe(b[0]);
    const o = originOf([[a, b, [-7000, 0]]]);
    const [la, lb] = local([a, b], o);
    expect(la[0]).not.toBe(lb[0]);
  });

  it('multiArea is outer minus holes whatever the orientation; perimeter and bbox', () => {
    const m: MultiPoly = [{ outer: rect(0, 0, 10, 10), holes: [rect(2, 2, 2, 2)] }, { outer: [...rect(20, 0, 5, 5)].reverse(), holes: [] }];
    expect(multiArea(m)).toBe(100 - 4 + 25);
    expect(ringPerimeter(rect(0, 0, 3, 4))).toBe(14);
    expect(bboxOf([rect(1, 2, 3, 4)])).toEqual({ minX: 1, minY: 2, maxX: 4, maxY: 6 });
    expect(localMulti(m, [1, 1])[0].holes[0][0]).toEqual([1, 1]);
  });
});

describe('kit geom: segment defects', () => {
  it('a bow-tie ring crosses itself; a square does not', () => {
    expect(segmentDefects([{ outer: [[0, 0], [2, 2], [2, 0], [0, 2]], holes: [] }], 0).crossings.length).toBe(1);
    const d = segmentDefects([{ outer: rect(0, 0, 1, 1), holes: [] }], 0);
    expect(d).toEqual({ crossings: [], overlaps: [], selfTouches: [], pieceOverlaps: [] });
  });

  it('a pinched ring touches itself; a hole touching its outer at a vertex is allowed', () => {
    const pinch: Ring = [[0, 0], [2, 0], [2, 2], [1, 0], [0, 2]]; // vertex (1,0) on edge (0,0)-(2,0)
    expect(segmentDefects([{ outer: pinch, holes: [] }], 0).selfTouches.length).toBeGreaterThan(0);
    const touching = segmentDefects([{ outer: rect(0, 0, 10, 10), holes: [[[0, 5], [5, 8], [5, 2]]] }], 0);
    expect(touching.crossings.length + touching.overlaps.length + touching.selfTouches.length).toBe(0);
  });

  it('a hole sharing an edge with its outer is an overlap; pieces sharing an edge are reported apart', () => {
    expect(segmentDefects([{ outer: rect(0, 0, 10, 10), holes: [rect(0, 0, 5, 5)] }], 0).overlaps.length).toBeGreaterThan(0);
    const two = segmentDefects([{ outer: rect(0, 0, 1, 1), holes: [] }, { outer: rect(1, 0, 1, 1), holes: [] }], 0);
    expect(two.overlaps).toEqual([]);
    expect(two.pieceOverlaps.length).toBe(1);
  });

  it('a crossing across a sub-tolerance edge is noise; the same twist at full size is a crossing', () => {
    // e0 (0,0)-(10,0), tiny e1 up by 1e-12, e2 back down across e0 just left of (10,0).
    const twist: Ring = [[0, 0], [10, 0], [10, 1e-12], [9, -5], [0, -5]];
    const exact = segmentDefects([{ outer: twist, holes: [] }], 0);
    expect(exact.crossings.length + exact.selfTouches.length).toBeGreaterThan(0);
    const tol = segmentDefects([{ outer: twist, holes: [] }], 1e-6);
    expect(tol.crossings).toEqual([]);
    expect(tol.selfTouches).toEqual([]);
    const big: Ring = [[0, 0], [10, 0], [10, 1], [9, -5], [0, -5]];
    expect(segmentDefects([{ outer: big, holes: [] }], 1e-6).crossings.length).toBe(1);
  });
});

describe('kit geom: membership', () => {
  const holed: MultiPoly = [{ outer: rect(0, 0, 10, 10), holes: [rect(4, 4, 2, 2)] }];

  it('even-odd within a piece: the hole is outside', () => {
    const idx = new EdgeIndex(holed, 0.1);
    expect(idx.inside([1, 1])).toBe(true);
    expect(idx.inside([5, 5])).toBe(false);
    expect(idx.inside([11, 5])).toBe(false);
    expect(idx.inside([-1, 5])).toBe(false);
    expect(idx.nearBoundary([0.05, 5], 0.1)).toBe(true);
    expect(idx.nearBoundary([1, 5], 0.1)).toBe(false);
    expect(idx.distance([5, 5])).toBe(1);
  });

  it('pieces are OR-ed, so overlapping pieces stay inside where a global even-odd would punch them out', () => {
    const m: MultiPoly = [{ outer: rect(0, 0, 10, 10), holes: [] }, { outer: rect(5, 0, 10, 10), holes: [] }];
    const idx = new EdgeIndex(m, 0);
    expect(idx.inside([7, 5])).toBe(true);
    expect(idx.piecesContaining([7, 5])).toEqual([0, 1]);
    expect(idx.piecesContaining([2, 5])).toEqual([0]);
  });

  it('degenerate extents (all edges horizontal, empty) do not break the index', () => {
    const flat: MultiPoly = [{ outer: [[0, 5], [5, 5], [10, 5]], holes: [] }];
    expect(new EdgeIndex(flat, 0).inside([5, 5])).toBe(false);
    expect(new EdgeIndex(flat, 1e-6).nearBoundary([5, 5], 1e-6)).toBe(true);
    expect(new EdgeIndex([], 1).inside([0, 0])).toBe(false);
    expect(insideMulti(holed, [2, 2])).toBe(true);
  });

  it('agrees with brute force on a seeded star polygon', () => {
    const rnd = mulberry32(42);
    const star: Ring = Array.from({ length: 40 }, (_, i) => {
      const a = (2 * Math.PI * i) / 40;
      const r = i % 2 ? 40 : 100;
      return [Math.cos(a) * r, Math.sin(a) * r] as Vec2;
    });
    const m: MultiPoly = [{ outer: star, holes: [] }];
    const idx = new EdgeIndex(m, 0);
    const brute = (p: Vec2) => {
      let c = false;
      for (let i = 0, j = star.length - 1; i < star.length; j = i++) {
        const [xi, yi] = star[i];
        const [xj, yj] = star[j];
        if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
      }
      return c;
    };
    for (let k = 0; k < 2000; k++) {
      const p: Vec2 = [(rnd() - 0.5) * 220, (rnd() - 0.5) * 220];
      if (idx.distance(p) < 1e-6) continue;
      expect(idx.inside(p)).toBe(brute(p));
    }
  });
});

describe('kit geom: hausdorff, transforms, samples', () => {
  it('hausdorff of a shifted square is the shift; empty against non-empty is Infinity', () => {
    const a: MultiPoly = [{ outer: rect(0, 0, 10, 10), holes: [] }];
    const b: MultiPoly = [{ outer: rect(0.5, 0, 10, 10), holes: [] }];
    expect(hausdorffMulti(a, b)).toBeCloseTo(0.5, 12);
    expect(hausdorffMulti(a, a)).toBe(0);
    expect(hausdorffMulti([], [])).toBe(0);
    expect(hausdorffMulti(a, [])).toBe(Infinity);
  });

  it('transforms: rotate90 is exact, mirror flips orientation, encodings keep the region', () => {
    expect(mapPoint({ kind: 'rotate90', k: 1 }, [3, 4])).toEqual([-4, 3]);
    expect(mapPoint({ kind: 'rotate90', k: 2 }, [3, 4])).toEqual([-3, -4]);
    const m: MultiPoly = [{ outer: rect(0, 0, 4, 2), holes: [] }];
    expect(signedRingArea(transformMulti({ kind: 'mirror-x' }, m)[0].outer)).toBe(-8);
    expect(transformMulti({ kind: 'ring-shift', by: 1 }, m)[0].outer[0]).toEqual([4, 0]);
    expect(transformMulti({ kind: 'ring-reverse' }, m)[0].outer[0]).toEqual([0, 2]);
    const three: MultiPoly = [0, 1, 2].map((i) => ({ outer: rect(10 * i, 0, 1, 1), holes: [] }));
    const s1 = transformMulti({ kind: 'shuffle-pieces', seed: 7 }, three);
    expect(transformMulti({ kind: 'shuffle-pieces', seed: 7 }, three)).toEqual(s1);
    expect(multiArea(s1)).toBe(3);
  });

  it('samples stay in their bbox and are seeded', () => {
    const b = { minX: 10, minY: 20, maxX: 11, maxY: 22 };
    const u = uniformSamples(b, 100, mulberry32(1));
    expect(u.length).toBe(100);
    expect(u.every((p) => p[0] >= 10 && p[0] <= 11 && p[1] >= 20 && p[1] <= 22)).toBe(true);
    expect(uniformSamples(b, 5, mulberry32(1))).toEqual(u.slice(0, 5));
    expect(stratifiedSamples(b, mulberry32(2)).length).toBe(16);
    expect(spreadIndices(5, 64)).toEqual([0, 1, 2, 3, 4]);
    const s = spreadIndices(1000, 64);
    expect(s.length).toBe(64);
    expect(s[0]).toBe(0);
    expect(s[63]).toBe(999);
  });
});
