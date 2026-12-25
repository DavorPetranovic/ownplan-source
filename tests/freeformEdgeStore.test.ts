// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * Moving an edge of the free form in edit, driven through the real store with
 * rays (no canvas): the shared Move command takes a `freeformEdge` target, the
 * cursor is held to the directions that keep the adjoining faces flat, and the
 * commit is one undo step.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { isClosedSolid, type Freeform, type Ray3 } from '@core/index';
import { EDGE_MOVE_REASON_FLATTENS, EDGE_MOVE_REASON_PINNED, edgeMoveFreedom, freeformEdges, type FreeformGeometry } from '@core/freeform';
import type { Vec3 } from '@core/geometry/vec3';
import { useStore } from '@state/store';
import { freeformEdgeLockDirections, freeformEdgeMoveDelta, freeformSelectedEdge } from '@state/slices/freeformEdge';
import { moveSnapQuery } from '@state/slices/move';
import { planToolArmed } from '@state/commandRunning';
import { handleGlobalKey } from '@ui/globalKeys';
import { getCommand } from '../src/ui/commands';
import { commandRunning } from '../src/ui/commands/planTools';
import { gestureArmed3d } from '../src/render/scene3d/emptyClick3d';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** A ray straight down onto (x, y). */
const down = (x: number, y: number): Ray3 => ({ origin: [x, y, 50000], dir: [0, 0, -1] });
/** A level ray from the east that meets the plane x = const at (y, z). */
const east = (y: number, z: number): Ray3 => ({ origin: [20000, y, z], dir: [-1, 0, 0] });
/** A level ray from the south that meets the plane y = const at (x, z). */
const south = (x: number, z: number): Ray3 => ({ origin: [x, -9000, z], dir: [0, 1, 0] });
const freeforms = (): Freeform[] => Object.values(s().model.freeforms ?? {});
const only = (): Freeform => {
  expect(freeforms()).toHaveLength(1);
  return freeforms()[0];
};
const steps = () => s().history.past.length;
const delta = (): Vec3 => freeformEdgeMoveDelta(s().move!);
const expectDelta = (d: Vec3) => delta().forEach((v, i) => expect(v).toBeCloseTo(d[i], 6));

/** A 4 x 3 m rectangle on the ground, in edit, the tool put away. */
const drawRectangle = (): Freeform => {
  s().startFreeformTool();
  s().freeformToolClick({ ray: down(0, 0) });
  s().freeformToolClick({ ray: down(0, 0) });
  s().freeformToolClick({ ray: down(4000, 3000) });
  s().cancelFreeformTool();
  return only();
};

/** The rectangle pulled up 3 m into a box. */
const drawBox = (): Freeform => {
  const ff = drawRectangle();
  s().startPushPullFreeformFace(ff.id, 0);
  s().setPushPullDistance(3000);
  s().commitPushPull();
  return only();
};

/** The edge between the vertices at `p` and `q`, as the store names it (a < b). */
const edgeAt = (ff: FreeformGeometry, p: Vec3, q: Vec3): [number, number] => {
  const index = (at: Vec3) => ff.vertices.findIndex((v) => v.every((c, i) => Math.abs(c - at[i]) < 1e-6));
  const i = index(p);
  const j = index(q);
  expect(i).toBeGreaterThanOrEqual(0);
  expect(j).toBeGreaterThanOrEqual(0);
  return [Math.min(i, j), Math.max(i, j)];
};
/** The top edge of the box's front (y = 0): it may move in the plane x = const. */
const frontTop = (ff: FreeformGeometry) => edgeAt(ff, [0, 0, 3000], [4000, 0, 3000]);

/** Starts the move of the box's front top edge with its base point on the middle of the edge. */
const moveFrontTop = (box: Freeform, at?: { x: number; y: number }): [number, number] => {
  const [a, b] = frontTop(box);
  s().startMoveFreeformEdge(box.id, a, b, at);
  s().setMoveBase3d({ ray: down(2000, 0) });
  expect(s().move).toMatchObject({ base3: [2000, 0, 3000], base: [2000, 0] });
  return [a, b];
};

