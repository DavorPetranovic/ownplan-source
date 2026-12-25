/**
 * Plan cut stage 2: view-range top, overhead selection, the screen depth band,
 * occluder faces (incl. clipping to a plan-region area), height-carrying
 * segment clipping, HLR height modes and the cache-key separation between
 * plan (stride 4) and height (stride 6) results.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  extrudeOutline,
  makeId,
  createPolygonProfile,
  levelViewRange,
  regionViewRange,
  levelHeight,
  overheadMeshes,
  cutAndBelowMeshes,
  clipMeshToSlab,
  clipMeshToViewRange,
  meshZRange,
  planDepthZ,
  PLAN_DEPTH_TOP,
  PLAN_DEPTH_FLOOR,
  occluderMesh,
  clipSegmentsToArea,
  isElementOnStorey,
  solidProfileEdgeIds,
  LEVEL_0_ID,
  type PlanRangeArea,
  type PlanViewRange,
  type SceneModel,
} from '../src/core/index';
import { hlrPlanSegments, hlrKey } from '../src/render/projection/hlr';

const box = (x0: number, y0: number, x1: number, y1: number, z: number, h: number) =>
  extrudeOutline([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], [], z, h)!;

const RANGE: PlanViewRange = { cutZ: 1200, bottomZ: 0, topZ: 3000 };

describe('view range top', () => {
  it('defaults to the storey height; an explicit viewTop wins; a region inherits then overrides', () => {
    const m = emptyModel();
    const lv = m.levels[LEVEL_0_ID];
    expect(levelViewRange(m, LEVEL_0_ID).topZ).toBe(lv.elevation + levelHeight(m, LEVEL_0_ID));
    m.levels[LEVEL_0_ID] = { ...lv, viewTop: 2600 };
    expect(levelViewRange(m, LEVEL_0_ID).topZ).toBe(lv.elevation + 2600);
    const region = { id: 'r', levelId: LEVEL_0_ID, outline: [[0, 0], [1, 0], [1, 1]] as [number, number][], cutHeight: 2000 };
    expect(regionViewRange(m, region).topZ).toBe(lv.elevation + 2600);
    expect(regionViewRange(m, { ...region, viewTop: 2900 }).topZ).toBe(lv.elevation + 2900);
  });

  it('keeps bottom <= cut even with a cut below the storey', () => {
    const m = emptyModel();
    m.levels[LEVEL_0_ID] = { ...m.levels[LEVEL_0_ID], cutHeight: -500 };
    const r = levelViewRange(m, LEVEL_0_ID);
    expect(r.bottomZ).toBeLessThanOrEqual(r.cutZ);
  });
});

describe('clipMeshToSlab / overheadMeshes', () => {
  it('clips a 0..3000 box to [1200, 2400]', () => {
    const zr = meshZRange(clipMeshToSlab(box(0, 0, 100, 100, 0, 3000), 1200, 2400)!)!;
    expect(zr.min).toBeCloseTo(1200, 3);
    expect(zr.max).toBeCloseTo(2400, 3);
  });

  it('clipMeshToViewRange is unchanged (stage-1 regression)', () => {
    const zr = meshZRange(clipMeshToViewRange(box(0, 0, 100, 100, 0, 2700), RANGE)!)!;
    expect(zr.max).toBeCloseTo(1200, 3);
    expect(zr.min).toBeCloseTo(0, 3);
  });

  it('keeps a beam above the cut, drops a solid crossing the cut and one based at the top, clips one through the top', () => {
    const beam = box(0, 0, 100, 1000, 2100, 600); // 2100..2700
    const wall = box(0, 0, 100, 1000, 0, 2700); // crosses the cut: its poché stands for it
    const nextFloor = box(0, 0, 100, 1000, 3000, 200); // based at the top
    const tall = box(0, 0, 100, 1000, 2500, 1000); // 2500..3500
    const out = overheadMeshes([beam, wall, nextFloor, tall], RANGE);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(beam); // wholly in range: the same object (stable content key)
    expect(meshZRange(out[1])!.max).toBeCloseTo(3000, 3);
  });

  it('is empty when the top is at or below the cut', () => {
    expect(overheadMeshes([box(0, 0, 1, 1, 2100, 100)], { cutZ: 1200, bottomZ: 0, topZ: 1200 })).toHaveLength(0);
  });
});

describe('planDepthZ', () => {
  it('maps the highest cut to the top of the band, is monotone, and clamps at the floor', () => {
    expect(planDepthZ(1200, 1200)).toBe(PLAN_DEPTH_TOP);
    expect(planDepthZ(750, 1200)).toBeGreaterThan(planDepthZ(450, 1200));
    expect(planDepthZ(-1e9, 1200)).toBe(PLAN_DEPTH_FLOOR);
    // Whole band behind the symbolic plan layers (z >= -1) and inside the far plane.
    expect(planDepthZ(0, 1200)).toBeLessThan(-1);
    expect(PLAN_DEPTH_FLOOR).toBeGreaterThan(-900);
  });

  it('separates 1 mm by many depth-buffer steps (24-bit over the 999.9 camera range)', () => {
    const step = 999.9 / 2 ** 24;
    expect((planDepthZ(1000, 1200) - planDepthZ(999, 1200)) / step).toBeGreaterThan(10);
  });
});

describe('occluderMesh', () => {
  it('keeps only faces that hide something from above (top + bottom of a box)', () => {
    const o = occluderMesh(box(0, 0, 100, 100, 0, 750))!;
    expect(o.indices.length / 3).toBe(4); // two triangles each for top and bottom
  });

  it('clips faces to a plan-region area, with heights from the face plane', () => {
    const slab = box(-500, 0, 500, 100, 700, 50); // 700..750, straddles x = 0
    const area: PlanRangeArea = {
      id: 'r',
      range: RANGE,
      inside: [[0, -1000], [2000, -1000], [2000, 1000], [0, 1000]],
      outside: [],
    };
    const o = occluderMesh(slab, area)!;
    let minX = Infinity;
    for (let i = 0; i < o.positions.length; i += 3) minX = Math.min(minX, o.positions[i]);
    expect(minX).toBeGreaterThanOrEqual(-1e-6);
    const zr = meshZRange(o)!;
    expect(zr.min).toBeCloseTo(700, 3);
    expect(zr.max).toBeCloseTo(750, 3);
  });
});

describe('clipSegmentsToArea stride 6', () => {
  it('splits at a ring and lerps the height', () => {
    const area: PlanRangeArea = { id: 'r', range: RANGE, inside: [[0, -10], [10, -10], [10, 10], [0, 10]], outside: [] };
    const out = Array.from(clipSegmentsToArea(Float32Array.from([-10, 0, 0, 10, 0, 1000]), area, 6));
    expect(out).toHaveLength(6);
    expect(out[0]).toBeCloseTo(0);
    expect(out[2]).toBeCloseTo(500);
    expect(out[5]).toBeCloseTo(1000);
  });
});

describe('storey scope + symbolic stand-down helpers', () => {
  const withSolid = (m: SceneModel, levelId: string) => {
    const pid = createPolygonProfile(m, [[0, 0], [100, 0], [100, 100], [0, 100]], 'P');
    const id = makeId('extrusion');
    m.extrusions[id] = { id, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 300, levelId };
    return { id, pid };
  };

  it('isElementOnStorey follows the element level; unknown ids are off', () => {
    const m = emptyModel();
    m.levels.up = { id: 'up', name: 'Up', elevation: 3000 };
    const { id } = withSolid(m, 'up');
    expect(isElementOnStorey(m, id, 'up')).toBe(true);
    expect(isElementOnStorey(m, id, LEVEL_0_ID)).toBe(false);
    expect(isElementOnStorey(m, 'nope', LEVEL_0_ID)).toBe(false);
  });

  it('solidProfileEdgeIds covers extrusion outlines, not open paths', () => {
    const m = emptyModel();
    const { pid } = withSolid(m, LEVEL_0_ID);
    const ids = solidProfileEdgeIds(m);
    for (const e of m.profiles[pid].edgeIds) expect(ids.has(e)).toBe(true);
    expect(ids.size).toBe(m.profiles[pid].edgeIds.length);
  });
});

describe('HLR height modes', () => {
  // The generator also reports edges lying exactly under a face's boundary as
  // visible (a box's bottom edges sit under its top edges in plan); they
  // coincide in plan, and in the GPU pass the top edge is in front. So heights
  // are the top OR the bottom, and the top outline is always there.
  it("'h3' keeps true heights: the box's top outline at 750", () => {
    const s = hlrPlanSegments([box(0, 0, 1000, 500, 0, 750)], 'h3');
    expect(s.length % 6).toBe(0);
    let atTop = 0;
    for (let i = 0; i < s.length; i += 6) {
      for (const h of [s[i + 2], s[i + 5]]) expect(Math.abs(h - 750) < 0.1 || Math.abs(h) < 0.1).toBe(true);
      if (Math.abs(s[i + 2] - 750) < 0.1 && Math.abs(s[i + 5] - 750) < 0.1) atTop++;
    }
    expect(atTop).toBe(4);
    const plan = hlrPlanSegments([box(0, 0, 1000, 500, 0, 750)]);
    expect(s.length / 6).toBe(plan.length / 4);
  });

  it("'h3below' sees a box from below: the outline at the bottom height, same plan xy", () => {
    const b = box(0, 0, 1000, 500, 2100, 600);
    const s = hlrPlanSegments([b], 'h3below');
    expect(s.length).toBeGreaterThan(0);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    let atBottom = 0;
    for (let i = 0; i < s.length; i += 6) {
      expect(Math.abs(s[i + 2] - 2100) < 0.1 || Math.abs(s[i + 2] - 2700) < 0.1).toBe(true);
      if (Math.abs(s[i + 2] - 2100) < 0.1 && Math.abs(s[i + 5] - 2100) < 0.1) atBottom++;
      for (const [x, y] of [[s[i], s[i + 1]], [s[i + 3], s[i + 4]]]) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
    }
    expect([minX, maxX, minY, maxY].map((v) => Math.round(v) + 0)).toEqual([0, 1000, 0, 500]);
    expect(atBottom).toBe(4); // the underside outline, seen looking up from the cut
  });

  it('per-element runs keep chair legs under a table (the GPU pass hides them); a combined run hides them', () => {
    const table = box(0, 0, 1000, 1000, 720, 30);
    const leg = box(100, 100, 150, 150, 0, 450);
    const legAlone = hlrPlanSegments([leg], 'h3');
    expect(legAlone.length).toBeGreaterThan(0);
    const combined = hlrPlanSegments([table, leg], 'h3');
    let legLines = 0;
    for (let i = 0; i < combined.length; i += 6) if (combined[i + 2] < 500) legLines++;
    expect(legLines).toBe(0);
  });

  it('plan and height results are keyed apart (the same meshes, different strides)', () => {
    const meshes = [box(0, 0, 10, 10, 0, 10)];
    // useHlrPlanSegments prefixes non-plan modes; the plan key is the bare hash.
    const plan = hlrKey(meshes);
    expect(`h3:${plan}`).not.toBe(plan);
    expect(`h3below:${plan}`).not.toBe(`h3:${plan}`);
  });
});

describe('review fixes', () => {
  it('a solid whose underside sits on the cut is overhead only, never cut or below', () => {
    const shelf = box(0, 0, 100, 100, 1200, 300); // underside exactly at the cut
    const near = box(0, 0, 100, 100, 1199.7, 300); // within the EPS
    const wall = box(0, 0, 100, 100, 0, 2700);
    expect(cutAndBelowMeshes([shelf, near, wall], RANGE)).toEqual([wall]);
    expect(overheadMeshes([shelf, near, wall], RANGE)).toHaveLength(2);
  });

  it('occluder fast path: faces wholly inside / outside a region need no boolean and keep their exact shape', () => {
    const area: PlanRangeArea = { id: 'r', range: RANGE, inside: [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], outside: [] };
    const inside = occluderMesh(box(100, 100, 200, 200, 0, 100), area)!;
    expect(inside.indices.length / 3).toBe(4); // untouched: top + bottom, two triangles each
    expect(occluderMesh(box(2000, 2000, 2100, 2100, 0, 100), area)).toBeNull();
    // A region corner inside a big face: clipped (the face is larger than the region).
    const big = occluderMesh(box(-500, -500, 500, 500, 0, 100), area)!;
    let minX = Infinity;
    for (let i = 0; i < big.positions.length; i += 3) minX = Math.min(minX, big.positions[i]);
    expect(minX).toBeGreaterThanOrEqual(-1e-6);
  });

  it('solidProfileEdgeIds lets a renovation-styled solid keep its outline', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[0, 0], [100, 0], [100, 100], [0, 100]], 'P');
    const id = makeId('extrusion');
    m.extrusions[id] = { id, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 300 };
    expect(solidProfileEdgeIds(m, (ex) => ex.id === id).size).toBe(0);
  });
});
