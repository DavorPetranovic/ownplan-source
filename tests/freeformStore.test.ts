// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * The Free form interaction, driven through the real store with rays (no
 * canvas): the tool draws a face on the storey's floor plane or on a face of
 * the free form in edit, the edit mode opens and closes, push/pull moves a
 * face by the 3D cursor or a typed distance, and Escape steps out in order.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { freeformVolume, isClosedSolid, type Freeform, type Ray3 } from '@core/index';
import { faceNormal, facePlane, loopPoints } from '@core/freeform';
import type { Vec3 } from '@core/geometry/vec3';
import { useStore } from '@state/store';
import { freeformRectangle, freeformSelectedFace, freeformToolOutline } from '@state/slices/freeformTool';
import { axisLockAnchorOf, axisLockRunning } from '@state/axisLock';
import { handleGlobalKey } from '@ui/globalKeys';
import { hintWithLock } from '@ui/StatusBar';
import { getCommand } from '../src/ui/commands';
import { commandRunning } from '../src/ui/commands/planTools';
import { gestureArmed3d } from '../src/render/scene3d/emptyClick3d';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** A ray straight down onto (x, y). */
const down = (x: number, y: number): Ray3 => ({ origin: [x, y, 50000], dir: [0, 0, -1] });
const click = (x: number, y: number) => s().freeformToolClick({ ray: down(x, y) });
/** The click of "pick a plane" over empty space: it picks the active storey's floor plane. */
const pickFloor = () => s().freeformToolClick({ ray: down(0, 0) });
/** The click of "pick a plane" on face `face` of free form `id`, as the 3D view reports the face under the cursor. */
const pickFace = (id: string, face: number, point: Vec3, ray: Ray3 = down(point[0], point[1])) => {
  const ff = s().model.freeforms![id];
  s().freeformToolClick({ ray, planeHit: { plane: facePlane(ff, face), point, outline: [loopPoints(ff, ff.faces[face].loop)], source: { freeformId: id, face } } });
};
const freeforms = (): Freeform[] => Object.values(s().model.freeforms ?? {});
const only = (): Freeform => {
  expect(freeforms()).toHaveLength(1);
  return freeforms()[0];
};
const press = (key: string): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key, cancelable: true });
  handleGlobalKey(s(), e);
  return e;
};
const steps = () => s().history.past.length;

/** Draws a 4 x 3 m rectangle on the ground with the tool; returns the free form. */
const drawRectangle = (): Freeform => {
  s().startFreeformTool();
  pickFloor();
  click(0, 0);
  click(4000, 3000);
  return only();
};

/** The rectangle of {@link drawRectangle} pulled up 3 m into a box. */
const drawBox = (): Freeform => {
  const ff = drawRectangle();
  s().cancelFreeformTool();
  s().startPushPullFreeformFace(ff.id, 0);
  s().setPushPullDistance(3000);
  s().commitPushPull();
  return only();
};

describe('Free form tool: a rectangle on the ground', () => {
  it('two clicks make a free form, open its edit mode and keep the tool armed; one undo removes it and ends the edit mode', () => {
    const before = steps();
    s().startFreeformTool();
    expect(s().freeformTool).toMatchObject({ shape: 'rectangle', plane: null, points: [] });
    // Pick a plane first: over empty space the candidate is the storey's floor, and the click places no point.
    s().freeformToolCursor({ ray: down(700, 300) });
    expect(s().freeformTool).toMatchObject({ plane: null, candidate: { onFloor: true, hostFace: null, point: [700, 300, 0] } });
    expect(s().freeformTool?.candidate?.outline[0]).toHaveLength(4);
    pickFloor();
    expect(s().freeformTool).toMatchObject({ plane: { origin: [0, 0, 0], normal: [0, 0, 1] }, onFloor: true, candidate: null, points: [] });
    click(0, 0);
    expect(s().freeformTool?.points).toEqual([[0, 0, 0]]);
    expect(s().freeformTool?.plane).toEqual({ origin: [0, 0, 0], normal: [0, 0, 1] });
    expect(freeforms()).toHaveLength(0);
    s().freeformToolCursor({ ray: down(2000, 1000) });
    expect(freeformToolOutline(s().freeformTool!)).toEqual([[0, 0, 0], [2000, 0, 0], [2000, 1000, 0], [0, 1000, 0]]);
    click(4000, 3000);

    const ff = only();
    expect(ff.faces).toHaveLength(1);
    expect(ff.vertices).toHaveLength(4);
    expect(ff.name).toBe('Free form 1');
    expect(ff.levelId).toBe(s().activeLevelId);
    expect(s().freeformEditId).toBe(ff.id);
    expect(s().freeformTool).toMatchObject({ shape: 'rectangle', plane: null, hostFace: null, points: [] });
    expect(steps()).toBe(before + 1);

    s().undo();
    expect(freeforms()).toHaveLength(0);
    expect(s().freeformEditId).toBeNull();
    expect(steps()).toBe(before);
  });

  it('the new face looks up whichever way the corners were clicked, on the tools layer and working status', () => {
    s().addLayer('Massing');
    const layerId = Object.values(s().model.layers).find((l) => l.name === 'Massing')!.id;
    s().setToolDefaults('common', { layerId });
    s().setWorkingRenovationStatus('proposed');
    s().startFreeformTool();
    pickFloor();
    click(4000, 0);
    click(0, 3000);
    const ff = only();
    expect(ff.layerId).toBe(layerId);
    expect(ff.renovation).toBe('proposed');
    // Pulling by a positive distance goes up: the face normal is +Z.
    s().startPushPullFreeformFace(ff.id, 0);
    s().setPushPullDistance(1000);
    s().commitPushPull();
    const zs = only().vertices.map((v) => v[2]);
    expect(Math.max(...zs)).toBe(1000);
    expect(Math.min(...zs)).toBe(0);
  });

  it('draws on the active storey floor plane', () => {
    s().addLevel();
    const level = Object.values(s().model.levels).find((l) => l.elevation > 0)!;
    s().setActiveLevel(level.id);
    s().startFreeformTool();
    pickFloor();
    click(0, 0);
    click(1000, 1000);
    expect(only().vertices.every((v) => v[2] === level.elevation)).toBe(true);
    expect(only().levelId).toBe(level.id);
  });

  it('a rectangle with no area is refused with a notice and the tool stays armed on its first point', () => {
    s().startFreeformTool();
    pickFloor();
    click(0, 0);
    click(4000, 0);
    expect(freeforms()).toHaveLength(0);
    expect(s().notice).toBeTruthy();
    expect(s().freeformTool?.points).toEqual([[0, 0, 0]]);
  });

  it('the shape is a tool value: it is kept for the next start and drops a face in progress (the picked plane stays)', () => {
    s().startFreeformTool();
    pickFloor();
    click(0, 0);
    s().setFreeformShape('polygon');
    expect(s().toolDefaults.freeform.shape).toBe('polygon');
    expect(s().freeformTool).toMatchObject({ shape: 'polygon', points: [], plane: { normal: [0, 0, 1] } });
    s().cancelFreeformTool();
    s().startFreeformTool();
    expect(s().freeformTool?.shape).toBe('polygon');
  });
});