/** A house (a pentagon section pushed along x): the sloping gable edge 2-3 is held by three faces. */
const house = (): FreeformGeometry => {
  const section: [number, number][] = [[0, 0], [3000, 0], [3000, 2500], [1500, 3500], [0, 2500]];
  const vertices: Vec3[] = [...section.map(([y, z]): Vec3 => [0, y, z]), ...section.map(([y, z]): Vec3 => [4000, y, z])];
  const faces = [{ loop: [4, 3, 2, 1, 0] }, { loop: [5, 6, 7, 8, 9] }];
  for (let i = 0; i < 5; i++) faces.push({ loop: [i, (i + 1) % 5, ((i + 1) % 5) + 5, i + 5] });
  return { vertices, faces };
};

describe('Free form edge move: the gesture', () => {
  it('base point, cursor up, commit: the box becomes a wedge in one undo step; undo restores it and keeps the edit mode', () => {
    const box = drawBox();
    const [a, b] = frontTop(box);
    const before = steps();
    s().startMoveFreeformEdge(box.id, a, b);
    expect(s().move).toMatchObject({ target: { kind: 'freeformEdge', id: box.id, a, b }, base: null, base3: null, dx: 0, dy: 0, dz: 0, keyboard: false });
    expect(planToolArmed(s())).toBe(true);
    // No base point yet: the cursor moves nothing and a commit commits nothing.
    s().moveCursor3d({ ray: east(0, 3800) });
    s().commitMove();
    expect(delta()).toEqual([0, 0, 0]);
    expect(only()).toBe(box);
    // The base point: the point of the edge nearest the ray.
    s().setMoveBase3d({ ray: down(1200, 40) });
    expect(s().move).toMatchObject({ base3: [1200, 0, 3000], base: [1200, 0] });
    // A snap point is taken as it is.
    s().setMoveBase3d({ ray: down(1200, 40), snapPoint: { point: [0, 0, 3000] } });
    expect(s().move).toMatchObject({ base3: [0, 0, 3000], base: [0, 0] });
    s().setMoveBase3d({ ray: down(2000, 0) });
    // The cursor, on the plane the edge may move in: whole mm.
    s().moveCursor3d({ ray: east(0, 3800.4) });
    expect(delta()).toEqual([0, 0, 800]);
    expect(s().move?.snap3).toBeNull();

    s().commitMove();
    const wedge = only();
    expect(s().move).toBeNull();
    expect(steps()).toBe(before + 1);
    expect(wedge.vertices[a]).toEqual([0, 0, 3800]);
    expect(wedge.vertices[b]).toEqual([4000, 0, 3800]);
    expect(wedge.vertices).toHaveLength(8);
    expect(wedge.faces).toHaveLength(6);
    expect(isClosedSolid(wedge)).toBe(true);
    expect(s().freeformEditId).toBe(box.id);

    s().undo();
    expect(only().vertices).toEqual(box.vertices);
    expect(steps()).toBe(before);
    expect(s().freeformEditId).toBe(box.id);
  });

  it('the move has no part along an edge whose end faces hold it; a ray along the allowed plane keeps the last vector', () => {
    const box = drawBox();
    moveFrontTop(box);
    // An oblique ray that meets the plane x = 2000 at (2000, 300, 3500).
    const from: Vec3 = [9000, -6000, 9000];
    s().moveCursor3d({ ray: { origin: from, dir: [2000 - from[0], 300 - from[1], 3500 - from[2]] } });
    expectDelta([0, 300, 500]);
    expect(delta()[0]).toBe(0);
    // A ray that runs along the plane never meets it.
    s().moveCursor3d({ ray: south(2500, 3900) });
    expectDelta([0, 300, 500]);
  });

  it('an edge its faces hold in place refuses at the start with a notice and starts no move', () => {
    const box = drawBox();
    useStore.setState({ model: { ...s().model, freeforms: { [box.id]: { ...box, ...house() } } } });
    const pinned = only();
    expect(edgeMoveFreedom(pinned, 2, 3).dimension).toBe(0);
    s().startMoveFreeformEdge(box.id, 2, 3, { x: 10, y: 10 });
    expect(s().notice).toBe(EDGE_MOVE_REASON_PINNED);
    expect(s().move).toBeNull();
    expect(s().palette).toBeNull();
    // The ridge moves in the plane of the gables.
    s().startMoveFreeformEdge(box.id, 3, 8);
    expect(s().move?.target).toEqual({ kind: 'freeformEdge', id: box.id, a: 3, b: 8 });
  });

  it('an edge of a lone rectangle moves on the plane facing the viewer; a world axis near the cursor holds it', () => {
    const ff = drawRectangle();
    const [a, b] = edgeAt(ff, [0, 0, 0], [4000, 0, 0]);
    expect(edgeMoveFreedom(ff, a, b).dimension).toBe(3);
    s().startMoveFreeformEdge(ff.id, a, b);
    s().setMoveBase3d({ ray: down(2000, 0) });
    s().moveCursor3d({ ray: south(2300, 1500.4), viewDir: [0, 1, 0] });
    expect(delta()).toEqual([300, 0, 1500]);
    expect(s().move?.snap3).toBeNull();
    // The Z axis through the base point passes 0.3 mm from the ray.
    s().moveCursor3d({ ray: south(2000.3, 1500.4), viewDir: [0, 1, 0], axisTolerance: 50 });
    expect(delta()).toEqual([0, 0, 1500]);
    expect(s().move?.snap3).toEqual({ kind: 'axis', axis: 'z' });
    // Out of the tolerance the cursor is free again.
    s().moveCursor3d({ ray: south(2300, 1500.4), viewDir: [0, 1, 0], axisTolerance: 50 });
    expect(delta()).toEqual([300, 0, 1500]);
    // The arrow keys lock world X and Y.
    s().toggleMoveAxisLock('x');
    s().moveCursor3d({ ray: south(2300.4, 1500), viewDir: [0, 1, 0], axisTolerance: 50 });
    expect(delta()).toEqual([300, 0, 0]);
    expect(s().move?.snap3).toEqual({ kind: 'axis', axis: 'x' });
    s().toggleMoveAxisLock('y');
    s().moveCursor3d({ ray: down(2300, 700), viewDir: [0, 0, -1] });
    expect(delta()).toEqual([0, 700, 0]);
    expect(s().move?.snap3).toEqual({ kind: 'axis', axis: 'y' });

    s().toggleMoveAxisLock('y');
    s().moveCursor3d({ ray: south(2000, 1500), viewDir: [0, 1, 0], axisTolerance: 50 });
    s().commitMove();
    expect(only().vertices[a]).toEqual([0, 0, 1500]);
    expect(only().vertices[b]).toEqual([4000, 0, 1500]);
  });

  it('a snap point off the allowed plane is laid into it', () => {
    const box = drawBox();
    moveFrontTop(box);
    s().moveCursor3d({ ray: east(0, 3100), snapPoint: { point: [777, 500, 3500], kind: 'vertex' } });
    expectDelta([0, 500, 500]);
    expect(s().move?.snap3).toEqual({ kind: 'vertex', point: [777, 500, 3500] });
    // The edge's own end where it stood is a snap point too: back to no move.
    s().moveCursor3d({ ray: east(0, 3100), snapPoint: { point: [0, 0, 3000], kind: 'vertex' } });
    expectDelta([0, 0, 0]);
  });

  it('the arrow keys lock the allowed plane horizontal axis and the one square to it; Shift holds the nearer; a snap sets the distance along the lock', () => {
    const box = drawBox();
    const [a, b] = moveFrontTop(box);
    const locks = freeformEdgeLockDirections(edgeMoveFreedom(box, a, b))!;
    expect(locks[0].map(Math.abs)).toEqual([0, 1, 0]);
    expect(locks[1].map(Math.abs)).toEqual([0, 0, 1]);
    // Up / Down: up the plane.
    s().toggleMoveAxisLock('y');
    s().moveCursor3d({ ray: east(600, 3800.4) });
    expect(delta()).toEqual([0, 0, 800]);
    expect(s().move?.snap3).toEqual({ kind: 'axis', axis: 'z' });
    s().moveCursor3d({ ray: east(600, 3800), snapPoint: { point: [777, 500, 3500], kind: 'midpoint' } });
    expectDelta([0, 0, 500]);
    expect(s().move?.snap3).toEqual({ kind: 'midpoint', point: [777, 500, 3500] });
    // Left / Right: along the plane's horizontal axis.
    s().toggleMoveAxisLock('x');
    expect(s().move?.axisLock).toBe('x');
    s().moveCursor3d({ ray: east(600.4, 3800) });
    expect(delta()).toEqual([0, 600, 0]);
    expect(s().move?.snap3).toEqual({ kind: 'axis', axis: 'y' });
    // A tap of the locked axis frees it.
    s().toggleMoveAxisLock('x');
    expect(s().move?.axisLock).toBeNull();
    s().moveCursor3d({ ray: east(600, 3800) });
    expect(delta()).toEqual([0, 600, 800]);
    // Shift: the nearer of the two.
    s().moveCursor3d({ ray: east(200, 3800), shift: true });
    expect(delta()).toEqual([0, 0, 800]);
    s().moveCursor3d({ ray: east(900, 3300), shift: true });
    expect(delta()).toEqual([0, 900, 0]);
    // A world axis in the plane is taken by inference; one that leaves it is not.
    s().moveCursor3d({ ray: east(12, 3650.2), axisTolerance: 40 });
    expect(delta()).toEqual([0, 0, 650]);
    expect(s().move?.snap3).toEqual({ kind: 'axis', axis: 'z' });
  });

  it('a typed distance runs along the current direction and freezes the cursor; the commit applies it', () => {
    const box = drawBox();
    const [a, b] = moveFrontTop(box);
    s().moveCursor3d({ ray: east(0, 3800) });
    s().setMoveDistance3d(500);
    expect(delta()).toEqual([0, 0, 500]);
    expect(s().move?.keyboard).toBe(true);
    s().moveCursor3d({ ray: east(0, 3900) });
    expect(delta()).toEqual([0, 0, 500]);
    // A negative entry goes the other way and does not turn the next one around.
    s().setMoveDistance3d(-200);
    expect(delta()).toEqual([0, 0, -200]);
    s().setMoveDistance3d(250);
    expect(delta()).toEqual([0, 0, 250]);
    s().setMoveDistance3d(Number.NaN);
    expect(delta()).toEqual([0, 0, 250]);
    // A lock turns the typed distance onto its direction; freeing it hands the move back to the cursor.
    s().toggleMoveAxisLock('x');
    expect(s().move?.keyboard).toBe(true);
    expect(delta().map(Math.abs)).toEqual([0, 250, 0]);
    s().toggleMoveAxisLock('x');
    expect(s().move?.keyboard).toBe(false);
    s().toggleMoveAxisLock('x');
    s().setMoveDistance3d(400);
    expect(delta().map(Math.abs)).toEqual([0, 400, 0]);
    s().toggleMoveAxisLock('y');
    s().setMoveDistance3d(250);
    expect(delta()).toEqual([0, 0, 250]);
    s().commitMove();
    expect(s().move).toBeNull();
    expect(only().vertices[a]).toEqual([0, 0, 3250]);
    expect(only().vertices[b]).toEqual([4000, 0, 3250]);
  });

  it('a refused move keeps the command armed with a notice; no distance ends it', () => {
    const box = drawBox();
    const [a, b] = moveFrontTop(box, { x: 10, y: 10 });
    s().moveCursor3d({ ray: east(0, 3800) });
    s().setMoveDistance3d(-3000); // down onto the bottom edge: the front has no height left
    s().commitMove();
    expect(s().notice).toBe(EDGE_MOVE_REASON_FLATTENS);
    expect(s().move?.target).toEqual({ kind: 'freeformEdge', id: box.id, a, b });
    expect(only()).toBe(box);
    s().setMoveDistance3d(0);
    s().commitMove();
    expect(s().move).toBeNull();
    expect(s().palette?.target).toEqual({ kind: 'freeformEdge', id: box.id, a, b });
    expect(only()).toBe(box);
  });

  it('a move whose edge is gone ends at its commit', () => {
    const box = drawBox();
    moveFrontTop(box, { x: 10, y: 10 });
    useStore.setState({ move: { ...s().move!, target: { kind: 'freeformEdge', id: box.id, a: 0, b: 99 }, dz: 500 }, notice: null });
    s().commitMove();
    expect(s().move).toBeNull();
    expect(s().palette).toBeNull();
    expect(s().notice).toBeNull();
    expect(only()).toBe(box);
  });

  it('the plan cursor, base click, typed X / Y and snap query leave the edge move alone', () => {
    const box = drawBox();
    const [a, b] = frontTop(box);
    s().startMoveFreeformEdge(box.id, a, b);
    s().setMoveBase([5, 5]);
    expect(s().move).toMatchObject({ base: null, base3: null });
    s().setMoveBase3d({ ray: down(2000, 0) });
    s().moveCursor3d({ ray: east(0, 3800) });
    s().moveCursor([9000, 9000], false, 50);
    s().setMoveDelta('x', 100);
    expect(delta()).toEqual([0, 0, 800]);
    expect(s().move).toMatchObject({ base: [2000, 0], keyboard: false });
    expect(moveSnapQuery(s().model, s().move!, null)).toEqual({ candidates: [], anchors: [], selfExclude: [] });
    // Move's own cancel ends it.
    s().cancelMove();
    expect(s().move).toBeNull();
    expect(only()).toBe(box);
  });
});

