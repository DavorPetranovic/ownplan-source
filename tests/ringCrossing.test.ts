/**
 * Crossing checks above the polygon-boolean-2d port (user decision Q7 = d):
 * a self-crossing cutter, or holes crossing each other or their outer ring,
 * is refused by unionRegion / subtractRegion as `degenerate`; touching input
 * the engines agree on is accepted.
 */
import { describe, it, expect } from 'vitest';
import {
  ringCrossesItself,
  ringsCross,
  regionCrossesItself,
  unionRegion,
  subtractRegion,
  regionArea,
  tessellateArc,
  ARC_TOL_MM,
  type MultiPoly,
  type Ring,
} from '@core/index';

const rect = (x: number, y: number, w: number, h: number): Ring => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
const cw = (r: Ring): Ring => [...r].reverse();
const shift = (r: Ring, dx: number, dy: number): Ring => r.map(([x, y]) => [x + dx, y + dy]);
const rot = (r: Ring, deg: number): Ring => {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return r.map(([x, y]) => [x * c - y * s, x * s + y * c]);
};

// The M1F task 5 probe: a bow-tie of two 2.25e6 mm2 lobes crossing at (4500, 1500), on a 4 x 3 m square.
const square: MultiPoly = [{ outer: rect(0, 0, 4000, 3000), holes: [] }];
const bowTie: Ring = [[3000, 0], [6000, 3000], [6000, 0], [3000, 3000]];

describe('ringCrossesItself', () => {
  it('a bow-tie (four corners clicked in Z order) crosses itself', () => {
    expect(ringCrossesItself(bowTie)).toBe(true);
    expect(ringCrossesItself([[500, 0], [1500, 1000], [1500, 0], [500, 1000]])).toBe(true); // lab bow-tie-clip
  });

  it('a bow-tie whose lobes meet exactly at a vertex still crosses', () => {
    // Through (1000, 500) twice: once (0,0) -> (2000,1000), once (2000,0) -> (0,1000). The lobes wind
    // opposite ways (+1 and -1), the case the engines disagree on.
    expect(ringCrossesItself([[0, 0], [1000, 500], [2000, 1000], [2000, 0], [1000, 500], [0, 1000]])).toBe(true);
    // The same vertex visited twice with both lobes winding the same way is a pinch, not a crossing.
    expect(ringCrossesItself([[0, 0], [1000, 500], [2000, 0], [2000, 1000], [1000, 500], [0, 1000]])).toBe(false);
  });

  it('a ring touching itself at one vertex without passing through is accepted', () => {
    // Two squares sharing the corner (1000, 1000), traced as one ring: both lobes CCW, winding 0/1.
    const pinch: Ring = [[0, 0], [1000, 0], [1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000], [1000, 1000], [0, 1000]];
    expect(ringCrossesItself(pinch)).toBe(false);
    // A notch whose tip touches the opposite edge from inside.
    expect(ringCrossesItself([[0, 0], [2000, 0], [2000, 1000], [1200, 1000], [1000, 0.0], [800, 1000], [0, 1000]])).toBe(false);
  });

  it('a vertex on another edge where the ring passes through is crossing', () => {
    // A tooth from the top edge reaching down through the bottom edge at (1000, 0).
    expect(ringCrossesItself([[0, 0], [2000, 0], [2000, 1000], [1200, 1000], [1000, 0], [1000, -500], [800, 1000], [0, 1000]])).toBe(true);
  });

  it('valid concave rings (L, U, comb, rotated) are accepted', () => {
    expect(ringCrossesItself(rect(0, 0, 4000, 3000))).toBe(false);
    expect(ringCrossesItself([[0, 0], [3000, 0], [3000, 1000], [1000, 1000], [1000, 3000], [0, 3000]])).toBe(false);
    expect(ringCrossesItself([[0, 0], [3000, 0], [3000, 3000], [2000, 3000], [2000, 1000], [1000, 1000], [1000, 3000], [0, 3000]])).toBe(false);
    const comb: Ring = [[0, 0], [5000, 0], [5000, 2000]];
    for (let i = 4; i >= 0; i--) comb.push([i * 1000 + 600, 2000], [i * 1000 + 600, 500], [i * 1000 + 400, 500], [i * 1000 + 400, 2000]);
    comb.push([0, 2000]);
    expect(ringCrossesItself(comb)).toBe(false);
    expect(ringCrossesItself(rot(comb, 33))).toBe(false);
    expect(ringCrossesItself(cw(comb))).toBe(false);
  });

  it('spikes, repeated vertices and the closing duplicate are cleaned, not refused', () => {
    expect(ringCrossesItself([[0, 0], [1000, 0], [1000, 500], [1500, 500], [1000, 500], [1000, 1000], [0, 1000]])).toBe(false); // lab spike
    expect(ringCrossesItself([[0, 0], [1000, 0], [1000, 500], [1000 + 1e-9, 500.5], [1000, 501], [1000, 1000], [0, 1000]])).toBe(false);
    expect(ringCrossesItself([[0, 0], [1000, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]])).toBe(false);
  });

  it('a ring running back along its own edge (a keyhole slit) is refused', () => {
    const keyhole: Ring = [[0, 0], [3000, 0], [3000, 3000], [0, 3000], [0, 1500], [1000, 1500], [1000, 2000], [2000, 2000], [2000, 1000], [1000, 1000], [1000, 1500], [0, 1500]];
    expect(ringCrossesItself(keyhole)).toBe(true);
  });

  it('near-degenerate contacts within tolerance are touches, crossings beyond it are not hidden', () => {
    // The notch tip lands 1e-9 mm below the bottom edge and comes back up: a touch.
    expect(ringCrossesItself([[0, 0], [2000, 0], [2000, 1000], [1200, 1000], [1000, -1e-9], [800, 1000], [0, 1000]])).toBe(false);
    // A tip 1e-3 mm past the edge is a real (if tiny) crossing.
    expect(ringCrossesItself([[0, 0], [2000, 0], [2000, 1000], [1200, 1000], [1000, -1e-3], [800, 1000], [0, 1000]])).toBe(true);
    // A bow-tie whose crossing is a hair's width: still crossing.
    expect(ringCrossesItself([[0, 0], [1000, 1e-3], [1000, 0], [0, 1e-3]])).toBe(true);
  });

  it('works at survey-scale coordinates', () => {
    const E = 3e8;
    const N = 6.25e9;
    expect(ringCrossesItself(shift(bowTie, E, N))).toBe(true);
    expect(ringCrossesItself(shift(rect(0, 0, 1, 1), E, N))).toBe(false);
  });

  it('a triangle or a collapsed ring is not crossing (the callers refuse it as degenerate)', () => {
    expect(ringCrossesItself([[0, 0], [1000, 0], [0, 1000]])).toBe(false);
    expect(ringCrossesItself([[0, 0], [1000, 0], [2000, 0]])).toBe(false);
  });
});

