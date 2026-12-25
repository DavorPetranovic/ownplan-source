/**
 * Clean dashing of HLR segment soups (the renovation override's dashed line
 * type on projected linework). Key properties: the soup is deduped (a 2π
 * revolve's seam emits coincident twins — unioning out-of-phase copies read as
 * near-solid, dev-note round 3), reconnected into chains regardless of buffer
 * order, and each chain dashes with one continuous rhythm.
 */
import { describe, expect, it } from 'vitest';
import { dashSoup } from '../src/render/projection/dashSoup';

/** Total drawn length of the emitted XYZ pair list. */
const drawnLength = (pts: number[]): number => {
  let len = 0;
  for (let i = 0; i < pts.length; i += 6) {
    len += Math.hypot(pts[i + 3] - pts[i], pts[i + 4] - pts[i + 1]);
  }
  return len;
};

/** Twenty 50mm chords forming one straight 1000mm run, as flat segment quads. */
const CHORDS: number[][] = Array.from({ length: 20 }, (_, i) => [i * 50, 0, (i + 1) * 50, 0]);

// Pattern [300 on, 300 off] over a 1000mm chain: on-spans [0–300] + [600–900] = 600mm.
const EXPECTED_DRAWN = 600;

describe('dashSoup', () => {
  it('dashes one long segment to the pattern duty cycle', () => {
    // 1000mm segment, [100 on, 100 off] → 5 dashes, 500mm drawn.
    const pts = dashSoup(Float32Array.from([0, 0, 1000, 0]), [100, 100]);
    expect(pts.length / 6).toBe(5);
    expect(drawnLength(pts)).toBeCloseTo(500, 6);
  });

  it('carries the rhythm across short chords (the solid-circle regression)', () => {
    const pts = dashSoup(Float32Array.from(CHORDS.flat()), [300, 300]);
    expect(drawnLength(pts)).toBeCloseTo(EXPECTED_DRAWN, 6);
  });

  it('is order-independent: a shuffled soup chains back together', () => {
    const shuffled = [...CHORDS];
    // Deterministic scramble (reverse + interleave).
    shuffled.reverse();
    for (let i = 0; i + 1 < shuffled.length; i += 2)
      [shuffled[i], shuffled[i + 1]] = [shuffled[i + 1], shuffled[i]];
    const pts = dashSoup(Float32Array.from(shuffled.flat()), [300, 300]);
    expect(drawnLength(pts)).toBeCloseTo(EXPECTED_DRAWN, 6);
  });

  it('dedupes coincident twins (the 2π seam) instead of unioning them solid', () => {
    // Every chord twice — with reversed endpoints on the copies for good measure.
    const doubled = [...CHORDS, ...CHORDS.map(([x0, y0, x1, y1]) => [x1, y1, x0, y0])];
    const pts = dashSoup(Float32Array.from(doubled.flat()), [300, 300]);
    expect(drawnLength(pts)).toBeCloseTo(EXPECTED_DRAWN, 6); // same as single copy
  });

  it('keeps disconnected runs as separate chains, each starting on a dash', () => {
    // Two 400mm runs far apart: each dashes [0–300] on → 300mm drawn apiece.
    const pts = dashSoup(Float32Array.from([0, 0, 400, 0, 5000, 0, 5400, 0]), [300, 300]);
    expect(drawnLength(pts)).toBeCloseTo(600, 6);
    // Both chains' first dash starts at their own run's start.
    const xs = [];
    for (let i = 0; i < pts.length; i += 6) xs.push(pts[i]);
    expect(xs).toContain(0);
    expect(xs).toContain(5000);
  });

  it('ignores zero-length segments', () => {
    const pts = dashSoup(Float32Array.from([5, 5, 5, 5]), [100, 100]);
    expect(pts).toEqual([]);
  });
});