describe('Free form edge move: selecting an edge and the Move Edge tool', () => {
  it('a click on an edge selects it and opens its palette; the edge stays selected after its move', () => {
    const box = drawBox();
    const [a, b] = frontTop(box);
    // As the 3D view commits it; the indices arrive in order.
    s().commitPick3d({ kind: 'freeformEdge', id: box.id, a, b }, false, 120, 80);
    expect(s().selection).toEqual({ kind: 'freeform', id: box.id });
    expect(s().palette).toEqual({ target: { kind: 'freeformEdge', id: box.id, a, b }, x: 120, y: 80 });
    expect(freeformSelectedEdge(s())).toEqual({ a, b });
    expect(s().move).toBeNull();
    // Either order names the same edge; two vertices that are no edge select nothing.
    s().closePalette();
    s().pickFreeformEdge(box.id, b, a, 5, 5);
    expect(s().palette?.target).toEqual({ kind: 'freeformEdge', id: box.id, a, b });
    const [c, d] = edgeAt(box, [0, 0, 3000], [4000, 3000, 3000]); // a diagonal of the top
    s().closePalette();
    s().pickFreeformEdge(box.id, c, d, 5, 5);
    expect(s().palette).toBeNull();

    s().pickFreeformEdge(box.id, a, b, 120, 80);
    s().startMoveFreeformEdge(box.id, a, b);
    expect(freeformSelectedEdge(s())).toEqual({ a, b });
    s().setMoveBase3d({ ray: down(2000, 0) });
    s().moveCursor3d({ ray: east(0, 3500) });
    s().commitMove();
    expect(s().move).toBeNull();
    expect(s().palette).toEqual({ target: { kind: 'freeformEdge', id: box.id, a, b }, x: 120, y: 80 });
    expect(freeformSelectedEdge(s())).toEqual({ a, b });
    expect(only().vertices[a]).toEqual([0, 0, 3500]);
  });

  it('the tool starts on the clicked edge with the clicked point as base, and stays armed after each commit', () => {
    const box = drawBox();
    const [a, b] = frontTop(box);
    s().startFreeformEdgeMove();
    expect(s().freeformEdgeMoveArmed).toBe(true);
    expect(planToolArmed(s())).toBe(true);
    expect(gestureArmed3d(s())).toBe(true);
    s().setFreeformHoverEdge({ a, b, at: [1000, 0, 3000] });
    s().pickFreeformEdge(box.id, a, b, 300, 200);
    expect(s().move).toMatchObject({ target: { kind: 'freeformEdge', id: box.id, a, b }, base3: [1000, 0, 3000], base: [1000, 0] });
    expect(s().palette?.target.kind).toBe('freeformEdge'); // the distance field
    s().moveCursor3d({ ray: east(0, 3500) });
    s().commitMove();
    expect(s()).toMatchObject({ move: null, palette: null, freeformEdgeMoveArmed: true });
    expect(only().vertices[a]).toEqual([0, 0, 3500]);
    // With no hovered point the base is the middle of the edge.
    s().setFreeformHoverEdge(null);
    s().pickFreeformEdge(box.id, a, b, 300, 200);
    expect(s().move?.base3).toEqual([2000, 0, 3500]);
    // Ending the tool ends its running move.
    s().cancelFreeformEdgeMove();
    expect(s()).toMatchObject({ move: null, palette: null, freeformEdgeMoveArmed: false });
  });

  it('with the tool armed a commit of no distance closes the palette, as a commit and Escape do', () => {
    const box = drawBox();
    const [a, b] = frontTop(box);
    s().startFreeformEdgeMove();
    s().setFreeformHoverEdge({ a, b, at: [1000, 0, 3000] });
    s().pickFreeformEdge(box.id, a, b, 300, 200);
    expect(s().palette?.target.kind).toBe('freeformEdge');
    s().commitMove(); // a second click on the spot: no distance
    expect(s()).toMatchObject({ move: null, palette: null, freeformEdgeMoveArmed: true });
    expect(freeformSelectedEdge(s())).toBeNull();
    expect(only()).toBe(box);
    s().pickFreeformEdge(box.id, a, b, 300, 200);
    s().cancelMove();
    expect(s()).toMatchObject({ move: null, palette: null, freeformEdgeMoveArmed: true });
  });

  it('the tool arms in an edit mode only, and stands down the Push/pull tool and the Free form tool (and they it)', () => {
    const box = drawBox();
    s().startFreeformPushPull();
    s().startFreeformEdgeMove();
    expect(s()).toMatchObject({ freeformEdgeMoveArmed: true, freeformPushPullArmed: false });
    s().startFreeformPushPull();
    expect(s()).toMatchObject({ freeformEdgeMoveArmed: false, freeformPushPullArmed: true });
    s().startFreeformEdgeMove();
    s().startFreeformTool();
    expect(s().freeformEdgeMoveArmed).toBe(false);
    s().startFreeformEdgeMove();
    expect(s().freeformTool).toBeNull();
    // A face push/pull and an edge move do not run together.
    const [a, b] = frontTop(box);
    s().pickFreeformEdge(box.id, a, b, 1, 1);
    expect(s().move).not.toBeNull();
    s().startPushPullFreeformFace(box.id, 0);
    expect(s().move).toBeNull();
    s().startMoveFreeformEdge(box.id, a, b);
    expect(s().pushpull).toBeNull();

    s().exitFreeformEdit();
    expect(s()).toMatchObject({ freeformEdgeMoveArmed: false, move: null });
    s().startFreeformEdgeMove();
    expect(s().freeformEdgeMoveArmed).toBe(false);
    s().startMoveFreeformEdge(box.id, a, b);
    expect(s().move).toBeNull();
    s().pickFreeformEdge(box.id, a, b, 1, 1);
    expect(s().palette).toBeNull();
  });
});

