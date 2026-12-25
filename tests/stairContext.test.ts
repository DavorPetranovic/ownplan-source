/**
 * Ghost context of the stair editor's section: the model around one stair, cut
 * along its centre line and given in the stair frame (x up the flight, z up
 * from the home level). The stair here is turned, offset and on a raised home
 * level, so every expected number is a stair-frame number.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import Module from 'manifold-3d';
import {
  createPolygonProfile,
  createSolidOp,
  createStair,
  createWall,
  emptyModel,
  setBooleanEngine,
  type Id,
  type SceneModel,
} from '../src/core/index';
import { type Vec2 } from '../src/core/geometry/vec2';
import { cutCorners, stairGhostWithin, stairSectionGhost, type StairGhost, type StairGhostBox } from '../src/core/view/stairContext';
import { snapStairHandle } from '../src/core/view/stairGhostSnap';
import { squareTerrain } from './terrainSolid.helpers';

const POSITION: Vec2 = [8_000, 11_000];
const ROTATION = 0.6;
const HOME = 3_000;
const RISE = 3_040;
const RUN = 4_000; // 16 goings of 250

/** About what the editor asks for: the stair's bounds, grown. */
const WINDOW: StairGhostBox = { xMin: -800, xMax: 4_750, zMin: -450, zMax: 3_190 };

/** Stair frame (along, across) to plan. */
const world = ([x, y]: Vec2, rotation = ROTATION, position = POSITION): Vec2 => [
  position[0] + x * Math.cos(rotation) - y * Math.sin(rotation),
  position[1] + x * Math.sin(rotation) + y * Math.cos(rotation),
];

/** A stair on a raised home level ('level-1' at 3000) under 'level-2' at 6040. */
const site = (rotation = ROTATION): { m: SceneModel; id: Id } => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: HOME };
  m.levels['level-2'] = { id: 'level-2', name: 'Level 2', elevation: HOME + RISE };
  const id = createStair(m, { position: POSITION, rotation, risers: 17, width: 900, going: 250, levelId: 'level-1' });
  return { m, id };
};

let n = 0;
/** A block given in the stair frame: x0..x1 along, y0..y1 across, z0..z1 above the home level. */
const block = (
  m: SceneModel,
  [x0, x1]: Vec2,
  [y0, y1]: Vec2,
  [z0, z1]: Vec2,
  opts: { layerId?: Id; rotation?: number } = {},
): Id => {
  const at = (p: Vec2): Vec2 => world(p, opts.rotation);
  const pid = createPolygonProfile(m, [at([x0, y0]), at([x1, y0]), at([x1, y1]), at([x0, y1])], `p${n}`);
  const id = `block-${n++}`;
  m.extrusions[id] = {
    id,
    name: id,
    type: 'extrudeRegion',
    outerProfileId: pid,
    holeProfileIds: [],
    height: z1 - z0,
    levelId: 'level-1',
    baseOffset: z0,
    ...(opts.layerId ? { layerId: opts.layerId } : {}),
  };
  return id;
};

const boxOf = (pts: Vec2[]): StairGhostBox => {
  const xs = pts.map((p) => p[0]);
  const zs = pts.map((p) => p[1]);
  return { xMin: Math.min(...xs), xMax: Math.max(...xs), zMin: Math.min(...zs), zMax: Math.max(...zs) };
};

/** Float32 meshes at plan coordinates near 30 m: 0.05 mm. */
const expectBox = (pts: Vec2[], want: StairGhostBox): void => {
  const got = boxOf(pts);
  expect(got.xMin).toBeCloseTo(want.xMin, 1);
  expect(got.xMax).toBeCloseTo(want.xMax, 1);
  expect(got.zMin).toBeCloseTo(want.zMin, 1);
  expect(got.zMax).toBeCloseTo(want.zMax, 1);
};

const solidOf = (g: StairGhost | null, id: Id) => g?.solids.find((s) => s.id === id);