describe('Free form tool: a polygon', () => {
  const armPolygon = () => {
    s().setFreeformShape('polygon');
    s().startFreeformTool();
    pickFloor();
  };

  it('closes on a click on its first point', () => {
    armPolygon();
    click(0, 0);
    click(3000, 0);
    click(3000, 2000);
    s().freeformToolClick({ ray: down(40, 30), snapPoint: { point: [0, 0, 0], kind: 'close' } });
    expect(only().vertices).toHaveLength(3);
    expect(s().freeformEditId).toBe(only().id);
  });

  it('Enter closes it, Backspace removes the last point, and two points close nothing', () => {
    armPolygon();
    click(0, 0);
    click(3000, 0);
    press('Enter');
    expect(freeforms()).toHaveLength(0);
    click(3000, 2000);
    click(0, 2000);
    expect(s().freeformTool?.points).toHaveLength(4);
    expect(press('Backspace').defaultPrevented).toBe(true);
    expect(s().freeformTool?.points).toHaveLength(3);
    expect(freeforms()).toHaveLength(0); // Backspace did not delete anything
    press('Enter');
    expect(only().vertices).toHaveLength(3);
  });

  it('Backspace on the only point keeps the picked plane; Escape releases it, and once more ends the tool', () => {
    armPolygon();
    click(0, 0);
    s().freeformToolBack();
    expect(s().freeformTool).toMatchObject({ plane: { normal: [0, 0, 1] }, hostFace: null, points: [] });
    s().freeformToolBack();
    expect(s().freeformTool?.plane).not.toBeNull();
    press('Escape');
    expect(s().freeformTool).toMatchObject({ plane: null, points: [] });
    press('Escape');
    expect(s().freeformTool).toBeNull();
  });

  it('the second press of a double-click adds no point', () => {
    armPolygon();
    click(0, 0);
    click(3000, 0);
    click(3000, 0);
    expect(s().freeformTool?.points).toHaveLength(2);
  });

  it('locks onto a world axis from the last point within the tolerance, and onto a snap point before that', () => {
    armPolygon();
    click(0, 0);
    s().freeformToolCursor({ ray: down(2500.4, 30), axisTolerance: 50 });
    expect(s().freeformTool?.snap).toEqual({ kind: 'axis', axis: 'x' });
    expect(s().freeformTool?.cursor).toEqual([2500, 0, 0]);
    s().freeformToolCursor({ ray: down(2500.4, 300), axisTolerance: 50 });
    expect(s().freeformTool?.snap).toBeNull();
    expect(s().freeformTool?.cursor).toEqual([2500, 300, 0]);
    s().freeformToolCursor({ ray: down(2500, 30), axisTolerance: 50, snapPoint: { point: [2400, 100, 0], kind: 'vertex' } });
    expect(s().freeformTool?.snap).toEqual({ kind: 'vertex' });
    expect(s().freeformTool?.cursor).toEqual([2400, 100, 0]);
    // A snap point off the drawing plane is laid into it: the cursor is its foot on the plane.
    s().freeformToolCursor({ ray: down(2500, 300), snapPoint: { point: [2400, 100, 900], kind: 'vertex' } });
    expect(s().freeformTool?.snap).toEqual({ kind: 'vertex' });
    expect(s().freeformTool?.cursor).toEqual([2400, 100, 0]);
  });

  it('Shift holds the segment to the nearer plane axis, as in the plan draw tool; a snap point wins over it', () => {
    armPolygon();
    click(1000, 1000);
    s().freeformToolCursor({ ray: down(3000.3, 1400), shift: true });
    expect(s().freeformTool?.cursor).toEqual([3000, 1000, 0]);
    expect(s().freeformTool?.snap).toEqual({ kind: 'axis', axis: 'x' });
    s().freeformToolCursor({ ray: down(1300, 2600), shift: true });
    expect(s().freeformTool?.cursor).toEqual([1000, 2600, 0]);
    expect(s().freeformTool?.snap).toEqual({ kind: 'axis', axis: 'y' });
    s().freeformToolCursor({ ray: down(1300, 2600), shift: true, snapPoint: { point: [1250, 2500, 0], kind: 'vertex' } });
    expect(s().freeformTool?.cursor).toEqual([1250, 2500, 0]);
    // The click lands where the cursor showed.
    s().freeformToolClick({ ray: down(1300, 2600), shift: true });
    expect(s().freeformTool?.points).toEqual([[1000, 1000, 0], [1000, 2600, 0]]);
  });

  it('the arrow keys lock an axis of the plane like the shared lock of the plan tools; a snap sets the free axis; the lock ends with the face', () => {
    armPolygon();
    expect(axisLockRunning(s())).toBe(true);
    // Nothing to lock against before the first point: the cursor is free.
    expect(press('ArrowRight').defaultPrevented).toBe(true);
    expect(s().axisLock).toBe('x');
    s().freeformToolCursor({ ray: down(500, 700) });
    expect(s().freeformTool?.cursor).toEqual([500, 700, 0]);
    click(1000, 1000);
    expect(axisLockAnchorOf(s())).toEqual([1000, 1000]);
    // Left / Right: along the plane's u, the anchor's v kept.
    s().freeformToolCursor({ ray: down(3200.4, 1900) });
    expect(s().freeformTool?.cursor).toEqual([3200, 1000, 0]);
    expect(s().freeformTool?.snap).toEqual({ kind: 'axis', axis: 'x' });
    expect(hintWithLock(s())).toMatch(/locked to X/);
    // A snapped vertex sets the free axis only.
    s().freeformToolCursor({ ray: down(3200, 1900), snapPoint: { point: [2750, 1800, 400], kind: 'vertex' } });
    expect(s().freeformTool?.cursor).toEqual([2750, 1000, 0]);
    expect(s().freeformTool?.snap).toEqual({ kind: 'vertex' });
    // A tap of the locked axis frees it; Up / Down locks the other one.
    press('ArrowLeft');
    expect(s().axisLock).toBeNull();
    press('ArrowUp');
    expect(s().axisLock).toBe('y');
    s().freeformToolCursor({ ray: down(3200, 1900) });
    expect(s().freeformTool?.cursor).toEqual([1000, 1900, 0]);
    click(3200, 1900);
    expect(s().freeformTool?.points[1]).toEqual([1000, 1900, 0]);
    press('ArrowDown');
    click(3000, 3000);
    press('Enter');
    expect(only().vertices).toHaveLength(3);
    // The plane is released with the finished face, and the lock with it.
    expect(axisLockRunning(s())).toBe(false);
    press('ArrowRight');
    expect(s().axisLock).toBeNull();
  });

  it('on a vertical plane the lock runs along its horizontal axis and up it', () => {
    armPolygon();
    press('Escape');
    // A wall face at y = 0 seen from the south: its normal looks at the viewer.
    const south: Ray3 = { origin: [500, -9000, 1200], dir: [0, 1, 0] };
    s().freeformToolClick({ ray: south, planeHit: { plane: { origin: [0, 0, 0], normal: [0, -1, 0] }, point: [500, 0, 1200], outline: [] } });
    expect(s().freeformTool).toMatchObject({ plane: { normal: [0, -1, 0] }, hostFace: null, onFloor: false, points: [] });
    s().freeformToolClick({ ray: south });
    expect(s().freeformTool?.points).toEqual([[500, 0, 1200]]);
    press('ArrowUp');
    s().freeformToolCursor({ ray: { origin: [900, -9000, 2000], dir: [0, 1, 0] } });
    expect(s().freeformTool?.cursor).toEqual([500, 0, 2000]);
    expect(s().freeformTool?.snap).toEqual({ kind: 'axis', axis: 'z' });
    press('ArrowRight');
    s().freeformToolCursor({ ray: { origin: [900, -9000, 2000], dir: [0, 1, 0] } });
    expect(s().freeformTool?.cursor).toEqual([900, 0, 1200]);
    expect(s().freeformTool?.snap).toEqual({ kind: 'axis', axis: 'x' });
  });

  it('a rectangle with Shift is a square', () => {
    s().setFreeformShape('rectangle');
    s().startFreeformTool();
    pickFloor();
    click(1000, 1000);
    s().freeformToolCursor({ ray: down(3000, 1500), shift: true });
    expect(s().freeformTool?.cursor).toEqual([3000, 3000, 0]);
    s().freeformToolClick({ ray: down(3000, 500), shift: true });
    const zs = only().vertices;
    expect(zs).toHaveLength(4);
    expect(new Set(zs.map((v) => v[1]))).toEqual(new Set([1000, -1000]));
  });

  it('a polygon that crosses itself is refused with the draw tools notice and keeps its points', () => {
    armPolygon();
    click(0, 0);
    click(3000, 0);
    click(0, 2000);
    click(3000, 2000);
    s().freeformToolFinish();
    expect(freeforms()).toHaveLength(0);
    expect(s().notice).toBe('Shape crosses itself.');
    expect(s().freeformTool?.points).toHaveLength(4);
  });
});

