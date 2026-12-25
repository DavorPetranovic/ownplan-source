/**
 * Curved geometry Phase B — corner healing for line–arc / arc–arc joints.
 *
 * The intersection primitives (line/circle, circle/circle, re-span on a circle)
 * and the healed joint: when a straight edge next to an arc drifts, the corner
 * reconnects on the arc's circle and the arc keeps its exact radius/centre —
 * only its sweep re-spans.
 */
import { describe, it, expect } from 'vitest';
import {
  lineCircleIntersections,
  circleCircleIntersections,
  sweepOnCircle,
  arcFromChord,
  emptyModel,
  createOpenPathProfile,
  healCornersForEdge,
  LEVEL_0_ID,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';

describe('intersection primitives', () => {
  it('line/circle: a diameter line gives both ends', () => {
    const pts = lineCircleIntersections([0, 0], [1, 0], [0, 0], 5);
    const xs = pts.map((p) => p[0]).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(-5, 9);
    expect(xs[1]).toBeCloseTo(5, 9);
  });

  it('line/circle: a miss returns nothing, a tangent returns one', () => {
    expect(lineCircleIntersections([0, 10], [1, 0], [0, 0], 5)).toHaveLength(0);
    expect(lineCircleIntersections([0, 5], [1, 0], [0, 0], 5)).toHaveLength(1);
  });

  it('circle/circle: two unit circles meet at the expected pair', () => {
    const pts = circleCircleIntersections([0, 0], 1, [1, 0], 1);
    expect(pts).toHaveLength(2);
    for (const p of pts) {
      expect(p[0]).toBeCloseTo(0.5, 9);
      expect(Math.abs(p[1])).toBeCloseTo(Math.sqrt(0.75), 9);
    }
    // Separate / contained circles: no intersection.
    expect(circleCircleIntersections([0, 0], 1, [5, 0], 1)).toHaveLength(0);
    expect(circleCircleIntersections([0, 0], 5, [0, 0], 1)).toHaveLength(0);
  });

  it('sweepOnCircle re-spans preserving the rotation sign', () => {
    expect(sweepOnCircle([0, 0], [1, 0], [0, 1], +1)).toBeCloseTo(Math.PI / 2, 9);
    expect(sweepOnCircle([0, 0], [1, 0], [0, 1], -1)).toBeCloseTo(-3 * Math.PI / 2, 9);
  });
});

describe('healCornersForEdge — line–arc joint', () => {
  it('reconnects a drifted straight edge onto the arc, keeping the arc circle exact', () => {
    const m = emptyModel();
    // edge0: straight A→V; edge1: quarter-ish arc V→B (centre (500,500), r≈707).
    const pid = createOpenPathProfile(
      m,
      [[0, 0], [1000, 0], [1000, 1000]],
      'p',
      LEVEL_0_ID,
      undefined,
      false,
      [0, Math.PI / 2],
    );
    const [e0, e1] = m.profiles[pid].edgeIds;
    const arcBefore = arcFromChord(m.edges[e1].start, m.edges[e1].end, m.edges[e1].sweep!)!;

    // Drift the straight edge up by 50 (as an offset move would), breaking the corner.
    m.edges[e0].start = [0, 50];
    m.edges[e0].end = [1000, 50];

    healCornersForEdge(m, m.edges, e0);

    // The two edges share the healed corner again.
    const corner = m.edges[e0].end as Vec2;
    expect(m.edges[e1].start[0]).toBeCloseTo(corner[0], 6);
    expect(m.edges[e1].start[1]).toBeCloseTo(corner[1], 6);
    // The corner lies on the arc's original circle, and the drift is small so it
    // takes the near solution (x > 1000), not the far one.
    expect(corner[1]).toBeCloseTo(50, 6);
    expect(corner[0]).toBeGreaterThan(1000);
    expect(Math.hypot(corner[0] - 500, corner[1] - 500)).toBeCloseTo(707.10678, 3);

    // The arc keeps its exact centre + radius; only its sweep re-spanned.
    const arcAfter = arcFromChord(m.edges[e1].start, m.edges[e1].end, m.edges[e1].sweep!)!;
    expect(arcAfter.center[0]).toBeCloseTo(arcBefore.center[0], 4);
    expect(arcAfter.center[1]).toBeCloseTo(arcBefore.center[1], 4);
    expect(arcAfter.radius).toBeCloseTo(arcBefore.radius, 4);
    expect(Math.sign(arcAfter.sweep)).toBe(Math.sign(arcBefore.sweep));
  });
});

describe('healCornersForEdge — recovers a degenerate (zero-length) neighbour', () => {
  it('snaps a collapsed edge onto its healthy neighbour, touching only the shared endpoint', () => {
    const m = emptyModel();
    // e0: horizontal A→V; e1: vertical V→B (the one healCornersForEdge is
    // called for, mirroring the solver calling it on the edge a link just moved).
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'p');
    const [e0, e1] = m.profiles[pid].edgeIds;

    // Collapse e0 to a single point OFF e1's line — as a driven edge passing
    // through an invalid value (e.g. a link distance of 0) can leave a
    // neighbouring edge (dev-note bug, 2026-07-14).
    m.edges[e0].start = [500, 999];
    m.edges[e0].end = [500, 999];

    healCornersForEdge(m, m.edges, e1);

    // e0's shared endpoint (its 'end', per the e0→e1 joint) snapped onto e1's
    // line — the healthy edge is authoritative.
    expect(m.edges[e0].end[0]).toBeCloseTo(1000, 6);
    expect(m.edges[e0].end[1]).toBeCloseTo(999, 6);
    // e0's OTHER endpoint ('start') is untouched — only the joint's own field moves.
    expect(m.edges[e0].start).toEqual([500, 999]);
    // e0 is no longer degenerate.
    const len = Math.hypot(m.edges[e0].end[0] - m.edges[e0].start[0], m.edges[e0].end[1] - m.edges[e0].start[1]);
    expect(len).toBeGreaterThan(1);
    // The healthy edge (e1) is never touched by this recovery.
    expect(m.edges[e1].start).toEqual([1000, 0]);
    expect(m.edges[e1].end).toEqual([1000, 1000]);
  });

  it('leaves both edges alone when both sides of a joint are degenerate', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'p');
    const [e0, e1] = m.profiles[pid].edgeIds;
    m.edges[e0].start = [500, 999];
    m.edges[e0].end = [500, 999];
    m.edges[e1].start = [7, 7];
    m.edges[e1].end = [7, 7];

    healCornersForEdge(m, m.edges, e1);

    // Neither side has a support to anchor to — both stay exactly as-is.
    expect(m.edges[e0].start).toEqual([500, 999]);
    expect(m.edges[e0].end).toEqual([500, 999]);
    expect(m.edges[e1].start).toEqual([7, 7]);
    expect(m.edges[e1].end).toEqual([7, 7]);
  });
});
