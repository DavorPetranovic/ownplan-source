// @vitest-environment jsdom
/**
 * Openings follow their wall through every baseline edit (BIMCraft adoption
 * scan item 1). Every committed edit re-projects each opening's old world
 * centre onto the new baseline; when the opening no longer fits, the edit is
 * refused with a notice naming it. Covers vertex insert/delete, vertex move,
 * segment push-pull, bulk delete, rigid move/mirror, and the refusal path.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { hostedOpenings } from './helpers/hostedOpening';
import { useStore } from '@state/store';
import { createOpening, createWall, emptyModel, openingSpanPoints, splitMultiRunWalls, type Id, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/**
 * An L of two walls (v77: one wall per run): `wallId` 10 m along +X, then
 * `wall2` 6 m up +Y, joined at (10000, 0), with one door on each.
 */
const setup = () => {
  const m = emptyModel();
  const wallId = createWall(m, [[0, 0], [10_000, 0], [10_000, 6_000]], 'W');
  const doorA = createOpening(m, { wallId, segIndex: 0, distance: 6_000, width: 1_000, kind: 'door' })!;
  const doorB = createOpening(m, { wallId, segIndex: 1, distance: 2_000, width: 1_000, kind: 'door' })!;
  const wall2 = splitMultiRunWalls(m).get(wallId)![1];
  useStore.setState({ model: m });
  return { wallId, wall2, doorA, doorB };
};

const refsOf = (wallIds: Id[]) => ({
  edgeIds: [], extrusionIds: [], revolveIds: [], wallIds, terrainIds: [], groupIds: [],
  annotationIds: [], filledRegionIds: [],
});

const centre = (m: SceneModel, id: Id): [number, number] => {
  const span = openingSpanPoints(m, m.openings![id])!;
  return [(span.start[0] + span.end[0]) / 2, (span.start[1] + span.end[1]) / 2];
};

