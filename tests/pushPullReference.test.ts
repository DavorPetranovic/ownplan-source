// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * Push to distance, through the real store: during a push/pull a click on a
 * snapped point sets the reference (its depth along the push direction is the
 * distance the snap locked), the typed distance D is measured from it on the
 * side the cursor is on, and the commit lands at `along + side * D` in one
 * undo step. Every 2D target kind and the 3D face; an unsnapped click applies
 * at once; a refused push stays armed with its reference; Escape steps back
 * the reference, then the pull, then the Push/pull tool.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createOpening, createWall, emptyModel, splitMultiRunWalls, LEVEL_0_ID, type Freeform, type Ray3, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { createPushPullSlice, followRefSide, newPushPullRef, pushPullAxis, pushPullBoxValue, PUSHPULL_NUMBER_NOTICE } from '@state/slices/pushpull';
import { handleGlobalKey } from '@ui/globalKeys';
import { PUSHPULL_DISTANCE_HINT, PUSHPULL_HINT, PUSHPULL_REF_HINT, commandHint } from '@ui/StatusBar';
import { getCommand } from '../src/ui/commands';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const steps = () => s().history.past.length;
const press = (key: string): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key, cancelable: true });
  handleGlobalKey(s(), e);
  return e;
};
const SNAP = 50; // snap reach (mm)
/** A straight line the plan snaps to (a reference candidate, as the overlay gathers them). */
const line = (a: [number, number], b: [number, number]) => [{ start: a, end: b }];

describe('the reference (pure)', () => {
  it('D runs towards where the face stands; the cursor sets the side; a typed D is unsigned', () => {
    expect(newPushPullRef([0, 0, 0], 1000).side).toBe(-1);
    expect(newPushPullRef([0, 0, 0], -1000).side).toBe(1);
    expect(newPushPullRef([0, 0, 0], 0).side).toBe(1);
    const ref = newPushPullRef([0, 0, 0], 1000);
    expect(followRefSide(ref, 1300).side).toBe(1);
    expect(followRefSide(ref, 700).side).toBe(-1);
    expect(followRefSide(ref, 1000)).toBe(ref); // on the reference: unchanged
    expect(pushPullBoxValue({ distance: 700, ref })).toBe(300);
    expect(pushPullBoxValue({ distance: -250 })).toBe(-250);
  });
});

