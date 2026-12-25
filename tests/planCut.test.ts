/**
 * Plan cut (v73): view range, horizontal cut, below-cut clipping, and
 * clipping 2D results to plan regions.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  extrudeOutline,
  createPolygonProfile,
  createRevolve,
  revolveSectionMeshes,
  levelViewRange,
  planRangeAreas,
  planCutMesh,
  clipMeshToViewRange,
  clipCutRegionsToArea,
  clipSegmentsToArea,
  meshZRange,
  DEFAULT_PLAN_CUT_HEIGHT,
  LEVEL_0_ID,
  type PlanRangeArea,
} from '../src/core/index';

const box = (x0: number, y0: number, x1: number, y1: number, z: number, h: number) =>
  extrudeOutline([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], [], z, h)!;

const area = (loop: [number, number][]) => Math.abs(loop.reduce((a, p, i) => {
  const q = loop[(i + 1) % loop.length];
  return a + p[0] * q[1] - q[0] * p[1];
}, 0) / 2);

describe('view range', () => {
  it('defaults to the level elevation + 1200, projecting down to the level', () => {
    const m = emptyModel();
    const r = levelViewRange(m, LEVEL_0_ID);
    expect(r.cutZ).toBe(m.levels[LEVEL_0_ID].elevation + DEFAULT_PLAN_CUT_HEIGHT);
    expect(r.bottomZ).toBe(m.levels[LEVEL_0_ID].elevation);
  });

  it('reads the level cut height and view depth', () => {
    const m = emptyModel();
    m.levels[LEVEL_0_ID] = { ...m.levels[LEVEL_0_ID], elevation: 3000, cutHeight: 900, viewDepth: 500 };
    expect(levelViewRange(m, LEVEL_0_ID)).toMatchObject({ cutZ: 3900, bottomZ: 2500 });
  });

  it('a plan region makes its own area; the level area excludes it', () => {
    const m = emptyModel();
    const outline: [number, number][] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]];
    m.planRegions = { r1: { id: 'r1', levelId: LEVEL_0_ID, outline, cutHeight: 2500 } };
    const areas = planRangeAreas(m, LEVEL_0_ID);
    expect(areas).toHaveLength(2);
    expect(areas[0].outside).toEqual([outline]);
    expect(areas[1].inside).toEqual(outline);
    expect(areas[1].range.cutZ).toBe(m.levels[LEVEL_0_ID].elevation + 2500);
  });
});

describe('planCutMesh', () => {
  it('cuts a wall-like box crossing the cut to its plan rectangle', () => {
    const cut = planCutMesh(box(0, 0, 3000, 200, 0, 2700), 1200);
    expect(cut.regions).toHaveLength(1);
    expect(area(cut.regions[0].outer)).toBeCloseTo(3000 * 200, 0);
    expect(cut.regions[0].holes).toHaveLength(0);
  });

  it('is empty for a body wholly below or above the cut', () => {
    expect(planCutMesh(box(0, 0, 500, 500, 0, 750), 1200).regions).toHaveLength(0); // a table
    expect(planCutMesh(box(0, 0, 500, 500, 2100, 300), 1200).regions).toHaveLength(0); // a beam
  });

  it('keeps holes: a box with a hole cuts to an outer + a hole', () => {
    const mesh = extrudeOutline(
      [[0, 0], [1000, 0], [1000, 1000], [0, 1000]],
      [[[300, 300], [700, 300], [700, 700], [300, 700]]],
      0,
      2000,
    )!;
    const cut = planCutMesh(mesh, 1200);
    expect(cut.regions).toHaveLength(1);
    expect(cut.regions[0].holes).toHaveLength(1);
  });

  it('cuts an upright revolve (tree trunk) to a disc at the cut height', () => {
    const m = emptyModel();
    const trunk = createPolygonProfile(m, [[0, 0], [100, 0], [100, 2000], [0, 2000]], 'trunk');
    const id = createRevolve(m, [{ profileId: trunk }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true });
    const mesh = revolveSectionMeshes(m, m.revolves[id])[0].mesh;
    const zr = meshZRange(mesh)!;
    const cut = planCutMesh(mesh, (zr.min + zr.max) / 2);
    expect(cut.regions.length).toBeGreaterThanOrEqual(1);
    const a = area(cut.regions[0].outer as [number, number][]);
    expect(a).toBeGreaterThan(Math.PI * 100 * 100 * 0.9);
    expect(a).toBeLessThan(Math.PI * 100 * 100 * 1.05);
  });
});

describe('clipMeshToViewRange', () => {
  it('returns the same mesh when it lies wholly in the range (stable cache key)', () => {
    const mesh = box(0, 0, 500, 500, 0, 750);
    expect(clipMeshToViewRange(mesh, { cutZ: 1200, bottomZ: 0 })).toBe(mesh);
  });

  it('drops a body wholly above the cut', () => {
    expect(clipMeshToViewRange(box(0, 0, 500, 500, 2100, 300), { cutZ: 1200, bottomZ: 0 })).toBeNull();
  });

  it('clips a body crossing the cut to below it', () => {
    const clipped = clipMeshToViewRange(box(0, 0, 500, 500, 0, 2700), { cutZ: 1200, bottomZ: 0 })!;
    const zr = meshZRange(clipped)!;
    expect(zr.max).toBeCloseTo(1200, 3);
    expect(zr.min).toBeCloseTo(0, 3);
  });
});

describe('clipping to plan range areas', () => {
  const region: [number, number][] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]];
  const inside: PlanRangeArea = { id: 'r', range: { cutZ: 0, bottomZ: 0, topZ: 0 }, inside: region, outside: [] };
  const outside: PlanRangeArea = { id: 'level', range: { cutZ: 0, bottomZ: 0, topZ: 0 }, outside: [region] };

  it('splits a poché region at a plan region edge', () => {
    const regions = [{ outer: [[-500, 0], [500, 0], [500, 200], [-500, 200]] as [number, number][], holes: [] }];
    const a = clipCutRegionsToArea(regions, inside);
    const b = clipCutRegionsToArea(regions, outside);
    expect(area(a[0].outer as [number, number][])).toBeCloseTo(500 * 200, 3);
    expect(area(b[0].outer as [number, number][])).toBeCloseTo(500 * 200, 3);
  });

  it('splits a segment at a plan region edge', () => {
    const segs = Float32Array.from([-500, 500, 500, 500]);
    const a = clipSegmentsToArea(segs, inside);
    const b = clipSegmentsToArea(segs, outside);
    expect(Array.from(a)).toEqual([0, 500, 500, 500]);
    expect(Array.from(b)).toEqual([-500, 500, 0, 500]);
  });
});
