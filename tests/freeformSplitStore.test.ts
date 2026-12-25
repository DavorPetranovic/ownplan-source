// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * Add vertex and Divide on an edge of the free form in edit, driven through
 * the real store with rays (no canvas): the shared split command takes a
 * `freeformEdge` target, the 3D cursor is read on the edge, the boxes are the
 * plan's, and the commit is one undo step. The overlay's pure parts (snap
 * points, box specs, the input of one pointer position) use a real camera.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { isFreeformEdge, isClosedSolid, type FreeformGeometry, type Ray3 } from '@core/freeform';
import type { Freeform } from '@core/index';
import type { Vec3 } from '@core/geometry/vec3';
import { useStore } from '@state/store';
import { DIVIDE_COUNT_NOTICE, DIVIDE_SHORT_NOTICE, SPLIT_INSIDE_NOTICE, splitBoxValues, splitTargetEdge } from '@state/slices/split';
import { freeformSplitOf, freeformSplitPoints } from '@state/slices/freeformSplit';
import { _resetActionLogForTests, enableActionLog, pendingActionEvents } from '@state/actionLog';
import { handleGlobalKey } from '@ui/globalKeys';
import { ADD_VERTEX_HINT, DIVIDE_HINT, VIEW3D_SPLIT_HINT, commandHint } from '../src/ui/StatusBar';
import { freeformEdgeHoverBlocked } from '../src/render/scene3d/freeformEdgePick';
import { screenPoint } from '../src/render/scene3d/FreeformToolOverlay3D';
import {
  freeformSplitBoxSpecs,
  freeformSplitInput,
  freeformSplitMarks,
  freeformSplitSnapPoint,
} from '../src/render/scene3d/FreeformSplitOverlay3D';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  _resetActionLogForTests();
});
const s = () => useStore.getState();

/** A 1 x 1 x 1 m box at the origin; edge 0-1 is the front bottom edge, along +X. */
const box: Freeform = {
  id: 'ff',
  vertices: [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0], [0, 1000, 0], [0, 0, 1000], [1000, 0, 1000], [1000, 1000, 1000], [0, 1000, 1000]],
  faces: [{ loop: [3, 2, 1, 0] }, { loop: [4, 5, 6, 7] }, { loop: [0, 1, 5, 4] }, { loop: [1, 2, 6, 5] }, { loop: [2, 3, 7, 6] }, { loop: [3, 0, 4, 7] }],
};
const ff = (): FreeformGeometry => s().model.freeforms!.ff;
const steps = () => s().history.past.length;

/** The box in the model, in edit, with the palette of edge 0-1 up. */
const edit = () => {
  useStore.setState((st) => ({ model: { ...st.model, freeforms: { ff: box } }, freeformEditId: 'ff' }));
  s().openPalette({ kind: 'freeformEdge', id: 'ff', a: 0, b: 1 }, 10, 10);
};

/** A ray straight down onto (x, y). */
const down = (x: number, y: number): Ray3 => ({ origin: [x, y, 50000], dir: [0, 0, -1] });

const press = (key: string, shift = false): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key, shiftKey: shift, cancelable: true });
  handleGlobalKey(s(), e);
  return e;
};

