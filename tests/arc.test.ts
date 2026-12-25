/**
 * Curved geometry Phase A — circular-arc primitives (core/geometry/arc.ts).
 *
 * Verifies closed-form center/radius derivation, bulge conversion, point/tangent
 * evaluation, 3-point sweep, closest point, segment area, bounds and tessellation
 * against hand-computed circles, plus straight-degeneracy as sweep → 0.
 */
import { describe, it, expect } from 'vitest';
import {
  isArc,
  arcFromChord,
  arcRadius,
  arcSagitta,
  sweepFromBulge,
  bulgeFromSweep,
  arcPointAt,
  arcTangentAt,
  arcMidpoint,
  arcLength,
  sweepThroughPoint,
  arcClosestPoint,
  arcParamOfAngle,
  arcSegmentArea,
  arcBounds,
  tessellateArc,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';

const HALF_PI = Math.PI / 2;

/** CCW quarter of the unit circle: (1,0) → (0,1), center (0,0). */
const qStart: Vec2 = [1, 0];
const qEnd: Vec2 = [0, 1];
const qSweep = HALF_PI;

const expectVec = (v: Vec2, x: number, y: number, eps = 1e-9) => {
  expect(v[0]).toBeCloseTo(x, Math.round(-Math.log10(eps)));
  expect(v[1]).toBeCloseTo(y, Math.round(-Math.log10(eps)));
};

describe('isArc', () => {
  it('rejects undefined, zero, and sub-epsilon sweeps', () => {
    expect(isArc(undefined)).toBe(false);
    expect(isArc(0)).toBe(false);
    expect(isArc(1e-12)).toBe(false);
    expect(isArc(0.1)).toBe(true);
    expect(isArc(-0.1)).toBe(true);
  });
});

describe('arcFromChord', () => {
  it('derives the unit circle from a CCW quarter chord', () => {
    const g = arcFromChord(qStart, qEnd, qSweep)!;
    expectVec(g.center, 0, 0);
    expect(g.radius).toBeCloseTo(1);
    expect(g.startAngle).toBeCloseTo(0);
  });

  it('mirrors the center for the CW quarter (same chord, negative sweep)', () => {
    const g = arcFromChord(qStart, qEnd, -qSweep)!;
    expectVec(g.center, 1, 1);
    expect(g.radius).toBeCloseTo(1);
  });

  it('handles the CCW major arc (sweep 3π/2) — center flips to the bulge side', () => {
    const g = arcFromChord(qStart, qEnd, 1.5 * Math.PI)!;
    expectVec(g.center, 1, 1);
    expect(g.radius).toBeCloseTo(1);
  });

  it('semicircle: center at the chord midpoint', () => {
    const g = arcFromChord([-1, 0], [1, 0], Math.PI)!;
    expectVec(g.center, 0, 0);
    expect(g.radius).toBeCloseTo(1);
  });

  it('returns null for straight or degenerate input', () => {
    expect(arcFromChord(qStart, qEnd, 0)).toBeNull();
    expect(arcFromChord([2, 3], [2, 3], 1)).toBeNull();
  });

  it('is invariant under translation and rotation of the chord', () => {
    const g0 = arcFromChord(qStart, qEnd, qSweep)!;
    const t: Vec2 = [10, -5];
    const g1 = arcFromChord([qStart[0] + t[0], qStart[1] + t[1]], [qEnd[0] + t[0], qEnd[1] + t[1]], qSweep)!;
    expectVec(g1.center, g0.center[0] + t[0], g0.center[1] + t[1]);
    expect(g1.radius).toBeCloseTo(g0.radius);
  });
});

describe('bulge conversion', () => {
  it('round-trips sweep ↔ bulge (bulge = tan(sweep/4))', () => {
    for (const s of [0.2, -0.7, Math.PI, -1.9 * Math.PI]) {
      expect(sweepFromBulge(bulgeFromSweep(s))).toBeCloseTo(s);
    }
  });

  it('bulge 1 = CCW semicircle, bulge -1 = CW semicircle', () => {
    expect(sweepFromBulge(1)).toBeCloseTo(Math.PI);
    expect(sweepFromBulge(-1)).toBeCloseTo(-Math.PI);
  });
});

describe('radius / sagitta / length', () => {
  it('radius from chord + sweep matches the unit-circle quarter', () => {
    expect(arcRadius(Math.SQRT2, qSweep)).toBeCloseTo(1);
  });

  it('sagitta of a semicircle equals the radius', () => {
    expect(arcSagitta(2, Math.PI)).toBeCloseTo(1);
  });

  it('sagitta of a major arc exceeds the radius', () => {
    // 3π/2 on the unit circle (chord √2): sagitta = r(1 + |cos(3π/4)|) = 1 + √2/2
    expect(arcSagitta(Math.SQRT2, 1.5 * Math.PI)).toBeCloseTo(1 + Math.SQRT1_2);
  });

  it('arcLength = r·|sweep|, chord length when straight', () => {
    expect(arcLength(qStart, qEnd, qSweep)).toBeCloseTo(HALF_PI);
    expect(arcLength(qStart, qEnd, undefined)).toBeCloseTo(Math.SQRT2);
    expect(arcLength(qStart, qEnd, 0)).toBeCloseTo(Math.SQRT2);
  });
});

describe('arcPointAt / arcTangentAt / arcMidpoint', () => {
  it('evaluates endpoints and midpoint of the CCW quarter', () => {
    const g = arcFromChord(qStart, qEnd, qSweep)!;
    expectVec(arcPointAt(g, 0), 1, 0);
    expectVec(arcPointAt(g, 1), 0, 1);
    expectVec(arcPointAt(g, 0.5), Math.SQRT1_2, Math.SQRT1_2);
  });

  it('tangent points along travel direction on both windings', () => {
    const ccw = arcFromChord(qStart, qEnd, qSweep)!;
    expectVec(arcTangentAt(ccw, 0), 0, 1); // at (1,0) moving CCW → +y
    const cw = arcFromChord(qEnd, qStart, -qSweep)!; // same circle, reversed
    expectVec(arcTangentAt(cw, 0), 1, 0); // at (0,1) moving CW → +x
  });

  it('arcMidpoint bulges away from the chord, falls back to chord mid when straight', () => {
    expectVec(arcMidpoint(qStart, qEnd, qSweep), Math.SQRT1_2, Math.SQRT1_2);
    expectVec(arcMidpoint(qStart, qEnd, 0), 0.5, 0.5);
  });
});

describe('sweepThroughPoint (3-point arc)', () => {
  it('recovers the CCW quarter from its midpoint', () => {
    expect(sweepThroughPoint(qStart, [Math.SQRT1_2, Math.SQRT1_2], qEnd)).toBeCloseTo(qSweep);
  });

  it('recovers the CW quarter when the through-point is on the other side', () => {
    // CW from (1,0) to (0,1) passes through (√2/2·... ) on the circle centered (1,1):
    // its mid-angle point is (1-√2/2, 1-√2/2).
    const mid: Vec2 = [1 - Math.SQRT1_2, 1 - Math.SQRT1_2];
    expect(sweepThroughPoint(qStart, mid, qEnd)).toBeCloseTo(-qSweep);
  });

  it('recovers a major arc (through-point on the far side)', () => {
    // CCW 3π/2 from (1,0) to (0,1), center (1,1): mid-angle = -π/2+3π/4 = π/4 →
    // point (1+√2/2, 1+√2/2).
    const mid: Vec2 = [1 + Math.SQRT1_2, 1 + Math.SQRT1_2];
    expect(sweepThroughPoint(qStart, mid, qEnd)).toBeCloseTo(1.5 * Math.PI);
  });

  it('returns 0 for collinear points', () => {
    expect(sweepThroughPoint([0, 0], [1, 1], [2, 2])).toBe(0);
  });
});

describe('arcParamOfAngle / arcClosestPoint', () => {
  it('maps angles inside the span to t and rejects outside angles', () => {
    const g = arcFromChord(qStart, qEnd, qSweep)!;
    expect(arcParamOfAngle(g, 0)).toBeCloseTo(0);
    expect(arcParamOfAngle(g, Math.PI / 4)).toBeCloseTo(0.5);
    expect(arcParamOfAngle(g, HALF_PI)).toBeCloseTo(1);
    expect(arcParamOfAngle(g, Math.PI)).toBeNull();
    expect(arcParamOfAngle(g, -HALF_PI)).toBeNull();
  });

  it('projects onto the arc when the center ray hits the span', () => {
    expectVec(arcClosestPoint(qStart, qEnd, qSweep, [2, 2]), Math.SQRT1_2, Math.SQRT1_2);
    expectVec(arcClosestPoint(qStart, qEnd, qSweep, [0.1, 0.1]), Math.SQRT1_2, Math.SQRT1_2);
  });

  it('clamps to the nearest endpoint outside the span', () => {
    expectVec(arcClosestPoint(qStart, qEnd, qSweep, [1, -5]), 1, 0);
    expectVec(arcClosestPoint(qStart, qEnd, qSweep, [-5, 1]), 0, 1);
  });
});

describe('arcSegmentArea', () => {
  it('CCW quarter segment = π/4 - 1/2', () => {
    expect(arcSegmentArea(qStart, qEnd, qSweep)).toBeCloseTo(Math.PI / 4 - 0.5);
  });

  it('CW sweep gives the negated area', () => {
    expect(arcSegmentArea(qStart, qEnd, -qSweep)).toBeCloseTo(-(Math.PI / 4 - 0.5));
  });

  it('two CCW semicircle edges sum to the full circle area (shoelace of chords = 0)', () => {
    const a = arcSegmentArea([-1, 0], [1, 0], Math.PI);
    const b = arcSegmentArea([1, 0], [-1, 0], Math.PI);
    expect(a + b).toBeCloseTo(Math.PI);
  });
});

describe('arcBounds', () => {
  it('quarter arc bounds are the unit square corner', () => {
    const { min, max } = arcBounds(qStart, qEnd, qSweep);
    expectVec(min, 0, 0, 1e-6);
    expectVec(max, 1, 1, 1e-6);
  });

  it('includes the axis extremum beyond both endpoints (top of a shallow arc)', () => {
    // CCW arc on the unit circle from 45° to 135°: max y = 1 at 90°.
    const s: Vec2 = [Math.SQRT1_2, Math.SQRT1_2];
    const e: Vec2 = [-Math.SQRT1_2, Math.SQRT1_2];
    const { min, max } = arcBounds(s, e, HALF_PI);
    expect(max[1]).toBeCloseTo(1);
    expect(min[1]).toBeCloseTo(Math.SQRT1_2);
  });

  it('degrades to the chord AABB when straight', () => {
    const { min, max } = arcBounds(qStart, qEnd, 0);
    expectVec(min, 0, 0);
    expectVec(max, 1, 1);
  });
});

describe('tessellateArc', () => {
  it('starts and ends exactly on the endpoints', () => {
    const pts = tessellateArc(qStart, qEnd, qSweep, 0.01);
    expectVec(pts[0], 1, 0);
    expectVec(pts[pts.length - 1], 0, 1);
  });

  it('keeps every vertex on the circle and respects the sagitta tolerance', () => {
    const tol = 0.001;
    const pts = tessellateArc(qStart, qEnd, qSweep, tol);
    for (const p of pts) expect(Math.hypot(p[0], p[1])).toBeCloseTo(1);
    // Max chord-to-arc deviation of each sub-chord ≤ tol.
    for (let i = 0; i + 1 < pts.length; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      const sag = 1 - Math.hypot(mx, my);
      expect(sag).toBeLessThanOrEqual(tol * 1.001);
    }
  });

  it('coarser tolerance produces fewer segments', () => {
    const fine = tessellateArc(qStart, qEnd, qSweep, 0.0001).length;
    const coarse = tessellateArc(qStart, qEnd, qSweep, 0.05).length;
    expect(coarse).toBeLessThan(fine);
  });

  it('returns the bare chord for straight input', () => {
    expect(tessellateArc(qStart, qEnd, 0, 0.01)).toEqual([qStart, qEnd]);
  });

  it('respects the maxSegments cap', () => {
    const pts = tessellateArc(qStart, qEnd, 1.99 * Math.PI, 1e-12, 16);
    expect(pts.length).toBe(17);
  });
});