describe('Free form push/pull', () => {
  it('the 3D cursor and a typed distance drive it; the commit is a closed box in one undo step', () => {
    const ff = drawRectangle();
    s().cancelFreeformTool();
    const before = steps();
    s().startPushPullFreeformFace(ff.id, 0);
    expect(s().pushpull).toEqual({ target: { kind: 'freeformFace', id: ff.id, face: 0 }, distance: 0, keyboard: false, snap: null });
    expect(commandRunning(s())).toBe(true);
    // A level ray passing over the face's middle, 2999.6 mm up: whole mm.
    s().pushPullCursor3d({ origin: [-9000, 1500, 2999.6], dir: [1, 0, 0] });
    expect(s().pushpull?.distance).toBe(3000);
    // A ray along the normal names no distance.
    s().pushPullCursor3d({ origin: [2000, 1500, 9000], dir: [0, 0, -1] });
    expect(s().pushpull?.distance).toBe(3000);
    // A snap point sets the distance to its height along the normal.
    s().pushPullCursor3d({ origin: [-9000, 1500, 100], dir: [1, 0, 0] }, [9000, 9000, 2400.5]);
    expect(s().pushpull?.distance).toBe(2400.5);
    // The plan cursor does not drive a face.
    s().pushPullCursor([500, 500]);
    expect(s().pushpull?.distance).toBe(2400.5);
    // Typing freezes the cursor.
    s().setPushPullDistance(3000);
    s().pushPullCursor3d({ origin: [-9000, 1500, 100], dir: [1, 0, 0] });
    expect(s().pushpull).toMatchObject({ distance: 3000, keyboard: true });

    s().commitPushPull();
    const box = only();
    expect(s().pushpull).toBeNull();
    expect(box.vertices).toHaveLength(8);
    expect(box.faces).toHaveLength(6);
    expect(isClosedSolid(box)).toBe(true);
    expect(freeformVolume(box)).toBeCloseTo(4000 * 3000 * 3000, 3);
    expect(steps()).toBe(before + 1);
    expect(s().freeformEditId).toBe(ff.id);

    s().undo();
    expect(only().faces).toHaveLength(1);
    expect(s().freeformEditId).toBe(ff.id); // the free form is still there
  });

  it('starts only on a face of the free form in edit', () => {
    const ff = drawRectangle();
    s().startPushPullFreeformFace(ff.id, 7);
    expect(s().pushpull).toBeNull();
    s().exitFreeformEdit();
    s().startPushPullFreeformFace(ff.id, 0);
    expect(s().pushpull).toBeNull();
  });

  it('a refused distance keeps the command armed with a notice; a zero distance ends it', () => {
    const box = drawBox();
    const top = 0; // the pulled face kept its index
    s().startPushPullFreeformFace(box.id, top);
    s().setPushPullDistance(-3000); // through the bottom
    s().commitPushPull();
    expect(s().notice).toBeTruthy();
    expect(s().pushpull?.target).toEqual({ kind: 'freeformFace', id: box.id, face: top });
    expect(only()).toBe(box);
    s().setPushPullDistance(0);
    s().commitPushPull();
    expect(s().pushpull).toBeNull();
    expect(only()).toBe(box);
  });

  it('without the tool a click on a face selects it and its palette starts the push/pull; the face stays selected after', () => {
    const box = drawBox();
    s().pickFreeformFace(box.id, 0, 120, 80);
    expect(s().selection).toEqual({ kind: 'freeform', id: box.id });
    expect(s().palette).toEqual({ target: { kind: 'freeformFace', id: box.id, face: 0 }, x: 120, y: 80 });
    expect(freeformSelectedFace(s())).toBe(0);
    expect(s().pushpull).toBeNull();
    s().startPushPullFreeformFace(box.id, 0);
    s().setPushPullDistance(500);
    s().commitPushPull();
    expect(s().palette?.target).toEqual({ kind: 'freeformFace', id: box.id, face: 0 });
    expect(freeformSelectedFace(s())).toBe(0);
    expect(Math.max(...only().vertices.map((v) => v[2]))).toBe(3500);
  });

  it('the Push/pull tool starts on the clicked face and stays armed after each commit', () => {
    const box = drawBox();
    const cmd = getCommand('model.freeformPushPull')!;
    expect(cmd.enabled?.(s())).toBe(true);
    cmd.run(s());
    expect(s().freeformPushPullArmed).toBe(true);
    expect(cmd.active?.(s())).toBe(true);
    expect(gestureArmed3d(s())).toBe(true);
    for (const d of [500, 250]) {
      s().pickFreeformFace(box.id, 0, 300, 200);
      expect(s().pushpull?.target).toEqual({ kind: 'freeformFace', id: box.id, face: 0 });
      expect(s().palette?.target.kind).toBe('freeformFace'); // the distance field
      s().setPushPullDistance(d);
      s().commitPushPull();
      expect(s().pushpull).toBeNull();
      expect(s().palette).toBeNull();
      expect(s().freeformPushPullArmed).toBe(true);
    }
    expect(Math.max(...only().vertices.map((v) => v[2]))).toBe(3750);
    cmd.run(s());
    expect(s().freeformPushPullArmed).toBe(false);
    // Outside an edit mode the tool does not arm.
    s().exitFreeformEdit();
    expect(cmd.enabled?.(s())).toBe(false);
    s().startFreeformPushPull();
    expect(s().freeformPushPullArmed).toBe(false);
  });
});