describe('stairSectionGhost', () => {
  it('a slab at the arrival level and a wall across the foot, in the stair frame', () => {
    const { m, id } = site();
    // Slab: top at the arrival level, 200 thick, from the stairwell edge on.
    const slab = block(m, [RUN, 6_000], [-1_000, 1_000], [RISE - 200, RISE]);
    // Wall across the centre line 300 before the bottom riser, 200 thick, on the home level.
    const wall = createWall(m, [world([-300, -2_000]), world([-300, 2_000])], 'W', { thickness: 200, levelId: 'level-1' });

    const ghost = stairSectionGhost(m, id, {}, WINDOW)!;
    expect(ghost.window).toEqual(WINDOW);
    expect(ghost.solids.map((s) => s.id).sort()).toEqual([slab, wall].sort());

    const s = solidOf(ghost, slab)!;
    expect(s.chains).toEqual([]);
    expect(s.loops).toHaveLength(1);
    // The whole outline is kept: it runs past the window (xMax 4750), unclipped.
    expectBox(s.loops[0], { xMin: RUN, xMax: 6_000, zMin: RISE - 200, zMax: RISE });
    // Closed loop, first point not repeated.
    expect(s.loops[0][0]).not.toEqual(s.loops[0][s.loops[0].length - 1]);

    const w = solidOf(ghost, wall)!;
    expect(w.loops).toHaveLength(1);
    // Storey height of the home level = the rise.
    expectBox(w.loops[0], { xMin: -400, xMax: -200, zMin: 0, zMax: RISE });
  });

  it('a straight slab edge is one edge: no point where a face diagonal crosses the cut', () => {
    for (const rotation of [0, 0.6]) {
      const { m, id } = site(rotation);
      // Off centre across the flight, so the diagonals of its top and bottom faces
      // cross the centre line in the middle of the slab (at x = 4636.4).
      const slab = block(m, [RUN, 6_000], [-700, 1_500], [RISE - 300, RISE], { rotation });
      const ghost = stairSectionGhost(m, id, {}, WINDOW)!;
      const loop = solidOf(ghost, slab)!.loops[0];
      expect(loop).toHaveLength(4);
      expectBox(loop, { xMin: RUN, xMax: 6_000, zMin: RISE - 300, zMax: RISE });
      for (const [x, z] of loop) {
        expect(Math.min(Math.abs(x - RUN), Math.abs(x - 6_000))).toBeLessThan(0.05);
        expect(Math.min(Math.abs(z - RISE), Math.abs(z - (RISE - 300)))).toBeLessThan(0.05);
      }
      // A slab length handle dragged to the middle of the slab top finds nothing to snap to there...
      expect(snapStairHandle([RUN, RISE], [1, 0], 641, ghost, 8)).toBeNull();
      // ...and neither does a handle travelling down the stairwell face, at its mid height.
      expect(snapStairHandle([RUN, RISE], [0, -1], 99, ghost, 8)).toBeNull();
      // The real corners still catch.
      expect(snapStairHandle([RUN, RISE], [0, -1], 296, ghost, 8)?.travel).toBeCloseTo(300, 1);
    }
  });

  it('cut outlines keep their corners only', () => {
    // A rectangle with a point on every side and a doubled corner.
    const ring: Vec2[] = [[0, 0], [400, 0], [1_000, 0], [1_000, 0], [1_000, 90], [1_000, 200], [300, 200], [0, 200], [0, 120]];
    expect(cutCorners(ring, true)).toEqual([[0, 0], [1_000, 0], [1_000, 200], [0, 200]]);
    // The seam: the loop may start in the middle of a side.
    expect(cutCorners([[500, 0], [1_000, 0], [1_000, 200], [0, 200], [0, 0]], true)).toEqual([[1_000, 0], [1_000, 200], [0, 200], [0, 0]]);
    // An open chain keeps both ends; a spike (out and back along one line) is a corner.
    expect(cutCorners([[0, 0], [500, 0], [1_000, 0]], false)).toEqual([[0, 0], [1_000, 0]]);
    expect(cutCorners([[0, 0], [1_000, 0], [400, 0]], false)).toEqual([[0, 0], [1_000, 0], [400, 0]]);
    // A fine curve is not flattened: every point of this arc is over the tolerance from a long chord.
    const arc: Vec2[] = [];
    for (let i = 0; i <= 200; i++) arc.push([1_000 * Math.sin(i / 1_000), 1_000 * (1 - Math.cos(i / 1_000))]);
    const kept = cutCorners(arc, false)!;
    for (let i = 0; i + 1 < kept.length; i++) {
      const chord = Math.hypot(kept[i + 1][0] - kept[i][0], kept[i + 1][1] - kept[i][1]);
      // Sagitta of a 1 m radius arc over the chord: within twice the 0.05 mm tolerance.
      expect((chord * chord) / 8_000).toBeLessThan(0.1);
    }
    // Nothing left to draw.
    expect(cutCorners([[0, 0], [500, 0], [1_000, 0]], true)).toBeNull();
    expect(cutCorners([[0, 0], [0, 0]], false)).toBeNull();
  });

  it('the frame follows the rotation, the position and the home level', () => {
    for (const rotation of [0, 0.6, Math.PI / 2, -2.3]) {
      const { m, id } = site(rotation);
      const slab = block(m, [RUN, 6_000], [-1_000, 1_000], [RISE - 200, RISE], { rotation });
      const ghost = stairSectionGhost(m, id, {}, WINDOW);
      expectBox(solidOf(ghost, slab)!.loops[0], { xMin: RUN, xMax: 6_000, zMin: RISE - 200, zMax: RISE });
    }
    // A stair with no level of its own stands on level 0: z is the plain elevation.
    const m = emptyModel();
    const id = createStair(m, { position: POSITION, rotation: ROTATION, risers: 17, width: 900, going: 250 });
    const slab = block(m, [RUN, 6_000], [-1_000, 1_000], [-200, 0]); // on 'level-1', which this model lacks: level 0
    expectBox(solidOf(stairSectionGhost(m, id, {}, WINDOW), slab)!.loops[0], { xMin: RUN, xMax: 6_000, zMin: -200, zMax: 0 });
  });

  it('the edited stair is absent, a second stair is present', () => {
    const { m, id } = site();
    // Nothing but the stair itself: no ghost.
    expect(stairSectionGhost(m, id, {}, WINDOW)).toBeNull();

    // A second flight beside it, overlapping the centre line.
    const other = createStair(m, {
      position: world([1_000, 300]),
      rotation: ROTATION,
      risers: 17,
      width: 900,
      going: 250,
      levelId: 'level-1',
    });
    const ghost = stairSectionGhost(m, id, {}, WINDOW)!;
    expect(ghost.solids.length).toBeGreaterThan(0);
    for (const s of ghost.solids) {
      expect(s.id.split('#')[0]).toBe(other);
      expect(s.loops.length).toBeGreaterThan(0);
      expect(s.chains).toEqual([]);
    }
    // One entry per part: concrete, treads, risers.
    expect(ghost.solids.map((s) => s.id)).toEqual([`${other}#0`, `${other}#1`, `${other}#2`]);
    // Its concrete starts behind its riser plate, 1000 up our flight.
    const concrete = boxOf(ghost.solids[0].loops.flat());
    expect(concrete.xMin).toBeCloseTo(1_000 + (m.stairs![other].params.riserThickness as number), 1);
    expect(concrete.zMin).toBeCloseTo(0, 1);

    // Seen from the other stair, this one is the ghost.
    const back = stairSectionGhost(m, other, {}, { xMin: -3_000, xMax: 5_000, zMin: -450, zMax: 3_190 })!;
    expect(back.solids.every((s) => s.id.split('#')[0] === id)).toBe(true);
  });

  it('a stair whose id starts with the edited id is not dropped with it', () => {
    const { m, id } = site();
    const other = createStair(m, { position: world([1_000, 0]), rotation: ROTATION, risers: 17, levelId: 'level-1' });
    // Rename the neighbour so the edited id is a prefix of its id.
    const twin = `${id}x`;
    m.stairs![twin] = { ...m.stairs![other], id: twin };
    delete m.stairs![other];
    const ghost = stairSectionGhost(m, id, {}, WINDOW)!;
    expect(ghost.solids.map((s) => s.id)).toEqual([`${twin}#0`, `${twin}#1`, `${twin}#2`]);
  });

  it('a solid on a hidden layer is skipped', () => {
    const { m, id } = site();
    m.layers['x'] = { id: 'x', name: 'X' };
    const slab = block(m, [RUN, 6_000], [-1_000, 1_000], [RISE - 200, RISE], { layerId: 'x' });
    expect(solidOf(stairSectionGhost(m, id, {}, WINDOW), slab)).toBeDefined();
    expect(stairSectionGhost(m, id, { x: true }, WINDOW)).toBeNull();
  });

  it('far solids are skipped: off the centre line, or outside the window', () => {
    const { m, id } = site();
    block(m, [RUN, 6_000], [600, 2_000], [RISE - 200, RISE]); // beside the centre line
    block(m, [20_000, 22_000], [-1_000, 1_000], [RISE - 200, RISE]); // past the window in x
    block(m, [-10_000, -900], [-1_000, 1_000], [0, 200]); // before the window in x
    block(m, [RUN, 6_000], [-1_000, 1_000], [RISE + 400, RISE + 600]); // above the window
    block(m, [-500, 500], [-1_000, 1_000], [-900, -500]); // below the window
    expect(stairSectionGhost(m, id, {}, WINDOW)).toBeNull();
    // One that reaches the window is the only one kept.
    const near = block(m, [-10_000, -700], [-1_000, 1_000], [0, 200]);
    expect(stairSectionGhost(m, id, {}, WINDOW)!.solids.map((s) => s.id)).toEqual([near]);
  });

  it('terrain comes back as an open chain', () => {
    const { m, id } = site();
    // Flat ground 100 below the home level, well wider than the window.
    m.terrains['t'] = squareTerrain('t', 60_000, () => HOME - 100);
    const ghost = stairSectionGhost(m, id, {}, WINDOW)!;
    expect(ghost.solids.map((s) => s.id)).toEqual(['t']);
    const t = ghost.solids[0];
    expect(t.loops).toEqual([]);
    expect(t.chains.length).toBeGreaterThan(0);
    for (const p of t.chains.flat()) expect(p[1]).toBeCloseTo(-100, 1);
    const box = boxOf(t.chains.flat());
    expect(box.xMin).toBeLessThan(WINDOW.xMin);
    expect(box.xMax).toBeGreaterThan(WINDOW.xMax);
  });

  it('nothing nearby, or no such stair: null', () => {
    const { m, id } = site();
    expect(stairSectionGhost(m, id, {}, WINDOW)).toBeNull();
    const slab = block(m, [RUN, 6_000], [-1_000, 1_000], [RISE - 200, RISE]);
    expect(solidOf(stairSectionGhost(m, id, {}, WINDOW), slab)).toBeDefined();
    expect(stairSectionGhost(m, 'no-such-stair', {}, WINDOW)).toBeNull();
    // A model saved before stairs existed.
    const old = emptyModel();
    delete (old as { stairs?: unknown }).stairs;
    expect(stairSectionGhost(old, id, {}, WINDOW)).toBeNull();
  });

  it('the model is not changed', () => {
    const { m, id } = site();
    block(m, [RUN, 6_000], [-1_000, 1_000], [RISE - 200, RISE]);
    const before = structuredClone(m);
    stairSectionGhost(m, id, {}, WINDOW);
    expect(m).toEqual(before);
  });
});