describe('push to distance in the plan', () => {
  /** A 1 m square region drawn in a revolve space; its bottom edge runs along +X (left normal +Y). */
  const square = () => {
    s().addRevolveSpace();
    s().startDrawRegion('polygon');
    ([[0, 0], [1000, 0], [1000, 1000], [0, 1000]] as [number, number][]).forEach((p) => s().addDrawPoint(p));
    s().closeDraw();
    return Object.values(s().model.edges).find((e) => e.start[1] === 0 && e.end[1] === 0)!.id;
  };
  const ys = () => Object.values(s().model.edges).flatMap((e) => [e.start[1], e.end[1]]);

  it('edge: a click on a snapped corner sets the reference; D on either side commits along + side * D in one undo step', () => {
    const edgeId = square();
    for (const [cursor, side, expected] of [
      [[500, 700], -1, 600],
      [[500, 1300], 1, 1400],
    ] as const) {
      s().startPushPull(edgeId);
      s().markPushPullToDistance();
      expect(commandHint(s())).toBe(PUSHPULL_DISTANCE_HINT);
      s().pushPullCursor([1000, 1000], SNAP); // the square's own top corner
      expect(s().pushpull?.snap).not.toBeNull();
      expect(s().pushpull?.distance).toBe(1000);
      const model = s().model;
      s().pushPullClick();
      expect(s().model).toBe(model); // the click set the reference, it applied nothing
      expect(s().pushpull).toMatchObject({ ref: { point: [1000, 1000, 0], along: 1000 }, keyboard: false, focus: true });
      expect(pushPullBoxValue(s().pushpull!)).toBe(0);
      expect(commandHint(s())).toBe(PUSHPULL_REF_HINT);
      s().pushPullCursor([...cursor], SNAP);
      expect(s().pushpull?.ref?.side).toBe(side);
      expect(pushPullBoxValue(s().pushpull!)).toBe(300);
      const before = steps();
      s().setPushPullRefDistance(400);
      expect(s().pushpull?.distance).toBe(expected);
      s().pushPullClick(); // with a reference a click applies
      expect(s().pushpull).toBeNull();
      expect(steps()).toBe(before + 1);
      expect(ys()).toContain(expected);
      s().undo();
      expect(ys()).not.toContain(expected);
    }
  });

  it('a plain push/pull applies on a snapped click (no reference step: that is Push/Pull to Distance)', () => {
    const edgeId = square();
    s().startPushPull(edgeId);
    expect(commandHint(s())).toBe(PUSHPULL_HINT);
    s().pushPullCursor([1000, 1000], SNAP);
    expect(s().pushpull?.snap).not.toBeNull();
    s().setPushPullRef();
    expect(s().pushpull?.ref).toBeUndefined();
    s().pushPullClick();
    expect(s().pushpull).toBeNull();
    expect(ys()).toContain(1000);
  });

  it('an unsnapped click applies at once; with nothing snapped setPushPullRef does nothing', () => {
    const edgeId = square();
    s().startPushPull(edgeId);
    s().markPushPullToDistance();
    s().pushPullCursor([500, 300], SNAP);
    expect(s().pushpull?.snap).toBeNull();
    s().setPushPullRef();
    expect(s().pushpull?.ref).toBeUndefined();
    s().pushPullClick();
    expect(s().pushpull).toBeNull();
    expect(ys()).toContain(300);
  });

  it('a flush push is click on the snap, then Enter (D is 0); Escape steps back the reference, then the pull', () => {
    const edgeId = square();
    s().startPushPull(edgeId);
    s().markPushPullToDistance();
    s().pushPullCursor([500, 1500], SNAP, line([-1000, 1500], [3000, 1500]));
    s().pushPullClick();
    expect(s().pushpull?.ref?.along).toBe(1500);
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(s().pushpull).not.toBeNull();
    expect(s().pushpull?.ref).toBeUndefined();
    expect(s().pushpull?.focus).toBe(false);
    press('Escape');
    expect(s().pushpull).toBeNull();

    s().startPushPull(edgeId);
    s().markPushPullToDistance();
    s().pushPullCursor([500, 1500], SNAP, line([-1000, 1500], [3000, 1500]));
    s().pushPullClick();
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(s().pushpull).toBeNull();
    expect(ys()).toContain(1500);
  });

  it('Tab focuses the distance box and freezes the cursor; a box with no number refuses Enter with a notice', () => {
    const edgeId = square();
    s().startPushPull(edgeId);
    s().markPushPullToDistance();
    s().pushPullCursor([500, 1500], SNAP, line([-1000, 1500], [3000, 1500]));
    s().pushPullClick();
    s().pushPullCursor([500, 1800], SNAP);
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(s().pushpull).toMatchObject({ focus: true, keyboard: true, ref: { side: 1 } });
    s().pushPullCursor([500, 900], SNAP);
    expect(s().pushpull?.ref?.side).toBe(1); // frozen
    s().setPushPullBox(NaN);
    const model = s().model;
    press('Enter');
    expect(s().notice).toBe(PUSHPULL_NUMBER_NOTICE);
    expect(s().model).toBe(model);
    expect(s().pushpull?.ref).toBeDefined();
    s().setPushPullBox(-200); // a negative flips the side
    expect(s().pushpull?.distance).toBe(1300);
    s().setPushPullBox(null); // an emptied box hands the distance back to the cursor
    expect(s().pushpull?.keyboard).toBe(false);
  });

  it('a wall run: a refused push stays armed with its reference and the notice; the next distance lands', () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [10_000, 0], [10_000, 6_000]], 'W');
    const door = createOpening(m, { wallId, segIndex: 0, distance: 6_000, width: 1_000, kind: 'door' })!;
    const wall2 = splitMultiRunWalls(m).get(wallId)![1];
    useStore.setState({ model: m });
    s().startPushPullWallSegment(wall2, 0); // (10000, 0) -> (10000, 6000): its left normal points -X
    s().markPushPullToDistance();
    s().pushPullCursor([2000, 3000], SNAP, line([2000, -5000], [2000, 9000]));
    s().pushPullClick();
    expect(s().pushpull?.ref).toMatchObject({ along: 8000, side: -1 });
    const model = s().model;
    s().setPushPullRefDistance(4200); // x = 6200: the door no longer fits on the shortened run
    press('Enter');
    expect(s().model).toBe(model);
    expect(s().notice).toMatch(door);
    expect(s().pushpull?.ref?.along).toBe(8000);
    s().setPushPullRefDistance(7500); // x = 9500
    press('Enter');
    expect(s().pushpull).toBeNull();
    expect(s().model.walls[wall2].baseline[0][0]).toBeCloseTo(9500, 6);
  });

  it('a terrain boundary segment', () => {
    const model = emptyModel();
    model.terrains.t = { id: 't', name: 'Site', boundary: [[0, 0, 0], [9000, 0, 0], [9000, 6000, 0], [0, 6000, 0]], points: {}, contours: {}, regions: {} };
    useStore.setState({ model, activeLevelId: LEVEL_0_ID });
    s().startPushPullTerrainBoundary('t', 0);
    s().markPushPullToDistance();
    s().pushPullCursor([4500, 2000], SNAP, line([-1000, 2000], [20000, 2000]));
    s().pushPullClick();
    expect(s().pushpull?.ref?.along).toBe(2000);
    s().setPushPullRefDistance(500);
    s().commitPushPull();
    expect(s().model.terrains.t.boundary[0][1]).toBe(1500);
  });

  it('a plan region edge', () => {
    const model = emptyModel();
    model.planRegions = { r1: { id: 'r1', levelId: LEVEL_0_ID, outline: [[0, 0], [2000, 0], [2000, 2000], [0, 2000]], cutHeight: 2100, name: 'M' } };
    useStore.setState({ model, activeLevelId: LEVEL_0_ID });
    s().startPushPullPlanRegion('r1', 0);
    s().markPushPullToDistance();
    s().pushPullCursor([1000, 2000], SNAP, line([-1000, 2000], [3000, 2000]));
    s().pushPullClick();
    expect(s().pushpull?.ref).toMatchObject({ point: [1000, 2000, 0], along: 2000, side: -1 });
    s().pushPullCursor([1000, 2600], SNAP);
    s().setPushPullRefDistance(500); // the cursor stood beyond the reference: 2500
    s().commitPushPull();
    expect(s().model.planRegions!.r1.outline[0]).toEqual([0, 2500]);
  });

  it('an underlay boundary edge', () => {
    s().addItem('drawing-2d');
    const id = s().addReference({
      name: 'aerial.png',
      kind: 'image',
      image: { mime: 'image/jpeg', data: 'aGVsbG8=', width: 400, height: 300 },
      placement: { x: 1000, y: 500, scale: 0.5, rotation: 0 },
    });
    s().startPushPullReferenceEdge(id, 0, 1); // (1200, 500) -> (1200, 650): its left normal points -X
    s().markPushPullToDistance();
    s().pushPullCursor([1100, 575], SNAP, line([1100, 0], [1100, 2000]));
    s().pushPullClick();
    expect(s().pushpull?.ref?.along).toBe(100);
    s().setPushPullRefDistance(20); // x = 1120
    s().commitPushPull();
    expect(s().model.references[id].clip?.outer).toEqual([[0, 0], [240, 0], [240, 300], [0, 300]]);
  });
});

