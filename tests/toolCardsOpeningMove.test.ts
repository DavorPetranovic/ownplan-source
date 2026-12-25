import './ui/indexedDBStub'; // must load before @state/store
/**
 * Replies of 2026-11-16 (Dev Notes 9527f046, 9c5a7b97, a50dc1c7):
 *  - every creating tool has a card; new elements take the tools' layer, and
 *    a polyline, fill, dimension and note take their tool's own values;
 *  - a stair's tread nodes and a door's leaf end are snap targets;
 *  - a door / window moves along its wall or onto another;
 *  - a wall with an opening is one solid: its outline has no line where the
 *    parts beside, under and over the opening meet.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  createWall,
  createOpening,
  createStair,
  doorSwingSymbol,
  stairPlanGeometry,
  allSnapCandidates,
  wallSnapCandidates,
  buildWallMesh,
  emptySelectionRefs,
  LEVEL_0_ID,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { activeCreateTool } from '../src/ui/panels/ToolProperties';
import { buildEdgePoints } from '../src/render/scene3d/solidBody';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** A model with one extra layer, pen, line type, fill and dimension style to pick. */
const stocked = (): SceneModel => {
  const m = emptyModel();
  m.layers.L1 = { ...Object.values(m.layers)[0], id: 'L1', name: 'Structure' };
  m.pens.P1 = { ...Object.values(m.pens)[0], id: 'P1', name: 'Heavy' };
  m.lineTypes.T1 = { ...Object.values(m.lineTypes)[0], id: 'T1', name: 'Dashed' };
  m.fills.F1 = { ...Object.values(m.fills)[0], id: 'F1', name: 'Concrete' };
  m.dimStyles.D1 = { ...Object.values(m.dimStyles)[0], id: 'D1', name: 'Site' };
  return m;
};
const hasPoint = (pts: readonly (readonly number[])[], p: readonly number[]) =>
  pts.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6);

describe('every creating tool has a card and stamps the basics', () => {
  it('names the armed tool', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    s().startDrawPolyline();
    expect(activeCreateTool(s())).toBe('polyline');
    s().startDrawReferenceLine();
    expect(activeCreateTool(s())).toBe('reference');
    s().startDrawFilledRegion('polygon');
    expect(activeCreateTool(s())).toBe('fill');
    s().startDrawTerrain('polygon');
    expect(activeCreateTool(s())).toBe('mesh');
    s().cancelDraw();
    s().startDimension();
    expect(activeCreateTool(s())).toBe('dimension');
    s().cancelDimension();
    s().startTextTool();
    expect(activeCreateTool(s())).toBe('text');
  });

  it('a wall, a slab and a stair go on the layer set; the wall takes the working status', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    s().setToolDefaults('common', { layerId: 'L1' });
    s().setWorkingRenovationStatus('proposed');
    s().startDrawWall();
    s().closeDraw([[0, 0], [3000, 0]]);
    expect(Object.values(s().model.walls)[0]).toMatchObject({ layerId: 'L1', renovation: 'proposed' });
    s().startDrawRegion('polygon');
    s().closeDraw([[0, 1000], [3000, 1000], [3000, 2000], [0, 2000]]);
    expect(Object.values(s().model.extrusions)[0].layerId).toBe('L1');
    s().startStairTool();
    s().clickStairTool([0, 5000]);
    const sid = s().clickStairTool([1000, 5000])!;
    expect(s().model.stairs![sid].layerId).toBe('L1');
  });

  it('a layer deleted since it was picked is not stamped', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    s().setToolDefaults('common', { layerId: 'gone' });
    s().startDrawWall();
    s().closeDraw([[0, 0], [3000, 0]]);
    expect(Object.values(s().model.walls)[0].layerId).toBeUndefined();
  });

  it('a polyline takes the pen, line type and layer set', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    s().setToolDefaults('common', { layerId: 'L1' });
    s().setToolDefaults('polyline', { penId: 'P1', lineTypeId: 'T1' });
    s().startDrawPolyline();
    s().closeDraw([[0, 0], [1000, 0], [1000, 1000]]);
    const path = Object.values(s().model.profiles).find((p) => p.type === 'openPath')!;
    expect(path.layerId).toBe('L1');
    expect(path.edgeIds.length).toBe(2);
    for (const eid of path.edgeIds) expect(s().model.edges[eid]).toMatchObject({ penId: 'P1', lineTypeId: 'T1' });
  });

  it('a fill takes the fill and layer set', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    s().setToolDefaults('common', { layerId: 'L1' });
    s().setToolDefaults('fill', { fillId: 'F1' });
    s().startDrawFilledRegion('polygon');
    s().closeDraw([[0, 0], [1000, 0], [1000, 1000]]);
    expect(Object.values(s().model.filledRegions)[0]).toMatchObject({ fillId: 'F1', layerId: 'L1' });
  });

  it('a dimension takes the style and layer set', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    s().setToolDefaults('common', { layerId: 'L1' });
    s().setToolDefaults('dimension', { styleId: 'D1' });
    s().startDimension();
    s().placeDimensionPoint([0, 0]);
    s().placeDimensionPoint([2000, 0]);
    const dim = Object.values(s().model.annotations)[0];
    expect(dim).toMatchObject({ kind: 'dimension', styleId: 'D1', layerId: 'L1' });
    expect('textStyleId' in dim).toBe(false);
  });

  it('a note takes the height set; blank leaves it to the style', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    s().startTextTool();
    s().setTextToolText('A');
    s().placeText([0, 0]);
    s().setToolDefaults('text', { height: 350 });
    s().setTextToolText('B');
    s().placeText([0, 1000]);
    const notes = Object.values(s().model.annotations) as { text: string; height?: number }[];
    expect(notes.find((n) => n.text === 'A')!.height).toBeUndefined();
    expect(notes.find((n) => n.text === 'B')!.height).toBe(350);
  });
});

