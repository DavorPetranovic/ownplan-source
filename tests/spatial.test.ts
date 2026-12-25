/**
 * P1-T1 — spatial index unit tests: insert / rectangle query / point-radius
 * query / bbox-edge cases for the uniform grid.
 */
import { describe, it, expect } from 'vitest';
import {
  buildGrid,
  boundsOfSegment,
  boundsOfPoints,
  boundsIntersect,
  expandBounds,
  type SpatialItem,
} from '../src/core/spatial/grid';

/** A set of unit segments laid on a 10×10 grid of integer coordinates. */
const segItems = (): SpatialItem<string>[] => {
  const items: SpatialItem<string>[] = [];
  for (let x = 0; x < 10; x++) {
    for (let y = 0; y < 10; y++) {
      items.push({
        value: `s${x}_${y}`,
        bounds: boundsOfSegment([x, y], [x + 0.5, y + 0.5]),
      });
    }
  }
  return items;
};

const sorted = (xs: string[]) => [...xs].sort();

describe('uniform grid spatial index (P1-T1)', () => {
  it('returns [] for an empty index and reports a null extent', () => {
    const g = buildGrid<string>([]);
    expect(g.extent).toBeNull();
    expect(g.query({ minX: -1, minY: -1, maxX: 1, maxY: 1 })).toEqual([]);
    expect(g.queryPoint([0, 0], 5)).toEqual([]);
    expect(g.all()).toEqual([]);
  });

  it('indexes a single item and finds it by rect + point', () => {
    const g = buildGrid<string>([{ value: 'a', bounds: boundsOfSegment([2, 2], [4, 4]) }]);
    expect(g.all()).toEqual(['a']);
    expect(g.query({ minX: 0, minY: 0, maxX: 3, maxY: 3 })).toEqual(['a']);
    expect(g.queryPoint([3, 3], 0.1)).toEqual(['a']);
    // A rect clear of the item finds nothing.
    expect(g.query({ minX: 10, minY: 10, maxX: 11, maxY: 11 })).toEqual([]);
  });

  it('rectangle query returns exactly the overlapping items', () => {
    const g = buildGrid(segItems());
    // A rect covering cells x∈[2,4], y∈[2,4] picks the 9 segments at those origins.
    const hit = g.query({ minX: 2, minY: 2, maxX: 4.4, maxY: 4.4 });
    const expected: string[] = [];
    for (let x = 2; x <= 4; x++) for (let y = 2; y <= 4; y++) expected.push(`s${x}_${y}`);
    expect(sorted(hit)).toEqual(sorted(expected));
  });

  it('point-radius query matches a brute-force scan', () => {
    const items = segItems();
    const g = buildGrid(items);
    const p: [number, number] = [5.2, 5.2];
    const r = 1.5;
    const rect = expandBounds(boundsOfPoints([p]), r);
    const brute = items.filter((it) => boundsIntersect(it.bounds, rect)).map((it) => it.value);
    expect(sorted(g.queryPoint(p, r))).toEqual(sorted(brute));
  });

  it('handles items spanning many cells (a long edge crosses the whole extent)', () => {
    const items: SpatialItem<string>[] = [
      ...segItems(),
      { value: 'long', bounds: boundsOfSegment([0, 0], [9, 9]) },
    ];
    const g = buildGrid(items);
    // The long edge's bounds cover everything, so any query inside the extent hits it.
    expect(g.query({ minX: 0, minY: 0, maxX: 1, maxY: 1 })).toContain('long');
    expect(g.query({ minX: 8, minY: 8, maxX: 9, maxY: 9 })).toContain('long');
  });

  it('handles a query exactly on a cell boundary (no double-count, no miss)', () => {
    const items: SpatialItem<string>[] = [
      { value: 'a', bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 } },
      { value: 'b', bounds: { minX: 1, minY: 1, maxX: 2, maxY: 2 } },
    ];
    const g = buildGrid(items, { cellSize: 1 });
    // The shared corner (1,1) touches both; each appears once.
    const hit = g.queryPoint([1, 1], 0);
    expect(sorted(hit)).toEqual(['a', 'b']);
  });

  it('degenerate (all-coincident) items do not crash and are all returned', () => {
    const items: SpatialItem<string>[] = Array.from({ length: 5 }, (_, i) => ({
      value: `c${i}`,
      bounds: { minX: 3, minY: 3, maxX: 3, maxY: 3 },
    }));
    const g = buildGrid(items);
    expect(sorted(g.queryPoint([3, 3], 0))).toEqual(['c0', 'c1', 'c2', 'c3', 'c4']);
  });
});
