import './ui/indexedDBStub'; // must load before @state/store
/**
 * Stair anchor point (Dev Note 9c5a7b97: "Stairs should also have an anchor
 * point that user can move... Moving it needs general snapping ability"). The
 * anchor is the point Move holds the stair by and a change of direction turns
 * it about; Move anchor re-places it on the stair, which stays where it is.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  createStair,
  createWall,
  stairAnchorPoint,
  stairLocalPoint,
  stairPlanGeometry,
  serializeModel,
  deserializeModel,
  LEVEL_0_ID,
} from '@core/index';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const near = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;

/** One stair at (1000, 1000) climbing +Y: 900 wide, 250 going, 17 risers. */
const setup = () => {
  const m = emptyModel();
  const id = createStair(m, { position: [1000, 1000], rotation: Math.PI / 2 });
  createWall(m, [[5000, 5000], [9000, 5000]], 'W', { thickness: 200 });
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
  return id;
};

describe('stair anchor point', () => {
  it('defaults to the middle of the first riser, with nothing stored', () => {
    const id = setup();
    const st = s().model.stairs![id];
    expect(st.anchor).toBeUndefined();
    expect(near(stairAnchorPoint(st), [1000, 1000])).toBe(true);
  });

  it('Move anchor lands on a corner of the stair; the stair does not move', () => {
    const id = setup();
    const before = stairPlanGeometry(s().model.stairs![id]);
    // The near-left corner of the footprint: climbing +Y, left is -X.
    const corner = before.outline[0];
    expect(near(corner, [550, 1000])).toBe(true);
    s().startMoveStairAnchor(id);
    expect(s().move).toMatchObject({ target: { kind: 'stairAnchor', id }, base: [1000, 1000] });
    s().moveCursor([corner[0] + 12, corner[1] - 9], false, 50, []);
    expect(s().move!.snap?.kind).toBe('vertex');
    s().commitMove();
    const st = s().model.stairs![id];
    expect(near(stairAnchorPoint(st), corner)).toBe(true);
    expect(near(st.anchor!, [0, 450])).toBe(true); // along 0, 450 to the left
    expect(st.position).toEqual([1000, 1000]);
    expect(stairPlanGeometry(st)).toEqual(before);
  });

  it('lands on a tread node, and on geometry off the stair', () => {
    const id = setup();
    const g = stairPlanGeometry(s().model.stairs![id]);
    const node = g.treads[3][1];
    s().startMoveStairAnchor(id);
    s().moveCursor([node[0] - 10, node[1] + 8], false, 50, []);
    s().commitMove();
    expect(near(stairAnchorPoint(s().model.stairs![id]), node)).toBe(true);
    s().startMoveStairAnchor(id);
    s().moveCursor([5000 + 15, 5000 - 10], false, 50, []);
    s().commitMove();
    expect(near(stairAnchorPoint(s().model.stairs![id]), [5000, 5000])).toBe(true);
    expect(s().model.stairs![id].position).toEqual([1000, 1000]);
  });

  it('Move takes a base point like any element; the anchor travels with the stair', () => {
    const id = setup();
    useStore.setState({ model: { ...s().model, stairs: { [id]: { ...s().model.stairs![id], anchor: [0, 450] } } } });
    s().startMoveStair(id);
    expect(s().move!.base).toBeNull();
    s().setMoveBase([1000, 1000]);
    s().setMoveDelta('x', 500);
    s().setMoveDelta('y', 0);
    s().commitMove();
    const st = s().model.stairs![id];
    expect(st.position).toEqual([1500, 1000]);
    expect(near(st.anchor!, [0, 450])).toBe(true);
    expect(near(stairAnchorPoint(st), [1050, 1000])).toBe(true);
  });

  it('a new direction turns the stair about its anchor', () => {
    const id = setup();
    useStore.setState({ model: { ...s().model, stairs: { [id]: { ...s().model.stairs![id], anchor: [0, 450] } } } });
    const pivot = stairAnchorPoint(s().model.stairs![id]);
    s().updateStair(id, { rotation: 0 });
    const st = s().model.stairs![id];
    expect(st.rotation).toBe(0);
    expect(near(stairAnchorPoint(st), pivot)).toBe(true);
    expect(near(st.position, [550, 550])).toBe(true);
    // The anchor is still the same corner of the footprint.
    expect(near(stairPlanGeometry(st).outline[0], pivot)).toBe(true);
  });

  it('with the default anchor a new direction keeps the base point, as before', () => {
    const id = setup();
    s().updateStair(id, { rotation: 0 });
    expect(s().model.stairs![id].position).toEqual([1000, 1000]);
  });

  it('putting the anchor back on the middle of the first riser stores nothing', () => {
    const id = setup();
    useStore.setState({ model: { ...s().model, stairs: { [id]: { ...s().model.stairs![id], anchor: [0, 450] } } } });
    s().startMoveStairAnchor(id);
    s().setMoveDelta('x', 450);
    s().setMoveDelta('y', 0);
    s().commitMove();
    expect(s().model.stairs![id].anchor).toBeUndefined();
  });

  it('the local frame round-trips at any direction', () => {
    const m = emptyModel();
    const id = createStair(m, { position: [300, -200], rotation: 0.7 });
    const st = { ...m.stairs![id], anchor: [1250, -300] as [number, number] };
    expect(near(stairLocalPoint(st, stairAnchorPoint(st)), [1250, -300])).toBe(true);
  });

  it('survives save and load', () => {
    const id = setup();
    const m = structuredClone(s().model);
    m.stairs![id].anchor = [500, -450];
    const back = deserializeModel(serializeModel(m));
    expect(back.stairs![id].anchor).toEqual([500, -450]);
  });
});