describe('ringsCross / regionCrossesItself', () => {
  const slab = rect(0, 0, 4000, 3000);

  it('crossing holes are refused (lab crossing-holes)', () => {
    const a = cw(rect(100, 100, 500, 200));
    const b = cw(rect(200, 50, 200, 500));
    expect(ringsCross(a, b)).toBe(true);
    expect(regionCrossesItself([{ outer: rect(0, 0, 1000, 1000), holes: [a, b] }])).toBe(true);
  });

  it('a hole crossing its outer ring is refused', () => {
    expect(regionCrossesItself([{ outer: slab, holes: [cw(rect(3500, 1000, 1000, 1000))] }])).toBe(true);
  });

  it('holes touching each other or the outer at a vertex or along an edge are accepted', () => {
    // lab holes-touch-vertex, and rotated 33 deg
    const p = { outer: rect(0, 0, 1000, 1000), holes: [cw(rect(200, 200, 300, 300)), cw(rect(500, 500, 300, 300))] };
    expect(regionCrossesItself([p])).toBe(false);
    expect(regionCrossesItself([{ outer: rot(p.outer, 33), holes: p.holes.map((h) => rot(h, 33)) }])).toBe(false);
    // lab hole-touch-edge: a hole sharing the outer's bottom edge
    expect(regionCrossesItself([{ outer: rect(0, 0, 5000, 200), holes: [cw(rect(1200, 0, 900, 100))] }])).toBe(false);
    // lab hole-touch-vertex: a triangular hole touching the outer's left edge
    expect(regionCrossesItself([{ outer: rect(0, 0, 1000, 1000), holes: [[[0, 500], [500, 200], [500, 800]].reverse() as Ring] }])).toBe(false);
    // Two holes sharing an edge
    expect(regionCrossesItself([{ outer: slab, holes: [cw(rect(500, 500, 1000, 1000)), cw(rect(1500, 500, 1000, 1000))] }])).toBe(false);
  });

  it('a bow-tie outline makes the region crossing', () => {
    expect(regionCrossesItself([{ outer: bowTie, holes: [] }])).toBe(true);
  });
});