describe('a refused edge push stays armed (store harness, its commit refuses every edit)', () => {
  it('keeps the pull and the reference', () => {
    const model: SceneModel = emptyModel();
    model.edges.e = { id: 'e', start: [0, 0], end: [1000, 0] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let state: any = { model, history: { past: [], future: [] }, setNotice: () => {} };
    const set = (patch: object) => (state = { ...state, ...patch });
    const get = () => state;
    Object.assign(state, createPushPullSlice(set as never, get as never, (() => {}) as never));
    state.startPushPull('e');
    state.markPushPullToDistance();
    state.pushpull = { ...state.pushpull, snap: { point: [0, 800], kind: 'vertex', guides: [] }, distance: 800 };
    state.pushPullClick();
    expect(state.pushpull.ref).toMatchObject({ along: 800 });
    state.setPushPullRefDistance(300);
    state.commitPushPull();
    expect(state.pushpull).toMatchObject({ distance: 500, ref: { along: 800 } });
    expect(state.model).toBe(model);
  });
});

describe('push to distance on a face of a free form', () => {
  const down = (x: number, y: number): Ray3 => ({ origin: [x, y, 50000], dir: [0, 0, -1] });
  const click = (x: number, y: number) => s().freeformToolClick({ ray: down(x, y) });
  /** A level ray passing over the 4 x 3 m face's middle at height z. */
  const level = (z: number): Ray3 => ({ origin: [-9000, 1500, z], dir: [1, 0, 0] });
  const only = (): Freeform => Object.values(s().model.freeforms ?? {})[0];
  const top = () => Math.max(...only().vertices.map((v) => v[2]));
  /** A 4 x 3 x 3 m box drawn with the tool, its edit mode open; face 0 is its top. */
  const box = (): Freeform => {
    s().setViewportLayout('3d');
    s().startFreeformTool();
    click(0, 0);
    click(0, 0);
    click(4000, 3000);
    s().cancelFreeformTool();
    const ff = only();
    s().startPushPullFreeformFace(ff.id, 0);
    s().markPushPullToDistance();
    s().setPushPullDistance(3000);
    s().commitPushPull();
    return only();
  };

  it('the snap point reaches the store; a click there sets the reference; D on either side commits in one undo step', () => {
    const ff = box();
    for (const [z, side, expected] of [
      [4000, -1, 4500],
      [6000, 1, 5500],
    ] as const) {
      s().startPushPullFreeformFace(ff.id, 0);
      s().markPushPullToDistance();
      expect(pushPullAxis(s())?.normal).toEqual([0, 0, 1]);
      s().pushPullCursor3d(level(5000.4), [9000, 9000, 5000]);
      expect(s().pushpull).toMatchObject({ distance: 2000, snap3: [9000, 9000, 5000] });
      const model = s().model;
      s().pushPullClick();
      expect(s().model).toBe(model);
      expect(s().pushpull?.ref).toEqual({ point: [9000, 9000, 5000], along: 2000, side: -1 });
      expect(commandHint(s())).toBe(PUSHPULL_REF_HINT);
      s().pushPullCursor3d(level(z));
      expect(s().pushpull?.ref?.side).toBe(side);
      expect(s().pushpull?.snap3).toBeNull();
      const before = steps();
      s().setPushPullRefDistance(500);
      s().pushPullClick();
      expect(s().pushpull).toBeNull();
      expect(steps()).toBe(before + 1);
      expect(top()).toBe(expected);
      s().undo();
      expect(top()).toBe(3000);
    }
  });

  it('the cursor rounds D from the reference, so the D shown is the D applied', () => {
    const ff = box();
    s().startPushPullFreeformFace(ff.id, 0);
    s().markPushPullToDistance();
    s().pushPullCursor3d(level(4234.4), [9000, 9000, 4234.4]); // a reference off the mm grid
    s().pushPullClick();
    expect(s().pushpull?.ref?.along).toBeCloseTo(1234.4, 9);
    s().pushPullCursor3d(level(4534)); // 299.6 from the reference
    expect(pushPullBoxValue(s().pushpull!)).toBeCloseTo(300, 9);
    s().pushPullClick();
    expect(top()).toBeCloseTo(4534.4, 6);
  });

  it('Tab clears the 3D snap marker, as it clears the plan snap', () => {
    const ff = box();
    s().startPushPullFreeformFace(ff.id, 0);
    s().markPushPullToDistance();
    s().pushPullCursor3d(level(5000), [9000, 9000, 5000]);
    expect(s().pushpull?.snap3).toEqual([9000, 9000, 5000]);
    press('Tab');
    expect(s().pushpull).toMatchObject({ keyboard: true, snap3: null });
  });

  it('Undo or Redo during a pull drops its reference (it measured the model before); the pull stays', () => {
    const ff = box();
    s().startPushPullFreeformFace(ff.id, 0);
    s().markPushPullToDistance();
    s().setPushPullDistance(500);
    s().commitPushPull(); // top at 3500
    s().startPushPullFreeformFace(ff.id, 0);
    s().markPushPullToDistance();
    s().pushPullCursor3d(level(5000), [9000, 9000, 5000]);
    s().pushPullClick();
    expect(s().pushpull?.ref?.along).toBe(1500);
    s().undo();
    expect(top()).toBe(3000);
    expect(s().pushpull).toMatchObject({ target: { kind: 'freeformFace', id: ff.id, face: 0 }, keyboard: false, focus: false });
    expect(s().pushpull?.ref).toBeUndefined();
    s().pushPullCursor3d(level(5000), [9000, 9000, 5000]);
    s().pushPullClick();
    expect(s().pushpull?.ref?.along).toBe(2000);
    s().redo();
    expect(top()).toBe(3500);
    expect(s().pushpull?.ref).toBeUndefined();
  });

  it('a snap change at an equal distance still lands in the store', () => {
    const ff = box();
    s().startPushPullFreeformFace(ff.id, 0);
    s().markPushPullToDistance();
    s().pushPullCursor3d(level(5000));
    expect(s().pushpull).toMatchObject({ distance: 2000, snap3: null });
    s().pushPullCursor3d(level(5000), [100, 100, 5000]);
    expect(s().pushpull?.snap3).toEqual([100, 100, 5000]);
  });

  it('Push/Pull Face applies on a snapped click; Push/Pull to Distance is its own toolbox command and sets the reference', () => {
    const ff = box();
    const plain = getCommand('model.freeformPushPull')!;
    const toDistance = getCommand('model.freeformPushPullDistance')!;
    plain.run(s());
    expect(plain.active?.(s())).toBe(true);
    expect(toDistance.active?.(s())).toBe(false);
    s().pickFreeformFace(ff.id, 0, 10, 10);
    s().pushPullCursor3d(level(100), [9000, 9000, 2000]);
    expect(s().pushpull?.distance).toBe(-1000);
    s().pushPullClick();
    expect(s().pushpull).toBeNull(); // applied: the snap only gave the distance
    expect(s().freeformPushPullArmed).toBe(true);
    toDistance.run(s());
    expect(toDistance.active?.(s())).toBe(true);
    expect(plain.active?.(s())).toBe(false);
    expect(commandHint(s())).toMatch(/to distance/);
    s().pickFreeformFace(ff.id, 1, 10, 10);
    expect(s().pushpull?.toDistance).toBe(true);
    s().pushPullCursor3d(level(100), [9000, 9000, 0]);
    s().pushPullClick();
    expect(s().pushpull?.ref).toBeTruthy();
    toDistance.run(s()); // a toggle: off again
    expect(s().freeformPushPullArmed).toBe(false);
  });

  it('a refused depth keeps the reference and posts the notice; Escape steps back the reference, the pull, then the tool', () => {
    const ff = box();
    s().startFreeformPushPull(true);
    s().pickFreeformFace(ff.id, 0, 10, 10);
    useStore.setState({ palette: null });
    s().pushPullCursor3d(level(100), [9000, 9000, 0]); // the bottom's height
    s().pushPullClick();
    expect(s().pushpull?.ref).toMatchObject({ along: -3000, side: 1 });
    useStore.setState({ notice: null });
    press('Enter'); // D = 0: flush with the bottom
    expect(s().notice).toBeTruthy();
    expect(only()).toBe(ff);
    expect(s().pushpull?.ref?.along).toBe(-3000);
    press('Escape');
    expect(s().pushpull?.ref).toBeUndefined();
    expect(s().pushpull?.target).toEqual({ kind: 'freeformFace', id: ff.id, face: 0 });
    press('Escape');
    expect(s().pushpull).toBeNull();
    expect(s().freeformPushPullArmed).toBe(true);
    press('Escape');
    expect(s().freeformPushPullArmed).toBe(false);
  });
});