describe('Free form Add vertex: the gesture', () => {
  it('the cursor is read on the edge; a click commits one undo step "Add vertex" that closes the palette', () => {
    edit();
    enableActionLog();
    const before = steps();
    s().startSplitFreeformEdge('ff', 1, 0);
    expect(s().split).toMatchObject({ target: { kind: 'freeformEdge', id: 'ff', a: 0, b: 1 }, distance: 0, fromEnd: 'start', keyboard: false, focus: null });
    // The plan draws nothing of it.
    expect(splitTargetEdge(s().model, s().split!.target)).toBeUndefined();
    s().splitCursor3d({ ray: down(300, 0) });
    expect(s().split!.distance).toBeCloseTo(300, 6);
    expect(splitBoxValues(s().split!, 1000).end).toBeCloseTo(700, 6);
    // Past an end the vertex stays on the edge.
    s().splitCursor3d({ ray: down(1500, 0) });
    expect(s().split!.distance).toBeCloseTo(1000, 6);
    s().splitCursor3d({ ray: down(300, 0) });
    s().commitSplit();
    expect(steps()).toBe(before + 1);
    expect(pendingActionEvents().map((e) => e.label)).toContain('Add vertex');
    expect(s()).toMatchObject({ split: null, palette: null, freeformEditId: 'ff' });
    expect(ff().vertices[8][0]).toBeCloseTo(300, 6);
    expect(isFreeformEdge(ff(), 0, 8) && isFreeformEdge(ff(), 8, 1)).toBe(true);
    expect(isClosedSolid(ff())).toBe(true);
    s().undo();
    expect(ff().vertices).toHaveLength(8);
    expect(s().freeformEditId).toBe('ff');
  });

  it('a snap point is laid onto the edge square to it', () => {
    edit();
    s().startSplitFreeformEdge('ff', 0, 1);
    s().splitCursor3d({ ray: down(0, 0), snapPoint: { point: [400, 500, 1000], kind: 'vertex' } });
    expect(s().split!.distance).toBeCloseTo(400, 6);
    expect(s().split!.snap3).toEqual({ point: [400, 500, 1000], kind: 'vertex', onEdge: [400, 0, 0] });
    // A ray with no snap clears it.
    s().splitCursor3d({ ray: down(250, 0) });
    expect(s().split!.snap3).toBeNull();
  });

  it('a typed box sets the vertex from its end and freezes the cursor; an emptied box gives the cursor back', () => {
    edit();
    s().startSplitFreeformEdge('ff', 0, 1);
    s().splitCursor3d({ ray: down(100, 0) });
    s().cycleSplitFocus();
    expect(s().split).toMatchObject({ focus: 'start', keyboard: true });
    s().cycleSplitFocus();
    expect(s().split!.focus).toBe('end');
    s().setSplitBox('end', 250);
    expect(s().split).toMatchObject({ fromEnd: 'end', distance: 250, keyboard: true });
    s().splitCursor3d({ ray: down(600, 0) });
    expect(s().split!.distance).toBe(250);
    s().setSplitBox('end', null);
    s().splitCursor3d({ ray: down(600, 0) });
    // Measured from the end box's end: 1000 - 600.
    expect(s().split!.distance).toBeCloseTo(400, 6);
    s().setSplitBox('end', 250);
    s().commitSplit();
    expect(ff().vertices[8]).toEqual([750, 0, 0]);
  });

  it('a vertex at an end is refused with a notice and the command stays armed', () => {
    edit();
    s().startSplitFreeformEdge('ff', 0, 1);
    const before = steps();
    s().commitSplit();
    expect(s().notice).toBe(SPLIT_INSIDE_NOTICE);
    expect(s().split).not.toBeNull();
    s().setSplitBox('start', 1000);
    s().commitSplit();
    expect(s().split).not.toBeNull();
    expect(steps()).toBe(before);
    expect(ff().vertices).toHaveLength(8);
  });

  it('starts in an edit mode only, on an edge that exists; it stands down the Move Edge tool, and Move stands it down', () => {
    useStore.setState((st) => ({ model: { ...st.model, freeforms: { ff: box } } }));
    s().startSplitFreeformEdge('ff', 0, 1);
    expect(s().split).toBeNull();
    edit();
    s().startSplitFreeformEdge('ff', 0, 6);
    expect(s().split).toBeNull();
    s().startFreeformEdgeMove();
    s().startSplitFreeformEdge('ff', 0, 1);
    expect(s()).toMatchObject({ freeformEdgeMoveArmed: false, move: null });
    expect(freeformSplitOf(s())).not.toBeNull();
    s().startMoveFreeformEdge('ff', 4, 5);
    expect(s().split).toBeNull();
  });
});

describe('Free form Divide', () => {
  it('Divide starts at 2 parts; a typed count commits N - 1 vertices as one undo step "Divide edge"', () => {
    edit();
    enableActionLog();
    s().startDivide({ kind: 'freeformEdge', id: 'ff', a: 0, b: 1 });
    expect(s().split).toMatchObject({ parts: 2, target: { kind: 'freeformEdge', a: 0, b: 1 } });
    // The cursor drives nothing in Divide.
    s().splitCursor3d({ ray: down(300, 0) });
    expect(s().split!.distance).toBe(0);
    s().setDivideParts(1);
    const before = steps();
    s().commitSplit();
    expect(s().notice).toBe(DIVIDE_COUNT_NOTICE);
    expect(s().split).not.toBeNull();
    s().setDivideParts(4);
    s().commitSplit();
    expect(steps()).toBe(before + 1);
    expect(pendingActionEvents().map((e) => e.label)).toContain('Divide edge');
    expect(ff().vertices.slice(8)).toEqual([[250, 0, 0], [500, 0, 0], [750, 0, 0]]);
    expect(isClosedSolid(ff())).toBe(true);
    expect(s().split).toBeNull();
    s().undo();
    expect(ff().vertices).toHaveLength(8);
  });
});