describe('Free form tool: a face drawn on a face', () => {
  it('a rectangle on the top face cuts a hole and adds the face; pushing it in gives a recess', () => {
    const box = drawBox();
    const before = steps();
    s().startFreeformTool();
    const top: Vec3 = [1000, 1000, 3000];
    pickFace(box.id, 0, top);
    click(1000, 1000);
    expect(s().freeformTool).toMatchObject({ hostFace: 0, points: [top] });
    expect(s().freeformTool?.plane?.normal).toEqual([0, 0, 1]);
    // The plane is fixed: the second click needs no face under it.
    s().freeformToolClick({ ray: down(2000, 2000) });

    const cut = only();
    expect(steps()).toBe(before + 1);
    expect(cut.faces).toHaveLength(7);
    expect(cut.faces[0].holes).toHaveLength(1);
    expect(cut.vertices).toHaveLength(12);
    expect(s().freeformEditId).toBe(box.id);
    expect(s().freeformTool).toMatchObject({ plane: null, hostFace: null, points: [] });

    s().cancelFreeformTool();
    const inner = cut.faces.length - 1;
    s().startPushPullFreeformFace(box.id, inner);
    s().setPushPullDistance(-500);
    s().commitPushPull();
    const recess = only();
    expect(isClosedSolid(recess)).toBe(true);
    expect(freeformVolume(recess)).toBeCloseTo(4000 * 3000 * 3000 - 1000 * 1000 * 500, 3);
  });

  it('a face touching the outline of its host is refused with a notice; the tool stays armed', () => {
    const box = drawBox();
    s().startFreeformTool();
    pickFace(box.id, 0, [0, 0, 3000]);
    click(0, 0);
    s().freeformToolClick({ ray: down(2000, 2000) });
    expect(only()).toBe(box);
    expect(s().notice).toMatch(/outline/);
    expect(s().freeformTool?.points).toHaveLength(1);
  });

  it('a face of another free form is no host: only its plane is taken, and the face drawn there is a new free form', () => {
    const box = drawBox();
    s().exitFreeformEdit();
    s().startFreeformTool();
    // The candidate shows what a click would pick.
    const hit = { plane: facePlane(box, 0), point: [1000, 1000, 3000] as Vec3, outline: [loopPoints(box, box.faces[0].loop)], triangles: [0, 0, 3000, 4000, 0, 3000, 4000, 3000, 3000], source: { freeformId: box.id, face: 0 } };
    s().freeformToolCursor({ ray: down(1000, 1000), planeHit: hit });
    expect(s().freeformTool).toMatchObject({ plane: null, candidate: { hostFace: null, onFloor: false, point: [1000, 1000, 3000], outline: hit.outline, triangles: hit.triangles } });
    pickFace(box.id, 0, [1000, 1000, 3000]);
    expect(s().freeformTool).toMatchObject({ hostFace: null, onFloor: false, candidate: null, points: [], plane: { normal: [0, 0, 1] } });
    click(1000, 1000);
    expect(s().freeformTool).toMatchObject({ hostFace: null, points: [[1000, 1000, 3000]] });
    click(2000, 2000);
    expect(freeforms()).toHaveLength(2);
    // The box keeps its top face whole: no hole was cut.
    expect(s().model.freeforms![box.id]).toBe(box);
    const made = freeforms().find((f) => f.id !== box.id)!;
    expect(made.vertices.every((v) => v[2] === 3000)).toBe(true);
    expect(s().freeformEditId).toBe(made.id);
  });

  it('a plane picked from behind looks at the viewer; a lone flat face on it still looks up (the core rule)', () => {
    s().startFreeformTool();
    // The underside of a slab at z = 2700 seen from below; the view reports the plane as the mesh has it (looking up).
    const up: Ray3 = { origin: [1000, 1000, 0], dir: [0, 0, 1] };
    s().freeformToolClick({ ray: up, planeHit: { plane: { origin: [0, 0, 2700], normal: [0, 0, 1] }, point: [1000, 1000, 2700], outline: [] } });
    expect(s().freeformTool?.plane).toEqual({ origin: [0, 0, 2700], normal: [0, 0, -1] });
    s().freeformToolClick({ ray: up });
    s().freeformToolClick({ ray: { origin: [2000, 2500, 0], dir: [0, 0, 1] } });
    const ff = only();
    expect(ff.vertices.every((v) => v[2] === 2700)).toBe(true);
    expect(faceNormal(ff, 0)).toEqual([0, 0, 1]);
  });

  it('the plane step picks nothing where the ray meets neither a face nor the floor', () => {
    s().startFreeformTool();
    s().freeformToolClick({ ray: { origin: [0, 0, 1000], dir: [0, 0, 1] } });
    expect(s().freeformTool).toMatchObject({ plane: null, points: [] });
  });
});