describe('stair treads and door leaf ends are snap targets', () => {
  it('every tread node of a stair is in both snap sets', () => {
    const m = emptyModel();
    const id = createStair(m, { position: [1000, 1000], rotation: Math.PI / 2 });
    const g = stairPlanGeometry(m.stairs![id]);
    expect(g.treads.length).toBeGreaterThan(5);
    for (const set of [allSnapCandidates(m), wallSnapCandidates(m)]) {
      const ends = set.flatMap((e) => [e.start, e.end]);
      for (const [a, b] of g.treads) {
        expect(hasPoint(ends, a)).toBe(true);
        expect(hasPoint(ends, b)).toBe(true);
      }
      for (const c of g.outline) expect(hasPoint(ends, c)).toBe(true);
    }
  });

  it('a moving stair snaps to the ghost of itself: where it stood before the move', () => {
    const m = emptyModel();
    const a = createStair(m, { position: [0, 0] });
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().startMoveStair(a);
    s().setMoveBase([0, -450]); // its near-right corner
    // Onto the end of its own third tread line, as it stands.
    s().moveCursor([750 + 10, -450 + 12], false, 50, []);
    expect([s().move!.dx, s().move!.dy]).toEqual([750, 0]);
    expect(s().move!.snap?.kind).toBe('vertex');
  });

  it('a moving slab snaps to the ghost of itself too', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    s().startDrawRegion('polygon');
    s().closeDraw([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const exId = Object.keys(s().model.extrusions)[0];
    s().startSelectionMove({ ...emptySelectionRefs(), extrusionIds: [exId] });
    s().setMoveBase([0, 0]);
    // One of its corners onto the next: the slab steps along by its own width.
    s().moveCursor([1000 + 8, 6], false, 50, []);
    expect([s().move!.dx, s().move!.dy]).toEqual([1000, 0]);
  });

  it('the end of a door leaf is in the snap set; the arc is not', () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    const oid = createOpening(m, { wallId, segIndex: 0, distance: 2000, width: 900, kind: 'door' })!;
    const sym = doorSwingSymbol(m, m.openings![oid])!;
    const ends = allSnapCandidates(m).flatMap((e) => [e.start, e.end]);
    expect(hasPoint(ends, sym.leaf[1])).toBe(true);
    expect(hasPoint(ends, sym.arc[6])).toBe(false);
    expect(hasPoint(wallSnapCandidates(m).flatMap((e) => [e.start, e.end]), sym.leaf[1])).toBe(true);
  });
});