describe('Free form split: the model changes under it, and other editing contexts', () => {
  it('undo: a split whose edge is gone ends; one whose edge is still there keeps its distance', () => {
    edit();
    s().startSplitFreeformEdge('ff', 0, 1);
    s().setSplitBox('start', 300);
    s().commitSplit();
    // Split the new edge 0-8, then undo the first split: 0-8 is gone.
    s().startSplitFreeformEdge('ff', 0, 8);
    expect(s().split).not.toBeNull();
    s().undo();
    expect(s().split).toBeNull();
    // A split on an edge that survives an undo stays.
    s().redo();
    s().startSplitFreeformEdge('ff', 4, 5);
    s().setSplitBox('start', 200);
    s().undo();
    expect(s().split).toMatchObject({ target: { a: 4, b: 5 }, distance: 200 });
  });

  it('leaving the edit mode stands the split down; a plan split is left alone', () => {
    edit();
    s().startSplitFreeformEdge('ff', 0, 1);
    s().exitFreeformEdit();
    expect(s().split).toBeNull();
  });

  it('no edge of the free form hovers while a split runs', () => {
    edit();
    expect(freeformEdgeHoverBlocked(s())).toBe(false);
    s().startSplitFreeformEdge('ff', 0, 1);
    expect(freeformEdgeHoverBlocked(s())).toBe(true);
  });
});

describe('Free form split: the keyboard and the status bar', () => {
  it('Tab and Shift+Tab move between the boxes, Enter commits, Escape cancels', () => {
    edit();
    s().startSplitFreeformEdge('ff', 0, 1);
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(s().split!.focus).toBe('start');
    press('Tab');
    expect(s().split!.focus).toBe('end');
    press('Tab', true);
    expect(s().split!.focus).toBe('start');
    s().setSplitBox('start', 400);
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(s().split).toBeNull();
    expect(ff().vertices[8]).toEqual([400, 0, 0]);
    s().openPalette({ kind: 'freeformEdge', id: 'ff', a: 4, b: 5 }, 10, 10);
    s().startSplitFreeformEdge('ff', 4, 5);
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(s().split).toBeNull();
    expect(ff().vertices).toHaveLength(9);
  });

  it('the status bar prompts the split, and points to the 3D view for its click', () => {
    edit();
    s().startSplitFreeformEdge('ff', 0, 1);
    expect([ADD_VERTEX_HINT, VIEW3D_SPLIT_HINT]).toContain(commandHint(s()));
    s().startDivide({ kind: 'freeformEdge', id: 'ff', a: 0, b: 1 });
    expect(commandHint(s())).toBe(DIVIDE_HINT);
  });
});

/** A camera off to the south-east and above, looking at the middle of the box, Z up, in an 800 x 600 canvas. */
const view = () => {
  const camera = new THREE.PerspectiveCamera(45, 800 / 600, 10, 100000);
  camera.position.set(3000, -4000, 5000);
  camera.up.set(0, 0, 1);
  camera.lookAt(500, 500, 500);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return { camera, width: 800, height: 600 };
};
const px = (p: Vec3): [number, number] => screenPoint(p, view())!;