describe('Free form edit mode', () => {
  it('is exclusive with an open group, terrain and member focus', () => {
    const ff = drawRectangle();
    s().cancelFreeformTool();
    useStore.setState({ activeGroupId: 'g', activeTerrainId: 't', objectMemberFocus: { memberId: 'm', kind: 'extrusion' } });
    s().enterFreeformEdit(ff.id);
    expect(s()).toMatchObject({ freeformEditId: ff.id, activeGroupId: null, activeTerrainId: null, objectMemberFocus: null });

    useStore.setState({ model: { ...s().model, groups: { g: { id: 'g', name: 'G', defId: 'd' } as never } } });
    s().enterGroup('g');
    expect(s()).toMatchObject({ activeGroupId: 'g', freeformEditId: null });
  });

  it('enterFreeformEdit ignores an unknown id; deleting the free form in edit ends the mode', () => {
    const ff = drawRectangle();
    s().cancelFreeformTool();
    s().enterFreeformEdit('nope');
    expect(s().freeformEditId).toBe(ff.id);
    s().deleteFreeform(ff.id);
    expect(s().freeformEditId).toBeNull();
    s().undo();
    expect(only().id).toBe(ff.id);
    expect(s().freeformEditId).toBeNull(); // the mode is not undoable
  });

  it('a double-click in 3D opens it and closes the palette of the first click', () => {
    const ff = drawRectangle();
    s().cancelFreeformTool();
    s().exitFreeformEdit();
    const c = { kind: 'freeform', id: ff.id } as const;
    s().commitPick3d(c, false, 200, 200);
    expect(s().selection).toEqual({ kind: 'freeform', id: ff.id });
    expect(s().palette).not.toBeNull();
    expect(s().freeformEditId).toBeNull();
    s().commitPick3d(c, false, 202, 201);
    expect(s().freeformEditId).toBe(ff.id);
    expect(s().palette).toBeNull();
    expect(s().selection).toBeNull();
  });

  it('two clicks apart on screen, or with Shift, are no double-click', () => {
    const ff = drawRectangle();
    s().cancelFreeformTool();
    s().exitFreeformEdit();
    const c = { kind: 'freeform', id: ff.id } as const;
    s().commitPick3d(c, false, 200, 200);
    s().commitPick3d(c, false, 260, 200);
    expect(s().freeformEditId).toBeNull();
    s().commitPick3d(c, true, 260, 200);
    s().commitPick3d(c, true, 260, 200);
    expect(s().freeformEditId).toBeNull();
  });

  it('Escape: the face in progress, the picked plane, the tool, a running push/pull, the Push/pull tool, the selection, then the mode', () => {
    const box = drawBox();
    s().startFreeformTool();
    pickFloor();
    click(9000, 9000);
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(s().freeformTool).toMatchObject({ points: [], plane: { normal: [0, 0, 1] } });
    press('Escape');
    expect(s().freeformTool).toMatchObject({ points: [], plane: null });
    press('Escape');
    expect(s().freeformTool).toBeNull();
    expect(s().freeformEditId).toBe(box.id);

    s().startFreeformPushPull();
    s().pickFreeformFace(box.id, 0, 10, 10);
    useStore.setState({ palette: null }); // PushPullControls is not up: the app handler cancels
    press('Escape');
    expect(s().pushpull).toBeNull();
    expect(s().freeformPushPullArmed).toBe(true);
    press('Escape');
    expect(s().freeformPushPullArmed).toBe(false);
    expect(s().freeformEditId).toBe(box.id);

    s().pickFreeformFace(box.id, 0, 10, 10);
    press('Escape');
    expect(s().selection).toBeNull();
    expect(s().palette).toBeNull();
    expect(s().freeformEditId).toBe(box.id);
    press('Escape');
    expect(s().freeformEditId).toBeNull();
    expect(only()).toBe(box);
  });

  it('Enter applies a running face push/pull when its palette is not up', () => {
    const box = drawBox();
    s().startPushPullFreeformFace(box.id, 0);
    s().setPushPullDistance(100);
    press('Enter');
    expect(s().pushpull).toBeNull();
    expect(Math.max(...only().vertices.map((v) => v[2]))).toBe(3100);
  });

  it('leaving the mode drops a face in progress and a running push/pull, and keeps the tool armed', () => {
    const box = drawBox();
    s().startFreeformTool();
    pickFace(box.id, 0, [1000, 1000, 3000]);
    click(1000, 1000);
    s().exitFreeformEdit();
    expect(s().freeformTool).toMatchObject({ plane: null, hostFace: null, points: [] });
    s().cancelFreeformTool();
    s().enterFreeformEdit(box.id);
    s().startPushPullFreeformFace(box.id, 0);
    s().exitFreeformEdit();
    expect(s().pushpull).toBeNull();
  });
});