describe('Free form edge move: the model changes under it, and other editing contexts', () => {
  /** An edge of the box that the flat rectangle before the pull does not have. */
  const upperEdge = (box: Freeform): [number, number] => freeformEdges(box).find(([, q]) => q >= 4)!;

  it('undo: a move on an edge that is still there survives; one whose edge is gone ends, with its palette and the hovered edge', () => {
    const box = drawBox();
    s().updateFreeform(box.id, { name: 'Renamed' });
    const [a, b] = upperEdge(box);
    s().startMoveFreeformEdge(box.id, a, b, { x: 10, y: 10 });
    s().setFreeformHoverEdge({ a, b, at: [0, 0, 0] });
    s().undo(); // the rename
    expect(s().move?.target).toEqual({ kind: 'freeformEdge', id: box.id, a, b });
    expect(s().palette?.target.kind).toBe('freeformEdge');
    expect(s().freeformHoverEdge).not.toBeNull();
    s().undo(); // the pull: a flat rectangle again
    expect(only().vertices).toHaveLength(4);
    expect(s()).toMatchObject({ move: null, palette: null, freeformHoverEdge: null, freeformEditId: box.id });
    expect(freeformSelectedEdge(s())).toBeNull();

    s().redo();
    s().pickFreeformEdge(box.id, a, b, 10, 10);
    expect(s().palette?.target.kind).toBe('freeformEdge');
    s().undo();
    expect(s().palette).toBeNull();
  });

  it('undo under a running move sends it back to its base point click: the next snap lands the edge on the snap point', () => {
    const box = drawBox();
    const [a, b] = moveFrontTop(box, { x: 10, y: 10 });
    s().moveCursor3d({ ray: east(0, 3500) });
    s().commitMove();
    expect(only().vertices[a]).toEqual([0, 0, 3500]);
    // Move again, the base point on the edge where it stands now.
    s().startMoveFreeformEdge(box.id, a, b, { x: 10, y: 10 });
    s().setMoveBase3d({ ray: down(2000, 0) });
    s().moveCursor3d({ ray: east(0, 3800) });
    expect(s().move).toMatchObject({ base3: [2000, 0, 3500], dz: 300 });
    s().setMoveDistance3d(300);
    s().undo(); // the edge is back at z = 3000
    expect(only().vertices[a]).toEqual([0, 0, 3000]);
    expect(s().move).toMatchObject({ target: { kind: 'freeformEdge', id: box.id, a, b }, base: null, base3: null, dx: 0, dy: 0, dz: 0, keyboard: false, snap3: null });
    expect(s().palette?.target.kind).toBe('freeformEdge');
    // No base point: a commit moves nothing, and the next click is the base point.
    const before = steps();
    s().commitMove();
    expect(steps()).toBe(before);
    expect(s().move).not.toBeNull();
    s().setMoveBase3d({ ray: down(2000, 0) });
    expect(s().move?.base3).toEqual([2000, 0, 3000]);
    s().moveCursor3d({ ray: east(0, 9000), snapPoint: { point: [0, 0, 4000], kind: 'vertex' } });
    s().commitMove();
    expect(only().vertices[a]).toEqual([0, 0, 4000]);
    // Redo under a running move does the same.
    s().undo();
    s().startMoveFreeformEdge(box.id, a, b);
    s().setMoveBase3d({ ray: down(2000, 0) });
    s().redo();
    expect(s().move).toMatchObject({ target: { kind: 'freeformEdge', id: box.id, a, b }, base3: null });
  });

  const withGroupAndTerrain = () =>
    useStore.setState({
      model: { ...s().model, groups: { g: { id: 'g', name: 'G', defId: 'd' } as never }, terrains: { t: { id: 't', name: 'T' } as never } },
    });
  const enters: [string, () => void][] = [
    ['a group', () => s().enterGroup('g')],
    ['a terrain', () => s().enterTerrain('t')],
    [
      'an object member focus',
      () => {
        useStore.setState({ spaces: { ...s().spaces, [s().activeSpaceId]: { ...s().spaces[s().activeSpaceId], object: {} as never } } });
        s().focusObjectMember('m', 'extrusion');
      },
    ],
    ['leaving the edit mode', () => s().exitFreeformEdit()],
  ];

  it.each(enters)('%s ends the tool, a running edge move and the edge palette: a commit moves nothing', (_n, enter) => {
    const box = drawBox();
    withGroupAndTerrain();
    const [a, b] = frontTop(box);
    s().startFreeformEdgeMove();
    s().setFreeformHoverEdge({ a, b, at: [2000, 0, 3000] });
    s().pickFreeformEdge(box.id, a, b, 10, 10);
    s().moveCursor3d({ ray: east(0, 3700) });
    expect(delta()).toEqual([0, 0, 700]);
    const model = s().model;
    enter();
    expect(s()).toMatchObject({ move: null, palette: null, freeformEdgeMoveArmed: false, freeformHoverEdge: null, freeformEditId: null });
    s().commitMove();
    expect(s().model).toBe(model);
  });

  it('an edge palette alone closes with the edit mode; another Move in hand is left alone', () => {
    const box = drawBox();
    const [a, b] = frontTop(box);
    s().pickFreeformEdge(box.id, a, b, 10, 10);
    s().exitFreeformEdit();
    expect(s().palette).toBeNull();
    s().enterFreeformEdit(box.id);
    const other = { target: { kind: 'vertex' as const, point: [1, 2] as [number, number] }, base: [1, 2] as [number, number], dx: 0, dy: 0, keyboard: false };
    useStore.setState({ move: other });
    s().exitFreeformEdit();
    expect(s().move).toBe(other);
  });
});