describe('Move on a door / window', () => {
  const setup = () => {
    const m = emptyModel();
    const w1 = createWall(m, [[0, 0], [6000, 0]], 'W1', { thickness: 200 });
    const w2 = createWall(m, [[0, 4000], [6000, 4000]], 'W2', { thickness: 200 });
    const door = createOpening(m, { wallId: w1, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
    m.openings![door].flipHinge = true;
    const win = createOpening(m, { wallId: w1, segIndex: 0, distance: 3000, width: 1200, kind: 'window', sillHeight: 700 })!;
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    return { w1, w2, door, win };
  };
  /** Run Move on `id` from `base` by the typed delta. */
  const moveBy = (id: string, base: [number, number], dx: number, dy: number) => {
    s().startMoveOpening(id);
    s().setMoveBase(base);
    s().setMoveDelta('x', dx);
    s().setMoveDelta('y', dy);
    s().commitMove();
  };

  it('is the shared Move: a base point first, like a slab', () => {
    const { door } = setup();
    s().startMoveOpening(door);
    expect(s().move).toMatchObject({ target: { kind: 'opening', id: door }, base: null });
    expect(s().openingTool).toBeNull();
  });

  it('slides along its wall by the part of the move along it, keeping size, heights and handing', () => {
    const { w1, door } = setup();
    moveBy(door, [1000, 100], 800, 300); // the 300 across the wall is dropped
    expect(s().model.openings![door]).toMatchObject({ wallId: w1, distance: 1800, width: 900, flipHinge: true });
    expect(Object.keys(s().model.openings!)).toHaveLength(2); // moved, not copied
    expect(s().move).toBeNull();
  });

  it('a jamb corner picked as the base lands on the point snapped to', () => {
    const { door, win } = setup();
    s().startMoveOpening(door);
    s().setMoveBase([1900, 100]); // the door's far jamb, +Y face
    // Near the window's near jamb corner on the same face: the two jambs meet.
    s().moveCursor([3000 - 9, 100 + 7], false, 50, []);
    expect(s().move!.snap?.kind).toBe('vertex');
    s().commitMove();
    expect(s().model.openings![door].distance).toBe(2100); // 2100 + 900 = the window's 3000
    expect(s().model.openings![win].distance).toBe(3000);
  });

  it('goes onto another wall when the move carries it there', () => {
    const { w2, win } = setup();
    moveBy(win, [3600, 0], -1600, 4000); // its centre lands on W2 at x = 2000
    expect(s().model.openings![win]).toMatchObject({ wallId: w2, distance: 1400, width: 1200, sillHeight: 700 });
  });

  it('is refused on another opening and stays armed', () => {
    const { door } = setup();
    moveBy(door, [1000, 100], 1900, 0); // would span 2900..3800, across the window
    expect(s().model.openings![door].distance).toBe(1000);
    expect(s().move?.target).toMatchObject({ kind: 'opening', id: door });
  });

  it('is held inside its run', () => {
    const { door } = setup();
    moveBy(door, [1000, 100], -5000, 0);
    expect(s().model.openings![door].distance).toBe(0);
  });
});

describe('3D outline of a wall with an opening', () => {
  type Pt3 = [number, number, number];
  const SMOOTH = 30;
  /** A wall along +X, 6 m long, 200 thick, 2700 high (the storey), with one opening. */
  const wallWith = (spec: { kind: 'door' | 'window'; sillHeight?: number; headHeight?: number }) => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    m.walls[wallId].height = 2700;
    createOpening(m, { wallId, segIndex: 0, distance: 2000, width: 1000, ...spec });
    // The outline exactly as the 3D view draws it: the crease edges of the wall's own mesh.
    return { out: buildEdgePoints(buildWallMesh(m, wallId)!, SMOOTH) };
  };
  /** Total length of outline lying in the plane x = `x`, within z `lo..hi`. */
  const onPlane = (pts: Pt3[], x: number, lo: number, hi: number): number => {
    let n = 0;
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const [a, b] = [pts[i], pts[i + 1]];
      if (Math.abs(a[0] - x) > 0.5 || Math.abs(b[0] - x) > 0.5) continue;
      const z0 = Math.max(lo, Math.min(a[2], b[2]));
      const z1 = Math.min(hi, Math.max(a[2], b[2]));
      if (Math.abs(a[2] - b[2]) <= 0.5) {
        if (a[2] >= lo - 0.5 && a[2] <= hi + 0.5) n += Math.hypot(b[0] - a[0], b[1] - a[1]);
      } else if (z1 > z0) n += z1 - z0;
    }
    return n;
  };

  it('a window: no line down the wall faces below the sill or above the head, none across the top', () => {
    const { out } = wallWith({ kind: 'window', sillHeight: 900, headHeight: 2100 });
    for (const x of [2000, 3000]) {
      expect(onPlane(out, x, 1, 899)).toBe(0);
      expect(onPlane(out, x, 2101, 2699)).toBe(0);
      expect(onPlane(out, x, 2700, 2700)).toBe(0); // across the top
      expect(onPlane(out, x, 0, 0)).toBe(0); // across the bottom
    }
  });

  it('a window keeps the reveal: both jamb corners over its height, the sill and the head edges', () => {
    const { out } = wallWith({ kind: 'window', sillHeight: 900, headHeight: 2100 });
    for (const x of [2000, 3000]) {
      // Two wall faces, each a 1200 jamb corner, plus the sill and head edges across the 200 wall.
      expect(onPlane(out, x, 901, 2099)).toBeCloseTo(2 * 1198, 0);
      expect(onPlane(out, x, 900, 900)).toBeGreaterThanOrEqual(200);
      expect(onPlane(out, x, 2100, 2100)).toBeGreaterThanOrEqual(200);
    }
  });

  it('a door with a head loses the lines above the head and keeps its threshold edges', () => {
    const { out } = wallWith({ kind: 'door', headHeight: 2100 });
    expect(onPlane(out, 2000, 2101, 2700)).toBe(0);
    expect(onPlane(out, 2000, 0, 0)).toBeGreaterThanOrEqual(200);
    expect(onPlane(out, 2000, 1, 2099)).toBeCloseTo(2 * 2098, 0);
  });

  it('the wall faces and the top stay one face each: the only lines are the box and the reveal', () => {
    const { out } = wallWith({ kind: 'window', sillHeight: 900, headHeight: 2100 });
    // A 6000 x 200 x 2700 box has 12 edges; a window through it adds 12 more.
    const total = (pts: Pt3[]) => {
      let n = 0;
      for (let i = 0; i + 1 < pts.length; i += 2)
        n += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1], pts[i + 1][2] - pts[i][2]);
      return n;
    };
    const box = 4 * (6000 + 200 + 2700);
    const reveal = 4 * (1000 + 200 + 1200);
    expect(total(out)).toBeCloseTo(box + reveal, 0);
  });
});
