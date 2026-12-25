import './ui/indexedDBStub'; // must load before @state/store
/**
 * Requests of 2026-11-15/16 (Dev Notes 9527f046, a50dc1c7, 9c5a7b97, 4a49ff76):
 *  - a creating tool's values are set before placing (`toolDefaults`);
 *  - a door / window and a stair select into their own slot, so Properties shows them;
 *  - the Stair tool places by a base point and a direction, and a stair moves;
 *  - door / window corners are snap targets for node moves;
 *  - walls cut to a new height lose the line on their join (body-to-body seam rule).
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  createWall,
  createOpening,
  openingQuad,
  allSnapCandidates,
  stairRotationAt,
  resolveWallBands,
  resolvedWallPolys,
  pointInPolys,
  buildWallMesh,
  meshZRange,
  wallSeams3d,
  dropSeamEdges3d,
  LEVEL_0_ID,
} from '@core/index';
import { useStore } from '@state/store';
import { validToolPatch } from '@state/slices/toolDefaults';
import { activeCreateTool } from '../src/ui/panels/ToolProperties';
import { buildEdgePoints } from '../src/render/scene3d/solidBody';
import { freshBasic } from './helpers/basicParams';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

describe('tool values are set before placing', () => {
  it('the Wall tool creates with the thickness, justification, height and base offset set', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    s().startDrawWall();
    expect(activeCreateTool(s())).toBe('wall');
    s().setToolDefaults('wall', { thickness: 110, justification: 'left', height: 2400, baseOffset: 150 });
    s().closeDraw([[0, 0], [3000, 0]]);
    const walls = Object.values(s().model.walls);
    expect(walls).toHaveLength(1);
    expect(walls[0]).toMatchObject({ thickness: 110, justification: 'left', height: 2400, baseOffset: 150 });
  });

  it('a wall with the default values carries no height or base offset of its own', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    s().startDrawWall();
    s().closeDraw([[0, 0], [3000, 0]]);
    const w = Object.values(s().model.walls)[0];
    expect(w.thickness).toBe(200);
    expect(w.height).toBeUndefined();
    expect(w.baseOffset).toBeUndefined();
  });

  it('the Slab tool creates at the height set', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    s().startDrawRegion('polygon');
    expect(activeCreateTool(s())).toBe('slab');
    s().setToolDefaults('slab', { height: 250, baseOffset: -250 });
    s().closeDraw([[0, 0], [3000, 0], [3000, 2000], [0, 2000]]);
    const ex = Object.values(s().model.extrusions)[0];
    expect(ex).toMatchObject({ height: 250, baseOffset: -250 });
  });

  it('the Window tool places at the width, sill and head set; the running preview follows the width', () => {
    const model = emptyModel();
    createWall(model, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    useStore.setState({ model, activeLevelId: LEVEL_0_ID });
    s().startOpeningTool('window');
    expect(activeCreateTool(s())).toBe('window');
    s().setToolDefaults('window', { width: 1200, sillHeight: 600, headHeight: 2100 });
    expect(s().openingTool?.width).toBe(1200);
    const id = s().placeOpeningAt([3000, 0])!;
    expect(s().model.openings![id]).toMatchObject({ width: 1200, sillHeight: 600, headHeight: 2100, kind: 'window' });
  });

  it('refuses unusable values', () => {
    expect(validToolPatch({ thickness: -5, width: 0, height: null, baseOffset: -100 })).toEqual({
      height: null,
      baseOffset: -100,
    });
    // It knows no stair field: a key named like one gets the plain "finite number" rule.
    expect(validToolPatch({ going: -5, risers: 12.5 } as never)).toEqual({ going: -5, risers: 12.5 });
    // The Stair tool holds a seed (builder + params, v78); its builder refuses the edit.
    s().setToolDefaults('stair', { params: { risers: 1, going: Number.NaN } });
    expect(s().toolDefaults.stair).toEqual({ builder: 'basic', params: freshBasic() });
    s().setToolDefaults('stair', { params: { risers: 1 } });
    s().setToolDefaults('stair', { params: { going: Number.NaN } });
    s().setToolDefaults('stair', { params: { width: 0 } });
    expect(s().toolDefaults.stair).toEqual({ builder: 'basic', params: freshBasic() });
  });
});

describe('door, window and stair selection', () => {
  it('a picked door takes its own selection slot, and Delete removes it', () => {
    const model = emptyModel();
    const wallId = createWall(model, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    const oid = createOpening(model, { wallId, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
    useStore.setState({ model, activeLevelId: LEVEL_0_ID });
    s().openPalette({ kind: 'opening', id: oid }, 10, 10);
    expect(s().selectedOpeningId).toBe(oid);
    // Closing the palette (a click in Properties does) keeps the door selected.
    s().closePalette();
    expect(s().selectedOpeningId).toBe(oid);
    s().deleteSelection();
    expect(s().model.openings?.[oid]).toBeUndefined();
    expect(s().selectedOpeningId).toBeNull();
  });

  it('selecting a wall drops the door selection', () => {
    const model = emptyModel();
    const wallId = createWall(model, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    const oid = createOpening(model, { wallId, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
    useStore.setState({ model, activeLevelId: LEVEL_0_ID });
    s().openPalette({ kind: 'opening', id: oid }, 10, 10);
    s().openPalette({ kind: 'wall', id: wallId }, 10, 10);
    expect(s().selectedOpeningId).toBeNull();
    expect(s().selectedWallId).toBe(wallId);
  });
});

describe('Stair tool: base point, then direction', () => {
  it('places at the first click, climbing towards the second, at the size set', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    s().startStairTool();
    expect(activeCreateTool(s())).toBe('stair');
    s().setToolDefaults('stair', { params: { width: 1000, risers: 12 } });
    expect(s().clickStairTool([2000, 1500])).toBeNull(); // the base point only
    expect(Object.keys(s().model.stairs ?? {})).toHaveLength(0);
    const id = s().clickStairTool([2030, 4000])!; // nearly straight up: locks to 90°
    const st = s().model.stairs![id];
    expect(st.position).toEqual([2000, 1500]);
    expect(st.rotation).toBeCloseTo(Math.PI / 2, 9);
    expect(st).toMatchObject({ builder: 'basic', params: { width: 1000, going: 250, risers: 12 } });
    expect(s().stairTool).toEqual({ base: null, cursor: null });
    expect(s().selectedStairId).toBeNull();
  });

  it('Escape drops the base point first, then ends the tool', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    s().startStairTool();
    s().clickStairTool([0, 0]);
    s().cancelStairTool(true);
    expect(s().stairTool).toEqual({ base: null, cursor: [0, 0] });
    s().cancelStairTool(true);
    expect(s().stairTool).toBeNull();
  });

  it('the direction rounds to a whole degree and locks to an axis within 4°', () => {
    expect(stairRotationAt([0, 0], [1000, 30])).toBe(0);
    expect(stairRotationAt([0, 0], [-1000, 20])).toBeCloseTo(Math.PI, 9);
    expect((stairRotationAt([0, 0], [1000, 1000]) * 180) / Math.PI).toBeCloseTo(45, 9);
    expect((stairRotationAt([0, 0], [1000, 200]) * 180) / Math.PI).toBeCloseTo(11, 9);
    expect(stairRotationAt([5, 5], [5, 5])).toBe(0);
  });

  it('Move takes a base point, then a destination, and snaps to a wall corner', () => {
    const model = emptyModel();
    createWall(model, [[5000, 5000], [9000, 5000]], 'W', { thickness: 200 });
    useStore.setState({ model, activeLevelId: LEVEL_0_ID });
    const id = s().addStair({ position: [0, 0] });
    s().startMoveStair(id);
    expect(s().move?.base).toBeNull(); // as a slab's Move: the base point is picked first
    s().setMoveBase([0, 450]); // a corner of the flight
    s().moveCursor([5000 + 20, 5000 - 10], false, 50, []);
    s().commitMove();
    expect(s().model.stairs![id].position).toEqual([5000, 4550]); // that corner sits on the wall node
  });
});

describe('door / window corners are snap targets', () => {
  it('the four corners of an opening are in the snap set, and a region node lands on one', () => {
    const model = emptyModel();
    const wallId = createWall(model, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    const oid = createOpening(model, { wallId, segIndex: 0, distance: 2000, width: 900, kind: 'door' })!;
    model.planRegions = {
      r1: { id: 'r1', levelId: LEVEL_0_ID, outline: [[0, 1000], [1000, 1000], [1000, 2000], [0, 2000]], cutHeight: 2100, name: 'A' },
    };
    const corners = openingQuad(model, model.openings![oid])!.corners;
    const ends = allSnapCandidates(model).flatMap((e) => [e.start, e.end]);
    for (const c of corners) expect(ends.some((p) => Math.hypot(p[0] - c[0], p[1] - c[1]) < 1e-6)).toBe(true);

    useStore.setState({ model, activeLevelId: LEVEL_0_ID });
    s().startMovePlanRegionVertex('r1', 0);
    // Near the door's corner on the +Y face of the wall, at the far jamb.
    s().moveCursor([2900 + 15, 100 + 12], false, 50, []);
    const mv = s().move!;
    expect([0 + mv.dx, 1000 + mv.dy]).toEqual([2900, 100]);
    expect(mv.snap?.kind).toBe('vertex');
  });
});

describe('3D outline of walls cut to a new height', () => {
  type Pt3 = [number, number, number];
  type Vec2 = [number, number];
  const SMOOTH = 30;
  /** An L of two walls as the Wall tool commits it. */
  const corner = () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [4000, 0]], 'A', {});
    const b = createWall(m, [[4000, 0], [4000, 3000]], 'B', {});
    m.walls[a].chainId = a;
    m.walls[b].chainId = a;
    return { m, a, b };
  };
  /** The outline a wall would draw with its body cut off flat at `top` (stands in for a boolean cut). */
  const cutEdges = (m: ReturnType<typeof emptyModel>, id: string, top: number): Pt3[] => {
    const lower = structuredClone(m);
    lower.walls[id].height = top;
    return buildEdgePoints(buildWallMesh(lower, id)!, SMOOTH);
  };
  /** Horizontal outline segments at height `z` with wall body on both sides: a line on the join. */
  const joinLinesAt = (m: ReturnType<typeof emptyModel>, pts: Pt3[], z: number): number => {
    const polys = Object.keys(m.walls).flatMap((id) => resolvedWallPolys(m, id));
    let n = 0;
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const [p, q] = [pts[i], pts[i + 1]];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (Math.abs(p[2] - z) > 0.5 || Math.abs(q[2] - z) > 0.5 || len < 1) continue;
      const mid: Vec2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      const nrm: Vec2 = [-(q[1] - p[1]) / len, (q[0] - p[0]) / len];
      if (pointInPolys([mid[0] + nrm[0] * 2, mid[1] + nrm[1] * 2], polys) && pointInPolys([mid[0] - nrm[0] * 2, mid[1] - nrm[1] * 2], polys)) n++;
    }
    return n;
  };
  const filtered = (m: ReturnType<typeof emptyModel>, id: string, own: Pt3[], other: Pt3[] | undefined) => {
    const bands = resolveWallBands(m);
    // The walls' recorded heights (the un-cut bodies), as the 3D passes give them.
    const z = new Map(Object.keys(m.walls).map((w) => [w, meshZRange(buildWallMesh(m, w)!)!]));
    const ownZ = { min: z.get(id)!.min, max: Math.max(...own.map((p) => p[2])) };
    const seams = wallSeams3d(bands, id, (w) => z.get(w), () => [], () => other);
    return dropSeamEdges3d(own, bands.get(id)!.polys, ownZ, seams, SMOOTH);
  };

  it('both walls cut at the same height: no line on the join at the new top', () => {
    const { m, a, b } = corner();
    const own = cutEdges(m, a, 1000);
    expect(joinLinesAt(m, own, 1000)).toBeGreaterThan(0); // the cut body has the miter edge
    // The height rule alone keeps it: the neighbour's recorded top is the storey's, not 1000.
    expect(joinLinesAt(m, filtered(m, a, own, undefined), 1000)).toBeGreaterThan(0);
    expect(joinLinesAt(m, filtered(m, a, own, cutEdges(m, b, 1000)), 1000)).toBe(0);
  });

  it('a step keeps its edge: the neighbour stands taller than the cut wall', () => {
    const { m, a, b } = corner();
    const own = cutEdges(m, a, 1000);
    const full = buildEdgePoints(buildWallMesh(m, b)!, SMOOTH);
    expect(joinLinesAt(m, filtered(m, a, own, full), 1000)).toBeGreaterThan(0);
  });

  it('the bottom of the join stays quiet, and the corner keeps its vertical edges', () => {
    const { m, a, b } = corner();
    const own = cutEdges(m, a, 1000);
    const out = filtered(m, a, own, cutEdges(m, b, 1000));
    expect(joinLinesAt(m, out, 0)).toBe(0);
    const verticalLen = (pts: Pt3[]) => {
      let n = 0;
      for (let i = 0; i + 1 < pts.length; i += 2)
        if (Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) < 0.5) n += Math.abs(pts[i + 1][2] - pts[i][2]);
      return n;
    };
    expect(verticalLen(out)).toBeCloseTo(verticalLen(own), 3);
  });
});