describe('openings follow wall edits', () => {
  it('node insert splits the wall; each opening keeps its world position', () => {
    const { wallId, wall2, doorA, doorB } = setup();
    s().insertWallVertex(wallId, 0); // splits the wall at x = 5000; door A sits beyond it
    s().cancelMove();
    const m = s().model;
    expect(m.walls[wallId].baseline).toEqual([[0, 0], [5_000, 0]]);
    const half = Object.keys(m.walls).find((id) => id !== wallId && id !== wall2)!;
    expect(m.openings![doorA]).toMatchObject({ wallId: half, segIndex: 0, distance: 1_000 });
    expect(centre(m, doorA)).toEqual([6_500, 0]);
    expect(m.openings![doorB]).toMatchObject({ wallId: wall2, segIndex: 0, distance: 2_000 });
  });

  it('node delete merges the two walls and re-places the openings on the merged run', () => {
    const { wallId, doorA } = setup();
    s().insertWallVertex(wallId, 0); // split at x = 5000 ...
    s().cancelMove();
    s().deleteWallVertex(wallId, 1); // ... and merge again
    const m = s().model;
    expect(m.walls[wallId].baseline).toEqual([[0, 0], [10_000, 0]]);
    expect(m.openings![doorA]).toMatchObject({ wallId, segIndex: 0, distance: 6_000 });
  });

  it('node move carries the joined wall and re-projects its opening', () => {
    const { wallId, wall2, doorB } = setup();
    // Move the corner (vertex 1) 2 m along +X: the joined wall's start follows.
    useStore.setState({
      move: { target: { kind: 'wallVertex', wallId, index: 1 }, base: [10_000, 0], dx: 2_000, dy: 0, keyboard: true },
    });
    s().commitMove();
    const m = s().model;
    expect(m.walls[wallId].baseline[1]).toEqual([12_000, 0]);
    expect(m.walls[wall2].baseline[0]).toEqual([12_000, 0]);
    const c = centre(m, doorB);
    // The door's old centre (10000, 2500) projects onto the new run 1.
    // (perpendicular foot: the move from the old centre is normal to the run).
    const run = [10_000 - 12_000, 6_000 - 0];
    expect((c[0] - 10_000) * run[0] + (c[1] - 2_500) * run[1]).toBeCloseTo(0, 1);
    // …and the span lies on the new run (between its endpoints).
    const o = m.openings![doorB];
    expect(o.segIndex).toBe(0);
    expect(o.distance).toBeGreaterThan(0);
  });

  it('segment push-pull keeps the opening on the pushed run; the joined wall stretches', () => {
    const { wallId, wall2, doorA } = setup();
    useStore.setState({ pushpull: { target: { kind: 'wallSegment', wallId, segIndex: 0 }, distance: -500 } as never });
    s().commitPushPull();
    const m = s().model;
    expect(m.walls[wallId].baseline[0][1]).toBeCloseTo(-500, 6);
    expect(m.openings![doorA].distance).toBeCloseTo(6_000, 6);
    expect(centre(m, doorA)[1]).toBeCloseTo(-500, 6);
    // The joined wall's start slid along it to the pushed run's new end.
    expect(m.walls[wall2].baseline[0][0]).toBeCloseTo(10_000, 6);
    expect(m.walls[wall2].baseline[0][1]).toBeCloseTo(-500, 6);
  });

  it('refuses an edit that leaves an opening without room, naming it', () => {
    const { wallId, doorA } = setup();
    const before = s().model;
    // Drag the corner back to x = 6200: run 0 becomes 6.2 m, door A's centre (6500) is past its end.
    useStore.setState({
      move: { target: { kind: 'wallVertex', wallId, index: 1 }, base: [10_000, 0], dx: -3_800, dy: 0, keyboard: true },
    });
    s().commitMove();
    expect(s().model).toBe(before); // nothing committed
    expect(s().notice).toMatch(doorA);
  });

  it('bulk delete drops the deleted wall’s openings', () => {
    const { wallId, doorB } = setup();
    useStore.setState({ multiSelection: [{ kind: 'wall', id: wallId }] as never });
    s().deleteSelection();
    expect(s().model.walls[wallId]).toBeUndefined();
    expect(Object.keys(s().model.openings ?? {})).toEqual([doorB]);
  });

  it('mirror + copy carries the openings onto the mirrored clone', () => {
    const { wallId, wall2, doorA } = setup();
    s().startSelectionMirror(refsOf([wallId, wall2]), true);
    s().addMirrorPoint([0, -1_000]);
    s().addMirrorPoint([1, -1_000]);
    const m = s().model;
    const clones = Object.keys(m.walls).filter((id) => id !== wallId && id !== wall2);
    expect(clones).toHaveLength(2);
    const cloned = hostedOpenings(m).filter((o) => clones.includes(o.wallId));
    expect(cloned).toHaveLength(2);
    expect(cloned.find((o) => o.distance === 6_000)).toMatchObject({ segIndex: 0, flipSwing: true });
    expect(m.openings![doorA].flipSwing).toBeUndefined(); // the original is untouched
  });

  it('a rigid move keeps segIndex and distance', () => {
    const { wallId, wall2, doorA, doorB } = setup();
    const refs = refsOf([wallId, wall2]);
    useStore.setState({ move: { target: { kind: 'selection', refs }, base: [0, 0], dx: 300, dy: 700, keyboard: true } });
    s().commitMove();
    const m = s().model;
    expect(m.openings![doorA]).toMatchObject({ segIndex: 0, distance: 6_000 });
    expect(m.openings![doorB]).toMatchObject({ wallId: wall2, segIndex: 0, distance: 2_000 });
    expect(centre(m, doorA)).toEqual([6_800, 700]);
  });

  it('an in-place mirror keeps segIndex/distance and toggles flipSwing', () => {
    const { wallId, doorA } = setup();
    s().startSelectionMirror(refsOf([wallId]));
    s().addMirrorPoint([0, -1_000]);
    s().addMirrorPoint([1, -1_000]);
    const m = s().model;
    expect(m.walls[wallId].baseline[0]).toEqual([0, -2_000]);
    expect(m.openings![doorA]).toMatchObject({ segIndex: 0, distance: 6_000, flipSwing: true });
  });
});
