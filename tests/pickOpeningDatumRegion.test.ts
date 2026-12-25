// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * Hover-pick additions (Dev Notes a50dc1c7, d6a13c19, 70212570):
 *  - a door / window is a pick candidate inside its rectangle in the wall;
 *  - a datum picks in the object editor's Top view and, face-on, by its quad outline;
 *  - a plan region lists node, edge and region as separate candidates.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  createWall,
  createOpening,
  pickCandidatesAt,
  sameCandidate,
  datumExtents,
  datumViewOf,
  topDatumPickCandidates,
  elevationPickCandidates,
  snapDatumPoint,
  buildElevationScene,
  doorHandingAt,
  LEVEL_0_ID,
} from '@core/index';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

describe('opening pick', () => {
  const setup = () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    const id = createOpening(m, { wallId, segIndex: 0, distance: 2000, width: 1000, kind: 'door' })!;
    return { m, wallId, id };
  };

  it('is the resting pick inside its rectangle, with the wall behind it', () => {
    const { m, wallId, id } = setup();
    const kinds = pickCandidatesAt(m, [2500, 0], 20, null, null, null).map((r) => r.candidate);
    expect(kinds[0]).toEqual({ kind: 'opening', id });
    expect(kinds).toContainEqual({ kind: 'wall', id: wallId });
    expect(pickCandidatesAt(m, [4500, 0], 20, null, null, null).some((r) => r.candidate.kind === 'opening')).toBe(false);
  });

  it('a click on it opens the opening palette', () => {
    const { m, id } = setup();
    useStore.setState({ model: m, hiddenLayerIds: {} });
    s().updateHoverAt([2500, 0], 20, [0, 0], { levelId: null as never, viewId: null });
    expect(s().hover?.candidates[0]).toEqual({ kind: 'opening', id });
    s().commitPick(false, 5, 5);
    expect(s().palette?.target).toEqual({ kind: 'opening', id });
  });

  it('doorHandingAt reads swing side and hinge end from the cursor', () => {
    const { m, wallId } = setup();
    const spec = { wallId, segIndex: 0, distance: 4000, width: 900, kind: 'door' as const };
    expect(doorHandingAt(m, spec, [4100, 500])).toEqual({ flipSwing: false, flipHinge: false });
    expect(doorHandingAt(m, spec, [4800, 500])).toEqual({ flipSwing: false, flipHinge: true });
    expect(doorHandingAt(m, spec, [4100, -500])).toEqual({ flipSwing: true, flipHinge: false });
    expect(doorHandingAt(m, spec, [4800, -500])).toEqual({ flipSwing: true, flipHinge: true });
  });
});

describe('datum quads', () => {
  const withDatums = () => {
    s().addObjectSpace();
    s().startDrawRegion('polygon');
    ([[0, 0], [1000, 0], [1000, 1000], [0, 1000]] as [number, number][]).forEach((p) => s().addDrawPoint(p));
    s().closeDraw();
    const x = s().addReferencePlane('x', 400)!;
    const y = s().addReferencePlane('y', 700)!;
    const z = s().addReferencePlane('z', 300)!;
    return { x, y, z };
  };

  it('Top shows X / Y datums as lines and a Z datum as its quad outline', () => {
    const { x, y, z } = withDatums();
    const view = datumViewOf(s().model, 'top');
    expect(view.lines.map((l) => [l.id, l.orient, l.at])).toEqual([[x, 'v', 400], [y, 'h', 700]]);
    expect(view.faces).toEqual([z]);
    const ext = datumExtents(s().model);
    expect(view.rect).toEqual({ hMin: ext.x[0], hMax: ext.x[1], vMin: ext.y[0], vMax: ext.y[1] });
  });

  it('an elevation shows the datum it faces as an outline', () => {
    const { x, y, z } = withDatums();
    const front = datumViewOf(s().model, 'front');
    expect(front.lines.map((l) => l.id).sort()).toEqual([x, z].sort());
    expect(front.faces).toEqual([y]);
    const left = datumViewOf(s().model, 'left');
    expect(left.faces).toEqual([x]);
    expect(left.lines.find((l) => l.id === y)?.at).toBe(-700);
  });

  it('datums pick in Top (line, and quad outline) and face-on in an elevation', () => {
    const { x, y, z } = withDatums();
    const m = s().model;
    expect(topDatumPickCandidates(m, [405, 500], 20).map((r) => r.candidate)).toEqual([{ kind: 'datum', id: x }]);
    expect(topDatumPickCandidates(m, [500, 500], 20)).toHaveLength(0);
    const ext = datumExtents(m);
    expect(topDatumPickCandidates(m, [ext.x[0] + 5, 500], 20).map((r) => r.candidate)).toEqual([{ kind: 'datum', id: z }]);
    const front = datumViewOf(m, 'front');
    const hit = elevationPickCandidates(m, 'front', [front.rect.hMin + 3, 150], 20).map((r) => r.candidate);
    expect(hit).toContainEqual({ kind: 'datum', id: y });
  });

  it('the Top hover lists a datum and a click selects it', () => {
    const { x } = withDatums();
    s().updateHoverAt([400, 1500], 20, [0, 0]);
    expect(s().hover?.candidates).toContainEqual({ kind: 'datum', id: x });
    const index = s().hover!.candidates.findIndex((c) => c.kind === 'datum');
    s().setHoverIndex(index);
    s().commitPick(false, 5, 5);
    expect(s().selectedPlaneId).toBe(x);
  });

  it('the Datum tool snaps to the origin and selects what it drew', () => {
    withDatums();
    const scene = buildElevationScene(s().model, 'front');
    expect(snapDatumPoint(scene, [6, -4], 10)).toEqual([0, 0]);
    expect(snapDatumPoint(scene, [600, 4], 10)).toEqual([600, 0]); // the axis through the origin
    expect(snapDatumPoint(scene, [600, 150], 10)).toEqual([600, 150]);
    s().startDatumTool();
    s().datumToolClick([0, 0], 'top');
    const id = s().datumToolClick([900, 0], 'top')!;
    expect(s().model.referencePlanes![id]).toMatchObject({ normal: 'y', offset: 0 });
    expect(s().selectedPlaneId).toBe(id);
    expect(s().datumTool).not.toBeNull();
  });
});

describe('plan region parts', () => {
  it('lists node, edge and region on the outline, in that order', () => {
    const m = emptyModel();
    m.planRegions = {
      r1: { id: 'r1', levelId: LEVEL_0_ID, outline: [[0, 0], [2000, 0], [2000, 2000], [0, 2000]], cutHeight: 1200 } as never,
    };
    const at = (p: [number, number]) =>
      pickCandidatesAt(m, p, 50, null, null, LEVEL_0_ID)
        .map((r) => r.candidate)
        .filter((c) => c.kind === 'planRegion');
    expect(at([1000, 10])).toEqual([
      { kind: 'planRegion', id: 'r1', edge: 0 },
      { kind: 'planRegion', id: 'r1' },
    ]);
    const corner = at([2010, 10]);
    expect(corner[0]).toEqual({ kind: 'planRegion', id: 'r1', vertex: 1 });
    expect(corner.map((c) => Object.keys(c).length)).toEqual([3, 3, 2]);
    expect(sameCandidate(corner[0], corner[2])).toBe(false);
    expect(sameCandidate(corner[1], { kind: 'planRegion', id: 'r1', edge: (corner[1] as { edge: number }).edge })).toBe(true);
  });
});