describe('Free form commands', () => {
  it('the tool is a toggle that stands other tools down and counts as a running command', () => {
    const cmd = getCommand('model.freeform')!;
    expect(cmd.icon).toBe('freeform');
    s().startStairTool();
    cmd.run(s());
    expect(s().stairTool).toBeNull();
    expect(s().freeformTool).not.toBeNull();
    expect(cmd.active?.(s())).toBe(true);
    expect(commandRunning(s())).toBe(true);
    expect(gestureArmed3d(s())).toBe(true);
    cmd.run(s());
    expect(s().freeformTool).toBeNull();
    expect(getCommand('model.freeformPushPull')?.icon).toBe('pushPull');
  });

  it('the rectangle helper follows the plane basis', () => {
    expect(freeformRectangle({ origin: [0, 0, 0], normal: [0, 0, 1] }, [1, 2, 0], [4, 6, 0])).toEqual([[1, 2, 0], [4, 2, 0], [4, 6, 0], [1, 6, 0]]);
  });
});

describe('Free form: entering another editing context', () => {
  const withGroupAndTerrain = () =>
    useStore.setState({
      model: { ...s().model, groups: { g: { id: 'g', name: 'G', defId: 'd' } as never }, terrains: { t: { id: 't', name: 'T' } as never } },
    });
  const enters: [string, () => void, () => boolean][] = [
    ['a group', () => s().enterGroup('g'), () => s().activeGroupId === 'g'],
    ['a terrain', () => s().enterTerrain('t'), () => s().activeTerrainId === 't'],
  ];

  it.each(enters)('%s ends the tool with its face in progress: the next click makes nothing and stays in there', (_n, enter, inside) => {
    const box = drawBox();
    withGroupAndTerrain();
    s().startFreeformTool();
    pickFace(box.id, 0, [1000, 1000, 3000]);
    click(1000, 1000);
    expect(s().freeformTool).toMatchObject({ hostFace: 0, points: [[1000, 1000, 3000]] });
    const model = s().model;
    enter();
    expect(inside()).toBe(true);
    expect(s()).toMatchObject({ freeformEditId: null, freeformTool: null, freeformHoverFace: null });
    expect(commandRunning(s())).toBe(false);
    click(2000, 2000);
    expect(s().model).toBe(model);
    expect(inside()).toBe(true);
  });

  it.each(enters)('%s ends a running face push/pull and the Push/pull tool: Enter commits nothing', (_n, enter, inside) => {
    const box = drawBox();
    withGroupAndTerrain();
    s().startFreeformPushPull();
    s().pickFreeformFace(box.id, 0, 10, 10);
    s().setPushPullDistance(700);
    const model = s().model;
    enter();
    expect(s()).toMatchObject({ pushpull: null, palette: null, freeformPushPullArmed: false, freeformEditId: null });
    press('Enter');
    s().commitPushPull();
    expect(s().model).toBe(model);
    expect(inside()).toBe(true);
  });

  it('an object member focus ends them too', () => {
    const box = drawBox();
    s().startPushPullFreeformFace(box.id, 0);
    useStore.setState({ spaces: { ...s().spaces, [s().activeSpaceId]: { ...s().spaces[s().activeSpaceId], object: {} as never } } });
    s().focusObjectMember('m', 'extrusion');
    expect(s()).toMatchObject({ freeformEditId: null, freeformTool: null, pushpull: null });
  });
});

