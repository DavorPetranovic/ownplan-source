import { describe, it, expect } from 'vitest';
import {
  signedPolygonArea,
  polygonArea,
  polygonPerimeter,
  pathLength,
  polygonCentroid,
  formatArea,
  formatLength,
} from '@core/index';

type V = [number, number];

// A 4×3 axis-aligned rectangle (open ring — no repeated first vertex).
const RECT: V[] = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
];

describe('signedPolygonArea', () => {
  it('is positive for a CCW ring and negative for a CW ring', () => {
    expect(signedPolygonArea(RECT)).toBeCloseTo(12);
    expect(signedPolygonArea([...RECT].reverse())).toBeCloseTo(-12);
  });

  it('is zero for fewer than 3 points', () => {
    expect(signedPolygonArea([[0, 0], [5, 5]])).toBe(0);
  });
});

describe('polygonArea', () => {
  it('returns the absolute enclosed area regardless of winding', () => {
    expect(polygonArea(RECT)).toBeCloseTo(12);
    expect(polygonArea([...RECT].reverse())).toBeCloseTo(12);
  });

  it('computes a triangle area via the shoelace formula', () => {
    expect(polygonArea([[0, 0], [4, 0], [0, 3]])).toBeCloseTo(6);
  });

  it('is zero for a degenerate (collinear) ring', () => {
    expect(polygonArea([[0, 0], [1, 1], [2, 2]])).toBeCloseTo(0);
  });
});

describe('polygonPerimeter', () => {
  it('includes the closing segment back to the first point', () => {
    expect(polygonPerimeter(RECT)).toBeCloseTo(14); // 4 + 3 + 4 + 3
  });

  it('measures a single open segment as out-and-back-free length', () => {
    // Two points: one segment there, one closing segment back = 2 × length.
    expect(polygonPerimeter([[0, 0], [3, 4]])).toBeCloseTo(10);
  });
});

describe('pathLength', () => {
  it('sums the open polyline segments without closing the loop', () => {
    // The rectangle's open path: 4 + 3 + 4 = 11 (no closing 3 back to start).
    expect(pathLength(RECT)).toBeCloseTo(11);
  });

  it('measures a single segment as its plain length', () => {
    expect(pathLength([[0, 0], [3, 4]])).toBeCloseTo(5);
  });

  it('is zero for fewer than two points', () => {
    expect(pathLength([])).toBe(0);
    expect(pathLength([[1, 2]])).toBe(0);
  });
});

describe('formatLength', () => {
  it('shows whole millimetres below a metre', () => {
    expect(formatLength(0)).toBe('0 mm');
    expect(formatLength(950)).toBe('950 mm');
    expect(formatLength(12.4)).toBe('12 mm');
  });

  it('shows compact metres at a metre or more', () => {
    expect(formatLength(1000)).toBe('1.00 m');
    expect(formatLength(2450)).toBe('2.45 m');
  });
});

describe('formatArea', () => {
  it('renders mm² as m² with two decimals', () => {
    expect(formatArea(7_200_000)).toBe('7.20 m²'); // 2400 × 3000 mm
    expect(formatArea(0)).toBe('0.00 m²');
    expect(formatArea(1_000_000)).toBe('1.00 m²');
  });
});

describe('polygonCentroid', () => {
  it('finds the centre of a rectangle', () => {
    expect(polygonCentroid(RECT)).toEqual([2, 1.5]);
  });

  it('falls back to the vertex average for a zero-area ring', () => {
    expect(polygonCentroid([[0, 0], [2, 2], [4, 4]])).toEqual([2, 2]);
  });

  it('returns the single point for a one-point ring', () => {
    expect(polygonCentroid([[7, 9]])).toEqual([7, 9]);
  });
});