describe('Free form edge move: the keyboard and the command', () => {
  const press = (key: string): KeyboardEvent => {
    const e = new KeyboardEvent('keydown', { key, cancelable: true });
    handleGlobalKey(s(), e);
    return e;
  };

  it('Escape: a running move, the Move Edge tool, the selected edge, then the mode', () => {
    const box = drawBox();
    const [a, b] = frontTop(box);
    s().startFreeformEdgeMove();
    s().setFreeformHoverEdge({ a, b, at: [2000, 0, 3000] });
    s().pickFreeformEdge(box.id, a, b, 10, 10);
    s().moveCursor3d({ ray: east(0, 3500) });
    expect(s().move).not.toBeNull();

    // The palette is up (MoveControls' own keys): the shared Move fallback cancels.
    // The tool stays armed and waits for the next edge, its palette closed.
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(s()).toMatchObject({ move: null, palette: null, freeformEdgeMoveArmed: true, freeformEditId: box.id });
    expect(freeformSelectedEdge(s())).toBeNull();
    press('Escape');
    expect(s().freeformEdgeMoveArmed).toBe(false);
    expect(s().freeformEditId).toBe(box.id);
    // An edge selected from its palette (no tool): Escape ends its move, then deselects it.
    s().pickFreeformEdge(box.id, a, b, 10, 10);
    s().startMoveFreeformEdge(box.id, a, b, { x: 10, y: 10 });
    press('Escape');
    expect(s().move).toBeNull();
    expect(freeformSelectedEdge(s())).toEqual({ a, b });
    press('Escape');
    expect(s().palette).toBeNull();
    expect(s().selection).toBeNull();
    expect(s().freeformEditId).toBe(box.id);
    press('Escape');
    expect(s().freeformEditId).toBeNull();
    expect(only()).toBe(box);
  });

  it('Escape cancels and Enter applies a running move whose palette is not up', () => {
    const box = drawBox();
    const [a, b] = moveFrontTop(box);
    expect(s().palette).toBeNull();
    s().moveCursor3d({ ray: east(0, 3500) });
    press('Escape');
    expect(s().move).toBeNull();
    expect(only()).toBe(box);

    s().startMoveFreeformEdge(box.id, a, b);
    s().setMoveBase3d({ ray: down(2000, 0) });
    s().moveCursor3d({ ray: east(0, 3500) });
    const before = steps();
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(s().move).toBeNull();
    expect(steps()).toBe(before + 1);
    expect(only().vertices[a]).toEqual([0, 0, 3500]);
  });

  it('the arrow keys reach the lock of a running edge move', () => {
    const box = drawBox();
    moveFrontTop(box);
    press('ArrowUp');
    expect(s().move?.axisLock).toBe('y');
    press('ArrowUp');
    expect(s().move?.axisLock ?? null).toBeNull();
  });

  it('Move Edge is a toggle in the edit mode only; it stands other tools down and counts as a running command', () => {
    const cmd = getCommand('model.freeformMoveEdge')!;
    expect(cmd).toMatchObject({ label: 'Move Edge', icon: 'move', menu: 'design' });
    expect(cmd.enabled?.(s())).toBe(false);
    const box = drawBox();
    expect(cmd.enabled?.(s())).toBe(true);
    getCommand('model.freeformPushPull')!.run(s());
    cmd.run(s());
    expect(s()).toMatchObject({ freeformEdgeMoveArmed: true, freeformPushPullArmed: false });
    expect(cmd.active?.(s())).toBe(true);
    expect(commandRunning(s())).toBe(true);
    expect(gestureArmed3d(s())).toBe(true);
    cmd.run(s());
    expect(s().freeformEdgeMoveArmed).toBe(false);
    expect(cmd.active?.(s())).toBe(false);
    expect(s().freeformEditId).toBe(box.id);
    // Another tool of the mode stands it down.
    cmd.run(s());
    getCommand('model.freeform')!.run(s());
    expect(s().freeformEdgeMoveArmed).toBe(false);
    expect(s().freeformTool).not.toBeNull();
  });
});