describe('unionRegion / subtractRegion refuse crossing operands', () => {
  it('Add area of a bow-tie cutter is degenerate (the engines disagree on it)', () => {
    expect(unionRegion(square, bowTie)).toEqual({ ok: false, reason: 'degenerate' });
    expect(subtractRegion(square, bowTie)).toEqual({ ok: false, reason: 'degenerate' });
  });

  it('a region with crossing holes is refused as a base', () => {
    const slab: MultiPoly = [{ outer: rect(0, 0, 4000, 3000), holes: [cw(rect(500, 500, 1500, 1500)), cw(rect(1500, 1500, 1500, 1500))] }];
    expect(unionRegion(slab, rect(3500, 2500, 1000, 1000))).toEqual({ ok: false, reason: 'degenerate' });
    expect(subtractRegion(slab, rect(3500, 2500, 1000, 1000))).toEqual({ ok: false, reason: 'degenerate' });
  });

  it('a cutter touching itself at a vertex still applies', () => {
    const pinch: Ring = [[3000, 0], [5000, 0], [5000, 1000], [6000, 1000], [6000, 2000], [5000, 2000], [5000, 1000], [3000, 1000]];
    // Cut fully inside an 8 x 4 m slab: two holes touching at (5000, 1500).
    const res = subtractRegion([{ outer: rect(0, 0, 8000, 4000), holes: [] }], shift(pinch, 0, 500));
    expect(res.ok).toBe(true);
    if (res.ok) expect(regionArea(res.pieces)).toBeCloseTo(32e6 - 2e6 - 1e6, 0);
  });

  it('a hole touching an arc outline (true arc, between tessellation vertices) is not crossing', () => {
    // 4 x 3 m box whose top edge is an outward arc, stored tessellated at ARC_TOL_MM (1 mm sag).
    const arcPts = (sweep: number): Ring => tessellateArc([4000, 3000], [0, 3000], sweep, ARC_TOL_MM);
    const arc = arcPts(1)[1][1] > 3000 ? arcPts(1) : arcPts(-1);
    const outer: Ring = [[0, 0], [4000, 0], ...arc.slice(0, -1)];
    // The true circle through three tessellation vertices; P is the true-arc point mid-chord k.
    const k = Math.floor(arc.length / 2);
    const [a, b, c] = [arc[k - 1], arc[k], arc[k + 1]];
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    const sq = (p: readonly number[]): number => p[0] * p[0] + p[1] * p[1];
    const cx = (sq(a) * (b[1] - c[1]) + sq(b) * (c[1] - a[1]) + sq(c) * (a[1] - b[1])) / d;
    const cy = (sq(a) * (c[0] - b[0]) + sq(b) * (a[0] - c[0]) + sq(c) * (b[0] - a[0])) / d;
    const R = Math.hypot(b[0] - cx, b[1] - cy);
    const mid = [(arc[k][0] + arc[k + 1][0]) / 2, (arc[k][1] + arc[k + 1][1]) / 2];
    const ml = Math.hypot(mid[0] - cx, mid[1] - cy);
    const along = (r: number): [number, number] => [cx + ((mid[0] - cx) * r) / ml, cy + ((mid[1] - cy) * r) / ml];
    const tri = (tip: [number, number]): Ring => cw([[tip[0] - 150, tip[1] - 300], [tip[0] + 150, tip[1] - 300], tip]);
    const far = rect(-500, -500, 1000, 1000); // a corner cut far from the hole

    // At contact tolerance the tip on the true arc pokes past the chord (the defect this guards).
    expect(R - ml).toBeGreaterThan(0.1);
    expect(ringsCross(tri(along(R)), outer)).toBe(true);
    for (const tip of [along(R), along(R - 0.5)]) {
      const hole = tri(tip);
      expect(ringsCross(hole, outer, ARC_TOL_MM)).toBe(false);
      const slab: MultiPoly = [{ outer, holes: [hole] }];
      expect(regionCrossesItself(slab, ARC_TOL_MM)).toBe(false);
      expect(subtractRegion(slab, far).ok).toBe(true);
      expect(unionRegion(slab, far).ok).toBe(true);
    }
    // A hole poking 50 mm past the true arc still crosses, and the base is still refused.
    const through: MultiPoly = [{ outer, holes: [tri(along(R + 50))] }];
    expect(regionCrossesItself(through, ARC_TOL_MM)).toBe(true);
    expect(subtractRegion(through, far)).toEqual({ ok: false, reason: 'degenerate' });
  });

  it('a valid concave cutter still applies', () => {
    const res = subtractRegion(square, [[3000, 0], [5000, 0], [5000, 3000], [3500, 3000], [3500, 1000], [3000, 1000]]);
    expect(res.ok).toBe(true);
    if (res.ok) expect(regionArea(res.pieces)).toBeCloseTo(12e6 - 1000 * 1000 - 500 * 2000, 0);
  });
});
