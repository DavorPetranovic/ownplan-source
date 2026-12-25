/**
 * Curved geometry Phase B — corner fillets.
 *
 * Verifies the pure tangent-arc math (`filletArc`) and the model splice
 * (`filletProfileVertex`): tangency (C1 continuity with both neighbours),
 * correct radius and sweep sign, exact area removal via the arc-segment
 * correction, and the rejection cases (collinear, radius too large, an
 * already-curved neighbour, a non-corner vertex).
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createOpenPathProfile,
  filletProfileVertex,
  filletArc,
  profileEdges,
  profileSignedArea,
  arcFromChord,
  arcTangentAt,
  type SceneModel,
  type Id,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';

/** Unit direction from a→b. */
const dir = (a: Vec2, b: Vec2): Vec2 => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const L = Math.hypot(dx, dy);
  return [dx / L, dy / L];
};
const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];

/** A CCW 1000×1000 square from the origin. Corner (0,0) is index-0's start. */
const square = (): { m: SceneModel; profileId: Id } => {
  const m = emptyModel();
  const profileId = createPolygonProfile(
    m,
    [
      [0, 0],
      [1000, 0],
      [1000, 1000],
      [0, 1000],
    ],
    'sq',
  );
  return { m, profileId };
};

describe('filletArc (pure)', () => {
  it('rounds a 90° corner: tangent points at distance r, 90° arc of radius r', () => {
    // Corner at origin between edges going to (0,1000) and (1000,0): a right angle.
    const res = filletArc([0, 1000], [0, 0], [1000, 0], 200);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { t1, t2, sweep } = res.arc;
    // θ = 90° → d = r / tan(45°) = r.
    expect(t1[0]).toBeCloseTo(0, 6);
    expect(t1[1]).toBeCloseTo(200, 6);
    expect(t2[0]).toBeCloseTo(200, 6);
    expect(t2[1]).toBeCloseTo(0, 6);
    // A quarter turn.
    expect(Math.abs(sweep)).toBeCloseTo(Math.PI / 2, 6);
    const g = arcFromChord(t1, t2, sweep)!;
    expect(g.radius).toBeCloseTo(200, 6);
    // Centre is at (200, 200) — r in along each edge.
    expect(g.center[0]).toBeCloseTo(200, 6);
    expect(g.center[1]).toBeCloseTo(200, 6);
  });

  it('is tangent to both neighbours (C1 continuity)', () => {
    const prev: Vec2 = [0, 1000];
    const corner: Vec2 = [0, 0];
    const next: Vec2 = [1000, 0];
    const res = filletArc(prev, corner, next, 200);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { t1, t2, sweep } = res.arc;
    const g = arcFromChord(t1, t2, sweep)!;
    // Travel direction along the incoming edge (prev→t1) matches the arc's
    // tangent at its start; likewise outgoing (t2→next) at the arc's end.
    const inDir = dir(prev, t1);
    const outDir = dir(t2, next);
    expect(cross(inDir, arcTangentAt(g, 0))).toBeCloseTo(0, 6);
    expect(cross(outDir, arcTangentAt(g, 1))).toBeCloseTo(0, 6);
  });

  it('rejects a collinear (straight-through) corner', () => {
    const res = filletArc([0, 0], [500, 0], [1000, 0], 100);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('not-corner');
  });

  it('rejects a radius that would over-trim a neighbour', () => {
    // 90° corner, edges 1000 long → d = r must stay < 1000.
    const res = filletArc([0, 1000], [0, 0], [1000, 0], 1500);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('radius-too-large');
  });

  it('rejects a non-positive radius', () => {
    const res = filletArc([0, 1000], [0, 0], [1000, 0], 0);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('degenerate');
  });
});

describe('filletProfileVertex (model splice)', () => {
  it('inserts one arc edge and trims both neighbours', () => {
    const { m, profileId } = square();
    const before = m.profiles[profileId].edgeIds.length;
    const r = 150;
    const out = filletProfileVertex(m, profileId, [0, 0], r);
    expect(out.ok).toBe(true);
    expect(m.profiles[profileId].edgeIds.length).toBe(before + 1);

    const arc = m.edges[out.arcEdgeId!];
    expect(arc.sweep).toBeDefined();
    const g = arcFromChord(arc.start, arc.end, arc.sweep!)!;
    expect(g.radius).toBeCloseTo(r, 6);

    // The arc sits between the two trimmed edges, sharing their new ends.
    const edges = profileEdges(m, profileId);
    const idx = edges.findIndex((e) => e.id === arc.id);
    const prev = edges[(idx - 1 + edges.length) % edges.length];
    const next = edges[(idx + 1) % edges.length];
    expect(prev.end[0]).toBeCloseTo(arc.start[0], 6);
    expect(prev.end[1]).toBeCloseTo(arc.start[1], 6);
    expect(next.start[0]).toBeCloseTo(arc.end[0], 6);
    expect(next.start[1]).toBeCloseTo(arc.end[1], 6);
  });

  it('removes exactly the corner area (r²·(1 − π/4)) — exact, via the segment correction', () => {
    const { m, profileId } = square();
    const areaBefore = profileSignedArea(m, profileId);
    expect(areaBefore).toBeCloseTo(1_000_000, 6);
    const r = 200;
    filletProfileVertex(m, profileId, [0, 0], r);
    const areaAfter = profileSignedArea(m, profileId);
    const removed = r * r * (1 - Math.PI / 4);
    expect(areaAfter).toBeCloseTo(1_000_000 - removed, 4);
  });

  it('rounds the wrap corner of a closed profile', () => {
    const { m, profileId } = square();
    // Vertex (0,0) is shared by the last edge (…→0,0) and the first (0,0→…):
    // the wrap corner. It rounds like any other.
    const out = filletProfileVertex(m, profileId, [0, 0], 100);
    expect(out.ok).toBe(true);
  });

  it('rejects a vertex that is not a corner', () => {
    const { m, profileId } = square();
    const out = filletProfileVertex(m, profileId, [500, 500], 100);
    expect(out.ok).toBe(false);
    expect(out.reason).toBe('not-found');
  });

  it('rejects filleting into an already-curved neighbour', () => {
    const { m, profileId } = square();
    // Make the first edge (0,0)→(1000,0) an arc, then try to fillet at (1000,0).
    m.edges[m.profiles[profileId].edgeIds[0]].sweep = Math.PI / 3;
    const out = filletProfileVertex(m, profileId, [1000, 0], 100);
    expect(out.ok).toBe(false);
    expect(out.reason).toBe('straight-required');
  });

  it('does not treat the free ends of an open path as corners', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(
      m,
      [
        [0, 0],
        [1000, 0],
        [1000, 1000],
      ],
      'path',
    );
    // The middle vertex (1000,0) is a real corner; the free ends are not.
    expect(filletProfileVertex(m, pid, [0, 0], 100).ok).toBe(false);
    expect(filletProfileVertex(m, pid, [1000, 1000], 100).ok).toBe(false);
    expect(filletProfileVertex(m, pid, [1000, 0], 100).ok).toBe(true);
  });
});