describe('stairGhostWithin', () => {
  /** A window around WINDOW, as far as the editor's end details may show. */
  const WIDE: StairGhostBox = { xMin: -1_400, xMax: 5_350, zMin: -1_050, zMax: 3_790 };

  it('the part of a wider cut in a window is the cut with that window', () => {
    const { m, id } = site();
    const slab = block(m, [RUN, 6_000], [-1_000, 1_000], [RISE - 200, RISE]); // in both, running out of both
    const wall = createWall(m, [world([-300, -2_000]), world([-300, 2_000])], 'W', { thickness: 200, levelId: 'level-1' });
    block(m, [4_900, 5_100], [-1_000, 1_000], [RISE, RISE + 60]); // a kerb past WINDOW in x
    block(m, [RUN, 6_000], [-1_000, 1_000], [RISE + 400, RISE + 600]); // above WINDOW
    block(m, [-500, 500], [-1_000, 1_000], [-900, -500]); // below WINDOW
    m.terrains['t'] = squareTerrain('t', 60_000, () => HOME - 100);

    const wide = stairSectionGhost(m, id, {}, WIDE)!;
    expect(wide.solids).toHaveLength(6);
    const part = stairGhostWithin(wide, WINDOW)!;
    expect(part).toEqual(stairSectionGhost(m, id, {}, WINDOW));
    expect(part.window).toEqual(WINDOW);
    expect(part.solids.map((s) => s.id).sort()).toEqual([slab, wall, 't'].sort());
    // The outlines are the wider cut's own, whole: nothing is clipped to the window.
    expect(solidOf(part, slab)!.loops[0]).toBe(solidOf(wide, slab)!.loops[0]);
    expectBox(solidOf(part, slab)!.loops[0], { xMin: RUN, xMax: 6_000, zMin: RISE - 200, zMax: RISE });
    // The wider cut is not changed.
    expect(wide.solids).toHaveLength(6);
    expect(wide.window).toEqual(WIDE);
  });

  it('nothing of the cut in the window: null', () => {
    const { m, id } = site();
    block(m, [4_900, 5_100], [-1_000, 1_000], [RISE, RISE + 60]);
    const wide = stairSectionGhost(m, id, {}, WIDE)!;
    expect(wide.solids).toHaveLength(1);
    expect(stairSectionGhost(m, id, {}, WINDOW)).toBeNull();
    expect(stairGhostWithin(wide, WINDOW)).toBeNull();
    // The window itself gives the cut back.
    expect(stairGhostWithin(wide, WIDE)).toEqual(wide);
  });
});