describe('Free form: the model changes under a running command (undo, redo)', () => {
  it('undo drops a face in progress whose host face moved away; the tool stays armed and draws on the model as it is', () => {
    const box = drawBox();
    s().startFreeformTool();
    pickFace(box.id, 0, [1000, 1000, 3000]);
    click(1000, 1000);
    expect(s().freeformTool?.plane?.origin[2]).toBe(3000);
    s().undo(); // the push/pull: a flat rectangle on the ground again
    expect(only().faces).toHaveLength(1);
    expect(s().freeformEditId).toBe(box.id);
    expect(s().freeformTool).toMatchObject({ shape: 'rectangle', plane: null, hostFace: null, points: [] });
    pickFloor();
    click(6000, 6000);
    click(7000, 7000);
    expect(only().faces).toHaveLength(2);
    expect(freeforms().flatMap((f) => f.vertices.map((v) => v[2])).every((z) => z === 0)).toBe(true);
  });

  it('a plane taken from another solid stays through an undo, and a floor plane goes when its storey moves', () => {
    drawBox();
    s().startFreeformTool();
    s().freeformToolClick({ ray: { origin: [500, -9000, 1200], dir: [0, 1, 0] }, planeHit: { plane: { origin: [0, 0, 0], normal: [0, -1, 0] }, point: [500, 0, 1200], outline: [] } });
    s().undo();
    expect(s().freeformTool).toMatchObject({ plane: { normal: [0, -1, 0] }, onFloor: false });
    press('Escape');
    pickFloor();
    expect(s().freeformTool).toMatchObject({ onFloor: true });
    s().setLevelElevation(s().activeLevelId, 600);
    expect(s().freeformTool).toMatchObject({ plane: null, points: [] });
  });

  it('redo drops a face in progress on a host face that moved, too', () => {
    const box = drawBox();
    s().undo();
    s().startFreeformTool();
    pickFace(box.id, 0, [1000, 1000, 0]);
    click(1000, 1000);
    expect(s().freeformTool).toMatchObject({ hostFace: 0, points: [[1000, 1000, 0]] });
    s().redo();
    expect(s().freeformTool).toMatchObject({ plane: null, hostFace: null, points: [] });
  });

  it('a face in progress whose plane still holds stays: the floor plane, and a host face the change left alone', () => {
    const box = drawBox();
    s().updateFreeform(box.id, { name: 'Renamed' });
    s().startFreeformTool();
    pickFloor();
    click(9000, 9000);
    s().undo(); // the rename
    expect(s().freeformTool).toMatchObject({ hostFace: null, points: [[9000, 9000, 0]] });
    s().cancelFreeformTool();
    s().redo();
    s().startFreeformTool();
    pickFace(box.id, 0, [1000, 1000, 3000]);
    click(1000, 1000);
    s().undo();
    expect(s().freeformTool).toMatchObject({ hostFace: 0, points: [[1000, 1000, 3000]] });
  });

  it('undo ends a face push/pull and closes a face palette whose face is gone', () => {
    const box = drawBox();
    expect(box.faces).toHaveLength(6);
    s().startPushPullFreeformFace(box.id, 3, { x: 10, y: 10 });
    s().setPushPullDistance(500);
    expect(freeformSelectedFace(s())).toBe(3);
    s().undo();
    expect(only().faces).toHaveLength(1);
    expect(s().pushpull).toBeNull();
    expect(s().palette).toBeNull();
    expect(freeformSelectedFace(s())).toBeNull();
    expect(s().freeformEditId).toBe(box.id);

    s().redo();
    s().pickFreeformFace(box.id, 3, 10, 10);
    expect(s().palette?.target).toEqual({ kind: 'freeformFace', id: box.id, face: 3 });
    s().undo();
    expect(s().palette).toBeNull();
  });

  it('a push/pull on a face that still exists survives an undo; one naming a missing face ends at its commit', () => {
    const box = drawBox();
    s().updateFreeform(box.id, { name: 'Renamed' });
    s().startPushPullFreeformFace(box.id, 3);
    s().undo(); // the rename
    expect(s().pushpull?.target).toEqual({ kind: 'freeformFace', id: box.id, face: 3 });
    useStore.setState({ pushpull: { ...s().pushpull!, target: { kind: 'freeformFace', id: box.id, face: 99 }, distance: 500 }, notice: null });
    s().commitPushPull();
    expect(s().pushpull).toBeNull();
    expect(s().notice).toBeNull();
  });
});

