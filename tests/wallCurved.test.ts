/**
 * Curved geometry Phase B — curved wall baselines.
 *
 * A wall run with a `baselineArcs` entry curves: the derived band, junction
 * ring, and 3D mesh follow the arc at the correct thickness. Straight walls are
 * byte-identical to before (the tessellation helper returns the baseline
 * unchanged), guarding against regressions in the untouched majority.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  wallBaselinePolyline,
  wallOutline,
  resolvedWallRing,
  buildWallMesh,
  arcFromChord,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';

const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** A single-run wall A→B with `sweep` on its one baseline segment, thickness t. */
const curvedWall = (sweep: number, t = 100): { m: SceneModel; wallId: Id } => {
  const m = emptyModel();
  const wallId = createWall(m, [[0, 0], [1000, 0]], 'W', { levelId: LEVEL_0_ID, thickness: t });
  m.walls[wallId].baselineArcs = [{ segment: 0, sweep }];
  return { m, wallId };
};

describe('wallBaselinePolyline', () => {
  it('returns the baseline unchanged for a straight wall (no regression)', () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [1000, 0], [1000, 500]], 'W', { levelId: LEVEL_0_ID });
    const poly = wallBaselinePolyline(m.walls[wallId]);
    expect(poly).toEqual([[0, 0], [1000, 0], [1000, 500]]);
  });

  it('treats an empty / zero-sweep arc list as straight', () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [1000, 0]], 'W', { levelId: LEVEL_0_ID });
    m.walls[wallId].baselineArcs = [{ segment: 0, sweep: 0 }];
    expect(wallBaselinePolyline(m.walls[wallId])).toEqual([[0, 0], [1000, 0]]);
  });

  it('tessellates a curved segment onto its arc, preserving the endpoints', () => {
    const { m, wallId } = curvedWall(Math.PI); // semicircle, radius 500 about (500,0)
    const poly = wallBaselinePolyline(m.walls[wallId]);
    expect(poly.length).toBeGreaterThan(8); // tessellated, not just the 2 chord ends
    // Endpoints unchanged.
    expect(poly[0]).toEqual([0, 0]);
    expect(poly[poly.length - 1]).toEqual([1000, 0]);
    // Every interior point lies on the radius-500 arc about (500,0).
    for (const p of poly) expect(dist(p, [500, 0])).toBeCloseTo(500, 0);
  });
});

describe('wallOutline (curved)', () => {
  it('offsets both faces to concentric bands at ±thickness/2 along the curve', () => {
    const { m, wallId } = curvedWall(Math.PI, 100); // t=100 → ±50
    const outline = wallOutline(m, m.walls[wallId]);
    expect(outline.length).toBeGreaterThan(8);
    const center: Vec2 = [500, 0];
    const radii = outline.map((p) => dist(p, center));
    const min = Math.min(...radii);
    const max = Math.max(...radii);
    // Inner face ≈ 450, outer face ≈ 550 (small miter overshoot on tessellation).
    expect(min).toBeGreaterThan(447);
    expect(min).toBeLessThan(453);
    expect(max).toBeGreaterThan(547);
    expect(max).toBeLessThan(556);
  });

  it('leaves a straight wall outline at 4 corners (unchanged)', () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [1000, 0]], 'W', { levelId: LEVEL_0_ID });
    expect(wallOutline(m, m.walls[wallId]).length).toBe(4);
  });
});

describe('curved wall body', () => {
  it('junction ring and 3D mesh follow the curve', () => {
    const { m, wallId } = curvedWall(Math.PI, 100);
    const ring = resolvedWallRing(m, wallId);
    expect(ring.length).toBeGreaterThan(8); // curved band, not a 4-corner box
    const mesh = buildWallMesh(m, wallId);
    expect(mesh).not.toBeNull();
    expect(mesh!.positions.length).toBeGreaterThan(0);
    expect(mesh!.indices.length).toBeGreaterThan(0);
  });

  it('bulges the band far past the straight chord (radius ~550)', () => {
    // Sanity: the ring spans well beyond the straight 1000×100 box. A +π sweep
    // bulges to y ≈ −550 (arc centre (500,0), swept CCW through (500,−500)).
    const { m, wallId } = curvedWall(Math.PI, 100);
    const ring = resolvedWallRing(m, wallId);
    const reach = Math.max(...ring.map((p) => Math.abs(p[1])));
    expect(reach).toBeGreaterThan(500);
  });

  it('matches the arc geometry helper (radius 500 about the chord midpoint)', () => {
    const g = arcFromChord([0, 0], [1000, 0], Math.PI)!;
    expect(g.radius).toBeCloseTo(500, 6);
    expect(g.center[0]).toBeCloseTo(500, 6);
    expect(Math.abs(g.center[1])).toBeCloseTo(0, 6);
  });
});
