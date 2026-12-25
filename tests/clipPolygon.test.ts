import { describe, it, expect } from 'vitest';
import {
  type ClipRegion,
  pointInRegion,
  clipSegmentToRegion,
  clipPolylineToRegion,
  refWorldFromLocal,
  refLocalFromWorld,
  rotatePlacementAround,
  rotationDegrees,
} from '@core/index';

type V = [number, number];

// A 10×10 square outer with a 4×4 central hole (open rings).
const REGION: ClipRegion = {
  outer: [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ],
  holes: [
    [
      [3, 3],
      [7, 3],
      [7, 7],
      [3, 7],
    ],
  ],
};

const seg = (a: V, b: V) => clipSegmentToRegion(a, b, REGION);

describe('pointInRegion', () => {
  it('is true inside the outer and outside the hole', () => {
    expect(pointInRegion([1, 1], REGION)).toBe(true);
    expect(pointInRegion([5, 1], REGION)).toBe(true);
  });
  it('is false inside a hole or outside the outer', () => {
    expect(pointInRegion([5, 5], REGION)).toBe(false); // in the hole
    expect(pointInRegion([-1, 5], REGION)).toBe(false); // outside outer
  });
});

describe('clipSegmentToRegion', () => {
  it('keeps a fully-inside segment unchanged', () => {
    const out = seg([1, 1], [2, 1]);
    expect(out).toEqual([[[1, 1], [2, 1]]]);
  });

  it('drops a fully-outside segment', () => {
    expect(seg([-5, 5], [-1, 5])).toEqual([]);
  });

  it('trims a segment crossing the outer boundary', () => {
    // From outside (-5,1) to inside (1,1): kept span starts at the boundary x=0.
    const out = seg([-5, 1], [1, 1]);
    expect(out.length).toBe(1);
    expect(out[0][0][0]).toBeCloseTo(0);
    expect(out[0][0][1]).toBeCloseTo(1);
    expect(out[0][1]).toEqual([1, 1]);
  });

  it('splits a segment that passes through a hole into two pieces', () => {
    // Horizontal line at y=5 across the whole square passes through the hole
    // (x 3..7), so two kept spans remain: [0..3] and [7..10].
    const out = seg([0, 5], [10, 5]);
    expect(out.length).toBe(2);
    expect(out[0][0][0]).toBeCloseTo(0);
    expect(out[0][1][0]).toBeCloseTo(3);
    expect(out[1][0][0]).toBeCloseTo(7);
    expect(out[1][1][0]).toBeCloseTo(10);
  });
});

describe('clipPolylineToRegion', () => {
  it('clips each segment of a chain', () => {
    // A 3-point chain: (-5,1)->(1,1)->(2,1). First segment trims at x=0.
    const out = clipPolylineToRegion([[-5, 1], [1, 1], [2, 1]], REGION);
    expect(out.length).toBe(2);
    expect(out[0][0][0]).toBeCloseTo(0);
    expect(out[1]).toEqual([[1, 1], [2, 1]]);
  });
});

describe('placement round-trip', () => {
  const placement = { x: 100, y: -50, scale: 2, rotation: 90 };

  it('refLocalFromWorld inverts refWorldFromLocal', () => {
    const local: V = [12, 34];
    const world = refWorldFromLocal(placement, local);
    const back = refLocalFromWorld(placement, world);
    expect(back[0]).toBeCloseTo(local[0]);
    expect(back[1]).toBeCloseTo(local[1]);
  });

  it('applies translate · rotate · scale (90° puts +x local on +y world)', () => {
    const world = refWorldFromLocal(placement, [1, 0]);
    expect(world[0]).toBeCloseTo(100); // x unchanged (1·2 rotated 90° → y)
    expect(world[1]).toBeCloseTo(-50 + 2); // origin.y + scaled length
  });
});

describe('rotationDegrees', () => {
  it('measures the signed CCW sweep from the start ray to the end ray', () => {
    expect(rotationDegrees([0, 0], [1, 0], [0, 1])).toBeCloseTo(90);
    expect(rotationDegrees([0, 0], [1, 0], [0, -1])).toBeCloseTo(-90);
    expect(rotationDegrees([0, 0], [1, 0], [1, 0])).toBeCloseTo(0);
  });

  it('normalises to (-180, 180] and is pivot-relative', () => {
    expect(rotationDegrees([0, 0], [1, 0], [-1, 0])).toBeCloseTo(180);
    // Same rays translated by the pivot give the same angle.
    expect(rotationDegrees([5, 5], [6, 5], [5, 6])).toBeCloseTo(90);
  });
});

describe('rotatePlacementAround', () => {
  const placement = { x: 10, y: 0, scale: 1, rotation: 0 };

  it('about the space origin orbits the anchor and adds to the rotation', () => {
    const rotated = rotatePlacementAround(placement, [0, 0], 90);
    expect(rotated.x).toBeCloseTo(0);
    expect(rotated.y).toBeCloseTo(10);
    expect(rotated.rotation).toBeCloseTo(90);
    expect(rotated.scale).toBe(1);
  });

  it('about its own anchor spins in place (only rotation changes)', () => {
    const rotated = rotatePlacementAround(placement, [10, 0], 90);
    expect(rotated.x).toBeCloseTo(10);
    expect(rotated.y).toBeCloseTo(0);
    expect(rotated.rotation).toBeCloseTo(90);
  });

  it('rigidly rotates every world point about the pivot', () => {
    // Local [1,0] sits at world [11,0]; rotating the placement 90° about (0,0)
    // must send that world point to [0,11].
    const rotated = rotatePlacementAround(placement, [0, 0], 90);
    const w = refWorldFromLocal(rotated, [1, 0]);
    expect(w[0]).toBeCloseTo(0);
    expect(w[1]).toBeCloseTo(11);
  });
});