describe('Free form split: the 3D overlay', () => {
  it('snap points leave out the split edge\'s ends and middle; other vertices and midpoints snap', () => {
    // Over the edge's own end 0 and its middle: nothing.
    expect(freeformSplitSnapPoint(box, 0, 1, px([0, 0, 0]), view())).toBeNull();
    expect(freeformSplitSnapPoint(box, 0, 1, px([500, 0, 0]), view())).toBeNull();
    // A scene vertex at the edge's end is left out too.
    expect(freeformSplitSnapPoint(box, 0, 1, px([1000, 0, 0]), view(), [[1000, 0, 0]])).toBeNull();
    // The middle of the top front edge 4-5 snaps; so does a scene vertex.
    expect(freeformSplitSnapPoint(box, 0, 1, px([500, 0, 1000]), view())).toEqual({ point: [500, 0, 1000], kind: 'midpoint' });
    expect(freeformSplitSnapPoint(box, 0, 1, px([300, 200, 0]), view(), [[300, 200, 0]])).toEqual({ point: [300, 200, 0], kind: 'vertex' });
  });

  it('the input of a pointer position: null with no split, else the ray and the snap point', () => {
    const ray = down(300, 0);
    expect(freeformSplitInput(ray, px([300, 0, 0]), view(), s())).toBeNull();
    edit();
    s().startSplitFreeformEdge('ff', 0, 1);
    expect(freeformSplitInput(ray, px([300, 0, 0]), view(), s())).toEqual({ ray });
    const input = freeformSplitInput(ray, px([300, 200, 0]), view(), s(), [[300, 200, 0]]);
    expect(input?.snapPoint).toEqual({ point: [300, 200, 0], kind: 'vertex' });
  });

  it('the boxes are the plan\'s: a distance at the middle of each part, or the number of parts at the middle', () => {
    const p: Vec3 = [0, 0, 0];
    const q: Vec3 = [1000, 0, 0];
    const specs = freeformSplitBoxSpecs(p, q, { distance: 300, fromEnd: 'start' });
    expect(specs).toEqual([
      { box: 'start', at: [150, 0, 0], dir: [1, 0, 0], value: 300, part: { near: [300, 0, 0], far: [0, 0, 0], side: -1 } },
      { box: 'end', at: [650, 0, 0], dir: [1, 0, 0], value: 700, part: { near: [300, 0, 0], far: [1000, 0, 0], side: 1 } },
    ]);
    // Typed from the end: the start box shows what is left.
    expect(freeformSplitBoxSpecs(p, q, { distance: 100, fromEnd: 'end' }).map((b) => b.value)).toEqual([900, 100]);
    expect(freeformSplitBoxSpecs(p, q, { distance: 0, fromEnd: 'start', parts: 3 })).toEqual([{ box: 'parts', at: [500, 0, 0], dir: [1, 0, 0], value: 3 }]);
  });

  it('the marks: the new vertex on the edge (clamped), or every cut of a valid divide', () => {
    const p: Vec3 = [0, 0, 0];
    const q: Vec3 = [0, 0, 1000];
    const base = { target: { kind: 'freeformEdge' as const, id: 'ff', a: 0, b: 4 }, keyboard: false, focus: null, snap: null };
    expect(freeformSplitMarks(p, q, { ...base, distance: 250, fromEnd: 'end' })).toEqual([[0, 0, 750]]);
    expect(freeformSplitMarks(p, q, { ...base, distance: 2000, fromEnd: 'start' })).toEqual([[0, 0, 1000]]);
    expect(freeformSplitMarks(p, q, { ...base, distance: 0, fromEnd: 'start', parts: 4 })).toEqual([[0, 0, 250], [0, 0, 500], [0, 0, 750]]);
    expect(freeformSplitMarks(p, q, { ...base, distance: 0, fromEnd: 'start', parts: 0 })).toEqual([]);
    // Text with no number in a box: no mark, and the boxes stay at the edge's middle.
    expect(freeformSplitMarks(p, q, { ...base, distance: NaN, fromEnd: 'start' })).toEqual([]);
    expect(freeformSplitBoxSpecs(p, q, { distance: NaN, fromEnd: 'start' }).map((b) => b.part!.near)).toEqual([[0, 0, 500], [0, 0, 500]]);
  });

  it('Divide refuses parts shorter than the gap Add vertex keeps, as the plan does', () => {
    const base = { target: { kind: 'freeformEdge' as const, id: 'ff', a: 0, b: 1 }, keyboard: true, focus: null, snap: null, distance: 0, fromEnd: 'start' as const };
    expect(freeformSplitPoints({ ...base, parts: 100 }, [0, 0, 0], [30, 0, 0])).toBe(DIVIDE_SHORT_NOTICE);
    expect(freeformSplitPoints({ ...base, parts: 3 }, [0, 0, 0], [30, 0, 0])).toEqual([[10, 0, 0], [20, 0, 0]]);
  });
});
