/**
 * Curved geometry Phase A — arc edges through the model layer.
 *
 * Verifies tessellated profile rings, exact arc-corrected areas, arc-aware
 * projection / point-along / split, extrusion meshing of curved profiles, and
 * marquee/spatial picking that follows the bulge.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  makeId,
  createPolygonProfile,
  profileRing,
  profileVertices,
  profileSignedArea,
  projectPointToEdge,
  pointAlongEdge,
  edgeMidpoint,
  splitEdge,
  edgesInRect,
  entitiesInRect,
  buildExtrusionMesh,
  extrusionAreaMm2,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
} from '@core/index';

const HALF_PI = Math.PI / 2;

/**
 * A CCW unit-square profile (0,0)→(1000,0)→(1000,1000)→(0,1000) whose bottom
 * edge (0,0)→(1000,0) carries `sweep`; the rest stay straight. A positive (CCW)
 * sweep bulges to the right of travel — downward, outside the square.
 */
const squareWithArcEdge = (sweep: number): { m: SceneModel; profileId: Id; arcEdgeId: Id } => {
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
  const arcEdgeId = m.profiles[profileId].edgeIds[0];
  m.edges[arcEdgeId].sweep = sweep;
  return { m, profileId, arcEdgeId };
};

/** A full circle of radius r at (cx, cy): two CCW semicircle edges. */
const circleProfile = (m: SceneModel, cx: number, cy: number, r: number): Id => {
  const pid = createPolygonProfile(
    m,
    [
      [cx - r, cy],
      [cx + r, cy],
    ],
    'circle',
  );
  for (const eid of m.profiles[pid].edgeIds) m.edges[eid].sweep = Math.PI;
  return pid;
};

describe('profileRing', () => {
  it('equals profileVertices for all-straight profiles', () => {
    const { m, profileId } = squareWithArcEdge(0);
    delete m.edges[m.profiles[profileId].edgeIds[0]].sweep;
    expect(profileRing(m, profileId)).toEqual(profileVertices(m, profileId));
  });

  it('expands an arc edge into a tessellated fan (no duplicate corners)', () => {
    const { m, profileId } = squareWithArcEdge(HALF_PI); // bulge below the bottom edge
    const ring = profileRing(m, profileId);
    expect(ring.length).toBeGreaterThan(4);
    // No consecutive duplicates (each edge contributes its start + interior points).
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(1e-9);
    }
    // The fan dips below y=0 by the sagitta of a CW quarter arc.
    const minY = Math.min(...ring.map((p) => p[1]));
    expect(minY).toBeLessThan(-100);
  });
});

describe('profileSignedArea / extrusionAreaMm2', () => {
  it('adds the circular-segment area of a bulging edge exactly', () => {
    const { m, profileId } = squareWithArcEdge(HALF_PI);
    // CCW square (1e6) + outward quarter bulge on the bottom edge.
    // Chord 1000 → r = 1000/(2·sin(π/4)) = 500√2; segment = r²/2·(θ−sinθ).
    const r = 1000 / (2 * Math.sin(Math.PI / 4));
    const segment = (r * r) / 2 * (HALF_PI - Math.sin(HALF_PI));
    expect(profileSignedArea(m, profileId)).toBeCloseTo(1_000_000 + segment, 4);
  });

  it('a two-edge semicircle pair yields the full circle area', () => {
    const m = emptyModel();
    const pid = circleProfile(m, 0, 0, 500);
    expect(profileSignedArea(m, pid)).toBeCloseTo(Math.PI * 500 * 500, 3);
  });

  it('extrusion area subtracts a circular hole exactly', () => {
    const { m, profileId } = squareWithArcEdge(0);
    delete m.edges[m.profiles[profileId].edgeIds[0]].sweep;
    const holeId = circleProfile(m, 500, 500, 200);
    const exId = makeId('ex');
    m.extrusions[exId] = {
      id: exId,
      name: 'ex',
      type: 'extrudeRegion',
      outerProfileId: profileId,
      holeProfileIds: [holeId],
      height: 3000,
      levelId: LEVEL_0_ID,
    };
    expect(extrusionAreaMm2(m, exId)).toBeCloseTo(1_000_000 - Math.PI * 200 * 200, 3);
  });
});

