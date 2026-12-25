/**
 * Curved geometry Phase B — arc drawing from scratch.
 *
 * The tangent-continuous ("flowing") arc: `tangentArcSweep` yields the sweep of
 * an arc that leaves a point tangent to a given direction, and
 * `polylineTrailingTangent` reads the outgoing tangent of a partly-drawn path.
 * Plus the creation helpers threading per-segment sweeps into real arc edges /
 * wall baseline arcs on finalize.
 */
import { describe, it, expect } from 'vitest';
import {
  tangentArcSweep,
  polylineTrailingTangent,
  arcFromChord,
  arcTangentAt,
  isArc,
  emptyModel,
  createOpenPathProfile,
  createPolygonProfile,
  createWall,
  profileEdges,
  LEVEL_0_ID,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';

describe('tangentArcSweep', () => {
  it('is 0 when the endpoint lies straight ahead', () => {
    expect(tangentArcSweep([1, 0], [0, 0], [5, 0])).toBeCloseTo(0, 9);
  });

  it('produces an arc whose start tangent matches the input (defining property)', () => {
    const tangent: Vec2 = [1, 0];
    const start: Vec2 = [0, 0];
    const end: Vec2 = [1, 1]; // chord 45° CCW of the tangent → a left-curving arc
    const sweep = tangentArcSweep(tangent, start, end);
    expect(sweep).toBeGreaterThan(0); // left turn = CCW = positive
    const g = arcFromChord(start, end, sweep)!;
    const t0 = arcTangentAt(g, 0);
    expect(t0[0]).toBeCloseTo(1, 6);
    expect(t0[1]).toBeCloseTo(0, 6);
  });

  it('signs the sweep by turn direction (right turn = negative)', () => {
    expect(tangentArcSweep([1, 0], [0, 0], [1, -1])).toBeLessThan(0);
  });
});

describe('polylineTrailingTangent', () => {
  it('is null for a single point (no trailing segment)', () => {
    expect(polylineTrailingTangent([[0, 0]], [])).toBeNull();
  });

  it('returns the chord direction after a straight segment', () => {
    const t = polylineTrailingTangent([[0, 0], [10, 0]], [])!;
    expect(t[0]).toBeCloseTo(1, 9);
    expect(t[1]).toBeCloseTo(0, 9);
  });

  it('returns the arc end tangent after a curved segment', () => {
    const pts: Vec2[] = [[0, 0], [1, 1]];
    const sweep = Math.PI / 2;
    const t = polylineTrailingTangent(pts, [sweep])!;
    const g = arcFromChord(pts[0], pts[1], sweep)!;
    const expected = arcTangentAt(g, 1);
    expect(t[0]).toBeCloseTo(expected[0], 9);
    expect(t[1]).toBeCloseTo(expected[1], 9);
  });
});

describe('creation helpers thread per-segment sweeps', () => {
  it('createOpenPathProfile applies sweeps to the matching edges only', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(
      m,
      [[0, 0], [1000, 0], [1000, 1000]],
      'p',
      LEVEL_0_ID,
      undefined,
      false,
      [0, Math.PI / 3],
    );
    const edges = profileEdges(m, pid);
    expect(isArc(edges[0].sweep)).toBe(false); // straight
    expect(edges[1].sweep).toBeCloseTo(Math.PI / 3, 9);
  });

  it('createPolygonProfile applies a sweep to the first edge', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'r', undefined, [Math.PI / 6, 0, 0]);
    expect(profileEdges(m, pid)[0].sweep).toBeCloseTo(Math.PI / 6, 9);
  });

  it('createWall packs sweeps into baselineArcs (arc segments only)', () => {
    const m = emptyModel();
    const wid = createWall(m, [[0, 0], [1000, 0], [2000, 0]], 'w', {
      levelId: LEVEL_0_ID,
      sweeps: [0, Math.PI / 2],
    });
    expect(m.walls[wid].baselineArcs).toEqual([{ segment: 1, sweep: Math.PI / 2 }]);
  });

  it('a wall with no arc sweeps carries no baselineArcs', () => {
    const m = emptyModel();
    const wid = createWall(m, [[0, 0], [1000, 0]], 'w', { levelId: LEVEL_0_ID, sweeps: [0] });
    expect(m.walls[wid].baselineArcs).toBeUndefined();
  });
});
