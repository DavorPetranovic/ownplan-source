/**
 * Curved geometry Phase B — arc snapping.
 *
 * `snapAmong` gains arc-aware targets for a candidate carrying a `sweep`: the
 * arc centre, its midpoint (apex), the in-span quadrant points, and the nearest
 * point on the arc itself (not the chord). Straight candidates are unchanged.
 *
 * Fixture: a CCW semicircle, chord (0,0)→(1000,0), sweep +π. Its centre is
 * (500,0), radius 500, and it bulges DOWN through the apex (500,−500). Quadrant
 * angle +90° → (500,500) lies OUTSIDE the span, so it must not be offered.
 */
import { describe, it, expect } from 'vitest';
import { snapAmong, type SnapEdge } from '@core/index';

const ARC: SnapEdge = { start: [0, 0], end: [1000, 0], sweep: Math.PI };

describe('snapAmong — arc targets', () => {
  it('snaps to the arc centre', () => {
    const r = snapAmong([ARC], [512, 9], 50)!;
    expect(r.kind).toBe('vertex');
    expect(r.point[0]).toBeCloseTo(500, 6);
    expect(r.point[1]).toBeCloseTo(0, 6);
  });

  it('snaps to the arc midpoint (bulge apex)', () => {
    const r = snapAmong([ARC], [508, -492], 50)!;
    expect(r.kind).toBe('vertex');
    expect(r.point[0]).toBeCloseTo(500, 6);
    expect(r.point[1]).toBeCloseTo(-500, 6);
  });

  it('snaps to the nearest point ON the arc, not the chord', () => {
    // Near the arc at t≈0.25 (~[146.5, -353.5]); far from every discrete target.
    const r = snapAmong([ARC], [140, -360], 40)!;
    expect(r.kind).toBe('edge');
    expect(r.point[1]).toBeLessThan(-100); // well off the y=0 chord — on the curve
    // It lies on the radius-500 circle about (500,0).
    expect(Math.hypot(r.point[0] - 500, r.point[1] - 0)).toBeCloseTo(500, 3);
  });

  it('does not offer a quadrant point outside the arc span', () => {
    // (500,500) is the +90° quadrant — outside the downward semicircle's span.
    expect(snapAmong([ARC], [500, 492], 40)).toBeNull();
  });

  it('endpoints still win when the cursor is near one', () => {
    const r = snapAmong([ARC], [12, 9], 50)!;
    expect(r.kind).toBe('vertex');
    expect(r.point[0]).toBeCloseTo(0, 6);
    expect(r.point[1]).toBeCloseTo(0, 6);
  });
});

describe('snapAmong — straight candidate unchanged', () => {
  const STRAIGHT: SnapEdge = { start: [0, 0], end: [1000, 0] };

  it('offers no centre/quadrant points and snaps to the chord', () => {
    // A point above the middle: nothing within 40 (no arc centre/apex targets).
    expect(snapAmong([STRAIGHT], [500, 490], 40)).toBeNull();
    // With a wide tolerance it lands on the segment, kind 'edge'.
    const r = snapAmong([STRAIGHT], [500, 300], 400)!;
    expect(r.kind).toBe('edge');
    expect(r.point[0]).toBeCloseTo(500, 6);
    expect(r.point[1]).toBeCloseTo(0, 6);
  });
});
