/**
 * The stair editor's drag draft outside the editor: the plan
 * (src/render/scene2d/stairPlan2d.ts, read by Stairs2D) and the 3D view (the
 * per-stair component of Stairs3D, through `stairWithDraft`) draw the stair
 * with the draft's parameters while a handle is dragged. Also the measure of a
 * drag on screen, the travel of a handle caught by the ghost, and the ghost
 * window (stairEditorLayout.ts). Headless, no canvas.
 */
import { describe, expect, it } from 'vitest';
import {
  basicStairEditor,
  createStair,
  emptyModel,
  patchStairSeed,
  resolveStair,
  stairSite,
  stairWithDraft,
  type SceneModel,
  type StairParams,
} from '../src/core/index';
import { planStair } from '../src/render/scene2d/stairPlan2d';
import { stairBodyKey, stairParts3dIn } from '../src/render/scene3d/stairParts3d';
import { dragTravel, ghostWindowOf, gripCursor } from '../src/ui/stairs/stairEditorLayout';

const RISE = 3_040;

const baseModel = (): SceneModel => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: RISE };
  return m;
};

const withStair = () => {
  const m = baseModel();
  const id = createStair(m, { position: [10_000, 5_000], rotation: 0 })!;
  const stair = m.stairs![id];
  const draftOf = (patch: StairParams) => ({ id, params: patchStairSeed(stair, patch)!.params });
  return { m, id, stair, draftOf };
};

const yExtent = (ring: readonly (readonly number[])[]) => {
  const ys = ring.map((p) => p[1]);
  return Math.max(...ys) - Math.min(...ys);
};
const xExtent = (ring: readonly (readonly number[])[]) => {
  const xs = ring.map((p) => p[0]);
  return Math.max(...xs) - Math.min(...xs);
};

describe('the plan during a stair editor drag', () => {
  it('the plan shows the draft', () => {
    const { m, stair, draftOf } = withStair();
    const stored = resolveStair(m, planStair(stair, null)).plan;
    expect(yExtent(stored.outlines[0])).toBeCloseTo(900, 6);
    expect(xExtent(stored.outlines[0])).toBeCloseTo(4_000, 6);

    const wide = resolveStair(m, planStair(stair, draftOf({ width: 1_400 }))).plan;
    expect(yExtent(wide.outlines[0])).toBeCloseTo(1_400, 6);
    const long = resolveStair(m, planStair(stair, draftOf({ going: 300 }))).plan;
    expect(xExtent(long.outlines[0])).toBeCloseTo(4_800, 6);
    // The nosing lines move with the going.
    expect(long.treads[1][0][0] - long.treads[0][0][0]).toBeCloseTo(300, 6);

    // The stored record is untouched.
    expect(stair.params).toMatchObject({ width: 900, going: 250 });
  });

  it('a draft for another stair, and no draft, draw the stored record itself', () => {
    const { stair, draftOf } = withStair();
    expect(planStair(stair, null)).toBe(stair);
    expect(planStair(stair, { ...draftOf({ width: 1_400 }), id: 'stair_other' })).toBe(stair);
  });

  it('a running Move shifts the drafted stair too', () => {
    const { m, stair, draftOf } = withStair();
    const drawn = planStair(stair, draftOf({ width: 1_400 }), 250, -100);
    expect(drawn.position).toEqual([10_250, 4_900]);
    expect(yExtent(resolveStair(m, drawn).plan.outlines[0])).toBeCloseTo(1_400, 6);
    expect(stair.position).toEqual([10_000, 5_000]);
  });
});

describe('the 3D view during a stair editor drag', () => {
  it('the parts are built from the draft, and the body key changes with it', () => {
    const { m, stair, draftOf } = withStair();
    const site = stairSite(m, stair);
    const stored = stairParts3dIn(site, stairWithDraft(stair, null));
    const drafted = stairWithDraft(stair, draftOf({ width: 1_400 }));
    const wide = stairParts3dIn(site, drafted);

    const ys = (parts: typeof stored) => parts.flatMap((p) => Array.from(p.mesh.positions).filter((_, i) => i % 3 === 1));
    expect(Math.max(...ys(stored)) - Math.min(...ys(stored))).toBeCloseTo(900, 2);
    expect(Math.max(...ys(wide)) - Math.min(...ys(wide))).toBeCloseTo(1_400, 2);
    expect(wide.map((p) => p.part)).toEqual(['concrete', 'tread', 'riser']);

    // The geometry memo of the per-stair component is keyed on this.
    expect(stairBodyKey(drafted, site)).not.toBe(stairBodyKey(stair, site));
    expect(stairBodyKey(stairWithDraft(stair, null), site)).toBe(stairBodyKey(stair, site));
  });

  it('a connection under drag shows in 3D: the foot goes down, the top runs on; the plan stays', () => {
    const { m, stair, draftOf } = withStair();
    const site = stairSite(m, stair);
    const concrete = (parts: ReturnType<typeof stairParts3dIn>) => {
      const p = Array.from(parts.find((x) => x.part === 'concrete')!.mesh.positions);
      const xs = p.filter((_, i) => i % 3 === 0);
      const zs = p.filter((_, i) => i % 3 === 2);
      return { xMax: Math.max(...xs), zMin: Math.min(...zs), zMax: Math.max(...zs) };
    };
    const stored = concrete(stairParts3dIn(site, stairWithDraft(stair, null)));

    // The set-down handle, 75 below the floor.
    const down = stairWithDraft(stair, draftOf({ bottomType: 'recess', bottomDrop: 75 }));
    const foot = concrete(stairParts3dIn(site, down));
    expect(foot.zMin - stored.zMin).toBeCloseTo(-75, 2);
    expect(foot.xMax).toBeCloseTo(stored.xMax, 2);
    // The slab length handle, 600 past the arrival edge (20 of it behind the top riser plate already).
    const on = stairWithDraft(stair, draftOf({ topType: 'slab', topLength: 600 }));
    const top = concrete(stairParts3dIn(site, on));
    expect(top.xMax - stored.xMax).toBeCloseTo(600, 2);
    expect(top.zMin).toBeCloseTo(stored.zMin, 2);
    // The piece's top is on the arrival level, one riser above the top step.
    expect(stored.zMax).toBeLessThan(site.baseZ + RISE - 170);
    expect(top.zMax).toBeCloseTo(site.baseZ + RISE, 2);
    for (const drafted of [down, on]) expect(stairBodyKey(drafted, site)).not.toBe(stairBodyKey(stair, site));

    // The plan symbol does not know the connections.
    const plan = resolveStair(m, planStair(stair, null)).plan;
    expect(resolveStair(m, planStair(stair, draftOf({ bottomType: 'recess', topType: 'slab', topLength: 600 }))).plan).toEqual(plan);
    expect(stair.params).toMatchObject({ bottomType: 'floor', topType: 'edge' });
  });

  it('a part switched off in the draft is gone', () => {
    const { m, stair, draftOf } = withStair();
    const parts = stairParts3dIn(stairSite(m, stair), stairWithDraft(stair, draftOf({ riserOn: false })));
    expect(parts.map((p) => p.part)).toEqual(['concrete', 'tread']);
  });
});