describe('projectPointToEdge / pointAlongEdge on arcs', () => {
  it('projects onto the bulge apex and reports arc-length distances', () => {
    const { m, arcEdgeId } = squareWithArcEdge(HALF_PI);
    const e = m.edges[arcEdgeId];
    const proj = projectPointToEdge(e, [500, -10_000]);
    expect(proj.t).toBeCloseTo(0.5);
    const r = 1000 / (2 * Math.sin(Math.PI / 4));
    expect(proj.length).toBeCloseTo(r * HALF_PI);
    expect(proj.distanceFromStart).toBeCloseTo((r * HALF_PI) / 2);
    // Apex sits below the chord by the sagitta.
    expect(proj.point[1]).toBeCloseTo(-(r - r * Math.cos(Math.PI / 4)));
  });

  it('pointAlongEdge walks the curve, not the chord', () => {
    const { m, arcEdgeId } = squareWithArcEdge(HALF_PI);
    const e = m.edges[arcEdgeId];
    const r = 1000 / (2 * Math.sin(Math.PI / 4));
    const mid = pointAlongEdge(e, (r * HALF_PI) / 2, 'start');
    expect(mid[0]).toBeCloseTo(500);
    expect(mid[1]).toBeCloseTo(-(r - r * Math.cos(Math.PI / 4)));
  });

  it('edgeMidpoint returns the bulge apex for an arc edge', () => {
    const { m, arcEdgeId } = squareWithArcEdge(HALF_PI);
    const mid = edgeMidpoint(m.edges[arcEdgeId]);
    expect(mid[0]).toBeCloseTo(500);
    expect(mid[1]).toBeLessThan(-100);
  });
});

describe('splitEdge on an arc', () => {
  it('splits into two arcs on the same circle with proportional sweeps', () => {
    const { m, arcEdgeId } = squareWithArcEdge(HALF_PI);
    const e = m.edges[arcEdgeId];
    const apex = projectPointToEdge(e, [500, -10_000]).point;
    const res = splitEdge(m, arcEdgeId, apex)!;
    const first = m.edges[res.firstId];
    const second = m.edges[res.secondId];
    expect(first.sweep).toBeCloseTo(HALF_PI / 2);
    expect(second.sweep).toBeCloseTo(HALF_PI / 2);
    // Halves join at the apex and preserve total arc length.
    expect(first.end).toEqual(second.start);
    expect(first.end[0]).toBeCloseTo(apex[0]);
    expect(first.end[1]).toBeCloseTo(apex[1]);
  });
});

describe('picking follows the bulge', () => {
  it('a marquee over only the bulge (not the chord) still catches the edge', () => {
    const { m, arcEdgeId } = squareWithArcEdge(HALF_PI);
    const r = 1000 / (2 * Math.sin(Math.PI / 4));
    const sag = r - r * Math.cos(Math.PI / 4); // ≈ 207mm below the chord
    // Box strictly below y=-50: excludes the chord + all square corners.
    const ids = edgesInRect(m, [400, -sag - 50], [600, -50], null);
    expect(ids).toContain(arcEdgeId);
  });

  it('window mode requires the whole curve inside the box', () => {
    const { m, arcEdgeId } = squareWithArcEdge(HALF_PI);
    // Box covering the chord but not the bulge below: window must NOT select.
    const tight = entitiesInRect(m, [-1, -1], [1001, 1001], 'window', null);
    expect(tight.edgeIds).not.toContain(arcEdgeId);
    // Expanded to include the sagitta: window selects.
    const wide = entitiesInRect(m, [-1, -300], [1001, 1001], 'window', null);
    expect(wide.edgeIds).toContain(arcEdgeId);
  });
});

describe('buildExtrusionMesh with an arc profile', () => {
  it('emits tessellated wall vertices on the arc circle', () => {
    const m = emptyModel();
    const pid = circleProfile(m, 0, 0, 500);
    const exId = makeId('ex');
    m.extrusions[exId] = {
      id: exId,
      name: 'ex',
      type: 'extrudeRegion',
      outerProfileId: pid,
      holeProfileIds: [],
      height: 3000,
      levelId: LEVEL_0_ID,
    };
    const mesh = buildExtrusionMesh(m, m.extrusions[exId])!;
    expect(mesh).not.toBeNull();
    // Every vertex lies on the cylinder r=500 (within the 1mm tessellation tolerance).
    const pos = mesh.positions;
    expect(pos.length / 3).toBeGreaterThan(24); // well beyond a 2-point degenerate ring
    for (let i = 0; i < pos.length; i += 3) {
      expect(Math.hypot(pos[i], pos[i + 1])).toBeCloseTo(500, 0);
    }
  });
});