describe('stairSectionGhost with the CSG engine', () => {
  /** A slab over the whole flight with the stairwell (x 1000..4000 of the stair) subtracted from it. */
  const cutSlab = (): { m: SceneModel; id: Id; slab: Id; cutter: Id } => {
    const { m, id } = site();
    const slab = block(m, [1_500, 7_000], [-1_500, 1_500], [RISE - 200, RISE]);
    const cutter = block(m, [1_000, RUN], [-600, 600], [RISE - 500, RISE + 500]);
    expect(createSolidOp(m, 'subtract', slab, [cutter])).not.toBeNull();
    return { m, id, slab, cutter };
  };

  it('pending engine: the plain slab', () => {
    const { m, id, slab } = cutSlab();
    const s = solidOf(stairSectionGhost(m, id, {}, WINDOW), slab)!;
    expectBox(s.loops.flat(), { xMin: 1_500, xMax: 7_000, zMin: RISE - 200, zMax: RISE });
  });

  describe('engine installed', () => {
    beforeAll(async () => {
      const wasm = await Module();
      wasm.setup();
      setBooleanEngine(wasm);
    });

    it('a boolean-cut slab shows its opening edge', () => {
      const { m, id, slab, cutter } = cutSlab();
      const ghost = stairSectionGhost(m, id, {}, WINDOW)!;
      const s = solidOf(ghost, slab)!;
      // On the centre line the slab now starts at the stairwell edge, x = run.
      expect(s.loops).toHaveLength(1);
      expect(s.chains).toEqual([]);
      expectBox(s.loops[0], { xMin: RUN, xMax: 7_000, zMin: RISE - 200, zMax: RISE });
      // The cutter is a Subtract operator: it draws in no section (G23), as in 3D.
      expect(solidOf(ghost, cutter)).toBeUndefined();
    });
  });
});
