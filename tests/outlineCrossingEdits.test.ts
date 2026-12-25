// @vitest-environment jsdom
/**
 * Editing a plan region or a terrain outline refuses a shape that crosses
 * itself, as the draw tool does (2026-11-28 review): nothing is stored, the
 * notice says why, and a running Move or push/pull stays armed.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyModel, LEVEL_0_ID } from '@core/index';
import { useStore } from '@state/store';
import { SELF_CROSSING_NOTICE } from '@state/slices/draw';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
type P = [number, number];
/** A C: vertex 3 pulled past the lower arm crosses; so does deleting vertex 4. */
const C: P[] = [[0, 0], [4000, 0], [4000, 1000], [1000, 1000], [1000, 3000], [4000, 3000], [4000, 4000], [0, 4000]];
const BOW: P[] = [[0, 0], [4000, 0], [0, 4000], [4000, 4000]];
const put = (ring: P[]) => {
  const model = emptyModel();
  model.planRegions = { r: { id: 'r', levelId: LEVEL_0_ID, outline: ring.map((p) => [...p] as P), cutHeight: 2100, name: 'R' } };
  model.terrains.t = { id: 't', name: 'T', boundary: ring.map((p) => [p[0], p[1], 0]), points: {}, contours: {}, regions: {} };
  useStore.setState({ model, activeLevelId: LEVEL_0_ID, notice: null });
};
beforeEach(() => put(C));
afterEach(() => useStore.setState(INITIAL_STATE, true));
const region = () => s().model.planRegions!.r.outline;
const boundary = () => s().model.terrains.t.boundary.map((p) => [p[0], p[1]]);
const refused = (get: () => unknown, past: number, ring: P[] = C) => {
  expect(get()).toEqual(ring);
  expect(s().history.past.length).toBe(past);
  expect(s().notice).toBe(SELF_CROSSING_NOTICE);
};

describe('plan region outline', () => {
  it('a dragged corner, and a direct outline write', () => {
    const past = s().history.past.length;
    s().movePlanRegionVertex('r', 3, [2000, -500]);
    refused(region, past);
    useStore.setState({ notice: null });
    s().updatePlanRegion('r', { outline: BOW });
    refused(region, past);
    s().movePlanRegionVertex('r', 3, [1500, 1200]);
    expect(region()[3]).toEqual([1500, 1200]);
  });

  it('the rest of a refused patch is not written either; a name edit alone is', () => {
    s().updatePlanRegion('r', { outline: BOW, name: 'X' });
    expect(s().model.planRegions!.r.name).toBe('R');
    s().updatePlanRegion('r', { name: 'X' });
    expect(s().model.planRegions!.r.name).toBe('X');
  });

  it('Move stays armed for another destination', () => {
    const past = s().history.past.length;
    s().startMovePlanRegionVertex('r', 3);
    s().setMoveDelta('x', 1000);
    s().setMoveDelta('y', -1500);
    s().commitMove();
    refused(region, past);
    expect(s().move).not.toBeNull();
    s().setMoveDelta('y', 200);
    s().commitMove();
    expect(region()[3]).toEqual([2000, 1200]);
    expect(s().move).toBeNull();
  });

  it('push/pull stays armed', () => {
    const past = s().history.past.length;
    s().startPushPullPlanRegion('r', 3); // the inner back edge, pushed out past the arms' feet
    s().setPushPullDistance(1500);
    s().commitPushPull();
    refused(region, past);
    expect(s().pushpull).not.toBeNull();
  });

  it('a deleted corner', () => {
    // Deleting vertex 0 of this ring closes it straight through vertex 2's notch.
    const ring: P[] = [[-3000, 2000], [0, 0], [4000, 0], [-1000, 2000], [4000, 4000], [0, 4000]];
    put(ring);
    const past = s().history.past.length;
    expect(s().deletePlanRegionVertex('r', 0)).toBe(true); // handled: no "keeps 3 corners" message
    refused(region, past, ring);
  });

  it('an outline that already crosses can still be repaired step by step', () => {
    put(BOW);
    s().movePlanRegionVertex('r', 2, [0, 5000]); // still crossing
    expect(region()[2]).toEqual([0, 5000]);
    expect(s().notice).toBeNull();
    s().movePlanRegionVertex('r', 2, [4000, 4000]);
    s().movePlanRegionVertex('r', 3, [0, 4000]);
    expect(region()).toEqual([[0, 0], [4000, 0], [4000, 4000], [0, 4000]]);
  });
});

describe('terrain outline', () => {
  it('Move of a boundary vertex stays armed', () => {
    const past = s().history.past.length;
    s().startMoveBoundaryVertex('t', 3);
    s().setMoveDelta('x', 1000);
    s().setMoveDelta('y', -1500);
    s().commitMove();
    refused(boundary, past);
    expect(s().move).not.toBeNull();
    s().setMoveDelta('y', 200);
    s().commitMove();
    expect(boundary()[3]).toEqual([2000, 1200]);
    expect(s().move).toBeNull();
  });

  it('push/pull of a boundary segment, and of a hole rim', () => {
    const past = s().history.past.length;
    s().startPushPullTerrainBoundary('t', 3);
    s().setPushPullDistance(1500);
    s().commitPushPull();
    refused(boundary, past);
    expect(s().pushpull).not.toBeNull();
    s().cancelPushPull();

    const m = structuredClone(s().model);
    m.terrains.t.holes = [C.map((p) => [p[0] / 10 + 200, p[1] / 10 + 200, 0])];
    const holes = structuredClone(m.terrains.t.holes);
    useStore.setState({ model: m, notice: null });
    s().startPushPullTerrainBoundary('t', 3, 0);
    s().setPushPullDistance(150);
    s().commitPushPull();
    expect(s().model.terrains.t.holes).toEqual(holes);
    expect(s().notice).toBe(SELF_CROSSING_NOTICE);
  });

  it('a deleted vertex', () => {
    const ring: P[] = [[-3000, 2000], [0, 0], [4000, 0], [-1000, 2000], [4000, 4000], [0, 4000]];
    put(ring);
    const past = s().history.past.length;
    expect(s().deleteBoundaryVertex('t', 0)).toBe(false);
    refused(boundary, past, ring);
  });

  it('a clean push/pull and delete still land', () => {
    s().startPushPullTerrainBoundary('t', 0);
    s().setPushPullDistance(-500);
    s().commitPushPull();
    expect(boundary()[0]).toEqual([0, -500]);
    expect(s().deleteBoundaryVertex('t', 1)).toBe(true);
  });
});