describe('the measure of a handle drag', () => {
  it('is the pointer travel along the handle direction, in millimetres', () => {
    // Plan and section are drawn y (or z) up; the screen runs y down.
    expect(dragTravel([1, 0], 0.1, 30, 12)).toBeCloseTo(300, 9);
    expect(dragTravel([0, 1], 0.1, 5, -20)).toBeCloseTo(200, 9);
    expect(dragTravel([0, -1], 0.4, 0, 8)).toBeCloseTo(20, 9);
    // The waist handle of the default stair: down and to the right on screen.
    const len = Math.hypot(178.8, 250);
    const dir: [number, number] = [178.8 / len, -250 / len];
    expect(dragTravel(dir, 0.1, dir[0] * 10, -dir[1] * 10)).toBeCloseTo(100, 9);
    // Square to the direction nothing is measured; without a scale there is no travel.
    expect(dragTravel(dir, 0.1, -dir[1] * 10, -dir[0] * 10)).toBeCloseTo(0, 9);
    expect(dragTravel([1, 0], 0, 30, 0)).toBe(0);
  });

  it('a snapped travel is taken off the grid, inside the limits; a free one goes on the grid', () => {
    const { m, stair } = withStair();
    const site = stairSite(m, stair);
    const slab = { ...stair.params, topType: 'slab' };
    // What the canvas reports for a handle caught by the ghost: the exact travel, and `exact`.
    expect(basicStairEditor.drag('topThickness', slab, site, -12.7, { exact: true })).toEqual({ topThickness: 187.3 });
    expect(basicStairEditor.drag('topThickness', slab, site, -12.7, { exact: false })).toEqual({ topThickness: 185 });
    expect(basicStairEditor.drag('topThickness', slab, site, -12.7)).toEqual({ topThickness: 185 });
    // Float32 noise of a cut mesh does not show in the value.
    expect(basicStairEditor.drag('topLength', slab, site, 37.299_8, { exact: true })).toEqual({ topLength: 437.3 });
    // A target past the limit ends at the limit: the canvas then shows no snap mark.
    expect(basicStairEditor.drag('topDrop', slab, site, 500, { exact: true }).topDrop).toBeCloseTo(RISE / 17, 6);
    // Handles without a snap ignore the flag.
    expect(basicStairEditor.drag('waist', slab, site, 12.7, { exact: true })).toEqual({ waist: 165 });
  });

  it('the ghost window is the drawing grown: 350 each way along, 450 below, 150 above', () => {
    const { m, stair } = withStair();
    const site = stairSite(m, stair);
    const plain = basicStairEditor.scene(stair.params, site)!.bounds;
    expect(ghostWindowOf(plain)).toEqual({ xMin: -250 - 350, xMax: 4_250 + 350, zMin: -450, zMax: RISE + 150 });
    // It follows a set-down foot and a slab piece.
    const ends = basicStairEditor.scene({ ...stair.params, bottomType: 'recess', bottomDrop: 80, topType: 'slab', topLength: 700 }, site)!.bounds;
    expect(ghostWindowOf(ends)).toEqual({ xMin: -600, xMax: 4_700 + 250 + 350, zMin: -80 - 450, zMax: RISE + 150 });
  });

  it('gives each handle the cursor of its direction', () => {
    expect(gripCursor([1, 0])).toBe('ew-resize');
    expect(gripCursor([-1, 0])).toBe('ew-resize');
    expect(gripCursor([0, 1])).toBe('ns-resize');
    expect(gripCursor([0, -1])).toBe('ns-resize');
    const len = Math.hypot(178.8, 250);
    expect(gripCursor([178.8 / len, -250 / len])).toBe('nwse-resize');
    expect(gripCursor([0.6, 0.8])).toBe('nesw-resize');
  });
});