describe('Free form: the 3D double-click under a running command', () => {
  it.each(['model.room', 'model.stair', 'view.measure'])('%s armed: two clicks on a free form open no edit mode and leave the tool running', (id) => {
    const ff = drawRectangle();
    s().cancelFreeformTool();
    s().exitFreeformEdit();
    getCommand(id)!.run(s());
    expect(commandRunning(s())).toBe(true);
    const c = { kind: 'freeform', id: ff.id } as const;
    s().commitPick3d(c, false, 200, 200);
    s().commitPick3d(c, false, 200, 200);
    expect(s().freeformEditId).toBeNull();
    expect(commandRunning(s())).toBe(true);
  });

  it('a level tool, an annotation tool and a glue source count as running, too', () => {
    const ff = drawRectangle();
    s().cancelFreeformTool();
    s().exitFreeformEdit();
    const c = { kind: 'freeform', id: ff.id } as const;
    for (const armed of [{ levelTool: {} }, { annoTool: {} }, { glueSource: {} }, { vertexLinkSource: {} }, { datumLinkSource: 'd' }]) {
      useStore.setState({ ...(armed as object), selection: { kind: 'freeform', id: ff.id } });
      s().commitPick3d(c, false, 300, 300);
      s().commitPick3d(c, false, 300, 300);
      expect(s().freeformEditId).toBeNull();
      useStore.setState({ levelTool: null, annoTool: null, glueSource: null, vertexLinkSource: null, datumLinkSource: null });
    }
  });
});

describe('Free form: a new one the 3D view does not draw', () => {
  it('on a layer that is switched off it is made, opens no edit mode, and the tool stays armed', () => {
    s().addLayer('Massing');
    const layerId = Object.values(s().model.layers).find((l) => l.name === 'Massing')!.id;
    s().setToolDefaults('common', { layerId });
    useStore.setState({ hiddenLayerIds: { [layerId]: true } });
    s().startFreeformTool();
    pickFloor();
    click(0, 0);
    click(4000, 3000);
    expect(only().layerId).toBe(layerId);
    expect(s().freeformEditId).toBeNull();
    expect(s().freeformTool).toMatchObject({ plane: null, points: [] });
  });

  it('with a working status the renovation filter hides it opens no edit mode either; a shown one does', () => {
    useStore.setState({
      model: { ...s().model, renovationFilters: { ...s().model.renovationFilters, f: { id: 'f', name: 'f', perStatus: { existing: 'show', demolition: 'show', proposed: 'hide' } } } },
      activeRenovationFilterId: 'f',
    });
    s().setWorkingRenovationStatus('proposed');
    s().startFreeformTool();
    pickFloor();
    click(0, 0);
    click(4000, 3000);
    expect(only().renovation).toBe('proposed');
    expect(s().freeformEditId).toBeNull();

    s().setWorkingRenovationStatus('existing');
    pickFloor();
    click(10000, 0);
    click(14000, 3000);
    expect(freeforms()).toHaveLength(2);
    expect(s().freeformEditId).toBe(freeforms().find((f) => f.renovation !== 'proposed')!.id);
  });
});
