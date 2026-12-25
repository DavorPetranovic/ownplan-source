/**
 * 2D region boolean core (Add / Subtract area). Exercises the ring math and the
 * no-op / empty / disjoint / degenerate classification that guards the tools from
 * silently mangling a region.
 */
import { describe, it, expect } from 'vitest';
import {
  unionRegion,
  subtractRegion,
  regionArea,
  type MultiPoly,
  type Ring,
} from '@core/index';

const rect = (x: number, y: number, w: number, h: number): Ring => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
const single = (outer: Ring): MultiPoly => [{ outer, holes: [] }];

// A 100×100 square at the origin (area 10 000).
const base = single(rect(0, 0, 100, 100));

describe('regionBoolean — subtract', () => {
  it('carves an indentation from a corner (concave, single piece, no hole)', () => {
    const res = subtractRegion(base, rect(80, 80, 40, 40)); // overlaps the top-right corner
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.pieces).toHaveLength(1);
    expect(res.pieces[0].holes).toHaveLength(0);
    expect(regionArea(res.pieces)).toBeCloseTo(10000 - 20 * 20, 6); // only the 20×20 inside is removed
  });

  it('a fully-interior subtract becomes a hole (supersedes the hole tool)', () => {
    const res = subtractRegion(base, rect(40, 40, 20, 20));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.pieces).toHaveLength(1);
    expect(res.pieces[0].holes).toHaveLength(1);
    expect(regionArea(res.pieces)).toBeCloseTo(10000 - 400, 6);
  });

  it('a cut straight through splits the region into two pieces', () => {
    const res = subtractRegion(base, rect(40, -10, 20, 120)); // vertical slot, full height
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.pieces).toHaveLength(2);
    expect(regionArea(res.pieces)).toBeCloseTo(10000 - 20 * 100, 6);
  });

  it('rejects a subtract that removes nothing (no overlap → noop)', () => {
    const res = subtractRegion(base, rect(200, 200, 10, 10));
    expect(res).toEqual({ ok: false, reason: 'noop' });
  });

  it('rejects a subtract that removes everything (→ empty)', () => {
    const res = subtractRegion(base, rect(-10, -10, 120, 120));
    expect(res).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects a degenerate cutter (< 3 points)', () => {
    const res = subtractRegion(base, [[0, 0], [10, 10]] as Ring);
    expect(res).toEqual({ ok: false, reason: 'degenerate' });
  });
});

describe('regionBoolean — union', () => {
  it('merges an overlapping area into one enlarged outline', () => {
    const res = unionRegion(base, rect(50, 50, 100, 100)); // overlaps, extends beyond
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.pieces).toHaveLength(1);
    // Two 100×100 squares overlapping in a 50×50 corner: 10000 + 10000 − 2500.
    expect(regionArea(res.pieces)).toBeCloseTo(17500, 6);
  });

  it('rejects an add that does not overlap the region (→ disjoint)', () => {
    const res = unionRegion(base, rect(200, 200, 10, 10));
    expect(res).toEqual({ ok: false, reason: 'disjoint' });
  });

  it('rejects an add fully inside the region (changes nothing → noop)', () => {
    const res = unionRegion(base, rect(40, 40, 20, 20));
    expect(res).toEqual({ ok: false, reason: 'noop' });
  });
});
