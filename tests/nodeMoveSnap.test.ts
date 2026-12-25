import './ui/indexedDBStub'; // must load before @state/store
/**
 * Follow-ups of 2026-11-15 (Dev Notes 70212570, a50dc1c7, 4a49ff76):
 *  - moving a node starts from the node itself, so it follows the cursor and
 *    snaps where the cursor is (region, wall, contour, boundary nodes);
 *  - a door picks anywhere in its cut of the wall and on its leaf and arc;
 *  - a cut wall counts as a drawn neighbour for the 3D seam rule.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  createWall,
  createOpening,
  createSolidOp,
  doorSwingSymbol,
  pickCandidatesAt,
  LEVEL_0_ID,
} from '@core/index';
import { useStore } from '@state/store';
import { drawnWallZ } from '../src/render/scene3d/wallSeamZ';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const TOL = 50; // snap radius, world mm

describe('node move snapping', () => {
  const setup = () => {
    const model = emptyModel();
    const wallId = createWall(model, [[5000, 5000], [9000, 5000]], 'W', { thickness: 200 });
    model.planRegions = {
      r1: { id: 'r1', levelId: LEVEL_0_ID, outline: [[0, 0], [2000, 0], [2000, 2000], [0, 2000]], cutHeight: 2100, name: 'A' },
      r2: { id: 'r2', levelId: LEVEL_0_ID, outline: [[3000, 0], [4000, 0], [4000, 1000]], cutHeight: 2100, name: 'B' },
    };
    model.terrains.t = { id: 't', name: 'Site', boundary: [[0, 0, 0], [9000, 0, 0], [9000, 6000, 0], [0, 6000, 0]], points: {}, contours: {}, regions: {} };
    useStore.setState({ model, activeLevelId: LEVEL_0_ID });
    return { wallId };
  };

  it('a region node follows the cursor from the start and lands on a wall node', () => {
    setup();
    s().startMovePlanRegionVertex('r1', 2);
    expect(s().move?.base).toEqual([2000, 2000]); // no base pick: the node is the grab point
    s().moveCursor([5000 + 20, 5000 - 15], false, TOL, []);
    const mv = s().move!;
    expect([2000 + mv.dx, 2000 + mv.dy]).toEqual([5000, 5000]);
    expect(mv.snap?.kind).toBe('vertex');
    s().commitMove();
    expect(s().model.planRegions!.r1.outline[2].slice(0, 2)).toEqual([5000, 5000]);
  });

  it('a region node lands on another region, and on its own far corner, never on itself', () => {
    setup();
    s().startMovePlanRegionVertex('r1', 2);
    s().moveCursor([3000 - 10, 12], false, TOL, []);
    expect([2000 + s().move!.dx, 2000 + s().move!.dy]).toEqual([3000, 0]);
    s().moveCursor([8, -6], false, TOL, []);
    expect([2000 + s().move!.dx, 2000 + s().move!.dy]).toEqual([0, 0]);
    // Back near where it started there is nothing of its own to catch it.
    s().moveCursor([2010, 1990], false, TOL, []);
    expect(s().move!.snap ?? null).toBeNull();
  });

  it('wall, boundary and model-vertex moves also start on the node', () => {
    const { wallId } = setup();
    s().startMoveWallVertex(wallId, 1);
    expect(s().move?.base).toEqual([9000, 5000]);
    s().moveCursor([9000 - 12, 6000 + 9], false, TOL, []); // the terrain boundary corner
    expect([9000 + s().move!.dx, 5000 + s().move!.dy]).toEqual([9000, 6000]);
    s().cancelMove();
    s().startMoveBoundaryVertex('t', 2);
    expect(s().move?.base).toEqual([9000, 6000]);
    s().cancelMove();
    s().startMoveVertex([10, 20]);
    expect(s().move?.base).toEqual([10, 20]);
  });
});

describe('door pick', () => {
  const setup = () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    const id = createOpening(m, { wallId, segIndex: 0, distance: 2000, width: 1000, kind: 'door' })!;
    return { m, wallId, id };
  };
  const kinds = (m: ReturnType<typeof emptyModel>, p: [number, number]) =>
    pickCandidatesAt(m, p, 20, null, null, null).map((r) => r.candidate);

  it('picks anywhere inside its cut of the wall, corners included', () => {
    const { m, id, wallId } = setup();
    for (const p of [[2005, 95], [2995, -95], [2500, 0], [2010, -90]] as [number, number][]) {
      expect(kinds(m, p)[0]).toEqual({ kind: 'opening', id });
      expect(kinds(m, p)).toContainEqual({ kind: 'wall', id: wallId });
    }
  });

  it('picks on the leaf line and the swing arc, outside the wall', () => {
    const { m, id } = setup();
    const sym = doorSwingSymbol(m, m.openings![id])!;
    const leafMid: [number, number] = [(sym.leaf[0][0] + sym.leaf[1][0]) / 2, (sym.leaf[0][1] + sym.leaf[1][1]) / 2];
    const arcMid = sym.arc[6] as [number, number];
    expect(Math.abs(leafMid[1])).toBeGreaterThan(300); // well off the 200 mm band
    expect(kinds(m, [leafMid[0] + 10, leafMid[1]])).toEqual([{ kind: 'opening', id }]);
    expect(kinds(m, [arcMid[0] + 8, arcMid[1] + 8])).toEqual([{ kind: 'opening', id }]);
    // Inside the swept quarter, away from both lines: nothing.
    expect(kinds(m, [2300, sym.leaf[1][1] / 3])).toEqual([]);
  });

  it('a window has no swing symbol', () => {
    const { m, wallId } = setup();
    const w = createOpening(m, { wallId, segIndex: 0, distance: 4000, width: 900, kind: 'window' })!;
    expect(doorSwingSymbol(m, m.openings![w])).toBeNull();
  });
});

describe('3D seam neighbours', () => {
  it('a cut wall is a drawn neighbour; a wall that is only a cutter is not', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [4000, 0]], 'A', { thickness: 200 });
    const b = createWall(m, [[4000, 0], [4000, 3000]], 'B', { thickness: 200 });
    const c = createWall(m, [[1000, -500], [1000, 500]], 'C', { thickness: 200 });
    expect(createSolidOp(m, 'subtract', a, [c])).toBeTruthy();
    const z = drawnWallZ(m, null, {});
    expect(z.has(a)).toBe(true);
    expect(z.has(b)).toBe(true);
    expect(z.has(c)).toBe(false);
  });
});
